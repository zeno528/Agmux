use super::{
    app_err, atomic_write,
    connections::{self, ChatgptUsageResponse},
    AppContext, AppResult, AsyncMutex, AuthSource, Mutex,
};
use crate::auth::codex_oauth::CodexOAuthManager;
use chrono::{DateTime, Local, Timelike};
use serde::{Deserialize, Serialize};
use tauri_plugin_log::log;

#[derive(Debug, Default)]
pub(super) struct Scheduler {
    plans: Mutex<Option<Vec<Plan>>>,
    // 手动与自动请求共享发送锁，网络等待期间不占用配置锁。
    sending: AsyncMutex<()>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "lowercase")]
pub enum Schedule {
    Daily { start: u16 },
    Smart { start: u16, end: u16 },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Plan {
    source: AuthSource,
    account_id: String,
    schedule: Schedule,
    last_attempt: Option<i64>,
    last_success: Option<i64>,
    // 只在观察到实际用量后记录窗口，防止空窗口的滚动 reset_at 反复触发。
    active_reset: Option<i64>,
    next_check: i64,
    failures: u8,
    paused: bool,
}

fn minute(now: DateTime<Local>) -> u16 {
    (now.hour() * 60 + now.minute()) as u16
}

impl Schedule {
    fn valid(&self) -> bool {
        match *self {
            Self::Daily { start } => start < 1440,
            Self::Smart { start, end } => start < 1440 && end < 1440 && start != end,
        }
    }

    fn includes(&self, time: u16) -> bool {
        match *self {
            Self::Daily { start } => time == start,
            Self::Smart { start, end } if start < end => (start..end).contains(&time),
            Self::Smart { start, end } => time >= start || time < end,
        }
    }
}

impl Plan {
    fn due(&self, now: DateTime<Local>) -> bool {
        !self.paused
            && self.next_check <= now.timestamp()
            && self.schedule.includes(minute(now))
            && !(matches!(self.schedule, Schedule::Daily { .. })
                && self
                    .last_attempt
                    .and_then(|t| DateTime::from_timestamp(t, 0))
                    .is_some_and(|t| t.with_timezone(&Local).date_naive() == now.date_naive()))
    }

    // 仅用于面板显示。按本地日历计算，跨午夜时将时段外的检查推至下一个开始时间。
    fn estimated_check(&self, now: DateTime<Local>) -> i64 {
        let earliest = DateTime::from_timestamp(self.next_check, 0)
            .map(|t| t.with_timezone(&Local))
            .unwrap_or(now)
            .max(now);
        if self.due(earliest) {
            return earliest.timestamp();
        }
        let start = match self.schedule {
            Schedule::Daily { start } | Schedule::Smart { start, .. } => start,
        };
        let day = earliest.date_naive() + chrono::Days::new(u64::from(minute(earliest) >= start));
        day.and_hms_opt(u32::from(start / 60), u32::from(start % 60), 0)
            .and_then(|t| t.and_local_timezone(Local).earliest())
            .map_or(0, |t| t.timestamp())
    }

    fn observe(&mut self, report: &ChatgptUsageResponse, now: i64) -> bool {
        self.failures = 0;
        self.paused = false;
        self.next_check = now + 900;
        let Some(limits) = &report.rate_limit else {
            return false;
        };
        let windows = [
            limits.primary_window.as_ref(),
            limits.secondary_window.as_ref(),
        ];
        let window = |duration| {
            windows.iter().flatten().find_map(|w| {
                let used = w.used_percent?;
                let reset = connections::chatgpt_reset_timestamp(w.reset_at)? / 1000;
                (w.limit_window_seconds == Some(duration)
                    && (0.0..=100.0).contains(&used)
                    && reset > now)
                    .then_some((used, reset))
            })
        };
        let (Some((used, reset)), Some((weekly, week_reset))) = (window(18000), window(604800))
        else {
            return false;
        };
        if weekly >= 100.0 {
            self.next_check = week_reset;
            return false;
        }
        if used > 0.0 {
            self.active_reset = Some(reset);
            self.next_check = reset.min(now + if reset - now <= 900 { 300 } else { 900 });
            return false;
        }
        // 预热可能尚未反映到额度接口。确认用量由正变零且窗口改变，才允许提前再次执行。
        let reset_confirmed = self
            .active_reset
            .is_some_and(|old| old <= now || reset > old + 60);
        if self.active_reset.is_some() && !reset_confirmed {
            return false;
        }
        self.last_attempt.is_none_or(|t| {
            let eligible = t + if reset_confirmed { 300 } else { 18000 };
            if eligible > now {
                self.next_check = self.next_check.min(eligible);
            }
            now >= eligible
        })
    }

    fn reserve(&mut self, now: i64) {
        self.last_attempt = Some(now);
        self.active_reset = None;
        self.next_check = now + 60;
    }
}

impl AppContext {
    // 首次后台检查或打开设置时加载；空闲轮询只读内存。先原子落盘，再替换缓存。
    fn plans<T>(&self, f: impl FnOnce(&mut Vec<Plan>) -> T) -> AppResult<T> {
        let mut guard = self
            .warmups
            .plans
            .lock()
            .map_err(|_| app_err!("预热配置锁不可用"))?;
        let path = self.paths.root.join("warmup.json");
        if guard.is_none() {
            *guard = Some(match std::fs::read(&path) {
                Ok(bytes) => {
                    let plans: Vec<Plan> =
                        serde_json::from_slice(&bytes).map_err(|_| app_err!("预热配置无效"))?;
                    if plans
                        .iter()
                        .any(|p| !p.schedule.valid() || p.account_id.is_empty())
                    {
                        return Err(app_err!("预热配置无效"));
                    }
                    plans
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => vec![],
                Err(e) => return Err(app_err!("读取预热配置失败: {e}")),
            });
        }
        let stored = guard.as_mut().unwrap();
        let mut updated = stored.clone();
        let result = f(&mut updated);
        if updated != *stored {
            atomic_write(
                &path,
                &serde_json::to_vec(&updated).map_err(|e| app_err!("{e}"))?,
            )?;
            *stored = updated;
        }
        Ok(result)
    }

    pub fn warmup_plan(&self, source: AuthSource, id: &str) -> AppResult<Option<Plan>> {
        let mut plan = self.saved_warmup_plan(source, id)?;
        if let Some(p) = &mut plan {
            p.next_check = p.estimated_check(Local::now());
        }
        Ok(plan)
    }

    fn saved_warmup_plan(&self, source: AuthSource, id: &str) -> AppResult<Option<Plan>> {
        self.plans(|plans| {
            plans
                .iter()
                .find(|p| p.source == source && p.account_id == id)
                .cloned()
        })
    }

    pub fn set_warmup_plan(
        &self,
        source: AuthSource,
        id: &str,
        schedule: Option<Schedule>,
    ) -> AppResult<()> {
        if id.is_empty() || schedule.as_ref().is_some_and(|s| !s.valid()) {
            return Err(app_err!("无效的预热时间或账号"));
        }
        self.plans(|plans| {
            let index = plans
                .iter()
                .position(|p| p.source == source && p.account_id == id);
            let old = index.map(|i| plans.remove(i));
            if let Some(schedule) = schedule {
                plans.push(Plan {
                    source,
                    account_id: id.into(),
                    schedule,
                    last_attempt: old.as_ref().and_then(|p| p.last_attempt),
                    last_success: old.as_ref().and_then(|p| p.last_success),
                    active_reset: old.and_then(|p| p.active_reset),
                    next_check: 0,
                    failures: 0,
                    paused: false,
                });
            }
        })
    }

    // 账号页刚查到的用量可以推迟下一次轮询，但只有调度器能触发自动预热。
    pub(super) fn observe_warmup_quota(
        &self,
        source: AuthSource,
        id: &str,
        report: &ChatgptUsageResponse,
    ) {
        let now = Local::now();
        if let Err(error) = self.plans(|plans| {
            if let Some(p) = plans
                .iter_mut()
                .find(|p| p.source == source && p.account_id == id)
            {
                p.paused = false;
                if matches!(p.schedule, Schedule::Daily { .. }) || !p.schedule.includes(minute(now))
                {
                    p.next_check = 0;
                } else if p.observe(report, now.timestamp()) {
                    p.next_check = now.timestamp();
                }
            }
        }) {
            log::warn!("[warmup.observe] {error}");
        }
    }

    pub async fn manual_warmup(
        &self,
        source: AuthSource,
        id: &str,
        oauth: &CodexOAuthManager,
    ) -> AppResult<()> {
        let _guard = self.warmups.sending.lock().await;
        let now = Local::now().timestamp();
        self.plans(|plans| {
            if let Some(p) = plans
                .iter_mut()
                .find(|p| p.source == source && p.account_id == id)
            {
                p.reserve(now)
            }
        })?;
        self.finish_warmup(source, id, now, oauth).await
    }

    async fn finish_warmup(
        &self,
        source: AuthSource,
        id: &str,
        now: i64,
        oauth: &CodexOAuthManager,
    ) -> AppResult<()> {
        let result = self.warmup_auth_account(source, id, oauth).await;
        self.plans(|plans| {
            if let Some(p) = plans
                .iter_mut()
                .find(|p| p.source == source && p.account_id == id && p.last_attempt == Some(now))
            {
                if result.is_ok() {
                    p.last_success = Some(now);
                    p.failures = 0;
                    p.paused = false;
                } else {
                    p.failures = 1;
                    p.next_check = now + 300;
                }
            }
        })?;
        result
    }

    pub async fn check_warmups(&self, oauth: &CodexOAuthManager) -> AppResult<()> {
        let now = Local::now();
        let due = self.plans(|plans| {
            plans
                .iter()
                .filter(|p| p.due(now))
                .cloned()
                .collect::<Vec<_>>()
        })?;
        for plan in due {
            if !plan.due(Local::now())
                || self
                    .saved_warmup_plan(plan.source, &plan.account_id)?
                    .as_ref()
                    != Some(&plan)
            {
                continue;
            }
            let id = &plan.account_id;
            let source = plan.source;
            let credentials = self.auth_account_credentials(source, Some(id), oauth).await;
            let auth_failed = credentials.is_err();
            let quota = async {
                let (token, workspace, context) = credentials?;
                let (client, proxy) = connections::http_client().await?;
                connections::query_usage(
                    &client,
                    proxy.as_deref(),
                    &token,
                    workspace.as_deref(),
                    &context,
                )
                .await
            }
            .await;
            let _guard = self.warmups.sending.lock().await;
            let now = Local::now().timestamp();
            let send = self.plans(|plans| {
                // 网络请求期间可能已经停用、删除、改期或手动预热。
                let Some(p) = plans.iter_mut().find(|p| **p == plan) else {
                    return false;
                };
                match quota {
                    Ok(report) => {
                        if p.observe(&report, now) && p.schedule.includes(minute(Local::now())) {
                            p.reserve(now);
                            return true;
                        }
                    }
                    Err(error) => {
                        p.paused = error.0.contains("登录已失效")
                            || error.0.contains("Refresh Token 失效")
                            || (auth_failed
                                && (error.0.contains("不存在")
                                    || error.0.contains("未检测到有效")));
                        p.failures = p.failures.saturating_add(1);
                        p.next_check = now + (300_i64 << (p.failures - 1).min(4)).min(3600);
                        log::warn!("[warmup.schedule] quota unavailable paused={}", p.paused);
                    }
                }
                false
            })?;
            if send && self.finish_warmup(source, id, now, oauth).await.is_err() {
                log::warn!("[warmup.schedule] request failed");
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn report(used: f64, reset: i64, weekly: f64) -> ChatgptUsageResponse {
        serde_json::from_value(json!({"rate_limit":{
            "primary_window":{"used_percent":used,"limit_window_seconds":18000,"reset_at":reset},
            "secondary_window":{"used_percent":weekly,"limit_window_seconds":604800,"reset_at":600000}
        }})).unwrap()
    }

    fn context() -> (tempfile::TempDir, AppContext) {
        let home = tempfile::tempdir().unwrap();
        let paths = crate::paths::from_home(home.path()).unwrap();
        paths.ensure().unwrap();
        (home, AppContext::new(paths).unwrap())
    }

    #[test]
    fn local_hours_and_invalid_schedules() {
        let night = Schedule::Smart {
            start: 1380,
            end: 420,
        };
        assert!(night.includes(1380) && night.includes(0) && night.includes(419));
        assert!(!night.includes(420) && !night.includes(1379));
        let day = Schedule::Smart {
            start: 420,
            end: 1380,
        };
        assert!(day.includes(420) && !day.includes(1380));
        assert!(!Schedule::Daily { start: 1440 }.valid());
        assert!(!Schedule::Smart {
            start: 100,
            end: 100
        }
        .valid());
    }

    #[test]
    fn persist_attempt_before_send_and_isolate_account_sources() {
        let (_home, ctx) = context();
        let now = Local::now().with_hour(12).unwrap();
        let daily = Schedule::Daily { start: minute(now) };
        for source in [AuthSource::Desktop, AuthSource::Oauth] {
            ctx.set_warmup_plan(source, "a", Some(daily.clone()))
                .unwrap();
        }
        ctx.plans(|plans| plans[0].reserve(now.timestamp() - 360))
            .unwrap();
        let reopened = AppContext::new(ctx.paths.clone()).unwrap();
        let read = |source| reopened.saved_warmup_plan(source, "a").unwrap().unwrap();
        assert!(!read(AuthSource::Desktop).due(now));
        assert!(read(AuthSource::Oauth).due(now));
        reopened
            .set_warmup_plan(AuthSource::Oauth, "a", None)
            .unwrap();
        assert!(reopened
            .warmup_plan(AuthSource::Oauth, "a")
            .unwrap()
            .is_none());
        assert!(read(AuthSource::Desktop).last_attempt.is_some());
    }

    #[test]
    fn smart_checks_raw_usage_weekly_limit_and_unexpected_resets() {
        let (_home, ctx) = context();
        ctx.set_warmup_plan(
            AuthSource::Oauth,
            "a",
            Some(Schedule::Smart {
                start: 0,
                end: 1439,
            }),
        )
        .unwrap();
        let mut p = ctx.warmup_plan(AuthSource::Oauth, "a").unwrap().unwrap();
        let empty = report(0.0, 18100, 20.0);
        assert!(p.observe(&empty, 100));
        p.reserve(100);
        assert!(!p.observe(&report(0.0, 19100, 20.0), 1100));
        assert!(!p.observe(&report(0.1, 18100, 20.0), 1200));
        assert_eq!(p.next_check, 2100);
        assert!(!p.observe(&empty, 1300));
        assert!(p.observe(&report(0.0, 20100, 20.0), 2100));
        p.reserve(2100);
        assert!(!p.observe(&report(12.0, 20100, 20.0), 19500));
        assert_eq!(p.next_check, 19800);
        assert!(!p.observe(&report(12.0, 20100, 20.0), 20010));
        assert_eq!(p.next_check, 20100);
        assert!(!p.observe(&report(0.0, 38100, 100.0), 20100));
        assert_eq!(p.next_check, 600000);
        assert!(!p.observe(&empty, 20100));
        assert!(p.observe(&report(0.0, 38100, 20.0), 20100));
        let mut partial = report(0.0, 38100, 20.0);
        partial.rate_limit.as_mut().unwrap().primary_window = None;
        assert!(!p.observe(&partial, 20100));
    }

    #[tokio::test]
    async fn missing_account_pauses_until_foreground_quota_recovers() {
        let (_home, ctx) = context();
        let oauth = CodexOAuthManager::new(ctx.database.clone());
        let start = minute(Local::now());
        ctx.set_warmup_plan(
            AuthSource::Oauth,
            "missing",
            Some(Schedule::Smart {
                start,
                end: (start + 60) % 1440,
            }),
        )
        .unwrap();
        ctx.check_warmups(&oauth).await.unwrap();
        let read = || {
            ctx.saved_warmup_plan(AuthSource::Oauth, "missing")
                .unwrap()
                .unwrap()
        };
        assert!(read().paused);
        assert!(read().last_attempt.is_none());
        let now = Local::now().timestamp();
        let mut valid = report(0.5, now + 900, 1.0);
        valid
            .rate_limit
            .as_mut()
            .unwrap()
            .secondary_window
            .as_mut()
            .unwrap()
            .reset_at = Some(now + 604800);
        ctx.observe_warmup_quota(AuthSource::Oauth, "missing", &valid);
        assert!(!read().paused);
        assert!(read().next_check > now);
        let mut plan = read();
        plan.schedule = Schedule::Smart {
            start: 420,
            end: 1380,
        };
        let evening = Local::now().with_hour(23).unwrap();
        plan.next_check = evening.timestamp();
        let next = DateTime::from_timestamp(plan.estimated_check(evening), 0)
            .unwrap()
            .with_timezone(&Local);
        assert_eq!(minute(next), 420);
        assert!(next.date_naive() > evening.date_naive());
    }

    #[test]
    fn invalid_file_is_never_overwritten() {
        let (_home, ctx) = context();
        let path = ctx.paths.root.join("warmup.json");
        std::fs::write(&path, b"{").unwrap();
        assert!(ctx
            .set_warmup_plan(AuthSource::Oauth, "a", Some(Schedule::Daily { start: 0 }))
            .is_err());
        assert_eq!(std::fs::read(path).unwrap(), b"{");
    }
}
