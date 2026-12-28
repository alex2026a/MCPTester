//! 设置命令

use tauri::State;

use crate::commands::AppState;
use crate::i18n;
use crate::storage::settings_repo::{self, Settings};

fn settings_error(key: &str, error: impl std::fmt::Display) -> String {
    i18n::ta(key, &[("error", error.to_string())])
}

/// 读取设置（只读；旧库语言由 `resolve_locale` 解析，不写库）
#[tauri::command]
pub async fn get_settings(state: State<'_, AppState>) -> Result<Settings, String> {
    state
        .db
        .with_read_blocking(settings_repo::get_resolved)
        .map_err(|e| settings_error("settings.load_failed", e))
}

/// 更新设置（保留当前 locale；超时/保留等将在下次连接或下次清理时生效）
#[tauri::command]
pub async fn update_settings(
    state: State<'_, AppState>,
    settings: Settings,
) -> Result<Settings, String> {
    let saved = state
        .db
        .with_write_blocking(move |conn| {
            let current = settings_repo::get_resolved(conn)?;
            let mut next = settings;
            next.locale = current.locale;
            next.explorer_recent_limit = next.explorer_recent_limit.min(50);
            next.param_form_layout =
                settings_repo::normalize_param_form_layout(&next.param_form_layout);
            settings_repo::update(conn, &next)?;
            Ok(next)
        })
        .map_err(|e| settings_error("settings.save_failed", e))?;
    Ok(saved)
}

/// 切换界面语言：严格校验并持久化，返回落库后的设置。
#[tauri::command]
pub async fn set_locale(state: State<'_, AppState>, locale: String) -> Result<Settings, String> {
    let parsed = i18n::parse_locale_strict(&locale)
        .ok_or_else(|| i18n::ta("settings.invalid_locale", &[("locale", locale.clone())]))?;
    let saved = state
        .db
        .with_write_blocking(move |conn| {
            let mut settings = settings_repo::get_resolved(conn)?;
            settings.locale = parsed.as_str().to_string();
            settings_repo::update(conn, &settings)?;
            Ok(settings)
        })
        .map_err(|e| settings_error("settings.save_failed", e))?;
    i18n::set_locale(parsed);
    Ok(saved)
}
