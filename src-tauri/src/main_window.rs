use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_log::log;
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

use crate::{
    auth::CodexOAuthState,
    error::{app_err, AppResult},
};

pub const STATE_FLAGS: StateFlags = StateFlags::SIZE
    .union(StateFlags::POSITION)
    .union(StateFlags::MAXIMIZED);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Destination {
    Main,
    Settings,
    Accounts,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Phase {
    #[default]
    Starting,
    Ready,
    Destroying,
    TrayOnly,
    Rebuilding,
}

#[derive(Default)]
struct Lifecycle {
    phase: Phase,
    destination: Option<Destination>,
}

#[derive(Default)]
pub struct MainWindow(Mutex<Lifecycle>);

impl Lifecycle {
    fn queue(&mut self, destination: Destination) {
        // 连点「打开主界面」不能盖掉等着交付的设置或账号请求。
        if destination != Destination::Main || self.destination.is_none() {
            self.destination = Some(destination);
        }
    }

    fn finish_destruction(&mut self) -> Option<Phase> {
        if self.phase != Phase::Destroying {
            return None;
        }
        self.phase = if self.destination.is_some() {
            Phase::Rebuilding
        } else {
            Phase::TrayOnly
        };
        Some(self.phase)
    }

    fn finish_startup(&mut self) -> Option<(bool, Option<Destination>)> {
        if !matches!(self.phase, Phase::Starting | Phase::Rebuilding) {
            return None;
        }
        let rebuilding = self.phase == Phase::Rebuilding;
        self.phase = Phase::Ready;
        Some((rebuilding, self.destination.take()))
    }

    fn take_destination(&mut self) -> Option<Destination> {
        if matches!(self.phase, Phase::Starting | Phase::Rebuilding) {
            self.destination.take()
        } else {
            None
        }
    }
}

impl MainWindow {
    pub fn keep_alive(&self) -> bool {
        matches!(
            self.0.lock().unwrap().phase,
            Phase::Destroying | Phase::TrayOnly | Phase::Rebuilding
        )
    }

    pub fn allow_close(&self) {
        let mut state = self.0.lock().unwrap();
        if !matches!(state.phase, Phase::Destroying) {
            state.phase = Phase::Ready;
            state.destination = None;
        }
    }
}

pub fn set_dock_visibility(app: &AppHandle, visible: bool) {
    #[cfg(target_os = "macos")]
    {
        let policy = if visible {
            tauri::ActivationPolicy::Regular
        } else {
            tauri::ActivationPolicy::Accessory
        };
        if let Err(error) = app.set_activation_policy(policy) {
            log::warn!("设置 Dock 可见性失败: {error}");
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, visible);
}

pub fn prepare(window: &WebviewWindow) {
    // macOS 的配置 visible:false 可能仍创建可见窗口，先隐藏，再让前端完成首绘。
    if let Err(error) = window.hide() {
        log::warn!("初始化窗口可见性失败: {error}");
    }
    prepare_icon(window);
    crate::high_refresh::unlock(window);
}

fn prepare_icon(_window: &WebviewWindow) {
    #[cfg(windows)]
    {
        let icon = tauri::image::Image::from_bytes(crate::tray::ICON).expect("窗口图标解码失败");
        if let Err(error) = _window.set_icon(icon) {
            log::warn!("设置窗口图标失败: {error}");
        }
    }
}

pub fn take_destination(app: &AppHandle) -> Option<Destination> {
    app.state::<MainWindow>()
        .0
        .lock()
        .unwrap()
        .take_destination()
}

fn present(app: &AppHandle, destination: Option<Destination>) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return false;
    };
    set_dock_visibility(app, true);
    if let Err(error) = window.show() {
        log::warn!("显示主窗口失败: {error}");
        return false;
    }
    if let Err(error) = window.unminimize().and_then(|()| window.set_focus()) {
        log::warn!("恢复主窗口焦点失败: {error}");
    }
    if let Some(page @ (Destination::Settings | Destination::Accounts)) = destination {
        let _ = window.emit_to("main", "tray-open-page", page);
    }
    true
}

pub fn ready(app: &AppHandle, show: bool) -> bool {
    let completed = app.state::<MainWindow>().0.lock().unwrap().finish_startup();
    let Some((rebuilding, destination)) = completed else {
        return false;
    };
    let destination = destination.or(rebuilding.then_some(Destination::Main));
    let shown = (show || destination.is_some()) && present(app, destination);
    if rebuilding {
        crate::tray::set_lightweight_checked(app, false);
        if shown {
            log::info!("[app.lightweight] outcome=success action=restore");
        }
    }
    shown
}

pub fn open(app: &AppHandle, destination: Destination) {
    let main = app.state::<MainWindow>();
    let mut state = main.0.lock().unwrap();
    match state.phase {
        Phase::Ready => {
            drop(state);
            present(app, Some(destination));
        }
        Phase::TrayOnly => {
            state.queue(destination);
            state.phase = Phase::Rebuilding;
            drop(state);
            rebuild(app);
        }
        Phase::Starting | Phase::Destroying | Phase::Rebuilding => state.queue(destination),
    }
}

fn rebuild(app: &AppHandle) {
    let app = app.clone();
    // WebView2 创建必须从异步任务发起，不能在 Windows 托盘事件回调里同步构建。
    tauri::async_runtime::spawn_blocking(move || {
        let result = (|| -> AppResult<()> {
            let config = app
                .config()
                .app
                .windows
                .iter()
                .find(|config| config.label == "main")
                .ok_or_else(|| app_err!("主窗口配置缺失"))?;
            let window = WebviewWindowBuilder::from_config(&app, config)
                .and_then(|builder| builder.visible(false).focused(false).build())
                .map_err(|error| app_err!("重建主窗口失败: {error}"))?;
            prepare_icon(&window);
            crate::high_refresh::unlock(&window);
            Ok(())
        })();
        if let Err(error) = result {
            app.state::<MainWindow>().0.lock().unwrap().phase = Phase::TrayOnly;
            crate::tray::show_error(&app, &error.to_string());
        }
    });
}

pub fn toggle_lightweight(app: &AppHandle) {
    let main = app.state::<MainWindow>();
    let state = main.0.lock().unwrap();
    let phase = state.phase;
    drop(state);
    crate::tray::set_lightweight_checked(app, matches!(phase, Phase::TrayOnly | Phase::Rebuilding));

    if phase == Phase::TrayOnly {
        open(app, Destination::Main);
    } else if phase == Phase::Ready {
        release(app);
    }
}

fn release(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let main = app.state::<MainWindow>();
    let mut state = main.0.lock().unwrap();
    if !matches!(state.phase, Phase::Ready) {
        return;
    }
    state.phase = Phase::Destroying;
    drop(state);

    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = app.save_window_state(STATE_FLAGS) {
            log::warn!("保存主窗口状态失败: {error}");
        }
        if let Err(error) = window.destroy() {
            let main = app.state::<MainWindow>();
            let mut state = main.0.lock().unwrap();
            state.phase = Phase::Ready;
            let destination = state.destination.take();
            drop(state);
            if let Some(destination) = destination {
                open(&app, destination);
            }
            crate::tray::show_error(&app, &error.to_string());
        }
    });
}

pub fn destroyed(app: &AppHandle) {
    let main = app.state::<MainWindow>();
    let phase = main.0.lock().unwrap().finish_destruction();
    if let Some(phase) = phase {
        // 登录回调的轮询随 WebView 销毁，关闭它占用的监听端口。
        app.state::<CodexOAuthState>().0.cancel_browser_login();
        set_dock_visibility(app, false);
        crate::tray::set_lightweight_checked(app, true);
        log::info!("[app.lightweight] outcome=success action=release");
        if phase == Phase::Rebuilding {
            rebuild(app);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_reopen_preserves_an_explicit_tray_destination() {
        let mut lifecycle = Lifecycle::default();
        lifecycle.queue(Destination::Main);
        assert_eq!(lifecycle.destination, Some(Destination::Main));
        lifecycle.queue(Destination::Settings);
        lifecycle.queue(Destination::Main);
        assert_eq!(lifecycle.destination, Some(Destination::Settings));
        lifecycle.queue(Destination::Accounts);
        assert_eq!(lifecycle.destination, Some(Destination::Accounts));
    }
    #[test]
    fn destroying_the_main_window_only_rebuilds_for_a_queued_open() {
        let mut initial = Lifecycle::default();
        assert_eq!(initial.finish_destruction(), None);

        let mut releasing = Lifecycle {
            phase: Phase::Destroying,
            ..Default::default()
        };
        assert_eq!(releasing.finish_destruction(), Some(Phase::TrayOnly));

        releasing.phase = Phase::Destroying;
        releasing.queue(Destination::Accounts);
        assert_eq!(releasing.finish_destruction(), Some(Phase::Rebuilding));
        assert_eq!(releasing.destination, Some(Destination::Accounts));
    }

    #[test]
    fn reading_the_destination_keeps_a_rebuilding_window_closed_to_reopen_requests() {
        let mut lifecycle = Lifecycle {
            phase: Phase::Rebuilding,
            destination: Some(Destination::Settings),
        };

        assert_eq!(lifecycle.take_destination(), Some(Destination::Settings));
        assert_eq!(lifecycle.phase, Phase::Rebuilding);
        lifecycle.queue(Destination::Accounts);
        lifecycle.queue(Destination::Main);

        assert_eq!(
            lifecycle.finish_startup(),
            Some((true, Some(Destination::Accounts)))
        );
        assert_eq!(lifecycle.phase, Phase::Ready);
        assert_eq!(lifecycle.finish_startup(), None);
    }

    /// 固定种子的随机调用序列逐步对照期望值模型：从全部 20 个初始状态出发，
    /// 每一步后相位、排队目标与 keep_alive 都必须与模型一致。
    #[test]
    fn random_operation_sequences_follow_the_lifecycle_model() {
        /// splitmix64：固定种子，失败可复现。
        struct Rng(u64);
        impl Rng {
            fn next(&mut self) -> u64 {
                self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
                let mut z = self.0;
                z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
                z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
                z ^ (z >> 31)
            }
        }

        const OPERATIONS: [&str; 5] = [
            "queue",
            "finish_startup",
            "take_destination",
            "finish_destruction",
            "allow_close",
        ];
        const PHASES: [Phase; 5] = [
            Phase::Starting,
            Phase::Ready,
            Phase::Destroying,
            Phase::TrayOnly,
            Phase::Rebuilding,
        ];
        const QUEUED: [Option<Destination>; 4] = [
            None,
            Some(Destination::Main),
            Some(Destination::Settings),
            Some(Destination::Accounts),
        ];
        let destinations = [
            Destination::Main,
            Destination::Settings,
            Destination::Accounts,
        ];
        let mut rng = Rng(0x5EED_C0DE);
        let mut seen = [false; OPERATIONS.len() * PHASES.len()];
        for phase in PHASES {
            for queued in QUEUED {
                for _ in 0..25 {
                    let window = MainWindow(Mutex::new(Lifecycle {
                        phase,
                        destination: queued,
                    }));
                    let (mut expected_phase, mut expected) = (phase, queued);
                    let mut log = Vec::new();
                    for _ in 0..40 {
                        let operation = (rng.next() % OPERATIONS.len() as u64) as usize;
                        let destination = destinations[(rng.next() % 3) as usize];
                        log.push((OPERATIONS[operation], destination));
                        seen[operation * PHASES.len() + expected_phase as usize] = true;
                        if operation == 4 {
                            window.allow_close();
                            if expected_phase != Phase::Destroying {
                                expected_phase = Phase::Ready;
                                expected = None;
                            }
                        } else {
                            let mut lifecycle = window.0.lock().unwrap();
                            match operation {
                                0 => {
                                    lifecycle.queue(destination);
                                    if destination != Destination::Main || expected.is_none() {
                                        expected = Some(destination);
                                    }
                                }
                                1 => {
                                    let completes = matches!(
                                        expected_phase,
                                        Phase::Starting | Phase::Rebuilding
                                    );
                                    let model = completes.then(|| {
                                        (expected_phase == Phase::Rebuilding, expected.take())
                                    });
                                    assert_eq!(lifecycle.finish_startup(), model, "{log:?}");
                                    if completes {
                                        expected_phase = Phase::Ready;
                                    }
                                }
                                2 => {
                                    let model = if matches!(
                                        expected_phase,
                                        Phase::Starting | Phase::Rebuilding
                                    ) {
                                        expected.take()
                                    } else {
                                        None
                                    };
                                    assert_eq!(lifecycle.take_destination(), model, "{log:?}");
                                }
                                _ => {
                                    let model = (expected_phase == Phase::Destroying).then(|| {
                                        if expected.is_some() {
                                            Phase::Rebuilding
                                        } else {
                                            Phase::TrayOnly
                                        }
                                    });
                                    assert_eq!(lifecycle.finish_destruction(), model, "{log:?}");
                                    if let Some(phase) = model {
                                        expected_phase = phase;
                                    }
                                }
                            }
                        }
                        assert_eq!(
                            window.keep_alive(),
                            matches!(
                                expected_phase,
                                Phase::Destroying | Phase::TrayOnly | Phase::Rebuilding
                            ),
                            "{log:?}"
                        );
                        let lifecycle = window.0.lock().unwrap();
                        assert_eq!(
                            (lifecycle.phase, lifecycle.destination),
                            (expected_phase, expected),
                            "{log:?}"
                        );
                    }
                }
            }
        }
        assert!(
            seen.iter().all(|&hit| hit),
            "随机序列未覆盖全部 (操作, 相位) 组合: {seen:?}"
        );
    }
}
