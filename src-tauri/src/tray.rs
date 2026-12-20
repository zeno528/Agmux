use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};

use serde::Serialize;
use tauri::{
    image::Image,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_log::log;

use crate::{
    auth::CodexOAuthState,
    error::{app_err, AppResult},
    main_window::{self, Destination},
    services::{sync::ClientId, AppContext, TrayProfiles},
    TrayClickMode,
};

// macOS 菜单栏只接受单色模板图标；Windows 任务栏与托盘都按彩色渲染，用应用图标。
#[cfg(target_os = "macos")]
pub const ICON: &[u8] = include_bytes!("../icons/tray-macos.png");
#[cfg(not(target_os = "macos"))]
pub const ICON: &[u8] = include_bytes!("../icons/128x128.png");

fn tray_icon(lightweight: bool) -> Image<'static> {
    let icon = Image::from_bytes(ICON).expect("托盘图标解码失败");
    if !lightweight {
        return icon;
    }

    // 右下角留出透明隔圈，macOS 模板图标由系统着色。
    let mut rgba = icon.rgba().to_vec();
    let width = icon.width() as usize;
    let center = width as f32 * 0.82;
    let radius = width as f32 * 0.135;
    for (i, pixel) in rgba.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let x = (i % width) as f32 + 0.5 - center;
        let y = (i / width) as f32 + 0.5 - center;
        let distance = x.hypot(y);
        if distance < radius + 0.5 {
            pixel[..3].copy_from_slice(&[0, 184, 135]);
            pixel[3] = (255.0 * (radius + 0.5 - distance).min(1.0)) as u8;
        } else if distance < width as f32 * 0.20 {
            pixel[3] = 0;
        }
    }
    Image::new_owned(rgba, icon.width(), icon.height())
}

struct TrayState {
    language: Mutex<String>,
    refresh: Mutex<()>,
    switching: AtomicBool,
    lightweight: CheckMenuItem<tauri::Wry>,
}

fn localized(language: &str, zh: &'static str, en: &'static str) -> &'static str {
    if language == "en-US" {
        en
    } else {
        zh
    }
}

/// 托盘菜单文案。语言由前端解析后传入（Rust 侧无法得知 "system" 对应哪种系统语言）。
fn tray_labels(
    language: &str,
) -> (
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    &'static str,
) {
    if language == "en-US" {
        (
            "Open main window",
            "Switch provider",
            "Accounts",
            "Settings...",
            "Quit",
        )
    } else {
        ("打开主界面", "切换供应商", "账号", "设置…", "退出")
    }
}

fn tray_menu(
    app: &AppHandle,
    language: &str,
    profiles: &[(ClientId, TrayProfiles); 3],
) -> tauri::Result<Menu<tauri::Wry>> {
    let (show, switch, accounts, settings, quit) = tray_labels(language);
    let show_item = MenuItem::with_id(app, "show", show, true, None::<&str>)?;
    let tray = app.state::<TrayState>();
    let mut switch_menus = Vec::new();
    for (client, profiles) in profiles {
        let active_profile_id = profiles.active.as_deref();
        let label = client.label();
        let client = client.key();
        let profiles = &profiles.items;
        let active = profiles
            .iter()
            .find(|profile| Some(profile.id.as_str()) == active_profile_id);
        let profile_title = active
            .map(|profile| profile.name.replace('&', "&&"))
            .unwrap_or_else(|| switch.to_string());
        let switch_title = format!("{label} · {profile_title}");
        #[cfg(target_os = "macos")]
        let switch_menu = Submenu::with_id_and_native_icon(
            app,
            format!("switch:{client}"),
            switch_title,
            !profiles.is_empty(),
            active.map(|_| tauri::menu::NativeIcon::MenuOnState),
        )?;
        #[cfg(not(target_os = "macos"))]
        let switch_menu = Submenu::with_id(
            app,
            format!("switch:{client}"),
            switch_title,
            !profiles.is_empty(),
        )?;
        for profile in profiles {
            let selected = Some(profile.id.as_str()) == active_profile_id;
            switch_menu.append(&CheckMenuItem::with_id(
                app,
                format!("{client}-profile:{}", profile.id),
                profile.name.replace('&', "&&"),
                true,
                selected,
                None::<&str>,
            )?)?;
        }
        switch_menus.push((switch_menu, active.is_some()));
    }
    let separator_one = PredefinedMenuItem::separator(app)?;
    let separator_two = PredefinedMenuItem::separator(app)?;
    let accounts_item = MenuItem::with_id(app, "accounts", accounts, true, None::<&str>)?;
    let settings_item = MenuItem::with_id(app, "settings", settings, true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", quit, true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &show_item,
            &separator_one,
            &switch_menus[0].0,
            &switch_menus[1].0,
            &switch_menus[2].0,
            &separator_two,
            &accounts_item,
            &settings_item,
            &tray.lightweight,
            &quit_item,
        ],
    )?;
    #[cfg(windows)]
    for (index, (_, active)) in switch_menus.iter().enumerate() {
        if !active {
            continue;
        }
        use tauri::menu::ContextMenu;
        use windows::Win32::UI::WindowsAndMessaging::{
            CheckMenuItem, HMENU, MF_BYPOSITION, MF_CHECKED,
        };

        // Tauri 的 Submenu 没有 checked 属性；直接设置原生菜单的勾选栏，保留文字缩进和子菜单箭头。
        let result = unsafe {
            CheckMenuItem(
                HMENU(menu.hpopupmenu()? as _),
                (2 + index) as u32,
                MF_BYPOSITION.0 | MF_CHECKED.0,
            )
        };
        if result == u32::MAX {
            return Err(std::io::Error::last_os_error().into());
        }
    }
    Ok(menu)
}

pub fn setup(
    app: &AppHandle,
    language: String,
    show_menu_on_left_click: bool,
) -> tauri::Result<()> {
    let lightweight = CheckMenuItem::with_id(
        app,
        "lightweight",
        localized(&language, "轻量模式", "Lightweight mode"),
        true,
        false,
        None::<&str>,
    )?;
    app.manage(TrayState {
        language: Mutex::new(language.clone()),
        refresh: Mutex::new(()),
        switching: AtomicBool::new(false),
        lightweight,
    });
    // 首帧前仍只构建菜单骨架，供应商在前端加载状态后填充。
    let empty = ClientId::ALL.map(|client| (client, TrayProfiles::default()));
    let menu = tray_menu(app, &language, &empty)?;
    let _tray = TrayIconBuilder::with_id("main")
        .tooltip(if cfg!(debug_assertions) {
            "Agmux DEV"
        } else {
            "Agmux"
        })
        .icon(tray_icon(false))
        .icon_as_template(cfg!(target_os = "macos"))
        .menu(&menu)
        .show_menu_on_left_click(show_menu_on_left_click)
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) && !tray
                .app_handle()
                .state::<TrayClickMode>()
                .0
                .load(Ordering::Relaxed)
            {
                main_window::open(tray.app_handle(), Destination::Main);
            }
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => main_window::open(app, Destination::Main),
            "settings" => main_window::open(app, Destination::Settings),
            "accounts" => main_window::open(app, Destination::Accounts),
            "lightweight" => main_window::toggle_lightweight(app),
            "quit" => app.exit(0),
            id => {
                if let Some((client, profile_id)) = id.split_once("-profile:") {
                    if let Some(client) =
                        ClientId::ALL.into_iter().find(|item| item.key() == client)
                    {
                        switch_profile(app, client, profile_id.to_owned());
                    }
                }
            }
        })
        .build(app)?;
    #[cfg(target_os = "macos")]
    _tray.with_inner_tray_icon(|tray| {
        if let Some(item) = tray.ns_status_item() {
            // 换图时先设置原图再缩放，使用系统方形占位避免菜单栏瞬间扩宽。
            const NS_SQUARE_STATUS_ITEM_LENGTH: f64 = -2.0;
            item.setLength(NS_SQUARE_STATUS_ITEM_LENGTH);
        }
    })?;
    Ok(())
}

pub fn refresh(
    app: &AppHandle,
    language: Option<String>,
    active: Option<[Option<String>; 3]>,
) -> AppResult<()> {
    let tray = app.state::<TrayState>();
    let _guard = tray.refresh.lock().unwrap();
    let language = {
        let mut current = tray.language.lock().unwrap();
        if let Some(language) = language {
            *current = language;
        }
        current.clone()
    };
    let context = app.state::<AppContext>();
    let profiles = match active {
        Some(ids) => context.tray_profiles_with_active(ids)?,
        None => context.tray_profiles()?,
    };
    let icon = app
        .tray_by_id("main")
        .ok_or_else(|| app_err!("找不到系统托盘"))?;
    let update = || -> tauri::Result<()> {
        tray.lightweight
            .set_text(localized(&language, "轻量模式", "Lightweight mode"))?;
        let menu = tray_menu(app, &language, &profiles)?;
        icon.set_menu(Some(menu))
    };
    update().map_err(|error| app_err!("更新托盘菜单失败: {error}"))
}

pub fn set_lightweight_checked(app: &AppHandle, checked: bool) {
    if let Err(error) = app.state::<TrayState>().lightweight.set_checked(checked) {
        log::warn!("更新轻量模式菜单状态失败: {error}");
    }
    if let Some(tray) = app.tray_by_id("main") {
        if let Err(error) =
            tray.set_icon_with_as_template(Some(tray_icon(checked)), cfg!(target_os = "macos"))
        {
            log::warn!("更新轻量模式托盘图标失败: {error}");
        }
    }
}

pub fn show_error(app: &AppHandle, message: &str) {
    let language = app.state::<TrayState>().language.lock().unwrap().clone();
    app.dialog()
        .message(message)
        .title(localized(
            &language,
            "Agmux 操作失败",
            "Agmux operation failed",
        ))
        .kind(MessageDialogKind::Error)
        .show(|_| {});
}

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum SwitchFeedback {
    Applied,
    DesktopRestartRequired,
    Error { message: String },
}

fn switch_profile(app: &AppHandle, client: ClientId, profile_id: String) {
    if app
        .state::<TrayState>()
        .switching
        .swap(true, Ordering::AcqRel)
    {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let feedback = apply_profile(&app, client, profile_id).await;
        let app_for_menu = app.clone();
        match tauri::async_runtime::spawn_blocking(move || refresh(&app_for_menu, None, None)).await
        {
            Ok(Ok(())) => {}
            Ok(Err(error)) => log::warn!("切换后更新托盘菜单失败: {error}"),
            Err(error) => log::warn!("切换后更新托盘菜单任务失败: {error}"),
        }
        app.state::<TrayState>()
            .switching
            .store(false, Ordering::Release);
        if let Some(feedback) = feedback {
            report_switch(&app, feedback);
        }
    });
}

async fn apply_profile(app: &AppHandle, client: ClientId, id: String) -> Option<SwitchFeedback> {
    let state = app.state::<AppContext>();
    let select_state = state.inner().clone();
    let select_id = id.clone();
    let selection = tauri::async_runtime::spawn_blocking(move || -> AppResult<_> {
        let should_switch = select_state
            .tray_profiles()?
            .iter()
            .any(|(target, profiles)| {
                *target == client
                    && profiles.active.as_deref() != Some(select_id.as_str())
                    && profiles.items.iter().any(|profile| profile.id == select_id)
            });
        let auto_restart =
            should_switch && client == ClientId::Codex && select_state.settings()?.auto_restart;
        Ok((should_switch, auto_restart))
    })
    .await;

    let auto_restart = match selection {
        Ok(Ok((true, auto_restart))) => auto_restart,
        Ok(Ok((false, _))) => return None,
        Ok(Err(error)) => {
            return Some(SwitchFeedback::Error {
                message: error.to_string(),
            })
        }
        Err(error) => {
            return Some(SwitchFeedback::Error {
                message: error.to_string(),
            })
        }
    };
    let applied = match client {
        ClientId::Codex => {
            crate::commands::codex_apply_profile(id, None, state, app.state::<CodexOAuthState>())
                .await
        }
        ClientId::Claude => {
            let state = state.inner().clone();
            tauri::async_runtime::spawn_blocking(move || state.claude_apply_confirmed(&id, false))
                .await
                .map_err(|error| app_err!("切换 Claude Code 任务失败: {error}").into())
                .and_then(|result| result)
        }
        ClientId::ClaudeDesktop => {
            crate::commands::claude_desktop_apply_profile(id, None, None, None, state).await
        }
    };
    if let Err(error) = applied {
        return Some(SwitchFeedback::Error {
            message: error.to_string(),
        });
    }
    if auto_restart {
        if let Err(error) = crate::commands::restart_codex(app.state::<AppContext>()).await {
            let language = app.state::<TrayState>().language.lock().unwrap().clone();
            let message = localized(
                &language,
                "供应商已切换，但 Codex 重启失败",
                "Provider switched, but Codex failed to restart",
            );
            return Some(SwitchFeedback::Error {
                message: format!("{message} · {error}"),
            });
        }
    }
    Some(match client {
        ClientId::ClaudeDesktop => SwitchFeedback::DesktopRestartRequired,
        _ => SwitchFeedback::Applied,
    })
}

fn report_switch(app: &AppHandle, feedback: SwitchFeedback) {
    let window = app.get_webview_window("main");
    if let Some(window) = &window {
        let _ = window.emit_to("main", "tray-switch-result", &feedback);
    }
    if window.is_some_and(|window| window.is_visible().unwrap_or(false)) {
        return;
    }
    match feedback {
        SwitchFeedback::Error { message } => show_error(app, &message),
        SwitchFeedback::DesktopRestartRequired => {
            let language = app.state::<TrayState>().language.lock().unwrap().clone();
            app.dialog()
                .message(localized(
                    &language,
                    "供应商已切换。请完全退出并重新打开 Claude Desktop 以使配置生效。",
                    "Provider switched. Quit and reopen Claude Desktop to apply the configuration.",
                ))
                .title("Claude Desktop")
                .show(|_| {});
        }
        SwitchFeedback::Applied => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_labels_include_accounts_in_both_languages() {
        assert_eq!(tray_labels("en-US").2, "Accounts");
        assert_eq!(tray_labels("zh-CN").2, "账号");
    }
}
