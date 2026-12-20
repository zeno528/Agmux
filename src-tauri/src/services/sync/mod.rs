//! live→数据库回写的统一时机层。
//! 「何时回写」只有这一份定义，引擎无关；每个客户端注册一个执行体（怎么解析、往哪写、什么算脏）。
//! B 类引擎自有钩子（Codex 的 live auth.json OAuth 回写）是异步路径、管理器由调用方持有，
//! 不走时机枚举，由调用方直连 `sync_live_oauth_auth`；新客户端若有凭证类文件，
//! 必须实现等价的新鲜度判定（归属 + 新旧，对齐 `sync_external_auth_json`）。

use std::sync::OnceLock;

use super::codex_profiles::LiveReadError;
use super::AppContext;
use crate::error::AppResult;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ClientId {
    Codex,
    Claude,
    ClaudeDesktop,
}

impl ClientId {
    pub(crate) const ALL: [Self; 3] = [Self::Codex, Self::Claude, Self::ClaudeDesktop];

    pub(crate) fn key(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Claude => "claude",
            Self::ClaudeDesktop => "claude-desktop",
        }
    }

    /// 日志里用的产品名。`{:?}` 打出来的是内部枚举名 `Claude`，
    /// 对着日志排查的人不直观——统一用产品名 `Claude Code` / `Codex`。
    /// 返回值带空格，落日志时按仓库规范用 `{:?}` 编码。
    pub(crate) fn label(&self) -> &'static str {
        match self {
            Self::Codex => "Codex",
            Self::Claude => "Claude Code",
            Self::ClaudeDesktop => "Claude Desktop",
        }
    }
}

/// 回写时机。被动时机（StateRefresh）遍历全部注册执行体；其余时机只作用于 `client` 指定的执行体。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncTrigger {
    /// 任何主动刷新聚合状态：启动预发、窗口激活、UI 刷新、托盘切换、页内 refresh。
    /// ponytail: get_state 单入口区分不了这些来源，收敛为一种被动时机。
    StateRefresh,
    /// 覆盖 live 之前（应用/切换供应商）。target_id = 即将写入的目标配置。
    BeforeLiveOverwrite { client: ClientId, target_id: String },
    /// 读取配置详情之前（打开编辑页）。目标就是激活配置时才需要同步。
    BeforeProfileRead { client: ClientId, target_id: String },
    /// 复制配置之前（副本必须取最新快照）。目标就是激活配置时才需要同步。
    BeforeProfileClone { client: ClientId, target_id: String },
    /// 捕获当前 live 为新配置之后。
    AfterCapture { client: ClientId },
    /// 拉起该客户端进程之前（目前仅 Codex 的 restart_codex 构造）。
    BeforeProcessStart { client: ClientId },
}

impl SyncTrigger {
    fn is_passive(&self) -> bool {
        matches!(self, SyncTrigger::StateRefresh)
    }

    fn client(&self) -> ClientId {
        match self {
            SyncTrigger::BeforeLiveOverwrite { client, .. }
            | SyncTrigger::BeforeProfileRead { client, .. }
            | SyncTrigger::BeforeProfileClone { client, .. }
            | SyncTrigger::AfterCapture { client }
            | SyncTrigger::BeforeProcessStart { client } => *client,
            _ => ClientId::Codex,
        }
    }

    /// logfmt 的 trigger 取值（snake_case）。禁用 `{:?}`：枚举 Debug 会把字段
    /// 结构体（含花括号与空格）整块灌进日志值，撑破 logfmt 语法。
    fn token(&self) -> &'static str {
        match self {
            SyncTrigger::StateRefresh => "state_refresh",
            SyncTrigger::BeforeLiveOverwrite { .. } => "before_live_overwrite",
            SyncTrigger::BeforeProfileRead { .. } => "before_profile_read",
            SyncTrigger::BeforeProfileClone { .. } => "before_profile_clone",
            SyncTrigger::AfterCapture { .. } => "after_capture",
            SyncTrigger::BeforeProcessStart { .. } => "before_process_start",
        }
    }

    /// 目标配置 ID（仅主动时机携带）；被动轮询无目标，返回 None 不落该字段。
    fn target_id(&self) -> Option<&str> {
        match self {
            SyncTrigger::BeforeLiveOverwrite { target_id, .. }
            | SyncTrigger::BeforeProfileRead { target_id, .. }
            | SyncTrigger::BeforeProfileClone { target_id, .. } => Some(target_id),
            _ => None,
        }
    }
}

/// 调用方已解析的 live 材料：已持有解析结果时直接复用，避免启动路径二次读盘。
/// 各执行体按需取用自己客户端的字段。
#[derive(Default, Clone, Copy)]
pub struct SyncMaterial<'a> {
    pub codex_document: Option<&'a toml_edit::DocumentMut>,
    pub cold_start: bool,
}

/// 回写结局的种类：把"没写库"拆成具体守卫，排查时不必再靠排除法反推是哪一道拦的。
/// 各情形的语义与返回规约只在 `ClientSync` 的守卫契约表里讲一遍，不在此重复。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncKind {
    Wrote,
    NoActiveProfile,
    TargetMismatch,
    OwnershipMismatch,
    Unchanged,
    Deferred,
    LiveAbsent,
    LiveUnreadable,
    LiveParseError,
    ModelSourceConflict,
    WriteFailed,
}

impl SyncKind {
    /// logfmt 的 reason 取值，机器定位靠它、不靠 msg 文案。
    fn reason(&self) -> &'static str {
        match self {
            Self::Wrote => "wrote",
            Self::NoActiveProfile => "no_active",
            Self::TargetMismatch => "target_mismatch",
            Self::OwnershipMismatch => "ownership_mismatch",
            Self::Unchanged => "unchanged",
            Self::Deferred => "deferred",
            Self::LiveAbsent => "live_absent",
            Self::LiveUnreadable => "live_unreadable",
            Self::LiveParseError => "live_parse_error",
            Self::ModelSourceConflict => "model_source_conflict",
            Self::WriteFailed => "write_failed",
        }
    }

    /// 失败结局的 failure_kind；None 表示非常态失败（再按 outcome 分成功/跳过）。
    /// "哪些算失败、日志里叫什么"只在这一处枚举，新增失败变体时同步补这里。
    fn failure_kind(&self) -> Option<&'static str> {
        match self {
            Self::LiveUnreadable => Some("io_error"),
            Self::LiveParseError => Some("parse_error"),
            Self::ModelSourceConflict => Some("source_conflict"),
            Self::WriteFailed => Some("internal"),
            _ => None,
        }
    }

    /// logfmt 的 outcome 取值：真写了是 success，各类守卫拦下是 skipped，
    /// 带.failure_kind 的是 failure。跳过与成功的分界：数据库有没有被本轮改变。
    fn outcome(&self) -> &'static str {
        match self {
            Self::Wrote => "success",
            kind if kind.failure_kind().is_some() => "failure",
            _ => "skipped",
        }
    }

    /// 人看的中文结论：主语写全、术语对齐 UI（实时配置/激活配置/数据库），
    /// 机器定位靠 reason，msg 只做结论。守卫语义变更时同步改这里。
    fn message(&self) -> &'static str {
        match self {
            Self::Wrote => "实时配置已回写数据库",
            Self::NoActiveProfile => "当前无激活配置，跳过回写",
            Self::TargetMismatch => "读取对象不是当前激活配置，跳过回写",
            Self::OwnershipMismatch => "实时配置归属不符或有待应用修改，保留数据库快照",
            Self::Unchanged => "实时配置与数据库一致",
            Self::Deferred => "首帧后再确认实时配置来源",
            Self::LiveAbsent => "实时文件不存在，跳过回写",
            Self::LiveUnreadable => "实时文件读取失败",
            Self::LiveParseError => "实时配置解析失败，保留数据库快照",
            Self::ModelSourceConflict => "Claude Code 模型偏好有多个可能的写入来源，保留数据库快照",
            Self::WriteFailed => "数据库写入失败",
        }
    }
}

/// 一次回写的结局：种类 + 涉及的配置名。
/// 配置名取自本轮已经读出来的那一行 profile（构造 input 时已 clone 过），不额外查库，
/// 因此加进日志不影响冷启动预算。无激活/与本轮无关时没有配置可指，`profile` 为 None。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncOutcome {
    pub kind: SyncKind,
    pub profile: Option<String>,
    pub position: Option<[usize; 2]>,
}

impl SyncOutcome {
    /// 本轮没落到具体配置：无激活 / 目标非激活 / live 都不存在。
    pub(super) fn bare(kind: SyncKind) -> Self {
        Self {
            kind,
            profile: None,
            position: None,
        }
    }

    /// 本轮确实对着某个配置做的判断，名字一并带出去供日志定位。
    pub(super) fn of(kind: SyncKind, profile: &str) -> Self {
        Self {
            kind,
            profile: Some(profile.to_string()),
            position: None,
        }
    }

    pub(super) fn with_position(mut self, position: Option<[usize; 2]>) -> Self {
        self.position = position;
        self
    }
}

/// 只提取既有解析诊断的数字位置，避免把 TOML 诊断中的配置原文传到界面。
pub(super) fn parse_error_position(message: &str) -> Option<[usize; 2]> {
    let (_, position) = message.lines().next()?.rsplit_once(" at line ")?;
    let (line, column) = position
        .split_once(", column ")
        .or_else(|| position.split_once(" column "))?;
    Some([line.parse().ok()?, column.parse().ok()?])
}

/// 每客户端执行体。新客户端只需实现这一个 trait。
///
/// ## 新客户端必须遵守的四道守卫
///
/// 回写的安全底线是：**外部损坏的内容绝不能覆盖库内最后一次有效快照**。
/// 实现 `sync` 时必须逐条落到具体 `SyncKind`，不许沉默地返回"没写"：
///
/// | 情形 | 返回 |
/// |---|---|
/// | 没有激活配置（此时**不要读 live**，冷启动预算） | `bare(NoActiveProfile)` |
/// | 时机目标不是激活配置（切到自身 / 读的非激活项） | `bare(TargetMismatch)` |
/// | live 文件不存在（首次运行等正常态） | `of(LiveAbsent, name)` |
/// | live 存在但读不了（权限、被占用） | `of(LiveUnreadable, name)` |
/// | live 解析失败（被外部改坏） | `of(LiveParseError, name)` |
/// | 归属不符或存在待应用修改 | `of(OwnershipMismatch, name)` |
/// | live 与库内一致 | `of(Unchanged, name)` |
/// | 内容确实不同且已写库 | `of(Wrote, name)` |
/// | 写库失败（Codex 侧已由 `record_event` 落事件，这里只补可观测性） | `of(WriteFailed, name)` |
///
/// 前三种 `bare` 之外都必须带出配置名，否则日志里只剩"没回写"，看不出是谁。
///
/// `LiveAbsent` 与 `LiveUnreadable` 必须分开：前者是正常态（不该报警），
/// 后者是故障（该报 Warn）。`read_to_string(...).ok()` 这类写法会把两者
/// 混成一坨，正是当初回写被静默吞掉的原因。
///
/// 判定"一致"的条件由各客户端自己定（Codex 比整个 payload 结构相等，
/// Claude 比 base_url/token/model + 全文），不要求统一；**但读取激活行一律用
/// 主键点查，不要全表拉取再 find**。
///
/// 新增客户端后请照 `claude.rs` 的 `corrupted_live_settings_report_parse_error_and_keep_last_valid_snapshot`
/// 补一个同形状的回归测试：破坏 live → 断言 `LiveParseError` → 断言快照没被覆盖。
pub trait ClientSync: Send + Sync {
    fn id(&self) -> ClientId;

    /// 执行回写。守卫语义见上方契约表：四种跳过必须可辨，失败必须能被日志定位。
    fn sync(
        &self,
        ctx: &AppContext,
        trigger: &SyncTrigger,
        material: SyncMaterial<'_>,
    ) -> AppResult<SyncOutcome>;
}

/// 宽松读路径：调用方已解析的文档优先，否则自行读取 live。
/// 严格读（`live_document_checked`）而非 `.ok()` 吞错误：读不了与解析失败分别落到
/// `LiveUnreadable` / `LiveParseError` 走 Warn，否则 Codex 侧会重演 Claude 这次的"静默不回写"。
fn sync_loose(ctx: &AppContext, material: SyncMaterial<'_>) -> AppResult<SyncOutcome> {
    match material.codex_document {
        Some(document) => ctx.sync_active_profile_document(document, material.cold_start),
        None => match ctx.live_document_checked() {
            Ok(Some(document)) => ctx.sync_active_profile_document(&document, material.cold_start),
            Ok(None) => Ok(codex_guarded(SyncKind::LiveAbsent, ctx)),
            Err(LiveReadError::Unreadable) => Ok(codex_guarded(SyncKind::LiveUnreadable, ctx)),
            Err(LiveReadError::Parse(position)) => {
                Ok(codex_guarded(SyncKind::LiveParseError, ctx).with_position(position))
            }
        },
    }
}

/// Codex 侧 live 缺席/故障的结局统一带出配置名（守卫契约表：除两条 bare 外必须带名）。
/// 主键点查，只在这几条低频路径上花这一次查询，不影响常态与冷启动预算。
fn codex_guarded(kind: SyncKind, ctx: &AppContext) -> SyncOutcome {
    let name = ctx
        .active_profile_state()
        .ok()
        .flatten()
        .and_then(|id| ctx.database.codex_profile(&id).ok())
        .map(|profile| profile.name);
    match name {
        Some(name) => SyncOutcome::of(kind, &name),
        None => SyncOutcome::bare(kind),
    }
}

/// Codex 执行体：行为对齐原 6 个 A 类触发点（守卫语义只搬家不改写）。
struct CodexSyncBody;

impl ClientSync for CodexSyncBody {
    fn id(&self) -> ClientId {
        ClientId::Codex
    }

    fn sync(
        &self,
        ctx: &AppContext,
        trigger: &SyncTrigger,
        material: SyncMaterial<'_>,
    ) -> AppResult<SyncOutcome> {
        match trigger {
            // 覆盖 live 前（原 autosync_active_profile）：无激活 / 自切不做无意义写；
            // 错误向上传播——切换失败优先于覆盖 live。
            SyncTrigger::BeforeLiveOverwrite { target_id, .. } => {
                let Some(active_id) = ctx.active_profile_state()? else {
                    return Ok(SyncOutcome::bare(SyncKind::NoActiveProfile));
                };
                if active_id == *target_id {
                    return Ok(SyncOutcome::bare(SyncKind::TargetMismatch));
                }
                sync_loose(ctx, material)
            }
            // 打开编辑页/复制：目标就是激活配置时才同步（错误被调用方忽略）
            SyncTrigger::BeforeProfileRead { target_id, .. }
            | SyncTrigger::BeforeProfileClone { target_id, .. } => {
                if ctx.active_profile_state()?.as_deref() != Some(target_id.as_str()) {
                    return Ok(SyncOutcome::bare(SyncKind::TargetMismatch));
                }
                sync_loose(ctx, material)
            }
            // 拉起进程前：严格读 live，读不了/解析失败只记日志不拦——Codex 自己会报错。
            // 这条 Warn 说的是"Codex 起不来"这个产品影响，与 harvest 的回写结局是
            // 两件事，故不合并；且刻意不带 error 正文：toml_edit 的解析报错会内嵌
            // 出错那一行的原文，可能是密钥。
            SyncTrigger::BeforeProcessStart { .. } => match ctx.live_document_checked() {
                Ok(Some(document)) => {
                    ctx.sync_active_profile_document(&document, material.cold_start)
                }
                Ok(None) => Ok(codex_guarded(SyncKind::LiveAbsent, ctx)),
                Err(LiveReadError::Unreadable) => {
                    tauri_plugin_log::log::warn!(
                        "[app.config.read] outcome=failure failure_kind=io_error msg=\"config.toml 读不了，Codex 可能无法启动\""
                    );
                    Ok(codex_guarded(SyncKind::LiveUnreadable, ctx))
                }
                Err(LiveReadError::Parse(position)) => {
                    tauri_plugin_log::log::warn!(
                        "[app.config.parse] outcome=failure failure_kind=parse_error msg=\"config.toml 无法解析，Codex 可能无法启动\""
                    );
                    Ok(codex_guarded(SyncKind::LiveParseError, ctx).with_position(position))
                }
            },
            // 被动刷新与捕获后：无激活直接跳过且不读 live 文件（冷启动预算）
            SyncTrigger::StateRefresh | SyncTrigger::AfterCapture { .. } => {
                if ctx.active_profile_state()?.is_none() {
                    return Ok(SyncOutcome::bare(SyncKind::NoActiveProfile));
                }
                sync_loose(ctx, material)
            }
        }
    }
}

/// Claude 执行体：守卫沿用 sync_active_claude_settings 的四道守卫
/// （无激活/读不了/解析失败/无差异一律不写库，外部损坏绝不覆盖最后有效快照）。
struct ClaudeSyncBody;

impl ClientSync for ClaudeSyncBody {
    fn id(&self) -> ClientId {
        ClientId::Claude
    }

    fn sync(
        &self,
        ctx: &AppContext,
        trigger: &SyncTrigger,
        material: SyncMaterial<'_>,
    ) -> AppResult<SyncOutcome> {
        match trigger {
            // 覆盖 live 前：无激活 / 自切跳过，其余先把旧激活快照同步到现场（缺口 C1）
            SyncTrigger::BeforeLiveOverwrite { target_id, .. } => {
                let Some(active) = ctx.database.active_claude_profile()? else {
                    return Ok(SyncOutcome::bare(SyncKind::NoActiveProfile));
                };
                if active == *target_id {
                    return Ok(SyncOutcome::bare(SyncKind::TargetMismatch));
                }
            }
            // 打开编辑页/复制前：目标就是激活配置时才同步（缺口 C3）
            SyncTrigger::BeforeProfileRead { target_id, .. }
            | SyncTrigger::BeforeProfileClone { target_id, .. } => {
                if ctx.database.active_claude_profile()?.as_deref() != Some(target_id.as_str()) {
                    return Ok(SyncOutcome::bare(SyncKind::TargetMismatch));
                }
            }
            // 被动刷新与捕获后：无激活直接跳过且不读 live 文件（冷启动预算）
            SyncTrigger::StateRefresh | SyncTrigger::AfterCapture { .. } => {}
            SyncTrigger::BeforeProcessStart { .. } => {
                return Ok(SyncOutcome::bare(SyncKind::TargetMismatch));
            }
        }
        ctx.sync_claude_settings(material.cold_start)
    }
}

/// Claude Desktop 执行体：守卫对齐 sync_active_claude_desktop 的四道守卫。
/// 产品事实：桌面端无配置热重载，写盘后需完全重启进程（restart_claude_desktop
/// 构造 BeforeProcessStart，拉起前把外部改动收割入库）。
struct ClaudeDesktopSyncBody;

impl ClientSync for ClaudeDesktopSyncBody {
    fn id(&self) -> ClientId {
        ClientId::ClaudeDesktop
    }

    fn sync(
        &self,
        ctx: &AppContext,
        trigger: &SyncTrigger,
        _material: SyncMaterial<'_>,
    ) -> AppResult<SyncOutcome> {
        let active = ctx.database.active_claude_desktop_profile()?;
        let Some(active) = active else {
            return Ok(SyncOutcome::bare(SyncKind::NoActiveProfile));
        };
        let should_sync = match trigger {
            SyncTrigger::BeforeLiveOverwrite { target_id, .. } => active != *target_id,
            SyncTrigger::BeforeProfileRead { target_id, .. }
            | SyncTrigger::BeforeProfileClone { target_id, .. } => active == *target_id,
            _ => true,
        };
        if !should_sync {
            return Ok(SyncOutcome::bare(SyncKind::TargetMismatch));
        }
        ctx.sync_active_claude_desktop()
    }
}

pub struct SyncRegistry {
    bodies: Vec<Box<dyn ClientSync>>,
}

impl AppContext {
    pub(super) fn record_sync_result(&self, client: ClientId, result: &AppResult<SyncOutcome>) {
        // 无关配置的读取并未重新检查 live，不能清掉此前的故障。
        if matches!(result, Ok(outcome) if outcome.kind == SyncKind::TargetMismatch) {
            return;
        }
        let mut failures = self
            .sync_failures
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        failures.retain(|failure| failure.client != client.key());
        let (reason, profile) = match result {
            Ok(outcome) if outcome.kind.failure_kind().is_some() => {
                (outcome.kind.reason(), outcome.profile.clone())
            }
            Err(_) => ("internal", None),
            _ => return,
        };
        // 只向界面传递分类；原始解析错误可能包含配置或凭证原文。
        failures.push(crate::models::SyncFailure {
            client: client.key(),
            reason,
            profile,
            position: result.as_ref().ok().and_then(|outcome| outcome.position),
        });
    }
}

impl SyncRegistry {
    /// 收割：主动覆盖等路径出错即返回；被动刷新和纯重启记录失败后继续。
    /// 按注册顺序执行。主动回写由调用方持有操作锁，被动刷新经 harvest_passive 尝试持锁。
    pub fn harvest(
        &self,
        ctx: &AppContext,
        trigger: &SyncTrigger,
        material: SyncMaterial<'_>,
    ) -> AppResult<Option<SyncKind>> {
        let mut outcome_kind = None;
        // 冷启动预算：被动回写落在 get_state 同步路径上，超阈值必须可见
        let started = std::time::Instant::now();
        for body in self
            .bodies
            .iter()
            .filter(|body| trigger.is_passive() || body.id() == trigger.client())
        {
            let result = body.sync(ctx, trigger, material);
            ctx.record_sync_result(body.id(), &result);
            let outcome = match result {
                Ok(outcome) => outcome,
                Err(error)
                    if trigger.is_passive()
                        || matches!(trigger, SyncTrigger::BeforeProcessStart { .. }) =>
                {
                    tauri_plugin_log::log::warn!(
                        "[sync.harvest] client={:?} outcome=failure failure_kind=internal error={error:?} msg=\"读取或保存数据库配置失败\"",
                        body.id().label()
                    );
                    continue;
                }
                Err(error) => return Err(error),
            };
            // 回写结局的唯一日志出口：unchanged 轮询降到 Trace（一轮两条的常驻噪音），
            // 其余常态走 Debug（release 自动消失），外部损坏/真失败各留一条 Warn，
            // 排查不必再靠排除法反推是哪道守卫拦的。profile 无可指时落 "-"。
            let kind = outcome.kind;
            if !trigger.is_passive() {
                outcome_kind = Some(kind);
            }
            let profile = outcome.profile.as_deref().unwrap_or("-");
            // target_id 仅主动时机存在；用前导空格拼段，被动轮询不落该字段。
            let target = trigger
                .target_id()
                .map(|id| format!(" target_id={id:?}"))
                .unwrap_or_default();
            let line = format!(
                "[sync.harvest] client={:?} profile={profile:?} trigger={}{} outcome={} reason={}",
                body.id().label(),
                trigger.token(),
                target,
                kind.outcome(),
                kind.reason(),
            );
            if let Some(failure_kind) = kind.failure_kind() {
                tauri_plugin_log::log::warn!(
                    "{line} failure_kind={failure_kind} msg={:?}",
                    kind.message()
                );
            } else if matches!(kind, SyncKind::Unchanged) {
                tauri_plugin_log::log::trace!("{line} msg={:?}", kind.message());
            } else {
                tauri_plugin_log::log::debug!("{line} msg={:?}", kind.message());
            }
            // 主动覆盖前，真实读写失败必须阻止切换。模型来源冲突已保留有归属的快照，
            // 并吸收其余字段，属于有意拒绝错误来源，不能因此禁止 Claude Code 切换。
            if matches!(trigger, SyncTrigger::BeforeLiveOverwrite { .. })
                && matches!(
                    kind,
                    SyncKind::LiveUnreadable | SyncKind::LiveParseError | SyncKind::WriteFailed
                )
            {
                return Err(crate::error::AppError(format!(
                    "{}：{}，已取消配置切换",
                    body.id().label(),
                    kind.message()
                )));
            }
        }
        let elapsed_ms = started.elapsed().as_millis();
        if elapsed_ms > 50 {
            tauri_plugin_log::log::warn!(
                "[sync.harvest] trigger={} latency_ms={} outcome=failure failure_kind=internal msg=\"回写耗时超过 50ms 预算\"",
                trigger.token(),
                elapsed_ms
            );
        }
        Ok(outcome_kind)
    }

    /// 首屏尝试持锁，冲突时将本轮回写延后；后续聚焦/刷新在后台等待操作完成。
    /// 失败不冒泡成 get_state 失败。
    pub fn harvest_passive(
        &self,
        ctx: &AppContext,
        cold_start: bool,
    ) -> Option<toml_edit::DocumentMut> {
        let trigger = &SyncTrigger::StateRefresh;
        // 先尝试持锁再读文件，避免恢复前读取的旧文档在恢复完成后写入新库。
        let guard = if cold_start {
            ctx.operation.try_lock()
        } else {
            ctx.operation.lock().map_err(std::sync::TryLockError::from)
        };
        match guard {
            Ok(_guard) => {
                let live = ctx.live_document();
                let material = SyncMaterial {
                    codex_document: live.as_ref(),
                    cold_start,
                };
                if let Err(error) = self.harvest(ctx, trigger, material) {
                    // 内部错误也统一截断，与仓库日志规范一致（防 sqlite 报错内嵌意外长文本）
                    let brief: String = error.0.chars().take(160).collect();
                    tauri_plugin_log::log::warn!(
                        "[sync.harvest] outcome=failure failure_kind=internal error={:?} msg=\"被动回写失败，本轮跳过\"",
                        brief
                    );
                }
                live
            }
            Err(std::sync::TryLockError::WouldBlock) => {
                tauri_plugin_log::log::debug!(
                    "[sync.harvest] trigger={} outcome=skipped reason=lock_busy msg=\"首屏操作锁占用中，延后回写\"",
                    trigger.token()
                );
                let ctx = ctx.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    registry().harvest_passive(&ctx, false);
                });
                None
            }
            Err(std::sync::TryLockError::Poisoned(_)) => {
                tauri_plugin_log::log::warn!(
                    "[sync.harvest] trigger={} outcome=failure failure_kind=internal msg=\"操作锁已损坏\"",
                    trigger.token()
                );
                None
            }
        }
    }
}

static REGISTRY: OnceLock<SyncRegistry> = OnceLock::new();

pub fn registry() -> &'static SyncRegistry {
    REGISTRY.get_or_init(|| SyncRegistry {
        bodies: vec![
            Box::new(CodexSyncBody),
            Box::new(ClaudeSyncBody),
            Box::new(ClaudeDesktopSyncBody),
        ],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_context() -> (tempfile::TempDir, AppContext) {
        let home = tempfile::tempdir().unwrap();
        let paths = crate::paths::from_home(home.path()).unwrap();
        paths.ensure().unwrap();
        std::fs::create_dir_all(&paths.codex_home).unwrap();
        std::fs::write(paths.codex_config(), "model = \"glm-5.3\"\n").unwrap();
        let context = AppContext::new(paths.clone()).unwrap();
        (home, context)
    }

    #[test]
    fn focused_refresh_waits_for_operation_and_harvests_latest_live() {
        let (_home, context) = test_context();
        let profile = context.codex_capture_profile("A").unwrap();
        context.codex_apply_profile(&profile.id).unwrap();
        let guard = context.operation_guard().unwrap();
        std::thread::scope(|scope| {
            let (started, pending) = std::sync::mpsc::channel();
            let (done, completed) = std::sync::mpsc::channel();
            let ctx = &context;
            scope.spawn(move || {
                started.send(()).unwrap();
                let result = registry().harvest_passive(ctx, false);
                done.send(result.is_some()).unwrap();
            });
            pending.recv().unwrap();
            let early = completed.recv_timeout(std::time::Duration::from_millis(50));
            std::fs::write(
                context.paths.codex_config(),
                "model = \"new-after-operation\"\n",
            )
            .unwrap();
            drop(guard);
            assert!(matches!(
                early,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout)
            ));
            assert!(completed
                .recv_timeout(std::time::Duration::from_secs(5))
                .unwrap());
        });
        let stored = context.database.codex_profile(&profile.id).unwrap();
        assert!(stored
            .payload
            .raw_config
            .unwrap()
            .contains("new-after-operation"));
    }

    #[test]
    fn cold_refresh_defers_harvest_until_operation_completes() {
        let (_home, context) = test_context();
        let profile = context.codex_capture_profile("A").unwrap();
        context.codex_apply_profile(&profile.id).unwrap();
        let guard = context.operation_guard().unwrap();
        assert!(registry().harvest_passive(&context, true).is_none());
        std::fs::write(context.paths.codex_config(), "model = \"deferred-live\"\n").unwrap();
        drop(guard);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            let stored = context.database.codex_profile(&profile.id).unwrap();
            if stored.payload.raw_config.unwrap().contains("deferred-live") {
                break;
            }
            assert!(std::time::Instant::now() < deadline, "延后的回写未完成");
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        // 等待这一轮完整回写退出，避免临时目录在其他客户端检查期间被清理。
        let _guard = context.operation_guard().unwrap();
    }

    #[test]
    fn passive_harvest_converges_external_drift_into_active_snapshot() {
        let (_home, context) = test_context();
        let profile = context.codex_capture_profile("A").unwrap();
        context.codex_apply_profile(&profile.id).unwrap();
        // 外部改写 live：被动收割后激活快照必须收敛到最新内容
        std::fs::write(context.paths.codex_config(), "model = \"glm-5.4\"\n").unwrap();
        registry().harvest_passive(&context, false);
        let stored = context.database.codex_profile(&profile.id).unwrap();
        assert!(stored
            .payload
            .raw_config
            .as_deref()
            .unwrap_or_default()
            .contains("glm-5.4"));
        // 幂等：同内容再收割一次仍是 no-op，不报错
        registry().harvest_passive(&context, false);
    }

    /// 宽松读路径的三种非正常结局必须可辨且带名（守卫契约硬要求：LiveAbsent 与
    /// LiveUnreadable 分开、除两条 bare 外必须带出配置名）：读不了被报成解析失败，
    /// 或日志里看不出是哪个配置，都会把排查引去错误方向。
    #[test]
    fn loose_read_failures_are_distinguishable_and_carry_profile_name() {
        let (_home, context) = test_context();
        let profile = context.codex_capture_profile("A").unwrap();
        context.codex_apply_profile(&profile.id).unwrap();

        // live 不存在是正常态，但结局仍要带出配置名
        std::fs::remove_file(context.paths.codex_config()).unwrap();
        let outcome = sync_loose(&context, SyncMaterial::default()).unwrap();
        assert_eq!(outcome.kind, SyncKind::LiveAbsent);
        assert_eq!(outcome.profile.as_deref(), Some("A"));

        // 读不了（权限/占用）：目录占位稳定复现非 NotFound 的 io 失败
        std::fs::create_dir(context.paths.codex_config()).unwrap();
        let outcome = sync_loose(&context, SyncMaterial::default()).unwrap();
        assert_eq!(outcome.kind, SyncKind::LiveUnreadable);
        assert_eq!(outcome.profile.as_deref(), Some("A"));

        // 解析失败（被外部改坏）
        std::fs::remove_dir(context.paths.codex_config()).unwrap();
        std::fs::write(context.paths.codex_config(), "model = \n").unwrap();
        let outcome = sync_loose(&context, SyncMaterial::default()).unwrap();
        assert_eq!(outcome.kind, SyncKind::LiveParseError);
        assert_eq!(outcome.profile.as_deref(), Some("A"));
    }

    /// 日志里的客户端名必须用产品名而不是内部枚举名：
    /// 排查时看的是 "Claude Code" / "Codex"，不是 Debug 打出来的 "Claude"。
    #[test]
    fn client_log_label_uses_product_name() {
        assert_eq!(ClientId::Codex.label(), "Codex");
        assert_eq!(ClientId::Claude.label(), "Claude Code");
        assert_eq!(ClientId::ClaudeDesktop.label(), "Claude Desktop");
    }

    #[test]
    fn parse_position_reuses_parser_diagnostics_without_exposing_source() {
        let raw = "{\n  \"secret\": \"fixture-token\",\n}\n";
        let error = serde_json::from_str::<serde_json::Value>(raw).unwrap_err();
        assert_eq!(
            parse_error_position(&error.to_string()),
            Some([error.line(), error.column()])
        );
        assert_eq!(parse_error_position(&error.to_string()), Some([3, 1]));
        let error = crate::codex::config::parse_document("secret = \"fixture-token\"\nbad = ]\n")
            .unwrap_err();
        let position = parse_error_position(&error.0).unwrap();
        assert_eq!(position, [2, 7]);
        assert!(!serde_json::to_string(&position)
            .unwrap()
            .contains("fixture-token"));
        assert_eq!(
            parse_error_position("settings.json 的 env 必须是 JSON 对象"),
            None
        );
    }

    #[test]
    fn sync_failure_state_is_client_scoped_and_only_clears_after_a_real_check() {
        let (_home, context) = test_context();
        context.record_sync_result(
            ClientId::Codex,
            &Ok(SyncOutcome::of(SyncKind::WriteFailed, "A")),
        );
        context.record_sync_result(
            ClientId::Claude,
            &Err(crate::error::AppError("secret config".into())),
        );
        context.record_sync_result(
            ClientId::Codex,
            &Ok(SyncOutcome::bare(SyncKind::TargetMismatch)),
        );
        let failures = context.sync_failures.lock().unwrap().clone();
        assert_eq!(failures.len(), 2);
        assert_eq!(failures[0].reason, "write_failed");
        assert_eq!(failures[1].reason, "internal");
        assert!(!serde_json::to_string(&failures)
            .unwrap()
            .contains("secret config"));
        context.record_sync_result(
            ClientId::Codex,
            &Ok(SyncOutcome::of(SyncKind::Unchanged, "A")),
        );
        assert_eq!(context.sync_failures.lock().unwrap().len(), 1);
        context.record_sync_result(
            ClientId::Claude,
            &Ok(SyncOutcome::bare(SyncKind::NoActiveProfile)),
        );
        assert!(context.sync_failures.lock().unwrap().is_empty());
        context.record_sync_result(
            ClientId::Codex,
            &Ok(SyncOutcome::of(SyncKind::LiveParseError, "A")),
        );
        context.record_sync_result(
            ClientId::Codex,
            &Ok(SyncOutcome::of(SyncKind::LiveAbsent, "A")),
        );
        assert!(context.sync_failures.lock().unwrap().is_empty());
    }

    #[test]
    fn passive_internal_failure_does_not_skip_the_other_client() {
        struct FailingBody;
        impl ClientSync for FailingBody {
            fn id(&self) -> ClientId {
                ClientId::Codex
            }
            fn sync(
                &self,
                _: &AppContext,
                _: &SyncTrigger,
                _: SyncMaterial<'_>,
            ) -> AppResult<SyncOutcome> {
                Err(crate::error::AppError("database unavailable".into()))
            }
        }
        let (_home, context) = test_context();
        context.record_sync_result(
            ClientId::Claude,
            &Ok(SyncOutcome::bare(SyncKind::WriteFailed)),
        );
        let registry = SyncRegistry {
            bodies: vec![Box::new(FailingBody), Box::new(ClaudeSyncBody)],
        };
        registry
            .harvest(
                &context,
                &SyncTrigger::StateRefresh,
                SyncMaterial::default(),
            )
            .unwrap();
        let failures = context.sync_failures.lock().unwrap().clone();
        assert_eq!(failures.len(), 1);
        assert_eq!(failures[0].client, "codex");
        assert!(registry
            .harvest(
                &context,
                &SyncTrigger::BeforeProfileRead {
                    client: ClientId::Codex,
                    target_id: "A".into()
                },
                SyncMaterial::default()
            )
            .is_err());
    }

    #[test]
    fn harvest_without_active_profile_is_a_noop() {
        let (_home, context) = test_context();
        // 无激活：被动与客户端域时机都是 no-op，不读 live、不写库、不报错
        registry()
            .harvest(
                &context,
                &SyncTrigger::StateRefresh,
                SyncMaterial::default(),
            )
            .unwrap();
        registry()
            .harvest(
                &context,
                &SyncTrigger::BeforeLiveOverwrite {
                    client: ClientId::Codex,
                    target_id: "any".into(),
                },
                SyncMaterial::default(),
            )
            .unwrap();
        assert!(context.database.codex_profiles().unwrap().is_empty());
    }
}
