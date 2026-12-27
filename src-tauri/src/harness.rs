//! Developer harness, compiled into debug builds only: run JavaScript in the app, print what it resolves to, save a
//! picture of the window and quit.
//!
//!   openstudio --screenshot=/tmp/out.png [--eval="js"] [--wait=1200] [--after=400] [--size=1600x900]

use std::time::Duration;

use serde_json::Value;
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tokio::sync::mpsc;

use crate::{snapshot, Args};

pub struct Harness {
    tx: mpsc::UnboundedSender<Value>,
    rx: tokio::sync::Mutex<mpsc::UnboundedReceiver<Value>>,
}

impl Default for Harness {
    fn default() -> Self {
        let (tx, rx) = mpsc::unbounded_channel();
        Self { tx, rx: rx.into() }
    }
}

/// Forwards the page's errors and warnings, so the e2e tests can fail on them.
pub const FORWARD_CONSOLE: &str = r"
(() => {
  const send = (...parts) => window.__TAURI__.core.invoke('dev_log', { text: parts.map((p) => p?.stack ? `${p}\n${p.stack}` : String(p)).join(' ') });
  for (const level of ['error', 'warn']) {
    const log = console[level];
    console[level] = (...args) => { log.apply(console, args); send(...args); };
  }
  addEventListener('error', (e) => send(e.message, e.filename ?? '', e.lineno ?? ''));
  addEventListener('unhandledrejection', (e) => send('Unhandled rejection:', e.reason));
})();";

#[tauri::command]
pub fn dev_log(text: String) {
    for line in text.lines() {
        println!("[renderer] {line}");
    }
}

#[tauri::command]
pub fn dev_result(result: Value, harness: State<'_, Harness>) {
    let _ = harness.tx.send(result);
}

async fn run_script(window: &WebviewWindow, source: &str) {
    let script = format!(
        "(async () => {{ try {{ const value = await (\n{source}\n); return {{ value }}; }} catch (err) {{ return {{ error: [String(err), err?.stack].filter(Boolean).join('\\n') }}; }} }})()
         .then((result) => window.__TAURI__.core.invoke('dev_result', {{ result }}));"
    );
    if let Err(err) = window.eval(script) {
        println!("[eval error] {err}");
        return;
    }
    let harness = window.state::<Harness>();
    let Some(res) = harness.rx.lock().await.recv().await else { return };
    if let Some(err) = res.get("error") {
        println!("[eval error] {}", err.as_str().unwrap_or_default());
    } else if let Some(value) = res.get("value") {
        println!("[eval] {value}");
    }
}

pub async fn run(app: AppHandle, args: Args) {
    let Some(shot) = args.value("screenshot") else { return };
    let pause = |name: &str, default: u64| tokio::time::sleep(Duration::from_millis(args.value(name).and_then(|v| v.parse().ok()).unwrap_or(default)));
    let Some(window) = app.get_webview_window("main") else { return };
    pause("wait", 1200).await;
    if let Some(source) = args.value("eval") {
        run_script(&window, &source).await;
        pause("after", 400).await;
    }
    let saved = snapshot::capture(&window).await.and_then(|png| std::fs::write(&shot, png).map_err(|e| e.to_string()));
    if let Err(err) = &saved {
        println!("[screenshot error] {err}");
    }
    app.exit(if saved.is_ok() { 0 } else { 1 });
}
