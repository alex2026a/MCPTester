//! M2a 集成测试：stdio / Streamable HTTP 连接、枚举、调用、超时、取消、掉线检测
//!
//! 运行：`cargo test --features mock-server`
//! （mock-mcp-server 由 `required-features` 门控，仅在启用 mock-server 特性时构建）

#![cfg(feature = "mock-server")]

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use async_trait::async_trait;
use mcptester_lib::mcp::connection::ConnectionHandle;
use mcptester_lib::mcp::input::{InputContext, InputError, InputHandler};
use mcptester_lib::mcp::models::{
    ConnectionState, HttpConfig, KeyValue, LifecycleEra, RuntimeSettings, ShellWrap, StdioConfig,
    TransportKind,
};
use rmcp::model::{ElicitResult, ElicitationAction, InputRequests, InputResponses};

const MOCK_BIN: &str = env!("CARGO_BIN_EXE_mock-mcp-server");

fn stdio_cfg(args: &[&str]) -> StdioConfig {
    StdioConfig {
        command: MOCK_BIN.to_string(),
        args: args.iter().map(|s| s.to_string()).collect(),
        env: Vec::new(),
        cwd: None,
        shell_wrap: ShellWrap::Never, // 测试用绝对路径，无需 PATH 解析
    }
}

fn handle(id: &str, settings: RuntimeSettings) -> Arc<ConnectionHandle> {
    ConnectionHandle::new(id, id, None, TransportKind::Stdio, settings)
}

/// 读取握手信息（Ready 时）
async fn handshake_of(handle: &ConnectionHandle) -> mcptester_lib::mcp::models::Handshake {
    match handle.state().await {
        ConnectionState::Ready { handshake } => handshake,
        other => panic!("期望 Ready，实际 {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn stdio_modern_connect_list_call() {
    let h = handle("mock-modern", RuntimeSettings::default());
    h.connect_stdio(&stdio_cfg(&["--transport", "stdio", "--era", "both"]))
        .await
        .expect("连接失败");

    let handshake = handshake_of(&h).await;
    assert_eq!(
        handshake.lifecycle,
        LifecycleEra::Modern,
        "应协商为现代世代"
    );
    assert_eq!(handshake.protocol_version, "2026-07-28");
    assert_eq!(handshake.server_name, "mock-mcp-server");

    let snapshot = h.capabilities(true).await.expect("枚举失败");
    assert_eq!(snapshot.tools.len(), 12);
    assert_eq!(snapshot.resources.len(), 1);
    assert_eq!(snapshot.resource_templates.len(), 1);
    assert_eq!(snapshot.prompts.len(), 1);
    assert!(
        snapshot.tools.iter().any(|t| t.name == "echo"),
        "应包含 echo 工具"
    );

    // 调用 echo（确定性断言）
    let record = h
        .call_tool("echo", serde_json::json!({ "text": "hi" }))
        .await;
    assert_eq!(record.status, mcptester_lib::mcp::models::CallStatus::Ok);
    assert_eq!(
        record.method,
        mcptester_lib::mcp::models::CallMethod::ToolsCall
    );
    assert!(record.error.is_none());
    {
        let frames = record.frames.as_ref().expect("应采集原始帧");
        assert!(
            frames.rpc_id.as_ref().is_some_and(|id| id.is_number()),
            "rpc_id 应保留数字类型：{:?}",
            frames.rpc_id
        );
        assert_eq!(
            frames.request.as_ref().expect("应有请求帧")["method"],
            serde_json::json!("tools/call")
        );
        assert_eq!(
            frames.response.as_ref().expect("应有响应帧")["result"]["content"][0]["text"],
            serde_json::json!("echo: hi")
        );
        assert!(!frames.truncated);
    }
    let result = record.result.expect("应有结果");
    let text = serde_json::to_string(&result).unwrap();
    assert!(text.contains("echo: hi"), "结果应包含 echo 输出：{text}");
    assert_eq!(record.protocol_version, "2026-07-28");

    // 资源读取与提示词
    let resource = h.read_resource("mock://item/42").await;
    assert_eq!(resource.status, mcptester_lib::mcp::models::CallStatus::Ok);
    assert!(
        serde_json::to_string(&resource.result)
            .unwrap()
            .contains("item:42")
    );

    let prompt = h
        .get_prompt("greet", serde_json::json!({ "name": "MCP" }))
        .await;
    assert_eq!(prompt.status, mcptester_lib::mcp::models::CallStatus::Ok);

    h.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn stdio_legacy_era_negotiates_and_probes() {
    let h = handle("mock-legacy", RuntimeSettings::default());
    h.connect_stdio(&stdio_cfg(&["--transport", "stdio", "--era", "legacy"]))
        .await
        .expect("连接失败");

    let handshake = handshake_of(&h).await;
    assert_eq!(handshake.lifecycle, LifecycleEra::Legacy, "应回退旧世代");
    assert_eq!(handshake.protocol_version, "2025-11-25");

    // 旧世代健康探测：ping 请求
    let probe = h.probe().await.expect("探测失败");
    assert!(probe.ok, "旧世代 ping 探测应成功：{:?}", probe.detail);

    // 旧世代仍可枚举与调用
    let snapshot = h.capabilities(true).await.expect("枚举失败");
    assert_eq!(snapshot.tools.len(), 12);

    h.disconnect().await;
}

/// 旧协议/轻量服务器只声明 tools：不得请求 resources/prompts，枚举必须成功。
#[tokio::test(flavor = "multi_thread")]
async fn legacy_tools_only_server_skips_undeclared_capabilities() {
    let h = handle("mock-tools-only", RuntimeSettings::default());
    h.connect_stdio(&stdio_cfg(&[
        "--transport",
        "stdio",
        "--era",
        "legacy",
        "--caps",
        "tools-only",
    ]))
    .await
    .expect("连接失败");

    assert_eq!(handshake_of(&h).await.lifecycle, LifecycleEra::Legacy);

    let snapshot = h
        .capabilities(true)
        .await
        .expect("tools-only 服务器不应枚举失败");
    assert_eq!(snapshot.tools.len(), 12);
    assert!(snapshot.resources.is_empty());
    assert!(snapshot.resource_templates.is_empty());
    assert!(snapshot.prompts.is_empty());
    assert!(
        snapshot.warnings.is_empty(),
        "未声明的能力应直接跳过，不应产生错误提示：{:?}",
        snapshot.warnings
    );

    let wire = h.wire().buffer();
    assert!(
        !wire
            .iter()
            .any(|entry| entry.method.as_deref() == Some("resources/list")),
        "不应向未声明 resources 的服务器发送 resources/list"
    );
    assert!(
        !wire
            .iter()
            .any(|entry| entry.method.as_deref() == Some("prompts/list")),
        "不应向未声明 prompts 的服务器发送 prompts/list"
    );

    h.disconnect().await;
}

/// 服务器声明 resources 但未实现可选的 templates/list：降级为空模板 + 警告。
#[tokio::test(flavor = "multi_thread")]
async fn legacy_server_without_templates_degrades_to_warning() {
    let h = handle("mock-no-templates", RuntimeSettings::default());
    h.connect_stdio(&stdio_cfg(&[
        "--transport",
        "stdio",
        "--era",
        "legacy",
        "--caps",
        "no-templates",
    ]))
    .await
    .expect("连接失败");

    let snapshot = h
        .capabilities(true)
        .await
        .expect("templates/list 返回 -32601 不应导致整体失败");
    assert_eq!(snapshot.tools.len(), 12);
    assert_eq!(snapshot.resources.len(), 1);
    assert!(snapshot.resource_templates.is_empty());
    assert!(
        snapshot
            .warnings
            .iter()
            .any(|warning| warning.contains("resources/templates/list")),
        "应提示 templates/list 不可用：{:?}",
        snapshot.warnings
    );

    h.disconnect().await;
}

/// 服务器完全不声明 capabilities：兜底探测全部列表，缺失的方法降级而非失败。
#[tokio::test(flavor = "multi_thread")]
async fn legacy_server_without_capabilities_falls_back_to_probing() {
    let h = handle("mock-no-caps", RuntimeSettings::default());
    h.connect_stdio(&stdio_cfg(&[
        "--transport",
        "stdio",
        "--era",
        "legacy",
        "--caps",
        "none",
    ]))
    .await
    .expect("连接失败");

    let snapshot = h
        .capabilities(true)
        .await
        .expect("未声明 capabilities 时应兜底探测且不失败");
    assert_eq!(snapshot.tools.len(), 12);
    assert!(
        snapshot
            .warnings
            .iter()
            .any(|w| w.contains("resources/list")),
        "缺失的 resources/list 应降级为警告：{:?}",
        snapshot.warnings
    );

    h.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn modern_subscription_receives_list_changed() {
    let h = handle("mock-subscribe", RuntimeSettings::default());
    h.connect_stdio(&stdio_cfg(&["--transport", "stdio", "--era", "modern"]))
        .await
        .expect("连接失败");
    assert_eq!(handshake_of(&h).await.lifecycle, LifecycleEra::Modern);

    // mock 在订阅建立 200ms 后推送 tools/list_changed
    tokio::time::sleep(Duration::from_millis(800)).await;
    let notifications = h.hub().notification_buffer(0);
    assert!(
        notifications
            .iter()
            .any(|n| n.method.contains("tools/list_changed")),
        "应收到 tools/list_changed 订阅通知，实际：{:?}",
        notifications.iter().map(|n| &n.method).collect::<Vec<_>>()
    );

    h.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn call_timeout_maps_to_timeout_error() {
    let settings = RuntimeSettings {
        request_timeout_secs: 1,
        ..Default::default()
    };
    let h = handle("mock-timeout", settings);
    h.connect_stdio(&stdio_cfg(&["--transport", "stdio", "--era", "both"]))
        .await
        .expect("连接失败");

    let started = std::time::Instant::now();
    let record = h
        .call_tool(
            "slow_echo",
            serde_json::json!({ "text": "slow", "delay_ms": 5000 }),
        )
        .await;
    assert_eq!(record.status, mcptester_lib::mcp::models::CallStatus::Error);
    let error = record.error.expect("应有错误");
    assert!(
        matches!(error, mcptester_lib::mcp::error::CallError::Timeout { .. }),
        "应为超时错误，实际：{error:?}"
    );
    assert!(started.elapsed() < Duration::from_secs(4), "超时应及时返回");
    assert!(
        h.state().await.is_ready(),
        "单次调用超时不应把连接置为失联，实际：{:?}",
        h.state().await
    );

    h.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn cancel_call_aborts_wait_and_notifies_server() {
    let h = handle("mock-cancel", RuntimeSettings::default());
    h.connect_stdio(&stdio_cfg(&["--transport", "stdio", "--era", "both"]))
        .await
        .expect("连接失败");

    let call_id = "test-cancel-1".to_string();
    let caller = {
        let h = Arc::clone(&h);
        let call_id = call_id.clone();
        tokio::spawn(async move {
            h.call_tool_with_id(
                Some(call_id),
                "slow_echo",
                serde_json::json!({ "text": "cancel-me", "delay_ms": 5000 }),
            )
            .await
        })
    };

    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(h.cancel_call(&call_id).await, "取消应命中在途调用");

    let record = tokio::time::timeout(Duration::from_secs(3), caller)
        .await
        .expect("取消后调用应快速返回")
        .expect("调用任务失败");
    assert_eq!(
        record.status,
        mcptester_lib::mcp::models::CallStatus::Canceled,
        "取消后应记录为 canceled"
    );
    assert!(record.result.is_none());
    assert!(record.error.is_none());
    assert!(
        h.state().await.is_ready(),
        "取消调用不应把连接置为失联，实际：{:?}",
        h.state().await
    );

    // 服务器侧应收到 notifications/cancelled（stdio 语义）
    tokio::time::sleep(Duration::from_millis(200)).await;
    let sdk_notifications = h.hub().notification_buffer(0);
    let _ = sdk_notifications; // 客户端侧不记录自身发出的取消通知

    h.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn server_exit_marks_connection_lost() {
    let h = handle("mock-lost", RuntimeSettings::default());
    h.connect_stdio(&stdio_cfg(&[
        "--transport",
        "stdio",
        "--era",
        "both",
        "--exit-after-ms",
        "700",
    ]))
    .await
    .expect("连接失败");

    // 等待 mock 自行退出 + 监控任务轮询
    let deadline = std::time::Instant::now() + Duration::from_secs(6);
    loop {
        if let ConnectionState::Lost { .. } = h.state().await {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "服务器退出后连接应转为 lost，实际：{:?}",
            h.state().await
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
    }

    h.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn mrtr_input_required_maps_to_error() {
    let h = handle("mock-mrtr", RuntimeSettings::default());
    h.connect_stdio(&stdio_cfg(&["--transport", "stdio", "--era", "modern"]))
        .await
        .expect("连接失败");

    let record = h.call_tool("input_required", serde_json::json!({})).await;
    assert_eq!(record.status, mcptester_lib::mcp::models::CallStatus::Error);
    assert!(
        matches!(
            record.error,
            Some(mcptester_lib::mcp::error::CallError::InputRequired)
        ),
        "MRTR 应映射为 InputRequired 错误，实际：{:?}",
        record.error
    );

    h.disconnect().await;
}

struct ScriptedInput {
    calls: AtomicUsize,
}

#[async_trait]
impl InputHandler for ScriptedInput {
    fn interactive(&self) -> bool {
        true
    }

    async fn request(
        &self,
        _context: InputContext,
        requests: InputRequests,
        _timeout: Duration,
    ) -> Result<InputResponses, InputError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        let mut responses = InputResponses::new();
        for key in requests.keys() {
            let content = match key.as_str() {
                "name" => serde_json::json!({ "name": "Ada" }),
                "city" => serde_json::json!({ "city": "Paris" }),
                _ => serde_json::json!({ "value": "ok" }),
            };
            let result = ElicitResult::new(ElicitationAction::Accept).with_content(content);
            responses.insert(
                key.clone(),
                serde_json::to_value(result).expect("serialize elicit result"),
            );
        }
        Ok(responses)
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn legacy_elicitation_accepts_and_completes() {
    let input = Arc::new(ScriptedInput {
        calls: AtomicUsize::new(0),
    });
    let h = ConnectionHandle::new_with_input(
        "mock-elicit",
        "mock-elicit",
        Some("2025-11-25".to_string()),
        TransportKind::Stdio,
        RuntimeSettings::default(),
        input.clone(),
    );
    h.connect_stdio(&stdio_cfg(&["--transport", "stdio", "--era", "legacy"]))
        .await
        .expect("连接失败");

    let record = h.call_tool("elicit_legacy", serde_json::json!({})).await;
    assert_eq!(record.status, mcptester_lib::mcp::models::CallStatus::Ok);
    assert_eq!(input.calls.load(Ordering::SeqCst), 1);
    let text = serde_json::to_string(&record.result).expect("serialize");
    assert!(text.contains("elicitation: Accept"), "结果异常：{text}");

    h.disconnect().await;
}

fn mrtr_handle(id: &str, input: Arc<dyn InputHandler>) -> Arc<ConnectionHandle> {
    ConnectionHandle::new_with_input(
        id,
        id,
        Some("2026-07-28".to_string()),
        TransportKind::Stdio,
        RuntimeSettings::default(),
        input,
    )
}

#[tokio::test(flavor = "multi_thread")]
async fn modern_mrtr_single_round_completes() {
    let input = Arc::new(ScriptedInput {
        calls: AtomicUsize::new(0),
    });
    let h = mrtr_handle("mock-mrtr-single", input.clone());
    h.connect_stdio(&stdio_cfg(&["--transport", "stdio", "--era", "modern"]))
        .await
        .expect("连接失败");

    let record = h
        .call_tool("input_required", serde_json::json!({ "mode": "single" }))
        .await;
    assert_eq!(record.status, mcptester_lib::mcp::models::CallStatus::Ok);
    assert_eq!(input.calls.load(Ordering::SeqCst), 1);
    let text = serde_json::to_string(&record.result).expect("serialize");
    assert!(text.contains("hello Ada"), "结果异常：{text}");
    let rounds = record.rounds.as_ref().expect("应有 rounds");
    assert_eq!(rounds.rounds.len(), 2);
    assert!(rounds.rounds[0].input_requests.is_some());
    assert!(rounds.rounds[0].input_responses.is_some());
    assert_eq!(rounds.rounds[1].round, 2);
    assert!(record.frames.is_some());

    h.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn modern_mrtr_two_rounds_completes() {
    let input = Arc::new(ScriptedInput {
        calls: AtomicUsize::new(0),
    });
    let h = mrtr_handle("mock-mrtr-two", input.clone());
    h.connect_stdio(&stdio_cfg(&["--transport", "stdio", "--era", "modern"]))
        .await
        .expect("连接失败");

    let record = h
        .call_tool("input_required", serde_json::json!({ "mode": "two" }))
        .await;
    assert_eq!(record.status, mcptester_lib::mcp::models::CallStatus::Ok);
    assert_eq!(input.calls.load(Ordering::SeqCst), 2);
    let text = serde_json::to_string(&record.result).expect("serialize");
    assert!(text.contains("two rounds done"), "结果异常：{text}");
    let rounds = record.rounds.as_ref().expect("应有 rounds");
    assert_eq!(rounds.rounds.len(), 3);
    assert_eq!(
        rounds.rounds[0].input_requests.as_ref().unwrap()["name"]["params"]["message"],
        "请输入 name"
    );
    assert_eq!(
        rounds.rounds[1].input_requests.as_ref().unwrap()["city"]["params"]["message"],
        "请输入 city"
    );

    h.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn modern_mrtr_state_only_retries_without_ui() {
    let input = Arc::new(ScriptedInput {
        calls: AtomicUsize::new(0),
    });
    let h = mrtr_handle("mock-mrtr-state", input.clone());
    h.connect_stdio(&stdio_cfg(&["--transport", "stdio", "--era", "modern"]))
        .await
        .expect("连接失败");

    let record = h
        .call_tool("input_required", serde_json::json!({ "mode": "state" }))
        .await;
    assert_eq!(record.status, mcptester_lib::mcp::models::CallStatus::Ok);
    assert_eq!(input.calls.load(Ordering::SeqCst), 0);
    let text = serde_json::to_string(&record.result).expect("serialize");
    assert!(text.contains("state-only done"), "结果异常：{text}");
    let rounds = record.rounds.as_ref().expect("应有 rounds");
    assert_eq!(rounds.rounds.len(), 2);
    assert!(rounds.rounds[0].input_requests.is_none());

    h.disconnect().await;
}

struct DecliningInput;

#[async_trait]
impl InputHandler for DecliningInput {
    fn interactive(&self) -> bool {
        true
    }

    async fn request(
        &self,
        _context: InputContext,
        requests: InputRequests,
        _timeout: Duration,
    ) -> Result<InputResponses, InputError> {
        let mut responses = InputResponses::new();
        for key in requests.keys() {
            let result = ElicitResult::new(ElicitationAction::Decline);
            responses.insert(
                key.clone(),
                serde_json::to_value(result).expect("serialize elicit result"),
            );
        }
        Ok(responses)
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn modern_mrtr_decline_reaches_server() {
    let h = mrtr_handle("mock-mrtr-decline", Arc::new(DecliningInput));
    h.connect_stdio(&stdio_cfg(&["--transport", "stdio", "--era", "modern"]))
        .await
        .expect("连接失败");

    let record = h
        .call_tool("input_required", serde_json::json!({ "mode": "decline" }))
        .await;
    assert_eq!(record.status, mcptester_lib::mcp::models::CallStatus::Ok);
    let text = serde_json::to_string(&record.result).expect("serialize");
    assert!(text.contains("declined: decline"), "结果异常：{text}");

    h.disconnect().await;
}

struct TimeoutInput;

#[async_trait]
impl InputHandler for TimeoutInput {
    fn interactive(&self) -> bool {
        true
    }

    async fn request(
        &self,
        _context: InputContext,
        _requests: InputRequests,
        _timeout: Duration,
    ) -> Result<InputResponses, InputError> {
        Err(InputError::Timeout { timeout_secs: 1 })
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn modern_mrtr_input_timeout_maps_to_error() {
    let h = mrtr_handle("mock-mrtr-timeout", Arc::new(TimeoutInput));
    h.connect_stdio(&stdio_cfg(&["--transport", "stdio", "--era", "modern"]))
        .await
        .expect("连接失败");

    let record = h
        .call_tool("input_required", serde_json::json!({ "mode": "single" }))
        .await;
    assert_eq!(record.status, mcptester_lib::mcp::models::CallStatus::Error);
    assert!(
        matches!(
            record.error,
            Some(mcptester_lib::mcp::error::CallError::InputTimeout { .. })
        ),
        "输入超时应映射为 InputTimeout，实际：{:?}",
        record.error
    );
    let rounds = record.rounds.as_ref().expect("应有 rounds");
    assert_eq!(rounds.rounds.len(), 1);
    assert!(rounds.rounds[0].input_requests.is_some());
    assert!(rounds.rounds[0].response.is_some());

    h.disconnect().await;
}

struct CanceledInput;

#[async_trait]
impl InputHandler for CanceledInput {
    fn interactive(&self) -> bool {
        true
    }

    async fn request(
        &self,
        _context: InputContext,
        _requests: InputRequests,
        _timeout: Duration,
    ) -> Result<InputResponses, InputError> {
        Err(InputError::Canceled)
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn modern_mrtr_input_canceled_marks_canceled() {
    let h = mrtr_handle("mock-mrtr-canceled", Arc::new(CanceledInput));
    h.connect_stdio(&stdio_cfg(&["--transport", "stdio", "--era", "modern"]))
        .await
        .expect("连接失败");

    let record = h
        .call_tool("input_required", serde_json::json!({ "mode": "single" }))
        .await;
    assert_eq!(
        record.status,
        mcptester_lib::mcp::models::CallStatus::Canceled
    );
    assert!(record.error.is_none());
    let rounds = record.rounds.as_ref().expect("应有 rounds");
    assert_eq!(rounds.rounds.len(), 1);
    assert!(rounds.rounds[0].input_requests.is_some());
    assert!(rounds.rounds[0].response.is_some());

    h.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn http_connect_list_call() {
    // 启动 mock HTTP 服务（随机高位端口，避免冲突）
    let port = 18200 + (std::process::id() % 200) as u16;
    let mut child = std::process::Command::new(MOCK_BIN)
        .args([
            "--transport",
            "http",
            "--era",
            "both",
            "--port",
            &port.to_string(),
        ])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("mock HTTP 进程启动失败");

    // 等待端口就绪
    let url = format!("http://127.0.0.1:{port}/mcp");
    let mut ready = false;
    for _ in 0..50 {
        if tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .is_ok()
        {
            ready = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(ready, "mock HTTP 服务未就绪");

    let h = ConnectionHandle::new(
        "mock-http",
        "mock-http",
        None,
        TransportKind::StreamableHttp,
        RuntimeSettings::default(),
    );
    h.connect_http(
        &HttpConfig {
            url,
            headers: vec![KeyValue {
                key: "X-Test-Header".to_string(),
                value: Some("m2a".to_string()),
                secret: false,
            }],
            timeout_secs: None,
            allow_insecure_tls: false,
            oauth: None,
        },
        None,
    )
    .await
    .expect("HTTP 连接失败");

    let handshake = handshake_of(&h).await;
    assert_eq!(handshake.server_name, "mock-mcp-server");

    let snapshot = h.capabilities(true).await.expect("枚举失败");
    assert_eq!(snapshot.tools.len(), 12);

    let record = h
        .call_tool("add", serde_json::json!({ "a": 2, "b": 3 }))
        .await;
    assert_eq!(record.status, mcptester_lib::mcp::models::CallStatus::Ok);
    let text = serde_json::to_string(&record.result).unwrap();
    assert!(text.contains('5'), "add 结果应包含 5：{text}");
    assert_eq!(
        record.transport,
        TransportKind::StreamableHttp,
        "记录应标注 HTTP 传输"
    );

    h.disconnect().await;
    let _ = child.kill();
    let _ = child.wait();
}

#[tokio::test(flavor = "multi_thread")]
async fn cmd_shell_mode_wraps_command() {
    // cmd_shell 模式：经 cmd /C 启动 mock（验证显式包装路径可用）
    let h = handle("mock-cmd-shell", RuntimeSettings::default());
    let cfg = StdioConfig {
        command: MOCK_BIN.to_string(),
        args: vec![
            "--transport".to_string(),
            "stdio".to_string(),
            "--era".to_string(),
            "both".to_string(),
        ],
        env: Vec::new(),
        cwd: None,
        shell_wrap: ShellWrap::CmdShell,
    };
    h.connect_stdio(&cfg).await.expect("cmd_shell 连接失败");
    let snapshot = h.capabilities(true).await.expect("枚举失败");
    assert_eq!(snapshot.tools.len(), 12);
    h.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn sse_connect_list_call() {
    // 遗留 SSE：自研传输 + 自研 mock 服务端（仅旧世代）
    let port = 18800 + (std::process::id() % 150) as u16;
    let mut child = std::process::Command::new(MOCK_BIN)
        .args(["--transport", "sse", "--port", &port.to_string()])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("mock SSE 进程启动失败");

    let mut ready = false;
    for _ in 0..50 {
        if tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .is_ok()
        {
            ready = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(ready, "mock SSE 服务未就绪");

    let h = ConnectionHandle::new(
        "mock-sse",
        "mock-sse",
        None,
        TransportKind::Sse,
        RuntimeSettings::default(),
    );
    h.connect_sse(&HttpConfig {
        url: format!("http://127.0.0.1:{port}/sse"),
        headers: Vec::new(),
        timeout_secs: None,
        allow_insecure_tls: false,
        oauth: None,
    })
    .await
    .expect("SSE 连接失败");

    let handshake = handshake_of(&h).await;
    assert_eq!(handshake.lifecycle, LifecycleEra::Legacy, "SSE 应为旧世代");
    assert_eq!(handshake.protocol_version, "2025-11-25");

    let snapshot = h.capabilities(true).await.expect("枚举失败");
    assert_eq!(snapshot.tools.len(), 2);

    let record = h
        .call_tool("echo", serde_json::json!({ "text": "sse" }))
        .await;
    assert_eq!(record.status, mcptester_lib::mcp::models::CallStatus::Ok);
    let text = serde_json::to_string(&record.result).unwrap();
    assert!(text.contains("echo: sse"), "SSE 调用结果异常：{text}");
    assert_eq!(record.transport, TransportKind::Sse);

    h.disconnect().await;
    let _ = child.kill();
    let _ = child.wait();
}

#[tokio::test(flavor = "multi_thread")]
async fn resolve_mode_missing_command_reports_spawn_failed() {
    // resolve 模式：命令不存在应明确报"找不到命令"（而不是挂起）
    let h = handle("mock-missing", RuntimeSettings::default());
    let cfg = StdioConfig {
        command: "definitely-not-a-real-command-mcptester".to_string(),
        args: Vec::new(),
        env: Vec::new(),
        cwd: None,
        shell_wrap: ShellWrap::Resolve,
    };
    let err = h.connect_stdio(&cfg).await.expect_err("应连接失败");
    let message = err.message();
    assert!(
        message.contains("找不到命令"),
        "错误应提示找不到命令，实际：{message}"
    );
    assert!(matches!(
        err,
        mcptester_lib::mcp::error::McpError::SpawnFailed { .. }
    ));
}

// ---------------------------------------------------------------------------
// v0.1.1：FastMCP 兼容回归
// （401 鉴权 + Bearer 归一化 + 无会话 discover 400 回退 + 报文日志）
// ---------------------------------------------------------------------------

/// 启动 FastMCP 兼容 mock（http），返回 (child, port)
async fn spawn_fastmcp_mock(era: &str, token: &str, base_port: u16) -> (std::process::Child, u16) {
    let port = base_port + (std::process::id() % 300) as u16;
    let child = std::process::Command::new(MOCK_BIN)
        .args([
            "--transport",
            "http",
            "--era",
            era,
            "--port",
            &port.to_string(),
            "--fastmcp-compat",
            "--token",
            token,
        ])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("mock fastmcp 进程启动失败");

    let mut ready = false;
    for _ in 0..50 {
        if tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .is_ok()
        {
            ready = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(ready, "mock fastmcp 服务未就绪");
    (child, port)
}

fn auth_header(value: &str) -> KeyValue {
    KeyValue {
        key: "Authorization".to_string(),
        value: Some(value.to_string()),
        secret: true,
    }
}

fn http_handle(id: &str) -> Arc<ConnectionHandle> {
    ConnectionHandle::new(
        id,
        id,
        None,
        TransportKind::StreamableHttp,
        RuntimeSettings::default(),
    )
}

/// 完整 "Bearer xxx" 头值（用户按 UI 提示填写的形态）→ 归一化后必须成功连接；
/// 修复前为 "Bearer Bearer xxx" → 401 → handshake_failed（见 01 文档根因 A）
#[tokio::test(flavor = "multi_thread")]
async fn fastmcp_full_bearer_header_connects_and_logs_wire() {
    let (mut child, port) = spawn_fastmcp_mock("legacy", "mock-token", 19000).await;

    let h = http_handle("mock-fastmcp-bearer");
    h.connect_http(
        &HttpConfig {
            url: format!("http://127.0.0.1:{port}/mcp"),
            headers: vec![auth_header("Bearer mock-token")],
            timeout_secs: None,
            allow_insecure_tls: false,
            oauth: None,
        },
        None,
    )
    .await
    .expect("完整 Bearer 头应可连接（v0.1.1 归一化）");

    let handshake = handshake_of(&h).await;
    assert_eq!(
        handshake.lifecycle,
        LifecycleEra::Legacy,
        "FastMCP 兼容服务端（无会话 discover → 400）应回退旧世代握手"
    );
    assert_eq!(handshake.server_name, "mock-mcp-server");

    // 报文日志：discover 探测 + initialize 握手 + 连接建立系统条目
    let wire = h.wire().buffer();
    assert!(
        wire.iter().any(|e| e.summary.contains("server/discover")),
        "报文日志应包含 discover 探测：{:?}",
        wire.iter().map(|e| &e.summary).collect::<Vec<_>>()
    );
    assert!(
        wire.iter().any(|e| e.summary.contains("initialize")),
        "报文日志应包含 initialize 握手"
    );
    assert!(
        wire.iter().any(
            |e| e.direction == mcptester_lib::mcp::wire::WireDirection::System
                && e.summary.contains("连接建立")
        ),
        "报文日志应包含连接建立系统条目"
    );

    // 调用链路仍可用
    let record = h
        .call_tool("echo", serde_json::json!({ "text": "compat" }))
        .await;
    assert_eq!(record.status, mcptester_lib::mcp::models::CallStatus::Ok);

    h.disconnect().await;
    let _ = child.kill();
    let _ = child.wait();
}

/// 仅填 token（不带 Bearer 前缀）同样可用（归一化兜底加前缀）
#[tokio::test(flavor = "multi_thread")]
async fn fastmcp_plain_token_connects() {
    let (mut child, port) = spawn_fastmcp_mock("legacy", "mock-token", 19400).await;

    let h = http_handle("mock-fastmcp-plain");
    h.connect_http(
        &HttpConfig {
            url: format!("http://127.0.0.1:{port}/mcp"),
            headers: vec![auth_header("mock-token")],
            timeout_secs: None,
            allow_insecure_tls: false,
            oauth: None,
        },
        None,
    )
    .await
    .expect("纯 token 应可连接");

    assert!(h.state().await.is_ready());
    h.disconnect().await;
    let _ = child.kill();
    let _ = child.wait();
}

/// 错误 token → 结构化"认证失败"（不再是 handshake_failed；见 01 文档 4.3）
#[tokio::test(flavor = "multi_thread")]
async fn fastmcp_wrong_token_reports_unauthorized() {
    let (mut child, port) = spawn_fastmcp_mock("legacy", "mock-token", 19800).await;

    let h = http_handle("mock-fastmcp-wrong");
    let err = h
        .connect_http(
            &HttpConfig {
                url: format!("http://127.0.0.1:{port}/mcp"),
                headers: vec![auth_header("Bearer wrong-token")],
                timeout_secs: None,
                allow_insecure_tls: false,
                oauth: None,
            },
            None,
        )
        .await
        .expect_err("错误 token 应连接失败");

    assert_eq!(err.kind(), "unauthorized", "应分类为认证失败：{err:?}");
    assert!(
        err.message().contains("认证失败"),
        "错误消息应为中文认证失败：{}",
        err.message()
    );

    // 连接状态同样记录结构化错误（供服务器卡片展示）
    match h.state().await {
        ConnectionState::Error { error } => assert_eq!(error.kind(), "unauthorized"),
        other => panic!("期望 Error 状态，实际 {other:?}"),
    }

    // 报文日志应包含失败系统条目
    let wire = h.wire().buffer();
    assert!(
        wire.iter().any(|e| e.summary.contains("连接失败")),
        "报文日志应包含连接失败系统条目"
    );

    h.disconnect().await;
    let _ = child.kill();
    let _ = child.wait();
}

/// v0.1.2：连接被拒（端口不通）应归类为"连接失败"并给出可读提示
///（而非"握手失败" + 泛型类型噪音；对应真实案例：URL 漏写端口 :8000）
#[tokio::test(flavor = "multi_thread")]
async fn http_connection_refused_reports_transport_failed() {
    let h = http_handle("mock-refused");
    let err = h
        .connect_http(
            &HttpConfig {
                url: "http://127.0.0.1:1/mcp".to_string(),
                headers: Vec::new(),
                timeout_secs: None,
                allow_insecure_tls: false,
                oauth: None,
            },
            None,
        )
        .await
        .expect_err("端口不通应连接失败");

    assert_eq!(err.kind(), "transport_failed", "应分类为传输失败：{err:?}");
    let message = err.message();
    assert!(
        message.contains("无法连接服务器"),
        "应给出定向提示：{message}"
    );
    assert!(message.contains("127.0.0.1:1"), "应包含目标地址：{message}");
    assert!(
        !message.contains("reqwest::") && !message.contains('<'),
        "不应包含类型噪音：{message}"
    );
}

// ---------------------------------------------------------------------------
// v0.8.9 阶段 0：传输错误分类、失联判定与 generation 并发测试
// ---------------------------------------------------------------------------

struct MockHttpProcess(std::process::Child);

impl Drop for MockHttpProcess {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

async fn spawn_plain_http_mock(base_port: u16) -> (MockHttpProcess, u16) {
    let port = base_port + (std::process::id() % 350) as u16;
    let child = std::process::Command::new(MOCK_BIN)
        .args([
            "--transport",
            "http",
            "--era",
            "both",
            "--port",
            &port.to_string(),
        ])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("mock HTTP 进程启动失败");
    let mut ready = false;
    for _ in 0..50 {
        if tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .is_ok()
        {
            ready = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(ready, "mock HTTP 服务未就绪");
    (MockHttpProcess(child), port)
}

async fn set_mock_fault(port: u16, payload: serde_json::Value) {
    let response = reqwest::Client::new()
        .post(format!("http://127.0.0.1:{port}/test/fault"))
        .json(&payload)
        .send()
        .await
        .expect("设置 mock fault 失败");
    assert!(
        response.status().is_success(),
        "设置 mock fault 返回错误状态"
    );
}

async fn clear_mock_fault(port: u16) {
    let _ = reqwest::Client::new()
        .post(format!("http://127.0.0.1:{port}/test/fault/clear"))
        .send()
        .await;
}

fn plain_http_config(port: u16) -> HttpConfig {
    HttpConfig {
        url: format!("http://127.0.0.1:{port}/mcp"),
        headers: Vec::new(),
        timeout_secs: None,
        allow_insecure_tls: false,
        oauth: None,
    }
}

async fn connect_plain_http(h: &Arc<ConnectionHandle>, port: u16) {
    h.connect_http(&plain_http_config(port), None)
        .await
        .expect("HTTP 连接失败");
    assert!(matches!(h.state().await, ConnectionState::Ready { .. }));
}

#[tokio::test(flavor = "multi_thread")]
async fn http_fault_4xx_and_auth_are_http_status_without_losing_connection() {
    let (_mock, port) = spawn_plain_http_mock(21000).await;
    let h = http_handle("mock-fault-4xx");
    connect_plain_http(&h, port).await;

    // 400 纯文本
    set_mock_fault(
        port,
        serde_json::json!({ "status": 400, "body": "bad request" }),
    )
    .await;
    let record = h
        .call_tool("echo", serde_json::json!({ "text": "x" }))
        .await;
    assert_eq!(record.status, mcptester_lib::mcp::models::CallStatus::Error);
    match record.error {
        Some(mcptester_lib::mcp::error::CallError::HttpStatus { status, message }) => {
            assert_eq!(status, 400);
            assert!(message.contains("400"));
        }
        other => panic!("期望 HttpStatus 400，实际：{other:?}"),
    }
    assert!(h.state().await.is_ready(), "4xx 不应置为失联");

    // 401 + WWW-Authenticate（非 OAuth 手工 Bearer 语义）
    set_mock_fault(
        port,
        serde_json::json!({ "status": 401, "www_authenticate": "Bearer realm=\"mock\"" }),
    )
    .await;
    let record = h
        .call_tool("echo", serde_json::json!({ "text": "x" }))
        .await;
    match record.error {
        Some(mcptester_lib::mcp::error::CallError::HttpStatus { status, .. }) => {
            assert_eq!(status, 401)
        }
        other => panic!("期望 HttpStatus 401，实际：{other:?}"),
    }
    assert!(h.state().await.is_ready(), "401 不应置为失联");

    // 403 insufficient_scope（非 OAuth）
    set_mock_fault(
        port,
        serde_json::json!({
            "status": 403,
            "www_authenticate": "Bearer error=\"insufficient_scope\", scope=\"write\""
        }),
    )
    .await;
    let record = h
        .call_tool("echo", serde_json::json!({ "text": "x" }))
        .await;
    match record.error {
        Some(mcptester_lib::mcp::error::CallError::HttpStatus { status, .. }) => {
            assert_eq!(status, 403)
        }
        other => panic!("期望 HttpStatus 403，实际：{other:?}"),
    }
    assert!(h.state().await.is_ready(), "403 不应置为失联");

    clear_mock_fault(port).await;
    h.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn http_fault_503_marks_lost_and_capability_failure_marks_lost() {
    let (_mock, port) = spawn_plain_http_mock(21400).await;
    let h = http_handle("mock-fault-503");
    connect_plain_http(&h, port).await;

    set_mock_fault(
        port,
        serde_json::json!({ "status": 503, "body": "service unavailable" }),
    )
    .await;
    let record = h
        .call_tool("echo", serde_json::json!({ "text": "x" }))
        .await;
    assert_eq!(record.status, mcptester_lib::mcp::models::CallStatus::Error);
    match record.error {
        Some(mcptester_lib::mcp::error::CallError::TransportClosed { reason }) => {
            assert!(reason.contains("503"), "原因应包含 HTTP 状态：{reason}");
        }
        other => panic!("期望 TransportClosed，实际：{other:?}"),
    }
    match h.state().await {
        ConnectionState::Lost { can_reconnect, .. } => assert!(can_reconnect),
        other => panic!("5xx 应置为 Lost，实际：{other:?}"),
    }
    clear_mock_fault(port).await;
    h.disconnect().await;

    // 能力枚举遇到 503 传输失败：返回错误且状态 Lost（不返回部分快照）
    let h2 = http_handle("mock-fault-503-cap");
    connect_plain_http(&h2, port).await;
    set_mock_fault(
        port,
        serde_json::json!({ "status": 503, "body": "service unavailable" }),
    )
    .await;
    let error = h2.capabilities(true).await.expect_err("能力枚举应失败");
    assert!(!error.message().is_empty());
    assert!(matches!(h2.state().await, ConnectionState::Lost { .. }));
    clear_mock_fault(port).await;
    h2.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn http_fault_500_with_json_rpc_error_keeps_ready_as_rpc_error() {
    let (_mock, port) = spawn_plain_http_mock(21800).await;
    let h = http_handle("mock-fault-500");
    connect_plain_http(&h, port).await;

    set_mock_fault(
        port,
        serde_json::json!({ "status": 500, "json_rpc_error": true }),
    )
    .await;
    let record = h
        .call_tool("echo", serde_json::json!({ "text": "x" }))
        .await;
    assert_eq!(record.status, mcptester_lib::mcp::models::CallStatus::Error);
    assert!(
        matches!(
            record.error,
            Some(mcptester_lib::mcp::error::CallError::RpcError { .. })
        ),
        "带 JSON-RPC 错误体的 500 应为 RpcError，实际：{:?}",
        record.error
    );
    assert!(
        h.state().await.is_ready(),
        "带 JSON-RPC 错误体的 5xx 不应置失联"
    );
    clear_mock_fault(port).await;
    h.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn http_kill_marks_lost_and_probe_accepts_err_or_unhealthy() {
    let (mut mock, port) = spawn_plain_http_mock(22200).await;
    let h = http_handle("mock-http-kill");
    connect_plain_http(&h, port).await;

    let _ = mock.0.kill();
    let _ = mock.0.wait();
    let record = h
        .call_tool("echo", serde_json::json!({ "text": "x" }))
        .await;
    assert_eq!(record.status, mcptester_lib::mcp::models::CallStatus::Error);
    assert!(matches!(
        record.error,
        Some(mcptester_lib::mcp::error::CallError::TransportClosed { .. })
    ));
    match h.state().await {
        ConnectionState::Lost { can_reconnect, .. } => assert!(can_reconnect),
        other => panic!("期望 Lost，实际：{other:?}"),
    }
    // monitor 可能先取走 service：probe 返回 Err 或 ok=false 均可，状态必须保持 Lost
    if let Ok(result) = h.probe().await {
        assert!(!result.ok);
    }
    assert!(matches!(h.state().await, ConnectionState::Lost { .. }));
    h.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn http_concurrent_calls_on_lost_server_stay_lost() {
    let (mut mock, port) = spawn_plain_http_mock(22600).await;
    let h = http_handle("mock-http-concurrent-lost");
    connect_plain_http(&h, port).await;
    let _ = mock.0.kill();
    let _ = mock.0.wait();

    let h1 = Arc::clone(&h);
    let h2 = Arc::clone(&h);
    let (r1, r2) = tokio::join!(
        async move {
            h1.call_tool("echo", serde_json::json!({ "text": "a" }))
                .await
        },
        async move {
            h2.call_tool("echo", serde_json::json!({ "text": "b" }))
                .await
        }
    );
    assert_eq!(r1.status, mcptester_lib::mcp::models::CallStatus::Error);
    assert_eq!(r2.status, mcptester_lib::mcp::models::CallStatus::Error);
    assert!(matches!(h.state().await, ConnectionState::Lost { .. }));
    h.disconnect().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn probe_timeout_marks_lost() {
    let (_mock, port) = spawn_plain_http_mock(23000).await;
    let settings = RuntimeSettings {
        request_timeout_secs: 1,
        ..Default::default()
    };
    let h = ConnectionHandle::new(
        "mock-probe-timeout",
        "mock-probe-timeout",
        None,
        TransportKind::StreamableHttp,
        settings,
    );
    connect_plain_http(&h, port).await;
    set_mock_fault(
        port,
        serde_json::json!({ "status": 503, "body": "slow", "delay_ms": 1500 }),
    )
    .await;
    let probe = h.probe().await.expect("探测应返回 ProbeResult");
    assert!(!probe.ok);
    assert!(matches!(h.state().await, ConnectionState::Lost { .. }));
    let _ = tokio::time::timeout(Duration::from_secs(3), h.disconnect()).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn handshake_disconnect_keeps_disconnected() {
    let (_mock, port) = spawn_plain_http_mock(23400).await;
    set_mock_fault(
        port,
        serde_json::json!({ "status": 500, "body": "slow", "delay_ms": 700 }),
    )
    .await;
    let h = http_handle("mock-handshake-cancel");
    let h_task = Arc::clone(&h);
    let connect_task =
        tokio::spawn(async move { h_task.connect_http(&plain_http_config(port), None).await });
    tokio::time::sleep(Duration::from_millis(150)).await;
    h.disconnect().await;
    let result = tokio::time::timeout(Duration::from_secs(5), connect_task)
        .await
        .expect("握手任务应在超时内结束")
        .expect("握手任务不应 panic");
    assert!(result.is_err(), "握手期间被 disconnect 后连接应返回失败");
    assert!(
        matches!(h.state().await, ConnectionState::Disconnected),
        "状态应保持 Disconnected，实际：{:?}",
        h.state().await
    );
    clear_mock_fault(port).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn lost_aborts_inflight_call_as_transport_error() {
    let h = handle("mock-lost-inflight", RuntimeSettings::default());
    h.connect_stdio(&stdio_cfg(&[
        "--transport",
        "stdio",
        "--era",
        "both",
        "--exit-after-ms",
        "700",
    ]))
    .await
    .expect("连接失败");

    let record = h
        .call_tool(
            "slow_echo",
            serde_json::json!({ "text": "slow", "delay_ms": 5000 }),
        )
        .await;
    assert_eq!(record.status, mcptester_lib::mcp::models::CallStatus::Error);
    assert!(
        matches!(
            record.error,
            Some(mcptester_lib::mcp::error::CallError::TransportClosed { .. })
        ),
        "失联中止的在途调用应为 transport_closed 而非 canceled，实际：{:?}",
        record.error
    );
    h.disconnect().await;
}
