//! 模型列表获取服务
//!
//! 通过 OpenAI 兼容的 GET /models 端点拉取供应商可用模型列表。
//! URL 候选策略参考 cc-switch 的 model_fetch.rs，按 Agmux 只做
//! Responses（原生）直连的场景做了简化：无 Anthropic/Google 协议头，
//! 无兼容子路径剥离。

use serde::Deserialize;
use std::collections::{HashMap, HashSet};

/// OpenAI 兼容的 /models 响应格式
#[derive(Debug, Deserialize)]
struct ModelsResponse {
    data: Option<Vec<ModelEntry>>,
}

#[derive(Debug, Deserialize)]
struct ModelEntry {
    id: String,
}

pub(super) const FETCH_TIMEOUT_SECS: u64 = 15;
/// 404/405 响应体截断长度：避免把几十 KB 的 HTML 404 页整页保留到错误串里。
const ERROR_BODY_MAX_CHARS: usize = 512;

/// 获取供应商的可用模型 ID 列表（Bearer 认证，按候选 URL 顺序尝试）。
pub async fn fetch_models(base_url: &str, api_key: &str) -> Result<Vec<String>, String> {
    fetch_models_for_protocol(base_url, api_key, "openai_responses").await
}

/// 同一套 MaaS 授权目录包含多种模态与协议，按客户端所需协议筛选。
pub(super) async fn fetch_models_for_protocol(
    base_url: &str,
    api_key: &str,
    maas_protocol: &str,
) -> Result<Vec<String>, String> {
    let candidates = build_models_url_candidates(base_url)?;
    if api_key.trim().is_empty() {
        return Err("请先填写 API Key 再获取可用模型".to_string());
    }

    let client = crate::network::Network::current()
        .await
        .map_err(|error| error.to_string())?
        .builder()
        .timeout(std::time::Duration::from_secs(FETCH_TIMEOUT_SECS))
        .build()
        .map_err(|error| super::connections::provider_request_error_message(&error).to_string())?;

    let mut last_err: Option<String> = None;
    for url in &candidates {
        let response = match client.get(url).bearer_auth(api_key).send().await {
            Ok(response) => response,
            Err(error) => {
                return Err(super::connections::provider_request_error_message(&error).to_string())
            }
        };

        let status = response.status();
        if status.is_success() {
            let parsed: ModelsResponse = response
                .json()
                .await
                .map_err(|_| format!("HTTP {}: requestFailed", status.as_u16()))?;
            let mut models: Vec<String> = parsed
                .data
                .unwrap_or_default()
                .into_iter()
                .map(|entry| entry.id)
                .collect();
            if maas_models_url(base_url).is_some() && !models.is_empty() {
                // 官方模型市场公开协议元数据；查询无需凭证，用户主动获取列表时才调用。
                let catalog = client
                    .get("https://maas.antdigital.com/api/v1/model-service/public/page-list?page=1&pageSize=999")
                    .send()
                    .await
                    .and_then(reqwest::Response::error_for_status)
                    .map_err(|error| {
                        super::connections::provider_request_error_message(&error).to_string()
                    })?
                    .json::<MaasMarketResponse>()
                    .await
                    .map_err(|_| "MaaS model protocol catalog: requestFailed".to_string())?;
                filter_maas_protocol(&mut models, catalog, maas_protocol)?;
            }
            models.sort();
            return Ok(models);
        }

        let body = super::connections::provider_response_error(
            &response.text().await.unwrap_or_default(),
            api_key,
        );
        // 404/405：路径猜错，试下一候选；其他错误（401/403/5xx）直接返回
        if status == reqwest::StatusCode::NOT_FOUND
            || status == reqwest::StatusCode::METHOD_NOT_ALLOWED
        {
            last_err = Some(format!("HTTP {}: {body}", status.as_u16()));
            continue;
        }
        return Err(format!("HTTP {}: {body}", status.as_u16()));
    }

    Err(last_err.unwrap_or_else(|| "requestFailed".to_string()))
}

#[derive(Deserialize)]
struct MaasMarketResponse {
    success: bool,
    data: MaasMarketPage,
}

#[derive(Deserialize)]
struct MaasMarketPage {
    items: Vec<MaasMarketModel>,
    total: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MaasMarketModel {
    name: String,
    #[serde(default)]
    model_protocol_compatibility: HashMap<String, bool>,
}

fn filter_maas_protocol(
    models: &mut Vec<String>,
    catalog: MaasMarketResponse,
    protocol: &str,
) -> Result<(), String> {
    // 目录读取失败或不完整时不能把仅支持 Chat/图像等的模型误当成可选模型。
    if !catalog.success || catalog.data.items.len() < catalog.data.total {
        return Err("MaaS model protocol catalog: requestFailed".into());
    }
    let compatible: HashSet<_> = catalog
        .data
        .items
        .into_iter()
        .filter(|model| model.model_protocol_compatibility.get(protocol) == Some(&true))
        .map(|model| model.name)
        .collect();
    models.retain(|id| compatible.contains(id));
    Ok(())
}

/// 已知供应商的模型列表端点特例：base_url 与模型端点不同族、无法从 URL 推导。
/// 智谱的 Codex Responses 端点是 `/api/v1`，而通用 OpenAI 兼容端点
/// （含模型列表）在 `/api/paas/v4`。
const KNOWN_MODELS_URLS: &[(&str, &str)] = &[(
    "open.bigmodel.cn",
    "https://open.bigmodel.cn/api/paas/v4/models",
)];

/// MaaS 的 OpenAI 目录一次返回完整列表；/v1/models 是 Anthropic 分页接口。
pub(super) fn maas_models_url(base_url: &str) -> Option<&'static str> {
    let base = base_url.trim().trim_end_matches('/');
    (base.eq_ignore_ascii_case("https://maas-api.antdigital.com")
        || base.eq_ignore_ascii_case("https://maas-api.antdigital.com/v1"))
    .then_some("https://maas-api.antdigital.com/compatible-mode/v1/models")
}

/// 构造模型列表端点的候选 URL：
/// - 命中已知供应商映射 → 特例端点排在最前（推导候选留作兜底）
/// - baseURL 以版本段 `/v{N}` 结尾（`/v1`、OpenCode `/zen/go/v1` 等）→ `{base}/models`
///   （版本号已在路径里，不能再补 `/v1`，否则 `.../v4/v1/models` → 404）
/// - 版本段非 `/v1` 时追加 `/v1/models` 兜底；无版本段 → `{base}/v1/models`
pub fn build_models_url_candidates(base_url: &str) -> Result<Vec<String>, String> {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("API 端点为空".to_string());
    }
    if let Some(url) = maas_models_url(trimmed) {
        return Ok(vec![url.to_string()]);
    }

    let mut candidates = Vec::new();
    for (host, url) in KNOWN_MODELS_URLS {
        if trimmed.contains(host) {
            candidates.push((*url).to_string());
        }
    }
    if ends_with_version_segment(trimmed) {
        candidates.push(format!("{trimmed}/models"));
        if !trimmed.ends_with("/v1") {
            candidates.push(format!("{trimmed}/v1/models"));
        }
    } else {
        candidates.push(format!("{trimmed}/v1/models"));
    }
    // 线性去重（候选最多 3 条），保持首次出现顺序
    let mut unique: Vec<String> = Vec::with_capacity(candidates.len());
    for url in candidates {
        if !unique.contains(&url) {
            unique.push(url);
        }
    }
    Ok(unique)
}

/// 是否以 OpenAI 风格的版本段 `/v{N}` 结尾（`/v1`、`.../paas/v4`）。
pub(super) fn ends_with_version_segment(url: &str) -> bool {
    let last = url.rsplit('/').next().unwrap_or("");
    last.strip_prefix('v')
        .is_some_and(|digits| !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()))
}

pub(super) fn redact(body: &str, secret: &str) -> String {
    if secret.is_empty() {
        body.to_string()
    } else {
        body.replace(secret, "[REDACTED]")
    }
}

pub(super) fn truncate_body(body: String) -> String {
    if body.chars().count() <= ERROR_BODY_MAX_CHARS {
        body
    } else {
        let mut truncated: String = body.chars().take(ERROR_BODY_MAX_CHARS).collect();
        truncated.push('…');
        truncated
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn candidates_plain_root_appends_v1() {
        let c = build_models_url_candidates("https://api.siliconflow.cn").unwrap();
        assert_eq!(c, vec!["https://api.siliconflow.cn/v1/models"]);
    }

    #[test]
    fn candidates_trailing_slash_is_trimmed() {
        let c = build_models_url_candidates("https://api.example.com/").unwrap();
        assert_eq!(c, vec!["https://api.example.com/v1/models"]);
    }

    #[test]
    fn candidates_v1_suffix_uses_models_directly() {
        // 以 /v1 结尾的端点：版本段已就位，拼 /models
        let c = build_models_url_candidates("https://opencode.ai/zen/go/v1").unwrap();
        assert_eq!(c, vec!["https://opencode.ai/zen/go/v1/models"]);
        let c = build_models_url_candidates("https://api.minimaxi.com/v1").unwrap();
        assert_eq!(c, vec!["https://api.minimaxi.com/v1/models"]);
    }

    #[test]
    fn candidates_non_v1_version_keeps_fallback() {
        let c = build_models_url_candidates("https://open.bigmodel.cn/api/paas/v4").unwrap();
        assert_eq!(
            c,
            vec![
                "https://open.bigmodel.cn/api/paas/v4/models",
                "https://open.bigmodel.cn/api/paas/v4/v1/models",
            ]
        );
    }

    #[test]
    fn maas_uses_the_complete_openai_model_list_for_its_exact_endpoint() {
        for base in [
            "https://maas-api.antdigital.com",
            "https://maas-api.antdigital.com/v1/",
        ] {
            assert_eq!(
                build_models_url_candidates(base).unwrap(),
                vec!["https://maas-api.antdigital.com/compatible-mode/v1/models"]
            );
        }
        for base in [
            "https://maas-api.antdigital.com.example/v1",
            "https://other.example/maas-api.antdigital.com/v1",
        ] {
            assert!(maas_models_url(base).is_none());
            assert_eq!(
                build_models_url_candidates(base).unwrap(),
                vec![format!("{base}/models")]
            );
        }
    }

    #[test]
    fn maas_model_choices_intersect_key_permissions_and_protocols() {
        let source = serde_json::json!({"success": true, "data": {"total": 4, "items": [
            {"name": "both", "modelProtocolCompatibility": {"openai_responses": true, "anthropic_message": true}},
            {"name": "claude-only", "modelProtocolCompatibility": {"openai_responses": false, "anthropic_message": true}},
            {"name": "image", "modelProtocolCompatibility": {"openai_responses": false, "anthropic_message": false}},
            {"name": "unentitled", "modelProtocolCompatibility": {"openai_responses": true, "anthropic_message": true}}
        ]}});
        for (protocol, expected) in [
            ("openai_responses", vec!["both"]),
            ("anthropic_message", vec!["both", "claude-only"]),
        ] {
            let mut available = vec![
                "both".to_string(),
                "claude-only".to_string(),
                "image".to_string(),
                "unknown".to_string(),
            ];
            filter_maas_protocol(
                &mut available,
                serde_json::from_value(source.clone()).unwrap(),
                protocol,
            )
            .unwrap();
            assert_eq!(available, expected);
        }
        let mut incomplete = source;
        incomplete["data"]["total"] = serde_json::json!(5);
        let mut available = vec!["image".into()];
        assert!(filter_maas_protocol(
            &mut available,
            serde_json::from_value(incomplete).unwrap(),
            "openai_responses"
        )
        .is_err());
    }

    #[test]
    fn candidates_rejects_empty_base() {
        assert!(build_models_url_candidates("  ").is_err());
    }

    #[test]
    fn candidates_zhipu_uses_known_models_endpoint_first() {
        // 智谱 Responses 端点 /api/v1 与通用端点 /api/paas/v4 不同族：
        // 特例端点排最前，推导候选（404）留作兜底
        let c = build_models_url_candidates("https://open.bigmodel.cn/api/v1").unwrap();
        assert_eq!(
            c,
            vec![
                "https://open.bigmodel.cn/api/paas/v4/models",
                "https://open.bigmodel.cn/api/v1/models",
            ]
        );
    }

    #[test]
    fn error_body_is_truncated_and_redacted() {
        let long = "x".repeat(600).replace("xxxxx", "key-1");
        let out = truncate_body(redact(&format!("key-1{long}"), "key-1"));
        assert!(out.chars().count() <= ERROR_BODY_MAX_CHARS + 1);
        assert!(!out.contains("key-1"));
        assert!(out.contains("[REDACTED]"));
    }
}
