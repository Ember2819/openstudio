//! Connects the MCP server to the project, which lives in the page. The page registers its tool definitions when it
//! starts (`agent_register`, src/agent/index.js) and runs the calls it is sent. This side adds the one tool that needs
//! the native window (screenshots) and the path-based file access the tools use in place of the file dialogs.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine;
use futures_util::future::BoxFuture;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::ipc::{Channel, Request, Response};
use tauri::{AppHandle, Manager, State};
use tokio::sync::{oneshot, watch};
use tokio::time::timeout;

use super::access::Access;
use super::server::{self, Backend, RpcError, Server};
use crate::files::{describe, request_parts, resolve_user_path, Files};
use crate::snapshot;

pub const DEFAULT_PORT: u16 = 6736;
const CALL_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const READY_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_SCREENSHOT_WIDTH: u32 = 1600;

#[derive(Clone, Serialize)]
pub struct Info {
    url: String,
    port: u16,
    access: Access,
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Call {
    Run { id: u64, name: String, args: Value, access: Access },
    Cancel { id: u64 },
    Activity { id: u64, name: String, status: &'static str },
}

pub struct Agents {
    /// None until the server has started (or failed to), then whether it is running.
    info: watch::Sender<Option<Option<Info>>>,
    /// The page's tools; None while it is (re)loading.
    tools: watch::Sender<Option<Vec<Value>>>,
    page: Mutex<Option<Channel<Call>>>,
    pending: Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>,
    next_id: AtomicU64,
    access: watch::Sender<Access>,
    saving: tokio::sync::Mutex<()>,
}

// The HTTP request may disappear while waiting on the page. A guard also
// covers the timeout path, which must release pending entries and stop queued
// commands from editing the project after the caller has given up.
struct PendingCall<'a> {
    agents: &'a Agents,
    id: u64,
}

impl Drop for PendingCall<'_> {
    fn drop(&mut self) {
        let abandoned = self.agents.pending.lock().unwrap().remove(&self.id).is_some();
        if abandoned {
            if let Some(page) = &*self.agents.page.lock().unwrap() {
                let _ = page.send(Call::Cancel { id: self.id });
            }
        }
    }
}

// Only known tool names and status go to the local history. A dropped
// request (including client disconnect) must also finish its activity row.
struct Activity {
    page: Option<Channel<Call>>,
    id: u64,
    name: String,
}

impl Activity {
    fn send(&self, status: &'static str) {
        if let Some(page) = &self.page {
            let _ = page.send(Call::Activity { id: self.id, name: self.name.clone(), status });
        }
    }

    fn finish(mut self, status: &'static str) {
        self.send(status);
        self.page = None;
    }
}

impl Drop for Activity {
    fn drop(&mut self) {
        self.send("cancelled");
    }
}

impl Default for Agents {
    fn default() -> Self {
        Self {
            info: watch::Sender::new(None),
            tools: watch::Sender::new(None),
            page: Mutex::default(),
            pending: Mutex::default(),
            next_id: AtomicU64::new(1),
            access: watch::Sender::new(Access::default()),
            saving: tokio::sync::Mutex::new(()),
        }
    }
}

impl Agents {
    /// A (re)load drops the page's tools and any call in flight.
    pub fn page_loading(&self) {
        self.tools.send_replace(None);
        *self.page.lock().unwrap() = None;
        for (_, tx) in self.pending.lock().unwrap().drain() {
            let _ = tx.send(Err("OpenStudio reloaded while the tool was running".into()));
        }
    }

    async fn tools(&self) -> Result<Vec<Value>, RpcError> {
        let mut rx = self.tools.subscribe();
        let ready = timeout(READY_TIMEOUT, rx.wait_for(Option::is_some)).await;
        match ready {
            Ok(Ok(tools)) => Ok(tools.clone().unwrap_or_default()),
            _ => Err(RpcError::new(server::INTERNAL, "OpenStudio is still starting up")),
        }
    }

    fn set_access(&self, access: Access) {
        self.access.send_if_modified(|current| {
            let changed = *current != access;
            *current = access;
            changed
        });
    }

    async fn guarded_call(&self, name: &str, args: Value, capture: impl std::future::Future<Output = Result<Value, String>>) -> Result<Value, RpcError> {
        let mut access = self.access.subscribe();
        let mode = *access.borrow_and_update();
        let tools = self.tools().await?;
        if name != "screenshot" && !tools.iter().any(|t| t["name"] == name) {
            return Err(RpcError::new(server::INVALID_PARAMS, format!("Unknown tool: {name}")));
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let activity = Activity { page: self.page.lock().unwrap().clone(), id, name: name.into() };
        if let Err(reason) = mode.check(name, &args) {
            activity.finish("blocked");
            return Ok(tool_error(reason));
        }
        activity.send("running");
        // Dropping the page future sends Cancel, including for commands
        // still waiting in the page's queue behind a long render.
        let result = tokio::select! {
            biased;
            _ = access.changed() => return Ok(tool_error("Request cancelled because MCP access changed.")),
            result = async {
                if name == "screenshot" {
                    capture.await
                } else {
                    self.call_page(id, name, args, mode).await.map(|res| call_result(&res))
                }
            } => result.unwrap_or_else(|err| tool_error(&err)),
        };
        activity.finish(if result["isError"] == true { "failed" } else { "done" });
        Ok(result)
    }

    async fn call_page(&self, id: u64, name: &str, args: Value, access: Access) -> Result<Value, String> {
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        let _pending = PendingCall { agents: self, id };
        let sent = match &*self.page.lock().unwrap() {
            Some(page) => page.send(Call::Run { id, name: name.into(), args, access }).map_err(|e| e.to_string()),
            None => Err("The OpenStudio window is not open".into()),
        };
        let res = match sent {
            Ok(()) => timeout(CALL_TIMEOUT, rx).await,
            Err(err) => Ok(Ok(Err(err))),
        };
        match res {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("OpenStudio is closing".into()),
            Err(_) => Err(format!("Tool \"{name}\" timed out")),
        }
    }
}

// ---------------------------------------------------------------- MCP side
struct PageBackend(AppHandle);

fn screenshot_tool() -> Value {
    json!({
        "name": "screenshot",
        "title": "Screenshot",
        "description": "Capture the OpenStudio window as a PNG image, to see what a person sees (open windows, piano roll, mixer…). Use show_window first to bring an editor into view.",
        "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
        "annotations": { "readOnlyHint": true, "openWorldHint": false },
    })
}

fn text(value: &Value) -> Value {
    // compact JSON: agents read it as text, so indentation would only cost tokens
    let text = value.as_str().map(String::from).unwrap_or_else(|| value.to_string());
    json!({ "type": "text", "text": text })
}

fn tool_error(message: &str) -> Value {
    json!({ "isError": true, "content": [{ "type": "text", "text": message }] })
}

/// What the page answered, `{ ok, value, images?, wav? }` or `{ ok: false, error }`, as a CallToolResult.
fn call_result(res: &Value) -> Value {
    if res["ok"] != json!(true) {
        return tool_error(res["error"].as_str().unwrap_or("The tool failed"));
    }
    let mut content = vec![match res.get("value") {
        None => text(&json!("OK")),
        Some(value) => text(value),
    }];
    for img in res["images"].as_array().into_iter().flatten() {
        content.push(json!({ "type": "image", "data": img["data"], "mimeType": img["mimeType"] }));
    }
    if let Some(data) = res["wav"].as_str() {
        content.push(json!({ "type": "audio", "data": data, "mimeType": "audio/wav" }));
    }
    let mut out = json!({ "content": content });
    if let Some(value @ Value::Object(_)) = res.get("value") {
        out["structuredContent"] = value.clone();
    }
    out
}

async fn screenshot(app: &AppHandle) -> Result<Value, String> {
    let window = app.get_webview_window("main").ok_or("The OpenStudio window is not open")?;
    let png = snapshot::shrink(snapshot::capture(&window).await?, MAX_SCREENSHOT_WIDTH)?;
    let data = base64::engine::general_purpose::STANDARD.encode(png);
    Ok(json!({ "content": [{ "type": "image", "data": data, "mimeType": "image/png" }] }))
}

impl Backend for PageBackend {
    fn list_tools(&self) -> BoxFuture<'_, Result<Vec<Value>, RpcError>> {
        Box::pin(async {
            let mut tools = self.0.state::<Agents>().tools().await?;
            tools.push(screenshot_tool());
            Ok(tools)
        })
    }

    fn call_tool(&self, name: String, args: Value) -> BoxFuture<'_, Result<Value, RpcError>> {
        Box::pin(async move { self.0.state::<Agents>().guarded_call(&name, args, screenshot(&self.0)).await })
    }
}

/// Start the server on `port`; None when it is turned off (`--no-mcp`).
pub async fn start(app: AppHandle, port: Option<u16>) {
    let access = Access::load(&app.state::<crate::Dirs>());
    app.state::<Agents>().set_access(access);
    let info = match port {
        None => None,
        Some(port) => {
            let server = Server {
                name: "openstudio",
                version: app.package_info().version.to_string(),
                instructions: include_str!("instructions.md").trim_end(),
                backend: PageBackend(app.clone()),
            };
            // after an update the previous copy may need a moment to let go of the port
            for _ in 0..5 {
                match tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await {
                    Err(err) if err.kind() == std::io::ErrorKind::AddrInUse => tokio::time::sleep(Duration::from_millis(300)).await,
                    _ => break,
                }
            }
            match server::listen(server, port).await {
                Ok(port) => {
                    let url = format!("http://127.0.0.1:{port}/mcp");
                    println!("[mcp] listening on {url}");
                    Some(Info { url, port, access })
                }
                Err(err) => {
                    eprintln!("[mcp] could not start on port {port}: {err}");
                    None
                }
            }
        }
    };
    app.state::<Agents>().info.send_replace(Some(info));
}

// ---------------------------------------------------------------- page side
/// Where the server listens, or null when it is off. Waits until that is known.
#[tauri::command]
pub async fn agent_info(agents: State<'_, Agents>) -> Result<Option<Info>, String> {
    let mut rx = agents.info.subscribe();
    let info = rx.wait_for(Option::is_some).await.map_err(|e| e.to_string())?;
    Ok(info.clone().flatten().map(|mut info| {
        info.access = *agents.access.borrow();
        info
    }))
}

/// Only the desktop settings panel can change the mode. Apply it even if
/// the profile is read-only and tell the user if it will not persist.
#[tauri::command]
pub async fn agent_set_access(access: Access, agents: State<'_, Agents>, dirs: State<'_, crate::Dirs>) -> Result<Option<String>, String> {
    let _saving = agents.saving.lock().await;
    agents.set_access(access);
    Ok(access.save(&dirs).await.err())
}

#[tauri::command]
pub async fn agent_register(tools: Vec<Value>, on_call: Channel<Call>, agents: State<'_, Agents>) -> Result<(), String> {
    *agents.page.lock().unwrap() = Some(on_call);
    agents.tools.send_replace(Some(tools));
    Ok(())
}

#[tauri::command]
pub async fn agent_result(id: u64, result: Value, agents: State<'_, Agents>) -> Result<(), String> {
    if let Some(tx) = agents.pending.lock().unwrap().remove(&id) {
        let _ = tx.send(Ok(result));
    }
    Ok(())
}

#[tauri::command]
pub async fn agent_read_file(path: String, agents: State<'_, Agents>) -> Result<Response, String> {
    agents.access.borrow().require_edit()?;
    let path = resolve_user_path(&path)?;
    crate::files::read_contents(&path).await
}

#[derive(Deserialize)]
struct AgentWrite {
    path: String,
    batch: Option<u64>,
}

#[tauri::command]
pub async fn agent_write_file(request: Request<'_>, files: State<'_, Files>, agents: State<'_, Agents>) -> Result<String, String> {
    agents.access.borrow().require_edit()?;
    let (meta, data) = request_parts::<AgentWrite>(&request)?;
    let path = resolve_user_path(&meta.path)?;
    if let Some(dir) = path.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(|e| describe(dir, e))?;
    }
    files.write_export(&path, data, meta.batch).await?;
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn results_become_tool_content() {
        let res = call_result(&json!({ "ok": true, "value": { "b": 1, "a": [2] }, "images": [{ "data": "xyz", "mimeType": "image/png" }] }));
        assert_eq!(res["content"][0]["text"], "{\"b\":1,\"a\":[2]}", "key order is kept");
        assert_eq!(res["content"][1], json!({ "type": "image", "data": "xyz", "mimeType": "image/png" }));
        assert_eq!(res["structuredContent"]["b"], 1);
        assert_eq!(call_result(&json!({ "ok": true }))["content"][0]["text"], "OK");
        assert!(call_result(&json!({ "ok": true, "value": [1] })).get("structuredContent").is_none());
        assert_eq!(call_result(&json!({ "ok": false, "error": "nope" })), tool_error("nope"));
    }

    #[test]
    fn preview_bytes_appear_only_in_audio_content() {
        let metadata = json!({ "audioPreview": { "frames": 8 }, "wav": "ordinary data" });
        let res = call_result(&json!({ "ok": true, "value": metadata, "wav": "UklGRg==" }));
        assert_eq!(res["content"][1], json!({ "type": "audio", "data": "UklGRg==", "mimeType": "audio/wav" }));
        assert_eq!(res["content"][0], text(&metadata));
        assert_eq!(res["structuredContent"], metadata);
        assert_eq!(call_result(&json!({ "ok": true, "value": metadata }))["content"].as_array().unwrap().len(), 1);
        assert_eq!(call_result(&json!({ "ok": false, "error": "cancelled", "wav": "UklGRg==" })), tool_error("cancelled"));
    }

    #[tokio::test]
    async fn access_blocks_before_dispatch_and_cancels_running_calls() {
        let agents = Agents::default();
        agents.tools.send_replace(Some(vec![json!({"name":"get_project"}), json!({"name":"open_project"})]));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        *agents.page.lock().unwrap() = Some(Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(payload) = body {
                tx.send(serde_json::from_str::<Value>(&payload).unwrap()).unwrap();
            }
            Ok(())
        }));
        let capture = || async { panic!("must not capture") };
        agents.set_access(Access::Inspect);
        for name in ["open_project", "screenshot"] {
            let res = agents.guarded_call(name, json!({"path":"private"}), capture()).await.unwrap();
            assert_eq!(res["isError"], true);
            let blocked = rx.try_recv().unwrap();
            assert_eq!(blocked, json!({"type":"activity","id":blocked["id"],"name":name,"status":"blocked"}));
            assert!(rx.try_recv().is_err());
        }
        assert!(agents.guarded_call("unknown", json!({}), capture()).await.is_err());
        assert!(rx.try_recv().is_err());

        let mut job = Box::pin(agents.guarded_call("get_project", json!({}), capture()));
        assert!(futures_util::poll!(&mut job).is_pending());
        let start = rx.try_recv().unwrap();
        assert_eq!(start["status"], "running");
        let run = rx.try_recv().unwrap();
        assert_eq!(run["type"], "run");
        assert_eq!(run["id"], start["id"]);
        assert_eq!(run["access"], "inspect");
        agents.set_access(Access::Inspect);
        assert!(futures_util::poll!(&mut job).is_pending());
        agents.set_access(Access::Paused);
        assert_eq!(job.await.unwrap()["isError"], true);
        assert_eq!(rx.try_recv().unwrap(), json!({"type":"cancel","id":start["id"]}));
        assert_eq!(rx.try_recv().unwrap()["status"], "cancelled");
        assert!(agents.pending.lock().unwrap().is_empty());
        assert_eq!(agents.guarded_call("get_project", json!({}), capture()).await.unwrap()["isError"], true);
        assert_eq!(rx.try_recv().unwrap()["status"], "blocked");
        assert!(rx.try_recv().is_err());

        agents.set_access(Access::Edit);
        for (result, status) in [(Ok(json!({})), "done"), (Err("failed".into()), "failed")] {
            let _ = agents.guarded_call("screenshot", json!({}), async { result }).await.unwrap();
            assert_eq!(rx.try_recv().unwrap()["status"], "running");
            assert_eq!(rx.try_recv().unwrap()["status"], status);
            assert!(rx.try_recv().is_err());
        }
    }

    #[tokio::test]
    async fn abandoning_a_request_cancels_its_page_call_and_releases_it() {
        let agents = Agents::default();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        *agents.page.lock().unwrap() = Some(Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(payload) = body {
                tx.send(serde_json::from_str::<Value>(&payload).unwrap()).unwrap();
            }
            Ok(())
        }));
        let mut job = Box::pin(agents.call_page(1, "render_audio", json!({}), Access::Edit));
        assert!(futures_util::poll!(&mut job).is_pending());
        let run = rx.try_recv().unwrap();
        assert_eq!(run["name"], "render_audio");
        assert_eq!(run["type"], "run");
        drop(job);
        assert_eq!(rx.try_recv().unwrap(), json!({ "type": "cancel", "id": run["id"] }));
        assert!(agents.pending.lock().unwrap().is_empty());

        // A completed call already has its sender removed and won't be cancelled.
        let mut job = Box::pin(agents.call_page(2, "get_project", json!({}), Access::Edit));
        assert!(futures_util::poll!(&mut job).is_pending());
        let id = rx.try_recv().unwrap()["id"].as_u64().unwrap();
        agents.pending.lock().unwrap().remove(&id).unwrap().send(Ok(json!({"ok":true}))).unwrap();
        assert!(job.await.is_ok());
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn a_reload_fails_the_calls_in_flight() {
        let agents = Agents::default();
        *agents.page.lock().unwrap() = Some(Channel::new(|_| Ok(())));
        let (res, ()) = tokio::join!(agents.call_page(3, "render", json!({}), Access::Edit), async { agents.page_loading() });
        assert!(res.unwrap_err().contains("reloaded"));
        assert!(agents.call_page(3, "render", json!({}), Access::Edit).await.unwrap_err().contains("not open"));
        assert!(agents.pending.lock().unwrap().is_empty());
    }
}
