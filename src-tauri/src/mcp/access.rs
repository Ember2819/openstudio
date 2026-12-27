//! Local preference for the built-in server. Discovery and the static review
//! prompts are always available. All project reads (including resources) and
//! actions go through the same check before reaching the page or screenshot.
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{files, Dirs};

const FILE: &str = "mcp-access.json";
const PAUSED: &str = "MCP access is paused. The user can resume access in OpenStudio Settings > Agents.";
const INSPECT: &str = "Inspect mode allows project queries and mix measurements only. The user can enable Edit in OpenStudio Settings > Agents.";

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    #[default]
    Edit,
    Inspect,
    Paused,
}

impl Access {
    pub fn load(dirs: &Dirs) -> Self {
        // Preserve existing installations. Never fall back to editing when a
        // saved preference is unreadable or a newer version wrote another mode.
        match std::fs::read(dirs.config.join(FILE)) {
            Ok(data) => serde_json::from_slice(&data).unwrap_or(Self::Paused),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Self::default(),
            Err(_) => Self::Paused,
        }
    }

    pub async fn save(self, dirs: &Dirs) -> Result<(), String> {
        tokio::fs::create_dir_all(&dirs.config).await.map_err(|err| err.to_string())?;
        files::write_file(&dirs.config.join(FILE), serde_json::to_vec(&self).map_err(|err| err.to_string())?).await
    }

    pub fn check(self, name: &str, args: &Value) -> Result<(), &'static str> {
        match self {
            Self::Paused => Err(PAUSED),
            Self::Edit => Ok(()),
            // readOnlyHint includes preview playback, screenshots and reading
            // another project from disk. Grant only these specific queries.
            Self::Inspect => match name {
                "get_project" | "get_pattern" | "get_playlist" | "get_automation" | "get_selection" | "get_workspace" | "get_pads" | "get_mixer_track"
                | "analyze_song" | "detect_tempo" | "list_catalog" | "songwriting_guide" | "music_theory" => Ok(()),
                "render_audio" if args.get("path").is_none() && args.get("audioPreview").is_none() => Ok(()),
                _ => Err(INSPECT),
            },
        }
    }

    pub fn require_edit(self) -> Result<(), String> {
        match self {
            Self::Edit => Ok(()),
            Self::Paused => Err(PAUSED.into()),
            Self::Inspect => Err(INSPECT.into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn mode_is_per_profile_and_invalid_settings_pause_access() {
        let tmp = tempfile::tempdir().unwrap();
        let dirs = Dirs { config: tmp.path().join("profile") };
        assert_eq!(Access::load(&dirs), Access::Edit);
        for mode in [Access::Inspect, Access::Paused, Access::Edit] {
            mode.save(&dirs).await.unwrap();
            assert_eq!(Access::load(&dirs), mode);
        }
        std::fs::write(dirs.config.join(FILE), r#""unknown""#).unwrap();
        assert_eq!(Access::load(&dirs), Access::Paused);
        std::fs::remove_file(dirs.config.join(FILE)).unwrap();
        std::fs::create_dir(dirs.config.join(FILE)).unwrap();
        assert_eq!(Access::load(&dirs), Access::Paused);
        assert!(Access::Edit.save(&dirs).await.is_err());
    }

    #[test]
    fn inspect_separates_queries_and_measurements_from_files_audio_and_actions() {
        for name in ["get_workspace", "get_project", "get_selection", "analyze_song", "detect_tempo", "render_audio", "list_catalog"] {
            assert_eq!(Access::Inspect.check(name, &json!({})), Ok(()));
            assert_eq!(Access::Paused.check(name, &json!({})), Err(PAUSED));
        }
        for name in ["screenshot", "inspect_flp", "search_samples", "preview_note", "save_project", "show_window", "apply_edits", "future_tool"] {
            assert_eq!(Access::Inspect.check(name, &json!({"dryRun":true})), Err(INSPECT));
            assert_eq!(Access::Edit.check(name, &json!({})), Ok(()));
        }
        for args in [json!({"path":"/file.wav"}), json!({"audioPreview":{}}), json!({"audioPreview":null})] {
            assert_eq!(Access::Inspect.check("render_audio", &args), Err(INSPECT));
        }
        assert!(Access::Inspect.require_edit().is_err());
        assert!(Access::Paused.require_edit().is_err());
    }
}
