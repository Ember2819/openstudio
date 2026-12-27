//! Live, read-only views and user-invoked review prompts. A resource URI
//! selects a fixed reader and at most one decimal id. It is never a file
//! path, tool name, or a source of free-form tool arguments.

use super::protocol::Protocol;
use super::server::{Backend, RpcError, INTERNAL, INVALID_PARAMS};
use serde_json::{json, Value};

const ROOT: &str = "openstudio://project/";
const LEGACY_NOT_FOUND: i64 = -32002;
const MAX_SAFE_ID: u64 = (1 << 53) - 1;

struct View {
    path: &'static str,
    name: &'static str,
    description: &'static str,
    tool: &'static str,
    arguments: fn() -> Value,
    id: Option<&'static str>,
}

const VIEWS: &[View] = &[
    View {
        path: "summary",
        name: "Project summary",
        description: "Tempo, transport, counts, active targets, history and revision.",
        tool: "get_project",
        arguments: || json!({"detail": "summary"}),
        id: None,
    },
    View {
        path: "index",
        name: "Project index",
        description: "Names and ids of channels, patterns, samples, mixer tracks and automations.",
        tool: "get_project",
        arguments: || json!({"detail": "index"}),
        id: None,
    },
    View {
        path: "selection",
        name: "Editor selection",
        description: "Highlighted rows, notes, clips and selection revision. First 128 items.",
        tool: "get_selection",
        arguments: || json!({"limit": 128}),
        id: None,
    },
    View {
        path: "workspace",
        name: "Studio workspace",
        description: "Open editors, their targets and the active window.",
        tool: "get_workspace",
        arguments: || json!({}),
        id: None,
    },
    View {
        path: "playlist",
        name: "Playlist",
        description: "Used lanes and the first 128 clips in track order.",
        tool: "get_playlist",
        arguments: || json!({"limit": 128}),
        id: None,
    },
    View {
        path: "patterns",
        name: "Pattern notes",
        description: "First 128 notes with source indices, in rack order.",
        tool: "get_pattern",
        arguments: || json!({"includeIndices": true, "limit": 128}),
        id: Some("pattern"),
    },
    View {
        path: "mixer",
        name: "Mixer track",
        description: "Effects, sends, inputs and levels. Track 0 is the master.",
        tool: "get_mixer_track",
        arguments: || json!({}),
        id: Some("track"),
    },
    View {
        path: "automation",
        name: "Automation curve",
        description: "Target, placements and first 128 points in time order.",
        tool: "get_automation",
        arguments: || json!({"limit": 128}),
        id: Some("id"),
    },
    View {
        path: "pads",
        name: "Drum pads",
        description: "Both pad banks for a drum sampler channel.",
        tool: "get_pads",
        arguments: || json!({}),
        id: Some("channel"),
    },
];

pub fn resources(templates: bool) -> Value {
    let mut entries = Vec::new();
    for view in VIEWS.iter().filter(|v| v.id.is_some() == templates) {
        let mut entry = json!({"name": view.name, "description": view.description, "mimeType": "application/json"});
        if let Some(id) = view.id {
            entry["uriTemplate"] = json!(format!("{ROOT}{}/{{{id}}}", view.path));
        } else {
            entry["uri"] = json!(format!("{ROOT}{}", view.path));
        }
        entries.push(entry);
    }
    if templates {
        json!({"resourceTemplates": entries})
    } else {
        json!({"resources": entries})
    }
}

fn decimal(input: &str) -> Option<u64> {
    if input.is_empty() || input.len() > 16 || (input.len() > 1 && input.starts_with('0')) || !input.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    input.parse().ok().filter(|&id| id <= MAX_SAFE_ID)
}

fn resolve(uri: &str) -> Option<(&'static str, Value)> {
    let mut parts = uri.strip_prefix(ROOT)?.split('/');
    let path = parts.next()?;
    let view = VIEWS.iter().find(|v| v.path == path)?;
    let mut args = (view.arguments)();
    if let Some(key) = view.id {
        args[key] = json!(decimal(parts.next()?)?);
    }
    parts.next().is_none().then_some((view.tool, args))
}

pub async fn read(backend: &impl Backend, params: &Value, protocol: Protocol) -> Result<Value, RpcError> {
    let uri = params["uri"].as_str().ok_or_else(|| invalid("resources/read needs a resource URI"))?;
    let missing = if protocol == Protocol::Legacy { LEGACY_NOT_FOUND } else { INVALID_PARAMS };
    let (tool, args) = resolve(uri).ok_or_else(|| RpcError::new(missing, "Unknown OpenStudio resource. Use resources/list or resources/templates/list."))?;
    let mut result = backend.call_tool(tool.into(), args).await?;
    let text = &result["content"][0]["text"];
    if result["isError"] == true {
        return Err(RpcError::new(missing, text.as_str().unwrap_or("Resource not found")));
    }
    if !text.is_string() || !result["structuredContent"].is_object() {
        return Err(RpcError::new(INTERNAL, "The editor could not provide resource data"));
    }
    let text = result["content"][0]["text"].take();
    Ok(json!({"contents": [{"uri": uri, "mimeType": "application/json", "text": text}]}))
}

fn invalid(message: &str) -> RpcError {
    RpcError::new(INVALID_PARAMS, message)
}

pub fn prompts() -> Value {
    json!({"prompts": [
        {
            "name": "review_selection", "title": "Review the selection",
            "description": "Inspect highlighted notes or clips without changing the project.",
            "arguments": [{"name": "focus", "description": "timing, dynamics, harmony or all (default)", "required": false}]
        },
        {
            "name": "check_mix", "title": "Check the mix",
            "description": "Measure headroom, stereo balance and competing parts without writing a file.",
            "arguments": [{"name": "scope", "description": "auto (default), song, pattern or loop", "required": false}]
        },
        {
            "name": "explain_effect", "title": "Explain an effect",
            "description": "Explain a mixer slot in the context of its signal path.",
            "arguments": [
                {"name": "track", "description": "Mixer track 0–500. Master is 0.", "required": true},
                {"name": "slot", "description": "Effect slot 0–9. The first slot is 0.", "required": true}
            ]
        }
    ]})
}

pub fn prompt(params: &Value) -> Result<Value, RpcError> {
    let name = params["name"].as_str().ok_or_else(|| invalid("prompts/get needs a prompt name"))?;
    let empty = serde_json::Map::new();
    let args = match params.get("arguments") {
        None => &empty,
        Some(Value::Object(args)) if args.values().all(Value::is_string) => args,
        _ => return Err(invalid("Prompt arguments must be an object of strings")),
    };
    let list = prompts();
    let spec = list["prompts"].as_array().unwrap().iter().find(|p| p["name"] == name).ok_or_else(|| invalid("Unknown prompt"))?;
    let allowed = spec["arguments"].as_array().unwrap();
    if args.keys().any(|key| !allowed.iter().any(|a| a["name"] == key.as_str())) {
        return Err(invalid("Unknown prompt argument"));
    }
    let value = |key: &str| args.get(key).and_then(Value::as_str);
    let text = match name {
        "review_selection" => {
            let focus = match value("focus").unwrap_or("all") {
                "all" => "timing, dynamics and harmony",
                key @ ("timing" | "dynamics" | "harmony") => key,
                _ => return Err(invalid("Choose timing, dynamics, harmony or all")),
            };
            format!("Review the {focus} of the current OpenStudio selection. Read get_selection and get_project. If no notes or clips are highlighted, say so. Follow page.nextOffset with both revision guards and use get_pattern or get_playlist for surrounding context. Identify concrete locations by bar and instrument. Give up to three findings and explain what each change would sound like. Leave the project and playback untouched.")
        }
        "check_mix" => {
            let scope = value("scope").unwrap_or("auto");
            if !matches!(scope, "auto" | "song" | "pattern" | "loop") {
                return Err(invalid("Choose auto, song, pattern or loop"));
            }
            format!("Check the OpenStudio mix with scope {scope}. Read get_project and preview render_audio with dryRun enabled. Measure a representative range with stems enabled and the final limiter disabled. Report the measured range, peak headroom, stereo correlation and any competing parts. Inspect get_mixer_track before suggesting a fader or routing change. Do not edit the project, start playback, attach audio or write files.")
        }
        "explain_effect" => {
            let track = value("track").and_then(decimal).filter(|&v| v <= 500).ok_or_else(|| invalid("Supply a mixer track from 0 to 500"))?;
            let slot = value("slot").and_then(decimal).filter(|&v| v <= 9).ok_or_else(|| invalid("Supply an effect slot from 0 to 9"))?;
            format!("Explain effect slot {slot} (zero-based) on OpenStudio mixer track {track}. Read get_mixer_track and the relevant list_catalog effects entry. Check chain bypass, slot power, blend, order, routing and any key input before describing what is audible. If the slot is empty, tell me. Explain the two most important settings in plain language. Leave the project, editor layout and playback unchanged.")
        }
        _ => return Err(invalid("Unknown prompt")),
    };
    Ok(json!({"description": spec["description"], "messages": [{"role": "user", "content": {"type": "text", "text": text}}]}))
}
