use super::codex_profile_config::{
    is_builtin_placeholder, provider_api_key, same_provider_identity,
};
use super::sync;
use super::{
    app_err, atomic_write, auth_source_label, backup_file, codex_config, normalize_auth_override,
    now_ms, parse_external_auth_json, read_optional_text, AppContext, AppResult, AuthSource,
    CodexProfileKind, CodexProfilePayload, Path, PathBuf,
};
use crate::auth::codex_oauth::CodexOAuthManager;
use crate::codex_builtin;
use crate::database::{StoredAccount, StoredCodexProfile};
use crate::error::ProfileApplyError;
use std::collections::HashMap;

/// 自定义模板可能保留文档示例路径。应用时才替换，已入库的快照也能直接切换。
fn resolve_catalog_placeholder(payload: &mut CodexProfilePayload) -> AppResult<()> {
    const KEY: &str = "model_catalog_json";
    const EXAMPLE: &str = "/absolute/path/to/.codex/models.json";
    let Some(raw) = &mut payload.raw_config else {
        return Ok(());
    };
    if payload.builtin.is_some() || payload.raw_catalog.is_none() || !raw.contains(EXAMPLE) {
        return Ok(());
    }
    let mut document = codex_config::parse_document(raw)?;
    let Some(old) = document.get(KEY).and_then(toml_edit::Item::as_value) else {
        return Ok(());
    };
    if old.as_str() == Some(EXAMPLE) {
        let mut value = toml_edit::Value::from("~/.codex/models.json");
        payload.model_values.insert(KEY.into(), value.to_string());
        *value.decor_mut() = old.decor().clone();
        document[KEY] = toml_edit::Item::Value(value);
        *raw = document.to_string();
    }
    Ok(())
}

impl AppContext {
    pub fn codex_apply_profile(&self, id: &str) -> AppResult<()> {
        let _guard = self.operation_guard()?;
        self.codex_apply_profile_locked(id, None, false)
            .map_err(|error| app_err!("{error}"))
    }

    /// 将配置切换和 OAuth 认证写入作为同一个串行事务，避免异步 token 刷新完成后覆盖较新的切换。
    pub async fn codex_apply_profile_with_auth(
        &self,
        id: &str,
        oauth: &CodexOAuthManager,
        overwrite: bool,
    ) -> Result<(), ProfileApplyError> {
        let _activation = self.activation.lock().await;
        self.sync_live_oauth_auth(oauth).await?;
        let profile = self.database.codex_profile(id)?;
        let oauth_auth = match profile
            .payload
            .effective_auth_source(profile.kind, profile.account_id.as_deref())
        {
            Some(AuthSource::Oauth) => {
                let account_id = profile
                    .account_id
                    .as_deref()
                    .ok_or_else(|| app_err!("OAuth 配置必须绑定一个订阅账号"))?;
                // 激活必须生成经过 refresh_token 验证的最新 auth.json，不能把旧缓存重新写回 live。
                Some(
                    oauth
                        .codex_auth_json(account_id)
                        .await
                        .map_err(|error| app_err!("{error}"))?,
                )
            }
            _ => None,
        };
        let _operation = self.operation_guard()?;
        self.codex_apply_profile_locked(id, oauth_auth.as_deref(), overwrite)
    }

    fn codex_apply_profile_locked(
        &self,
        id: &str,
        oauth_auth: Option<&str>,
        overwrite: bool,
    ) -> Result<(), ProfileApplyError> {
        let config_path = self.paths.codex_config();
        let original = std::fs::read_to_string(&config_path)
            .map_err(|error| app_err!("无法读取 {}: {error}", config_path.display()))?;
        let (mut document, damaged) = match codex_config::parse_document(&original) {
            Ok(document) => (document, false),
            Err(_) if !overwrite => return Err(ProfileApplyError::overwrite_required()),
            Err(_) => (toml_edit::DocumentMut::new(), true),
        };

        // 切换前把当前 live 配置回写进正在生效的供应商，使供应商跟随使用中的累计更新
        if !damaged {
            sync::registry().harvest(
                self,
                &sync::SyncTrigger::BeforeLiveOverwrite {
                    client: sync::ClientId::Codex,
                    target_id: id.to_string(),
                },
                sync::SyncMaterial {
                    codex_document: Some(&document),
                    ..Default::default()
                },
            )?;
        }

        let profile = self.database.codex_profile(id)?;
        let profile_kind = profile.kind;
        let mut payload = profile.payload;
        resolve_catalog_placeholder(&mut payload)?;
        if damaged {
            if let Some(raw) = &payload.raw_config {
                document = codex_config::parse_document(raw)
                    .map_err(|_| app_err!("目标配置快照损坏，无法切换"))?;
            }
        }
        let auth_source =
            payload.effective_auth_source(profile_kind, profile.account_id.as_deref());
        if auth_source == Some(AuthSource::Oauth) && profile.account_id.is_none() {
            return Err(app_err!("OAuth 配置必须绑定一个订阅账号").into());
        }
        // 清空意图随供应商保存，切换到另一条记录不能消费它。
        let clear_auth = payload.raw_auth.as_deref() == Some("");
        if clear_auth {
            payload.raw_auth = None;
        } else if auth_source == Some(AuthSource::Desktop) {
            self.refresh_desktop_auth_snapshot(&mut payload)?;
        }
        let mut paths = vec![config_path.clone()];
        paths.extend(self.profile_catalog_path(&payload)?);
        if clear_auth
            || oauth_auth.is_some()
            || auth_source == Some(AuthSource::Desktop)
            || (auth_source.is_none()
                && normalize_auth_override(payload.raw_auth.as_deref()).is_some())
        {
            paths.push(self.paths.codex_home.join("auth.json"));
        }
        // 所有 live 写入（含 OAuth）成功后才提交激活位；任何失败都恢复切换前的文件。
        crate::fsutil::with_file_rollback(&paths, || {
            self.write_profile_config(&payload, document)?;
            if let Some(content) = oauth_auth {
                self.write_auth_json(content)?;
            } else if clear_auth {
                self.remove_raw_auth()?;
            } else {
                self.apply_profile_auth(&payload, profile_kind, profile.account_id.as_deref())?;
            }
            let message = if payload.builtin.is_some() {
                "built-in configuration applied"
            } else {
                "configuration applied"
            };
            self.database
                .commit_codex_profile_apply(id, &payload, message, &now_ms().to_string())
        })?;
        // 操作审计与激活位一起提交；文件日志留一行，也能重建切换史。
        let source_label = auth_source_label(auth_source.unwrap_or(AuthSource::Desktop));
        tauri_plugin_log::log::info!(
            "[apply.profile.switch] profile_id={id} profile_name={:?} source={source_label} outcome=success msg=\"配置切换成功\"",
            profile.name
        );
        Ok(())
    }

    fn profile_catalog_path(&self, payload: &CodexProfilePayload) -> AppResult<Option<PathBuf>> {
        if let Some(kind) = payload.builtin.as_deref() {
            return Ok(codex_builtin::template(kind)?
                .catalog
                .map(|(target, _)| self.paths.codex_home.join(target)));
        }
        Ok(self
            .raw_catalog_destination(payload)
            .filter(|_| payload.raw_catalog.is_some()))
    }

    fn write_profile_config(
        &self,
        payload: &CodexProfilePayload,
        mut document: toml_edit::DocumentMut,
    ) -> AppResult<()> {
        if payload.builtin.is_some() {
            return self.apply_builtin_profile(payload, &document);
        }
        let content = if let Some(raw) = &payload.raw_config {
            codex_config::merge_mcp_section(raw, &document)
        } else {
            codex_config::apply_to_document(&mut document, payload)?;
            codex_config::normalize_global_section_order(&document.to_string())
        };
        let path = self.paths.codex_config();
        backup_file(&path, &self.paths.config_backup, "config")?;
        atomic_write(&path, content.as_bytes())?;
        self.write_raw_catalog(payload)
    }

    fn restored_oauth_auth(&self, id: Option<&str>) -> AppResult<String> {
        let account = self
            .database
            .accounts()?
            .into_iter()
            .find(|a| Some(a.id.as_str()) == id)
            .ok_or_else(|| app_err!("备份缺少激活配置绑定的 OAuth 账号"))?;
        let raw = account
            .auth_json
            .ok_or_else(|| app_err!("备份缺少激活账号的 OAuth 凭证快照"))?;
        let parsed =
            parse_external_auth_json(&raw).ok_or_else(|| app_err!("备份中的 OAuth 凭证无效"))?;
        if parsed.account_id != account.chatgpt_account_id.as_deref().unwrap_or(&account.id)
            || account
                .user_identity
                .as_ref()
                .is_some_and(|user| Some(user) != parsed.user_identity.as_ref())
        {
            return Err(app_err!("备份中的 OAuth 凭证与绑定账号不匹配"));
        }
        Ok(raw)
    }

    /// 恢复时数据库已替换，不能走普通切换的 live 回写或自动认领凭证。
    /// config.toml 由外层与 MCP 一起回滚，认证和模型目录随其余客户端一起提交。
    pub(super) fn with_restored_codex_live(
        &self,
        has_mcp: bool,
        finish: impl FnOnce() -> AppResult<()>,
    ) -> AppResult<()> {
        let Some(id) = self.active_profile_state()? else {
            return finish();
        };
        if self.database.codex_pending(&id)? {
            return finish();
        }
        let stored = self.database.codex_profile(&id)?;
        let payload = &stored.payload;
        let source = payload.effective_auth_source(stored.kind, stored.account_id.as_deref());
        let auth = if source == Some(AuthSource::Oauth) {
            Some(self.restored_oauth_auth(stored.account_id.as_deref())?)
        } else {
            normalize_auth_override(payload.raw_auth.as_deref())
        };
        let mut paths = Vec::new();
        if auth.is_some() || source == Some(AuthSource::Desktop) {
            paths.push(self.paths.codex_home.join("auth.json"));
        }
        let catalog = self.profile_catalog_path(payload)?;
        let custom = self
            .raw_catalog_destination(payload)
            .filter(|path| payload.raw_catalog.is_some() && Some(path) != catalog.as_ref());
        let write_custom = custom.is_some();
        for path in catalog.into_iter().chain(custom) {
            // 导入的数据库不能指定任意文件作为恢复写入目标。
            let relative = path
                .strip_prefix(&self.paths.codex_home)
                .map_err(|_| app_err!("备份模型目录超出 Codex 目录"))?;
            if relative
                .components()
                .any(|c| !matches!(c, std::path::Component::Normal(_)))
                || path.extension().is_none_or(|ext| ext != "json")
                || path
                    .file_name()
                    .is_some_and(|name| name.eq_ignore_ascii_case("auth.json"))
                || path
                    .ancestors()
                    .take_while(|p| *p != self.paths.codex_home)
                    .any(Path::is_symlink)
            {
                return Err(app_err!("备份模型目录路径无效"));
            }
            paths.push(path);
        }
        let mut document = if has_mcp {
            toml_edit::DocumentMut::new()
        } else {
            codex_config::parse_document(&self.read_live_config()?)
                .map_err(|_| app_err!("无法保留现有 MCP 配置"))?
        };
        if let Some(raw) = &payload.raw_config {
            let snapshot = codex_config::parse_document(raw)
                .map_err(|_| app_err!("备份中的 Codex 配置无效"))?;
            // 恢复以备份快照为准，不能把恢复前的桌面偏好混进备份。
            codex_config::replace_desktop_preferences(&mut document, &snapshot);
        }
        crate::fsutil::with_file_rollback(&paths, || {
            self.write_profile_config(payload, document)?;
            // 内置模板默认只写自带目录，用户改过路径时还需恢复实际引用的文件。
            if write_custom {
                self.write_raw_catalog(payload)?;
            }
            if let Some(raw) = auth {
                self.write_auth_json(&raw)?;
            } else if source == Some(AuthSource::Desktop) {
                self.remove_raw_auth()?;
            }
            finish()
        })
    }

    /// 内置官方供应商：整文件替换为模板原文（仅替换密钥占位符；MCP 段跟随 live 携带），
    /// 并写入本供应商自带的关联文件（deepseek/智谱各自独立的 models.json、minimax 的 custom-catalog.json），
    /// 写生产文件前都先备份旧文件。
    pub(super) fn apply_builtin_profile(
        &self,
        payload: &CodexProfilePayload,
        live: &toml_edit::DocumentMut,
    ) -> AppResult<()> {
        let kind = payload
            .builtin
            .as_deref()
            .ok_or_else(|| app_err!("供应商缺少内置类型"))?;
        let template = codex_builtin::template(kind)?;
        let api_key = payload.provider_body.as_deref().and_then(provider_api_key);
        // 带密钥占位符的内置供应商：应用前必须已配置真实密钥，避免把占位符写进 live 配置
        if template.placeholder.is_some()
            && api_key
                .as_deref()
                .is_none_or(|key| key.trim().is_empty() || is_builtin_placeholder(payload, key))
        {
            return Err(app_err!(
                "该供应商尚未配置 API Key，请先在编辑页填写 API Key 后再使用"
            ));
        }
        let rendered = match &payload.raw_config {
            Some(raw) => template.substitute_key(raw.as_bytes().to_vec(), api_key.as_deref())?,
            None => template.render_config(api_key.as_deref())?,
        };
        // MCP 段全局生效：模板（或用户编辑过的内置原文）里的段替换为 live 当前段
        let rendered = match String::from_utf8(rendered) {
            Ok(text) => codex_config::merge_mcp_section(&text, live).into_bytes(),
            Err(error) => error.into_bytes(),
        };

        let config_path = self.paths.codex_config();
        backup_file(&config_path, &self.paths.config_backup, "config")?;
        atomic_write(&config_path, &rendered)?;

        if let Some((target, bytes)) = template.catalog {
            self.write_builtin_catalog(
                target,
                payload.raw_catalog.as_deref().map_or(bytes, str::as_bytes),
            )?;
        }

        Ok(())
    }

    /// 把内置供应商自带的关联文件写到 `~/.codex/<target>`；覆盖前先备份旧文件。
    fn write_builtin_catalog(&self, target: &str, bytes: &[u8]) -> AppResult<()> {
        let destination = self.paths.codex_home.join(target);
        let stem = Path::new(target)
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("codex-file");
        backup_file(&destination, &self.paths.codex_files_backup, stem)?;
        atomic_write(&destination, bytes)
    }

    /// model_catalog_json 指向的目录文件位置；raw_catalog 回写与切换回滚清单必须共用同一解析，
    /// 否则解析一旦改动，回滚会静默漏掉目录文件。
    fn raw_catalog_destination(&self, payload: &CodexProfilePayload) -> Option<PathBuf> {
        payload
            .model_values
            .get("model_catalog_json")
            .and_then(|raw| self.resolve_codex_path(raw))
    }

    /// 把供应商自己编辑保存的 models.json 原文写入 model_catalog_json 指向的位置。
    pub(super) fn write_raw_catalog(&self, payload: &CodexProfilePayload) -> AppResult<()> {
        let Some(raw) = payload.raw_catalog.as_deref() else {
            return Ok(());
        };
        let Some(destination) = self.raw_catalog_destination(payload) else {
            return Ok(());
        };
        if let Some(parent) = destination.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| app_err!("无法创建目录 {}: {error}", parent.display()))?;
        }
        let stem = destination
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("catalog");
        backup_file(&destination, &self.paths.codex_files_backup, stem)?;
        atomic_write(&destination, raw.as_bytes())?;
        Ok(())
    }

    /// 应用第三方配置时，同一 ChatGPT 账号的 live 认证优先于旧快照，避免覆盖外部刷新令牌。
    /// "同一账号"按 (workspace, 用户 sub) 双重判定：同 workspace 多账号时不能只比 workspace。
    pub(super) fn restore_profile_auth(&self, payload: &CodexProfilePayload) -> AppResult<()> {
        let Some(snapshot) = normalize_auth_override(payload.raw_auth.as_deref()) else {
            return Ok(());
        };
        if payload.auth_auto_sync != Some(false) {
            if let Some(snapshot_auth) = parse_external_auth_json(&snapshot) {
                let same_live_account = snapshot_auth.account_id != "codex-external"
                    && self.read_external_codex_auth().is_some_and(|live_auth| {
                        live_auth.account_id == snapshot_auth.account_id
                            && (live_auth.user_identity.is_none()
                                || snapshot_auth.user_identity.is_none()
                                || live_auth.user_identity == snapshot_auth.user_identity)
                    });
                if same_live_account {
                    return Ok(());
                }
            }
        }
        self.write_auth_json(&snapshot)
    }

    /// 官方配置的认证归属由创建时固定的来源决定；OAuth 的 live 写入由切换流程负责。
    pub(super) fn apply_profile_auth(
        &self,
        payload: &CodexProfilePayload,
        profile_kind: CodexProfileKind,
        account_id: Option<&str>,
    ) -> AppResult<()> {
        match payload.effective_auth_source(profile_kind, account_id) {
            Some(AuthSource::Desktop) => {
                match normalize_auth_override(payload.raw_auth.as_deref()) {
                    Some(raw) => self.write_auth_json(&raw),
                    None => Ok(()),
                }
            }
            Some(AuthSource::Oauth) => Ok(()),
            None => self.restore_profile_auth(payload),
        }
    }

    /// 删除供应商编辑器显式清空的 live auth.json（删除前保留备份）。
    pub(super) fn remove_raw_auth(&self) -> AppResult<()> {
        let destination = self.paths.codex_home.join("auth.json");
        if !destination.exists() {
            return Ok(());
        }
        backup_file(&destination, &self.paths.codex_files_backup, "auth")?;
        std::fs::remove_file(&destination)
            .map_err(|error| app_err!("无法删除 {}: {error}", destination.display()))?;
        Ok(())
    }

    /// 解析 model_catalog_json 指向的路径：支持绝对路径、~/ 开头、以及相对 ~/.codex 的路径。
    pub(super) fn resolve_codex_path(&self, raw: &str) -> Option<PathBuf> {
        let path = raw.trim().trim_matches('"');
        if path.is_empty() {
            return None;
        }
        let raw_path = Path::new(path);
        if let Some(rest) = path.strip_prefix("~/") {
            Some(
                self.paths
                    .codex_home
                    .parent()
                    .unwrap_or(&self.paths.codex_home)
                    .join(rest),
            )
        } else if raw_path.is_absolute() {
            Some(raw_path.to_path_buf())
        } else {
            Some(self.paths.codex_home.join(raw_path))
        }
    }

    pub(super) fn codex_accounts_by_id(&self) -> AppResult<HashMap<String, StoredAccount>> {
        Ok(self
            .database
            .accounts()?
            .into_iter()
            .map(|a| (a.id.clone(), a))
            .collect())
    }

    pub(super) fn current_codex_id(
        &self,
        document: Option<&toml_edit::DocumentMut>,
    ) -> AppResult<Option<String>> {
        self.live_codex_id(&self.database.codex_profiles()?, document, false, None)
    }

    pub(super) fn live_codex_id(
        &self,
        profiles: &[StoredCodexProfile],
        document: Option<&toml_edit::DocumentMut>,
        cold_start: bool,
        accounts: Option<&HashMap<String, StoredAccount>>,
    ) -> AppResult<Option<String>> {
        let Some(document) = document else {
            return Ok(None);
        };
        let mut matched = Vec::new();
        let auth = std::cell::OnceCell::new();
        let mut loaded = None;
        for profile in profiles {
            if !same_provider_identity(&profile.payload, document, true).unwrap_or(false) {
                continue;
            }
            if profile.kind == CodexProfileKind::Official || profile.payload.raw_auth.is_some() {
                if cold_start {
                    return Ok(None);
                }
                let text = auth
                    .get_or_init(|| read_optional_text(&self.paths.codex_home.join("auth.json")));
                if profile.account_id.is_some() && accounts.is_none() && loaded.is_none() {
                    loaded = Some(self.codex_accounts_by_id()?);
                }
                if !self.codex_auth_matches(
                    profile,
                    text.as_deref(),
                    false,
                    accounts.or(loaded.as_ref()),
                )? {
                    continue;
                }
            }
            matched.push(profile);
        }
        match matched.as_slice() {
            [] => Ok(None),
            [only] => Ok(Some(only.id.clone())),
            // 同一 ChatGPT 账号可同时来自 Desktop 和 OAuth。只在通过实时校验的候选中认领显式激活项。
            many if many.iter().all(|p| p.kind == CodexProfileKind::Official) => Ok(self
                .active_profile_state()?
                .filter(|id| many.iter().any(|p| &p.id == id))),
            _ => Ok(None),
        }
    }

    fn codex_auth_matches(
        &self,
        profile: &StoredCodexProfile,
        current: Option<&str>,
        allow_initial: bool,
        accounts: Option<&HashMap<String, StoredAccount>>,
    ) -> AppResult<bool> {
        let source = profile
            .payload
            .effective_auth_source(profile.kind, profile.account_id.as_deref());
        match source {
            Some(AuthSource::Desktop) => {
                let Some(saved) = profile
                    .payload
                    .raw_auth
                    .as_deref()
                    .and_then(parse_external_auth_json)
                else {
                    // 首次认领尚无认证快照。
                    return Ok(allow_initial && profile.payload.raw_auth.is_none());
                };
                Ok(current
                    .and_then(parse_external_auth_json)
                    .is_some_and(|live| {
                        (live.access_token == saved.access_token
                            && saved.account_id == live.account_id
                            && saved.user_identity == live.user_identity)
                            || saved.same_owner(&live)
                    }))
            }
            Some(AuthSource::Oauth) => {
                let Some(live) = current.and_then(parse_external_auth_json) else {
                    return Ok(false);
                };
                let Some(id) = profile.account_id.as_deref() else {
                    return Ok(false);
                };
                let single;
                let account = if let Some(accounts) = accounts {
                    accounts.get(id)
                } else {
                    single = self.database.account(id)?;
                    single.as_ref()
                };
                Ok(account.is_some_and(|account| {
                    account.chatgpt_account_id.as_deref() == Some(live.account_id.as_str())
                        && ((account.user_identity.is_some()
                            && account.user_identity == live.user_identity)
                            || account
                                .auth_json
                                .as_deref()
                                .and_then(parse_external_auth_json)
                                .is_some_and(|saved| {
                                    saved.access_token == live.access_token
                                        && saved.user_identity == live.user_identity
                                }))
                }))
            }
            None => {
                let Some(saved) = normalize_auth_override(profile.payload.raw_auth.as_deref())
                else {
                    return Ok(true);
                };
                if normalize_auth_override(current).as_deref() == Some(saved.as_str()) {
                    return Ok(true);
                }
                Ok(parse_external_auth_json(&saved)
                    .zip(current.and_then(parse_external_auth_json))
                    .is_some_and(|(saved, live)| saved.same_owner(&live)))
            }
        }
    }

    /// 把 live 文档同步进当前激活供应商的快照：无激活供应商或内容无差异时不做任何写库。
    /// 供 get_state（刷新/窗口激活）与 codex_get_profile（打开编辑页）按需调用。
    pub(super) fn sync_active_profile_document(
        &self,
        document: &toml_edit::DocumentMut,
        cold_start: bool,
    ) -> AppResult<sync::SyncOutcome> {
        let Some(active_id) = self.active_profile_state()? else {
            return Ok(sync::SyncOutcome::bare(sync::SyncKind::NoActiveProfile));
        };
        // 按 id 点查，不要全表拉出来再 find：每行 payload 都带着完整 config.toml 文本，
        // 供应商一多这就是同步路径上最贵的一步。已知激活 id 的读取失败必须可见。
        let profile = self.database.codex_profile(&active_id)?;
        let Ok(mut live) = codex_config::capture_from_document(document) else {
            // 文档已解析但抽取不出配置形状：仍属"live 内容无效"守卫，必须带名定位
            return Ok(sync::SyncOutcome::of(
                sync::SyncKind::LiveParseError,
                &profile.name,
            ));
        };
        // 首帧不为归属校验新增 auth.json 读取，留到后续刷新。
        let auth_source = profile
            .payload
            .effective_auth_source(profile.kind, profile.account_id.as_deref());
        if cold_start && (auth_source.is_some() || profile.payload.raw_auth.is_some()) {
            return Ok(sync::SyncOutcome::of(
                sync::SyncKind::Deferred,
                &profile.name,
            ));
        }
        let mismatch = || sync::SyncOutcome::of(sync::SyncKind::OwnershipMismatch, &profile.name);
        if self.database.codex_pending(&active_id)? {
            return Ok(mismatch());
        }
        if !same_provider_identity(&profile.payload, document, false)? {
            if !same_provider_identity(&profile.payload, document, true)? {
                self.database.protect_codex_profile(&active_id)?;
            }
            return Ok(mismatch());
        }
        let desktop_auth = match auth_source {
            Some(AuthSource::Desktop) => self.desktop_auth_snapshot()?,
            _ if auth_source.is_some() || profile.payload.raw_auth.is_some() => {
                read_optional_text(&self.paths.codex_home.join("auth.json"))
            }
            _ => None,
        };
        if !self.codex_auth_matches(&profile, desktop_auth.as_deref(), true, None)? {
            // 缺失或损坏的认证不能证明账号发生了切换。
            if desktop_auth
                .as_deref()
                .and_then(parse_external_auth_json)
                .is_some()
            {
                self.database.protect_codex_profile(&active_id)?;
            }
            return Ok(mismatch());
        }
        live.builtin = profile.payload.builtin.clone();
        live.auth_source = auth_source;
        // 供应商元数据不属于 live 文档，同步时保留。
        live.description = profile.payload.description.clone();
        live.admin_url = profile.payload.admin_url.clone();
        live.show_balance = profile.payload.show_balance;
        live.fetched_models = profile.payload.fetched_models.clone();
        live.fetched_model_efforts = profile.payload.fetched_model_efforts.clone();
        live.fetched_model_defaults = profile.payload.fetched_model_defaults.clone();
        // 使用中模型目录按 live 文件回写。
        live.raw_catalog = self
            .raw_catalog_destination(&profile.payload)
            .and_then(|file| read_optional_text(&file))
            .or_else(|| profile.payload.raw_catalog.clone());
        match auth_source {
            Some(AuthSource::Desktop) => {
                live.raw_auth = profile.payload.raw_auth.clone();
                live.auth_auto_sync = profile.payload.auth_auto_sync;
                if let Some(text) = desktop_auth {
                    self.refresh_desktop_auth_snapshot_from_text(&mut live, text);
                }
            }
            Some(AuthSource::Oauth) => {
                live.raw_auth = None;
                live.auth_auto_sync = None;
            }
            None => {
                live.raw_auth = normalize_auth_override(profile.payload.raw_auth.as_deref());
                live.auth_auto_sync = profile.payload.auth_auto_sync;
            }
        }
        // 快照跟随当前 live 完整文本，保证供应商是完整状态（所见即所得，不掩码密钥）
        live.raw_config = Some(codex_config::without_managed_mcp_servers(
            &document.to_string(),
        )?);
        if live == profile.payload {
            return Ok(sync::SyncOutcome::of(
                sync::SyncKind::Unchanged,
                &profile.name,
            ));
        }
        if let Err(error) = self.database.codex_update_profile(
            &active_id,
            &profile.name,
            &live,
            &now_ms().to_string(),
        ) {
            let _ = self.database.record_event(
                Some(&active_id),
                "sync",
                "failed",
                Some(&error.0),
                &now_ms().to_string(),
            );
            return Ok(sync::SyncOutcome::of(
                sync::SyncKind::WriteFailed,
                &profile.name,
            ));
        }
        Ok(sync::SyncOutcome::of(sync::SyncKind::Wrote, &profile.name))
    }
}

#[cfg(test)]
mod overwrite_tests {
    use super::*;

    #[test]
    fn external_switch_projects_only_a_unique_live_identity() {
        let home = tempfile::tempdir().unwrap();
        let paths = crate::paths::from_home(home.path()).unwrap();
        paths.ensure().unwrap();
        std::fs::create_dir_all(&paths.codex_home).unwrap();
        let path = paths.codex_config();
        let context = AppContext::new(paths).unwrap();
        let first = r#"model = "saved"
model_provider = "custom"
[model_providers.custom]
base_url = "https://a.example/v1"
experimental_bearer_token = "first"
"#;
        let second = first
            .replace("a.example", "b.example")
            .replace("first", "second");
        std::fs::write(&path, first).unwrap();
        let a = context.codex_capture_profile("A").unwrap();
        std::fs::write(&path, &second).unwrap();
        let b = context.codex_capture_profile("B").unwrap();
        context.codex_apply_profile(&a.id).unwrap();
        let saved_a = context.database.codex_profile(&a.id).unwrap().payload;
        let saved_b = context.database.codex_profile(&b.id).unwrap().payload;
        let external = format!(
            "model_reasoning_effort = 'high'\n{}",
            second
                .replace("saved", "live")
                .replace("b.example/v1", "B.example/v1/")
        );
        std::fs::write(&path, &external).unwrap();
        let state = context.get_state().unwrap();
        assert_eq!(state.active_codex_profile_id.as_ref(), Some(&b.id));
        let card = state.codex_profiles.iter().find(|p| p.id == b.id).unwrap();
        assert_eq!(card.model.as_deref(), Some("live"));
        assert_eq!(card.reasoning_effort.as_deref(), Some("high"));
        assert_eq!(
            context.tray_profiles().unwrap()[0].1.active.as_ref(),
            Some(&b.id)
        );
        assert_eq!(
            context.active_profile_state().unwrap().as_ref(),
            Some(&a.id)
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), external);
        assert!(context
            .codex_get_profile(&b.id)
            .unwrap()
            .config_fragment
            .contains("saved"));
        assert_eq!(
            context.database.codex_profile(&b.id).unwrap().payload,
            saved_b
        );
        std::fs::write(&path, external.replace("second", "unknown")).unwrap();
        assert_eq!(context.get_state().unwrap().active_codex_profile_id, None);
        std::fs::write(&path, first.replace("saved", "external")).unwrap();
        assert_eq!(
            context
                .get_state()
                .unwrap()
                .active_codex_profile_id
                .as_ref(),
            Some(&a.id)
        );
        assert_eq!(
            context.database.codex_profile(&a.id).unwrap().payload,
            saved_a
        );
        std::fs::remove_file(&path).unwrap();
        assert_eq!(context.get_state().unwrap().active_codex_profile_id, None);
    }

    #[test]
    fn external_provider_identity_change_does_not_harvest_active_snapshot() {
        let home = tempfile::tempdir().unwrap();
        let paths = crate::paths::from_home(home.path()).unwrap();
        paths.ensure().unwrap();
        std::fs::create_dir_all(&paths.codex_home).unwrap();
        let original = r#"model = "original"
model_provider = "custom"
[model_providers.custom]
base_url = "https://a.example/v1"
experimental_bearer_token = "saved-key"
"#;
        std::fs::write(paths.codex_config(), original).unwrap();
        let context = AppContext::new(paths).unwrap();
        let active = context.codex_capture_profile("A").unwrap();
        context.codex_apply_profile(&active.id).unwrap();
        let saved = context.database.codex_profile(&active.id).unwrap().payload;
        for external in [
            original.replace("https://a.example", "https://b.example"),
            original.replace("saved-key", "foreign-key"),
            original.replace("custom", "foreign"),
            format!("openai_base_url = 'https://other.example'\n{original}"),
            format!("{original}http_headers = {{ Authorization = 'foreign' }}\n"),
            format!("{original}env_key = \"OTHER_TOKEN\"\n"),
        ] {
            let document = codex_config::parse_document(&external).unwrap();
            context
                .sync_active_profile_document(&document, false)
                .unwrap();
            assert_eq!(
                context.database.codex_profile(&active.id).unwrap().payload,
                saved
            );
        }
        let foreign = original
            .replace("saved-key", "foreign-key")
            .replace("original", "foreign-model");
        std::fs::write(context.paths.codex_config(), &foreign).unwrap();
        std::fs::write(
            context.paths.codex_home.join("auth.json"),
            r#"{"OPENAI_API_KEY":"foreign"}"#,
        )
        .unwrap();
        for cold in [true, false] {
            let state = context.read_state(cold).unwrap();
            assert_eq!(state.active_codex_profile_id, None);
            assert_eq!(
                context.active_profile_state().unwrap().as_ref(),
                Some(&active.id)
            );
            assert_eq!(state.codex_profiles[0].model.as_deref(), Some("original"));
        }
        let detail = context.codex_get_profile(&active.id).unwrap();
        assert!(detail.config_fragment.contains("saved-key"));
        let copy = context.codex_duplicate_profile(&active.id).unwrap();
        assert_eq!(
            context.database.codex_profile(&copy.id).unwrap().payload,
            saved
        );
        assert_eq!(
            std::fs::read_to_string(context.paths.codex_config()).unwrap(),
            foreign
        );
        context
            .codex_set_profile_model(&active.id, Some("local-model"), None, None)
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(context.paths.codex_config()).unwrap(),
            foreign
        );
        assert!(context.database.codex_pending(&active.id).unwrap());
        context.codex_apply_profile(&active.id).unwrap();
        assert!(std::fs::read_to_string(context.paths.codex_config())
            .unwrap()
            .contains("saved-key"));
        let document =
            codex_config::parse_document(&original.replace("original", "new-model")).unwrap();
        context
            .sync_active_profile_document(&document, false)
            .unwrap();
        assert_ne!(
            context.database.codex_profile(&active.id).unwrap().payload,
            saved
        );
    }

    #[test]
    fn confirmed_overwrite_applies_codex_target_without_changing_previous_profile() {
        for fail_commit in [false, true] {
            let home = tempfile::tempdir().unwrap();
            let paths = crate::paths::from_home(home.path()).unwrap();
            paths.ensure().unwrap();
            std::fs::create_dir_all(&paths.codex_home).unwrap();
            let path = paths.codex_config();
            std::fs::write(
                &path,
                "model = \"old\"\n[mcp_servers.keep]\ncommand = \"node\"\n",
            )
            .unwrap();
            let context = AppContext::new(paths).unwrap();
            let active = context.codex_capture_profile("A").unwrap();
            context.codex_apply_profile(&active.id).unwrap();
            let target = context.codex_capture_profile("B").unwrap();
            let snapshot = context.database.codex_profile(&active.id).unwrap().payload;
            let mut target_payload = context.database.codex_profile(&target.id).unwrap().payload;
            target_payload.raw_config = Some("model = \"new\"\n".into());
            context
                .database
                .codex_update_profile(&target.id, "B", &target_payload, "2")
                .unwrap();
            std::fs::write(&path, "model = \n").unwrap();
            assert!(matches!(
                context.codex_apply_profile_locked(&target.id, None, false),
                Err(ProfileApplyError::OverwriteRequired { .. })
            ));
            assert_eq!(std::fs::read_to_string(&path).unwrap(), "model = \n");
            assert_eq!(
                context.active_profile_state().unwrap().as_deref(),
                Some(active.id.as_str())
            );
            if fail_commit {
                rusqlite::Connection::open(&context.paths.database).unwrap().execute_batch(
                    "CREATE TRIGGER reject_recovery BEFORE INSERT ON switch_events BEGIN SELECT RAISE(FAIL, 'fixture commit failure'); END;"
                ).unwrap();
            }
            let result = context.codex_apply_profile_locked(&target.id, None, true);
            if fail_commit {
                assert!(result.is_err());
                assert_eq!(std::fs::read_to_string(&path).unwrap(), "model = \n");
                assert_eq!(
                    context.active_profile_state().unwrap().as_deref(),
                    Some(active.id.as_str())
                );
            } else {
                result.unwrap();
                let live =
                    codex_config::parse_document(&std::fs::read_to_string(&path).unwrap()).unwrap();
                assert_eq!(live["model"].as_str(), Some("new"));
                assert!(live.get("mcp_servers").is_none());
                assert_eq!(
                    context.active_profile_state().unwrap().as_deref(),
                    Some(target.id.as_str())
                );
                assert!(context.get_state().unwrap().sync_failures.is_empty());
                context.codex_apply_profile(&active.id).unwrap();
                let live =
                    codex_config::parse_document(&std::fs::read_to_string(&path).unwrap()).unwrap();
                assert_eq!(live["model"].as_str(), Some("old"));
            }
            assert_eq!(
                context.database.codex_profile(&active.id).unwrap().payload,
                snapshot
            );
            assert!(std::fs::read_dir(&context.paths.config_backup)
                .unwrap()
                .filter_map(Result::ok)
                .any(
                    |entry| std::fs::read_to_string(entry.path()).ok().as_deref()
                        == Some("model = \n")
                ));
        }
    }
}
