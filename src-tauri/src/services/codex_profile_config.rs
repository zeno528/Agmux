use super::{codex_config, AppResult, CodexProfilePayload};
use crate::codex_builtin;

pub(crate) struct ProviderDetail {
    pub(crate) base_url: Option<String>,
    pub(crate) api_key: Option<String>,
    pub(crate) fragment: String,
}

pub(crate) fn parse_provider_detail(body: &str) -> AppResult<ProviderDetail> {
    let document = codex_config::parse_document(body)?;
    let table = document.as_table();
    let value = |key: &str| {
        table
            .get(key)
            .and_then(toml_edit::Item::as_str)
            .map(str::to_string)
    };
    let mut fragment = String::new();
    for (key, item) in table.iter() {
        fragment.push_str(&format!("{key} = {item}\n"));
    }
    Ok(ProviderDetail {
        base_url: value("base_url"),
        api_key: value("experimental_bearer_token"),
        fragment,
    })
}

pub(crate) fn provider_api_key(body: &str) -> Option<String> {
    let document = codex_config::parse_document(body).ok()?;
    document
        .as_table()
        .get("experimental_bearer_token")
        .and_then(toml_edit::Item::as_str)
        .map(str::to_string)
}

/// 供应商已保存的真实 API 密钥（占位符视为未配置）。
pub(crate) fn stored_provider_api_key(payload: &CodexProfilePayload) -> Option<String> {
    payload
        .provider_body
        .as_deref()
        .and_then(provider_api_key)
        .filter(|key| !key.trim().is_empty() && !is_builtin_placeholder(payload, key))
}

pub(crate) fn is_builtin_placeholder(payload: &CodexProfilePayload, key: &str) -> bool {
    payload
        .builtin
        .as_deref()
        .and_then(|kind| codex_builtin::template(kind).ok())
        .is_some_and(|template| template.is_placeholder(key.as_bytes()))
}

pub(crate) fn profile_config_fragment(payload: &CodexProfilePayload) -> String {
    let mut fragment = String::new();
    for (key, raw) in &payload.model_values {
        fragment.push_str(&format!("{key} = {raw}\n"));
    }
    if let (Some(provider_id), Some(body)) = (&payload.provider_id, &payload.provider_body) {
        if let Ok(detail) = parse_provider_detail(body) {
            fragment.push_str(&format!("[model_providers.{provider_id}]\n"));
            fragment.push_str(&detail.fragment);
        }
    }
    fragment
}

/// 模型和其他参数允许随 live 更新；连接身份必须保持一致。
pub(super) fn same_provider_identity(
    saved: &CodexProfilePayload,
    live: &toml_edit::DocumentMut,
    display: bool,
) -> AppResult<bool> {
    let endpoint = |a: Option<&str>, b: Option<&str>| {
        if display {
            super::same_endpoint(a, b)
        } else {
            a == b
        }
    };
    let id = live.get("model_provider").and_then(toml_edit::Item::as_str);
    if saved.provider_id.as_deref() != id
        || (live.contains_key("model_provider") && id.is_none_or(|id| id.trim().is_empty()))
        || live
            .get("openai_base_url")
            .is_some_and(|value| !value.is_str())
    {
        return Ok(false);
    }
    let raw = saved.raw_config.as_deref();
    if live.contains_key("openai_base_url")
        || raw.is_some_and(|text| text.contains("openai_base_url"))
    {
        let expected = codex_config::parse_document(raw.unwrap_or_default())?;
        if !endpoint(
            expected
                .get("openai_base_url")
                .and_then(toml_edit::Item::as_str),
            live.get("openai_base_url")
                .and_then(toml_edit::Item::as_str),
        ) {
            return Ok(false);
        }
    }
    let Some(id) = id else {
        return Ok(true);
    };
    let current = live
        .get("model_providers")
        .and_then(|providers| providers.get(id));
    let (Some(saved_body), Some(current)) = (saved.provider_body.as_deref(), current) else {
        return Ok(saved.provider_body.is_none() && current.is_none());
    };
    let expected = codex_config::parse_document(saved_body)?;
    let value = |item: &toml_edit::Item| {
        item.as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| item.to_string().trim().to_owned())
    };
    if current.get("base_url").is_some_and(|value| !value.is_str())
        || !endpoint(
            expected.get("base_url").and_then(toml_edit::Item::as_str),
            current.get("base_url").and_then(toml_edit::Item::as_str),
        )
    {
        return Ok(false);
    }
    Ok([
        "experimental_bearer_token",
        "env_key",
        "requires_openai_auth",
        "auth",
        "aws",
        "http_headers",
        "env_http_headers",
    ]
    .iter()
    .all(|key| expected.get(key).map(value) == current.get(key).map(value)))
}
