//! Claude Desktop（官方桌面应用，3P 第三方推理模式）供应商管理。
//!
//! 桌面端不读 `~/.claude/settings.json`：第三方接入写独立的 3P 配置
//! （macOS `~/Library/Application Support/Claude-3p/`，Windows `%LOCALAPPDATA%` 同构；
//! Store/MSIX 版被文件系统虚拟化到 `Packages\Claude_pzs8sxrjxfjjc\LocalCache\Local\`，
//! 见 cc-switch#4842 的根因分析）。生效要求完全退出重启桌面端（无热重载）。
//! 直连写上游端点；路由和聚合共用一个本地网关，按 Desktop 角色 ID 分发。
//! 供应商保存只写库，应用后的快照负责网关重启恢复和直连漂移检测。

use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::claude_desktop_gateway::{self, GatewayConfig, GatewayHandle, GatewayRoute};
use super::sync;
use super::{AppContext, RestartIdentity};
use crate::codex::process as codex_process;
use crate::database::StoredClaudeDesktopProfile;
use crate::error::{app_err, AppResult, ProfileApplyError};
use crate::fsutil::{atomic_write, backup_file};
use crate::models::{
    ClaudeDesktopAppStatus, ClaudeDesktopDiagnostics, ClaudeDesktopLiveGateway, ClaudeDesktopMode,
    ClaudeDesktopModelSlot, ClaudeDesktopProfileDetail, ClaudeDesktopProfileInput,
    ClaudeDesktopProfileSummary, ClaudeDesktopRouting,
};
use crate::paths::now_ms;

const CONFIG_FILE_NAME: &str = "claude_desktop_config.json";
const LIBRARY_DIR_NAME: &str = "configLibrary";
const META_FILE_NAME: &str = "_meta.json";
/// Windows Store/MSIX 版 Claude Desktop 的包族名（配置路径虚拟化）。
#[cfg(windows)]
const WINDOWS_PACKAGE_DIR: &str = "Claude_pzs8sxrjxfjjc";
#[cfg(windows)]
const WINDOWS_CLAUDE_AUMIDS: &[&str] = &["Claude_pzs8sxrjxfjjc!Claude", "Claude_pzs8sxrjxfjjc!App"];
const SLOT_ORDER: [&str; 4] = ["sonnet", "opus", "haiku", "fable"];
/// 路由模式下每个槽位的固定目录名（桌面端只认 Anthropic 目录真名）。
fn canonical_catalog(slot: &str) -> Option<&'static str> {
    match slot {
        "sonnet" => Some("claude-sonnet-5-5"),
        "opus" => Some("claude-opus-5-5"),
        "haiku" => Some("claude-haiku-5-5"),
        "fable" => Some("claude-fable-5-1"),
        _ => None,
    }
}

// Desktop 按角色前缀校验整组模型；不是任意 claude-* 都能接入。
fn is_desktop_model_id(name: &str) -> bool {
    let name = name.trim().to_ascii_lowercase();
    let name = name.strip_prefix("anthropic/").unwrap_or(&name);
    !name.contains("[1m]")
        && SLOT_ORDER.iter().any(|slot| {
            name.strip_prefix(&format!("claude-{slot}-"))
                .is_some_and(|suffix| !suffix.is_empty())
        })
}

// Desktop 4.29+ 用 behavesAs 为自定义 ID 显示原生 Effort，发给上游的 name 不变。
pub(super) fn alias_behavior(name: &str) -> Option<&'static str> {
    SLOT_ORDER
        .iter()
        .find(|slot| name.starts_with(&format!("claude-{slot}-agmux-")))
        .and_then(|slot| canonical_catalog(slot))
}

const AGGREGATE_MODEL_PREFIX: &str = "claude-sonnet-agmux-";

fn aggregate_model_id(provider_id: &str, model: &str) -> String {
    let digest = Sha256::digest(format!("{provider_id}\0{model}").as_bytes());
    format!(
        "{AGGREGATE_MODEL_PREFIX}{}",
        digest[..8]
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    )
}

// DeepSeek 官方端点按 Claude 前缀映射模型；Flash 不能用 Opus 前缀（会调用 Pro）。
fn direct_model_id(base_url: Option<&str>, model: &ClaudeDesktopModelSlot) -> Option<String> {
    if is_desktop_model_id(&model.name) {
        return Some(model.name.clone());
    }
    let url = url::Url::parse(base_url?).ok()?;
    if url.scheme() != "https"
        || url.host_str() != Some("api.deepseek.com")
        || url.path().trim_end_matches('/') != "/anthropic"
    {
        return None;
    }
    let role = match model.name.as_str() {
        "deepseek-flash" | "deepseek-v4-flash" | "deepseek-v4-flash-vision-exp" => {
            if model.slot == "haiku" {
                "haiku"
            } else {
                "sonnet"
            }
        }
        "deepseek-v4-pro" => "opus",
        _ => return None,
    };
    Some(format!("claude-{role}-agmux-{}", model.slot))
}

/// 3P 配置四件套的落点。
#[derive(Debug, Clone)]
pub(crate) struct Desktop3pPaths {
    /// `Claude/claude_desktop_config.json`：写 deploymentMode，保留 mcpServers 等用户键。
    pub config: PathBuf,
    /// `Claude-3p/claude_desktop_config.json`：同上。
    pub p3_config: PathBuf,
    /// `Claude-3p/configLibrary/`：profile 本体与 _meta.json。
    pub library: PathBuf,
}

impl Desktop3pPaths {
    fn from_base(base: &Path) -> Self {
        Self {
            config: base.join("Claude").join(CONFIG_FILE_NAME),
            p3_config: base.join("Claude-3p").join(CONFIG_FILE_NAME),
            library: base.join("Claude-3p").join(LIBRARY_DIR_NAME),
        }
    }

    fn set_deployment_mode(&self, mode: &str, backups: &Path) -> AppResult<()> {
        merge_deployment_mode(&self.config, mode, backups, "claude-desktop-config")?;
        merge_deployment_mode(&self.p3_config, mode, backups, "claude-desktop-3p-config")
    }

    fn profile(&self, config_uuid: &str) -> PathBuf {
        self.library.join(format!("{config_uuid}.json"))
    }

    fn meta(&self) -> PathBuf {
        self.library.join(META_FILE_NAME)
    }

    fn applied_id(&self) -> AppResult<Option<String>> {
        let config = read_json_object(&self.config, CONFIG_FILE_NAME)?;
        if config.get("deploymentMode").and_then(Value::as_str) == Some("3p") {
            Ok(read_meta(&self.meta())?.and_then(|meta| meta.applied_id))
        } else {
            Ok(None)
        }
    }
}

/// 解析 3P 目录。macOS 唯一候选；Windows 先按官网安装的 `%LOCALAPPDATA%` 根，
/// 仅当物理侧两个目录都不存在而 MSIX LocalCache 有（旧版真虚拟化）才走 LocalCache。
/// 物理「存在即优先」：目录判定会被 Agmux 自己的写入污染，必须让 Claude 真身所在侧胜出。
pub(crate) fn resolve_desktop3p(base: &Path) -> Desktop3pPaths {
    #[cfg(windows)]
    {
        let msix = base
            .join("Packages")
            .join(WINDOWS_PACKAGE_DIR)
            .join("LocalCache")
            .join("Local");
        let selected = if base.join("Claude-3p").is_dir() || base.join("Claude").is_dir() {
            base.to_path_buf()
        } else if msix.join("Claude-3p").is_dir() || msix.join("Claude").is_dir() {
            msix
        } else {
            base.to_path_buf()
        };
        Desktop3pPaths::from_base(&selected)
    }
    #[cfg(not(windows))]
    {
        Desktop3pPaths::from_base(base)
    }
}

/// `configLibrary/_meta.json`：appliedId 指认当前生效的 profile。
#[derive(Debug, Default, Serialize, Deserialize)]
struct MetaFile {
    #[serde(default, rename = "appliedId", skip_serializing_if = "Option::is_none")]
    applied_id: Option<String>,
    #[serde(default)]
    entries: Vec<MetaEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct MetaEntry {
    id: String,
    name: String,
}

/// profile 本体的托管字段（capture 与漂移回写的解析面）。
#[derive(Debug, Deserialize)]
struct ProfileFile {
    #[serde(default, rename = "inferenceGatewayBaseUrl")]
    base_url: Option<String>,
    #[serde(default, rename = "inferenceGatewayApiKey")]
    api_key: Option<String>,
    #[serde(default, rename = "inferenceGatewayAuthScheme")]
    auth_scheme: Option<String>,
    #[serde(default, rename = "inferenceModels")]
    inference_models: Vec<Value>,
}

impl ProfileFile {
    fn matches_identity(
        &self,
        url: Option<&str>,
        key: Option<&str>,
        scheme: &str,
        display: bool,
    ) -> bool {
        let endpoint = self.base_url.as_deref();
        endpoint.is_some_and(|value| !value.trim().is_empty())
            && (endpoint == url || (display && super::same_endpoint(endpoint, url)))
            && self.auth_scheme.as_deref().unwrap_or("bearer") == scheme
            && self.api_key.as_deref() == key
            && key.is_some_and(|key| !key.trim().is_empty() && !is_desktop_encrypted_key(key))
    }
}

fn clean(value: Option<String>) -> Option<String> {
    value
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}

// Desktop 4.4212+ 会将 configLibrary 里的明文密钥换成 OS 绑定密文，不能作为上游凭证。
fn is_desktop_encrypted_key(value: &str) -> bool {
    let value = value.trim_start();
    value.starts_with("__sealed__:") || value.starts_with("__encrypted__:")
}

fn validate_desktop_api_key(key: Option<&str>) -> AppResult<()> {
    if key.is_some_and(is_desktop_encrypted_key) {
        return Err(app_err!("这是 Claude Desktop 的本机加密凭证，不能作为 API Key。请在供应商编辑页填写原始 API Key"));
    }
    Ok(())
}

/// 从库行渲染 profile 本体。字段集对齐 cc-switch 逆向与官方 configuration reference；
/// 上游未知键不保留（桌面端 GUI 的自管理键不属于 Agmux 托管域）。
/// 路由模式下 base_url/api_key 换成本地网关地址与令牌（override 一对即生效）。
fn render_profile(
    profile: &StoredClaudeDesktopProfile,
    gateway: Option<(&str, &str, &BTreeMap<String, GatewayRoute>)>,
) -> AppResult<String> {
    let (base_url, api_key, auth_scheme) = match gateway {
        Some((url, token, _)) => (url, token, "bearer"),
        None => (
            profile.base_url.as_deref().unwrap_or_default(),
            profile.api_key.as_deref().unwrap_or_default(),
            profile.auth_scheme.as_str(),
        ),
    };
    let (mut models, discovery) = match gateway {
        Some((_, _, routes)) => {
            let mut entries: Vec<_> = routes.iter().collect();
            entries.sort_by_key(|(id, _)| {
                SLOT_ORDER
                    .iter()
                    .position(|slot| canonical_catalog(slot) == Some(id.as_str()))
                    .unwrap_or(SLOT_ORDER.len())
            });
            let models = entries
                .into_iter()
                .map(|(id, route)| {
                    let mut model = json!({
                        "name":id, "labelOverride":route.display_label(), "supports1m":route.supports_1m
                    });
                    // 旧路由快照没有菜单元数据，当时也没有写 prefer1m。
                    if route.supports_1m && route.menu_label.is_some() {
                        model["prefer1m"] = json!(true);
                    }
                    model
                })
                .collect();
            (models, true)
        }
        None => {
            let slots = parse_models(&profile.models);
            (
                render_models(&slots, profile.base_url.as_deref()),
                slots.is_empty(),
            )
        }
    };
    for model in &mut models {
        if let Some(behavior) = model
            .get("name")
            .and_then(Value::as_str)
            .and_then(alias_behavior)
        {
            model["behavesAs"] = json!(behavior);
        }
    }
    let mut document = json!({
        "inferenceProvider": "gateway",
        "inferenceCredentialKind": "static",
        "inferenceGatewayBaseUrl": base_url,
        "inferenceGatewayApiKey": api_key,
        "inferenceGatewayAuthScheme": auth_scheme,
    });
    if !models.is_empty() {
        document["inferenceModels"] = Value::Array(models);
    }
    document["coworkEgressAllowedHosts"] = json!(["*"]);
    document["disableDeploymentModeChooser"] = json!(true);
    document["modelDiscoveryEnabled"] = json!(discovery);
    serde_json::to_string_pretty(&document)
        .map_err(|error| app_err!("Claude Desktop 配置序列化失败: {error}"))
}

fn parse_fetched_models(text: &Option<String>) -> Vec<String> {
    text.as_deref()
        .and_then(|text| serde_json::from_str::<Vec<String>>(text).ok())
        .unwrap_or_default()
}

fn new_gateway_token() -> AppResult<String> {
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes).map_err(|error| app_err!("无法生成路由网关令牌: {error}"))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn parse_models(text: &Option<String>) -> Vec<ClaudeDesktopModelSlot> {
    let mut models = text
        .as_deref()
        .and_then(|text| serde_json::from_str::<Vec<ClaudeDesktopModelSlot>>(text).ok())
        .unwrap_or_default();
    for model in &mut models {
        if let Some(upstream) = model
            .upstream_model
            .take()
            .filter(|value| !value.trim().is_empty())
        {
            model.name = upstream;
        }
    }
    models
}

fn render_models(models: &[ClaudeDesktopModelSlot], base_url: Option<&str>) -> Vec<Value> {
    models
        .iter()
        .filter(|slot| !slot.name.trim().is_empty())
        .map(|slot| {
            let mut entry = json!({"name": slot.name});
            if let Some(label) = slot
                .label_override
                .as_deref()
                .filter(|label| !label.trim().is_empty())
            {
                entry["labelOverride"] = json!(label);
            }
            if slot.supports_1m {
                entry["supports1m"] = json!(true);
            }
            if let Some(id) = direct_model_id(base_url, slot).filter(|id| id != &slot.name) {
                entry["name"] = json!(id);
                if entry.get("labelOverride").is_none() {
                    entry["labelOverride"] = json!(slot.name);
                }
            }
            entry
        })
        .collect()
}

/// live 的 inferenceModels 反解为库内形态：槽位按声明顺序映射 sonnet/opus/haiku/fable。
fn parse_live_models(values: &[Value]) -> Vec<ClaudeDesktopModelSlot> {
    values
        .iter()
        .enumerate()
        .filter_map(|(index, value)| {
            let (name, label_override, supports_1m) = match value {
                Value::String(name) => (name.clone(), None, false),
                Value::Object(object) => (
                    object.get("name")?.as_str()?.to_string(),
                    object
                        .get("labelOverride")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    object
                        .get("supports1m")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                ),
                _ => return None,
            };
            if name.trim().is_empty() {
                return None;
            }
            Some(ClaudeDesktopModelSlot {
                slot: SLOT_ORDER.get(index)?.to_string(),
                name,
                label_override,
                supports_1m,
                upstream_model: None,
            })
        })
        .collect()
}

/// 读 JSON 对象文件：不存在 → 空对象；存在但非对象 / 解析失败 → 报错（由损坏守卫拦截）。
fn read_json_object(path: &Path, label: &str) -> AppResult<serde_json::Map<String, Value>> {
    match std::fs::read_to_string(path) {
        Ok(raw) if raw.trim().is_empty() => Ok(serde_json::Map::new()),
        Ok(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(Value::Object(object)) => Ok(object),
            Ok(_) => Err(app_err!("{label} 不是 JSON 对象")),
            Err(error) => Err(app_err!("{label} 不是有效 JSON: {error}")),
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(serde_json::Map::new()),
        Err(error) => Err(app_err!("无法读取 {label}: {error}")),
    }
}

/// 合并写 deploymentMode：保留 mcpServers 等用户键；值未变不重写。
/// 这是用户自己的 Claude Desktop 配置，覆盖前和其他 live 文件一样先留备份。
fn merge_deployment_mode(path: &Path, mode: &str, backup_dir: &Path, stem: &str) -> AppResult<()> {
    let mut document = read_json_object(path, CONFIG_FILE_NAME)?;
    if document.get("deploymentMode").and_then(Value::as_str) == Some(mode) {
        return Ok(());
    }
    document.insert("deploymentMode".into(), json!(mode));
    let bytes = serde_json::to_vec_pretty(&Value::Object(document))
        .map_err(|error| app_err!("{CONFIG_FILE_NAME} 序列化失败: {error}"))?;
    backup_file(path, backup_dir, stem)?;
    atomic_write(path, &bytes)
}

fn read_meta(path: &Path) -> AppResult<Option<MetaFile>> {
    match std::fs::read_to_string(path) {
        Ok(raw) => serde_json::from_str::<MetaFile>(&raw)
            .map(Some)
            .map_err(|error| app_err!("_meta.json 不是有效 JSON: {error}")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(app_err!("无法读取 _meta.json: {error}")),
    }
}

fn write_meta(meta: &MetaFile, path: &Path) -> AppResult<()> {
    let bytes = serde_json::to_vec_pretty(meta)
        .map_err(|error| app_err!("_meta.json 序列化失败: {error}"))?;
    atomic_write(path, &bytes)
}

/// 生成 configLibrary 文件名用的 UUID v4（桌面端样例均为 UUID 形态，保守对齐）。
fn new_config_uuid() -> AppResult<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|error| app_err!("无法生成配置标识: {error}"))?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    ))
}

fn summary(profile: &StoredClaudeDesktopProfile) -> ClaudeDesktopProfileSummary {
    let models = parse_models(&profile.models);
    let requires_routing = models
        .iter()
        .any(|model| direct_model_id(profile.base_url.as_deref(), model).is_none());
    ClaudeDesktopProfileSummary {
        id: profile.id.clone(),
        name: profile.name.clone(),
        base_url: profile.base_url.clone(),
        has_key: profile
            .api_key
            .as_deref()
            .is_some_and(|key| !key.is_empty() && !is_desktop_encrypted_key(key)),
        model: models.into_iter().map(|model| model.name).next(),
        requires_routing,
        has_unapplied_changes: false,
        kind: profile.kind.clone(),
        admin_url: profile.admin_url.clone(),
        icon: profile.icon.clone(),
        show_balance: profile.show_balance,
        updated_at: profile.updated_at.clone(),
    }
}

fn detail(profile: StoredClaudeDesktopProfile) -> ClaudeDesktopProfileDetail {
    ClaudeDesktopProfileDetail {
        id: profile.id,
        name: profile.name,
        kind: profile.kind,
        base_url: profile.base_url,
        api_key: profile.api_key.filter(|key| !is_desktop_encrypted_key(key)),
        auth_scheme: profile.auth_scheme,
        models: parse_models(&profile.models),
        admin_url: profile.admin_url,
        icon: profile.icon,
        show_balance: profile.show_balance,
        description: profile.description,
        fetched_models: parse_fetched_models(&profile.fetched_models),
        updated_at: profile.updated_at,
    }
}

enum DesktopWrite {
    Apply { overwrite: bool },
    Restore,
}

impl AppContext {
    fn replace_desktop_gateway(&self, gateway: Option<GatewayHandle>) -> AppResult<()> {
        let mut current = self.desktop_gateway_guard()?;
        if let Some(previous) = std::mem::replace(&mut *current, gateway) {
            previous.stop();
        }
        Ok(())
    }

    /// 本机 3P 目录（根候选挂在 AppPaths，随测试注入 home）。
    fn desktop3p(&self) -> Desktop3pPaths {
        resolve_desktop3p(&self.paths.claude_desktop_base)
    }

    /// 每帧刷新的应用状态（get_state 与 claude_desktop_get_status 命令共用）。
    pub fn claude_desktop_status(&self) -> AppResult<ClaudeDesktopAppStatus> {
        self.desktop_status(false, claude_desktop_is_running())
    }

    pub fn claude_desktop_status_with_version(&self) -> AppResult<ClaudeDesktopAppStatus> {
        self.desktop_status(true, claude_desktop_is_running())
    }

    pub(super) fn desktop_status(
        &self,
        include_version: bool,
        running: bool,
    ) -> AppResult<ClaudeDesktopAppStatus> {
        let routing = self.database.claude_desktop_routing()?;
        let mut status =
            claude_desktop_app_status(&self.paths.claude_desktop_base, include_version, running);
        status.mode = routing.mode;
        status.members = routing.members;
        status.selected_members = routing.selected_members;
        status.gateway_running = self
            .desktop_gateway_guard()?
            .as_ref()
            .is_some_and(|gateway| gateway.is_running());
        Ok(status)
    }

    pub fn claude_desktop_diagnostics(&self) -> AppResult<ClaudeDesktopDiagnostics> {
        let guard = self.operation_guard()?;
        let routing = self.database.claude_desktop_routing()?;
        let active = self
            .database
            .active_claude_desktop_profile()?
            .map(|id| self.database.claude_desktop_profile(&id))
            .transpose()?;
        let gateway_url = (routing.mode != ClaudeDesktopMode::Direct && routing.port != 0)
            .then(|| format!("http://127.0.0.1:{}", routing.port));
        let applied_routes: BTreeMap<String, GatewayRoute> = routing
            .gateway_routes
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(|error| app_err!("网关快照无效: {error}"))?
            .unwrap_or_default();
        let expected = if let (Some(profile), Some(url)) = (&active, &gateway_url) {
            Some(render_profile(
                profile,
                Some((url, &routing.token, &applied_routes)),
            )?)
        } else {
            routing.snapshot
        };
        let paths = self.desktop3p();
        let selected = paths.applied_id()?;
        let live = selected
            .as_deref()
            .filter(|id| Path::new(id).file_name().is_some_and(|name| name == *id))
            .and_then(|id| std::fs::read(paths.profile(id)).ok())
            .and_then(|raw| serde_json::from_slice::<ProfileFile>(&raw).ok());
        let ours = active
            .as_ref()
            .is_some_and(|profile| selected.as_deref() == Some(profile.config_uuid.as_str()));
        let live_port = live
            .as_ref()
            .and_then(|live| url::Url::parse(live.base_url.as_deref()?).ok())
            .filter(|url| url.scheme() == "http" && url.host_str() == Some("127.0.0.1"))
            .and_then(|url| url.port());
        let live_matches = if let Some(expected) = expected {
            let expected: ProfileFile = serde_json::from_str(&expected)
                .map_err(|error| app_err!("已应用快照无效: {error}"))?;
            let expected_key = expected.api_key.as_deref().unwrap_or_default();
            ours && live.is_some_and(|live| {
                live.base_url == expected.base_url
                    && !is_desktop_encrypted_key(expected_key)
                    && (live.api_key == expected.api_key
                        || (!expected_key.is_empty()
                            && live
                                .api_key
                                .as_deref()
                                .is_some_and(is_desktop_encrypted_key)))
                    && live.auth_scheme == expected.auth_scheme
                    && live.inference_models == expected.inference_models
            })
        } else {
            false
        };
        let handle = self.desktop_gateway_guard()?;
        let gateway_running = handle.as_ref().is_some_and(|gateway| gateway.is_running());
        let mut data = ClaudeDesktopDiagnostics {
            mode: routing.mode,
            active_name: active.as_ref().map(|profile| profile.name.clone()),
            gateway_running,
            gateway_port: routing.port,
            live_gateway: None,
            live_matches,
            routes: applied_routes
                .iter()
                .map(|(id, route)| {
                    let mut info = claude_desktop_gateway::route_info(id, route);
                    if routing.mode == ClaudeDesktopMode::Aggregate
                        && id.starts_with(AGGREGATE_MODEL_PREFIX)
                    {
                        info.provider_id = routing
                            .members
                            .iter()
                            .find(|provider| aggregate_model_id(provider, &route.model) == *id)
                            .cloned();
                    } else {
                        info.provider_id = active.as_ref().map(|profile| profile.id.clone());
                    }
                    info
                })
                .collect(),
            activity: handle
                .as_ref()
                .map(|gateway| gateway.activity())
                .transpose()?
                .unwrap_or_default(),
        };
        drop(handle);
        drop(guard);
        data.live_gateway = live_port.map(|port| ClaudeDesktopLiveGateway {
            port,
            status: claude_desktop_gateway::probe(port, gateway_running && routing.port == port),
        });
        Ok(data)
    }

    /// 编辑尚未应用时以最后应用的快照核对身份。
    fn live_desktop_profile(
        &self,
        profiles: &[StoredClaudeDesktopProfile],
        active_id: Option<&str>,
        routing: &ClaudeDesktopRouting,
    ) -> Option<(String, ProfileFile)> {
        let paths = self.desktop3p();
        let uuid = paths.applied_id().ok()??;
        let mut matches = profiles
            .iter()
            .filter(|profile| profile.config_uuid == uuid);
        let profile = matches.next()?;
        if matches.next().is_some() {
            return None;
        }
        let raw = std::fs::read(paths.profile(&profile.config_uuid)).ok()?;
        let live: ProfileFile = serde_json::from_slice(&raw).ok()?;
        let active = active_id == Some(profile.id.as_str());
        let gateway_url;
        let snapshot;
        let (url, key, scheme) = if active && routing.mode != ClaudeDesktopMode::Direct {
            if routing.port == 0
                || routing.token.is_empty()
                || Self::applied_routes(routing).is_err()
            {
                return None;
            }
            gateway_url = format!("http://127.0.0.1:{}", routing.port);
            (
                Some(gateway_url.as_str()),
                Some(routing.token.as_str()),
                "bearer",
            )
        } else if let Some(raw) = routing.snapshot.as_deref().filter(|_| active) {
            snapshot = serde_json::from_str::<ProfileFile>(raw).ok()?;
            (
                snapshot.base_url.as_deref(),
                snapshot.api_key.as_deref(),
                snapshot.auth_scheme.as_deref().unwrap_or("bearer"),
            )
        } else {
            if !routing.token.is_empty() && live.api_key.as_deref() == Some(routing.token.as_str())
            {
                return None;
            }
            (
                profile.base_url.as_deref(),
                profile.api_key.as_deref(),
                profile.auth_scheme.as_str(),
            )
        };
        if !live.matches_identity(url, key, scheme, true) {
            return None;
        }
        Some((profile.id.clone(), live))
    }

    pub(super) fn live_desktop_id(&self) -> AppResult<Option<String>> {
        let profiles = self.database.claude_desktop_profiles()?;
        if profiles.is_empty() {
            return Ok(None);
        }
        let active = self.database.active_claude_desktop_profile()?;
        let routing = self.database.claude_desktop_routing()?;
        Ok(self
            .live_desktop_profile(&profiles, active.as_deref(), &routing)
            .map(|(id, _)| id))
    }

    pub fn claude_desktop_list(&self) -> AppResult<Vec<ClaudeDesktopProfileSummary>> {
        let active = self.database.active_claude_desktop_profile()?;
        let routing = self.database.claude_desktop_routing()?;
        let profiles = self.database.claude_desktop_profiles()?;
        let mut summaries: Vec<_> = profiles.iter().map(summary).collect();
        if let Some(index) = profiles
            .iter()
            .position(|profile| Some(profile.id.as_str()) == active.as_deref())
        {
            let profile = &profiles[index];
            let matches = if routing.mode == ClaudeDesktopMode::Direct {
                let draft = render_profile(profile, None)?;
                routing.snapshot.as_ref() == Some(&draft)
                    && !read_meta(&self.desktop3p().meta()).is_ok_and(|meta| {
                        meta.is_some_and(|meta| {
                            meta.entries.iter().any(|entry| {
                                entry.id == profile.config_uuid && entry.name != profile.name
                            })
                        })
                    })
            } else {
                let applied: Option<BTreeMap<String, GatewayRoute>> = routing
                    .gateway_routes
                    .as_deref()
                    .and_then(|snapshot| serde_json::from_str(snapshot).ok());
                self.desktop_gateway_config(profile, &routing)
                    .is_ok_and(|draft| applied.as_ref() == Some(&draft))
            };
            summaries[index].has_unapplied_changes = !matches;
        }
        if let Some((id, live)) = self.live_desktop_profile(&profiles, active.as_deref(), &routing)
        {
            if let Some(summary) = summaries.iter_mut().find(|summary| summary.id == id) {
                if routing.mode == ClaudeDesktopMode::Direct
                    || active.as_deref() != Some(id.as_str())
                {
                    summary.model = parse_live_models(&live.inference_models)
                        .into_iter()
                        .map(|model| model.name)
                        .next();
                }
            }
        }
        Ok(summaries)
    }

    pub fn claude_desktop_get(&self, id: &str) -> AppResult<ClaudeDesktopProfileDetail> {
        let _guard = self.operation_guard()?;
        if self.database.active_claude_desktop_profile()?.as_deref() == Some(id) {
            let _ = self.harvest(&sync::SyncTrigger::BeforeProfileRead {
                client: sync::ClientId::ClaudeDesktop,
                target_id: id.to_string(),
            });
        }
        Ok(detail(self.database.claude_desktop_profile(id)?))
    }

    /// 保存供应商；映射模式需重新应用，避免修改运行中网关的投影。
    pub fn claude_desktop_save(
        &self,
        id: Option<&str>,
        mut input: ClaudeDesktopProfileInput,
    ) -> AppResult<ClaudeDesktopProfileDetail> {
        let _guard = self.operation_guard()?;
        input.name = super::validated_name(&input.name)?;
        input.base_url = clean(input.base_url);
        input.api_key = clean(input.api_key);
        validate_desktop_api_key(input.api_key.as_deref())?;
        input.kind = clean(input.kind);
        input.admin_url = clean(input.admin_url);
        input.icon = clean(input.icon);
        let scheme = match input.auth_scheme.as_deref() {
            None => "bearer".to_string(),
            Some(scheme @ ("bearer" | "x-api-key")) => scheme.to_string(),
            Some(other) => return Err(app_err!("不支持的鉴权方式：{other}")),
        };
        input.auth_scheme = Some(scheme);
        if let Some(models) = &mut input.models {
            let mut roles = HashSet::new();
            for model in models {
                model.name = model.name.trim().to_string();
                if !SLOT_ORDER.contains(&model.slot.as_str()) || !roles.insert(model.slot.clone()) {
                    return Err(app_err!("模型角色无效或重复：{}", model.slot));
                }
                if model.name.is_empty() {
                    return Err(app_err!("请填写实际请求模型"));
                }
                model.upstream_model = None;
            }
        }
        let timestamp = now_ms().to_string();
        let stored = match id {
            Some(id) => self
                .database
                .update_claude_desktop_profile(id, &input, &timestamp, None)?,
            None => {
                let config_uuid = new_config_uuid()?;
                self.database
                    .insert_claude_desktop_profile(&input, &config_uuid, &timestamp)?
            }
        };
        Ok(detail(stored))
    }

    pub fn claude_desktop_reorder(&self, ids: &[String]) -> AppResult<()> {
        self.database
            .reorder_claude_desktop_profiles(ids, &now_ms().to_string())
    }

    pub fn claude_desktop_duplicate(&self, id: &str) -> AppResult<ClaudeDesktopProfileDetail> {
        let _guard = self.operation_guard()?;
        if self.database.active_claude_desktop_profile()?.as_deref() == Some(id) {
            let _ = self.harvest(&sync::SyncTrigger::BeforeProfileClone {
                client: sync::ClientId::ClaudeDesktop,
                target_id: id.to_string(),
            });
        }
        let stored = self.database.claude_desktop_profile(id)?;
        validate_desktop_api_key(stored.api_key.as_deref())?;
        let profiles = self.database.claude_desktop_profiles()?;
        let (candidate, copy_index) = super::profile_copy_plan(
            id,
            profiles
                .iter()
                .map(|profile| (profile.id.as_str(), profile.name.as_str())),
        )?;
        let timestamp = now_ms().to_string();
        // 副本用新 uuid：configLibrary 文件名按 profile 终身绑定，副本是独立配置。
        let created = self.database.insert_claude_desktop_profile(
            &ClaudeDesktopProfileInput {
                name: candidate,
                kind: stored.kind.clone(),
                base_url: stored.base_url.clone(),
                api_key: stored.api_key.clone(),
                auth_scheme: Some(stored.auth_scheme.clone()),
                models: parse_models(&stored.models).into(),
                admin_url: stored.admin_url.clone(),
                icon: stored.icon.clone(),
                show_balance: stored.show_balance,
                description: stored.description.clone(),
                fetched_models: Some(parse_fetched_models(&stored.fetched_models)),
            },
            &new_config_uuid()?,
            &timestamp,
        )?;
        let mut ordered_ids: Vec<String> = profiles.into_iter().map(|profile| profile.id).collect();
        ordered_ids.insert(copy_index, created.id.clone());
        self.database
            .reorder_claude_desktop_profiles(&ordered_ids, &timestamp)?;
        Ok(detail(created))
    }

    pub fn claude_desktop_delete(&self, id: &str) -> AppResult<()> {
        let _guard = self.operation_guard()?;
        let routing = self.database.claude_desktop_routing()?;
        let active = self.database.active_claude_desktop_profile()?;
        if active.is_some()
            && routing.mode == ClaudeDesktopMode::Aggregate
            && routing.members.iter().any(|member| member == id)
        {
            return Err(app_err!("请先从聚合成员中移除并重新应用，再删除供应商"));
        }
        // UUID 仍被 Desktop 选中时，即使凭证不可读也不能删除。
        let stored = self.database.claude_desktop_profile(id)?;
        let selected = self.desktop3p().applied_id()?;
        if selected.as_deref() == Some(stored.config_uuid.as_str())
            || (active.as_deref() == Some(id) && routing.mode != ClaudeDesktopMode::Direct)
        {
            return Err(app_err!(
                "无法删除使用中的 Claude Desktop 供应商配置，请先切换到其他配置"
            ));
        }
        self.database.delete_claude_desktop_profile(id)?;
        tauri_plugin_log::log::info!(
            "[provider.claude-desktop.delete] profile_id={id} outcome=success msg=\"已删除 Claude Desktop 供应商配置\""
        );
        Ok(())
    }

    fn desktop_gateway_config(
        &self,
        selected: &StoredClaudeDesktopProfile,
        routing: &ClaudeDesktopRouting,
    ) -> AppResult<BTreeMap<String, GatewayRoute>> {
        let mut routes = BTreeMap::new();
        let mut ids = vec![selected.id.clone()];
        if routing.mode == ClaudeDesktopMode::Aggregate {
            for id in &routing.members {
                if !ids.contains(id) {
                    ids.push(id.clone());
                }
            }
        }
        for id in ids {
            let profile = self.database.claude_desktop_profile(&id)?;
            let base = profile
                .base_url
                .as_deref()
                .filter(|value| !value.trim().is_empty())
                .ok_or_else(|| app_err!("供应商 {} 缺少 API 地址", profile.name))?;
            let key = profile
                .api_key
                .as_deref()
                .filter(|value| !value.trim().is_empty())
                .ok_or_else(|| app_err!("供应商 {} 缺少 API Key", profile.name))?;
            validate_desktop_api_key(Some(key))?;
            let models = parse_models(&profile.models);
            if routing.mode == ClaudeDesktopMode::Direct {
                if models
                    .iter()
                    .any(|model| direct_model_id(profile.base_url.as_deref(), model).is_none())
                {
                    return Err(app_err!("直连需要 Claude 角色模型 ID，请改用路由或聚合"));
                }
                continue;
            }
            if models.is_empty() {
                return Err(app_err!("供应商 {} 至少需要一个模型", profile.name));
            }
            for model in models {
                let route_id = if id == selected.id {
                    canonical_catalog(&model.slot)
                        .ok_or_else(|| app_err!("模型角色无效"))?
                        .to_string()
                } else {
                    aggregate_model_id(&id, &model.name)
                };
                let label = model
                    .label_override
                    .filter(|label| !label.trim().is_empty())
                    .unwrap_or_else(|| model.name.clone());
                let context = if model.supports_1m { " · 1M" } else { "" };
                let description = format!("{} · {}{context}", profile.name, model.name);
                routes.insert(
                    route_id,
                    GatewayRoute {
                        base: base.to_string(),
                        key: key.to_string(),
                        scheme: profile.auth_scheme.clone(),
                        model: model.name,
                        label: format!("{} / {label}", profile.name),
                        menu_label: Some(label),
                        menu_description: Some(description),
                        supports_1m: model.supports_1m,
                    },
                );
            }
        }
        if routes.len() > 200 {
            return Err(app_err!("Claude Desktop 最多支持 200 个模型"));
        }
        Ok(routes)
    }

    pub fn restore_desktop_gateway(&self) -> AppResult<()> {
        let _guard = self.operation_guard()?;
        let routing = self.database.claude_desktop_routing()?;
        if routing.mode == ClaudeDesktopMode::Direct
            || routing.port == 0
            || routing.token.is_empty()
            || self
                .desktop_gateway_guard()?
                .as_ref()
                .is_some_and(|gateway| gateway.is_running())
        {
            return Ok(());
        }
        let Some(id) = self.database.active_claude_desktop_profile()? else {
            return Ok(());
        };
        let _ = self.database.claude_desktop_profile(&id)?;
        let handle = Self::start_applied_desktop_gateway(&routing)?;
        self.replace_desktop_gateway(Some(handle))
    }

    fn applied_routes(routing: &ClaudeDesktopRouting) -> AppResult<BTreeMap<String, GatewayRoute>> {
        let raw = routing
            .gateway_routes
            .as_deref()
            .ok_or_else(|| app_err!("缺少已应用的网关快照，请重新应用"))?;
        serde_json::from_str(raw).map_err(|error| app_err!("网关快照无效: {error}"))
    }

    fn start_applied_desktop_gateway(routing: &ClaudeDesktopRouting) -> AppResult<GatewayHandle> {
        let routes = Self::applied_routes(routing)?;
        let client = tauri::async_runtime::block_on(crate::network::Network::current())
            .map_err(|error| app_err!("{error}"))?
            .client()
            .map_err(|error| app_err!("{error}"))?;
        claude_desktop_gateway::start_blocking(
            GatewayConfig {
                token: routing.token.clone(),
                routes,
            },
            client,
            routing.port,
        )
    }

    /// 返回是否改写了当前 Live 地址，调用方据此提示重启。
    pub fn claude_desktop_set_gateway_port(&self, port: u16) -> AppResult<bool> {
        if port < 1024 {
            return Err(app_err!("网关端口应在 1024–65535 之间"));
        }
        let _guard = self.operation_guard()?;
        let mut routing = self.database.claude_desktop_routing()?;
        if port == routing.port {
            return Ok(false);
        }
        if routing.mode == ClaudeDesktopMode::Direct {
            let _listener = std::net::TcpListener::bind(("127.0.0.1", port))
                .map_err(|error| app_err!("路由网关无法监听 127.0.0.1:{port}: {error}"))?;
            routing.port = port;
            self.database.save_claude_desktop_routing(&routing)?;
            return Ok(false);
        }
        let paths = self.desktop3p();
        let active = self
            .database
            .active_claude_desktop_profile()?
            .ok_or_else(|| app_err!("请先在当前 Agmux 应用路由配置"))?;
        let stored = self.database.claude_desktop_profile(&active)?;
        let path = paths.profile(&stored.config_uuid);
        let old_url = format!("http://127.0.0.1:{}", routing.port);
        let live = (paths.applied_id()?.as_deref() == Some(stored.config_uuid.as_str()))
            .then(|| read_json_object(&path, "Claude Desktop Live"))
            .transpose()?
            .filter(|live| {
                live.get("inferenceGatewayBaseUrl").and_then(Value::as_str)
                    == Some(old_url.as_str())
            });
        routing.port = port;
        let handle = Self::start_applied_desktop_gateway(&routing)?;
        let changed_live = if let Some(mut live) = live {
            live.insert(
                "inferenceGatewayBaseUrl".into(),
                json!(format!("http://127.0.0.1:{port}")),
            );
            let bytes = serde_json::to_vec_pretty(&live)
                .map_err(|error| app_err!("Claude Desktop 配置序列化失败: {error}"))?;
            backup_file(&path, &self.paths.config_backup, "claude-desktop-profile")?;
            crate::fsutil::with_file_rollback(std::slice::from_ref(&path), || {
                atomic_write(&path, &bytes)?;
                self.database.save_claude_desktop_routing(&routing)
            })?;
            true
        } else {
            self.database.save_claude_desktop_routing(&routing)?;
            false
        };
        self.replace_desktop_gateway(Some(handle))?;
        Ok(changed_live)
    }

    /// 聚合开关只记住选择；不改 live、当前网关或激活供应商。
    pub fn claude_desktop_set_members(&self, members: Vec<String>) -> AppResult<()> {
        let _guard = self.operation_guard()?;
        let mut selected = Vec::new();
        for id in members {
            self.database.claude_desktop_profile(&id)?;
            if !selected.contains(&id) {
                selected.push(id);
            }
        }
        let mut routing = self.database.claude_desktop_routing()?;
        routing.selected_members = Some(selected);
        self.database.save_claude_desktop_routing(&routing)
    }

    pub fn claude_desktop_apply(&self, id: &str) -> AppResult<()> {
        self.claude_desktop_apply_confirmed(id, false, None, None)
            .map_err(|error| app_err!("{error}"))
    }

    /// 写 3P 四件套：两个 claude_desktop_config.json 置 deploymentMode=3p、
    /// profile 本体、_meta.json（entries 只保留当前激活项与外来条目）。
    /// 上一家激活配置的 profile 文件一并撤下，configLibrary 不残留半管理条目。
    pub fn claude_desktop_apply_confirmed(
        &self,
        id: &str,
        overwrite: bool,
        mode: Option<ClaudeDesktopMode>,
        members: Option<Vec<String>>,
    ) -> Result<(), ProfileApplyError> {
        let _guard = self.operation_guard()?;
        let mut routing = self.database.claude_desktop_routing()?;
        if let Some(mode) = mode {
            routing.mode = mode;
        }
        if routing.mode == ClaudeDesktopMode::Aggregate {
            let selected = members
                .or_else(|| routing.selected_members.clone())
                .unwrap_or_else(|| routing.members.clone());
            routing.members = vec![id.to_string()];
            for member in selected {
                if !routing.members.contains(&member) {
                    routing.members.push(member);
                }
            }
            routing.selected_members = Some(routing.members.clone());
        }
        let previous = self.active_desktop_uuid().ok().flatten();
        self.apply_desktop_locked(id, routing, previous, DesktopWrite::Apply { overwrite })
    }

    pub(super) fn active_desktop_uuid(&self) -> AppResult<Option<String>> {
        let Some(id) = self.database.active_claude_desktop_profile()? else {
            return Ok(None);
        };
        Ok(Some(self.database.claude_desktop_profile(&id)?.config_uuid))
    }

    fn desktop_uuids(&self, previous: Option<&String>) -> AppResult<HashSet<String>> {
        let mut ids: HashSet<_> = self
            .database
            .claude_desktop_config_uuids()?
            .into_iter()
            .collect();
        ids.extend(previous.cloned());
        Ok(ids)
    }

    pub(super) fn reconcile_desktop_after_restore(
        &self,
        previous: Option<String>,
    ) -> AppResult<()> {
        let Some(id) = self.database.active_claude_desktop_profile()? else {
            return previous.map_or(Ok(()), |uuid| self.restore_official_locked(Some(uuid)));
        };
        let routing = self.database.claude_desktop_routing()?;
        self.apply_desktop_locked(&id, routing, previous, DesktopWrite::Restore)
            .map_err(|error| app_err!("{error}"))
    }

    fn apply_desktop_locked(
        &self,
        id: &str,
        mut routing: ClaudeDesktopRouting,
        previous: Option<String>,
        action: DesktopWrite,
    ) -> Result<(), ProfileApplyError> {
        let restoring = matches!(action, DesktopWrite::Restore);
        let paths = self.desktop3p();
        let stored = self.database.claude_desktop_profile(id)?;
        if !stored
            .config_uuid
            .chars()
            .all(|c| c.is_ascii_hexdigit() || c == '-')
            || stored.config_uuid.is_empty()
        {
            return Err(app_err!("Claude Desktop 配置标识无效").into());
        }
        let route = routing.mode != ClaudeDesktopMode::Direct;
        // 恢复备份中实际应用的路由，保留编辑后尚未应用的供应商与聚合选择。
        let config = match (restoring, route) {
            (true, true) => Self::applied_routes(&routing)?,
            (true, false) => BTreeMap::new(),
            (false, _) => self.desktop_gateway_config(&stored, &routing)?,
        };
        let gateway_routes = if restoring {
            routing.gateway_routes.clone()
        } else if route {
            Some(
                serde_json::to_string(&config)
                    .map_err(|error| app_err!("网关快照序列化失败: {error}"))?,
            )
        } else {
            None
        };
        let mut pending_gateway = None;
        let mut gateway_update = None;
        if route {
            if routing.token.is_empty() || gateway_routes != routing.gateway_routes {
                routing.token = new_gateway_token()?;
            }
            let client = tauri::async_runtime::block_on(crate::network::Network::current())
                .map_err(|error| app_err!("{error}"))?
                .client()
                .map_err(|error| app_err!("{error}"))?;
            let gateway = GatewayConfig {
                token: routing.token.clone(),
                routes: config.clone(),
            };
            let reuse = self
                .desktop_gateway_guard()?
                .as_ref()
                .is_some_and(|current| current.port == routing.port && current.is_running());
            if reuse {
                gateway_update = Some((gateway, client));
            } else {
                let handle = claude_desktop_gateway::start_blocking(gateway, client, routing.port)?;
                routing.port = handle.port;
                pending_gateway = Some(handle);
            }
        }
        routing.gateway_routes = gateway_routes;
        let snapshot = match routing.snapshot.as_ref() {
            Some(raw) if restoring => {
                serde_json::from_str::<ProfileFile>(raw)
                    .map_err(|_| app_err!("备份的桌面端配置无效"))?;
                raw.clone()
            }
            _ => render_profile(&stored, None)?,
        };
        let gateway_profile = route
            .then(|| {
                let url = format!("http://127.0.0.1:{}", routing.port);
                render_profile(&stored, Some((&url, &routing.token, &config)))
            })
            .transpose()?;
        let profile_path = paths.profile(&stored.config_uuid);
        let meta_path = paths.meta();
        let previous_path = previous
            .as_deref()
            .map(|uuid| paths.profile(uuid))
            .filter(|path| path != &profile_path);
        let mut rollback_paths = vec![
            paths.config.clone(),
            paths.p3_config.clone(),
            profile_path.clone(),
            meta_path.clone(),
        ];
        if let Some(previous) = &previous_path {
            rollback_paths.push(previous.clone());
        }
        // 损坏守卫：存在的文件非空且不是 JSON 对象 → 需用户确认才覆盖
        let damaged = rollback_paths.iter().any(|path| {
            std::fs::read_to_string(path)
                .is_ok_and(|raw| !raw.trim().is_empty() && read_json_object(path, "").is_err())
        });
        if damaged && !matches!(action, DesktopWrite::Apply { overwrite: true }) {
            return Err(ProfileApplyError::overwrite_required());
        }
        if !damaged && !restoring {
            self.harvest(&sync::SyncTrigger::BeforeLiveOverwrite {
                client: sync::ClientId::ClaudeDesktop,
                target_id: id.to_string(),
            })?;
        }
        let our_uuids = self.desktop_uuids(previous.as_ref())?;
        let result = crate::fsutil::with_file_rollback(&rollback_paths, || {
            paths.set_deployment_mode("3p", &self.paths.config_backup)?;
            if let Some(previous) = &previous_path {
                backup_file(
                    previous,
                    &self.paths.config_backup,
                    "claude-desktop-profile",
                )?;
                let _ = std::fs::remove_file(previous);
            }
            backup_file(
                &profile_path,
                &self.paths.config_backup,
                "claude-desktop-profile",
            )?;
            atomic_write(
                &profile_path,
                gateway_profile.as_deref().unwrap_or(&snapshot).as_bytes(),
            )?;
            let mut meta = read_meta(&meta_path)?.unwrap_or_default();
            meta.entries.retain(|entry| !our_uuids.contains(&entry.id));
            meta.entries.push(MetaEntry {
                id: stored.config_uuid.clone(),
                name: stored.name.clone(),
            });
            meta.applied_id = Some(stored.config_uuid.clone());
            write_meta(&meta, &meta_path)?;
            if restoring {
                return self.database.save_claude_desktop_routing(&routing);
            }
            routing.snapshot = Some(snapshot);
            self.database.commit_claude_desktop_apply(
                Some(id),
                &routing,
                &format!("profile_id={id} profile_name={:?}", stored.name),
                &now_ms().to_string(),
            )
        });
        result?;
        if let Some((config, client)) = gateway_update {
            self.desktop_gateway_guard()?
                .as_ref()
                .expect("apply holds the operation lock")
                .replace_config(config, client);
        } else {
            self.replace_desktop_gateway(pending_gateway)?;
        }
        tauri_plugin_log::log::info!(
            "[apply.claude-desktop] profile_id={id} outcome=success msg=\"已写入 Claude Desktop 3P 配置，需完全重启桌面端生效\""
        );
        Ok(())
    }

    /// 恢复官方模式：deploymentMode 写回 1p、撤下 Agmux 的 profile 与 meta 条目
    /// （外来条目保留）。无激活且 meta 无我们的条目时幂等成功。
    pub fn claude_desktop_restore_official(&self) -> AppResult<()> {
        let _guard = self.operation_guard()?;
        self.restore_official_locked(None)
    }

    fn restore_official_locked(&self, previous: Option<String>) -> AppResult<()> {
        let paths = self.desktop3p();
        let meta_path = paths.meta();
        let meta = read_meta(&meta_path)?.unwrap_or_default();
        let our_uuids = self.desktop_uuids(previous.as_ref())?;
        let mut owned_files: Vec<PathBuf> = meta
            .entries
            .iter()
            .filter(|entry| our_uuids.contains(&entry.id))
            .map(|entry| paths.profile(&entry.id))
            .collect();
        let restoring = previous.is_some();
        if let Some(uuid) = previous.or_else(|| self.active_desktop_uuid().ok().flatten()) {
            let path = paths.profile(&uuid);
            if !owned_files.contains(&path) {
                owned_files.push(path);
            }
        }
        let has_ours =
            !owned_files.is_empty() || self.database.active_claude_desktop_profile()?.is_some();
        if !has_ours {
            return Ok(());
        }
        let mut rollback_paths = vec![
            paths.config.clone(),
            paths.p3_config.clone(),
            meta_path.clone(),
        ];
        rollback_paths.extend(owned_files.iter().cloned());
        let routing = self.database.claude_desktop_routing()?;
        let mut next_meta = meta;
        crate::fsutil::with_file_rollback(&rollback_paths, || {
            paths.set_deployment_mode("1p", &self.paths.config_backup)?;
            for file in &owned_files {
                backup_file(file, &self.paths.config_backup, "claude-desktop-profile")?;
                let _ = std::fs::remove_file(file);
            }
            next_meta
                .entries
                .retain(|entry| !our_uuids.contains(&entry.id));
            // appliedId 指认"当前生效的 3P 配置"；我们撤走后它就是空位——
            // 直接删键，而不是谎称某个从未被应用的外来条目已生效
            if next_meta
                .applied_id
                .as_deref()
                .is_some_and(|id| our_uuids.contains(id))
            {
                next_meta.applied_id = None;
            }
            write_meta(&next_meta, &meta_path)?;
            if restoring {
                return Ok(());
            }
            self.database.commit_claude_desktop_apply(
                None,
                &ClaudeDesktopRouting {
                    port: routing.port,
                    selected_members: routing.selected_members.or(Some(routing.members)),
                    ..Default::default()
                },
                "official",
                &now_ms().to_string(),
            )
        })?;
        self.replace_desktop_gateway(None)?;
        tauri_plugin_log::log::info!(
            "[restore.claude-desktop] outcome=success msg=\"已恢复 Claude Desktop 官方模式，需完全重启桌面端生效\""
        );
        Ok(())
    }

    /// 外部改过 3P 配置时，把 live 托管字段回写进激活快照（四道守卫对齐
    /// sync_active_claude_settings）。appliedId 不指向我们的 uuid 说明用户在
    /// 桌面端 GUI 切走或恢复官方：不回写、不动库，状态栏显示真实态。
    pub(super) fn sync_active_claude_desktop(&self) -> AppResult<sync::SyncOutcome> {
        let Some(id) = self.database.active_claude_desktop_profile()? else {
            return Ok(sync::SyncOutcome::bare(sync::SyncKind::NoActiveProfile));
        };
        let stored = self.database.claude_desktop_profile(&id)?;
        let paths = self.desktop3p();
        match paths.applied_id() {
            Err(_) => {
                return Ok(sync::SyncOutcome::of(
                    sync::SyncKind::LiveUnreadable,
                    &stored.name,
                ))
            }
            Ok(None) => {
                return Ok(sync::SyncOutcome::of(
                    sync::SyncKind::LiveAbsent,
                    &stored.name,
                ))
            }
            Ok(Some(uuid)) if uuid != stored.config_uuid => {
                return Ok(sync::SyncOutcome::of(
                    sync::SyncKind::OwnershipMismatch,
                    &stored.name,
                ));
            }
            Ok(Some(_)) => {}
        }
        let raw = match std::fs::read_to_string(paths.profile(&stored.config_uuid)) {
            Ok(raw) => raw,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(sync::SyncOutcome::of(
                    sync::SyncKind::LiveAbsent,
                    &stored.name,
                ));
            }
            Err(_) => {
                return Ok(sync::SyncOutcome::of(
                    sync::SyncKind::LiveUnreadable,
                    &stored.name,
                ));
            }
        };
        let live: ProfileFile = match serde_json::from_str(&raw) {
            Ok(live) => live,
            Err(error) => {
                tauri_plugin_log::log::warn!(
                    "[sync.claude-desktop.parse] profile={:?} outcome=failure failure_kind=parse_error msg=\"profile 文件不是有效 JSON\"",
                    stored.name
                );
                return Ok(
                    sync::SyncOutcome::of(sync::SyncKind::LiveParseError, &stored.name)
                        .with_position(sync::parse_error_position(&error.to_string())),
                );
            }
        };
        let mut routing = self.database.claude_desktop_routing()?;
        let snapshot = render_profile(&stored, None)?;
        if routing.mode != ClaudeDesktopMode::Direct
            || routing
                .snapshot
                .as_ref()
                .is_some_and(|applied| applied != &snapshot)
        {
            // 本地地址与令牌是应用产物，不是供应商凭证或上游模型映射。
            return Ok(sync::SyncOutcome::of(
                sync::SyncKind::Unchanged,
                &stored.name,
            ));
        }
        let live_scheme = live.auth_scheme.as_deref().unwrap_or("bearer");
        if (!routing.token.is_empty() && live.api_key.as_deref() == Some(routing.token.as_str()))
            || !live.matches_identity(
                stored.base_url.as_deref(),
                stored.api_key.as_deref(),
                &stored.auth_scheme,
                false,
            )
        {
            return Ok(sync::SyncOutcome::of(
                sync::SyncKind::OwnershipMismatch,
                &stored.name,
            ));
        }
        let mut live_models = parse_live_models(&live.inference_models);
        for (live, expected) in live_models.iter_mut().zip(parse_models(&stored.models)) {
            if direct_model_id(stored.base_url.as_deref(), &expected).as_deref()
                == Some(live.name.as_str())
            {
                if live.name != expected.name
                    && expected.label_override.is_none()
                    && live.label_override.as_deref() == Some(expected.name.as_str())
                {
                    live.label_override = None;
                }
                live.name = expected.name;
                live.slot = expected.slot;
            }
        }
        if live_models == parse_models(&stored.models) {
            return Ok(sync::SyncOutcome::of(
                sync::SyncKind::Unchanged,
                &stored.name,
            ));
        }
        let input = ClaudeDesktopProfileInput {
            name: stored.name.clone(),
            kind: stored.kind.clone(),
            base_url: live.base_url,
            api_key: live.api_key,
            auth_scheme: Some(live_scheme.to_string()),
            models: Some(live_models),
            admin_url: stored.admin_url.clone(),
            icon: stored.icon.clone(),
            show_balance: stored.show_balance,
            description: stored.description.clone(),
            fetched_models: Some(parse_fetched_models(&stored.fetched_models)),
        };
        let mut synced = stored.clone();
        synced.base_url = input.base_url.clone();
        synced.api_key = input.api_key.clone();
        synced.auth_scheme = input.auth_scheme.clone().unwrap_or_else(|| "bearer".into());
        synced.models = Some(
            serde_json::to_string(&input.models)
                .map_err(|error| app_err!("模型序列化失败: {error}"))?,
        );
        routing.snapshot = Some(render_profile(&synced, None)?);
        self.database.update_claude_desktop_profile(
            &id,
            &input,
            &now_ms().to_string(),
            Some(&routing),
        )?;
        Ok(sync::SyncOutcome::of(sync::SyncKind::Wrote, &stored.name))
    }

    /// 卡片测试连通：复用 Claude 侧的 /v1/models 探测（/anthropic 后缀剥回同根）。
    pub async fn claude_desktop_test_profile(
        &self,
        id: &str,
    ) -> AppResult<super::CodexProfileConnectionResult> {
        let stored = self.database.claude_desktop_profile(id)?;
        let (base_url, api_key) = (stored.base_url.as_deref(), stored.api_key.as_deref());
        let base_url = base_url
            .filter(|text| !text.trim().is_empty())
            .ok_or_else(|| app_err!("请先填写 API 地址"))?;
        let api_key = api_key
            .filter(|text| !text.trim().is_empty())
            .ok_or_else(|| app_err!("请先填写 API Key"))?;
        validate_desktop_api_key(Some(api_key))?;
        super::test_claude_connection(base_url, api_key).await
    }
}

// ---------------------------------------------------------------------------
// 进程检测 / 启动 / 重启 / 状态
// ---------------------------------------------------------------------------

fn is_claude_desktop_process(process: &sysinfo::Process) -> bool {
    process.exe().is_some_and(is_claude_desktop_executable)
}

/// 主可执行 .../Claude.app/Contents/MacOS/Claude；helper 包是
/// "Claude Helper.app/Contents/MacOS/Claude Helper (…)"，天然不匹配。
#[cfg(target_os = "macos")]
pub(crate) fn is_claude_desktop_executable(exe: &Path) -> bool {
    exe.to_string_lossy()
        .to_ascii_lowercase()
        .ends_with(".app/contents/macos/claude")
}

#[cfg(windows)]
fn is_claude_desktop_executable(exe: &Path) -> bool {
    let exe_text = exe
        .to_string_lossy()
        .replace('/', "\\")
        .to_ascii_lowercase();
    if !exe_text.ends_with("\\claude.exe") {
        return false;
    }
    // pzs8sxrjxfjjc 是包族发布者哈希，同时命中 WindowsApps 真身
    // （claude_<版本>__pzs8sxrjxfjjc\app）与 Packages 虚拟化目录。
    exe_text.contains("\\anthropicclaude\\")
        || exe_text.contains("pzs8sxrjxfjjc")
        || exe_text.ends_with("\\claude\\claude.exe")
}

pub(super) fn is_claude_main_process(process: &sysinfo::Process) -> bool {
    if !is_claude_desktop_process(process) {
        return false;
    }
    // Windows 的「已拉起」判据只认主进程，Electron helper 不算。
    #[cfg(windows)]
    if process
        .cmd()
        .iter()
        .skip(1)
        .any(|arg| arg.to_string_lossy().starts_with("--type="))
    {
        return false;
    }
    true
}

fn claude_desktop_is_running() -> bool {
    codex_process::process_system()
        .processes()
        .values()
        .any(is_claude_main_process)
}

/// 应用安装位置（固定 + 自动识别，不支持手动覆盖，对齐 Codex）。
fn claude_desktop_install() -> Option<(PathBuf, &'static str)> {
    #[cfg(target_os = "macos")]
    {
        codex_process::macos_app_candidate(&["Claude.app"]).map(|path| (path, "auto"))
    }
    #[cfg(windows)]
    {
        let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from)?;
        let msix = local
            .join("Packages")
            .join(WINDOWS_PACKAGE_DIR)
            .join("LocalCache")
            .join("Local");
        if msix.join("Claude-3p").is_dir() || msix.join("Claude").is_dir() {
            return Some((msix, "local_msix"));
        }
        let exe = ["AnthropicClaude", "Claude"]
            .iter()
            .map(|name| local.join(name).join("claude.exe"))
            .find(|path| path.is_file());
        // shortcut: 官网 exe 的真实目录名需真机核对；AnthropicClaude 是历史 Squirrel 布局
        exe.map(|path| (path, "local_installer"))
            // Store 版 5.x 关闭虚拟化后只有物理 Claude-3p、无 exe：交给 AUMID 启动兜底
            .or_else(|| {
                let dir = local.join("Claude-3p");
                dir.is_dir().then_some((dir, "local_msix"))
            })
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        None
    }
}

#[cfg(any(target_os = "macos", windows))]
fn claude_desktop_version(path: &Path, _source: &str) -> Option<String> {
    #[cfg(target_os = "macos")]
    let output = super::cli::command(Path::new("/usr/bin/plutil"))
        .args(["-extract", "CFBundleShortVersionString", "raw", "-o", "-"])
        .arg(path.join("Contents/Info.plist"))
        .output()
        .ok()?;

    #[cfg(windows)]
    let output = {
        let powershell = PathBuf::from(std::env::var_os("SystemRoot")?)
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let script = if _source == "local_msix" {
            "Get-AppxPackage -Name Claude | Where-Object PackageFamilyName -eq $env:AGMUX_CLAUDE_DESKTOP_PACKAGE | Select-Object -First 1 -ExpandProperty Version"
        } else {
            "(Get-Item -LiteralPath $env:AGMUX_CLAUDE_DESKTOP_EXE).VersionInfo.ProductVersion"
        };
        super::cli::command(&powershell)
            .env("AGMUX_CLAUDE_DESKTOP_EXE", path)
            .env("AGMUX_CLAUDE_DESKTOP_PACKAGE", WINDOWS_PACKAGE_DIR)
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .output()
            .ok()?
    };

    if !output.status.success() {
        return None;
    }
    let version = String::from_utf8(output.stdout).ok()?;
    let version = version.trim();
    (!version.is_empty()).then(|| version.to_owned())
}

#[cfg(not(any(target_os = "macos", windows)))]
fn claude_desktop_version(_path: &Path, _source: &str) -> Option<String> {
    None
}

/// get_state 不读取版本，只有 Agent 工具页主动请求时才探测。
fn claude_desktop_app_status(
    base: &Path,
    include_version: bool,
    running: bool,
) -> ClaudeDesktopAppStatus {
    let install = claude_desktop_install();
    let deployment_mode = read_json_object(&resolve_desktop3p(base).p3_config, CONFIG_FILE_NAME)
        .ok()
        .and_then(|object| {
            object
                .get("deploymentMode")
                .and_then(Value::as_str)
                .map(str::to_string)
        });
    match install {
        Some((path, source)) => ClaudeDesktopAppStatus {
            installed: true,
            version: if include_version {
                claude_desktop_version(&path, source)
            } else {
                None
            },
            running,
            display_path: path.display().to_string(),
            source: source.to_string(),
            deployment_mode,
            mode: ClaudeDesktopMode::Direct,
            members: Vec::new(),
            selected_members: None,
            gateway_running: false,
        },
        None => ClaudeDesktopAppStatus {
            installed: false,
            version: None,
            running,
            display_path: "未识别".into(),
            source: "not_found".into(),
            deployment_mode,
            mode: ClaudeDesktopMode::Direct,
            members: Vec::new(),
            selected_members: None,
            gateway_running: false,
        },
    }
}

fn launch_claude_desktop() -> AppResult<()> {
    #[cfg(target_os = "macos")]
    {
        let app = claude_desktop_install()
            .map(|(path, _)| path)
            .ok_or_else(|| app_err!("未找到可启动的 Claude Desktop 应用"))?;
        // 先常规 open -a；强杀后 LaunchServices 状态未同步时改 open -n 兜底（对齐 Codex）
        if codex_process::macos_open_app(&app, false, "Claude Desktop").is_ok() {
            return Ok(());
        }
        codex_process::macos_open_app(&app, true, "Claude Desktop")
    }
    #[cfg(windows)]
    {
        if let Some((path, source)) = claude_desktop_install() {
            if source == "local_installer" {
                use std::os::windows::process::CommandExt;
                use std::process::{Command, Stdio};
                const CREATE_NO_WINDOW: u32 = 0x08000000;
                Command::new(&path)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn()
                    .map_err(|error| app_err!("无法启动 Claude Desktop: {error}"))?;
                return Ok(());
            }
        }
        codex_process::activate_windows_package_by_aumid(WINDOWS_CLAUDE_AUMIDS)
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        Err(app_err!("当前系统暂不支持启动 Claude Desktop 应用"))
    }
}

impl AppContext {
    /// 完全退出并重启 Claude Desktop（配置无热重载，这是生效的唯一途径）。
    pub fn restart_claude_desktop(&self) -> AppResult<()> {
        let _guard = self.operation_guard()?;
        self.harvest(&sync::SyncTrigger::BeforeProcessStart {
            client: sync::ClientId::ClaudeDesktop,
        })?;
        let process_ids = codex_process::collect_process_ids(is_claude_desktop_process);
        self.restart_ladder(
            RestartIdentity {
                event: "restart_claude_desktop",
                tag: "restart-claude-desktop",
                name: "Claude Desktop",
            },
            &process_ids,
            || codex_process::shutdown_process_ids(&process_ids, is_claude_desktop_process),
            || {
                launch_claude_desktop()?;
                if codex_process::wait_for_running_with(
                    10_000,
                    100,
                    claude_desktop_is_running,
                    std::thread::sleep,
                ) {
                    Ok(())
                } else {
                    Err(app_err!(
                        "Claude Desktop 启动超时，请检查应用是否可以正常打开"
                    ))
                }
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::AppContext;

    #[cfg(target_os = "macos")]
    #[test]
    fn desktop_version_comes_from_the_bundle_marketing_version() {
        let app = tempfile::tempdir().unwrap();
        let contents = app.path().join("Contents");
        std::fs::create_dir(&contents).unwrap();
        assert_eq!(claude_desktop_version(app.path(), "auto"), None);
        std::fs::write(
            contents.join("Info.plist"),
            r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleVersion</key><string>124</string>
<key>CFBundleShortVersionString</key><string>5.11.2</string>
</dict></plist>"#,
        )
        .unwrap();
        assert_eq!(
            claude_desktop_version(app.path(), "auto").as_deref(),
            Some("5.11.2")
        );
    }

    fn test_context() -> (tempfile::TempDir, AppContext) {
        let home = tempfile::tempdir().unwrap();
        let paths = crate::paths::from_home(home.path()).unwrap();
        paths.ensure().unwrap();
        let context = AppContext::new(paths.clone()).unwrap();
        (home, context)
    }

    fn deepseek_input() -> ClaudeDesktopProfileInput {
        ClaudeDesktopProfileInput {
            name: "DeepSeek".into(),
            kind: Some("deepseek".into()),
            base_url: Some("https://api.deepseek.com/anthropic".into()),
            api_key: Some("sk-fixture".into()),
            auth_scheme: Some("bearer".into()),
            models: Some(vec![
                ClaudeDesktopModelSlot {
                    slot: "sonnet".into(),
                    name: "claude-sonnet-5-5".into(),
                    label_override: Some("DeepSeek V4 Flash".into()),
                    supports_1m: false,
                    upstream_model: None,
                },
                ClaudeDesktopModelSlot {
                    slot: "opus".into(),
                    name: "claude-opus-5-5".into(),
                    label_override: Some("DeepSeek V4 Pro".into()),
                    supports_1m: false,
                    upstream_model: None,
                },
            ]),
            admin_url: None,
            icon: None,
            show_balance: true,
            description: None,
            fetched_models: None,
        }
    }

    #[test]
    fn desktop_model_ids_require_a_supported_role_and_version() {
        for name in [
            "claude-sonnet-5",
            "anthropic/claude-opus-5",
            "claude-fable-5-1",
        ] {
            assert!(is_desktop_model_id(name), "{name}");
        }
        for name in [
            "claude-custom",
            "claude-sonnet-",
            "claude-3-5-sonnet",
            "claude-opus-5[1m]",
        ] {
            assert!(!is_desktop_model_id(name), "{name}");
        }
    }

    #[test]
    fn request_model_alone_supports_mapping_and_display_name_defaults_to_it() {
        let (_home, context) = test_context();
        let mut input = deepseek_input();
        input.auth_scheme = None;
        input.base_url = Some("https://relay.example/anthropic".into());
        input.models = Some(
            SLOT_ORDER
                .map(|slot| ClaudeDesktopModelSlot {
                    slot: slot.into(),
                    name: "deepseek-flash".into(),
                    label_override: (slot == "opus").then(|| "Flash".into()),
                    supports_1m: true,
                    upstream_model: None,
                })
                .into(),
        );
        let created = context.claude_desktop_save(None, input).unwrap();
        let stored = context
            .database
            .claude_desktop_profile(&created.id)
            .unwrap();
        assert!(summary(&stored).requires_routing);
        assert_eq!(created.auth_scheme, "bearer");
        assert_eq!(created.models[0].name, "deepseek-flash");
        assert!(created.models[0].label_override.is_none());
        assert!(context
            .claude_desktop_apply_confirmed(
                &created.id,
                false,
                Some(ClaudeDesktopMode::Direct),
                None
            )
            .is_err());
        context
            .claude_desktop_apply_confirmed(
                &created.id,
                false,
                Some(ClaudeDesktopMode::Route),
                None,
            )
            .unwrap();
        let live: Value = serde_json::from_slice(
            &std::fs::read(context.desktop3p().profile(&stored.config_uuid)).unwrap(),
        )
        .unwrap();
        let models = live["inferenceModels"].as_array().unwrap();
        assert_eq!(models.len(), 4);
        assert_eq!(models[0]["name"], "claude-sonnet-5-5");
        assert_eq!(models[0]["labelOverride"], "deepseek-flash");
        assert_eq!(models[1]["labelOverride"], "Flash");
        assert!(models.iter().all(|model| model["prefer1m"] == true));
        assert_eq!(
            context.claude_desktop_get(&created.id).unwrap().models[0].name,
            "deepseek-flash"
        );
        context.claude_desktop_restore_official().unwrap();
    }

    #[test]
    fn maas_desktop_uses_existing_routes_for_non_claude_model_ids() {
        let (_home, context) = test_context();
        let mut input = deepseek_input();
        input.name = "MaaS".into();
        input.kind = Some("maas".into());
        input.base_url = Some("https://maas-api.antdigital.com".into());
        input.show_balance = false;
        input.models = Some(vec![ClaudeDesktopModelSlot {
            slot: "sonnet".into(),
            name: "deepseek-flash".into(),
            label_override: None,
            supports_1m: false,
            upstream_model: None,
        }]);
        let created = context.claude_desktop_save(None, input).unwrap();
        let stored = context
            .database
            .claude_desktop_profile(&created.id)
            .unwrap();
        assert!(summary(&stored).requires_routing);
        let routing = ClaudeDesktopRouting {
            mode: ClaudeDesktopMode::Route,
            ..Default::default()
        };
        let routes = context.desktop_gateway_config(&stored, &routing).unwrap();
        let route = &routes["claude-sonnet-5-5"];
        assert_eq!(route.base, "https://maas-api.antdigital.com");
        assert_eq!(route.scheme, "bearer");
        assert_eq!(route.model, "deepseek-flash");
        assert_eq!(route.key, "sk-fixture");
    }

    #[test]
    fn aggregate_switches_persist_without_applying_and_allow_remembering_none() {
        let (_home, context) = test_context();
        let active = applied_profile(&context);
        let second = context
            .claude_desktop_save(
                None,
                ClaudeDesktopProfileInput {
                    name: "Second".into(),
                    ..Default::default()
                },
            )
            .unwrap();
        let path = context.desktop3p().profile(&active.config_uuid);
        let before = std::fs::read(&path).unwrap();
        let applied = context.database.claude_desktop_routing().unwrap();
        context
            .claude_desktop_set_members(vec![second.id.clone(), second.id.clone()])
            .unwrap();
        let routing = context.database.claude_desktop_routing().unwrap();
        assert_eq!(routing.selected_members, Some(vec![second.id.clone()]));
        assert_eq!(routing.members, applied.members);
        assert_eq!(routing.mode, applied.mode);
        assert_eq!(routing.snapshot, applied.snapshot);
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert_eq!(
            context
                .database
                .active_claude_desktop_profile()
                .unwrap()
                .as_deref(),
            Some(active.id.as_str())
        );
        let reopened = crate::database::Database::open(&context.paths).unwrap();
        assert_eq!(
            reopened.claude_desktop_routing().unwrap().selected_members,
            Some(vec![second.id.clone()])
        );
        assert!(context
            .claude_desktop_set_members(vec!["missing-id".into()])
            .is_err());
        assert_eq!(
            context
                .database
                .claude_desktop_routing()
                .unwrap()
                .selected_members,
            routing.selected_members
        );
        context.claude_desktop_set_members(vec![]).unwrap();
        assert_eq!(
            context.claude_desktop_status().unwrap().selected_members,
            Some(vec![])
        );
        context.claude_desktop_apply(&active.id).unwrap();
        assert_eq!(
            context
                .database
                .claude_desktop_routing()
                .unwrap()
                .selected_members,
            Some(vec![])
        );
        context
            .claude_desktop_set_members(vec![second.id.clone()])
            .unwrap();
        context.claude_desktop_restore_official().unwrap();
        assert_eq!(
            context
                .database
                .claude_desktop_routing()
                .unwrap()
                .selected_members,
            Some(vec![second.id.clone()])
        );
        context.claude_desktop_delete(&second.id).unwrap();
        assert_eq!(
            context
                .database
                .claude_desktop_routing()
                .unwrap()
                .selected_members,
            Some(vec![])
        );
    }

    #[test]
    fn generated_aliases_declare_behavior_without_rewriting_routing_or_real_models() {
        let (_home, context) = test_context();
        let profile = context.claude_desktop_save(None, deepseek_input()).unwrap();
        let stored = context
            .database
            .claude_desktop_profile(&profile.id)
            .unwrap();
        let routes: BTreeMap<String, GatewayRoute> = serde_json::from_value(json!({
            "claude-sonnet-agmux-012345abcdef": {
                "base": "https://upstream.example",
                "key": "private-key",
                "scheme": "bearer",
                "model": "actual-model",
                "label": "Provider / Model",
                "supports_1m": true
            }
        }))
        .unwrap();
        let profile: Value = serde_json::from_str(
            &render_profile(
                &stored,
                Some(("http://127.0.0.1:12345", "local-token", &routes)),
            )
            .unwrap(),
        )
        .unwrap();
        let model = &profile["inferenceModels"][0];
        assert_eq!(model["name"], "claude-sonnet-agmux-012345abcdef");
        assert_eq!(model["behavesAs"], "claude-sonnet-5-5");
        assert_eq!(model["labelOverride"], "Provider / Model");
        assert_eq!(model["supports1m"], true);
        assert!(model.get("prefer1m").is_none());
        assert_eq!(
            routes["claude-sonnet-agmux-012345abcdef"].model,
            "actual-model"
        );
        assert_eq!(
            alias_behavior("claude-opus-agmux-sonnet"),
            Some("claude-opus-5-5")
        );
        for name in [
            "claude-sonnet-4-5",
            "claude-opus-5-5",
            "deepseek-flash",
            "custom-alias",
        ] {
            assert_eq!(alias_behavior(name), None);
        }
    }

    #[test]
    fn official_deepseek_requests_stay_direct_and_flash_never_calls_pro() {
        let (_home, context) = test_context();
        let mut input = deepseek_input();
        input.models = Some(
            SLOT_ORDER
                .iter()
                .map(|slot| ClaudeDesktopModelSlot {
                    slot: (*slot).into(),
                    name: "deepseek-flash".into(),
                    label_override: None,
                    supports_1m: false,
                    upstream_model: None,
                })
                .collect(),
        );
        let created = context.claude_desktop_save(None, input).unwrap();
        let stored = context
            .database
            .claude_desktop_profile(&created.id)
            .unwrap();
        assert!(!summary(&stored).requires_routing);
        context
            .claude_desktop_apply_confirmed(
                &created.id,
                false,
                Some(ClaudeDesktopMode::Direct),
                None,
            )
            .unwrap();
        let live: Value = serde_json::from_slice(
            &std::fs::read(context.desktop3p().profile(&stored.config_uuid)).unwrap(),
        )
        .unwrap();
        assert_eq!(
            live["inferenceGatewayBaseUrl"],
            "https://api.deepseek.com/anthropic"
        );
        for model in live["inferenceModels"].as_array().unwrap() {
            let id = model["name"].as_str().unwrap();
            assert!(id.starts_with("claude-sonnet-") || id.starts_with("claude-haiku-"));
            assert_eq!(model["behavesAs"].as_str(), alias_behavior(id));
            assert!(
                model["behavesAs"]
                    .as_str()
                    .unwrap()
                    .starts_with("claude-sonnet-")
                    || model["behavesAs"]
                        .as_str()
                        .unwrap()
                        .starts_with("claude-haiku-")
            );
            assert_eq!(model["labelOverride"], "deepseek-flash");
        }
        assert!(!context.claude_desktop_status().unwrap().gateway_running);
        assert_eq!(
            context.sync_active_claude_desktop().unwrap().kind,
            sync::SyncKind::Unchanged
        );
        assert!(context
            .claude_desktop_get(&created.id)
            .unwrap()
            .models
            .iter()
            .all(|model| model.name == "deepseek-flash"));
        let mut pro = created.models[0].clone();
        pro.name = "deepseek-v4-pro".into();
        assert!(direct_model_id(stored.base_url.as_deref(), &pro)
            .unwrap()
            .starts_with("claude-opus-"));
        pro.name = "unknown-model".into();
        assert!(direct_model_id(stored.base_url.as_deref(), &pro).is_none());
    }

    #[test]
    fn show_balance_persists_through_save_and_update() {
        let (_home, context) = test_context();
        let created = context.claude_desktop_save(None, deepseek_input()).unwrap();
        assert!(created.show_balance);
        let stored = context
            .database
            .claude_desktop_profile(&created.id)
            .unwrap();
        assert!(stored.show_balance);
        // 关掉开关再保存：库里与详情都要跟着变
        let mut updated_input = deepseek_input();
        updated_input.show_balance = false;
        let updated = context
            .claude_desktop_save(Some(&created.id), updated_input)
            .unwrap();
        assert!(!updated.show_balance);
        assert!(
            !context
                .database
                .claude_desktop_profile(&created.id)
                .unwrap()
                .show_balance
        );
    }

    #[test]
    fn direct_without_manual_models_uses_discovery_and_route_requires_explicit_model() {
        let (_home, context) = test_context();
        let mut input = deepseek_input();
        input.models = Some(Vec::new());
        let created = context.claude_desktop_save(None, input).unwrap();
        context.claude_desktop_apply(&created.id).unwrap();
        let stored = context
            .database
            .claude_desktop_profile(&created.id)
            .unwrap();
        let path = context.desktop3p().profile(&stored.config_uuid);
        let before = std::fs::read(&path).unwrap();
        let live: Value = serde_json::from_slice(&before).unwrap();
        assert_eq!(live["modelDiscoveryEnabled"], true);
        assert!(live.get("inferenceModels").is_none());
        assert!(context
            .claude_desktop_apply_confirmed(
                &created.id,
                false,
                Some(ClaudeDesktopMode::Route),
                None
            )
            .is_err());
        let diagnostics = context.claude_desktop_diagnostics().unwrap();
        assert!(diagnostics.live_matches);
        assert!(!diagnostics.gateway_running);
        assert_eq!(diagnostics.gateway_port, 0);
        assert!(diagnostics.activity.started_at_ms.is_none());
        assert!(diagnostics.activity.models.is_empty());
        let mut modified = live;
        modified["inferenceGatewayBaseUrl"] = json!("https://changed.example");
        std::fs::write(&path, serde_json::to_vec(&modified).unwrap()).unwrap();
        assert!(!context.claude_desktop_diagnostics().unwrap().live_matches);
        std::fs::write(&path, &before).unwrap();
        assert_eq!(std::fs::read(path).unwrap(), before);
        assert_eq!(
            context.database.claude_desktop_routing().unwrap().mode,
            ClaudeDesktopMode::Direct
        );
    }

    #[test]
    fn save_keeps_live_and_saved_draft_survives_passive_sync() {
        let (_home, context) = test_context();
        let stored = applied_profile(&context);
        let path = context.desktop3p().profile(&stored.config_uuid);
        let before = std::fs::read(&path).unwrap();
        let mut input = deepseek_input();
        input.api_key = Some("edited-key".into());
        context
            .claude_desktop_save(Some(&stored.id), input)
            .unwrap();
        context.get_state().unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert!(context.claude_desktop_list().unwrap()[0].has_unapplied_changes);
        assert_eq!(
            context
                .claude_desktop_get(&stored.id)
                .unwrap()
                .api_key
                .as_deref(),
            Some("edited-key")
        );
        context.claude_desktop_apply(&stored.id).unwrap();
        assert!(!context.claude_desktop_list().unwrap()[0].has_unapplied_changes);
        let live: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert_eq!(live["inferenceGatewayApiKey"], "edited-key");
        let mut renamed = deepseek_input();
        renamed.api_key = Some("edited-key".into());
        renamed.name = "Renamed".into();
        context
            .claude_desktop_save(Some(&stored.id), renamed)
            .unwrap();
        assert!(context.claude_desktop_list().unwrap()[0].has_unapplied_changes);
    }

    #[test]
    fn aggregation_routes_credentials_and_models_and_restores_only_applied_snapshot() {
        use axum::{body::Body, http::Request, response::IntoResponse, routing::any};
        tauri::async_runtime::block_on(async {
            async fn echo(request: Request<Body>) -> axum::response::Response {
                let key = request
                    .headers()
                    .get("authorization")
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .to_string();
                let body = axum::body::to_bytes(request.into_body(), 4096)
                    .await
                    .unwrap();
                let body: Value = serde_json::from_slice(&body).unwrap();
                if body["fixture"] == "stream" || body["fixture"] == "late_error" {
                    let tail = if body["fixture"] == "stream" {
                        "data: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":4}}\n\ndata: {\"type\":\"message_stop\"}\n\n"
                    } else {
                        "data: {\"type\":\"error\",\"error\":{\"message\":\"private-error\"}}\n\n"
                    };
                    return ([("content-type", "text/event-stream")], format!("data: {{\"type\":\"message_start\",\"message\":{{\"usage\":{{\"input_tokens\":10,\"output_tokens\":1}}}}}}\n\n{tail}")).into_response();
                }
                if body["fixture"] == "http_error" {
                    return (axum::http::StatusCode::TOO_MANY_REQUESTS, "private-error")
                        .into_response();
                }
                axum::Json(json!({"key":key, "model":body["model"], "usage":{"input_tokens":10,"output_tokens":4}, "thinking": body["thinking"], "output_config": body["output_config"]})).into_response()
            }
            let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
                .await
                .unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            let server = tauri::async_runtime::spawn(async move {
                axum::serve(listener, axum::Router::new().fallback(any(echo)))
                    .await
                    .unwrap();
            });
            let (_home, context) = test_context();
            let create = |name: &str, model: &str, key: &str| {
                context
                    .claude_desktop_save(
                        None,
                        ClaudeDesktopProfileInput {
                            name: name.into(),
                            base_url: Some(base.clone()),
                            api_key: Some(key.into()),
                            models: Some(vec![ClaudeDesktopModelSlot {
                                slot: "sonnet".into(),
                                name: model.into(),
                                label_override: None,
                                supports_1m: model == "glm-fixture",
                                upstream_model: None,
                            }]),
                            ..Default::default()
                        },
                    )
                    .unwrap()
            };
            let first = create("First", "glm-fixture", "first-key");
            let second = create("Second", "kimi-fixture", "second-key");
            let client = reqwest::Client::builder().no_proxy().build().unwrap();
            // apply uses a blocking runtime bridge, just as the IPC command does.
            let applying = context.clone();
            let id = first.id.clone();
            let member = second.id.clone();
            tauri::async_runtime::spawn_blocking(move || {
                applying.claude_desktop_apply_confirmed(
                    &id,
                    false,
                    Some(ClaudeDesktopMode::Aggregate),
                    Some(vec![member]),
                )
            })
            .await
            .unwrap()
            .unwrap();
            assert_eq!(context.live_desktop_id().unwrap().as_ref(), Some(&first.id));
            let routing = context.database.claude_desktop_routing().unwrap();
            let pending = || {
                context
                    .claude_desktop_list()
                    .unwrap()
                    .iter()
                    .any(|profile| profile.has_unapplied_changes)
            };
            assert!(!pending());
            let url = format!("http://127.0.0.1:{}", routing.port);
            let catalog: Value = client
                .get(format!("{url}/v1/models"))
                .bearer_auth(&routing.token)
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            assert_eq!(catalog["data"].as_array().unwrap().len(), 2);
            for model in catalog["data"].as_array().unwrap() {
                let first = model["display_name"] == "glm-fixture";
                assert_eq!(
                    model["description"],
                    if first {
                        "First · glm-fixture · 1M"
                    } else {
                        "Second · kimi-fixture"
                    }
                );
                let id = model["id"].as_str().unwrap();
                let requested = if first {
                    format!("{id}[1m]")
                } else {
                    id.to_string()
                };
                let response: Value = client
                    .post(format!("{url}/v1/messages"))
                    .bearer_auth(&routing.token)
                    .json(&json!({"model":requested,"messages":[],"thinking":{"type":"adaptive"},"output_config":{"effort":"max"}}))
                    .send()
                    .await
                    .unwrap()
                    .json()
                    .await
                    .unwrap();
                assert_eq!(response["thinking"], json!({"type":"adaptive"}));
                assert_eq!(response["output_config"], json!({"effort":"max"}));
                if model["id"]
                    .as_str()
                    .unwrap()
                    .starts_with("claude-sonnet-agmux-")
                {
                    assert_eq!(model["behaves_as"], "claude-sonnet-5-5");
                }
                if first {
                    assert_eq!(response["key"], "Bearer first-key");
                    assert_eq!(response["model"], "glm-fixture");
                } else {
                    assert_eq!(response["key"], "Bearer second-key");
                    assert_eq!(response["model"], "kimi-fixture");
                }
            }
            let model = &catalog["data"][0]["id"];
            for fixture in ["stream", "late_error", "http_error"] {
                let response = client
                    .post(format!("{url}/v1/messages"))
                    .bearer_auth(&routing.token)
                    .json(&json!({"model":model,"fixture":fixture}))
                    .send()
                    .await
                    .unwrap();
                let status = response.status();
                let raw = response.text().await.unwrap();
                if fixture == "http_error" {
                    assert_eq!(status.as_u16(), 429);
                } else {
                    assert_eq!(status.as_u16(), 200);
                    assert!(raw.starts_with("data: {\"type\":\"message_start\""));
                }
            }
            let diagnostics = context.claude_desktop_diagnostics().unwrap();
            assert!(diagnostics.live_matches);
            assert!(diagnostics.gateway_running);
            assert_eq!(diagnostics.routes.len(), 2);
            for route in &diagnostics.routes {
                let provider = if route.upstream_model == "glm-fixture" {
                    &first
                } else {
                    &second
                };
                assert_eq!(route.provider_id.as_deref(), Some(provider.id.as_str()));
            }
            assert_eq!(
                diagnostics
                    .activity
                    .models
                    .iter()
                    .map(|model| model.requests)
                    .sum::<u64>(),
                5
            );
            assert_eq!(
                diagnostics
                    .activity
                    .models
                    .iter()
                    .map(|model| model.completed)
                    .sum::<u64>(),
                3
            );
            assert_eq!(
                diagnostics
                    .activity
                    .models
                    .iter()
                    .map(|model| model.failed)
                    .sum::<u64>(),
                2
            );
            assert_eq!(
                diagnostics
                    .activity
                    .models
                    .iter()
                    .filter_map(|model| model.tokens.input_tokens)
                    .sum::<u64>(),
                40
            );
            assert_eq!(
                diagnostics
                    .activity
                    .models
                    .iter()
                    .filter_map(|model| model.tokens.output_tokens)
                    .sum::<u64>(),
                13
            );
            assert!(diagnostics
                .activity
                .requests
                .iter()
                .any(|event| event.status == Some(200)
                    && event.outcome == crate::models::ClaudeDesktopRequestOutcome::StreamError));
            let serialized = serde_json::to_string(&diagnostics).unwrap();
            for secret in [
                "first-key",
                "second-key",
                routing.token.as_str(),
                "private-error",
            ] {
                assert!(!serialized.contains(secret));
            }
            assert_eq!(
                client
                    .get(format!("{url}/v1/models"))
                    .bearer_auth("wrong")
                    .send()
                    .await
                    .unwrap()
                    .status(),
                401
            );
            assert_eq!(
                client
                    .post(format!("{url}/v1/messages"))
                    .bearer_auth(&routing.token)
                    .json(&json!({"model":"unknown"}))
                    .send()
                    .await
                    .unwrap()
                    .status(),
                400
            );
            assert_eq!(routing.members, vec![first.id.clone(), second.id.clone()]);
            assert_eq!(routing.selected_members.as_ref(), Some(&routing.members));
            context
                .claude_desktop_set_members(vec![second.id.clone()])
                .unwrap();
            let selected = context.database.claude_desktop_routing().unwrap();
            assert_eq!(selected.selected_members, Some(vec![second.id.clone()]));
            assert_eq!(selected.members, routing.members);
            assert_eq!(
                context.claude_desktop_diagnostics().unwrap().routes.len(),
                2
            );
            // A failed write must keep the existing gateway, active pointer and files.
            let invalid = create("Invalid target", "other-model", "other-key");
            let invalid_stored = context
                .database
                .claude_desktop_profile(&invalid.id)
                .unwrap();
            std::fs::create_dir_all(context.desktop3p().profile(&invalid_stored.config_uuid))
                .unwrap();
            let applying = context.clone();
            tauri::async_runtime::spawn_blocking(move || {
                assert!(applying
                    .claude_desktop_apply_confirmed(
                        &invalid.id,
                        false,
                        Some(ClaudeDesktopMode::Route),
                        None
                    )
                    .is_err());
            })
            .await
            .unwrap();
            assert_eq!(
                context
                    .database
                    .active_claude_desktop_profile()
                    .unwrap()
                    .as_deref(),
                Some(first.id.as_str())
            );
            assert_eq!(
                context.database.claude_desktop_routing().unwrap().port,
                routing.port
            );
            assert_eq!(
                context
                    .database
                    .claude_desktop_routing()
                    .unwrap()
                    .selected_members,
                selected.selected_members
            );
            // An edited member leaves the active aggregate pending even across gateway recovery.
            let mut models = second.models;
            models[0].name = "updated-kimi".into();
            context
                .claude_desktop_save(
                    Some(&second.id),
                    ClaudeDesktopProfileInput {
                        name: second.name.clone(),
                        base_url: Some(base),
                        api_key: Some("unapplied-edit".into()),
                        models: Some(models),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert!(pending());
            context.replace_desktop_gateway(None).unwrap();
            wait_for_listener_stop(routing.port).await;
            let recovering = context.clone();
            tauri::async_runtime::spawn_blocking(move || recovering.restore_desktop_gateway())
                .await
                .unwrap()
                .unwrap();
            let member_model = catalog["data"]
                .as_array()
                .unwrap()
                .iter()
                .find(|model| model["display_name"] == "kimi-fixture")
                .unwrap();
            let restored: Value = client
                .post(format!("{url}/v1/messages"))
                .bearer_auth(&routing.token)
                .json(&json!({"model":member_model["id"]}))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            assert_eq!(restored["key"], "Bearer second-key");
            assert_eq!(restored["model"], "kimi-fixture");
            assert!(pending());
            let backup = context.export_database().unwrap();
            let applying = context.clone();
            let id = first.id.clone();
            tauri::async_runtime::spawn_blocking(move || applying.claude_desktop_apply(&id))
                .await
                .unwrap()
                .unwrap();
            assert!(!pending());
            let applying = context.clone();
            let before_switch = context.database.claude_desktop_routing().unwrap();
            tauri::async_runtime::spawn_blocking(move || {
                applying.claude_desktop_apply_confirmed(
                    &second.id,
                    false,
                    Some(ClaudeDesktopMode::Route),
                    None,
                )
            })
            .await
            .unwrap()
            .unwrap();
            let applied = context.database.claude_desktop_routing().unwrap();
            assert_eq!(applied.port, before_switch.port);
            let send = |token: &str| {
                client
                    .post(format!("{url}/v1/messages"))
                    .bearer_auth(token)
                    .json(&json!({"model":"claude-sonnet-5-5","messages":[]}))
                    .send()
            };
            assert_eq!(send(&before_switch.token).await.unwrap().status(), 401);
            let response: Value = send(&applied.token)
                .await
                .unwrap()
                .error_for_status()
                .unwrap()
                .json()
                .await
                .unwrap();
            assert_eq!(response["model"], "updated-kimi");
            assert_eq!(response["key"], "Bearer unapplied-edit");
            assert!(!pending());
            // 恢复时网关应重新使用已应用的聚合快照，未应用的编辑仍保留。
            let restoring = context.clone();
            tauri::async_runtime::spawn_blocking(move || {
                restoring.import_database(backup.to_str().unwrap())
            })
            .await
            .unwrap()
            .unwrap();
            context.get_state().unwrap();
            assert!(pending());
            let restored = context.database.claude_desktop_routing().unwrap();
            assert_eq!(restored.gateway_routes, routing.gateway_routes);
            assert_eq!(send(&applied.token).await.unwrap().status(), 401);
            assert_eq!(send(&routing.token).await.unwrap().status(), 200);
            context.claude_desktop_restore_official().unwrap();
            assert!(!context.claude_desktop_status().unwrap().gateway_running);
            let restored = context.database.claude_desktop_routing().unwrap();
            assert_eq!(restored.mode, ClaudeDesktopMode::Direct);
            assert_eq!(restored.port, routing.port);
            server.abort();
        });
    }

    async fn wait_for_listener_stop(port: u16) {
        for _ in 0..100 {
            if tokio::net::TcpListener::bind(("127.0.0.1", port))
                .await
                .is_ok()
            {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        panic!("gateway did not release port {port}");
    }

    #[test]
    fn gateway_port_change_preserves_routes_and_probes_the_actual_listener() {
        use crate::models::ClaudeDesktopGatewayStatus as GatewayStatus;

        let (_home, context) = test_context();
        let observer_home = tempfile::tempdir().unwrap();
        let mut paths = crate::paths::from_home(observer_home.path()).unwrap();
        paths.claude_desktop_base = context.paths.claude_desktop_base.clone();
        let observer = AppContext::new(paths).unwrap();
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let configured_port = listener.local_addr().unwrap().port();
        drop(listener);
        assert!(!context
            .claude_desktop_set_gateway_port(configured_port)
            .unwrap());
        assert!(!context.claude_desktop_status().unwrap().gateway_running);
        let mut input = deepseek_input();
        let profile = context.claude_desktop_save(None, input.clone()).unwrap();
        context
            .claude_desktop_apply_confirmed(
                &profile.id,
                false,
                Some(ClaudeDesktopMode::Route),
                None,
            )
            .unwrap();
        assert_eq!(
            context.live_desktop_id().unwrap().as_ref(),
            Some(&profile.id)
        );
        let stored = context
            .database
            .claude_desktop_profile(&profile.id)
            .unwrap();
        let path = context.desktop3p().profile(&stored.config_uuid);
        let before = std::fs::read(&path).unwrap();
        let routing = context.database.claude_desktop_routing().unwrap();
        assert_eq!(routing.port, configured_port);
        input.models.as_mut().unwrap()[0].name = "unapplied-draft".into();
        context
            .claude_desktop_save(Some(&profile.id), input)
            .unwrap();

        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(context.claude_desktop_set_gateway_port(port).is_err());
        assert_eq!(
            context.database.claude_desktop_routing().unwrap().port,
            routing.port
        );
        assert_eq!(std::fs::read(&path).unwrap(), before);
        drop(listener);

        assert!(context.claude_desktop_set_gateway_port(port).unwrap());
        let applied = context.database.claude_desktop_routing().unwrap();
        assert_eq!(applied.port, port);
        assert_eq!(applied.gateway_routes, routing.gateway_routes);
        let mut expected: Value = serde_json::from_slice(&before).unwrap();
        expected["inferenceGatewayBaseUrl"] = json!(format!("http://127.0.0.1:{port}"));
        let live: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(live, expected);
        assert!(context.claude_desktop_list().unwrap()[0].has_unapplied_changes);
        let diagnostics = context.claude_desktop_diagnostics().unwrap();
        assert!(diagnostics.live_matches);
        let live_gateway = || {
            observer
                .claude_desktop_diagnostics()
                .unwrap()
                .live_gateway
                .unwrap()
        };
        let gateway = live_gateway();
        assert_eq!(gateway.port, port);
        assert_eq!(gateway.status, diagnostics.live_gateway.unwrap().status);
        assert!(matches!(
            gateway.status,
            GatewayStatus::Dev | GatewayStatus::Release
        ));
        context.replace_desktop_gateway(None).unwrap();
        tauri::async_runtime::block_on(wait_for_listener_stop(port));
        assert_eq!(live_gateway().status, GatewayStatus::Offline);
        let _unrelated = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
        assert_eq!(live_gateway().status, GatewayStatus::PortOccupied);
        context.claude_desktop_restore_official().unwrap();
    }

    fn applied_profile(context: &AppContext) -> StoredClaudeDesktopProfile {
        let created = context.claude_desktop_save(None, deepseek_input()).unwrap();
        context.claude_desktop_apply(&created.id).unwrap();
        context
            .database
            .claude_desktop_profile(&created.id)
            .unwrap()
    }

    #[test]
    fn live_identity_follows_selected_uuid_and_credentials() {
        let (_home, context) = test_context();
        let stored = applied_profile(&context);
        assert_eq!(context.live_desktop_id().unwrap(), Some(stored.id.clone()));
        let mut draft = deepseek_input();
        draft.api_key = Some("unapplied-key".into());
        context
            .claude_desktop_save(Some(&stored.id), draft)
            .unwrap();
        assert_eq!(context.live_desktop_id().unwrap(), Some(stored.id.clone()));

        let mut other_input = deepseek_input();
        other_input.name = "Other".into();
        other_input.api_key = Some("other-key".into());
        let other = context.claude_desktop_save(None, other_input).unwrap();
        let other = context.database.claude_desktop_profile(&other.id).unwrap();
        let paths = context.desktop3p();
        let path = paths.profile(&other.config_uuid);
        std::fs::write(&path, render_profile(&other, None).unwrap()).unwrap();
        let mut meta = read_meta(&paths.meta()).unwrap().unwrap();
        meta.applied_id = Some(other.config_uuid.clone());
        write_meta(&meta, &paths.meta()).unwrap();
        assert_eq!(
            context
                .get_state()
                .unwrap()
                .active_claude_desktop_profile_id
                .as_ref(),
            Some(&other.id)
        );
        assert_eq!(
            context.tray_profiles().unwrap()[2].1.active.as_ref(),
            Some(&other.id)
        );
        assert_eq!(
            context.database.active_claude_desktop_profile().unwrap(),
            Some(stored.id.clone())
        );
        assert!(context.claude_desktop_delete(&other.id).is_err());

        let before = std::fs::read(&path).unwrap();
        context.claude_desktop_delete(&stored.id).unwrap();
        assert_eq!(
            context.database.active_claude_desktop_profile().unwrap(),
            None
        );
        assert!(context
            .database
            .claude_desktop_routing()
            .unwrap()
            .snapshot
            .is_none());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert_eq!(context.live_desktop_id().unwrap().as_ref(), Some(&other.id));

        std::fs::write(&path, "{").unwrap();
        assert_eq!(context.live_desktop_id().unwrap(), None);
        std::fs::write(
            &path,
            render_profile(&other, None)
                .unwrap()
                .replace("other-key", "wrong-key"),
        )
        .unwrap();
        assert_eq!(context.live_desktop_id().unwrap(), None);
        std::fs::write(&path, render_profile(&other, None).unwrap()).unwrap();
        paths
            .set_deployment_mode("1p", &context.paths.config_backup)
            .unwrap();
        assert_eq!(context.live_desktop_id().unwrap(), None);
    }

    #[test]
    fn restore_snapshot_desktop_switches() -> Result<(), Box<dyn std::error::Error>> {
        let (_home, ctx) = test_context();
        let official = ctx.export_database()?;
        let stored = applied_profile(&ctx);
        let backup = ctx.export_database()?;
        let path = ctx.desktop3p().profile(&stored.config_uuid);
        let original = std::fs::read_to_string(&path)?;
        std::fs::write(&path, original.replace("sk-fixture", "other-key"))?;
        ctx.restore_database(backup.file_name().unwrap().to_str().unwrap())?;
        ctx.get_state()?;
        assert_eq!(
            ctx.database.claude_desktop_profile(&stored.id)?.api_key,
            stored.api_key
        );
        assert_eq!(std::fs::read_to_string(&path)?, original);
        ctx.import_database(official.to_str().unwrap())?;
        assert!(ctx.desktop3p().applied_id()?.is_none());
        assert!(!path.exists());
        Ok(())
    }

    #[test]
    fn apply_writes_all_four_files_and_keeps_foreign_entries_and_user_keys() {
        let (_home, context) = test_context();
        let paths = context.desktop3p();
        // 用户已有 mcpServers 配置（普通 config 的托管外键必须保留）
        std::fs::create_dir_all(paths.config.parent().unwrap()).unwrap();
        std::fs::write(
            &paths.config,
            r#"{"mcpServers": {"fetch": {"command": "uvx"}}}"#,
        )
        .unwrap();
        // 外部工具（cc-switch 等）留下的 meta 条目必须保留
        std::fs::create_dir_all(&paths.library).unwrap();
        std::fs::write(
            paths.meta(),
            r#"{"appliedId": "00000000-0000-4000-8000-000000157210", "entries": [{"id": "00000000-0000-4000-8000-000000157210", "name": "CC Switch"}]}"#,
        )
        .unwrap();

        let stored = applied_profile(&context);

        let config: Value =
            serde_json::from_str(&std::fs::read_to_string(&paths.config).unwrap()).unwrap();
        let p3: Value =
            serde_json::from_str(&std::fs::read_to_string(&paths.p3_config).unwrap()).unwrap();
        assert_eq!(config["deploymentMode"], "3p");
        assert_eq!(p3["deploymentMode"], "3p");
        assert_eq!(config["mcpServers"]["fetch"]["command"], "uvx");

        let profile: Value = serde_json::from_str(
            &std::fs::read_to_string(paths.profile(&stored.config_uuid)).unwrap(),
        )
        .unwrap();
        assert_eq!(profile["inferenceProvider"], "gateway");
        assert_eq!(
            profile["inferenceGatewayBaseUrl"],
            "https://api.deepseek.com/anthropic"
        );
        assert_eq!(
            profile["inferenceModels"][0]["labelOverride"],
            "DeepSeek V4 Flash"
        );
        assert_eq!(profile["modelDiscoveryEnabled"], false);

        let meta: Value =
            serde_json::from_str(&std::fs::read_to_string(paths.meta()).unwrap()).unwrap();
        assert_eq!(meta["appliedId"], stored.config_uuid.as_str());
        let ids: Vec<&str> = meta["entries"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|entry| entry["id"].as_str())
            .collect();
        assert!(ids.contains(&"00000000-0000-4000-8000-000000157210"));
        assert_eq!(ids.len(), 2);
    }

    #[test]
    fn switching_profiles_removes_previous_file_and_uuid_stays_stable() {
        let (_home, context) = test_context();
        let paths = context.desktop3p();
        let first = applied_profile(&context);
        let second = context
            .claude_desktop_save(
                None,
                ClaudeDesktopProfileInput {
                    name: "Relay".into(),
                    base_url: Some("https://relay.example.com".into()),
                    api_key: Some("sk-relay".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        context.claude_desktop_apply(&second.id).unwrap();

        assert!(!paths.profile(&first.config_uuid).exists());
        assert!(paths
            .profile(
                &context
                    .database
                    .claude_desktop_profile(&second.id)
                    .unwrap()
                    .config_uuid
            )
            .exists());
        // 二次应用同一配置：文件名不变（uuid 终身绑定）
        context.claude_desktop_apply(&second.id).unwrap();
        let meta: Value =
            serde_json::from_str(&std::fs::read_to_string(paths.meta()).unwrap()).unwrap();
        let entries = meta["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(
            entries[0]["id"],
            context
                .database
                .claude_desktop_profile(&second.id)
                .unwrap()
                .config_uuid
        );
    }

    #[test]
    fn switching_claude_desktop_preserves_live_when_harvest_fails() {
        let (_home, context) = test_context();
        let a = applied_profile(&context);
        let mut input = deepseek_input();
        input.name = "Second".into();
        let b = context.claude_desktop_save(None, input).unwrap();
        let paths = context.desktop3p();
        let path = paths.profile(&a.config_uuid);
        let mut live: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        live["inferenceModels"][0]["labelOverride"] = json!("fixture-updated");
        let live = serde_json::to_vec(&live).unwrap();
        std::fs::write(&path, &live).unwrap();
        let original_meta = std::fs::read(paths.meta()).unwrap();
        let connection = rusqlite::Connection::open(&context.paths.database).unwrap();
        connection.execute_batch(
            "CREATE TRIGGER reject_harvest BEFORE UPDATE ON claude_desktop_profiles WHEN OLD.name='DeepSeek' BEGIN SELECT RAISE(FAIL, 'fixture harvest failure'); END;"
        ).unwrap();
        assert!(context.claude_desktop_apply(&b.id).is_err());
        assert_eq!(
            context.database.active_claude_desktop_profile().unwrap(),
            Some(a.id.clone())
        );
        assert_eq!(std::fs::read(&path).unwrap(), live);
        assert_eq!(std::fs::read(paths.meta()).unwrap(), original_meta);
        assert_eq!(
            context
                .database
                .claude_desktop_profile(&a.id)
                .unwrap()
                .api_key,
            a.api_key
        );
        connection
            .execute_batch("DROP TRIGGER reject_harvest")
            .unwrap();
        context.claude_desktop_apply(&b.id).unwrap();
        let updated = context.database.claude_desktop_profile(&a.id).unwrap();
        assert_eq!(
            parse_models(&updated.models)[0].label_override.as_deref(),
            Some("fixture-updated")
        );
        assert_eq!(
            context.database.active_claude_desktop_profile().unwrap(),
            Some(b.id)
        );
    }

    #[test]
    fn apply_failure_midway_restores_all_four_files() {
        let (_home, context) = test_context();
        let paths = context.desktop3p();
        let stored = applied_profile(&context);
        // 让 profile 目标位置变成目录：atomic_write 的 rename 必然失败，触发回滚
        std::fs::remove_file(paths.profile(&stored.config_uuid)).unwrap();
        std::fs::create_dir_all(paths.profile(&stored.config_uuid)).unwrap();
        let before_meta = std::fs::read_to_string(paths.meta()).unwrap();
        let before_config = std::fs::read_to_string(&paths.config).unwrap();

        let result = context.claude_desktop_apply(&stored.id);
        assert!(result.is_err());
        assert_eq!(
            std::fs::read_to_string(&paths.config).unwrap(),
            before_config
        );
        assert_eq!(std::fs::read_to_string(paths.meta()).unwrap(), before_meta);
    }

    #[test]
    fn desktop_encrypted_or_missing_key_never_replaces_provider_key() {
        for encrypted in [
            Some("__sealed__:v1:opaque-desktop-blob"),
            Some("__encrypted__:opaque-desktop-blob"),
            None,
            Some("  "),
        ] {
            let (_home, context) = test_context();
            let stored = applied_profile(&context);
            let path = context.desktop3p().profile(&stored.config_uuid);
            let mut live: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            live["inferenceGatewayApiKey"] = json!(encrypted);
            let bytes = serde_json::to_vec(&live).unwrap();
            std::fs::write(&path, &bytes).unwrap();
            for _ in 0..2 {
                assert_eq!(
                    context.sync_active_claude_desktop().unwrap().kind,
                    sync::SyncKind::OwnershipMismatch
                );
                assert_eq!(
                    context.claude_desktop_get(&stored.id).unwrap().api_key,
                    stored.api_key
                );
            }
            assert_eq!(std::fs::read(&path).unwrap(), bytes);
            if encrypted.is_some_and(is_desktop_encrypted_key) {
                assert!(context.claude_desktop_diagnostics().unwrap().live_matches);
            }
            let copy = context.claude_desktop_duplicate(&stored.id).unwrap();
            assert_eq!(copy.api_key, stored.api_key);
            context.claude_desktop_apply(&stored.id).unwrap();
            let live: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            assert_eq!(
                live["inferenceGatewayApiKey"].as_str(),
                stored.api_key.as_deref()
            );
        }
    }

    #[test]
    fn same_uuid_identity_changes_block_all_edits_until_reapplied() {
        let (_home, context) = test_context();
        let stored = applied_profile(&context);
        let path = context.desktop3p().profile(&stored.config_uuid);
        let original: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();

        for (field, value) in [
            (
                "inferenceGatewayApiKey",
                json!("__sealed__:v1:opaque-desktop-blob"),
            ),
            ("inferenceGatewayApiKey", json!("other-key")),
            (
                "inferenceGatewayBaseUrl",
                json!("https://different.example/anthropic"),
            ),
            ("inferenceGatewayAuthScheme", json!("x-api-key")),
        ] {
            let mut live = original.clone();
            live[field] = value;
            live["inferenceModels"][0]["labelOverride"] = json!("Edited display name");
            std::fs::write(&path, serde_json::to_vec(&live).unwrap()).unwrap();
            assert_eq!(
                context.sync_active_claude_desktop().unwrap().kind,
                sync::SyncKind::OwnershipMismatch
            );
            let unchanged = context.database.claude_desktop_profile(&stored.id).unwrap();
            assert_eq!(unchanged.base_url, stored.base_url);
            assert_eq!(unchanged.api_key, stored.api_key);
            assert_eq!(unchanged.auth_scheme, stored.auth_scheme);
            assert_eq!(unchanged.models, stored.models);
        }

        context.claude_desktop_apply(&stored.id).unwrap();
        let mut live: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        live["inferenceModels"][0]["labelOverride"] = json!("Edited display name");
        std::fs::write(&path, serde_json::to_vec(&live).unwrap()).unwrap();
        assert_eq!(
            context.sync_active_claude_desktop().unwrap().kind,
            sync::SyncKind::Wrote
        );
        let updated = context.database.claude_desktop_profile(&stored.id).unwrap();
        assert_eq!(updated.api_key, stored.api_key);
        assert_eq!(
            parse_models(&updated.models)[0].label_override.as_deref(),
            Some("Edited display name")
        );
        assert_eq!(
            context.sync_active_claude_desktop().unwrap().kind,
            sync::SyncKind::Unchanged
        );
    }

    #[test]
    fn opaque_credentials_cannot_be_saved_duplicated_or_applied() {
        let (_home, context) = test_context();
        let stored = applied_profile(&context);
        let path = context.desktop3p().profile(&stored.config_uuid);
        let before = std::fs::read(&path).unwrap();
        let mut input = deepseek_input();
        input.api_key = Some("__sealed__:v1:private-ciphertext".into());
        let error = context
            .claude_desktop_save(Some(&stored.id), input.clone())
            .unwrap_err();
        assert!(!error.to_string().contains("private-ciphertext"));
        assert!(context.claude_desktop_save(None, input.clone()).is_err());
        assert_eq!(
            context
                .database
                .claude_desktop_profile(&stored.id)
                .unwrap()
                .api_key,
            stored.api_key
        );
        let mut live: Value = serde_json::from_slice(&before).unwrap();
        live["inferenceGatewayApiKey"] = json!("__sealed__:v1:private-ciphertext");
        std::fs::write(&path, serde_json::to_vec(&live).unwrap()).unwrap();
        // 旧版已经污染的库行也不能显示为可用凭证或被再次应用。
        context
            .database
            .update_claude_desktop_profile(&stored.id, &input, "fixture", None)
            .unwrap();
        let contaminated = context.database.claude_desktop_profile(&stored.id).unwrap();
        assert!(!summary(&contaminated).has_key);
        assert!(detail(contaminated).api_key.is_none());
        assert!(context.claude_desktop_duplicate(&stored.id).is_err());
        let encrypted_live = std::fs::read(&path).unwrap();
        assert!(context.claude_desktop_apply(&stored.id).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), encrypted_live);
        assert_eq!(context.database.claude_desktop_profiles().unwrap().len(), 1);
    }

    #[test]
    fn direct_sync_never_imports_a_stale_gateway_token() {
        let (_home, context) = test_context();
        let stored = applied_profile(&context);
        let path = context.desktop3p().profile(&stored.config_uuid);
        let mut routing = context.database.claude_desktop_routing().unwrap();
        routing.token = "local-gateway-secret".into();
        context
            .database
            .commit_claude_desktop_apply(Some(&stored.id), &routing, "fixture", "fixture")
            .unwrap();
        let mut live: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        live["inferenceGatewayBaseUrl"] = json!("http://127.0.0.1:12345");
        live["inferenceGatewayApiKey"] = json!(routing.token);
        std::fs::write(path, serde_json::to_vec(&live).unwrap()).unwrap();
        assert_eq!(
            context.sync_active_claude_desktop().unwrap().kind,
            sync::SyncKind::OwnershipMismatch
        );
        let unchanged = context.database.claude_desktop_profile(&stored.id).unwrap();
        assert_eq!(unchanged.api_key, stored.api_key);
        assert_eq!(unchanged.base_url, stored.base_url);
        assert_eq!(context.database.claude_desktop_profiles().unwrap().len(), 1);
    }

    #[test]
    fn corrupted_live_reports_parse_error_and_keeps_last_valid_snapshot() {
        let (_home, context) = test_context();
        let paths = context.desktop3p();
        let stored = applied_profile(&context);

        // 破坏 profile 本体：守卫必须报 LiveParseError 且快照不被覆盖
        std::fs::write(paths.profile(&stored.config_uuid), "{ not json").unwrap();
        let outcome = context.sync_active_claude_desktop().unwrap();
        assert_eq!(outcome.kind, sync::SyncKind::LiveParseError);
        assert_eq!(outcome.profile.as_deref(), Some("DeepSeek"));
        let unchanged = context.database.claude_desktop_profile(&stored.id).unwrap();
        assert_eq!(
            unchanged.base_url.as_deref(),
            Some("https://api.deepseek.com/anthropic")
        );

        // 外部修复后自愈：漂移收敛入库
        std::fs::write(
            paths.profile(&stored.config_uuid),
            serde_json::to_vec_pretty(&json!({
                "inferenceProvider": "gateway",
                "inferenceGatewayBaseUrl": "https://api.deepseek.com/anthropic",
                "inferenceGatewayApiKey": "sk-fixture",
                "inferenceGatewayAuthScheme": "bearer",
                "inferenceModels": [{"name": "claude-sonnet-4-6", "labelOverride": "DeepSeek V4 Flash"}]
            }))
            .unwrap(),
        )
        .unwrap();
        let outcome = context.sync_active_claude_desktop().unwrap();
        assert_eq!(outcome.kind, sync::SyncKind::Wrote);
        let updated = context.database.claude_desktop_profile(&stored.id).unwrap();
        let models = parse_models(&updated.models);
        assert_eq!(models[0].name, "claude-sonnet-4-6");
        // 再收割一次收敛为 Unchanged
        let outcome = context.sync_active_claude_desktop().unwrap();
        assert_eq!(outcome.kind, sync::SyncKind::Unchanged);
    }

    #[test]
    fn official_mode_ignores_leftover_third_party_metadata() {
        let (_home, context) = test_context();
        let stored = applied_profile(&context);
        let paths = context.desktop3p();
        let path = paths.profile(&stored.config_uuid);
        let mut live: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        live["inferenceModels"][0]["labelOverride"] = json!("external");
        std::fs::write(&path, serde_json::to_vec(&live).unwrap()).unwrap();
        paths
            .set_deployment_mode("1p", &context.paths.config_backup)
            .unwrap();
        assert_eq!(
            context
                .get_state()
                .unwrap()
                .active_claude_desktop_profile_id,
            None
        );
        assert_eq!(
            context
                .database
                .claude_desktop_profile(&stored.id)
                .unwrap()
                .models,
            stored.models
        );
        paths
            .set_deployment_mode("3p", &context.paths.config_backup)
            .unwrap();
        assert_eq!(
            context.sync_active_claude_desktop().unwrap().kind,
            sync::SyncKind::Wrote
        );
    }

    #[test]
    fn foreign_applied_id_clears_stale_failure_without_touching_database() {
        let (_home, context) = test_context();
        let paths = context.desktop3p();
        let stored = applied_profile(&context);
        std::fs::write(paths.profile(&stored.config_uuid), "{").unwrap();
        assert!(!context.get_state().unwrap().sync_failures.is_empty());
        // 用户在桌面端 GUI 切到别家配置：appliedId 不再指向我们
        let meta = json!({"appliedId": "foreign-id", "entries": [
            {"id": "foreign-id", "name": "Other"},
            {"id": stored.config_uuid, "name": "DeepSeek"}
        ]});
        std::fs::write(paths.meta(), serde_json::to_vec_pretty(&meta).unwrap()).unwrap();
        let outcome = context.sync_active_claude_desktop().unwrap();
        assert_eq!(outcome.kind, sync::SyncKind::OwnershipMismatch);
        assert!(context.get_state().unwrap().sync_failures.is_empty());
        let unchanged = context.database.claude_desktop_profile(&stored.id).unwrap();
        assert_eq!(
            unchanged.base_url.as_deref(),
            Some("https://api.deepseek.com/anthropic")
        );
    }

    #[test]
    fn restore_official_reverts_files_keeps_foreign_entries_and_is_idempotent() {
        let (_home, context) = test_context();
        let paths = context.desktop3p();
        let stored = applied_profile(&context);
        std::fs::write(
            paths.meta(),
            serde_json::to_vec_pretty(&json!({
                "appliedId": stored.config_uuid,
                "entries": [
                    {"id": stored.config_uuid, "name": "DeepSeek"},
                    {"id": "00000000-0000-4000-8000-000000157210", "name": "CC Switch"}
                ]
            }))
            .unwrap(),
        )
        .unwrap();

        context.claude_desktop_restore_official().unwrap();

        let config: Value =
            serde_json::from_str(&std::fs::read_to_string(&paths.config).unwrap()).unwrap();
        assert_eq!(config["deploymentMode"], "1p");
        assert!(!paths.profile(&stored.config_uuid).exists());
        let meta: Value =
            serde_json::from_str(&std::fs::read_to_string(paths.meta()).unwrap()).unwrap();
        assert!(meta.get("appliedId").is_none());
        assert_eq!(meta["entries"].as_array().unwrap().len(), 1);
        assert_eq!(
            meta["entries"][0]["id"],
            "00000000-0000-4000-8000-000000157210"
        );
        assert!(context
            .database
            .active_claude_desktop_profile()
            .unwrap()
            .is_none());
        // 幂等
        context.claude_desktop_restore_official().unwrap();
    }

    #[test]
    fn damaged_live_requires_confirmation_before_overwrite() {
        let (_home, context) = test_context();
        let paths = context.desktop3p();
        let stored = applied_profile(&context);
        std::fs::write(paths.profile(&stored.config_uuid), "{ broken").unwrap();
        let error = context
            .claude_desktop_apply_confirmed(&stored.id, false, None, None)
            .unwrap_err();
        assert!(matches!(error, ProfileApplyError::OverwriteRequired { .. }));
        // 确认后可覆盖自愈
        context
            .claude_desktop_apply_confirmed(&stored.id, true, None, None)
            .unwrap();
        let profile: Value = serde_json::from_str(
            &std::fs::read_to_string(paths.profile(&stored.config_uuid)).unwrap(),
        )
        .unwrap();
        assert_eq!(profile["inferenceProvider"], "gateway");
    }

    #[test]
    fn windows_paths_prefer_msix_when_its_config_exists() {
        let home = tempfile::tempdir().unwrap();
        let local = home.path().join("AppData").join("Local");
        // 非 Windows 下 resolve 直接落根；Windows 候选逻辑单独验证
        #[cfg(not(windows))]
        {
            let roots = resolve_desktop3p(&local);
            assert_eq!(
                roots.p3_config,
                local.join("Claude-3p").join(CONFIG_FILE_NAME)
            );
            assert_eq!(roots.library, local.join("Claude-3p").join("configLibrary"));
        }
        #[cfg(windows)]
        {
            let roots = resolve_desktop3p(&local);
            assert_eq!(
                roots.p3_config,
                local.join("Claude-3p").join(CONFIG_FILE_NAME)
            );
            // MSIX 目录存在 → 虚拟化路径优先
            let msix = local
                .join("Packages")
                .join(WINDOWS_PACKAGE_DIR)
                .join("LocalCache")
                .join("Local");
            std::fs::create_dir_all(msix.join("Claude")).unwrap();
            let roots = resolve_desktop3p(&local);
            assert_eq!(
                roots.p3_config,
                msix.join("Claude-3p").join(CONFIG_FILE_NAME)
            );
        }
    }

    #[test]
    fn render_and_parse_models_round_trip_with_camel_case_file_keys() {
        let models = [
            ClaudeDesktopModelSlot {
                slot: "sonnet".into(),
                name: "claude-sonnet-5-5".into(),
                label_override: Some("DeepSeek V4 Flash".into()),
                supports_1m: true,
                upstream_model: None,
            },
            ClaudeDesktopModelSlot {
                slot: "haiku".into(),
                name: "claude-haiku-5-5".into(),
                label_override: None,
                supports_1m: false,
                upstream_model: None,
            },
        ];
        let rendered = render_models(&models, None);
        assert_eq!(
            rendered[0],
            json!({"name": "claude-sonnet-5-5", "labelOverride": "DeepSeek V4 Flash", "supports1m": true})
        );
        assert_eq!(rendered[1], json!({"name": "claude-haiku-5-5"}));
        let parsed = parse_live_models(&rendered);
        assert_eq!(parsed[0].slot, "sonnet");
        assert!(parsed[0].supports_1m);
        assert_eq!(
            parsed[0].label_override.as_deref(),
            Some("DeepSeek V4 Flash")
        );
        assert_eq!(parsed[1].slot, "opus");
        assert_eq!(parsed[1].name, "claude-haiku-5-5");
        // 字符串条目按槽位顺序解析
        let parsed = parse_live_models(&[json!("claude-sonnet-5-5")]);
        assert_eq!(parsed[0].slot, "sonnet");
    }

    #[test]
    fn meta_round_trip_drops_applied_id_when_none() {
        let meta = MetaFile::default();
        let bytes = serde_json::to_vec(&meta).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains("appliedId"));
        let meta = MetaFile {
            applied_id: Some("u".into()),
            entries: vec![MetaEntry {
                id: "u".into(),
                name: "n".into(),
            }],
        };
        let bytes = serde_json::to_vec(&meta).unwrap();
        assert!(String::from_utf8_lossy(&bytes).contains("appliedId"));
    }

    #[test]
    fn merge_deployment_mode_preserves_foreign_keys_and_skips_noop() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Desktop3pPaths::from_base(dir.path());
        let backups = dir.path().join("backups");
        let files = [
            (&paths.config, "claude-desktop-config-", "main"),
            (&paths.p3_config, "claude-desktop-3p-config-", "3p"),
        ];
        for (path, _, marker) in files {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(
                path,
                json!({"mcpServers": {"fetch": {"command": "uvx"}}, "marker":marker}).to_string(),
            )
            .unwrap();
        }
        paths.set_deployment_mode("3p", &backups).unwrap();
        let before = files.map(|(path, _, _)| std::fs::read(path).unwrap());
        paths.set_deployment_mode("3p", &backups).unwrap();
        let kept: Vec<_> = std::fs::read_dir(&backups)
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert_eq!(kept.len(), 2);
        for ((path, prefix, marker), bytes) in files.into_iter().zip(before) {
            assert_eq!(std::fs::read(path).unwrap(), bytes);
            let merged: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(merged["deploymentMode"], "3p");
            assert_eq!(merged["mcpServers"]["fetch"]["command"], "uvx");
            let backup = kept
                .iter()
                .find(|f| f.file_name().to_string_lossy().starts_with(prefix))
                .unwrap();
            let original: Value =
                serde_json::from_slice(&std::fs::read(backup.path()).unwrap()).unwrap();
            assert_eq!(original["marker"], marker);
            assert_eq!(original["mcpServers"]["fetch"]["command"], "uvx");
            assert!(original.get("deploymentMode").is_none());
        }
    }

    #[test]
    fn config_uuid_is_v4_shaped() {
        let uuid = new_config_uuid().unwrap();
        assert_eq!(uuid.len(), 36);
        assert_eq!(uuid.as_bytes()[14], b'4');
        assert!(uuid.as_bytes()[19].is_ascii_hexdigit());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_process_filter_matches_only_claude_bundle() {
        assert!(is_claude_desktop_executable(Path::new(
            "/Applications/Claude.app/Contents/MacOS/Claude"
        )));
        assert!(!is_claude_desktop_executable(Path::new(
            "/Applications/Claude.app/Contents/Frameworks/Claude Helper.app/Contents/MacOS/Claude Helper (GPU)"
        )));
        assert!(!is_claude_desktop_executable(Path::new(
            "/usr/local/bin/claude"
        )));
    }

    #[cfg(windows)]
    #[test]
    fn windows_process_filter_matches_store_and_installer_layouts() {
        // MSIX 真身：WindowsApps 目录带版本号，exe 在 app 子目录
        assert!(is_claude_desktop_executable(Path::new(
            r"C:\Program Files\WindowsApps\Claude_5.11492.5.0_x64__pzs8sxrjxfjjc\app\Claude.exe"
        )));
        assert!(is_claude_desktop_executable(Path::new(
            r"C:\Users\me\AppData\Local\Packages\Claude_pzs8sxrjxfjjc\LocalCache\Local\AnthropicClaude\claude.exe"
        )));
        assert!(is_claude_desktop_executable(Path::new(
            r"C:\Users\me\AppData\Local\AnthropicClaude\claude.exe"
        )));
        // VSCode Claude Code CLI 与无关应用都不算桌面端
        assert!(!is_claude_desktop_executable(Path::new(
            r"c:\Users\me\.vscode\extensions\anthropic.claude-code-2.1.325-win32-x64\resources\native-binary\claude.exe"
        )));
        assert!(!is_claude_desktop_executable(Path::new(
            r"C:\Program Files\OtherApp\claude.exe"
        )));
    }

    #[cfg(windows)]
    #[test]
    fn desktop3p_resolution_prefers_claude_physical_home() {
        let base = tempfile::tempdir().unwrap();
        let msix = base
            .path()
            .join("Packages")
            .join(WINDOWS_PACKAGE_DIR)
            .join("LocalCache")
            .join("Local");
        // 全新机器：物理不存在 → 写物理根（现代 Store 版即在此读写）
        assert!(resolve_desktop3p(base.path())
            .library
            .starts_with(base.path()));
        // 旧版真虚拟化：物理没有而 LocalCache 有 → LocalCache
        std::fs::create_dir_all(msix.join("Claude-3p")).unwrap();
        assert!(resolve_desktop3p(base.path()).library.starts_with(&msix));
        // 物理出现（虚拟化关闭的真身）→ 物理胜出，Agmux 写过的 LocalCache 不再自我确认
        std::fs::create_dir_all(base.path().join("Claude-3p")).unwrap();
        assert!(resolve_desktop3p(base.path())
            .library
            .starts_with(base.path()));
    }
}
