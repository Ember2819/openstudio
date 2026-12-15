//! In-app updates: finds the newest GitHub release, picks the package made for this platform and architecture,
//! downloads it with checksum verification and puts it in place. The page never supplies URLs: it can only ask for a
//! check, then install whatever that check found (src/ui/updater.js).
//!
//! Tauri's own updater is not used because it needs signed artifacts and a manifest; releases here are plain files
//! whose SHA-256 digests GitHub publishes.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use futures_util::{Stream, StreamExt};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;
use url::Url;

use crate::Args;

const REPO: &str = "Ember2819/openstudio";
const USER_AGENT: &str = "OpenStudio-updater";

type Result<T> = std::result::Result<T, String>;

/// The CI run that built this copy; None for a development build.
fn build_number() -> Option<u64> {
    option_env!("OPENSTUDIO_BUILD").and_then(|b| b.parse().ok())
}

// ---------------------------------------------------------------- releases
/// A version and the build number within it: releases are tagged `v1.2.3` (or, long ago, `v1.2.3-build4`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Build {
    version: (u64, u64, u64),
    build: u64,
}

fn parse_tag(tag: &str) -> Option<Build> {
    let tag = tag.trim();
    let tag = tag.strip_prefix('v').unwrap_or(tag);
    let (version, build) = match tag.split_once("-build") {
        Some((v, b)) => (v, b.parse().ok()?),
        None => (tag, 0),
    };
    let parts: Vec<u64> = version.split('.').map(|p| p.parse().ok()).collect::<Option<_>>()?;
    let [major, minor, patch] = parts[..] else { return None };
    Some(Build { version: (major, minor, patch), build })
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    name: Option<String>,
    html_url: String,
    #[serde(default)]
    assets: Vec<ReleaseAsset>,
}

#[derive(Deserialize)]
struct ReleaseAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    size: u64,
    digest: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
struct Asset {
    name: String,
    url: String,
    size: u64,
    sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Latest {
    tag: String,
    name: String,
    url: String,
    version: String,
    build: u64,
}

#[derive(Debug, Clone)]
struct Found {
    status: &'static str,
    latest: Latest,
    asset: Option<Asset>,
}

/// The release file built for this platform, e.g. OpenStudio-0.2.0-linux-x64.AppImage.
fn pick_asset(assets: &[ReleaseAsset], os: &str, arch: &str) -> Option<Asset> {
    let suffix = match os {
        "windows" => "-portable.exe",
        "linux" => ".AppImage",
        "macos" => ".dmg",
        _ => return None,
    };
    let arch = match arch {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        other => other,
    };
    let hit = assets.iter().find(|a| a.name.contains(&format!("-{os}-{arch}")) && a.name.ends_with(suffix))?;
    let sha256 = hit.digest.as_deref().and_then(|d| d.strip_prefix("sha256:")).filter(|d| d.len() == 64).map(str::to_lowercase);
    Some(Asset { name: hit.name.clone(), url: hit.browser_download_url.clone(), size: hit.size, sha256 })
}

fn trusted_host(url: &Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    url.scheme() == "https" && (host == "github.com" || host == "githubusercontent.com" || host.ends_with(".githubusercontent.com"))
}

/// Only this project's release downloads and GitHub's file servers.
fn is_trusted_url(url: &str) -> bool {
    Url::parse(url).is_ok_and(|u| {
        let releases = format!("/{REPO}/releases/download/").to_lowercase();
        trusted_host(&u) && (u.host_str() != Some("github.com") || u.path().to_lowercase().starts_with(&releases))
    })
}

/// Compare the newest release with this copy. `unknown`: a development build, whose place in the release history
/// can't be told unless the release has a higher version.
fn evaluate(rel: Release, version: &str, build: Option<u64>, os: &str, arch: &str) -> Result<Found> {
    let remote = parse_tag(&rel.tag_name).ok_or_else(|| format!("Unrecognised release tag \"{}\"", rel.tag_name))?;
    let here = parse_tag(version);
    let status = match (here, build) {
        (Some(here), Some(build)) if remote > (Build { build, ..here }) => "available",
        (Some(_), Some(_)) => "current",
        _ if remote.version > here.map_or((0, 0, 0), |h| h.version) => "available",
        _ => "unknown",
    };
    let asset = pick_asset(&rel.assets, os, arch);
    if status == "available" && asset.as_ref().is_some_and(|a| !is_trusted_url(&a.url)) {
        return Err("Release asset URL is not a GitHub download".into());
    }
    let (a, b, c) = remote.version;
    let latest = Latest {
        name: rel.name.filter(|n| !n.is_empty()).unwrap_or_else(|| rel.tag_name.clone()),
        tag: rel.tag_name,
        url: rel.html_url,
        version: format!("{a}.{b}.{c}"),
        build: remote.build,
    };
    Ok(Found { status, latest, asset })
}

async fn fetch_latest() -> Result<Release> {
    let res = reqwest::Client::new()
        .get(format!("https://api.github.com/repos/{REPO}/releases/latest"))
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", USER_AGENT)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub: {e}"))?;
    // GitHub also answers 404 for private repositories, so this must not be mistaken for "up to date"
    if res.status() == 404 {
        return Err("No public releases were found for this project. If the project's GitHub repository is private, updates can't be checked until its releases are made public.".into());
    }
    if !res.status().is_success() {
        return Err(format!("GitHub answered {}", res.status()));
    }
    res.json().await.map_err(|e| format!("GitHub's answer could not be read: {e}"))
}

// ---------------------------------------------------------------- download
#[derive(Clone, Serialize)]
pub struct Progress {
    received: u64,
    total: u64,
}

async fn download(asset: &Asset, dest: &Path, on_progress: impl Fn(Progress), cancel: &CancellationToken) -> Result<()> {
    if !is_trusted_url(&asset.url) {
        return Err("Refusing to download from an untrusted address".into());
    }
    let request = reqwest::Client::new().get(&asset.url).header("User-Agent", USER_AGENT).send();
    let res = tokio::select! {
        res = request => res.map_err(|e| format!("Download failed: {e}"))?,
        () = cancel.cancelled() => return Err("Cancelled".into()),
    };
    if !res.status().is_success() {
        return Err(format!("Download failed: {}", res.status()));
    }
    // GitHub redirects release downloads to its CDN; make sure the final hop is still a GitHub host over https
    if !trusted_host(res.url()) {
        return Err("Download was redirected to an untrusted host".into());
    }
    let total = res.content_length().unwrap_or(asset.size);
    save(asset, total, res.bytes_stream(), dest, on_progress, cancel).await
}

/// Write the stream to `dest` and verify its size and SHA-256. The file is removed on any failure.
async fn save<B: AsRef<[u8]>, E: std::fmt::Display>(
    asset: &Asset,
    total: u64,
    body: impl Stream<Item = std::result::Result<B, E>>,
    dest: &Path,
    on_progress: impl Fn(Progress),
    cancel: &CancellationToken,
) -> Result<()> {
    let write = async {
        let mut out = tokio::fs::File::create(dest).await.map_err(|e| e.to_string())?;
        let mut hash = Sha256::new();
        let mut received = 0;
        let mut body = std::pin::pin!(body);
        while let Some(chunk) = body.next().await {
            let chunk = chunk.map_err(|e| format!("Download failed: {e}"))?;
            let chunk = chunk.as_ref();
            hash.update(chunk);
            out.write_all(chunk).await.map_err(|e| e.to_string())?;
            received += chunk.len() as u64;
            on_progress(Progress { received, total });
        }
        out.sync_all().await.map_err(|e| e.to_string())?;
        if asset.size != 0 && received != asset.size {
            return Err(format!("Download was incomplete ({received} of {} bytes)", asset.size));
        }
        let got: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if asset.sha256.as_ref().is_some_and(|want| *want != got) {
            return Err("Checksum mismatch — the downloaded file is corrupt, so it was discarded".into());
        }
        Ok(())
    };
    let res = tokio::select! {
        res = write => res,
        () = cancel.cancelled() => Err("Cancelled".into()),
    };
    if res.is_err() {
        let _ = tokio::fs::remove_file(dest).await;
    }
    res
}

// ---------------------------------------------------------------- install
#[derive(Default)]
pub struct Updates {
    /// Result of the last check, if it found something newer.
    pending: Mutex<Option<Found>>,
    running: Mutex<Option<CancellationToken>>,
    /// Set once a new package replaced the running one.
    installed: Mutex<Option<PathBuf>>,
}

/// Where the running app lives on disk, if it can be replaced in place (an AppImage, the Windows portable .exe).
fn self_path() -> Option<PathBuf> {
    build_number()?;
    if cfg!(windows) {
        std::env::current_exe().ok()
    } else if cfg!(target_os = "linux") {
        std::env::var_os("APPIMAGE").map(PathBuf::from)
    } else {
        None
    }
}

fn beside(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    name.into()
}

/// Put `staging` where `target` is.
fn swap(staging: &Path, target: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(staging, std::fs::Permissions::from_mode(0o755))?;
        std::fs::rename(staging, target) // atomic; the running image keeps its old inode
    }
    #[cfg(not(unix))]
    {
        // a running .exe can be renamed but not overwritten; the old copy is deleted on the next launch
        let old = beside(target, ".old");
        let _ = std::fs::remove_file(&old);
        std::fs::rename(target, &old)?;
        std::fs::rename(staging, target).inspect_err(|_| {
            let _ = std::fs::rename(&old, target);
        })
    }
}

/// Tidy up the previous copy left behind by a swap on Windows.
pub fn clean_up() {
    if cfg!(windows) {
        if let Some(path) = self_path() {
            let _ = std::fs::remove_file(beside(&path, ".old"));
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    version: String,
    build: Option<u64>,
    auto_check: bool,
    in_place: bool,
    platform: &'static str,
}

#[tauri::command]
pub fn update_info(app: AppHandle, args: State<'_, Args>) -> UpdateInfo {
    UpdateInfo {
        version: app.package_info().version.to_string(),
        build: build_number(),
        auto_check: build_number().is_some() && !args.is_test_run(),
        in_place: self_path().is_some(),
        platform: std::env::consts::OS,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Checked {
    status: &'static str,
    latest: Latest,
    /// false: an update exists but nothing was built for this platform, so the page offers the release page instead
    downloadable: bool,
    size: u64,
    asset_name: Option<String>,
}

#[tauri::command]
pub async fn update_check(app: AppHandle, updates: State<'_, Updates>) -> Result<Checked> {
    let version = app.package_info().version.to_string();
    let found = evaluate(fetch_latest().await?, &version, build_number(), std::env::consts::OS, std::env::consts::ARCH)?;
    *updates.pending.lock().unwrap() = (found.status == "available").then(|| found.clone());
    Ok(Checked {
        status: found.status,
        latest: found.latest,
        downloadable: found.asset.is_some(),
        size: found.asset.as_ref().map_or(0, |a| a.size),
        asset_name: found.asset.map(|a| a.name),
    })
}

#[derive(Serialize)]
pub struct Installed {
    action: &'static str,
    path: Option<String>,
}

#[tauri::command]
pub async fn update_install(app: AppHandle, on_progress: Channel<Progress>, updates: State<'_, Updates>) -> Result<Installed> {
    let asset = updates.pending.lock().unwrap().as_ref().and_then(|f| f.asset.clone()).ok_or("No update to install — check for updates first")?;
    let cancel = CancellationToken::new();
    {
        let mut running = updates.running.lock().unwrap();
        if running.is_some() {
            return Err("An update is already downloading".into());
        }
        *running = Some(cancel.clone());
    }
    let res = install(&app, &updates, &asset, on_progress, &cancel).await;
    *updates.running.lock().unwrap() = None;
    res
}

async fn install(app: &AppHandle, updates: &Updates, asset: &Asset, on_progress: Channel<Progress>, cancel: &CancellationToken) -> Result<Installed> {
    let report = move |p| {
        let _ = on_progress.send(p);
    };
    if let Some(target) = self_path() {
        // download beside the current file so the final swap is a same-volume rename
        let staging = beside(&target, ".update");
        if let Err(err) = std::fs::File::create(&staging) {
            let dir = target.parent().unwrap_or(&target).display();
            return Err(format!("OpenStudio can't write to {dir} ({err}). Move the app somewhere you own, or download the update manually."));
        }
        download(asset, &staging, report, cancel).await?;
        swap(&staging, &target).map_err(|e| {
            let _ = std::fs::remove_file(&staging);
            format!("The new version could not be put in place: {e}")
        })?;
        *updates.installed.lock().unwrap() = Some(target);
        return Ok(Installed { action: "restart", path: None });
    }

    // no in-place swap is possible (a .dmg, running from source, a system-managed install): hand over the file
    let dest = app.path().download_dir().map_err(|e| e.to_string())?.join(&asset.name);
    download(asset, &dest, report, cancel).await?;
    let shown = if cfg!(target_os = "macos") { app.opener().open_path(dest.to_string_lossy(), None::<&str>) } else { app.opener().reveal_item_in_dir(&dest) };
    if let Err(err) = shown {
        eprintln!("Could not show {}: {err}", dest.display());
    }
    Ok(Installed { action: "manual", path: Some(dest.to_string_lossy().into_owned()) })
}

#[tauri::command]
pub fn update_cancel(updates: State<'_, Updates>) {
    if let Some(running) = &*updates.running.lock().unwrap() {
        running.cancel();
    }
}

#[tauri::command]
pub fn update_restart(app: AppHandle, updates: State<'_, Updates>) -> Result<bool> {
    let Some(target) = updates.installed.lock().unwrap().clone() else { return Ok(false) };
    std::process::Command::new(&target).args(std::env::args_os().skip(1)).spawn().map_err(|e| format!("Could not start the new version: {e}"))?;
    app.exit(0);
    Ok(true)
}

#[tauri::command]
pub fn update_open_release(app: AppHandle, updates: State<'_, Updates>) -> Result<()> {
    let found = updates.pending.lock().unwrap().as_ref().map(|f| f.latest.url.clone());
    let page = found.filter(|u| u.starts_with("https://github.com/")).unwrap_or_else(|| format!("https://github.com/{REPO}/releases/latest"));
    app.opener().open_url(page, None::<&str>).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::stream;

    fn dl(name: &str) -> String {
        format!("https://github.com/{REPO}/releases/download/v0.2.0-build9/{name}")
    }

    fn release(tag: &str) -> Release {
        let digest = format!("sha256:{}", "AB".repeat(32));
        let names =
            ["windows-x64-portable.exe", "windows-arm64-portable.exe", "linux-x64.deb", "linux-x64.AppImage", "linux-arm64.AppImage", "macos-arm64.dmg"];
        let assets: Vec<_> = names
            .iter()
            .map(|n| serde_json::json!({ "name": format!("OpenStudio-0.2.0-{n}"), "browser_download_url": dl(n), "size": 3, "digest": digest }))
            .collect();
        serde_json::from_value(serde_json::json!({ "tag_name": tag, "name": null, "html_url": "https://github.com/x", "assets": assets })).unwrap()
    }

    #[test]
    fn the_repository_matches_package_json() {
        let pkg: serde_json::Value = serde_json::from_str(include_str!("../../package.json")).unwrap();
        assert!(pkg["repository"]["url"].as_str().unwrap().ends_with(&format!("github.com/{REPO}.git")));
        assert_eq!(pkg["version"], env!("CARGO_PKG_VERSION"), "package.json and Cargo.toml must carry the same version");
    }

    #[test]
    fn tags_are_parsed_and_ordered() {
        let t = |s| parse_tag(s).unwrap();
        assert_eq!(t("v0.2.0-build57"), Build { version: (0, 2, 0), build: 57 });
        assert_eq!(t("1.4.10"), Build { version: (1, 4, 10), build: 0 });
        for bad in ["nightly", "v1.2", "v1.2.3.4", "v1.2.3-beta", ""] {
            assert_eq!(parse_tag(bad), None, "{bad}");
        }
        assert!(t("v0.2.0-build10") > t("v0.2.0-build9"));
        assert!(t("v0.3.0-build1") > t("v0.2.0-build99"));
        assert!(t("v0.2.0-build5") < t("v0.2.1-build1"));
    }

    #[test]
    fn the_package_for_this_platform_is_picked() {
        let assets = release("v0.2.0").assets;
        let name = |os, arch| pick_asset(&assets, os, arch).map(|a| a.name);
        assert_eq!(name("linux", "x86_64").unwrap(), "OpenStudio-0.2.0-linux-x64.AppImage");
        assert_eq!(name("linux", "aarch64").unwrap(), "OpenStudio-0.2.0-linux-arm64.AppImage");
        assert_eq!(name("windows", "aarch64").unwrap(), "OpenStudio-0.2.0-windows-arm64-portable.exe");
        assert_eq!(name("macos", "aarch64").unwrap(), "OpenStudio-0.2.0-macos-arm64.dmg");
        assert_eq!(name("macos", "x86_64"), None);
        assert_eq!(name("freebsd", "x86_64"), None);
        assert_eq!(pick_asset(&assets, "linux", "x86_64").unwrap().sha256.unwrap(), "ab".repeat(32));
    }

    #[test]
    fn only_github_downloads_are_trusted() {
        assert!(is_trusted_url(&dl("x")));
        assert!(is_trusted_url("https://objects.githubusercontent.com/abc"));
        assert!(!is_trusted_url("http://github.com/Ember2819/openstudio/releases/download/x"));
        assert!(!is_trusted_url("https://github.com/evil/repo/releases/download/x"));
        assert!(!is_trusted_url("https://githubusercontent.com.evil.com/x"));
        assert!(!is_trusted_url("https://evilgithubusercontent.com/x"));
        assert!(!is_trusted_url("not a url"));
    }

    #[test]
    fn a_release_is_compared_with_this_copy() {
        let status = |version, build, tag| evaluate(release(tag), version, build, "linux", "x86_64").unwrap().status;
        assert_eq!(status("0.2.0", Some(5), "v0.2.0-build9"), "available");
        assert_eq!(status("0.2.0", Some(9), "v0.2.0-build9"), "current");
        assert_eq!(status("0.2.0", Some(12), "v0.2.0"), "current");
        assert_eq!(status("0.1.0", Some(99), "v0.2.0-build1"), "available");
        assert_eq!(status("0.2.0", None, "v0.2.0-build9"), "unknown");
        assert_eq!(status("0.1.0", None, "v0.2.0-build9"), "available");
        assert!(evaluate(release("latest"), "0.2.0", Some(1), "linux", "x86_64").unwrap_err().contains("tag"));
        let mut evil = release("v9.0.0");
        for a in &mut evil.assets {
            a.browser_download_url = "https://evil.example/a".into();
        }
        assert!(evaluate(evil, "0.2.0", Some(1), "linux", "x86_64").is_err());
    }

    const PAYLOAD: &[u8] = b"hello update";

    fn asset(sha256: Option<String>) -> Asset {
        Asset { name: "a".into(), url: dl("a"), size: PAYLOAD.len() as u64, sha256 }
    }

    async fn save_chunks(asset: &Asset, chunks: &[&[u8]], dest: &Path, cancel: &CancellationToken) -> (Result<()>, Vec<u64>) {
        let seen = Mutex::new(vec![]);
        let body = stream::iter(chunks.iter().map(|c| Ok::<_, String>(c.to_vec())));
        let res = save(asset, 12, body, dest, |p| seen.lock().unwrap().push(p.received), cancel).await;
        (res, seen.into_inner().unwrap())
    }

    #[tokio::test]
    async fn downloads_are_verified() {
        let tmp = tempfile::tempdir().unwrap();
        let dest = tmp.path().join("a.bin");
        let go = CancellationToken::new();
        let sha: String = Sha256::digest(PAYLOAD).iter().map(|b| format!("{b:02x}")).collect();
        let (res, seen) = save_chunks(&asset(Some(sha)), &[&PAYLOAD[..5], &PAYLOAD[5..]], &dest, &go).await;
        res.unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), PAYLOAD);
        assert_eq!(seen, [5, 12]);

        let (res, _) = save_chunks(&asset(Some("0".repeat(64))), &[PAYLOAD], &dest, &go).await;
        assert!(res.unwrap_err().contains("Checksum"));
        assert!(!dest.exists());

        let (res, _) = save_chunks(&asset(None), &[&PAYLOAD[..4]], &dest, &go).await;
        assert!(res.unwrap_err().contains("incomplete"));
        assert!(!dest.exists());

        let evil = Asset { url: "https://evil.example/a".into(), ..asset(None) };
        assert!(download(&evil, &dest, |_| {}, &go).await.unwrap_err().contains("untrusted"));
    }

    #[tokio::test]
    async fn cancelling_removes_the_partial_file() {
        let tmp = tempfile::tempdir().unwrap();
        let dest = tmp.path().join("a.bin");
        let cancel = CancellationToken::new();
        let body = stream::once(async { Ok::<_, String>(PAYLOAD[..4].to_vec()) }).chain(stream::pending());
        let res = save(&asset(None), 12, body, &dest, |_| cancel.cancel(), &cancel).await;
        assert_eq!(res.unwrap_err(), "Cancelled");
        assert!(!dest.exists());
    }

    #[test]
    fn a_new_version_takes_the_place_of_the_old() {
        let tmp = tempfile::tempdir().unwrap();
        let target = tmp.path().join("OpenStudio");
        let staging = beside(&target, ".update");
        std::fs::write(&target, b"old").unwrap();
        std::fs::write(&staging, b"new").unwrap();
        swap(&staging, &target).unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"new");
        assert!(!staging.exists());
    }
}
