//! 接口使用记录仓储（v0.8.2）：最近使用、收藏、清理。
//!
//! 只持久化接口 key、时间、次数与收藏标记；参数/结果仍由 call_records 管理。

use chrono::{DateTime, SecondsFormat, Utc};
use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ValueRef};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

/// 接口分类，与前端 `InterfaceCategory` 一致。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InterfaceCategory {
    Tools,
    Resources,
    Templates,
    Prompts,
}

impl InterfaceCategory {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Tools => "tools",
            Self::Resources => "resources",
            Self::Templates => "templates",
            Self::Prompts => "prompts",
        }
    }

    fn parse(value: &str) -> Option<Self> {
        match value {
            "tools" => Some(Self::Tools),
            "resources" => Some(Self::Resources),
            "templates" => Some(Self::Templates),
            "prompts" => Some(Self::Prompts),
            _ => None,
        }
    }
}

impl FromSql for InterfaceCategory {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        let text = value.as_str()?;
        Self::parse(text).ok_or(FromSqlError::InvalidType)
    }
}

/// 使用事件（当前仅手工调用）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InterfaceUsageEvent {
    Used,
}

/// 接口使用记录。
#[derive(Debug, Clone, Serialize)]
pub struct InterfaceUsage {
    pub server_id: String,
    pub category: InterfaceCategory,
    pub interface_key: String,
    pub last_used_at: Option<String>,
    pub use_count: u32,
    pub pinned_at: Option<String>,
}

/// 统一 UTC RFC3339 毫秒 + `Z`，与前端 `toISOString()` 对齐。
fn timestamp(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// 列出服务器的全部 usage 记录。
pub fn list(conn: &Connection, server_id: &str) -> anyhow::Result<Vec<InterfaceUsage>> {
    let mut stmt = conn.prepare(
        "SELECT server_id, category, interface_key, last_used_at, use_count, pinned_at
           FROM interface_usage
          WHERE server_id = ?1
          ORDER BY category ASC, interface_key ASC",
    )?;
    let rows = stmt.query_map([server_id], |row| {
        Ok(InterfaceUsage {
            server_id: row.get(0)?,
            category: row.get(1)?,
            interface_key: row.get(2)?,
            last_used_at: row.get(3)?,
            use_count: row.get(4)?,
            pinned_at: row.get(5)?,
        })
    })?;

    let mut items = Vec::new();
    for row in rows {
        items.push(row?);
    }
    Ok(items)
}

/// 记录一次手工调用（成功/失败都算）。
pub fn record_used(
    conn: &Connection,
    server_id: &str,
    category: InterfaceCategory,
    key: &str,
    at: DateTime<Utc>,
) -> anyhow::Result<()> {
    conn.execute(
        "INSERT INTO interface_usage
            (server_id, category, interface_key, last_used_at, use_count)
         VALUES (?1, ?2, ?3, ?4, 1)
         ON CONFLICT(server_id, category, interface_key) DO UPDATE SET
            last_used_at = excluded.last_used_at,
            use_count = interface_usage.use_count + 1",
        params![server_id, category.as_str(), key, timestamp(at)],
    )?;
    Ok(())
}

/// 收藏/取消收藏；取消后若没有任何使用记录则删除该行。
pub fn set_pinned(
    conn: &Connection,
    server_id: &str,
    category: InterfaceCategory,
    key: &str,
    pinned: bool,
    at: DateTime<Utc>,
) -> anyhow::Result<()> {
    if pinned {
        conn.execute(
            "INSERT INTO interface_usage
                (server_id, category, interface_key, pinned_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(server_id, category, interface_key) DO UPDATE SET
                pinned_at = excluded.pinned_at",
            params![server_id, category.as_str(), key, timestamp(at)],
        )?;
        return Ok(());
    }

    conn.execute(
        "UPDATE interface_usage SET pinned_at = NULL
          WHERE server_id = ?1 AND category = ?2 AND interface_key = ?3",
        params![server_id, category.as_str(), key],
    )?;
    conn.execute(
        "DELETE FROM interface_usage
          WHERE server_id = ?1 AND category = ?2 AND interface_key = ?3
            AND pinned_at IS NULL AND last_used_at IS NULL",
        params![server_id, category.as_str(), key],
    )?;
    Ok(())
}

/// 清空最近使用，保留收藏；返回删除/更新的行数。
pub fn clear(conn: &mut Connection, server_id: Option<&str>) -> anyhow::Result<u64> {
    let tx = conn.transaction()?;
    let deleted = match server_id {
        Some(id) => tx.execute(
            "DELETE FROM interface_usage WHERE server_id = ?1 AND pinned_at IS NULL",
            [id],
        )?,
        None => tx.execute("DELETE FROM interface_usage WHERE pinned_at IS NULL", [])?,
    };
    let updated = match server_id {
        Some(id) => tx.execute(
            "UPDATE interface_usage
                SET last_used_at = NULL, use_count = 0
              WHERE server_id = ?1 AND pinned_at IS NOT NULL",
            [id],
        )?,
        None => tx.execute(
            "UPDATE interface_usage
                SET last_used_at = NULL, use_count = 0
              WHERE pinned_at IS NOT NULL",
            [],
        )?,
    };
    tx.commit()?;
    Ok((deleted + updated) as u64)
}

/// 删除服务器的全部 usage 记录。
pub fn delete_server(conn: &Connection, server_id: &str) -> anyhow::Result<usize> {
    Ok(conn.execute(
        "DELETE FROM interface_usage WHERE server_id = ?1",
        [server_id],
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn temp_conn() -> rusqlite::Connection {
        let mut conn = rusqlite::Connection::open_in_memory().expect("内存库打开失败");
        crate::storage::migrations::run(&mut conn).expect("迁移失败");
        conn
    }

    fn at(seconds: i64) -> DateTime<Utc> {
        Utc.timestamp_opt(seconds, 0).single().expect("时间无效")
    }

    fn ts(seconds: i64) -> String {
        timestamp(at(seconds))
    }

    #[test]
    fn record_used_accumulates_and_preserves_pin() {
        let conn = temp_conn();
        record_used(&conn, "s1", InterfaceCategory::Tools, "echo", at(1)).expect("写入失败");
        record_used(&conn, "s1", InterfaceCategory::Tools, "echo", at(2)).expect("写入失败");
        set_pinned(&conn, "s1", InterfaceCategory::Tools, "echo", true, at(3)).expect("收藏失败");

        let items = list(&conn, "s1").expect("读取失败");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].category, InterfaceCategory::Tools);
        assert_eq!(items[0].use_count, 2);
        assert_eq!(items[0].last_used_at.as_deref(), Some(ts(2).as_str()));
        assert_eq!(items[0].pinned_at.as_deref(), Some(ts(3).as_str()));
    }

    #[test]
    fn unpin_removes_only_empty_row() {
        let conn = temp_conn();
        set_pinned(
            &conn,
            "s1",
            InterfaceCategory::Prompts,
            "greet",
            true,
            at(1),
        )
        .expect("收藏失败");
        assert_eq!(list(&conn, "s1").expect("读取失败").len(), 1);

        set_pinned(
            &conn,
            "s1",
            InterfaceCategory::Prompts,
            "greet",
            false,
            at(2),
        )
        .expect("取消收藏失败");
        assert!(list(&conn, "s1").expect("读取失败").is_empty());

        record_used(&conn, "s1", InterfaceCategory::Prompts, "greet", at(3)).expect("写入失败");
        set_pinned(
            &conn,
            "s1",
            InterfaceCategory::Prompts,
            "greet",
            true,
            at(4),
        )
        .expect("收藏失败");
        set_pinned(
            &conn,
            "s1",
            InterfaceCategory::Prompts,
            "greet",
            false,
            at(5),
        )
        .expect("取消收藏失败");

        let items = list(&conn, "s1").expect("读取失败");
        assert_eq!(items.len(), 1);
        assert!(items[0].pinned_at.is_none());
        assert_eq!(items[0].use_count, 1);
    }

    #[test]
    fn clear_keeps_pins_and_resets_usage() {
        let mut conn = temp_conn();
        record_used(&conn, "s1", InterfaceCategory::Tools, "echo", at(1)).expect("写入失败");
        set_pinned(&conn, "s1", InterfaceCategory::Tools, "echo", true, at(2)).expect("收藏失败");
        record_used(&conn, "s1", InterfaceCategory::Tools, "other", at(3)).expect("写入失败");
        set_pinned(
            &conn,
            "s1",
            InterfaceCategory::Prompts,
            "greet",
            true,
            at(4),
        )
        .expect("收藏失败");
        record_used(&conn, "s2", InterfaceCategory::Tools, "echo", at(5)).expect("写入失败");

        let changed = clear(&mut conn, Some("s1")).expect("清空失败");
        assert_eq!(changed, 3);

        let items = list(&conn, "s1").expect("读取失败");
        assert_eq!(items.len(), 2);
        for item in items {
            assert!(item.last_used_at.is_none());
            assert_eq!(item.use_count, 0);
            assert!(item.pinned_at.is_some());
        }
        assert_eq!(list(&conn, "s2").expect("读取失败").len(), 1);
    }

    #[test]
    fn delete_server_removes_only_target() {
        let conn = temp_conn();
        record_used(&conn, "s1", InterfaceCategory::Tools, "echo", at(1)).expect("写入失败");
        record_used(&conn, "s2", InterfaceCategory::Tools, "echo", at(1)).expect("写入失败");

        assert_eq!(delete_server(&conn, "s1").expect("删除失败"), 1);
        assert!(list(&conn, "s1").expect("读取失败").is_empty());
        assert_eq!(list(&conn, "s2").expect("读取失败").len(), 1);
    }

    #[test]
    fn list_filters_by_server_and_maps_categories() {
        let conn = temp_conn();
        for (category, key) in [
            (InterfaceCategory::Tools, "echo"),
            (InterfaceCategory::Resources, "file:///a"),
            (InterfaceCategory::Templates, "file:///{path}"),
            (InterfaceCategory::Prompts, "greet"),
        ] {
            record_used(&conn, "s1", category, key, at(1)).expect("写入失败");
        }
        record_used(&conn, "s2", InterfaceCategory::Tools, "echo", at(1)).expect("写入失败");

        let items = list(&conn, "s1").expect("读取失败");
        assert_eq!(items.len(), 4);
        assert!(
            items
                .iter()
                .any(|item| item.category == InterfaceCategory::Resources)
        );
        assert!(
            items
                .iter()
                .any(|item| item.category == InterfaceCategory::Templates)
        );
        assert!(
            items
                .iter()
                .any(|item| item.category == InterfaceCategory::Prompts)
        );
    }
}
