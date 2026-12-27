//! Everything the window may do with files. The page never gets general file access: it can read what the user picked
//! in a dialog, projects on the recent list, samples an opened FL Studio project refers to, and audio inside the
//! sample folders the user added — and write where a save dialog (or the folder picked for stems) points.

use std::collections::{HashMap, HashSet};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{Manager, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath};
use tokio::sync::oneshot;

use crate::Dirs;

const AUDIO_EXT: [&str; 8] = ["wav", "mp3", "ogg", "flac", "aif", "aiff", "m4a", "aac"];
const MAX_SAMPLE: u64 = 512 * 1024 * 1024;
const MAX_RECENT: usize = 12;

type Result<T> = std::result::Result<T, String>;

#[derive(Default)]
pub struct Files {
    recent: Mutex<Vec<String>>,
    library: Mutex<Vec<String>>,
    /// Files the page was just told about and may read, once each.
    granted: Mutex<HashSet<PathBuf>>,
    /// The folder of the FL Studio project that was opened last: only its sample references may be resolved.
    flp_dir: Mutex<Option<PathBuf>>,
    /// The folder picked last for an export that writes several files.
    export_dir: Mutex<Option<PathBuf>>,
    /// A cancelled multi-track export drops its staged files without touching the previous mix.
    exports: Mutex<HashMap<u64, Vec<StagedFile>>>,
    next_export: AtomicU64,
}

impl Files {
    pub fn load(dirs: &Dirs) -> Self {
        let read = |name: &str| -> Option<Value> { serde_json::from_slice(&std::fs::read(dirs.config.join(name)).ok()?).ok() };
        let strings = |v: Option<&Value>| -> Vec<String> {
            v.and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
        };
        let files = Files::default();
        *files.recent.lock().unwrap() = strings(read("recent.json").as_ref());
        *files.library.lock().unwrap() = strings(read("library.json").as_ref().and_then(|v| v.get("folders")));
        files
    }

    fn grant(&self, path: &Path) {
        self.granted.lock().unwrap().insert(path.to_path_buf());
    }

    async fn remember(&self, dirs: &Dirs, file: &Path) {
        let name = to_str(file);
        let list = {
            let mut recent = self.recent.lock().unwrap();
            recent.retain(|f| *f != name);
            recent.insert(0, name);
            recent.truncate(MAX_RECENT);
            recent.clone()
        };
        save_json(dirs, "recent.json", &json!(list)).await;
    }

    async fn save_library(&self, dirs: &Dirs) -> Vec<String> {
        let list = self.library.lock().unwrap().clone();
        save_json(dirs, "library.json", &json!({ "folders": list })).await;
        list
    }

    /// The real path of `p` if it is inside one of the sample folders.
    fn in_library(&self, p: &str) -> Option<PathBuf> {
        let real = std::fs::canonicalize(p).ok()?;
        let roots = self.library.lock().unwrap().clone();
        roots.iter().filter_map(|r| std::fs::canonicalize(r).ok()).any(|r| real.starts_with(r)).then_some(real)
    }
}

async fn save_json(dirs: &Dirs, name: &str, value: &Value) {
    let _ = tokio::fs::create_dir_all(&dirs.config).await;
    if let Err(err) = write_file(&dirs.config.join(name), value.to_string().into_bytes()).await {
        eprintln!("Could not save {name}: {err}");
    }
}

fn to_str(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

fn file_name(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

fn has_ext(p: &Path, list: &[&str]) -> bool {
    p.extension().and_then(|e| e.to_str()).is_some_and(|e| list.iter().any(|x| x.eq_ignore_ascii_case(e)))
}

pub fn describe(path: &Path, err: std::io::Error) -> String {
    format!("{}: {err}", path.display())
}

// ---------------------------------------------------------------- request bodies
// File contents cross the bridge as raw bytes (not JSON); what goes with them is in a header, as URI-encoded JSON.

pub fn request_parts<T: for<'de> Deserialize<'de>>(request: &Request<'_>) -> Result<(T, Vec<u8>)> {
    let header = request.headers().get("x-meta").and_then(|h| h.to_str().ok()).ok_or("Missing request details")?;
    let text = percent_encoding::percent_decode_str(header).decode_utf8().map_err(|e| e.to_string())?;
    let meta = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let data = match request.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        // the bridge falls back to JSON when the webview can't post binary bodies
        InvokeBody::Json(v) => serde_json::from_value(v.clone()).map_err(|_| "Expected binary data")?,
    };
    Ok((meta, data))
}

// ---------------------------------------------------------------- dialogs
#[derive(Deserialize)]
pub struct Filter {
    name: String,
    extensions: Vec<String>,
}

fn dialog(window: &WebviewWindow) -> FileDialogBuilder<tauri::Wry> {
    window.dialog().file().set_parent(window)
}

async fn ask<T: Send + 'static>(show: impl FnOnce(Box<dyn FnOnce(T) + Send>)) -> Option<T> {
    let (tx, rx) = oneshot::channel();
    show(Box::new(move |res| {
        let _ = tx.send(res);
    }));
    rx.await.ok()
}

fn path_of(p: FilePath) -> Result<PathBuf> {
    p.into_path().map_err(|e| e.to_string())
}

async fn ask_save(window: &WebviewWindow, name: &str, filters: &[Filter]) -> Result<Option<PathBuf>> {
    let mut d = dialog(window).set_file_name(name.replace(['/', '\\'], "_"));
    for f in filters {
        d = d.add_filter(&f.name, &f.extensions.iter().map(String::as_str).collect::<Vec<_>>());
    }
    let Some(picked) = ask(|done| d.save_file(done)).await.flatten() else { return Ok(None) };
    let ext = filters.first().and_then(|f| f.extensions.first());
    with_extension(path_of(picked)?, ext.map(String::as_str)).map(Some)
}

/// Not every platform's dialog adds the file type's extension to a name typed without one.
fn with_extension(path: PathBuf, ext: Option<&str>) -> Result<PathBuf> {
    let (None, Some(ext)) = (path.extension(), ext) else { return Ok(path) };
    let full = path.with_extension(ext);
    // the dialog asked about replacing the name that was typed, not this one
    if full.exists() {
        return Err(format!("{} already exists. Choose it in the dialog to replace it.", file_name(&full)));
    }
    Ok(full)
}

// ---------------------------------------------------------------- projects
#[derive(Serialize)]
pub struct Opened {
    path: String,
    kind: &'static str,
}

/// Tell the page about a project it may now read (with `file_read`).
async fn open_project(files: &Files, dirs: &Dirs, path: PathBuf) -> Result<Opened> {
    tokio::fs::metadata(&path).await.map_err(|e| describe(&path, e))?;
    let flp = has_ext(&path, &["flp", "zip"]);
    *files.flp_dir.lock().unwrap() = if has_ext(&path, &["flp"]) { path.parent().map(Path::to_path_buf) } else { None };
    files.grant(&path);
    files.remember(dirs, &path).await;
    Ok(Opened { path: to_str(&path), kind: if flp { "flp" } else { "osp" } })
}

#[tauri::command]
pub async fn project_open(window: WebviewWindow, files: State<'_, Files>, dirs: State<'_, Dirs>) -> Result<Option<Opened>> {
    let d = dialog(&window)
        .add_filter("Projects", &["osp", "flp", "zip", "json"])
        .add_filter("OpenStudio project", &["osp", "json"])
        .add_filter("FL Studio project", &["flp", "zip"]);
    match ask(|done| d.pick_file(done)).await.flatten() {
        Some(p) => open_project(&files, &dirs, path_of(p)?).await.map(Some),
        None => Ok(None),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveProject {
    suggested_name: String,
    #[serde(default)]
    force_dialog: bool,
    known_path: Option<String>,
}

#[tauri::command]
pub async fn project_save(window: WebviewWindow, request: Request<'_>, files: State<'_, Files>, dirs: State<'_, Dirs>) -> Result<Option<String>> {
    let (meta, data) = request_parts::<SaveProject>(&request)?;
    let target = match meta.known_path.filter(|p| !meta.force_dialog && !p.is_empty()) {
        Some(p) => resolve_user_path(&p)?,
        None => {
            let filters = [Filter { name: "OpenStudio project".into(), extensions: vec!["osp".into()] }];
            match ask_save(&window, &meta.suggested_name, &filters).await? {
                Some(p) => p,
                None => return Ok(None),
            }
        }
    };
    write_file(&target, data).await?;
    files.remember(&dirs, &target).await;
    Ok(Some(to_str(&target)))
}

/// Keep the original intact on a short write, full disk or failed rename. Each writer
/// owns a unique file on the destination filesystem, cleaned up on every error path.
fn replace_file(target: &Path, write: impl FnOnce(&mut std::fs::File) -> io::Result<()>) -> io::Result<()> {
    stage_file(target, write)?.publish()
}

struct StagedFile {
    temp: tempfile::TempPath,
    real: PathBuf,
}

impl StagedFile {
    fn publish(self) -> io::Result<()> {
        self.temp.persist(self.real).map_err(|err| err.error)
    }
}

fn stage_file(target: &Path, write: impl FnOnce(&mut std::fs::File) -> io::Result<()>) -> io::Result<StagedFile> {
    // Follow an existing symlink, but never replace a dangling one.
    let real = match std::fs::symlink_metadata(target) {
        Ok(meta) if meta.is_symlink() => std::fs::canonicalize(target)?,
        Ok(_) => target.to_owned(),
        Err(e) if e.kind() == io::ErrorKind::NotFound => target.to_owned(),
        Err(e) => return Err(e),
    };
    let parent = real.parent().ok_or_else(|| io::Error::other("Choose a file name"))?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    match std::fs::metadata(&real) {
        Ok(meta) => {
            if !meta.is_file() || meta.permissions().readonly() {
                return Err(io::Error::new(io::ErrorKind::PermissionDenied, "Choose a writable file"));
            }
            temp.as_file().set_permissions(meta.permissions())?;
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    write(temp.as_file_mut())?;
    temp.as_file().sync_all()?;
    Ok(StagedFile { temp: temp.into_temp_path(), real })
}

pub async fn write_file(target: &Path, data: Vec<u8>) -> Result<()> {
    let path = target.to_owned();
    tokio::task::spawn_blocking(move || replace_file(&path, |f| f.write_all(&data))).await.map_err(|e| e.to_string())?.map_err(|e| describe(target, e))
}

#[tauri::command]
pub async fn recent_list(files: State<'_, Files>) -> Result<Vec<String>> {
    let list = files.recent.lock().unwrap().clone();
    Ok(list.into_iter().filter(|f| Path::new(f).is_file()).collect())
}

/// Only projects that are on the list can be opened this way.
#[tauri::command]
pub async fn recent_open(file: String, files: State<'_, Files>, dirs: State<'_, Dirs>) -> Result<Option<Opened>> {
    let path = PathBuf::from(&file);
    if !files.recent.lock().unwrap().contains(&file) || !path.is_file() {
        return Ok(None);
    }
    open_project(&files, &dirs, path).await.map(Some)
}

#[tauri::command]
pub async fn recent_clear(files: State<'_, Files>, dirs: State<'_, Dirs>) -> Result<Vec<String>> {
    files.recent.lock().unwrap().clear();
    save_json(&dirs, "recent.json", &json!([])).await;
    Ok(vec![])
}

/// Put the same bound on a picked ZIP and an agent ZIP before allocating
/// the IPC response. The reader checks expanded sizes separately.
pub async fn read_contents(path: &Path) -> Result<Response> {
    if has_ext(path, &["zip"]) && tokio::fs::metadata(path).await.map_err(|e| describe(path, e))?.len() > 1024 * 1024 * 1024 {
        return Err("The ZIP is larger than 1 GiB. Open the uncompressed FLP instead.".into());
    }
    tokio::fs::read(path).await.map(Response::new).map_err(|e| describe(path, e))
}

/// The contents of a file the page was told about by another command.
#[tauri::command]
pub async fn file_read(path: String, files: State<'_, Files>) -> Result<Response> {
    let path = PathBuf::from(path);
    if !files.granted.lock().unwrap().remove(&path) {
        return Err("That file was not picked by the user".into());
    }
    read_contents(&path).await
}

// ---------------------------------------------------------------- samples
#[derive(Serialize)]
pub struct Sample {
    #[serde(rename = "ref")]
    reference: String,
    name: String,
    path: String,
}

#[tauri::command]
pub async fn sample_open(window: WebviewWindow, files: State<'_, Files>) -> Result<Vec<Sample>> {
    let d = dialog(&window).add_filter("Audio", &AUDIO_EXT);
    let picked = ask(|done| d.pick_files(done)).await.flatten().unwrap_or_default();
    picked
        .into_iter()
        .map(|p| {
            let p = path_of(p)?;
            files.grant(&p);
            Ok(Sample { reference: to_str(&p), name: file_name(&p), path: to_str(&p) })
        })
        .collect()
}

/// FL Studio installs on this computer as (factory data, user data), for samples referenced as %FLStudioFactoryData%
/// / %FLStudioUserData%.
fn fl_roots(documents: Option<PathBuf>) -> Vec<(PathBuf, PathBuf)> {
    let user = documents.unwrap_or_default().join("Image-Line").join("FL Studio");
    let dirs: Vec<PathBuf> = if cfg!(windows) {
        ["ProgramFiles", "ProgramFiles(x86)"].iter().filter_map(std::env::var_os).map(|p| PathBuf::from(p).join("Image-Line")).collect()
    } else if cfg!(target_os = "macos") {
        vec!["/Applications".into()]
    } else {
        vec![]
    };
    let inner = if cfg!(target_os = "macos") { "Contents/Resources/FL" } else { "" };
    dirs.iter()
        .filter_map(|d| std::fs::read_dir(d).ok())
        .flat_map(|entries| entries.flatten())
        .filter(|e| e.file_name().to_string_lossy().to_lowercase().starts_with("fl studio"))
        .map(|e| (e.path().join(inner), user.clone()))
        .collect()
}

/// Where a sample an .flp refers to might be on this computer: the path itself, or beside / below the project.
fn find_sample(raw: &str, project_dir: &Path, roots: &[(PathBuf, PathBuf)]) -> Option<PathBuf> {
    let base = raw.rsplit(['/', '\\']).next()?;
    if !has_ext(Path::new(base), &AUDIO_EXT) {
        return None;
    }
    let mut candidates = Vec::new();
    if raw.contains('%') {
        let lower = raw.to_lowercase();
        for (factory, user) in roots {
            for (token, root) in [("%flstudiofactorydata%", factory), ("%flstudiouserdata%", user)] {
                if lower.starts_with(token) {
                    candidates.push(raw[token.len()..].split(['/', '\\']).filter(|s| !s.is_empty()).fold(root.clone(), |p, s| p.join(s)));
                }
            }
        }
    } else {
        candidates.push(PathBuf::from(raw));
    }
    // FL's "export project data files" keeps samples beside the project, often in a sub-folder
    candidates.push(project_dir.join(base));
    for sub in ["Samples", "samples", "Audio", "audio", "Data", "Recorded", "Rendered", "Sliced audio"] {
        candidates.push(project_dir.join(sub).join(base));
    }
    candidates.into_iter().find(|c| std::fs::metadata(c).is_ok_and(|m| m.is_file() && m.len() < MAX_SAMPLE))
}

#[tauri::command]
pub async fn flp_samples(window: WebviewWindow, paths: Vec<String>, files: State<'_, Files>) -> Result<Vec<Sample>> {
    let Some(dir) = files.flp_dir.lock().unwrap().clone() else { return Ok(vec![]) };
    let roots = fl_roots(window.path().document_dir().ok());
    Ok(paths
        .into_iter()
        .take(500)
        .filter_map(|raw| {
            let file = find_sample(&raw, &dir, &roots)?;
            files.grant(&file);
            Some(Sample { name: file_name(&file), path: to_str(&file), reference: raw })
        })
        .collect())
}

// ---------------------------------------------------------------- exports
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WriteFile {
    suggested_name: String,
    #[serde(default)]
    filters: Vec<Filter>,
}

#[tauri::command]
pub async fn file_write(window: WebviewWindow, request: Request<'_>) -> Result<Option<String>> {
    let (meta, data) = request_parts::<WriteFile>(&request)?;
    let Some(target) = ask_save(&window, &meta.suggested_name, &meta.filters).await? else { return Ok(None) };
    write_file(&target, data).await?;
    Ok(Some(to_str(&target)))
}

#[tauri::command]
pub async fn dir_pick(window: WebviewWindow, title: Option<String>, files: State<'_, Files>) -> Result<Option<String>> {
    let d = dialog(&window).set_title(title.unwrap_or_else(|| "Choose a folder".into())).set_can_create_directories(true);
    let Some(picked) = ask(|done| d.pick_folder(done)).await.flatten() else { return Ok(None) };
    let dir = path_of(picked)?;
    *files.export_dir.lock().unwrap() = Some(dir.clone());
    Ok(Some(to_str(&dir)))
}

impl Files {
    fn begin_export(&self) -> u64 {
        let id = self.next_export.fetch_add(1, Ordering::Relaxed);
        self.exports.lock().unwrap().insert(id, Vec::new());
        id
    }

    // Only called after the destination has been authorized by the respective file bridge.
    pub async fn write_export(&self, target: &Path, data: Vec<u8>, batch: Option<u64>) -> Result<()> {
        let Some(id) = batch else { return write_file(target, data).await };
        let path = target.to_owned();
        let staged = tokio::task::spawn_blocking(move || stage_file(&path, |f| f.write_all(&data)))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| describe(target, e))?;
        let mut exports = self.exports.lock().unwrap();
        let files = exports.get_mut(&id).ok_or("That export has finished")?;
        if files.iter().any(|f| f.real == staged.real) {
            return Err(format!("Two stems would overwrite the same file ({})", target.display()));
        }
        files.push(staged);
        Ok(())
    }

    async fn end_export(&self, batch: u64, publish: bool) -> Result<()> {
        let files = self.exports.lock().unwrap().remove(&batch).ok_or("That export has finished")?;
        tokio::task::spawn_blocking(move || {
            if publish {
                let total = files.len();
                for (i, file) in files.into_iter().enumerate() {
                    let path = file.real.clone();
                    file.publish().map_err(|e| format!("Saved {i} of {total} files. {}", describe(&path, e)))?;
                }
            }
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())?
    }
}

#[tauri::command]
pub fn export_begin(files: State<'_, Files>) -> u64 {
    files.begin_export()
}

#[tauri::command]
pub async fn export_end(files: State<'_, Files>, batch: u64, publish: bool) -> Result<()> {
    files.end_export(batch, publish).await
}

#[derive(Deserialize)]
struct WriteInDir {
    batch: Option<u64>,
    dir: String,
    name: String,
}

/// A plain file name for an exported file, or None if it can't be one.
fn export_name(name: &str) -> Option<String> {
    let base: String = name.chars().map(|c| if c.is_control() || "\\/:*?\"<>|".contains(c) { '_' } else { c }).collect();
    let (stem, ext) = base.rsplit_once('.')?;
    let ext = ext.to_lowercase();
    if !matches!(ext.as_str(), "wav" | "flac" | "mp3" | "mid") || stem.is_empty() || stem.starts_with('.') {
        return None;
    }
    // Keep the extension and respect both the character and byte limits of a file name.
    let mut stem: String = stem.chars().take(119 - ext.len()).collect();
    while stem.len() + 1 + ext.len() > 255 {
        stem.pop();
    }
    Some(format!("{stem}.{ext}"))
}

#[tauri::command]
pub async fn dir_write(request: Request<'_>, files: State<'_, Files>) -> Result<String> {
    let (meta, data) = request_parts::<WriteInDir>(&request)?;
    let dir = files.export_dir.lock().unwrap().clone().filter(|d| to_str(d) == meta.dir).ok_or("Pick the export folder first")?;
    let file = dir.join(export_name(&meta.name).ok_or("Invalid file name")?);
    files.write_export(&file, data, meta.batch).await?;
    Ok(to_str(&file))
}

// ---------------------------------------------------------------- sample library (browser → Sample folders)
#[derive(Serialize)]
pub struct Entry {
    name: String,
    path: String,
    dir: bool,
}

#[tauri::command]
pub async fn lib_folders(files: State<'_, Files>) -> Result<Vec<String>> {
    Ok(files.library.lock().unwrap().clone())
}

#[tauri::command]
pub async fn lib_add(window: WebviewWindow, files: State<'_, Files>, dirs: State<'_, Dirs>) -> Result<Vec<String>> {
    let d = dialog(&window).set_title("Add a sample folder to the browser");
    if let Some(picked) = ask(|done| d.pick_folder(done)).await.flatten() {
        let dir = to_str(&path_of(picked)?);
        let mut list = files.library.lock().unwrap();
        if !list.contains(&dir) {
            list.push(dir);
        }
    }
    Ok(files.save_library(&dirs).await)
}

#[tauri::command]
pub async fn lib_remove(path: String, files: State<'_, Files>, dirs: State<'_, Dirs>) -> Result<Vec<String>> {
    files.library.lock().unwrap().retain(|f| *f != path);
    Ok(files.save_library(&dirs).await)
}

// Use the path chosen in the folder picker for labels and drag/drop.
// Resolve it again when opening a sample. Never recurse down a symlink,
// even one that happens to point to another approved folder.
fn library_entries(real: &Path, dir: &Path) -> Result<Vec<Entry>> {
    let entries = std::fs::read_dir(real).map_err(|e| describe(real, e))?;
    let mut out = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| describe(real, e))?;
        let Ok(name) = entry.file_name().into_string() else { continue };
        if name.starts_with('.') {
            continue;
        }
        let Ok(kind) = entry.file_type() else { continue };
        let is_dir = kind.is_dir();
        if !is_dir && (!(kind.is_file() || kind.is_symlink()) || !has_ext(Path::new(&name), &AUDIO_EXT)) {
            continue;
        }
        out.push(Entry { path: to_str(&dir.join(&name)), name, dir: is_dir });
    }
    Ok(out)
}

#[tauri::command]
pub async fn lib_list(dir: String, files: State<'_, Files>) -> Result<Vec<Entry>> {
    let real = files.in_library(&dir).ok_or("Not in a sample folder")?;
    // Large sample packs can have tens of thousands of files in one
    // folder. Leave the async runtime free for playback and MCP requests.
    tokio::task::spawn_blocking(move || library_entries(&real, Path::new(&dir))).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn lib_read(file: String, files: State<'_, Files>) -> Result<Response> {
    let real = files.in_library(&file).filter(|p| has_ext(p, &AUDIO_EXT)).ok_or("Not an audio file in a sample folder")?;
    let meta = tokio::fs::metadata(&real).await.map_err(|e| describe(&real, e))?;
    if !meta.is_file() {
        return Err("That path is not a sample file".into());
    }
    if meta.len() > MAX_SAMPLE {
        return Err("That file is too large".into());
    }
    tokio::fs::read(&real).await.map(Response::new).map_err(|e| describe(&real, e))
}

// ---------------------------------------------------------------- paths given by agents
/// An absolute path from text an agent (or an older project record) supplied; "~" is the home folder.
pub fn resolve_user_path(p: &str) -> Result<PathBuf> {
    if p.is_empty() {
        return Err("A file path is required".into());
    }
    let full = match p.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with(['/', '\\']) => {
            let home = std::env::home_dir().ok_or("The home folder is unknown")?;
            home.join(rest.trim_start_matches(['/', '\\']))
        }
        _ => PathBuf::from(p),
    };
    if !full.is_absolute() {
        return Err(format!("Use an absolute path (got \"{p}\")"));
    }
    // resolve "." and ".." in the text, as the path is shown to the user and kept in the project
    let mut out = PathBuf::new();
    for part in full.components() {
        match part {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            other => out.push(other),
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_paths_are_absolute_and_expand_home() {
        let home = std::env::home_dir().unwrap();
        assert_eq!(resolve_user_path("~/a/song.osp").unwrap(), home.join("a").join("song.osp"));
        assert_eq!(resolve_user_path("~").unwrap(), home);
        assert!(resolve_user_path("song.osp").unwrap_err().contains("absolute"));
        assert!(resolve_user_path("~other/song.osp").is_err());
        assert!(resolve_user_path("").is_err());
        let up = home.join("a").join("..").join("b.osp");
        assert_eq!(resolve_user_path(up.to_str().unwrap()).unwrap(), home.join("b.osp"));
    }

    #[test]
    fn export_names_cannot_leave_the_folder() {
        assert_eq!(export_name("Song - 01 Kick.wav").as_deref(), Some("Song - 01 Kick.wav"));
        assert_eq!(export_name("../../etc/x.wav"), None);
        assert_eq!(export_name("a/b\\c.WAV").as_deref(), Some("a_b_c.wav"));
        assert_eq!(export_name("Mix.FLAC").as_deref(), Some("Mix.flac"));
        assert_eq!(export_name("Preview.mp3").as_deref(), Some("Preview.mp3"));
        let unicode = export_name(&format!("{}.flac", "🎧".repeat(180))).unwrap();
        assert!(unicode.ends_with(".flac") && unicode.len() <= 255);
        assert_eq!(export_name("run.sh"), None);
        assert_eq!(export_name(".wav"), None);
        let long = export_name(&format!("{}.wav", "x".repeat(300))).unwrap();
        assert!(long.ends_with(".wav") && long.len() == 120);
    }

    #[test]
    fn large_sample_folders_are_complete_and_do_not_recurse_through_links() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for i in 0..3002 {
            std::fs::write(root.join(format!("Kit {i}.WAV")), []).unwrap();
        }
        for other in [".hidden.wav", "notes.txt", "cover.png"] {
            std::fs::write(root.join(other), []).unwrap();
        }
        std::fs::create_dir(root.join("Kits")).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(root, root.join("Loop")).unwrap();
        let label = Path::new("Selected");
        let list = library_entries(root, label).unwrap();
        assert_eq!(list.len(), 3003);
        assert!(list.iter().any(|e| e.dir && e.name == "Kits"));
        assert!(list.iter().all(|e| Path::new(&e.path).starts_with(label)));
    }

    #[test]
    fn the_library_only_opens_its_own_folders() {
        let tmp = tempfile::tempdir().unwrap();
        let (lib, other) = (tmp.path().join("lib"), tmp.path().join("lib-other"));
        std::fs::create_dir_all(lib.join("drums")).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(lib.join("drums/kick.wav"), b"x").unwrap();
        std::fs::write(other.join("secret.wav"), b"x").unwrap();
        let files = Files::default();
        files.library.lock().unwrap().push(to_str(&lib));
        assert!(files.in_library(&to_str(&lib.join("drums/kick.wav"))).is_some());
        assert!(files.in_library(&to_str(&lib)).is_some());
        assert!(files.in_library(&to_str(&other.join("secret.wav"))).is_none());
        assert!(files.in_library(&to_str(&lib.join("../lib-other/secret.wav"))).is_none());
        assert!(files.in_library(&to_str(&lib.join("missing.wav"))).is_none());
    }

    #[test]
    fn samples_of_an_flp_are_found_beside_it_or_in_fl_studio() {
        let tmp = tempfile::tempdir().unwrap();
        let project = tmp.path().join("project");
        let factory = tmp.path().join("fl");
        std::fs::create_dir_all(project.join("Samples")).unwrap();
        std::fs::create_dir_all(factory.join("Data/Patches")).unwrap();
        std::fs::write(project.join("Samples/clap.wav"), b"x").unwrap();
        std::fs::write(project.join("notes.txt"), b"x").unwrap();
        std::fs::write(factory.join("Data/Patches/kick.wav"), b"x").unwrap();
        let roots = [(factory.clone(), tmp.path().join("user"))];
        assert_eq!(find_sample("C:\\Old\\clap.wav", &project, &roots), Some(project.join("Samples/clap.wav")));
        assert_eq!(find_sample("%FLStudioFactoryData%\\Data\\Patches\\kick.wav", &project, &roots), Some(factory.join("Data/Patches/kick.wav")));
        assert_eq!(find_sample("C:\\Old\\notes.txt", &project, &roots), None);
        assert_eq!(find_sample("C:\\Old\\gone.wav", &project, &roots), None);
    }

    #[tokio::test]
    async fn staged_stems_publish_after_the_whole_render_and_cancel_cleanly() {
        let tmp = tempfile::tempdir().unwrap();
        let files = Files::default();
        let master = tmp.path().join("Master.wav");
        let insert = tmp.path().join("01 Kick.wav");
        std::fs::write(&master, b"old").unwrap();
        for publish in [false, true] {
            let batch = files.begin_export();
            files.write_export(&master, b"new".to_vec(), Some(batch)).await.unwrap();
            files.write_export(&insert, b"kick".to_vec(), Some(batch)).await.unwrap();
            assert_eq!(std::fs::read(&master).unwrap(), b"old");
            assert!(!insert.exists());
            files.end_export(batch, publish).await.unwrap();
            assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), if publish { 2 } else { 1 });
            assert!(files.end_export(batch, true).await.is_err());
        }
        assert_eq!(std::fs::read(&master).unwrap(), b"new");
        assert_eq!(std::fs::read(&insert).unwrap(), b"kick");
    }

    #[tokio::test]
    async fn a_stem_name_collision_or_failed_write_can_be_discarded() {
        let tmp = tempfile::tempdir().unwrap();
        let files = Files::default();
        let batch = files.begin_export();
        let out = tmp.path().join("mix.wav");
        files.write_export(&out, b"one".to_vec(), Some(batch)).await.unwrap();
        assert!(files.write_export(&out, b"two".to_vec(), Some(batch)).await.is_err());
        assert!(files.write_export(&tmp.path().join("missing/stem.wav"), vec![], Some(batch)).await.is_err());
        files.end_export(batch, false).await.unwrap();
        assert!(files.write_export(&out, vec![], Some(batch)).await.is_err());
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn saving_replaces_the_file_and_leaves_nothing_behind() {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("song.osp");
        write_file(&file, b"one".to_vec()).await.unwrap();
        write_file(&file, b"two".to_vec()).await.unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"two");
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 1);
        assert!(write_file(&tmp.path().join("missing/song.osp"), b"x".to_vec()).await.unwrap_err().contains("song.osp"));
    }

    #[tokio::test]
    async fn saves_do_not_reuse_an_existing_staging_file() {
        let tmp = tempfile::tempdir().unwrap();
        let existing = tmp.path().join(".song.osp.saving");
        std::fs::write(&existing, b"another save").unwrap();
        write_file(&tmp.path().join("song.osp"), b"mine".to_vec()).await.unwrap();
        assert_eq!(std::fs::read(existing).unwrap(), b"another save");
    }

    #[test]
    fn partial_writes_never_truncate_the_original() {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("project.osp");
        std::fs::write(&file, b"original").unwrap();
        let result = replace_file(&file, |writer| {
            writer.write_all(b"partial")?;
            Err(io::Error::other("out of space"))
        });
        assert_eq!(result.unwrap_err().to_string(), "out of space");
        assert_eq!(std::fs::read(file).unwrap(), b"original");
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn saving_through_a_link_preserves_the_link_and_file_mode() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("original.osp");
        let link = tmp.path().join("link.osp");
        symlink(&file, &link).unwrap();
        assert!(write_file(&link, vec![1]).await.is_err());
        std::fs::write(&file, b"one").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o640)).unwrap();
        write_file(&link, b"two".to_vec()).await.unwrap();
        assert!(link.is_symlink());
        assert_eq!(std::fs::read(&file).unwrap(), b"two");
        assert_eq!(std::fs::metadata(file).unwrap().permissions().mode() & 0o777, 0o640);
    }

    #[test]
    fn saved_files_get_an_extension_but_never_replace_silently() {
        let tmp = tempfile::tempdir().unwrap();
        let typed = tmp.path().join("song");
        assert_eq!(with_extension(typed.clone(), Some("osp")).unwrap(), tmp.path().join("song.osp"));
        assert_eq!(with_extension(tmp.path().join("a.mid"), Some("osp")).unwrap(), tmp.path().join("a.mid"));
        std::fs::write(tmp.path().join("song.osp"), b"x").unwrap();
        assert!(with_extension(typed, Some("osp")).is_err());
    }
}
