//! 接口使用记录命令（v0.8.2）：列表、记录手工调用、收藏、清空最近使用。

use chrono::Utc;
use tauri::State;

use crate::commands::AppState;
use crate::i18n;
use crate::storage::interface_usage_repo::{
    self, InterfaceCategory, InterfaceUsage, InterfaceUsageEvent,
};

fn usage_error(key: &str, error: impl std::fmt::Display) -> String {
    i18n::ta(key, &[("error", error.to_string())])
}

/// 读取服务器的全部接口使用记录。
#[tauri::command]
pub async fn list_interface_usage(
    state: State<'_, AppState>,
    server_id: String,
) -> Result<Vec<InterfaceUsage>, String> {
    state
        .db
        .with_read(move |conn| interface_usage_repo::list(conn, &server_id))
        .await
        .map_err(|error| usage_error("interface_usage.load_failed", error))
}

/// 记录一次手工调用（成功/失败都算）。
#[tauri::command]
pub async fn record_interface_usage(
    state: State<'_, AppState>,
    server_id: String,
    category: InterfaceCategory,
    key: String,
    event: InterfaceUsageEvent,
) -> Result<(), String> {
    let at = Utc::now();
    state
        .db
        .with_write(move |conn| match event {
            InterfaceUsageEvent::Used => {
                interface_usage_repo::record_used(conn, &server_id, category, &key, at)
            }
        })
        .await
        .map_err(|error| usage_error("interface_usage.save_failed", error))
}

/// 收藏/取消收藏。
#[tauri::command]
pub async fn set_interface_pinned(
    state: State<'_, AppState>,
    server_id: String,
    category: InterfaceCategory,
    key: String,
    pinned: bool,
) -> Result<(), String> {
    let at = Utc::now();
    state
        .db
        .with_write(move |conn| {
            interface_usage_repo::set_pinned(conn, &server_id, category, &key, pinned, at)
        })
        .await
        .map_err(|error| usage_error("interface_usage.pin_failed", error))
}

/// 清空最近使用，保留收藏；`server_id = None` 表示所有服务器。
#[tauri::command]
pub async fn clear_interface_usage(
    state: State<'_, AppState>,
    server_id: Option<String>,
) -> Result<u64, String> {
    state
        .db
        .with_write(move |conn| interface_usage_repo::clear(conn, server_id.as_deref()))
        .await
        .map_err(|error| usage_error("interface_usage.clear_failed", error))
}
