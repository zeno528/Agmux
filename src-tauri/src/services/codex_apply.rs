use super::codex_profile_config::{is_builtin_placeholder, provider_api_key};
use super::sync;
use super::{
    app_err, atomic_write, auth_source_label, backup_file, codex_config, normalize_auth_override,
    now_ms, parse_external_auth_json, read_optional_text, AppContext, AppResult, AuthSource,
    CodexProfileKind, CodexProfilePayload, Path, PathBuf,
};
use crate::auth::codex_oauth::CodexOAuthManager;
use crate::codex_builtin;
use crate::error::ProfileApplyError;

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
        if auth_source == Some(AuthSource::Desktop) && payload.auth_auto_sync != Some(false) {
            if let Some(text) = self.desktop_auth_snapshot()? {
                let previous = payload
                    .raw_auth
                    .as_deref()
                    .and_then(parse_external_auth_json);
                let use_live = payload.raw_auth.is_none()
                    || previous.is_some_and(|snapshot| {
                        parse_external_auth_json(&text)
                            .is_some_and(|live| live.is_newer_than(&snapshot))
                    });
                if use_live {
                    let previous_auth = payload.raw_auth.replace(text);
                    payload.auth_auto_sync = Some(true);
                    payload.invalidate_models_for_auth_change(previous_auth.as_deref());
                }
            }
        }
        let mut paths = vec![config_path.clone()];
        paths.extend(self.profile_catalog_path(&payload)?);
        if oauth_auth.is_some()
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
        let document = if has_mcp {
            toml_edit::DocumentMut::new()
        } else {
            codex_config::parse_document(&self.read_live_config()?)
                .map_err(|_| app_err!("无法保留现有 MCP 配置"))?
        };
        if let Some(raw) = &payload.raw_config {
            codex_config::parse_document(raw).map_err(|_| app_err!("备份中的 Codex 配置无效"))?;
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

    /// 清除自定义目录后立即恢复：内置档回写模板自带的 models.json；普通档保留 live 文件、仅解除托管。
    pub(super) fn restore_builtin_catalog(&self, payload: &CodexProfilePayload) -> AppResult<()> {
        let Some(kind) = payload.builtin.as_deref() else {
            return Ok(());
        };
        let Some((target, bytes)) = crate::codex_builtin::template(kind)?.catalog else {
            return Ok(());
        };
        self.write_builtin_catalog(target, bytes)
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

    /// 把 live 文档同步进当前激活供应商的快照：无激活供应商或内容无差异时不做任何写库。
    /// 供 get_state（刷新/窗口激活）与 codex_get_profile（打开编辑页）按需调用。
    pub(super) fn sync_active_profile_document(
        &self,
        document: &toml_edit::DocumentMut,
    ) -> AppResult<sync::SyncOutcome> {
        let Some(active_id) = self.active_profile_state()? else {
            return Ok(sync::SyncOutcome::bare(sync::SyncKind::NoActiveProfile));
        };
        // 按 id 点查，不要全表拉出来再 find：每行 payload 都带着完整 config.toml 文本，
        // 供应商一多这就是同步路径上最贵的一步。读不到等同于"没有可同步的对象"。
        let Ok(profile) = self.database.codex_profile(&active_id) else {
            return Ok(sync::SyncOutcome::bare(sync::SyncKind::NoActiveProfile));
        };
        let Ok(mut live) = codex_config::capture_from_document(document) else {
            // 文档已解析但抽取不出配置形状：仍属"live 内容无效"守卫，必须带名定位
            return Ok(sync::SyncOutcome::of(
                sync::SyncKind::LiveParseError,
                &profile.name,
            ));
        };
        let auth_source = profile
            .payload
            .effective_auth_source(profile.kind, profile.account_id.as_deref());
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
            Some(AuthSource::Desktop)
                if profile.payload.auth_auto_sync != Some(false)
                    || profile.payload.raw_auth.is_none() =>
            {
                let live_auth = read_optional_text(&self.paths.codex_home.join("auth.json"));
                if let Some(text) = live_auth {
                    // Codex 正在刷新或外部文件损坏时，不能把不可用内容覆盖掉最后一次有效快照。
                    let parsed = parse_external_auth_json(&text);
                    let snapshot = profile
                        .payload
                        .raw_auth
                        .as_deref()
                        .and_then(parse_external_auth_json);
                    if parsed.as_ref().is_some_and(|auth| {
                        snapshot
                            .as_ref()
                            .is_none_or(|saved| !saved.is_newer_than(auth))
                    }) {
                        live.raw_auth = normalize_auth_override(Some(&text));
                        live.auth_auto_sync = Some(true);
                    } else {
                        live.raw_auth = profile.payload.raw_auth.clone();
                        live.auth_auto_sync = profile.payload.auth_auto_sync;
                    }
                } else {
                    live.raw_auth = None;
                    live.auth_auto_sync = Some(true);
                }
            }
            Some(AuthSource::Desktop) => {
                live.raw_auth = normalize_auth_override(profile.payload.raw_auth.as_deref());
                live.auth_auto_sync = Some(false);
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
        if auth_source == Some(AuthSource::Desktop) {
            live.invalidate_models_for_auth_change(profile.payload.raw_auth.as_deref());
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
