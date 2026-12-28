//! 核心 DTO 序列化契约快照。
//!
//! 固定样本的 JSON 输出与 `src/test/fixtures/contracts/*.json` 逐字比较。
//! 更新方式：`UPDATE_CONTRACT_FIXTURES=1 cargo test --test contract_fixtures`。
//!
//! 前端类型断言在 `src/test/fixtures/contracts/fixtures.ts`，由 `tsc` 检查。
//! 本测试只保证 Rust 序列化形态稳定，不替代 ts-rs 级别的类型生成。

use std::fs;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use mcptester_lib::mcp::models::{
    CallMethod, CallOrigin, CallRecord, CallRecordSummary, CallStatus, ConnectionState, Handshake,
    KeyValue, LifecycleEra, OAuthSummary, ServerConfig, ServerOrigin, ServerSummary, ShellWrap,
    StdioConfig, TransportKind,
};
use serde::Serialize;
use serde_json::json;

fn ts(value: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(value)
        .expect("固定时间格式错误")
        .with_timezone(&Utc)
}

fn fixtures_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("src")
        .join("test")
        .join("fixtures")
        .join("contracts")
}

fn assert_fixture<T: Serialize>(name: &str, value: &T) {
    let path = fixtures_dir().join(name);
    let actual = format!(
        "{}\n",
        serde_json::to_string_pretty(value).expect("序列化 DTO 失败")
    );

    if std::env::var("UPDATE_CONTRACT_FIXTURES").as_deref() == Ok("1") {
        fs::create_dir_all(fixtures_dir()).expect("创建 fixture 目录失败");
        fs::write(&path, actual.as_bytes()).expect("写入 fixture 失败");
        eprintln!("已更新 {}", path.display());
        return;
    }

    let expected = fs::read_to_string(&path).unwrap_or_else(|e| {
        panic!(
            "读取 fixture 失败 {}: {e}\n可运行 UPDATE_CONTRACT_FIXTURES=1 cargo test --test contract_fixtures 生成",
            path.display()
        )
    });
    assert_eq!(
        expected.replace("\r\n", "\n"),
        actual,
        "DTO 契约漂移：{}\n确认字段变更后运行 UPDATE_CONTRACT_FIXTURES=1 cargo test --test contract_fixtures",
        path.display()
    );
}

fn server_summary() -> ServerSummary {
    ServerSummary {
        id: "srv-1".to_string(),
        name: "Demo Server".to_string(),
        transport: TransportKind::StreamableHttp,
        enabled: true,
        tags: vec!["demo".to_string(), "http".to_string()],
        origin: Some(ServerOrigin {
            source: "config".to_string(),
            key: "demo".to_string(),
        }),
        oauth: Some(OAuthSummary {
            configured: true,
            authorized: false,
            refreshable: false,
            scopes: vec!["tools.read".to_string()],
            expires_at: Some(ts("2026-01-02T04:05:06Z")),
            allow_insecure_http: false,
            required_scope: Some("tools.write".to_string()),
            step_up_required: true,
        }),
        last_connected_at: Some(ts("2026-01-02T03:04:05Z")),
        state: ConnectionState::Ready {
            handshake: Handshake {
                server_name: "demo".to_string(),
                server_version: "1.0.0".to_string(),
                protocol_version: "2026-07-28".to_string(),
                lifecycle: LifecycleEra::Modern,
                capabilities: json!({"tools": {"listChanged": true}}),
                instructions: Some("Use tools carefully.".to_string()),
            },
        },
    }
}

fn server_config() -> ServerConfig {
    ServerConfig {
        id: "srv-1".to_string(),
        name: "Demo Server".to_string(),
        transport: TransportKind::Stdio,
        stdio: Some(StdioConfig {
            command: "npx".to_string(),
            args: vec![
                "-y".to_string(),
                "@modelcontextprotocol/server-filesystem".to_string(),
            ],
            env: vec![KeyValue {
                key: "DEMO_ENV".to_string(),
                value: Some("1".to_string()),
                secret: false,
            }],
            cwd: Some("D:\\demo".to_string()),
            shell_wrap: ShellWrap::Never,
        }),
        http: None,
        protocol_version_pin: Some("2025-11-25".to_string()),
        enabled: true,
        tags: Vec::new(),
        origin: None,
        created_at: ts("2026-01-02T03:04:05Z"),
        updated_at: ts("2026-01-02T03:04:06Z"),
        last_connected_at: None,
    }
}

fn call_record() -> CallRecord {
    CallRecord {
        id: "call-1".to_string(),
        server_id: "srv-1".to_string(),
        server_name: "Demo Server".to_string(),
        method: CallMethod::ToolsCall,
        target: "echo".to_string(),
        params: json!({"text": "hello"}),
        result: Some(json!({"content": [{"type": "text", "text": "hello"}]})),
        error: None,
        status: CallStatus::Ok,
        duration_ms: 42,
        protocol_version: "2026-07-28".to_string(),
        transport: TransportKind::Stdio,
        truncated: false,
        size_bytes: 128,
        origin: CallOrigin::Manual,
        frames: None,
        rounds: None,
        created_at: ts("2026-01-02T03:04:05Z"),
    }
}

fn call_record_summary() -> CallRecordSummary {
    CallRecordSummary {
        id: "call-1".to_string(),
        server_id: "srv-1".to_string(),
        server_name: "Demo Server".to_string(),
        method: CallMethod::ToolsCall,
        target: "echo".to_string(),
        status: CallStatus::Ok,
        duration_ms: 42,
        size_bytes: 128,
        truncated: false,
        origin: CallOrigin::Manual,
        created_at: ts("2026-01-02T03:04:05Z"),
    }
}

#[test]
fn server_summary_fixture_matches() {
    assert_fixture("server_summary.json", &server_summary());
}

#[test]
fn server_config_fixture_matches() {
    assert_fixture("server_config.json", &server_config());
}

#[test]
fn call_record_fixture_matches() {
    assert_fixture("call_record.json", &call_record());
}

#[test]
fn call_record_summary_fixture_matches() {
    assert_fixture("call_record_summary.json", &call_record_summary());
}
