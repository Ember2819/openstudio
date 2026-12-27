//! Per-request MCP version selection and validation. No shared "last client"
//! state: legacy SDKs and per-request clients can use one loopback endpoint.
use axum::http::HeaderMap;
use base64::Engine;
use serde_json::{json, Value};

use super::server::{rpc_error, INVALID_PARAMS, INVALID_REQUEST};

pub const CURRENT: &str = "2026-07-28";
pub const LEGACY: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const VERSION: &str = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES: &str = "io.modelcontextprotocol/clientCapabilities";
const HEADER_MISMATCH: i64 = -32020;
const UNSUPPORTED: i64 = -32022;

pub fn versions() -> Vec<&'static str> {
    std::iter::once(CURRENT).chain(LEGACY).collect()
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Protocol {
    Legacy,
    Modern,
}

fn decoded_name(value: &str) -> Option<String> {
    if let Some(encoded) = value.strip_prefix("=?base64?") {
        let bytes = base64::engine::general_purpose::STANDARD.decode(encoded.strip_suffix("?=")?).ok()?;
        String::from_utf8(bytes).ok()
    } else {
        Some(value.to_string())
    }
}

fn header<'a>(headers: &'a HeaderMap, key: &str) -> Option<&'a str> {
    let mut values = headers.get_all(key).iter();
    let first = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(first)
}

pub fn validate(headers: &HeaderMap, msg: &Value) -> Result<Protocol, Value> {
    let id = msg.get("id").filter(|v| v.is_number() || v.is_string()).cloned().unwrap_or(Value::Null);
    let mismatch = |key: &str| rpc_error(id.clone(), HEADER_MISMATCH, &format!("Missing or mismatched {key} header"));
    let method = msg.get("method").and_then(Value::as_str);
    let meta = &msg["params"]["_meta"];
    let version = header(headers, "mcp-protocol-version");
    if version.is_none() && headers.contains_key("mcp-protocol-version") {
        return Err(mismatch("MCP-Protocol-Version"));
    }
    // Before 2025-06-18 the version header did not exist. Keep these clients
    // working without downgrading a request that carries modern metadata.
    let has_metadata = meta.get(VERSION).is_some() || meta.get(CAPABILITIES).is_some();
    let modern = has_metadata || headers.contains_key("mcp-method") || headers.contains_key("mcp-name") || method == Some("server/discover");
    if !modern && version.is_none_or(|v| LEGACY.contains(&v)) {
        return Ok(Protocol::Legacy);
    }
    let requested = version.ok_or_else(|| mismatch("MCP-Protocol-Version"))?;
    if modern && meta.get(VERSION).is_some() && meta[VERSION].as_str() != Some(requested) {
        return Err(mismatch("MCP-Protocol-Version"));
    }
    if requested != CURRENT {
        let mut err = rpc_error(id, UNSUPPORTED, "Unsupported protocol version");
        err["error"]["data"] = json!({ "supported": versions(), "requested": requested });
        return Err(err);
    }
    if !msg.is_object() {
        return Err(rpc_error(id, INVALID_REQUEST, "Expected a single MCP message"));
    }
    if meta[VERSION].as_str().is_none() || !meta[CAPABILITIES].is_object() {
        return Err(rpc_error(id, INVALID_PARAMS, "Expected protocolVersion and clientCapabilities in params._meta"));
    }
    if method.is_none() || header(headers, "mcp-method") != method {
        return Err(mismatch("Mcp-Method"));
    }
    let name = match method {
        Some("tools/call" | "prompts/get") => Some("name"),
        Some("resources/read") => Some("uri"),
        _ => None,
    };
    if let Some(key) = name {
        let expected = msg["params"][key].as_str().ok_or_else(|| rpc_error(id.clone(), INVALID_PARAMS, &format!("Expected a string at params.{key}")))?;
        if header(headers, "mcp-name").and_then(decoded_name).as_deref() != Some(expected) {
            return Err(mismatch("Mcp-Name"));
        }
    } else if headers.contains_key("mcp-name") {
        return Err(mismatch("Mcp-Name"));
    }
    Ok(Protocol::Modern)
}
