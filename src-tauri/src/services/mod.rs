use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tokio::sync::Mutex as AsyncMutex;

use crate::auth::codex_oauth::{parse_external_auth_json, ManagedAccount};
use crate::codex::{
    config as codex_config, process as codex_process, window_state as codex_window_state,
};
use crate::database::{codex_profile_summary, Database};
use crate::error::{app_err, AppResult};
use crate::fsutil::{atomic_write, backup_file, prune_backups};
use crate::models::{
    AppState, AuthSource, ChatgptResetCredit, CodexAppStatus, CodexProfileDetail, CodexProfileKind,
    CodexProfilePayload, CodexProfileSummary, McpDiffEntryAction, McpServerSpec, McpSyncDiffEntry,
    McpSyncEntryKind, McpSyncPreview, PathInfo, ProfileBalanceInfo, Settings,
};
use crate::paths::{now_ms, now_secs, AppPaths};

mod claude;
mod claude_cli;
mod claude_desktop;
pub(crate) use claude_desktop::claude_desktop_is_running;
mod claude_desktop_gateway;
mod claude_terminal;
mod cli;
mod codex_accounts;
mod codex_apply;
mod codex_cli;
pub(crate) mod codex_profile_config;
mod codex_profiles;
mod connections;
mod mcp;
mod mcp_probe;
mod model_fetch;
mod plugin_net;
mod plugins;
mod settings;
#[cfg(target_os = "macos")]
mod shell_env;
mod storage;
pub(crate) mod sync;
pub(crate) mod warmup;

pub use claude::{fetch_claude_models, test_claude_connection};
pub use cli::{CliStatus, CliUpdate, Failure as CliFailure};
pub(crate) use connections::parse_chatgpt_models;
pub use connections::{
    test_provider_connection, ChatgptModel, CodexProfileConnectionResult, ProfileBalance,
};
pub use model_fetch::fetch_models;
pub use plugins::{
    ClaudeAvailablePlugin, ClaudeMarketplace, ClaudePluginEntry, ClaudePluginInventory,
    ClaudePluginUpdate, ClaudePluginUpdateResult, CodexAppSummary, MarketplacePlugin,
    PluginMarketplace, PluginSkill, PluginSummary, PluginUpdate, SkillCandidate, SkillSummary,
    SkillTool,
};
pub use storage::DatabaseBackupInfo;

/// 重启阶梯的客户端身份：事件动作名、日志标签（`[settings.<tag>]`）与文案主语。
struct RestartIdentity {
    event: &'static str,
    tag: &'static str,
    name: &'static str,
}

pub struct TrayProfile {
    pub id: String,
    pub name: String,
}

#[derive(Default)]
pub struct TrayProfiles {
    pub items: Vec<TrayProfile>,
    pub active: Option<String>,
}

#[derive(Clone, Debug)]
pub struct AppContext {
    warmups: Arc<warmup::Scheduler>,
    database: Arc<Database>,
    paths: AppPaths,
    operation: Arc<Mutex<()>>,
    /// 认证激活需要等待 OAuth 刷新，必须从开始到 live auth 写入保持顺序。
    activation: Arc<AsyncMutex<()>>,
    claude_cli_operation: Arc<AsyncMutex<Option<CliUpdate>>>,
    codex_cli_operation: Arc<AsyncMutex<Option<CliUpdate>>>,
    sync_failures: Arc<Mutex<Vec<crate::models::SyncFailure>>>,
    /// 路由网关随当前应用的桌面端 profile 生死：换配置/回官方/退出即停。
    pub(super) desktop_gateway: Arc<Mutex<Option<claude_desktop_gateway::GatewayHandle>>>,
}

impl AppContext {
    pub fn new(paths: AppPaths) -> AppResult<Self> {
        let database = Arc::new(Database::open(&paths)?);
        Ok(Self::new_with_database(paths, database))
    }

    pub fn new_with_database(paths: AppPaths, database: Arc<Database>) -> Self {
        Self {
            warmups: Arc::default(),
            database,
            paths,
            operation: Arc::new(Mutex::new(())),
            activation: Arc::new(AsyncMutex::new(())),
            claude_cli_operation: Arc::new(AsyncMutex::new(None)),
            codex_cli_operation: Arc::new(AsyncMutex::new(None)),
            sync_failures: Arc::new(Mutex::new(Vec::new())),
            desktop_gateway: Arc::new(Mutex::new(None)),
        }
    }

    fn active_codex_profile(
        &self,
        profiles: &[crate::database::StoredCodexProfile],
    ) -> AppResult<Option<String>> {
        let contains = |id: &String| profiles.iter().any(|profile| &profile.id == id);
        match self.active_profile_state()?.filter(contains) {
            Some(id) => Ok(Some(id)),
            None => Ok(self
                .database
                .codex_latest_applied_profile()?
                .filter(contains)),
        }
    }

    pub(crate) fn tray_profiles(&self) -> AppResult<[(sync::ClientId, TrayProfiles); 3]> {
        let codex = self.database.codex_profiles()?;
        let active_codex = self.active_codex_profile(&codex)?;
        Ok([
            (
                sync::ClientId::Codex,
                TrayProfiles {
                    items: codex
                        .into_iter()
                        .map(|profile| TrayProfile {
                            id: profile.id,
                            name: profile.name,
                        })
                        .collect(),
                    active: active_codex,
                },
            ),
            (
                sync::ClientId::Claude,
                TrayProfiles {
                    items: self
                        .database
                        .claude_profiles()?
                        .into_iter()
                        .map(|profile| TrayProfile {
                            id: profile.id,
                            name: profile.name,
                        })
                        .collect(),
                    active: self.database.active_claude_profile()?,
                },
            ),
            (
                sync::ClientId::ClaudeDesktop,
                TrayProfiles {
                    items: self
                        .database
                        .claude_desktop_profiles()?
                        .into_iter()
                        .map(|profile| TrayProfile {
                            id: profile.id,
                            name: profile.name,
                        })
                        .collect(),
                    active: self.database.active_claude_desktop_profile()?,
                },
            ),
        ])
    }

    pub fn get_state(&self) -> AppResult<AppState> {
        self.read_state(false)
    }

    /// 操作锁：互斥量中毒后本身仍可用，错误文案统一写在这一处（原先各调用点逐字重复）。
    pub(crate) fn operation_guard(&self) -> AppResult<std::sync::MutexGuard<'_, ()>> {
        self.operation.lock().map_err(|_| app_err!("操作锁已损坏"))
    }

    /// 路由网关状态锁；中毒后本身仍可用，错误文案写在这一处。
    fn desktop_gateway_guard(
        &self,
    ) -> AppResult<std::sync::MutexGuard<'_, Option<claude_desktop_gateway::GatewayHandle>>> {
        self.desktop_gateway
            .lock()
            .map_err(|_| app_err!("路由网关状态锁已损坏"))
    }

    /// 发起一次同步回写；默认不带已解析的 live 文档，需要携带文档的调用点自行组 material。
    fn harvest(&self, trigger: &sync::SyncTrigger) -> AppResult<()> {
        sync::registry().harvest(self, trigger, sync::SyncMaterial::default())
    }

    /// 两端重启共用的阶梯：Codex 与 Claude Desktop 只差身份文案和退出/启动动作。
    /// 在跑＝先停后启的重启，没跑＝纯启动；优雅退出超时即取消，结果写入事件与日志。
    fn restart_ladder(
        &self,
        identity: RestartIdentity,
        process_ids: &[u32],
        shutdown: impl FnOnce() -> codex_process::ShutdownOutcome,
        launch: impl FnOnce() -> AppResult<()>,
    ) -> AppResult<()> {
        // 本次动作由应用是否在跑决定，收尾日志必须自己区分，
        // 否则纯启动也会记成“已重新启动”。
        let action = if process_ids.is_empty() {
            "start"
        } else {
            "restart"
        };
        let mut force_killed = false;
        if !process_ids.is_empty() {
            let outcome = shutdown();
            if outcome == codex_process::ShutdownOutcome::Timeout {
                let message = format!("{} 未在超时时间内退出，已取消重新启动", identity.name);
                self.database.record_event(
                    None,
                    identity.event,
                    "timeout",
                    Some(&message),
                    &now_ms().to_string(),
                )?;
                tauri_plugin_log::log::warn!(
                    "[settings.{}] outcome=failure failure_kind=timeout msg=\"{message}\"",
                    identity.tag
                );
                return Err(app_err!("{message}"));
            }
            // 优雅路径静默失效（权限被拒/托盘拦截/headless）时唯一可观测的痕迹
            force_killed = outcome == codex_process::ShutdownOutcome::Forced;
        }
        let result = launch();
        let status = if result.is_ok() { "success" } else { "failed" };
        let message = result
            .as_ref()
            .err()
            .map(|error| error.0.clone())
            .or_else(|| {
                force_killed
                    .then(|| format!("{} exited via force kill", identity.name.to_lowercase()))
            });
        self.database.record_event(
            None,
            identity.event,
            status,
            message.as_deref(),
            &now_ms().to_string(),
        )?;
        match &result {
            // 只断言验证过的事实：进程拉起来了。start/restart 的区分已经在 action= 字段里，
            // 而"应用是否真的可用"Agmux 无从验证——配置坏掉时进程照样会起来并弹错误框，
            // 那时候记"已启动"就是撒谎（19:40 那次就是这么记的）。
            Ok(()) => tauri_plugin_log::log::info!(
                "[settings.{}] action={action} outcome=success msg=\"{} 进程已拉起\"",
                identity.tag, identity.name
            ),
            Err(error) => tauri_plugin_log::log::warn!(
                "[settings.{}] action={action} outcome=failure failure_kind=internal error={error:?} msg=\"{}\"",
                identity.tag,
                if action == "start" {
                    format!("{} 启动失败", identity.name)
                } else {
                    format!("{} 重启失败", identity.name)
                }
            ),
        }
        result
    }

    pub(crate) fn read_state(&self, cold_start: bool) -> AppResult<AppState> {
        // 被动回写统一走时机层（StateRefresh 覆盖启动预发/窗口激活/页内刷新）；
        // 已解析的 live 文档直接复用，不在启动路径二次读盘；
        // 操作锁被切换/应用占用时本轮跳过，下一轮激活自愈
        let live = self.live_document();
        sync::registry().harvest_passive(
            self,
            &sync::SyncTrigger::StateRefresh,
            sync::SyncMaterial {
                codex_document: live.as_ref(),
                cold_start,
            },
        );
        let settings = self.settings()?;
        let profiles = self.database.codex_profiles()?;
        // 激活状态只来自手动应用（显式状态或应用事件），不做 live 配置推断，
        // 避免“添加供应商”被误判成“正在使用”。
        let active_codex_profile_id = self.active_codex_profile(&profiles)?;
        let live_payload = live
            .as_ref()
            .and_then(|document| codex_config::capture_from_document(document).ok());
        // 配置卡片套餐标识：OAuth 绑定账号取库内套餐，Desktop 取自身数据库认证快照的
        // 套餐（不读 live auth.json：切换后该文件是别账号的认证，会把徽标带错）；
        // 账号列表一次查齐避免逐卡片查询
        let account_plans: std::collections::HashMap<String, String> = self
            .database
            .accounts()?
            .into_iter()
            .filter_map(|account| {
                let id = account.id;
                account.plan_type.map(|plan| (id, plan))
            })
            .collect();
        // 应用安装路径固定 + 自动识别，不支持手动覆盖
        let process_ids = codex_process::find_process_ids(None);
        let (display_path, source) = codex_process::codex_display_path(None);
        let balance_cache = self.load_balance_cache();
        // Claude Desktop 状态与 Codex 同一轮刷新：进程表扫描同量级，
        // deployment_mode 读一次 3P 配置文件（与 harvest 的 live 读同级）
        let claude_desktop = self.claude_desktop_status()?;

        Ok(AppState {
            sync_failures: self
                .sync_failures
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .clone(),
            codex_profiles: profiles
                .iter()
                .map(|profile| {
                    let mut stored = profile.clone();
                    // 激活中的供应商：标签读取当前配置文件状态；其余供应商读取数据库最新字段
                    if Some(&stored.id) == active_codex_profile_id.as_ref() {
                        if let Some(live) = &live_payload {
                            let mut live = live.clone();
                            // 供应商元数据不在 live 配置里，覆盖时保留。
                            live.description = stored.payload.description.clone();
                            live.admin_url = stored.payload.admin_url.clone();
                            live.show_balance = stored.payload.show_balance;
                            live.raw_catalog = stored.payload.raw_catalog.clone();
                            live.fetched_models = stored.payload.fetched_models.clone();
                            live.fetched_model_efforts =
                                stored.payload.fetched_model_efforts.clone();
                            live.fetched_model_defaults =
                                stored.payload.fetched_model_defaults.clone();
                            stored.payload = live;
                        }
                    }
                    let mut summary = codex_profile_summary(&stored);
                    if summary.auth_source == Some(AuthSource::Desktop) {
                        summary.auth_account_id = profile
                            .payload
                            .raw_auth
                            .as_deref()
                            .and_then(parse_external_auth_json)
                            .map(|auth| auth.account_id);
                    }
                    // 默认模型与编辑页共用账号缓存；显式配置和本地目录仍优先。
                    let values = &stored.payload.model_values;
                    let missing_model = !values.contains_key("model");
                    let missing_effort = !values.contains_key("model_reasoning_effort");
                    if summary.kind == CodexProfileKind::Official
                        && !values.contains_key("model_catalog_json")
                        && (missing_model || missing_effort)
                    {
                        let key = summary.auth_source.and_then(|source| {
                            let account_id = match source {
                                AuthSource::Desktop => summary.auth_account_id.as_deref(),
                                AuthSource::Oauth => summary.account_id.as_deref(),
                            }?;
                            Some(connections::chatgpt_model_cache_key(
                                source,
                                Some(account_id),
                            ))
                        });
                        // 缓存行读不了只跳过回填，不让展示默认值拖垮 get_state。
                        let models = key
                            .and_then(|key| self.database.chatgpt_models(&key).ok())
                            .flatten();
                        if let Some(models) = models {
                            if missing_model {
                                summary.model = models.first().map(|model| model.slug.clone());
                            }
                            if missing_effort {
                                summary.reasoning_effort = models
                                    .iter()
                                    .find(|model| Some(&model.slug) == summary.model.as_ref())
                                    .map(|model| {
                                        model
                                            .default_reasoning_level
                                            .clone()
                                            .unwrap_or_else(|| "none".into())
                                    });
                            }
                        }
                    }
                    summary.plan_type = match summary.auth_source {
                        Some(AuthSource::Oauth) => summary
                            .account_id
                            .as_deref()
                            .and_then(|id| account_plans.get(id).cloned()),
                        // 取覆盖前 DB 行的快照：active 卡的 payload 已被 live 覆盖，raw_auth 为空
                        Some(AuthSource::Desktop) => profile
                            .payload
                            .raw_auth
                            .as_deref()
                            .and_then(parse_external_auth_json)
                            .and_then(|auth| auth.plan_type),
                        None => None,
                    };
                    summary
                })
                .collect::<Vec<CodexProfileSummary>>(),
            active_codex_profile_id,
            active_claude_profile_id: self.database.active_claude_profile()?,
            active_claude_desktop_profile_id: self.database.active_claude_desktop_profile()?,
            codex: CodexAppStatus {
                running: !process_ids.is_empty(),
                display_path,
                source,
            },
            claude_desktop,
            settings,
            paths: self.path_info(),
            auth_status: Default::default(),
            balance_cache,
        })
    }

    /// 共享改名：按 `tool` 分发到对应客户端的配置表。
    pub fn rename_profile(&self, id: &str, name: &str, tool: SkillTool) -> AppResult<()> {
        let (previous_name, source) = match tool {
            SkillTool::Codex => (self.database.codex_profile(id)?.name, "codex"),
            SkillTool::Claude => (self.database.claude_profile(id)?.name, "claude"),
        };
        let name = validated_name(name)?;
        self.database
            .rename_profile(id, &name, &now_ms().to_string(), tool)?;
        tauri_plugin_log::log::info!(
            "[provider.profile.rename] source={source} profile_id={id} profile_name={previous_name:?} new_name={name:?} outcome=success msg=\"已重命名配置\""
        );
        Ok(())
    }
}

fn read_optional_text(path: &Path) -> Option<String> {
    std::fs::read_to_string(path)
        .ok()
        .filter(|text| text.len() <= 512 * 1024)
}

/// 认证来源的日志标签。
pub(super) fn auth_source_label(source: AuthSource) -> &'static str {
    match source {
        AuthSource::Desktop => "desktop",
        AuthSource::Oauth => "oauth",
    }
}

pub(super) fn normalize_auth_override(text: Option<&str>) -> Option<String> {
    let text = text?.trim();
    if text.is_empty() {
        return None;
    }
    let is_empty_object = serde_json::from_str::<serde_json::Value>(text)
        .ok()
        .and_then(|value| value.as_object().map(|object| object.is_empty()))
        .unwrap_or(false);
    (!is_empty_object).then(|| text.to_string())
}

/// 供应商名称的共享规则（Codex 与 Claude 的创建/编辑/改名共用）。
fn validated_name(name: &str) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() || name.len() > 50 {
        return Err(app_err!("供应商名称长度必须在 1 到 50 个字符之间"));
    }
    Ok(name.to_string())
}

/// 供应商描述的共享规则。
fn validated_description(description: Option<&str>) -> AppResult<Option<String>> {
    let description = description.map(str::trim).filter(|text| !text.is_empty());
    if description.is_some_and(|text| text.chars().count() > 200) {
        return Err(app_err!("供应商描述不能超过 200 个字符"));
    }
    Ok(description.map(str::to_string))
}

/// 供应商图标 id 的共享规则（icons.ts 收集的 provider 图标 id）。
fn validated_icon(icon: Option<&str>) -> AppResult<Option<String>> {
    icon.map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| {
            if value.len() > 40
                || !value
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
            {
                return Err(app_err!("无效的图标标识"));
            }
            Ok(value.to_string())
        })
        .transpose()
}

/// 供应商复制的共享规则：名称截 45 字符后加 copy，忽略 ASCII 大小写避重，紧跟源卡片。
pub(super) fn profile_copy_plan<'a>(
    source_id: &str,
    profiles: impl Iterator<Item = (&'a str, &'a str)>,
) -> AppResult<(String, usize)> {
    let profiles: Vec<_> = profiles.collect();
    let source_index = profiles
        .iter()
        .position(|(id, _)| *id == source_id)
        .ok_or_else(|| app_err!("供应商配置不存在"))?;
    let base: String = profiles[source_index].1.trim().chars().take(45).collect();
    let mut candidate = format!("{base} copy");
    let mut counter = 2;
    while profiles
        .iter()
        .any(|(_, name)| name.eq_ignore_ascii_case(&candidate))
    {
        candidate = format!("{base} copy {counter}");
        counter += 1;
    }
    Ok((candidate, source_index + 1))
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
