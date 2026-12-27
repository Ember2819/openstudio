// a release build on Windows must not open a console window beside the app
#![cfg_attr(all(not(debug_assertions), windows), windows_subsystem = "windows")]
//! OpenStudio's native side: the window, and the commands behind `window.studioAPI` (src/native.js). The app itself —
//! project, audio engine, UI — is the page in src/.

mod files;
#[cfg(debug_assertions)]
mod harness;
mod mcp;
mod midi;
mod snapshot;
mod updater;

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::webview::{Color, NewWindowResponse, PageLoadEvent, PermissionKind, PermissionResponse};
use tauri::{App, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_opener::OpenerExt;

use mcp::bridge;

/// Command line switches: `--name` and `--name=value`.
#[derive(Clone)]
pub struct Args(Vec<String>);

impl Args {
    fn value(&self, name: &str) -> Option<String> {
        let prefix = format!("--{name}=");
        self.0.iter().find_map(|a| a.strip_prefix(&prefix)).map(String::from)
    }

    fn flag(&self, name: &str) -> bool {
        self.0.iter().any(|a| a.strip_prefix("--") == Some(name))
    }

    /// Automated runs (harness.rs) must not be interrupted by update checks or the first-launch welcome.
    fn is_test_run(&self) -> bool {
        cfg!(debug_assertions) && self.value("screenshot").is_some()
    }

    /// On by default; `--no-mcp` (or OPENSTUDIO_MCP=0) turns the server off, `--mcp-port=N` / OPENSTUDIO_MCP_PORT
    /// picks the port (0 = any free one).
    fn mcp_port(&self, env: impl Fn(&str) -> Option<String>) -> Option<u16> {
        if self.flag("no-mcp") || env("OPENSTUDIO_MCP").as_deref() == Some("0") {
            return None;
        }
        let asked = self.value("mcp-port").or_else(|| env("OPENSTUDIO_MCP_PORT")).filter(|p| !p.is_empty());
        Some(match asked.map(|p| p.parse().map_err(|_| p)) {
            None => bridge::DEFAULT_PORT,
            Some(Ok(port)) => port,
            Some(Err(p)) => {
                eprintln!("[mcp] \"{p}\" is not a port number, using {}", bridge::DEFAULT_PORT);
                bridge::DEFAULT_PORT
            }
        })
    }
}

/// Where the app keeps its settings.
pub struct Dirs {
    config: PathBuf,
}

impl Dirs {
    /// The first start after the Electron version takes over its recent projects and sample folders.
    fn adopt_electron_settings(&self, old: &Path) {
        if self.config.exists() {
            return;
        }
        for name in ["recent.json", "library.json"] {
            let from = old.join(name);
            if from.is_file() && std::fs::create_dir_all(&self.config).is_ok() {
                let _ = std::fs::copy(from, self.config.join(name));
            }
        }
    }
}

#[tauri::command]
fn clipboard_write(app: tauri::AppHandle, text: String) -> Result<(), String> {
    app.clipboard().write_text(text).map_err(|e| e.to_string())
}

#[tauri::command]
fn window_title(window: WebviewWindow, title: String) -> Result<(), String> {
    window.set_title(&title).map_err(|e| e.to_string())
}

/// Once the editor is ready it must finish pending recordings and ask about unsaved work.
/// Until registration (or if the page went away) leave native close behaviour alone.
#[derive(Default)]
struct CloseGuard(Mutex<Option<tauri::ipc::Channel<()>>>);

impl CloseGuard {
    fn requested(&self) -> bool {
        self.0.lock().unwrap().as_ref().is_some_and(|handler| handler.send(()).is_ok())
    }
}

#[tauri::command]
fn window_watch_close(guard: tauri::State<'_, CloseGuard>, on_request: tauri::ipc::Channel<()>) {
    *guard.0.lock().unwrap() = Some(on_request);
}

#[tauri::command]
fn window_request_close(window: WebviewWindow) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
fn window_exit(app: tauri::AppHandle) {
    app.exit(0);
}

/// The app's own pages: tauri://localhost, http://tauri.localhost on Windows, and the dev server of `npm start`.
fn is_own_page(url: &Url, dev: bool) -> bool {
    match url.scheme() {
        "tauri" => true,
        "http" | "https" => url.host_str() == Some("tauri.localhost") || (dev && matches!(url.host_str(), Some("localhost" | "127.0.0.1"))),
        _ => url.as_str() == "about:blank",
    }
}

fn create_window(app: &App, args: &Args, data_dir: Option<PathBuf>) -> tauri::Result<()> {
    let size = args.value("size").and_then(|s| {
        let (w, h) = s.split_once('x')?;
        Some((w.parse().ok()?, h.parse().ok()?))
    });
    let (width, height) = size.unwrap_or((1600.0, 940.0));
    let test_run = args.is_test_run() && !args.flag("welcome");
    let handle = app.handle().clone();

    #[allow(unused_mut)]
    let mut script = format!("window.__OPENSTUDIO__ = {{ testRun: {test_run} }};");
    #[cfg(debug_assertions)]
    if args.is_test_run() {
        script += harness::FORWARD_CONSOLE;
    }

    let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("OpenStudio")
        .inner_size(width, height)
        .min_inner_size(960.0, 600.0)
        .background_color(Color(0x2d, 0x38, 0x3e, 0xff))
        .initialization_script(script)
        // the scheduler runs on timers: it must keep its pace while the window is hidden
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        // the page handles drops itself; Tauri's handler would swallow them (and all HTML drag and drop on Windows)
        .disable_drag_drop_handler()
        // the window only ever shows the app: a dropped file or a stray link must not navigate it away (and lose the
        // session); links open in the browser instead
        .on_navigation(|url| is_own_page(url, tauri::is_dev()))
        .on_new_window(move |url, _| {
            if matches!(url.scheme(), "http" | "https") {
                let _ = handle.opener().open_url(url.as_str(), None::<&str>);
            }
            NewWindowResponse::Deny
        })
        .on_page_load(|window, payload| {
            if payload.event() == PageLoadEvent::Started {
                window.state::<CloseGuard>().0.lock().unwrap().take();
                window.state::<bridge::Agents>().page_loading();
            }
        });
    if cfg!(windows) {
        // the first two are wry's defaults, which setting any arguments replaces
        builder = builder.additional_browser_args(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required \
             --disable-background-timer-throttling --disable-renderer-backgrounding",
        );
    }
    if let Some(dir) = data_dir {
        builder = builder.data_directory(dir.join("webview"));
    }
    let window = builder.build()?;

    #[cfg(target_os = "linux")]
    {
        // audio input is off by default in WebKitGTK
        let fake_input = cfg!(debug_assertions) && args.flag("fake-audio-input");
        window.with_webview(move |webview| {
            use webkit2gtk::{SettingsExt, WebViewExt};
            if let Some(settings) = WebViewExt::settings(&webview.inner()) {
                settings.set_enable_media_stream(true);
                settings.set_enable_mock_capture_devices(fake_input);
            }
        })?;
    }
    #[cfg(not(target_os = "linux"))]
    let _ = window;
    Ok(())
}

fn main() {
    let args = Args(std::env::args().skip(1).collect());
    updater::clean_up();

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        // audio input for recording (Options → Record → Audio); nothing else a page could ask for
        .on_permission_request(|_, kind| match kind {
            PermissionKind::Microphone => PermissionResponse::Allow,
            _ => PermissionResponse::Deny,
        })
        .manage(CloseGuard::default())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.state::<CloseGuard>().requested() {
                    api.prevent_close();
                }
            }
        })
        .manage(args.clone())
        .manage(bridge::Agents::default())
        .manage(midi::Midi::default())
        .manage(updater::Updates::default());
    #[cfg(debug_assertions)]
    let builder = builder.manage(harness::Harness::default());

    builder
        .invoke_handler(tauri::generate_handler![
            clipboard_write,
            window_title,
            window_watch_close,
            window_request_close,
            window_exit,
            files::project_open,
            files::project_save,
            files::recent_list,
            files::recent_open,
            files::recent_clear,
            files::file_read,
            files::sample_open,
            files::flp_samples,
            files::file_write,
            files::dir_pick,
            files::dir_write,
            files::export_begin,
            files::export_end,
            files::lib_folders,
            files::lib_add,
            files::lib_remove,
            files::lib_list,
            files::lib_read,
            midi::midi_open,
            updater::update_info,
            updater::update_check,
            updater::update_install,
            updater::update_cancel,
            updater::update_restart,
            updater::update_open_release,
            bridge::agent_info,
            bridge::agent_set_access,
            bridge::agent_register,
            bridge::agent_result,
            bridge::agent_read_file,
            bridge::agent_write_file,
            #[cfg(debug_assertions)]
            harness::dev_log,
            #[cfg(debug_assertions)]
            harness::dev_result,
        ])
        .setup(move |app| {
            let data_dir = args.value("user-data-dir").map(PathBuf::from);
            let dirs = Dirs { config: data_dir.clone().map_or_else(|| app.path().app_config_dir(), Ok)? };
            if data_dir.is_none() {
                dirs.adopt_electron_settings(&app.path().config_dir()?.join("openstudio"));
            }
            app.manage(files::Files::load(&dirs));
            app.manage(dirs);
            create_window(app, &args, data_dir)?;
            let port = args.mcp_port(|name| std::env::var(name).ok());
            tauri::async_runtime::spawn(bridge::start(app.handle().clone(), port));
            #[cfg(debug_assertions)]
            tauri::async_runtime::spawn(harness::run(app.handle().clone(), args.clone()));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("OpenStudio could not start")
        .run(|app, event| {
            // macOS Quit can bypass the window close event. Explicit exits (confirmed
            // close, updater restart or the debug harness) already have an exit code.
            if let tauri::RunEvent::ExitRequested { code: None, api, .. } = event {
                if app.get_webview_window("main").is_some() && app.state::<CloseGuard>().requested() {
                    api.prevent_exit();
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Args {
        Args(list.iter().map(|s| s.to_string()).collect())
    }

    #[test]
    fn the_mcp_port_comes_from_the_switch_then_the_environment() {
        let none = |_: &str| None;
        let env = |name: &str| (name == "OPENSTUDIO_MCP_PORT").then(|| "7000".to_string());
        assert_eq!(args(&[]).mcp_port(none), Some(bridge::DEFAULT_PORT));
        assert_eq!(args(&[]).mcp_port(env), Some(7000));
        assert_eq!(args(&["--mcp-port=0"]).mcp_port(env), Some(0));
        assert_eq!(args(&["--mcp-port=lots"]).mcp_port(none), Some(bridge::DEFAULT_PORT));
        assert_eq!(args(&["--no-mcp"]).mcp_port(env), None);
        assert_eq!(args(&[]).mcp_port(|name| (name == "OPENSTUDIO_MCP").then(|| "0".into())), None);
    }

    #[test]
    fn the_window_only_shows_the_app() {
        let own = |u: &str, dev| is_own_page(&Url::parse(u).unwrap(), dev);
        assert!(own("tauri://localhost/index.html", false) && own("http://tauri.localhost/", false));
        assert!(own("http://127.0.0.1:1430/", true) && !own("http://127.0.0.1:1430/", false));
        assert!(!own("https://example.com/", true) && !own("file:///etc/passwd", true) && !own("https://tauri.localhost.evil.example/", false));
    }

    #[test]
    fn settings_of_the_electron_version_are_adopted_once() {
        let tmp = tempfile::tempdir().unwrap();
        let old = tmp.path().join("old");
        std::fs::create_dir(&old).unwrap();
        std::fs::write(old.join("recent.json"), r#"["/a.osp"]"#).unwrap();
        let dirs = Dirs { config: tmp.path().join("new") };
        dirs.adopt_electron_settings(&old);
        assert_eq!(std::fs::read_to_string(dirs.config.join("recent.json")).unwrap(), r#"["/a.osp"]"#);
        std::fs::write(old.join("recent.json"), "[]").unwrap();
        dirs.adopt_electron_settings(&old);
        assert_eq!(std::fs::read_to_string(dirs.config.join("recent.json")).unwrap(), r#"["/a.osp"]"#);
    }
}
