//! 调用记录仓储（call_records）：持久化、查询、删除、保留清理、大结果落盘
//!
//! 大结果策略（见 03 文档第 5 节）：序列化结果 > 1MB 时截断入库并写
//! `{数据目录}/results/{record_id}.json`；结果目录总量上限 1GB（超限删最旧）。

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use chrono::{DateTime, Utc};
use regex::Regex;
use rusqlite::{Connection, OptionalExtension};

use crate::i18n;
use crate::mcp::models::{
    CallFrames, CallMethod, CallOrigin, CallRecord, CallRecordSummary, CallRounds, CallStatus,
    TransportKind,
};
use crate::mcp::wire::FRAME_MAX_BYTES;

/// 大结果阈值（1MB）
const TRUNCATE_THRESHOLD: u64 = 1024 * 1024;
/// 落盘目录总量上限（1GB）
const RESULTS_DIR_MAX_BYTES: u64 = 1024 * 1024 * 1024;
/// 含原始帧导出的安全上限（50MB）
const EXPORT_FRAMES_MAX_BYTES: usize = 50 * 1024 * 1024;

/// 原始帧落库限长；超限返回 None 并标记 truncated
fn frame_text(value: Option<&serde_json::Value>) -> (Option<String>, bool) {
    let Some(value) = value else {
        return (None, false);
    };
    let Ok(text) = serde_json::to_string(value) else {
        return (None, true);
    };
    if text.len() > FRAME_MAX_BYTES {
        (None, true)
    } else {
        (Some(text), false)
    }
}

/// 历史筛选条件
#[derive(Debug, Clone, Default)]
pub struct CallFilter {
    pub server_id: Option<String>,
    pub method: Option<String>,
    /// 精确接口名 / URI（区别于 keyword 模糊匹配）
    pub target: Option<String>,
    pub status: Option<String>,
    /// manual / test；None = 全部
    pub origin: Option<String>,
    pub keyword: Option<String>,
    /// true=同时搜索 params/result 全文（慢查询）
    pub keyword_full: bool,
    pub from: Option<DateTime<Utc>>,
    pub to: Option<DateTime<Utc>>,
}

/// 接口页“历史参数”列表项（只含预览，不含完整参数）
#[derive(Debug, Clone)]
pub struct RecentParamRow {
    pub id: String,
    pub created_at: DateTime<Utc>,
    pub status: CallStatus,
    pub duration_ms: u64,
    pub origin: CallOrigin,
    pub preview: String,
    pub param_count: u32,
    pub repeat_count: u32,
    pub params_bytes: u64,
}

/// 插入结果（供调用方回写 `truncated/size_bytes`）。
#[derive(Debug, Clone, Copy)]
pub struct InsertOutcome {
    pub truncated: bool,
    pub size_bytes: u64,
}

/// 插入记录；大结果截断并落盘。
///
/// 使用普通 `INSERT`：call_id 重复时返回错误，避免静默覆盖旧记录。
pub fn insert(
    conn: &Connection,
    results_dir: &Path,
    record: &CallRecord,
) -> anyhow::Result<InsertOutcome> {
    let result_text = record
        .result
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;
    let size_bytes = result_text
        .as_ref()
        .map(|text| text.len() as u64)
        .unwrap_or(0);

    let (stored_result, truncated) = match result_text {
        Some(text) if size_bytes > TRUNCATE_THRESHOLD => {
            std::fs::create_dir_all(results_dir)?;
            std::fs::write(
                results_dir.join(format!("{}.json", record.id)),
                text.as_bytes(),
            )?;
            // 截断入库（保留前 1MB，标记 truncated）
            let truncated_text: String = text.chars().take(TRUNCATE_THRESHOLD as usize).collect();
            (Some(truncated_text), true)
        }
        other => (other, false),
    };
    let error_text = record
        .error
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;
    let error_text = error_text.map(|text| {
        if text.len() as u64 > TRUNCATE_THRESHOLD {
            text.chars().take(TRUNCATE_THRESHOLD as usize).collect()
        } else {
            text
        }
    });

    let frames = record.frames.as_ref();
    let rpc_id_text = frames
        .and_then(|item| item.rpc_id.as_ref())
        .map(serde_json::to_string)
        .transpose()?;
    let (request_frame_text, request_frame_truncated) =
        frame_text(frames.and_then(|item| item.request.as_ref()));
    let (response_frame_text, response_frame_truncated) =
        frame_text(frames.and_then(|item| item.response.as_ref()));
    let frames_truncated = frames.is_some_and(|item| item.truncated)
        || request_frame_truncated
        || response_frame_truncated;
    let rounds_text = record
        .rounds
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;

    conn.execute(
        "INSERT INTO call_records
            (id, server_id, server_name, method, target, params_json, result_json, error_json,
             status, duration_ms, protocol_version, transport, truncated, size_bytes, origin,
             rpc_id, request_frame_json, response_frame_json, frames_truncated, rounds_json,
             created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15,
                 ?16, ?17, ?18, ?19, ?20, ?21)",
        rusqlite::params![
            record.id,
            record.server_id,
            record.server_name,
            record.method.as_str(),
            record.target,
            serde_json::to_string(&record.params)?,
            stored_result,
            error_text,
            record.status.as_str(),
            record.duration_ms as i64,
            record.protocol_version,
            record.transport.as_str(),
            if truncated { 1 } else { 0 },
            size_bytes as i64,
            record.origin.as_str(),
            rpc_id_text,
            request_frame_text,
            response_frame_text,
            if frames_truncated { 1 } else { 0 },
            rounds_text,
            record.created_at.to_rfc3339(),
        ],
    )?;
    Ok(InsertOutcome {
        truncated,
        size_bytes,
    })
}

/// 查询记录列表（分页 + 筛选）
pub fn list(
    conn: &Connection,
    filter: &CallFilter,
    offset: u64,
    limit: u64,
) -> anyhow::Result<(Vec<CallRecordSummary>, u64)> {
    let mut conditions: Vec<String> = Vec::new();
    let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

    if let Some(server_id) = &filter.server_id {
        conditions.push("server_id = ?".to_string());
        params.push(Box::new(server_id.clone()));
    }
    if let Some(method) = &filter.method {
        conditions.push("method = ?".to_string());
        params.push(Box::new(method.clone()));
    }
    if let Some(target) = &filter.target {
        conditions.push("target = ?".to_string());
        params.push(Box::new(target.clone()));
    }
    if let Some(status) = &filter.status {
        conditions.push("status = ?".to_string());
        params.push(Box::new(status.clone()));
    }
    if let Some(origin) = &filter.origin {
        conditions.push("origin = ?".to_string());
        params.push(Box::new(origin.clone()));
    }
    if let Some(from) = &filter.from {
        conditions.push("created_at >= ?".to_string());
        params.push(Box::new(from.to_rfc3339()));
    }
    if let Some(to) = &filter.to {
        conditions.push("created_at <= ?".to_string());
        params.push(Box::new(to.to_rfc3339()));
    }
    if let Some(keyword) = &filter.keyword {
        let keyword = keyword.trim();
        if !keyword.is_empty() {
            if filter.keyword_full {
                conditions.push(
                    "(target LIKE ? OR server_name LIKE ? OR params_json LIKE ? OR result_json LIKE ?)"
                        .to_string(),
                );
                let like = format!("%{keyword}%");
                params.push(Box::new(like.clone()));
                params.push(Box::new(like.clone()));
                params.push(Box::new(like.clone()));
                params.push(Box::new(like));
            } else {
                conditions.push("(target LIKE ? OR server_name LIKE ?)".to_string());
                let like = format!("%{keyword}%");
                params.push(Box::new(like.clone()));
                params.push(Box::new(like));
            }
        }
    }

    let where_clause = if conditions.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", conditions.join(" AND "))
    };

    let total: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM call_records {where_clause}"),
        rusqlite::params_from_iter(params.iter().map(|p| p.as_ref())),
        |row| row.get(0),
    )?;

    let sql = format!(
        "SELECT id, server_id, server_name, method, target, status, duration_ms, size_bytes,
                truncated, origin, created_at
         FROM call_records {where_clause}
         ORDER BY created_at DESC LIMIT ?{} OFFSET ?{}",
        params.len() + 1,
        params.len() + 2
    );
    let mut all_params: Vec<Box<dyn rusqlite::ToSql>> = params;
    all_params.push(Box::new(limit as i64));
    all_params.push(Box::new(offset as i64));

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(
        rusqlite::params_from_iter(all_params.iter().map(|p| p.as_ref())),
        |row| {
            Ok(SummaryRow {
                id: row.get(0)?,
                server_id: row.get(1)?,
                server_name: row.get(2)?,
                method: row.get(3)?,
                target: row.get(4)?,
                status: row.get(5)?,
                duration_ms: row.get::<_, i64>(6)? as u64,
                size_bytes: row.get::<_, i64>(7)? as u64,
                truncated: row.get::<_, i64>(8)? != 0,
                origin: row.get(9)?,
                created_at: row.get(10)?,
            })
        },
    )?;

    let mut items = Vec::new();
    for row in rows {
        items.push(row?.into_summary()?);
    }
    Ok((items, total as u64))
}

/// 查询某接口最近发送过的参数（按 params_json + origin 去重）。
///
/// 只返回预览与统计，不返回完整参数；完整参数由 `get_params` 读取。
pub fn recent_params(
    conn: &Connection,
    server_id: &str,
    method: &str,
    target: &str,
    include_test: bool,
    limit: u64,
) -> anyhow::Result<Vec<RecentParamRow>> {
    let limit = limit.clamp(1, 50);
    let sql = r#"
        WITH filtered AS (
            SELECT id, created_at, status, duration_ms, origin, params_json
            FROM call_records
            WHERE server_id = ?1
              AND method = ?2
              AND target = ?3
              AND (?4 = 1 OR origin = 'manual')
        ),
        ranked AS (
            SELECT *,
                COUNT(*) OVER (PARTITION BY params_json, origin) AS repeat_count,
                ROW_NUMBER() OVER (
                    PARTITION BY params_json, origin
                    ORDER BY created_at DESC, id DESC
                ) AS rn
            FROM filtered
        )
        SELECT id, created_at, status, duration_ms, origin,
               substr(params_json, 1, 65536) AS preview_json,
               length(CAST(params_json AS BLOB)) AS params_bytes,
               repeat_count
        FROM ranked
        WHERE rn = 1
        ORDER BY created_at DESC
        LIMIT ?5
    "#;
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(
        rusqlite::params![
            server_id,
            method,
            target,
            if include_test { 1 } else { 0 },
            limit as i64
        ],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, i64>(6)?,
                row.get::<_, i64>(7)?,
            ))
        },
    )?;

    let mut items = Vec::new();
    for row in rows {
        let (id, created_at, status, duration_ms, origin, preview_json, params_bytes, repeat_count) =
            row?;
        let params_bytes = params_bytes.max(0) as u64;
        let (preview, param_count) = if params_bytes > 65_536 {
            (
                i18n::ta(
                    "call_repo.large_params_preview",
                    &[("kb", params_bytes.div_ceil(1024).to_string())],
                ),
                0,
            )
        } else {
            preview_params(&preview_json)
        };
        items.push(RecentParamRow {
            id,
            created_at: parse_time(&created_at)?,
            status: parse_status(&status)?,
            duration_ms: duration_ms.max(0) as u64,
            origin: parse_origin(&origin)?,
            preview,
            param_count,
            repeat_count: repeat_count.max(0) as u32,
            params_bytes,
        });
    }
    Ok(items)
}

/// 读取单条记录的参数（不读结果，避免大结果过 IPC）。
pub fn get_params(conn: &Connection, id: &str) -> anyhow::Result<Option<serde_json::Value>> {
    let text = conn
        .query_row(
            "SELECT params_json FROM call_records WHERE id = ?1",
            [id],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    Ok(text.map(|text| serde_json::from_str(&text).unwrap_or(serde_json::Value::Null)))
}

/// 字段历史建议：每字段默认条数
const PARAM_HISTORY_DEFAULT_LIMIT: u32 = 10;
/// 字段历史建议：每字段最大条数
const PARAM_HISTORY_MAX_LIMIT: u32 = 20;
/// 字段历史建议：最多扫描最近手工调用条数
const PARAM_HISTORY_SCAN_ROWS: i64 = 200;
/// 字段历史建议：单个值最大字符数（超长值不适合单行下拉）
const PARAM_HISTORY_MAX_VALUE_CHARS: usize = 500;
/// 字段历史建议：单次最多查询字段数
const PARAM_HISTORY_MAX_FIELDS: usize = 100;

/// 与前端 `src/lib/sensitive.ts` 保持一致的敏感字段名（规范化后）。
const SENSITIVE_FIELD_NAMES: &[&str] = &[
    "authorization",
    "proxyauthorization",
    "cookie",
    "cookies",
    "setcookie",
    "token",
    "accesstoken",
    "refreshtoken",
    "idtoken",
    "authtoken",
    "apitoken",
    "xauthtoken",
    "xaccesstoken",
    "xapikey",
    "apikey",
    "secret",
    "clientsecret",
    "password",
    "credential",
    "credentials",
];

/// 与前端 `looksLikeSecret` 保持一致的疑似密钥值规则。
static SECRET_VALUE_PATTERNS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        r"(?i)^Bearer\s+\S+",
        r"^sk-[A-Za-z0-9_-]{8,}$",
        r"^ghp_[A-Za-z0-9]{20,}$",
        r"^github_pat_[A-Za-z0-9_]{20,}$",
        r"^xox[bp]-[A-Za-z0-9-]{10,}$",
        r"^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$",
    ]
    .iter()
    .map(|pattern| Regex::new(pattern).expect("内置敏感值正则必须有效"))
    .collect()
});

fn normalize_field_name(key: &str) -> String {
    key.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

fn is_sensitive_field_name(key: &str) -> bool {
    let normalized = normalize_field_name(key);
    SENSITIVE_FIELD_NAMES.contains(&normalized.as_str())
}

fn looks_like_secret_value(value: &str) -> bool {
    let text = value.trim();
    SECRET_VALUE_PATTERNS
        .iter()
        .any(|pattern| pattern.is_match(text))
}

/// 查询某接口指定字段最近使用过的标量值。
///
/// - 作用域：`server_id + method + target` 精确匹配，仅手工调用（`origin='manual'`）；
/// - 按 `created_at DESC, id DESC` 扫描最近 200 条，保证每个字段内按最近使用倒序去重；
/// - 只收录字符串/数字；跳过空值、超长值、敏感字段名与疑似密钥值；
/// - 每字段最多 `limit` 条（1–20，缺省 10），无建议的字段不出现在结果中。
pub fn param_history(
    conn: &Connection,
    server_id: &str,
    method: &str,
    target: &str,
    fields: &[String],
    limit: Option<u32>,
) -> anyhow::Result<BTreeMap<String, Vec<String>>> {
    let limit = limit
        .unwrap_or(PARAM_HISTORY_DEFAULT_LIMIT)
        .clamp(1, PARAM_HISTORY_MAX_LIMIT) as usize;
    let mut allowed: Vec<&str> = Vec::new();
    let mut seen_fields: HashSet<&str> = HashSet::new();
    for field in fields {
        if field.is_empty() || is_sensitive_field_name(field) || !seen_fields.insert(field.as_str())
        {
            continue;
        }
        allowed.push(field.as_str());
        if allowed.len() >= PARAM_HISTORY_MAX_FIELDS {
            break;
        }
    }

    let mut result: BTreeMap<String, Vec<String>> = BTreeMap::new();
    if allowed.is_empty() {
        return Ok(result);
    }

    let mut seen_values: HashMap<&str, HashSet<String>> = HashMap::new();
    let mut stmt = conn.prepare(
        "SELECT CASE
                    WHEN json_valid(params_json) THEN
                        CASE
                            WHEN json_type(params_json, '$.arguments') = 'object'
                                THEN json_extract(params_json, '$.arguments')
                        END
                END
         FROM call_records
         WHERE server_id = ?1 AND method = ?2 AND target = ?3 AND origin = 'manual'
         ORDER BY created_at DESC, id DESC
         LIMIT ?4",
    )?;
    let mut rows = stmt.query(rusqlite::params![
        server_id,
        method,
        target,
        PARAM_HISTORY_SCAN_ROWS
    ])?;
    while let Some(row) = rows.next()? {
        let Some(arguments) = row.get::<_, Option<String>>(0)? else {
            continue;
        };
        let Ok(serde_json::Value::Object(map)) =
            serde_json::from_str::<serde_json::Value>(&arguments)
        else {
            continue;
        };
        for field in &allowed {
            if result
                .get(*field)
                .is_some_and(|values| values.len() >= limit)
            {
                continue;
            }
            let Some(value) = map.get(*field) else {
                continue;
            };
            let text = match value {
                serde_json::Value::String(text) => text.clone(),
                serde_json::Value::Number(number) => number.to_string(),
                _ => continue,
            };
            if text.trim().is_empty() || text.chars().count() > PARAM_HISTORY_MAX_VALUE_CHARS {
                continue;
            }
            if looks_like_secret_value(&text) {
                continue;
            }
            if !seen_values.entry(*field).or_default().insert(text.clone()) {
                continue;
            }
            result.entry((*field).to_string()).or_default().push(text);
        }
    }
    Ok(result)
}

/// 生成参数预览：优先取 arguments，其次取整个 params 对象。
fn preview_params(params_json: &str) -> (String, u32) {
    let value: serde_json::Value =
        serde_json::from_str(params_json).unwrap_or(serde_json::Value::Null);
    let args = value
        .get("arguments")
        .or_else(|| value.get("params"))
        .unwrap_or(&value);
    let Some(object) = args.as_object() else {
        return (
            preview_value(args),
            args.as_array().map(Vec::len).unwrap_or(0) as u32,
        );
    };
    let mut parts = Vec::new();
    for (key, value) in object.iter().take(3) {
        let shown = if is_sensitive_key(key) {
            "***".to_string()
        } else {
            preview_value(value)
        };
        parts.push(format!("{key}={shown}"));
    }
    if object.len() > 3 {
        parts.push("…".to_string());
    }
    (parts.join(" · "), object.len() as u32)
}

fn is_sensitive_key(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    ["token", "secret", "password", "authorization", "key"]
        .iter()
        .any(|needle| key.contains(needle))
}

fn preview_value(value: &serde_json::Value) -> String {
    let text = match value {
        serde_json::Value::String(value) => value.clone(),
        serde_json::Value::Array(items) => format!("[{}]", items.len()),
        serde_json::Value::Object(_) => "{…}".to_string(),
        serde_json::Value::Null => "null".to_string(),
        other => other.to_string(),
    };
    let mut chars = text.chars();
    let shortened: String = chars.by_ref().take(40).collect();
    if chars.next().is_some() {
        format!("{shortened}…")
    } else {
        shortened
    }
}

/// 读取单条完整记录
pub fn get(conn: &Connection, id: &str) -> anyhow::Result<Option<CallRecord>> {
    let row = conn
        .query_row(
            "SELECT id, server_id, server_name, method, target, params_json, result_json,
                    error_json, status, duration_ms, protocol_version, transport, truncated,
                    size_bytes, origin, rpc_id, request_frame_json, response_frame_json,
                    frames_truncated, rounds_json, created_at
             FROM call_records WHERE id = ?1",
            [id],
            |row| {
                Ok(FullRow {
                    id: row.get(0)?,
                    server_id: row.get(1)?,
                    server_name: row.get(2)?,
                    method: row.get(3)?,
                    target: row.get(4)?,
                    params_json: row.get(5)?,
                    result_json: row.get(6)?,
                    error_json: row.get(7)?,
                    status: row.get(8)?,
                    duration_ms: row.get::<_, i64>(9)? as u64,
                    protocol_version: row.get(10)?,
                    transport: row.get(11)?,
                    truncated: row.get::<_, i64>(12)? != 0,
                    size_bytes: row.get::<_, i64>(13)? as u64,
                    origin: row.get(14)?,
                    rpc_id: row.get(15)?,
                    request_frame_json: row.get(16)?,
                    response_frame_json: row.get(17)?,
                    frames_truncated: row.get::<_, i64>(18)? != 0,
                    rounds_json: row.get(19)?,
                    created_at: row.get(20)?,
                })
            },
        )
        .optional()?;
    match row {
        Some(row) => Ok(Some(row.into_record()?)),
        None => Ok(None),
    }
}

/// 删除指定记录（同时清理落盘文件）
pub fn delete(conn: &Connection, results_dir: &Path, ids: &[String]) -> anyhow::Result<u64> {
    let mut deleted = 0;
    for id in ids {
        deleted += conn.execute("DELETE FROM call_records WHERE id = ?1", [id])? as u64;
        let _ = std::fs::remove_file(results_dir.join(format!("{id}.json")));
    }
    Ok(deleted)
}

/// 清空（按筛选条件；无条件 = 全部）
pub fn clear(conn: &Connection, results_dir: &Path, filter: &CallFilter) -> anyhow::Result<u64> {
    // 先收集待删除 ID（用于清理落盘文件）
    let (items, _) = list(conn, filter, 0, u64::MAX / 2)?;
    let ids: Vec<String> = items.into_iter().map(|item| item.id).collect();
    delete(conn, results_dir, &ids)
}

/// 保留清理：按天数/条数删除旧记录并清理落盘文件（全部来源）。
#[allow(dead_code)]
pub fn cleanup(
    conn: &Connection,
    results_dir: &Path,
    retention_days: u32,
    max_rows: u32,
) -> anyhow::Result<(u64, u64)> {
    cleanup_origin(conn, results_dir, None, retention_days, max_rows)
}

/// 按来源清理（manual / test 分开配额）。
pub fn cleanup_origin(
    conn: &Connection,
    results_dir: &Path,
    origin: Option<&str>,
    retention_days: u32,
    max_rows: u32,
) -> anyhow::Result<(u64, u64)> {
    let cutoff = (Utc::now() - chrono::Duration::days(retention_days as i64)).to_rfc3339();
    let (origin_clause, origin_value) = match origin {
        Some(value) => (" AND origin = ?2", Some(value.to_string())),
        None => ("", None),
    };
    let expired: Vec<String> = {
        let sql = format!("SELECT id FROM call_records WHERE created_at < ?1{origin_clause}");
        let mut stmt = conn.prepare(&sql)?;
        if let Some(origin) = &origin_value {
            stmt.query_map(rusqlite::params![&cutoff, origin], |row| {
                row.get::<_, String>(0)
            })?
            .filter_map(Result::ok)
            .collect()
        } else {
            stmt.query_map([&cutoff], |row| row.get::<_, String>(0))?
                .filter_map(Result::ok)
                .collect()
        }
    };
    let mut deleted = delete(conn, results_dir, &expired)?;

    // 条数上限：删除最旧的超出部分
    let total: i64 = match &origin_value {
        Some(origin) => conn.query_row(
            "SELECT COUNT(*) FROM call_records WHERE origin = ?1",
            [origin],
            |row| row.get(0),
        )?,
        None => conn.query_row("SELECT COUNT(*) FROM call_records", [], |row| row.get(0))?,
    };
    let overflow = total - max_rows as i64;
    if overflow > 0 {
        let overflow_ids: Vec<String> = {
            let sql = match &origin_value {
                Some(_) => {
                    "SELECT id FROM call_records WHERE origin = ?1 ORDER BY created_at ASC LIMIT ?2"
                }
                None => "SELECT id FROM call_records ORDER BY created_at ASC LIMIT ?1",
            };
            let mut stmt = conn.prepare(sql)?;
            if let Some(origin) = &origin_value {
                stmt.query_map(rusqlite::params![origin, overflow], |row| {
                    row.get::<_, String>(0)
                })?
                .filter_map(Result::ok)
                .collect()
            } else {
                stmt.query_map([overflow], |row| row.get::<_, String>(0))?
                    .filter_map(Result::ok)
                    .collect()
            }
        };
        deleted += delete(conn, results_dir, &overflow_ids)?;
    }

    // 落盘目录总量上限：按修改时间删最旧文件
    let mut files_removed = 0u64;
    if let Ok(entries) = std::fs::read_dir(results_dir) {
        let mut files: Vec<(PathBuf, u64, std::time::SystemTime)> = entries
            .filter_map(Result::ok)
            .filter_map(|entry| {
                let meta = entry.metadata().ok()?;
                Some((entry.path(), meta.len(), meta.modified().ok()?))
            })
            .collect();
        let mut total_bytes: u64 = files.iter().map(|(_, size, _)| *size).sum();
        files.sort_by_key(|(_, _, modified)| *modified);
        let mut index = 0;
        while total_bytes > RESULTS_DIR_MAX_BYTES && index < files.len() {
            let (path, size, _) = &files[index];
            if std::fs::remove_file(path).is_ok() {
                total_bytes = total_bytes.saturating_sub(*size);
                files_removed += 1;
            }
            index += 1;
        }
    }

    Ok((deleted, files_removed))
}

/// 导出（按筛选条件，返回写入的文件路径）
pub fn export(
    conn: &Connection,
    filter: &CallFilter,
    path: &Path,
    include_frames: bool,
) -> anyhow::Result<u64> {
    let (json, count) = export_text(conn, filter, include_frames)?;
    std::fs::write(path, json)?;
    Ok(count)
}

/// 生成导出 JSON 文本（v0.1.1：供导出预览，不落盘）
///
/// `include_frames=false` 时剥离 `frames`；为 true 时设置 50MB 安全上限。
pub fn export_text(
    conn: &Connection,
    filter: &CallFilter,
    include_frames: bool,
) -> anyhow::Result<(String, u64)> {
    let (items, _) = list(conn, filter, 0, u64::MAX / 2)?;
    let mut records = Vec::with_capacity(items.len());
    let mut frame_bytes = 0usize;
    for item in &items {
        let Some(record) = get(conn, &item.id)? else {
            continue;
        };
        let mut value = serde_json::to_value(&record)?;
        if include_frames {
            for key in ["frames", "rounds"] {
                if let Some(item) = value.get(key) {
                    frame_bytes += serde_json::to_string(item)
                        .map(|text| text.len())
                        .unwrap_or(0);
                }
            }
        } else if let Some(object) = value.as_object_mut() {
            object.remove("frames");
            object.remove("rounds");
        }
        records.push(value);
        if include_frames && frame_bytes > EXPORT_FRAMES_MAX_BYTES {
            anyhow::bail!(i18n::t("call_repo.export_frames_too_large"));
        }
    }
    let count = records.len() as u64;
    let json = serde_json::to_string_pretty(&serde_json::json!({
        "exported_by": format!("MCP Tester v{}", env!("CARGO_PKG_VERSION")),
        "exported_at": Utc::now().to_rfc3339(),
        "count": count,
        "records": records,
    }))?;
    Ok((json, count))
}

struct SummaryRow {
    id: String,
    server_id: String,
    server_name: String,
    method: String,
    target: String,
    status: String,
    duration_ms: u64,
    size_bytes: u64,
    truncated: bool,
    origin: String,
    created_at: String,
}

impl SummaryRow {
    fn into_summary(self) -> anyhow::Result<CallRecordSummary> {
        Ok(CallRecordSummary {
            id: self.id,
            server_id: self.server_id,
            server_name: self.server_name,
            method: parse_method(&self.method)?,
            target: self.target,
            status: parse_status(&self.status)?,
            duration_ms: self.duration_ms,
            size_bytes: self.size_bytes,
            truncated: self.truncated,
            origin: parse_origin(&self.origin)?,
            created_at: parse_time(&self.created_at)?,
        })
    }
}

struct FullRow {
    id: String,
    server_id: String,
    server_name: String,
    method: String,
    target: String,
    params_json: String,
    result_json: Option<String>,
    error_json: Option<String>,
    status: String,
    duration_ms: u64,
    protocol_version: String,
    transport: String,
    truncated: bool,
    size_bytes: u64,
    origin: String,
    rpc_id: Option<String>,
    request_frame_json: Option<String>,
    response_frame_json: Option<String>,
    frames_truncated: bool,
    rounds_json: Option<String>,
    created_at: String,
}

impl FullRow {
    fn into_record(self) -> anyhow::Result<CallRecord> {
        let (rpc_id, rpc_bad) = parse_frame(self.rpc_id.as_deref());
        let (request, request_bad) = parse_frame(self.request_frame_json.as_deref());
        let (response, response_bad) = parse_frame(self.response_frame_json.as_deref());
        let frames = if rpc_id.is_some()
            || request.is_some()
            || response.is_some()
            || self.frames_truncated
            || rpc_bad
            || request_bad
            || response_bad
        {
            Some(CallFrames {
                rpc_id,
                request,
                response,
                truncated: self.frames_truncated || rpc_bad || request_bad || response_bad,
            })
        } else {
            None
        };
        let rounds = self
            .rounds_json
            .as_deref()
            .and_then(|text| serde_json::from_str::<CallRounds>(text).ok());
        Ok(CallRecord {
            id: self.id,
            server_id: self.server_id,
            server_name: self.server_name,
            method: parse_method(&self.method)?,
            target: self.target,
            params: serde_json::from_str(&self.params_json).unwrap_or(serde_json::Value::Null),
            result: self
                .result_json
                .and_then(|text| serde_json::from_str(&text).ok()),
            error: self
                .error_json
                .and_then(|text| serde_json::from_str(&text).ok()),
            status: parse_status(&self.status)?,
            duration_ms: self.duration_ms,
            protocol_version: self.protocol_version,
            transport: parse_transport(&self.transport)?,
            truncated: self.truncated,
            size_bytes: self.size_bytes,
            origin: parse_origin(&self.origin)?,
            frames,
            rounds,
            created_at: parse_time(&self.created_at)?,
        })
    }
}

fn parse_frame(text: Option<&str>) -> (Option<serde_json::Value>, bool) {
    match text {
        Some(text) => match serde_json::from_str(text) {
            Ok(value) => (Some(value), false),
            Err(_) => (None, true),
        },
        None => (None, false),
    }
}

fn parse_origin(value: &str) -> anyhow::Result<CallOrigin> {
    match value {
        "manual" => Ok(CallOrigin::Manual),
        "test" => Ok(CallOrigin::Test),
        other => anyhow::bail!(i18n::ta(
            "call_repo.unknown_origin",
            &[("value", other.to_string())],
        )),
    }
}

fn parse_method(value: &str) -> anyhow::Result<CallMethod> {
    Ok(match value {
        "tools_call" => CallMethod::ToolsCall,
        "resources_read" => CallMethod::ResourcesRead,
        "prompts_get" => CallMethod::PromptsGet,
        "probe" => CallMethod::Probe,
        other => anyhow::bail!(i18n::ta(
            "call_repo.unknown_method",
            &[("value", other.to_string())],
        )),
    })
}

fn parse_status(value: &str) -> anyhow::Result<CallStatus> {
    Ok(match value {
        "ok" => CallStatus::Ok,
        "error" => CallStatus::Error,
        "canceled" => CallStatus::Canceled,
        other => anyhow::bail!(i18n::ta(
            "call_repo.unknown_status",
            &[("value", other.to_string())],
        )),
    })
}

fn parse_transport(value: &str) -> anyhow::Result<TransportKind> {
    Ok(match value {
        "stdio" => TransportKind::Stdio,
        "streamable_http" => TransportKind::StreamableHttp,
        "sse" => TransportKind::Sse,
        other => anyhow::bail!(i18n::ta(
            "call_repo.unknown_transport",
            &[("value", other.to_string())],
        )),
    })
}

fn parse_time(value: &str) -> anyhow::Result<DateTime<Utc>> {
    Ok(DateTime::parse_from_rfc3339(value)?.with_timezone(&Utc))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::error::CallError;
    use crate::mcp::models::{CallRound, ServerInput};

    fn temp_conn() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().expect("临时目录创建失败");
        let mut conn = Connection::open(dir.path().join("test.db")).expect("数据库打开失败");
        crate::storage::migrations::run(&mut conn).expect("迁移失败");
        (dir, conn)
    }

    fn sample(id: &str, method: CallMethod, status: CallStatus) -> CallRecord {
        CallRecord {
            id: id.to_string(),
            server_id: "s1".to_string(),
            server_name: "mock".to_string(),
            method,
            target: "echo".to_string(),
            params: serde_json::json!({ "name": "echo", "arguments": { "text": "hi" } }),
            result: if status == CallStatus::Ok {
                Some(serde_json::json!({ "content": [{ "type": "text", "text": "echo: hi" }] }))
            } else {
                None
            },
            error: if status == CallStatus::Error {
                Some(CallError::Timeout { timeout_secs: 1 })
            } else {
                None
            },
            status,
            duration_ms: 12,
            protocol_version: "2026-07-28".to_string(),
            transport: TransportKind::Stdio,
            truncated: false,
            size_bytes: 0,
            origin: CallOrigin::Manual,
            frames: None,
            rounds: None,
            created_at: Utc::now(),
        }
    }

    #[test]
    fn rounds_roundtrip_and_export_switch() {
        let (dir, conn) = temp_conn();
        let results = dir.path().join("results");
        let mut record = sample("rounds-1", CallMethod::ToolsCall, CallStatus::Ok);
        record.rounds = Some(CallRounds {
            rounds: vec![
                CallRound {
                    round: 1,
                    rpc_id: Some(serde_json::json!(1)),
                    request: Some(serde_json::json!({ "method": "tools/call", "id": 1 })),
                    response: Some(serde_json::json!({ "resultType": "input_required", "id": 1 })),
                    input_requests: Some(serde_json::json!({ "name": {} })),
                    input_responses: Some(serde_json::json!({ "name": { "action": "accept" } })),
                    truncated: false,
                },
                CallRound {
                    round: 2,
                    rpc_id: Some(serde_json::json!(2)),
                    request: Some(serde_json::json!({ "method": "tools/call", "id": 2 })),
                    response: Some(serde_json::json!({ "result": {}, "id": 2 })),
                    input_requests: None,
                    input_responses: None,
                    truncated: false,
                },
            ],
            server_inputs: vec![ServerInput {
                kind: "elicitation".to_string(),
                request: serde_json::json!({ "method": "elicitation/create" }),
                response: Some(serde_json::json!({ "action": "accept" })),
                at: Utc::now(),
                truncated: false,
            }],
            truncated: false,
        });
        insert(&conn, &results, &record).expect("插入失败");
        let loaded = get(&conn, "rounds-1").expect("查询失败").expect("记录丢失");
        let rounds = loaded.rounds.expect("rounds 丢失");
        assert_eq!(rounds.rounds.len(), 2);
        assert_eq!(rounds.rounds[1].round, 2);
        assert_eq!(rounds.server_inputs.len(), 1);

        let (json, _) = export_text(&conn, &CallFilter::default(), false).expect("导出失败");
        assert!(!json.contains("\"rounds\""));
        let (json, _) = export_text(&conn, &CallFilter::default(), true).expect("导出失败");
        assert!(json.contains("\"rounds\""));
    }

    #[test]
    fn insert_list_get_delete_roundtrip() {
        let (dir, conn) = temp_conn();
        let results = dir.path().join("results");
        insert(
            &conn,
            &results,
            &sample("c1", CallMethod::ToolsCall, CallStatus::Ok),
        )
        .expect("插入失败");
        insert(
            &conn,
            &results,
            &sample("c2", CallMethod::Probe, CallStatus::Error),
        )
        .expect("插入失败");

        let (items, total) = list(&conn, &CallFilter::default(), 0, 10).expect("查询失败");
        assert_eq!(total, 2);
        assert_eq!(items.len(), 2);

        // 筛选：状态
        let filter = CallFilter {
            status: Some("error".to_string()),
            ..Default::default()
        };
        let (items, total) = list(&conn, &filter, 0, 10).expect("查询失败");
        assert_eq!(total, 1);
        assert_eq!(items[0].id, "c2");

        // 关键词（target/server_name 范围）
        let filter = CallFilter {
            keyword: Some("ech".to_string()),
            ..Default::default()
        };
        let (items, _) = list(&conn, &filter, 0, 10).expect("查询失败");
        assert_eq!(items.len(), 2);

        // 筛选：来源
        let filter = CallFilter {
            origin: Some("manual".to_string()),
            ..Default::default()
        };
        let (_, total) = list(&conn, &filter, 0, 10).expect("查询失败");
        assert_eq!(total, 2);

        let record = get(&conn, "c1").expect("查询失败").expect("应存在");
        assert_eq!(record.method, CallMethod::ToolsCall);
        assert_eq!(record.origin, CallOrigin::Manual);
        assert!(record.result.is_some());

        let deleted = delete(&conn, &results, &["c1".to_string()]).expect("删除失败");
        assert_eq!(deleted, 1);
        assert!(get(&conn, "c1").expect("查询失败").is_none());
    }

    #[test]
    fn large_result_truncates_and_spills_to_file() {
        let (dir, conn) = temp_conn();
        let results = dir.path().join("results");
        let mut record = sample("big", CallMethod::ToolsCall, CallStatus::Ok);
        record.result = Some(serde_json::json!({ "blob": "x".repeat(1_200_000) }));
        insert(&conn, &results, &record).expect("插入失败");

        let stored = get(&conn, "big").expect("查询失败").expect("应存在");
        assert!(stored.truncated, "应标记截断");
        assert!(stored.size_bytes > 1_000_000);
        assert!(results.join("big.json").exists(), "完整内容应落盘");

        // 删除记录同时删除落盘文件
        delete(&conn, &results, &["big".to_string()]).expect("删除失败");
        assert!(!results.join("big.json").exists());
    }

    #[test]
    fn retention_cleanup_removes_expired() {
        let (dir, conn) = temp_conn();
        let results = dir.path().join("results");
        let mut old = sample("old", CallMethod::ToolsCall, CallStatus::Ok);
        old.created_at = Utc::now() - chrono::Duration::days(60);
        insert(&conn, &results, &old).expect("插入失败");
        insert(
            &conn,
            &results,
            &sample("new", CallMethod::ToolsCall, CallStatus::Ok),
        )
        .expect("插入失败");

        let (deleted, _) = cleanup(&conn, &results, 30, 1000).expect("清理失败");
        assert_eq!(deleted, 1);
        assert!(get(&conn, "old").expect("查询失败").is_none());
        assert!(get(&conn, "new").expect("查询失败").is_some());
    }

    #[test]
    fn filter_by_exact_target_and_read_params() {
        let (dir, conn) = temp_conn();
        let results = dir.path().join("results");
        insert(
            &conn,
            &results,
            &sample("echo-1", CallMethod::ToolsCall, CallStatus::Ok),
        )
        .expect("插入失败");
        let mut other = sample("other-1", CallMethod::ToolsCall, CallStatus::Ok);
        other.target = "other".to_string();
        insert(&conn, &results, &other).expect("插入失败");

        let filter = CallFilter {
            target: Some("echo".to_string()),
            ..Default::default()
        };
        let (items, total) = list(&conn, &filter, 0, 10).expect("查询失败");
        assert_eq!(total, 1);
        assert_eq!(items[0].id, "echo-1");

        let params = get_params(&conn, "echo-1")
            .expect("查询失败")
            .expect("参数应存在");
        assert_eq!(params["arguments"]["text"], "hi");
        assert!(get_params(&conn, "missing").expect("查询失败").is_none());
    }

    #[test]
    fn recent_params_dedupes_and_keeps_distinct_params() {
        let (dir, conn) = temp_conn();
        let results = dir.path().join("results");
        let base = Utc::now();
        for index in 0..100 {
            let mut record = sample(
                &format!("same-{index}"),
                CallMethod::ToolsCall,
                CallStatus::Ok,
            );
            record.created_at = base + chrono::Duration::seconds(index);
            insert(&conn, &results, &record).expect("插入失败");
        }
        for index in 0..5 {
            let mut record = sample(
                &format!("diff-{index}"),
                CallMethod::ToolsCall,
                CallStatus::Ok,
            );
            record.params = serde_json::json!({
                "name": "echo",
                "arguments": { "text": format!("value-{index}") }
            });
            record.created_at = base + chrono::Duration::seconds(200 + index);
            insert(&conn, &results, &record).expect("插入失败");
        }

        let items = recent_params(&conn, "s1", "tools_call", "echo", false, 20).expect("查询失败");
        assert_eq!(items.len(), 6, "100 条重复不能饿死 5 条不同参数");
        assert_eq!(items[0].repeat_count, 1);
        assert_eq!(
            items
                .iter()
                .find(|item| item.id.starts_with("same-"))
                .map(|item| item.repeat_count),
            Some(100)
        );
    }

    #[test]
    fn recent_params_keeps_manual_and_test_separate() {
        let (dir, conn) = temp_conn();
        let results = dir.path().join("results");
        let mut manual = sample("manual-1", CallMethod::ToolsCall, CallStatus::Ok);
        manual.created_at = Utc::now();
        insert(&conn, &results, &manual).expect("插入失败");

        let mut test = sample("test-1", CallMethod::ToolsCall, CallStatus::Ok);
        test.origin = CallOrigin::Test;
        test.created_at = Utc::now() + chrono::Duration::seconds(1);
        insert(&conn, &results, &test).expect("插入失败");

        let manual_only =
            recent_params(&conn, "s1", "tools_call", "echo", false, 20).expect("查询失败");
        assert_eq!(manual_only.len(), 1);
        assert_eq!(manual_only[0].origin, CallOrigin::Manual);

        let all = recent_params(&conn, "s1", "tools_call", "echo", true, 20).expect("查询失败");
        assert_eq!(all.len(), 2);
        assert!(all.iter().any(|item| item.origin == CallOrigin::Test));
    }

    #[test]
    fn recent_params_previews_large_and_cjk_params() {
        let (dir, conn) = temp_conn();
        let results = dir.path().join("results");

        let mut large = sample("large", CallMethod::ToolsCall, CallStatus::Ok);
        large.params = serde_json::json!({
            "name": "echo",
            "arguments": { "text": "汉".repeat(30_000) }
        });
        insert(&conn, &results, &large).expect("插入失败");

        let items = recent_params(&conn, "s1", "tools_call", "echo", false, 20).expect("查询失败");
        assert_eq!(items.len(), 1);
        assert!(items[0].params_bytes > 65_536);
        assert!(items[0].preview.contains("参数较大"));
    }

    #[test]
    fn param_history_orders_dedupes_and_scopes_to_manual_interface() {
        let (dir, conn) = temp_conn();
        let results = dir.path().join("results");
        let base = Utc::now();
        let rows = [
            ("h1", "alpha", serde_json::json!(1)),
            ("h2", "beta", serde_json::json!(2)),
            ("h3", "alpha", serde_json::json!(3)),
            ("h4", "gamma", serde_json::json!(2)),
            ("h5", "alpha", serde_json::json!(1)),
        ];
        for (index, (id, text, count)) in rows.iter().enumerate() {
            let mut record = sample(id, CallMethod::ToolsCall, CallStatus::Ok);
            record.params = serde_json::json!({
                "name": "echo",
                "arguments": { "text": text, "count": count }
            });
            record.created_at = base + chrono::Duration::seconds(index as i64);
            insert(&conn, &results, &record).expect("插入失败");
        }

        // 测试来源、其他接口、复杂类型、空值、超长值与非对象 arguments 均不收录。
        let mut from_test = sample("h-test", CallMethod::ToolsCall, CallStatus::Ok);
        from_test.origin = CallOrigin::Test;
        from_test.params = serde_json::json!({
            "name": "echo",
            "arguments": { "text": "from-test" }
        });
        from_test.created_at = base + chrono::Duration::seconds(10);
        insert(&conn, &results, &from_test).expect("插入失败");

        let mut other_target = sample("h-other", CallMethod::ToolsCall, CallStatus::Ok);
        other_target.target = "other".to_string();
        other_target.params = serde_json::json!({
            "name": "other",
            "arguments": { "text": "other-target" }
        });
        other_target.created_at = base + chrono::Duration::seconds(11);
        insert(&conn, &results, &other_target).expect("插入失败");

        let mut edge = sample("h-edge", CallMethod::ToolsCall, CallStatus::Ok);
        edge.params = serde_json::json!({
            "name": "echo",
            "arguments": {
                "flag": true,
                "nested": { "a": 1 },
                "list": [1, 2],
                "empty": "   ",
                "long": "长".repeat(501),
                "maxlen": "ok".repeat(250)
            }
        });
        edge.created_at = base + chrono::Duration::seconds(12);
        insert(&conn, &results, &edge).expect("插入失败");

        let mut malformed = sample("h-bad", CallMethod::ToolsCall, CallStatus::Ok);
        malformed.params = serde_json::json!({ "name": "echo", "arguments": "oops" });
        malformed.created_at = base + chrono::Duration::seconds(13);
        insert(&conn, &results, &malformed).expect("插入失败");

        let fields: Vec<String> = [
            "text", "count", "flag", "nested", "list", "empty", "long", "maxlen",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        let history =
            param_history(&conn, "s1", "tools_call", "echo", &fields, None).expect("查询失败");
        assert_eq!(
            history.get("text").cloned().unwrap_or_default(),
            vec!["alpha", "gamma", "beta"]
        );
        assert_eq!(
            history.get("count").cloned().unwrap_or_default(),
            vec!["1", "2", "3"]
        );
        assert_eq!(history.get("maxlen").map(|v| v.len()), Some(1));
        for skipped in ["flag", "nested", "list", "empty", "long"] {
            assert!(!history.contains_key(skipped), "{skipped} 不应返回建议");
        }

        let limited = param_history(
            &conn,
            "s1",
            "tools_call",
            "echo",
            &["text".to_string()],
            Some(2),
        )
        .expect("查询失败");
        assert_eq!(
            limited.get("text").cloned().unwrap_or_default(),
            vec!["alpha", "gamma"]
        );

        let other_method = param_history(
            &conn,
            "s1",
            "prompts_get",
            "echo",
            &["text".to_string()],
            None,
        )
        .expect("查询失败");
        assert!(other_method.is_empty());

        let none = param_history(&conn, "s1", "tools_call", "echo", &[], None).expect("查询失败");
        assert!(none.is_empty());
    }

    #[test]
    fn param_history_skips_sensitive_fields_and_secret_values() {
        let (dir, conn) = temp_conn();
        let results = dir.path().join("results");
        let mut record = sample("h-sensitive", CallMethod::ToolsCall, CallStatus::Ok);
        record.params = serde_json::json!({
            "name": "echo",
            "arguments": {
                "token": "plain-token",
                "password": "pw",
                "apiKey": "abc",
                "max_tokens": 128,
                "text": "Bearer abc.def",
                "auth": "sk-12345678",
                "jwt": "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature",
                "normal": "keep-me"
            }
        });
        insert(&conn, &results, &record).expect("插入失败");

        let fields: Vec<String> = [
            "token",
            "password",
            "apiKey",
            "max_tokens",
            "text",
            "auth",
            "jwt",
            "normal",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        let history =
            param_history(&conn, "s1", "tools_call", "echo", &fields, None).expect("查询失败");
        for skipped in ["token", "password", "apiKey", "text", "auth", "jwt"] {
            assert!(!history.contains_key(skipped), "{skipped} 不应返回建议");
        }
        assert_eq!(
            history.get("max_tokens").cloned().unwrap_or_default(),
            vec!["128"]
        );
        assert_eq!(
            history.get("normal").cloned().unwrap_or_default(),
            vec!["keep-me"]
        );
    }

    #[test]
    fn frames_roundtrip_preserves_rpc_id_type() {
        let (dir, conn) = temp_conn();
        let results = dir.path().join("results");
        let mut record = sample("frames-1", CallMethod::ToolsCall, CallStatus::Ok);
        record.frames = Some(crate::mcp::models::CallFrames {
            rpc_id: Some(serde_json::json!(0)),
            request: Some(serde_json::json!({
                "jsonrpc": "2.0",
                "id": 0,
                "method": "tools/call"
            })),
            response: Some(serde_json::json!({
                "jsonrpc": "2.0",
                "id": 0,
                "result": { "ok": true }
            })),
            truncated: false,
        });
        insert(&conn, &results, &record).expect("插入失败");

        let stored = get(&conn, "frames-1").expect("查询失败").expect("记录丢失");
        let frames = stored.frames.expect("frames 丢失");
        assert_eq!(frames.rpc_id, Some(serde_json::json!(0)));
        assert_eq!(
            frames.request.expect("请求帧丢失")["method"],
            serde_json::json!("tools/call")
        );
        assert_eq!(
            frames.response.expect("响应帧丢失")["result"]["ok"],
            serde_json::json!(true)
        );
        assert!(!frames.truncated);
    }

    #[test]
    fn frames_over_cap_are_dropped_but_rpc_id_kept() {
        let (dir, conn) = temp_conn();
        let results = dir.path().join("results");
        let mut record = sample("frames-big", CallMethod::ToolsCall, CallStatus::Ok);
        record.frames = Some(crate::mcp::models::CallFrames {
            rpc_id: Some(serde_json::json!("abc")),
            request: Some(serde_json::json!({
                "blob": "x".repeat(FRAME_MAX_BYTES)
            })),
            response: None,
            truncated: false,
        });
        insert(&conn, &results, &record).expect("插入失败");

        let stored = get(&conn, "frames-big")
            .expect("查询失败")
            .expect("记录丢失");
        let frames = stored.frames.expect("frames 丢失");
        assert_eq!(frames.rpc_id, Some(serde_json::json!("abc")));
        assert!(frames.request.is_none());
        assert!(frames.truncated);
    }

    #[test]
    fn export_can_include_or_strip_frames() {
        let (dir, conn) = temp_conn();
        let results = dir.path().join("results");
        let mut record = sample("frames-export", CallMethod::ToolsCall, CallStatus::Ok);
        record.frames = Some(crate::mcp::models::CallFrames {
            rpc_id: Some(serde_json::json!(7)),
            request: Some(serde_json::json!({ "jsonrpc": "2.0", "id": 7 })),
            response: Some(serde_json::json!({ "jsonrpc": "2.0", "id": 7 })),
            truncated: false,
        });
        insert(&conn, &results, &record).expect("插入失败");

        let (without, _) = export_text(&conn, &CallFilter::default(), false).expect("导出失败");
        assert!(!without.contains("\"frames\""));

        let (with, _) = export_text(&conn, &CallFilter::default(), true).expect("导出失败");
        assert!(with.contains("\"frames\""));
        assert!(with.contains("\"request\""));
        assert!(with.contains("\"response\""));
    }

    #[test]
    fn export_writes_json() {
        let (dir, conn) = temp_conn();
        let results = dir.path().join("results");
        insert(
            &conn,
            &results,
            &sample("c1", CallMethod::ToolsCall, CallStatus::Ok),
        )
        .expect("插入失败");
        let path = dir.path().join("export.json");
        let count = export(&conn, &CallFilter::default(), &path, false).expect("导出失败");
        assert_eq!(count, 1);
        let text = std::fs::read_to_string(&path).expect("读取失败");
        assert!(text.contains("echo: hi"));
    }
}
