//! Stateless MCP over Streamable HTTP. Each POST is answered with JSON.
//! Older clients can negotiate with initialize and send legacy batches.

use std::net::Ipv4Addr;
use std::sync::Arc;

use axum::body::{to_bytes, Body};
use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, Method, StatusCode};
use axum::response::Response;
use axum::Router;
use futures_util::future::BoxFuture;
use serde_json::{json, Value};
use tokio::net::TcpListener;

use super::context;
use super::protocol::{self, Protocol};

const MAX_BATCH: usize = 128;
const MAX_BODY: usize = 16 * 1024 * 1024;
/// Beyond this we stop reading and drop the connection: nothing legitimate is that large.
const DRAIN_CAP: usize = 64 * 1024 * 1024;

pub const PARSE: i64 = -32700;
pub const INVALID_REQUEST: i64 = -32600;
pub const METHOD_NOT_FOUND: i64 = -32601;
pub const INVALID_PARAMS: i64 = -32602;
pub const INTERNAL: i64 = -32603;

#[derive(Debug)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
}

impl RpcError {
    pub fn new(code: i64, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

pub trait Backend: Send + Sync + 'static {
    /// Tool definitions: `[{ name, description, inputSchema, annotations? }]`
    fn list_tools(&self) -> BoxFuture<'_, Result<Vec<Value>, RpcError>>;
    /// A CallToolResult: `{ content, structuredContent?, isError? }`. Errors are protocol-level (an unknown tool).
    fn call_tool(&self, name: String, args: Value) -> BoxFuture<'_, Result<Value, RpcError>>;
}

pub struct Server<B> {
    pub backend: B,
    pub name: &'static str,
    pub version: String,
    pub instructions: &'static str,
}

pub(super) fn rpc_error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

impl<B: Backend> Server<B> {
    async fn run(&self, method: &str, params: Option<&Value>, protocol: Protocol) -> Result<Value, RpcError> {
        if matches!(method, "tools/list" | "resources/list" | "resources/templates/list" | "prompts/list") && params.is_some_and(|p| p.get("cursor").is_some())
        {
            return Err(RpcError::new(INVALID_PARAMS, format!("Unknown cursor. Request {method} without a cursor.")));
        }
        match method {
            "server/discover" if protocol == Protocol::Modern => Ok(json!({
                "supportedVersions": protocol::versions(),
                "capabilities": { "tools": {}, "resources": {}, "prompts": {} },
                "instructions": self.instructions,
            })),
            "initialize" if protocol == Protocol::Legacy => {
                let asked = params.and_then(|p| p.get("protocolVersion")).and_then(Value::as_str);
                let version = asked.filter(|v| protocol::LEGACY.contains(v)).unwrap_or(protocol::LEGACY[0]);
                Ok(json!({
                    "protocolVersion": version,
                    "capabilities": { "tools": { "listChanged": false }, "resources": {}, "prompts": {} },
                    "serverInfo": { "name": self.name, "version": self.version },
                    "instructions": self.instructions,
                }))
            }
            "ping" => Ok(json!({})),
            "resources/list" => Ok(context::resources(false)),
            "resources/templates/list" => Ok(context::resources(true)),
            "resources/read" => context::read(&self.backend, params.unwrap_or(&Value::Null), protocol).await,
            "prompts/list" => Ok(context::prompts()),
            "prompts/get" => context::prompt(params.unwrap_or(&Value::Null)),
            "tools/list" => Ok(json!({ "tools": self.backend.list_tools().await? })),
            "tools/call" => {
                let name =
                    params.and_then(|p| p.get("name")).and_then(Value::as_str).ok_or_else(|| RpcError::new(INVALID_PARAMS, "tools/call needs a tool name"))?;
                let args = match params.and_then(|p| p.get("arguments")) {
                    None => json!({}),
                    Some(args @ Value::Object(_)) => args.clone(),
                    Some(_) => return Err(RpcError::new(INVALID_PARAMS, "Tool arguments must be an object")),
                };
                self.backend.call_tool(name.to_string(), args).await
            }
            _ => Err(RpcError::new(METHOD_NOT_FOUND, format!("Method not found: {method}"))),
        }
    }

    /// A notification is the only client request that needs no JSON reply.
    async fn handle(&self, msg: &Value, protocol: Protocol) -> Option<Value> {
        let id = msg.get("id").cloned();
        if id.as_ref().is_some_and(|v| !v.is_number() && !v.is_string()) {
            return Some(rpc_error(Value::Null, INVALID_REQUEST, "The request id must be a string or a number"));
        }
        let method = msg.get("method").and_then(Value::as_str);
        if msg["jsonrpc"] != "2.0" || method.is_none() || msg.get("result").is_some() || msg.get("error").is_some() {
            return Some(rpc_error(id.unwrap_or(Value::Null), INVALID_REQUEST, "Expected a JSON-RPC 2.0 request or notification"));
        }
        let method = method?;
        if msg.get("params").is_some_and(|p| !p.is_object()) {
            return Some(rpc_error(id.unwrap_or(Value::Null), INVALID_PARAMS, "Request params must be an object"));
        }
        let id = id?;
        Some(match self.run(method, msg.get("params"), protocol).await {
            Ok(mut result) => {
                if protocol == Protocol::Modern {
                    result["resultType"] = json!("complete");
                    result["_meta"]["io.modelcontextprotocol/serverInfo"] = json!({ "name": self.name, "version": self.version });
                }
                json!({ "jsonrpc": "2.0", "id": id, "result": result })
            }
            Err(err) => rpc_error(id, err.code, &err.message),
        })
    }
}

/// Only loopback hosts / origins are served, so a web page cannot reach the server (DNS rebinding, CSRF).
fn is_loopback(host: &str) -> bool {
    ["localhost", "127.0.0.1", "[::1]"].iter().any(|h| h.eq_ignore_ascii_case(host))
}

fn host_allowed(headers: &HeaderMap) -> bool {
    let Some(host) = headers.get(header::HOST).and_then(|h| h.to_str().ok()) else { return false };
    let name = match host.rsplit_once(':') {
        Some((name, port)) if port.bytes().all(|b| b.is_ascii_digit()) => name,
        _ => host,
    };
    is_loopback(name)
}

fn origin_allowed(headers: &HeaderMap) -> bool {
    let Some(origin) = headers.get(header::ORIGIN) else { return true }; // not a browser request
    let Some(url) = origin.to_str().ok().and_then(|o| url::Url::parse(o).ok()) else { return false };
    matches!(url.scheme(), "http" | "https") && url.host_str().is_some_and(is_loopback)
}

fn is_json(headers: &HeaderMap) -> bool {
    let kind = headers.get(header::CONTENT_TYPE).and_then(|h| h.to_str().ok()).unwrap_or_default();
    kind.split(';').next().unwrap_or_default().trim().eq_ignore_ascii_case("application/json")
}

fn reply(status: StatusCode, body: Option<Value>) -> Response {
    let body = body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty);
    let mut res = Response::new(body);
    *res.status_mut() = status;
    res.headers_mut().insert(header::CONTENT_TYPE, "application/json".parse().unwrap());
    if status == StatusCode::METHOD_NOT_ALLOWED {
        res.headers_mut().insert(header::ALLOW, "POST".parse().unwrap());
    }
    res
}

async fn serve_request<B: Backend>(State(server): State<Arc<Server<B>>>, req: Request) -> Response {
    let refuse = |status, code, message| reply(status, Some(rpc_error(Value::Null, code, message)));
    let (parts, body) = req.into_parts();
    let problem = if !host_allowed(&parts.headers) || !origin_allowed(&parts.headers) {
        Some((StatusCode::FORBIDDEN, "Forbidden host or origin"))
    } else if parts.uri.path() != "/mcp" {
        Some((StatusCode::NOT_FOUND, "The MCP endpoint is /mcp"))
    } else if parts.method != Method::POST {
        Some((StatusCode::METHOD_NOT_ALLOWED, "Use POST"))
    } else if !is_json(&parts.headers) {
        Some((StatusCode::UNSUPPORTED_MEDIA_TYPE, "Content-Type must be application/json"))
    } else {
        None
    };

    // always read the whole request before answering: replying on an unread body makes the client's socket get reset,
    // which would also kill its next request on that keep-alive connection
    let Ok(data) = to_bytes(body, DRAIN_CAP).await else {
        return refuse(StatusCode::PAYLOAD_TOO_LARGE, INVALID_REQUEST, "Request too large");
    };
    if let Some((status, message)) = problem {
        return refuse(status, INVALID_REQUEST, message);
    }
    if data.len() > MAX_BODY {
        return refuse(StatusCode::PAYLOAD_TOO_LARGE, INVALID_REQUEST, "Request too large");
    }
    let Ok(message) = serde_json::from_slice::<Value>(&data) else {
        return refuse(StatusCode::BAD_REQUEST, PARSE, "Parse error");
    };
    let protocol = match protocol::validate(&parts.headers, &message) {
        Ok(protocol) => protocol,
        Err(err) => return reply(StatusCode::BAD_REQUEST, Some(err)),
    };
    let out = if let Value::Array(batch) = message {
        if batch.is_empty() || batch.len() > MAX_BATCH {
            return refuse(StatusCode::BAD_REQUEST, INVALID_REQUEST, "Expected 1 to 128 messages in a legacy batch");
        }
        // The webview serializes edits. Preserve order without filling its queue
        // with hundreds of simultaneous calls that all share a timeout.
        let mut replies = Vec::new();
        for msg in &batch {
            if let Some(response) = server.handle(msg, protocol).await {
                replies.push(response);
            }
        }
        (!replies.is_empty()).then_some(Value::Array(replies))
    } else {
        server.handle(&message, protocol).await
    };
    let Some(out) = out else { return reply(StatusCode::ACCEPTED, None) };
    let status = match out["error"]["code"].as_i64() {
        Some(METHOD_NOT_FOUND) if protocol == Protocol::Modern => StatusCode::NOT_FOUND,
        Some(INVALID_REQUEST | INVALID_PARAMS) => StatusCode::BAD_REQUEST,
        Some(INTERNAL) => StatusCode::INTERNAL_SERVER_ERROR,
        _ => StatusCode::OK,
    };
    reply(status, Some(out))
}

/// Listen on `port` (0 = any free one) of the loopback interface. Returns the port; serving goes on in the background.
pub async fn listen<B: Backend>(server: Server<B>, port: u16) -> std::io::Result<u16> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
    let port = listener.local_addr()?.port();
    let app = Router::new().fallback(serve_request::<B>).with_state(Arc::new(server));
    tokio::spawn(async move {
        if let Err(err) = axum::serve(listener, app).await {
            eprintln!("[mcp] stopped: {err}");
        }
    });
    Ok(port)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Calculator;
    impl Backend for Calculator {
        fn list_tools(&self) -> BoxFuture<'_, Result<Vec<Value>, RpcError>> {
            Box::pin(async { Ok(vec![json!({ "name": "add" }), json!({ "name": "fail" })]) })
        }
        fn call_tool(&self, name: String, args: Value) -> BoxFuture<'_, Result<Value, RpcError>> {
            Box::pin(async move {
                match name.as_str() {
                    "get_project" | "get_pattern" | "get_playlist" | "get_workspace" | "get_selection" | "get_mixer_track" | "get_automation" | "get_pads" => {
                        let value = json!({"name":name, "arguments":args, "revision":"open-17"});
                        Ok(json!({"content": [{"type": "text", "text": value.to_string()}], "structuredContent": value}))
                    }
                    "add" => Ok(json!({ "structuredContent": { "sum": args["a"].as_i64().unwrap() + args["b"].as_i64().unwrap() } })),
                    _ => Err(RpcError::new(INVALID_PARAMS, format!("Unknown tool: {name}"))),
                }
            })
        }
    }

    async fn start() -> String {
        let server = Server { backend: Calculator, name: "test", version: "1.2.3".into(), instructions: "Be nice." };
        format!("http://127.0.0.1:{}/mcp", listen(server, 0).await.unwrap())
    }

    async fn post(url: &str, body: impl ToString) -> reqwest::Response {
        post_with(url, body, &[]).await
    }
    async fn post_with(url: &str, body: impl ToString, headers: &[(&str, &str)]) -> reqwest::Response {
        let mut req = reqwest::Client::new().post(url).header("Content-Type", "application/json").body(body.to_string());
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        req.send().await.unwrap()
    }
    async fn rpc(url: &str, method: &str, params: Value) -> Value {
        post(url, json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params })).await.json().await.unwrap()
    }

    #[tokio::test]
    async fn initialize_negotiates_the_version() {
        let url = start().await;
        for (asked, expected) in [("2025-06-18", "2025-06-18"), ("2024-11-05", "2024-11-05"), ("1999-01-01", "2025-11-25")] {
            let res = rpc(&url, "initialize", json!({ "protocolVersion": asked })).await;
            assert_eq!(res["result"]["protocolVersion"], expected);
            assert_eq!(res["result"]["serverInfo"], json!({ "name": "test", "version": "1.2.3" }));
            assert_eq!(res["result"]["instructions"], "Be nice.");
        }
    }

    #[tokio::test]
    async fn tools_are_listed_and_called() {
        let url = start().await;
        assert_eq!(rpc(&url, "tools/list", json!({})).await["result"]["tools"].as_array().unwrap().len(), 2);
        let sum = rpc(&url, "tools/call", json!({ "name": "add", "arguments": { "a": 2, "b": 3 } })).await;
        assert_eq!(sum["result"]["structuredContent"]["sum"], 5);
        assert_eq!(rpc(&url, "tools/call", json!({ "name": "ghost" })).await["error"]["message"], "Unknown tool: ghost");
        assert_eq!(rpc(&url, "tools/call", json!({})).await["error"]["code"], INVALID_PARAMS);
        assert_eq!(rpc(&url, "tools/call", json!({ "name": "add", "arguments": [1] })).await["error"]["code"], INVALID_PARAMS);
        assert_eq!(rpc(&url, "resources/subscribe", json!({})).await["error"]["code"], METHOD_NOT_FOUND);
    }

    #[tokio::test]
    async fn resource_views_are_live_json_and_templates_only_accept_one_decimal_id() {
        let url = start().await;
        let capabilities = &rpc(&url, "initialize", json!({})).await["result"]["capabilities"];
        assert_eq!(capabilities["resources"], json!({}));
        assert_eq!(capabilities["prompts"], json!({}));
        let list = rpc(&url, "resources/list", json!({})).await;
        let resources = list["result"]["resources"].as_array().unwrap();
        assert_eq!(resources.len(), 5);
        let templates = rpc(&url, "resources/templates/list", json!({})).await;
        let templates = templates["result"]["resourceTemplates"].as_array().unwrap();
        assert_eq!(templates.len(), 4);
        for view in resources.iter().chain(templates) {
            let uri = view["uri"].as_str().map(String::from).unwrap_or_else(|| {
                let prefix = view["uriTemplate"].as_str().unwrap().split_once('{').unwrap().0;
                format!("{prefix}17")
            });
            let reply = rpc(&url, "resources/read", json!({"uri": uri})).await;
            let content = &reply["result"]["contents"][0];
            assert_eq!(content["uri"], uri);
            assert_eq!(content["mimeType"], "application/json");
            let parsed: Value = serde_json::from_str(content["text"].as_str().unwrap()).unwrap();
            assert_eq!(parsed["revision"], "open-17");
            if view.get("uriTemplate").is_some() {
                assert!(parsed["arguments"].as_object().unwrap().values().any(|v| *v == 17));
            }
            if parsed["name"] == "get_pattern" {
                assert_eq!(parsed["arguments"], json!({"pattern":17,"includeIndices":true,"limit":128}));
            }
        }
        for suffix in ["", "summary/", "mixer", "mixer/-1", "mixer/01", "mixer/1/2", "pads/9007199254740992", "patterns/1?limit=1", "save_project"] {
            let response = rpc(&url, "resources/read", json!({"uri":format!("openstudio://project/{suffix}")})).await;
            assert_eq!(response["error"]["code"], -32002);
        }
        for method in ["resources/list", "resources/templates/list", "prompts/list"] {
            assert_eq!(rpc(&url, method, json!({"cursor":"missing"})).await["error"]["code"], INVALID_PARAMS);
        }
    }

    #[tokio::test]
    async fn review_prompts_return_text_and_check_all_arguments() {
        let url = start().await;
        let listed = rpc(&url, "prompts/list", json!({})).await;
        assert_eq!(listed["result"]["prompts"].as_array().unwrap().len(), 3);
        for (name, args, expected) in [
            ("review_selection", json!({"focus":"timing"}), "get_selection"),
            ("check_mix", json!({}), "render_audio"),
            ("explain_effect", json!({"track":"500","slot":"9"}), "mixer track 500"),
        ] {
            let response = rpc(&url, "prompts/get", json!({"name":name,"arguments":args})).await;
            let message = &response["result"]["messages"][0];
            assert_eq!(message["role"], "user");
            assert_eq!(message["content"]["type"], "text");
            assert!(message["content"]["text"].as_str().unwrap().contains(expected));
        }
        for params in [
            json!({"name":"missing"}),
            json!({"name":"explain_effect"}),
            json!({"name":"explain_effect","arguments":{"track":"501","slot":"0"}}),
            json!({"name":"explain_effect","arguments":{"track":"1","slot":0}}),
            json!({"name":"review_selection","arguments":{"focus":"other"}}),
            json!({"name":"check_mix","arguments":{"unknown":"x"}}),
        ] {
            assert_eq!(rpc(&url, "prompts/get", params).await["error"]["code"], INVALID_PARAMS);
        }
    }

    #[tokio::test]
    async fn notifications_batches_and_bad_input() {
        let url = start().await;
        let note = post(&url, json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).await;
        assert_eq!(note.status(), 202);
        assert_eq!(note.text().await.unwrap(), "");

        let batch = json!([
            { "jsonrpc": "2.0", "id": "a", "method": "ping" },
            { "jsonrpc": "2.0", "method": "notifications/cancelled" },
            { "jsonrpc": "2.0", "id": 2, "method": "tools/list" },
        ]);
        let out: Value = post(&url, batch).await.json().await.unwrap();
        assert_eq!(out.as_array().unwrap().iter().map(|r| r["id"].clone()).collect::<Vec<_>>(), [json!("a"), json!(2)]);

        let garbage = post(&url, "{not json").await;
        assert_eq!(garbage.status(), 400);
        assert_eq!(garbage.json::<Value>().await.unwrap()["error"]["code"], PARSE);
        assert_eq!(post(&url, "[]").await.status(), 400);
        for body in [json!({ "hello": "world" }), json!(3), json!(null)] {
            assert_eq!(post(&url, body).await.json::<Value>().await.unwrap()["error"]["code"], INVALID_REQUEST);
        }
        for id in [json!([1]), json!({ "n": 1 }), json!(true)] {
            let res: Value = post(&url, json!({ "jsonrpc": "2.0", "id": id, "method": "ping" })).await.json().await.unwrap();
            assert_eq!((&res["error"]["code"], &res["id"]), (&json!(INVALID_REQUEST), &Value::Null));
        }
    }

    const CURRENT: &str = "2026-07-28";
    const HEADERS: &[(&str, &str)] = &[("MCP-Protocol-Version", CURRENT), ("Mcp-Method", "tools/call"), ("Mcp-Name", "add")];

    fn modern(method: &str) -> Value {
        json!({ "jsonrpc": "2.0", "id": 4, "method": method,
            "params": { "_meta": {
                "io.modelcontextprotocol/protocolVersion": CURRENT,
                "io.modelcontextprotocol/clientCapabilities": {}
            } }
        })
    }

    #[tokio::test]
    async fn modern_context_reads_use_matching_headers_and_complete_results() {
        let url = start().await;
        for (method, key, name) in [("prompts/get", "name", "review_selection"), ("resources/read", "uri", "openstudio://project/summary")] {
            let mut body = modern(method);
            let headers = [("MCP-Protocol-Version", CURRENT), ("Mcp-Method", method), ("Mcp-Name", name)];
            body["params"][key] = name.into();
            let response: Value = post_with(&url, &body, &headers).await.json().await.unwrap();
            assert_eq!(response["result"]["resultType"], "complete");
            body["params"][key] = "different".into();
            let bad: Value = post_with(&url, &body, &headers).await.json().await.unwrap();
            assert_eq!(bad["error"]["code"], -32020);
        }
        let mut read = modern("resources/read");
        read["params"]["uri"] = "openstudio://project/missing".into();
        let headers = [("MCP-Protocol-Version", CURRENT), ("Mcp-Method", "resources/read"), ("Mcp-Name", "openstudio://project/missing")];
        let response: Value = post_with(&url, read, &headers).await.json().await.unwrap();
        assert_eq!(response["error"]["code"], INVALID_PARAMS);
    }

    #[tokio::test]
    async fn discovery_and_calls_work_without_an_initialize_handshake() {
        let url = start().await;
        for method in ["server/discover", "tools/list", "ping"] {
            let res = post_with(&url, modern(method), &[("MCP-Protocol-Version", CURRENT), ("Mcp-Method", method)]).await;
            assert_eq!(res.status(), 200);
            let body: Value = res.json().await.unwrap();
            assert_eq!(body["id"], 4);
            let result = &body["result"];
            assert_eq!(result["resultType"], "complete");
            assert_eq!(result["_meta"]["io.modelcontextprotocol/serverInfo"]["version"], "1.2.3");
            if method == "server/discover" {
                assert_eq!(result["supportedVersions"][0], CURRENT);
                assert_eq!(result["supportedVersions"][1], "2025-11-25");
                assert_eq!(result["capabilities"]["tools"], json!({}));
                assert_eq!(result["instructions"], "Be nice.");
            }
            if method == "tools/list" {
                assert_eq!(result["tools"][0]["name"], "add");
            }
        }
        let mut add = modern("tools/call");
        add["params"]["name"] = json!("add");
        add["params"]["arguments"] = json!({"a": 2, "b": 7});
        let value: Value = post_with(&url, &add, HEADERS).await.json().await.unwrap();
        assert_eq!(value["result"]["structuredContent"]["sum"], 9);
        // The same endpoint stays usable by a client that has negotiated a legacy version.
        assert_eq!(rpc(&url, "ping", json!({})).await["result"], json!({}));
    }

    #[tokio::test]
    async fn metadata_must_agree_before_a_tool_can_run() {
        let url = start().await;
        let mut add = modern("tools/call");
        add["params"]["name"] = json!("add");
        add["params"]["arguments"] = json!({"a": 2, "b": 7});
        for headers in [
            &HEADERS[1..],
            &HEADERS[0..2],
            &[HEADERS[0], HEADERS[2]],
            &[HEADERS[0], HEADERS[1], ("Mcp-Name", "fail")],
            &[HEADERS[0], ("Mcp-Method", "ping"), HEADERS[2]],
            &[HEADERS[0], HEADERS[1], ("Mcp-Name", "=?base64?!?=")],
            &[("MCP-Protocol-Version", "2025-11-25"), HEADERS[1], HEADERS[2]],
        ] {
            let res = post_with(&url, &add, headers).await;
            assert_eq!(res.status(), 400, "{headers:?}");
            let body: Value = res.json().await.unwrap();
            assert_eq!(body["id"], 4);
            assert_eq!(body["error"]["code"], -32020);
        }
        let valid = [HEADERS[0], HEADERS[1], ("Mcp-Name", "=?base64?YWRk?=")];
        assert_eq!(post_with(&url, &add, &valid).await.status(), 200);
        add["params"]["_meta"]["io.modelcontextprotocol/clientCapabilities"] = Value::Null;
        let res = post_with(&url, &add, HEADERS).await;
        assert_eq!(res.status(), 400);
        assert_eq!(res.json::<Value>().await.unwrap()["error"]["code"], INVALID_PARAMS);
    }

    #[tokio::test]
    async fn modern_version_and_method_errors_include_recovery_information() {
        let url = start().await;
        let mut body = modern("unknown");
        let method = ("Mcp-Method", "unknown");
        let res = post_with(&url, &body, &[HEADERS[0], method]).await;
        assert_eq!(res.status(), 404);
        assert_eq!(res.json::<Value>().await.unwrap()["error"]["code"], METHOD_NOT_FOUND);
        body["params"]["_meta"]["io.modelcontextprotocol/protocolVersion"] = json!("2999-01-01");
        let res = post_with(&url, &body, &[("MCP-Protocol-Version", "2999-01-01"), method]).await;
        assert_eq!(res.status(), 400);
        let value: Value = res.json().await.unwrap();
        assert_eq!(value["error"]["code"], -32022);
        assert_eq!(value["error"]["data"]["supported"][0], CURRENT);
        assert_eq!(value["error"]["data"]["requested"], "2999-01-01");
    }

    #[tokio::test]
    async fn invalid_envelopes_are_not_silently_treated_as_notifications() {
        let url = start().await;
        for invalid in [
            json!({"jsonrpc":"2.0","id":1}),
            json!({"jsonrpc":"2.0","id":2,"method":23}),
            json!({"jsonrpc":"2.0","id":null,"method":"tools/list"}),
            json!({"jsonrpc":"2.0","id":3,"method":"tools/list","params":"bad"}),
        ] {
            let value: Value = post(&url, invalid).await.json().await.unwrap();
            assert!(value["error"]["code"].is_number());
        }
        let bad = rpc(&url, "tools/list", json!({"cursor":"expired"})).await;
        assert_eq!(bad["error"]["code"], INVALID_PARAMS);
    }

    #[tokio::test]
    async fn only_json_posts_to_the_endpoint_are_served() {
        let url = start().await;
        let client = reqwest::Client::new();
        assert_eq!(client.get(&url).send().await.unwrap().status(), 405);
        assert_eq!(client.delete(&url).send().await.unwrap().headers()["allow"], "POST");
        assert_eq!(post(&url.replace("/mcp", "/other"), "{}").await.status(), 404);
        assert_eq!(client.post(&url).header("Content-Type", "text/plain").body("x").send().await.unwrap().status(), 415);
        assert_eq!(client.post(&url).header("Content-Type", "application/jsonp").body("x").send().await.unwrap().status(), 415);
    }

    #[tokio::test]
    async fn web_pages_and_rebound_hosts_are_refused() {
        let url = start().await;
        let ping = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" });
        for origin in ["https://evil.example", "http://localhost.evil.example", "null", "file://localhost"] {
            assert_eq!(post_with(&url, &ping, &[("Origin", origin)]).await.status(), 403, "{origin}");
        }
        for origin in ["http://localhost:1234", "http://127.0.0.1:3000", "http://[::1]:80"] {
            assert_eq!(post_with(&url, &ping, &[("Origin", origin)]).await.status(), 200, "{origin}");
        }
        // a DNS-rebinding page reaches 127.0.0.1 but carries its own hostname in Host
        for (host, status) in [("evil.example", 403), ("evil.example:80", 403), ("localhost:6736", 200), ("[::1]:6736", 200)] {
            assert_eq!(post_with(&url, &ping, &[("Host", host)]).await.status(), status, "{host}");
        }
    }

    #[tokio::test]
    async fn an_oversized_request_does_not_poison_the_connection() {
        let url = start().await;
        let client = reqwest::Client::new();
        let send = |body: String| client.post(&url).header("Content-Type", "application/json").body(body).send();
        assert_eq!(send(format!("\"{}\"", "x".repeat(20 * 1024 * 1024))).await.unwrap().status(), 413);
        let next = send(json!({ "jsonrpc": "2.0", "id": 2, "method": "ping" }).to_string()).await.unwrap();
        assert_eq!(next.json::<Value>().await.unwrap(), json!({ "jsonrpc": "2.0", "id": 2, "result": {} }));
    }
}
