//! 设置仓储（settings 表单行 JSON；见 04 文档第 8 节）

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::i18n::{Locale, parse_locale};

/// 应用设置
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Settings {
    /// 界面语言：en-US / zh-CN。
    ///
    /// P0a 只增加字段，不改变 UI；P0b 起由 `initialize_locale` 决定并持久化。
    #[serde(default = "default_locale")]
    pub locale: String,
    pub request_timeout_secs: u64,
    pub connect_timeout_secs: u64,
    pub history_retention_days: u32,
    pub history_max_rows: u32,
    pub stderr_buffer_lines: usize,
    pub notification_buffer_lines: usize,
    pub auto_reconnect: bool,
    pub auto_refresh_on_list_changed: bool,
    #[serde(default = "default_test_call_retention_days")]
    pub test_call_retention_days: u32,
    #[serde(default = "default_test_call_max_rows")]
    pub test_call_max_rows: u32,
    #[serde(default = "default_test_run_retention_days")]
    pub test_run_retention_days: u32,
    #[serde(default = "default_test_run_max_rows")]
    pub test_run_max_rows: u32,
    #[serde(default = "default_load_run_retention_days")]
    pub load_run_retention_days: u32,
    #[serde(default = "default_load_run_max_rows")]
    pub load_run_max_rows: u32,
    /// 接口页「最近使用」分组条数；0 = 关闭，最大 50。
    #[serde(default = "default_explorer_recent_limit")]
    pub explorer_recent_limit: u32,
    /// 接口页输入参数时是否提示历史值（全局开关，默认开启）。
    #[serde(default = "default_param_history_enabled")]
    pub param_history_enabled: bool,
    /// 接口页参数表单布局：single（单列）/ double（短参数两列并排）。
    #[serde(default = "default_param_form_layout")]
    pub param_form_layout: String,
}

fn default_locale() -> String {
    "en-US".to_string()
}

fn default_test_call_retention_days() -> u32 {
    30
}

fn default_test_call_max_rows() -> u32 {
    5000
}

fn default_test_run_retention_days() -> u32 {
    90
}

fn default_test_run_max_rows() -> u32 {
    100
}

fn default_load_run_retention_days() -> u32 {
    30
}

fn default_load_run_max_rows() -> u32 {
    50
}

fn default_explorer_recent_limit() -> u32 {
    10
}

fn default_param_history_enabled() -> bool {
    true
}

fn default_param_form_layout() -> String {
    "single".to_string()
}

/// 最近使用条数统一限制在 0..=50。
fn clamp_explorer_recent_limit(value: u32) -> u32 {
    value.min(50)
}

/// 参数表单布局只接受 single / double；其他值一律回退 single。
pub(crate) fn normalize_param_form_layout(value: &str) -> String {
    match value {
        "double" => "double".to_string(),
        _ => "single".to_string(),
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            locale: default_locale(),
            request_timeout_secs: 30,
            connect_timeout_secs: 15,
            history_retention_days: 30,
            history_max_rows: 10000,
            stderr_buffer_lines: 2000,
            notification_buffer_lines: 1000,
            auto_reconnect: true,
            auto_refresh_on_list_changed: true,
            test_call_retention_days: default_test_call_retention_days(),
            test_call_max_rows: default_test_call_max_rows(),
            test_run_retention_days: default_test_run_retention_days(),
            test_run_max_rows: default_test_run_max_rows(),
            load_run_retention_days: default_load_run_retention_days(),
            load_run_max_rows: default_load_run_max_rows(),
            explorer_recent_limit: default_explorer_recent_limit(),
            param_history_enabled: default_param_history_enabled(),
            param_form_layout: default_param_form_layout(),
        }
    }
}

/// 原始 settings JSON（无行时 None）；用于区分“无 locale 字段”与“显式 en-US”。
pub fn read_settings_json(conn: &Connection) -> anyhow::Result<Option<String>> {
    conn.query_row("SELECT json FROM settings WHERE id = 1", [], |row| {
        row.get(0)
    })
    .optional()
    .map_err(Into::into)
}

fn has_user_data(conn: &Connection) -> anyhow::Result<bool> {
    let exists: i64 = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM servers)
             OR EXISTS(SELECT 1 FROM call_records)
             OR EXISTS(SELECT 1 FROM test_suites)
             OR EXISTS(SELECT 1 FROM test_runs)
             OR EXISTS(SELECT 1 FROM load_runs)
             OR EXISTS(SELECT 1 FROM interface_usage)",
        [],
        |row| row.get(0),
    )?;
    Ok(exists != 0)
}

/// 纯读旧库保护：
/// - 显式 locale 优先；
/// - 有 settings 行但无 locale → ZhCn；
/// - 无 settings 行时，已有数据 → ZhCn；纯新库 → EnUs。
pub fn resolve_locale(conn: &Connection) -> anyhow::Result<Locale> {
    let Some(json) = read_settings_json(conn)? else {
        return Ok(if has_user_data(conn)? {
            Locale::ZhCn
        } else {
            Locale::EnUs
        });
    };
    let value: serde_json::Value = match serde_json::from_str(&json) {
        Ok(value) => value,
        Err(_) => return Ok(Locale::EnUs),
    };
    if let Some(locale) = value.get("locale").and_then(serde_json::Value::as_str) {
        return Ok(parse_locale(locale));
    }
    Ok(Locale::ZhCn)
}

/// 读取并解析为最终生效设置（纯读，不写库）。
pub fn get_resolved(conn: &Connection) -> anyhow::Result<Settings> {
    let mut settings = get(conn)?;
    settings.locale = resolve_locale(conn)?.as_str().to_string();
    Ok(settings)
}

/// 启动期自动写入口：确定语言并按需写回 settings；读-改-写保留其他字段。
///
/// 每次启动都会执行，但已有正确 locale 时不写；`set_locale`/`update_settings`
/// 仍可写 settings。
pub fn initialize_locale(conn: &mut Connection) -> anyhow::Result<Locale> {
    let locale = resolve_locale(conn)?;
    let raw = read_settings_json(conn)?;
    let invalid_json = raw
        .as_deref()
        .is_some_and(|json| serde_json::from_str::<Settings>(json).is_err());
    let mut settings = get(conn)?;
    let need_write = raw.is_none() || invalid_json || settings.locale != locale.as_str();
    if need_write {
        settings.locale = locale.as_str().to_string();
        update(conn, &settings)?;
    }
    Ok(locale)
}

/// 读取设置（缺省返回默认值；locale 默认 en-US，旧库判定由 `resolve_locale` 负责）
pub fn get(conn: &Connection) -> anyhow::Result<Settings> {
    let mut settings = match read_settings_json(conn)? {
        Some(json) => serde_json::from_str(&json).unwrap_or_default(),
        None => Settings::default(),
    };
    settings.explorer_recent_limit = clamp_explorer_recent_limit(settings.explorer_recent_limit);
    settings.param_form_layout = normalize_param_form_layout(&settings.param_form_layout);
    Ok(settings)
}

/// 写入设置
pub fn update(conn: &Connection, settings: &Settings) -> anyhow::Result<()> {
    let mut settings = settings.clone();
    settings.explorer_recent_limit = clamp_explorer_recent_limit(settings.explorer_recent_limit);
    settings.param_form_layout = normalize_param_form_layout(&settings.param_form_layout);
    let json = serde_json::to_string(&settings)?;
    conn.execute(
        "INSERT INTO settings (id, json) VALUES (1, ?1)
         ON CONFLICT(id) DO UPDATE SET json = excluded.json",
        [json],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_conn() -> (tempfile::TempDir, rusqlite::Connection) {
        let dir = tempfile::tempdir().expect("临时目录创建失败");
        let mut conn = rusqlite::Connection::open(dir.path().join("test.db")).expect("打开失败");
        crate::storage::migrations::run(&mut conn).expect("迁移失败");
        (dir, conn)
    }

    fn insert_server(conn: &Connection) {
        conn.execute(
            "INSERT INTO servers (id, name, transport, config_json, created_at, updated_at)
             VALUES ('s1', 'S', 'stdio', '{}', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        )
        .expect("插入服务器失败");
    }

    #[test]
    fn settings_roundtrip_and_defaults() {
        let (_dir, conn) = temp_conn();
        let defaults = get(&conn).expect("读取失败");
        assert_eq!(defaults.request_timeout_secs, 30);
        assert_eq!(defaults.locale, "en-US");
        assert_eq!(defaults.explorer_recent_limit, 10);
        assert!(defaults.param_history_enabled);
        assert_eq!(defaults.param_form_layout, "single");

        let custom = Settings {
            request_timeout_secs: 5,
            history_retention_days: 7,
            ..Default::default()
        };
        update(&conn, &custom).expect("写入失败");
        let loaded = get(&conn).expect("读取失败");
        assert_eq!(loaded.request_timeout_secs, 5);
        assert_eq!(loaded.history_retention_days, 7);
    }

    #[test]
    fn old_settings_json_keeps_values_and_defaults_new_fields() {
        let (_dir, conn) = temp_conn();
        // v0.2.0 及更早的 settings JSON（不含测试保留字段/ locale）
        conn.execute(
            "INSERT INTO settings (id, json) VALUES (1, ?1)",
            [r#"{"request_timeout_secs":9,"connect_timeout_secs":3,"history_retention_days":5,"history_max_rows":77,"stderr_buffer_lines":100,"notification_buffer_lines":50,"auto_reconnect":false,"auto_refresh_on_list_changed":false}"#],
        )
        .expect("写入失败");

        let loaded = get(&conn).expect("读取失败");
        assert_eq!(loaded.request_timeout_secs, 9);
        assert_eq!(loaded.history_retention_days, 5);
        assert!(!loaded.auto_reconnect);
        assert_eq!(loaded.test_call_retention_days, 30);
        assert_eq!(loaded.test_run_max_rows, 100);
        assert_eq!(loaded.load_run_retention_days, 30);
        assert_eq!(loaded.load_run_max_rows, 50);
        assert_eq!(loaded.explorer_recent_limit, 10);
        assert!(loaded.param_history_enabled);
        assert_eq!(loaded.param_form_layout, "single");
        // get 的 serde default 是 en-US；旧库判定由 resolve_locale 负责。
        assert_eq!(loaded.locale, "en-US");
    }

    #[test]
    fn recent_limit_is_clamped_on_read_and_write() {
        let (_dir, conn) = temp_conn();
        let raw = serde_json::to_string(&Settings {
            explorer_recent_limit: 51,
            ..Default::default()
        })
        .expect("序列化失败");
        conn.execute("INSERT INTO settings (id, json) VALUES (1, ?1)", [raw])
            .expect("写入失败");
        assert_eq!(get(&conn).expect("读取失败").explorer_recent_limit, 50);

        update(
            &conn,
            &Settings {
                explorer_recent_limit: 99,
                ..Default::default()
            },
        )
        .expect("写入失败");
        let stored: String = conn
            .query_row("SELECT json FROM settings WHERE id = 1", [], |row| {
                row.get(0)
            })
            .expect("读取失败");
        let parsed: Settings = serde_json::from_str(&stored).expect("解析失败");
        assert_eq!(parsed.explorer_recent_limit, 50);
    }

    #[test]
    fn param_form_layout_normalizes_invalid_values() {
        let (_dir, conn) = temp_conn();
        let custom = Settings {
            param_form_layout: "double".to_string(),
            ..Default::default()
        };
        update(&conn, &custom).expect("写入失败");
        assert_eq!(get(&conn).expect("读取失败").param_form_layout, "double");

        // 非法值写入时回退 single
        let invalid = Settings {
            param_form_layout: "triple".to_string(),
            ..Default::default()
        };
        update(&conn, &invalid).expect("写入失败");
        let stored: String = conn
            .query_row("SELECT json FROM settings WHERE id = 1", [], |row| {
                row.get(0)
            })
            .expect("读取失败");
        let parsed: Settings = serde_json::from_str(&stored).expect("解析失败");
        assert_eq!(parsed.param_form_layout, "single");

        // 手工改库为非法值时读取也回退 single
        let raw = serde_json::json!({"param_form_layout": "weird"}).to_string();
        conn.execute(
            "INSERT INTO settings (id, json) VALUES (1, ?1)
             ON CONFLICT(id) DO UPDATE SET json = excluded.json",
            [raw],
        )
        .expect("写入失败");
        assert_eq!(get(&conn).expect("读取失败").param_form_layout, "single");
    }

    #[test]
    fn initialize_fresh_db_is_en_and_writes_row() {
        let (_dir, mut conn) = temp_conn();
        assert_eq!(
            initialize_locale(&mut conn).expect("初始化失败"),
            Locale::EnUs
        );
        assert!(read_settings_json(&conn).expect("读取失败").is_some());
        assert_eq!(get(&conn).expect("读取失败").locale, "en-US");
    }

    #[test]
    fn initialize_new_db_after_server_stays_en() {
        let (_dir, mut conn) = temp_conn();
        assert_eq!(
            initialize_locale(&mut conn).expect("初始化失败"),
            Locale::EnUs
        );
        insert_server(&conn);
        assert_eq!(
            initialize_locale(&mut conn).expect("初始化失败"),
            Locale::EnUs
        );
        assert_eq!(get(&conn).expect("读取失败").locale, "en-US");
    }

    #[test]
    fn initialize_legacy_data_without_settings_is_zh() {
        let (_dir, mut conn) = temp_conn();
        insert_server(&conn);
        assert_eq!(
            initialize_locale(&mut conn).expect("初始化失败"),
            Locale::ZhCn
        );
        assert_eq!(get(&conn).expect("读取失败").locale, "zh-CN");
    }

    #[test]
    fn initialize_legacy_settings_without_locale_preserves_fields() {
        let (_dir, mut conn) = temp_conn();
        conn.execute(
            "INSERT INTO settings (id, json) VALUES (1, ?1)",
            [r#"{"request_timeout_secs":9,"connect_timeout_secs":3,"history_retention_days":7,"history_max_rows":77,"stderr_buffer_lines":100,"notification_buffer_lines":50,"auto_reconnect":false,"auto_refresh_on_list_changed":false}"#],
        )
        .expect("写入失败");

        assert_eq!(
            initialize_locale(&mut conn).expect("初始化失败"),
            Locale::ZhCn
        );
        let loaded = get(&conn).expect("读取失败");
        assert_eq!(loaded.locale, "zh-CN");
        assert_eq!(loaded.history_retention_days, 7);
        assert_eq!(loaded.request_timeout_secs, 9);
    }

    #[test]
    fn initialize_explicit_locale_wins() {
        let (_dir, mut conn) = temp_conn();
        let mut settings = Settings {
            locale: "en-US".to_string(),
            ..Default::default()
        };
        update(&conn, &settings).expect("写入失败");
        insert_server(&conn);
        assert_eq!(
            initialize_locale(&mut conn).expect("初始化失败"),
            Locale::EnUs
        );

        settings.locale = "zh-CN".to_string();
        update(&conn, &settings).expect("写入失败");
        assert_eq!(
            initialize_locale(&mut conn).expect("初始化失败"),
            Locale::ZhCn
        );
    }

    #[test]
    fn initialize_invalid_locale_normalizes_to_en() {
        let (_dir, mut conn) = temp_conn();
        let settings = Settings {
            locale: "fr".to_string(),
            ..Default::default()
        };
        update(&conn, &settings).expect("写入失败");
        assert_eq!(
            initialize_locale(&mut conn).expect("初始化失败"),
            Locale::EnUs
        );
        assert_eq!(get(&conn).expect("读取失败").locale, "en-US");
    }

    #[test]
    fn initialize_is_idempotent() {
        let (_dir, mut conn) = temp_conn();
        let first = initialize_locale(&mut conn).expect("初始化失败");
        let second = initialize_locale(&mut conn).expect("再次初始化失败");
        assert_eq!(first, second);
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM settings", [], |row| row.get(0))
            .expect("计数失败");
        assert_eq!(count, 1);
    }

    #[test]
    fn get_resolved_is_read_only() {
        let (_dir, conn) = temp_conn();
        let resolved = get_resolved(&conn).expect("读取失败");
        assert_eq!(resolved.locale, "en-US");
        assert!(
            read_settings_json(&conn).expect("读取失败").is_none(),
            "get_resolved 不得写库"
        );
    }
}
