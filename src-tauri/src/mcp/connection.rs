//! 单服务器连接：生命周期、能力枚举、调用管线（见设计文档 03 第 3/5 节）

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use chrono::Utc;
use rmcp::ClientServiceExt;
use rmcp::model::{
    CallToolRequest, CallToolRequestParams, ClientRequest, GetPromptRequest,
    GetPromptRequestParams, InputResponses, JsonObject, PingRequest, ProgressToken,
    ReadResourceRequest, ReadResourceRequestParams, RequestId, RequestMetaObject, ServerPeerInfo,
    ServerResult, SubscriptionFilter,
};
use rmcp::service::{
    ClientLifecycleMode, Peer, PeerRequestOptions, RoleClient, RunningService, ServiceError,
};
use rmcp::transport::IntoTransport;
use rmcp::transport::auth::{AuthError, AuthorizationManager, WWWAuthenticateParams};
use rmcp::transport::streamable_http_client::StreamableHttpError;
use serde_json::Value;
use tokio::sync::{Mutex, RwLock};
use url::Url;

use crate::i18n;

use super::error::{CallError, McpError};
use super::handler::{AppClientHandler, EventHub};
use super::input::{
    ActiveCall, ActiveCalls, CallInputGuard, INPUT_WAIT_TIMEOUT_SECS, InputContext, InputError,
    InputHandler, RejectInputHandler,
};
use super::models::{
    CallFrames, CallMethod, CallOrigin, CallRecord, CallRound, CallRounds, CallStatus,
    CapabilitySnapshot, ConnectionState, Handshake, HttpConfig, LEGACY_FALLBACK_VERSION,
    LifecycleEra, PREFERRED_PROTOCOL_VERSIONS, ProbeResult, PromptArgument, PromptInfo,
    ResourceInfo, ResourceTemplateInfo, RuntimeSettings, ServerInput, StdioConfig, ToolInfo,
    TransportKind,
};
use super::oauth::AuthStateSink;
use super::transport;
use super::wire::{CapturedExchange, WireLog, WireTransport};

/// 在途调用条目（取消 = 中止本地等待 + 发送取消通知）
struct InFlight {
    /// 等待网络响应时有值；等待用户输入时为 None
    abort: Option<tokio::task::AbortHandle>,
    /// 本轮 JSON-RPC id；等待输入时保留上一轮 id，用于取消通知
    rpc_id: Option<RequestId>,
    canceled: Arc<std::sync::atomic::AtomicBool>,
}

/// 结构化 OAuth `WWW-Authenticate` 挑战（v0.3.1）
#[derive(Clone, Debug)]
pub struct OAuthChallenge {
    pub raw: String,
    pub error: Option<String>,
    pub required_scope: Option<String>,
    pub resource_metadata_url: Option<String>,
}

impl OAuthChallenge {
    pub fn from_header(raw: &str, base_url: Option<&Url>) -> Self {
        let fallback = Url::parse("http://localhost/").expect("固定 URL 解析失败");
        let params = WWWAuthenticateParams::parse(raw, base_url.unwrap_or(&fallback));
        Self {
            raw: raw.to_string(),
            error: params.error,
            required_scope: params.scope,
            resource_metadata_url: params.resource_metadata_url.map(|url| url.to_string()),
        }
    }

    pub fn is_insufficient_scope(&self) -> bool {
        self.error.as_deref() == Some("insufficient_scope")
    }
}

/// 单次调用选项（测试运行器使用独立 call_id / timeout / 来源）。
#[derive(Clone, Default)]
pub struct CallOptions {
    pub call_id: Option<String>,
    pub timeout_secs: Option<u64>,
    pub origin: CallOrigin,
    /// 覆盖连接级输入处理器（测试运行器/probe 用拒绝型）
    pub input_handler: Option<Arc<dyn InputHandler>>,
}

impl std::fmt::Debug for CallOptions {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CallOptions")
            .field("call_id", &self.call_id)
            .field("timeout_secs", &self.timeout_secs)
            .field("origin", &self.origin)
            .field("input_handler", &self.input_handler.is_some())
            .finish()
    }
}

/// MRTR 最大轮数（与 rmcp DEFAULT_MRTR_MAX_ROUNDS 一致）
const MAX_MRTR_ROUNDS: u32 = 10;
/// 多轮记录总量预算（rounds + server_inputs）
const ROUNDS_MAX_BYTES: usize = 8 * 1024 * 1024;
/// 单条旧世代服务器输入上限
const SERVER_INPUT_MAX_BYTES: usize = 256 * 1024;

/// 可重复构造的调用请求（每轮带 inputResponses / requestState）
#[derive(Clone)]
enum InvocationSpec {
    Tool {
        name: String,
        arguments: Option<JsonObject>,
    },
    Prompt {
        name: String,
        arguments: Option<JsonObject>,
    },
    Resource {
        uri: String,
    },
}

impl InvocationSpec {
    fn build(
        &self,
        input_responses: Option<InputResponses>,
        request_state: Option<String>,
    ) -> ClientRequest {
        match self {
            InvocationSpec::Tool { name, arguments } => {
                let mut params = CallToolRequestParams::new(name.clone());
                params.arguments = arguments.clone();
                params.input_responses = input_responses;
                params.request_state = request_state;
                ClientRequest::CallToolRequest(CallToolRequest::new(params))
            }
            InvocationSpec::Prompt { name, arguments } => {
                let mut params = GetPromptRequestParams::new(name.clone());
                params.arguments = arguments.clone();
                params.input_responses = input_responses;
                params.request_state = request_state;
                ClientRequest::GetPromptRequest(GetPromptRequest::new(params))
            }
            InvocationSpec::Resource { uri } => {
                let mut params = ReadResourceRequestParams::new(uri.clone());
                params.input_responses = input_responses;
                params.request_state = request_state;
                ClientRequest::ReadResourceRequest(ReadResourceRequest::new(params))
            }
        }
    }
}

/// 一轮的归属信息（用于组装 CallRound）
struct RoundTrace {
    rpc_id: Option<RequestId>,
    input_requests: Option<Value>,
    input_responses: Option<Value>,
}

enum RoundOutcome {
    Response {
        result: Box<ServerResult>,
        rpc_id: Option<RequestId>,
    },
    Canceled {
        rpc_id: Option<RequestId>,
    },
    Error {
        error: CallError,
        rpc_id: Option<RequestId>,
    },
}

/// 连接句柄（每个服务器一个；内部状态并发安全）
pub struct ConnectionHandle {
    pub server_id: String,
    pub server_name: String,
    pub protocol_version_pin: Option<String>,
    transport_kind: RwLock<TransportKind>,
    hub: Arc<EventHub>,
    /// 线上报文日志（v0.1.1；所有传输统一在 Transport 层采集）
    wire: Arc<WireLog>,
    /// 交互输入处理器（v0.6.0；默认拒绝，manager/UI 用 UiInputHandler）
    input: Arc<dyn InputHandler>,
    /// 进行中的调用（旧世代 elicitation 归属）
    active_calls: Arc<ActiveCalls>,
    settings: RuntimeSettings,
    /// 连接代际：每次 start/disconnect 递增，旧代际错误不得影响新连接
    generation: AtomicU64,
    /// 状态与 service 所有权迁移锁（锁顺序：transition → service → inflight）
    transition_lock: Mutex<()>,
    state: RwLock<ConnectionState>,
    service: Mutex<Option<RunningService<RoleClient, AppClientHandler>>>,
    capabilities: RwLock<Option<CapabilitySnapshot>>,
    inflight: Mutex<std::collections::HashMap<String, InFlight>>,
    subscription_task: Mutex<Option<tokio::task::JoinHandle<()>>>,
    monitor_task: Mutex<Option<tokio::task::JoinHandle<()>>>,
    /// SSE 传输工作线程（断开时中止）
    sse_workers: Mutex<Vec<tokio::task::JoinHandle<()>>>,
    /// 当前连接是否使用 OAuth（决定 401 错误分类）
    oauth_enabled: AtomicBool,
    /// 当前 HTTP 资源 URL（用于解析相对 resource_metadata）
    http_url: Mutex<Option<Url>>,
    /// 最近一次 OAuth 挑战（登录命令读取）
    last_oauth_challenge: Mutex<Option<OAuthChallenge>>,
    /// 连接层认证失效回调（清 token cache / has_token）
    auth_state: tokio::sync::RwLock<Option<Arc<dyn AuthStateSink>>>,
}

impl ConnectionHandle {
    pub fn new(
        server_id: impl Into<String>,
        server_name: impl Into<String>,
        protocol_version_pin: Option<String>,
        transport_kind: TransportKind,
        settings: RuntimeSettings,
    ) -> Arc<Self> {
        Self::new_with_input(
            server_id,
            server_name,
            protocol_version_pin,
            transport_kind,
            settings,
            Arc::new(RejectInputHandler::new()),
        )
    }

    /// 带输入处理器创建（manager 注入 UiInputHandler；测试可注入脚本 handler）
    pub fn new_with_input(
        server_id: impl Into<String>,
        server_name: impl Into<String>,
        protocol_version_pin: Option<String>,
        transport_kind: TransportKind,
        settings: RuntimeSettings,
        input: Arc<dyn InputHandler>,
    ) -> Arc<Self> {
        let server_id = server_id.into();
        let hub = EventHub::new(server_id.clone(), &settings);
        let wire = if settings.wire_enabled {
            WireLog::new(settings.wire_buffer_lines, 16 * 1024)
        } else {
            WireLog::disabled()
        };
        Arc::new(Self {
            server_id,
            server_name: server_name.into(),
            protocol_version_pin,
            transport_kind: RwLock::new(transport_kind),
            hub,
            wire,
            input,
            active_calls: Arc::new(ActiveCalls::new()),
            settings,
            generation: AtomicU64::new(0),
            transition_lock: Mutex::new(()),
            state: RwLock::new(ConnectionState::Disconnected),
            service: Mutex::new(None),
            capabilities: RwLock::new(None),
            inflight: Mutex::new(std::collections::HashMap::new()),
            subscription_task: Mutex::new(None),
            monitor_task: Mutex::new(None),
            sse_workers: Mutex::new(Vec::new()),
            oauth_enabled: AtomicBool::new(false),
            http_url: Mutex::new(None),
            last_oauth_challenge: Mutex::new(None),
            auth_state: tokio::sync::RwLock::new(None),
        })
    }

    /// 事件汇聚（stderr / 通知缓冲；UI 事件推送在 M4 接入）
    pub fn hub(&self) -> &Arc<EventHub> {
        &self.hub
    }

    /// 线上报文日志（v0.1.1）
    pub fn wire(&self) -> &Arc<WireLog> {
        &self.wire
    }

    /// 注入连接层认证失效回调（由 ConnectionManager / 测试决定）
    pub async fn set_auth_state_sink(&self, sink: Arc<dyn AuthStateSink>) {
        *self.auth_state.write().await = Some(sink);
    }

    /// 最近一次 OAuth 挑战（401 或 403 step-up）
    pub async fn last_oauth_challenge(&self) -> Option<OAuthChallenge> {
        self.last_oauth_challenge.lock().await.clone()
    }

    fn oauth_enabled(&self) -> bool {
        self.oauth_enabled.load(Ordering::Relaxed)
    }

    /// 当前连接状态
    pub async fn state(&self) -> ConnectionState {
        self.state.read().await.clone()
    }

    /// 当前传输类型
    pub async fn transport_kind(&self) -> TransportKind {
        self.transport_kind.read().await.clone()
    }

    /// 写入连接状态：调用方必须已持有 transition_lock（见 mark_lost_if_current/disconnect/start）
    async fn set_state(&self, state: ConnectionState) {
        *self.state.write().await = state;
    }

    fn current_generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    /// 协商模式：默认 Auto（双世代探测）；`protocol_version_pin` 支持固定现代版本或强制旧世代握手
    fn lifecycle_mode(&self) -> ClientLifecycleMode {
        match self.protocol_version_pin.as_deref() {
            None => ClientLifecycleMode::Auto {
                preferred_versions: PREFERRED_PROTOCOL_VERSIONS.to_vec(),
                legacy_version: Some(LEGACY_FALLBACK_VERSION),
            },
            Some("2026-07-28") => ClientLifecycleMode::Discover {
                preferred_versions: vec![rmcp::model::ProtocolVersion::V_2026_07_28],
            },
            // 其余版本按"强制旧世代 initialize 握手"处理（服务器回显其支持版本）
            Some(_) => ClientLifecycleMode::Initialize,
        }
    }

    /// 连接 stdio 服务器
    pub async fn connect_stdio(self: &Arc<Self>, cfg: &StdioConfig) -> Result<(), McpError> {
        self.oauth_enabled.store(false, Ordering::Relaxed);
        *self.http_url.lock().await = None;
        *self.last_oauth_challenge.lock().await = None;
        *self.transport_kind.write().await = TransportKind::Stdio;
        let transport = transport::stdio::build_stdio(cfg, &self.hub)?;
        self.start(transport).await
    }

    /// 连接 Streamable HTTP 服务器
    ///
    /// OAuth 模式必须传入已初始化的 manager；无 OAuth 保持原 reqwest 路径。
    pub async fn connect_http(
        self: &Arc<Self>,
        cfg: &HttpConfig,
        auth_manager: Option<AuthorizationManager>,
    ) -> Result<(), McpError> {
        *self.transport_kind.write().await = TransportKind::StreamableHttp;
        *self.http_url.lock().await = Url::parse(&cfg.url).ok();
        if cfg.oauth.is_some() {
            let Some(manager) = auth_manager else {
                return Err(McpError::Config {
                    message: i18n::t("connection.oauth_manager_missing"),
                });
            };
            self.oauth_enabled.store(true, Ordering::Relaxed);
            let transport = transport::http::build_http_oauth(
                cfg,
                self.settings.request_timeout_secs,
                manager,
            )?;
            self.start(transport).await
        } else {
            self.oauth_enabled.store(false, Ordering::Relaxed);
            let transport = transport::http::build_http(cfg, self.settings.request_timeout_secs)?;
            self.start(transport).await
        }
    }

    /// 连接遗留 HTTP+SSE 服务器（规范已弃用，兼容旧服务器）
    pub async fn connect_sse(self: &Arc<Self>, cfg: &HttpConfig) -> Result<(), McpError> {
        if cfg.oauth.is_some() {
            return Err(McpError::Config {
                message: i18n::t("server.oauth_sse_unsupported"),
            });
        }
        self.oauth_enabled.store(false, Ordering::Relaxed);
        *self.http_url.lock().await = None;
        *self.last_oauth_challenge.lock().await = None;
        *self.transport_kind.write().await = TransportKind::Sse;
        let transport =
            transport::sse::build_sse(cfg, self.settings.request_timeout_secs, &self.hub)?;
        *self.sse_workers.lock().await = transport.workers;
        self.start((transport.sink, transport.stream)).await
    }

    /// 建立生命周期（连接 + 协商）并启动监控/订阅
    async fn start<T, E, A>(self: &Arc<Self>, transport: T) -> Result<(), McpError>
    where
        T: IntoTransport<RoleClient, E, A>,
        E: std::error::Error + Send + Sync + 'static,
    {
        // 1) 开始：transition_lock 内递增代际、清理旧 service/任务、置 Connecting
        let (generation, old_service) = {
            let _guard = self.transition_lock.lock().await;
            if let Some(task) = self.subscription_task.lock().await.take() {
                task.abort();
            }
            if let Some(task) = self.monitor_task.lock().await.take() {
                task.abort();
            }
            // 注意：connect_sse 在 start 前写入本次 SSE 工作线程，这里不能清 sse_workers；
            // 旧连接的 SSE 工作线程由 disconnect/mark_lost 清理。
            let old_service = self.service.lock().await.take();
            let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
            self.set_state(ConnectionState::Connecting).await;
            (generation, old_service)
        };
        drop(old_service);

        let handler = AppClientHandler::new(
            Arc::clone(&self.hub),
            self.server_name.clone(),
            Arc::clone(&self.input),
            Arc::clone(&self.active_calls),
        );
        let mode = self.lifecycle_mode();
        // v0.1.1：统一在 Transport 层采集线上报文（三传输全覆盖）
        let inner = transport.into_transport();
        let transport = WireTransport::new(inner, Arc::clone(&self.wire));
        let init = handler.serve_with_lifecycle(transport, mode);
        let connect_timeout = Duration::from_secs(self.settings.connect_timeout_secs.max(1));

        let service = match tokio::time::timeout(connect_timeout, init).await {
            Err(_) => {
                let err = McpError::ConnectTimeout {
                    timeout_secs: self.settings.connect_timeout_secs,
                };
                let _guard = self.transition_lock.lock().await;
                if self.current_generation() == generation
                    && matches!(*self.state.read().await, ConnectionState::Connecting)
                {
                    self.wire.push_system(i18n::ta(
                        "connection.connect_failed",
                        &[("error", err.message())],
                    ));
                    self.set_state(ConnectionState::Error { error: err.clone() })
                        .await;
                }
                return Err(err);
            }
            Ok(Err(e)) => {
                let base = self.http_url.lock().await.clone();
                let challenge = e
                    .auth_challenge()
                    .map(|raw| OAuthChallenge::from_header(raw, base.as_ref()));
                let err = map_initialize_error(&e, self.oauth_enabled(), base.as_ref());
                let _guard = self.transition_lock.lock().await;
                if self.current_generation() == generation
                    && matches!(*self.state.read().await, ConnectionState::Connecting)
                {
                    if let Some(challenge) = challenge {
                        *self.last_oauth_challenge.lock().await = Some(challenge);
                    }
                    self.wire.push_system(i18n::ta(
                        "connection.connect_failed",
                        &[("error", err.message())],
                    ));
                    self.set_state(ConnectionState::Error { error: err.clone() })
                        .await;
                }
                return Err(err);
            }
            Ok(Ok(service)) => service,
        };

        let handshake = build_handshake(service.peer().peer_info().as_deref());
        let era = handshake.lifecycle.clone();

        // 现代世代：订阅列表变更在 Ready 可见前完成（失败仅告警，不阻断连接）
        let subscription_task = if era == LifecycleEra::Modern {
            match self.subscribe_list_changed_peer(&service).await {
                Ok(task) => Some(task),
                Err(e) => {
                    tracing::warn!(server_id = %self.server_id, error = %e, "列表变更订阅失败");
                    self.hub.push_notification(
                        "mcp/notice",
                        serde_json::json!({
                            "message": i18n::ta(
                                "connection.subscribe_failed",
                                &[("error", e.to_string())],
                            )
                        }),
                    );
                    None
                }
            }
        } else {
            None
        };

        let mut service_opt = Some(service);
        let mut subscription_opt = subscription_task;
        let committed = {
            let _guard = self.transition_lock.lock().await;
            if self.current_generation() == generation
                && matches!(*self.state.read().await, ConnectionState::Connecting)
            {
                *self.service.lock().await = service_opt.take();
                if let Some(task) = subscription_opt.take()
                    && let Some(old) = self.subscription_task.lock().await.replace(task)
                {
                    old.abort();
                }
                self.start_monitor_locked(generation).await;
                self.set_state(ConnectionState::Ready {
                    handshake: handshake.clone(),
                })
                .await;
                *self.last_oauth_challenge.lock().await = None;
                self.wire.push_system(i18n::ta(
                    "connection.connected_detail",
                    &[
                        ("name", handshake.server_name.clone()),
                        ("version", handshake.server_version.clone()),
                        ("protocol", handshake.protocol_version.clone()),
                        (
                            "generation",
                            match era {
                                LifecycleEra::Modern => i18n::t("server.modern"),
                                LifecycleEra::Legacy => i18n::t("server.legacy"),
                            },
                        ),
                    ],
                ));
                true
            } else {
                false
            }
        };
        if !committed {
            if let Some(task) = subscription_opt.take() {
                task.abort();
            }
            if let Some(service) = service_opt.take() {
                let _ = tokio::time::timeout(Duration::from_secs(5), service.cancel()).await;
            }
            return Err(McpError::Internal {
                message: i18n::t("connection.connect_superseded"),
            });
        }

        tracing::info!(
            server_id = %self.server_id,
            protocol = %handshake.protocol_version,
            lifecycle = ?era,
            "MCP 连接建立"
        );
        Ok(())
    }

    /// 断开连接：取消在途调用 → 中止订阅/监控 → 优雅关停（超时由 rmcp 处理）
    pub async fn disconnect(&self) {
        let service = {
            let _guard = self.transition_lock.lock().await;
            self.generation.fetch_add(1, Ordering::SeqCst);
            let service = self.cleanup_connection_locked(true).await;
            if let Some(task) = self.monitor_task.lock().await.take() {
                task.abort();
            }
            *self.last_oauth_challenge.lock().await = None;
            self.set_state(ConnectionState::Disconnected).await;
            self.wire.push_system(i18n::t("connection.disconnected"));
            service
        };
        if let Some(service) = service {
            let _ = tokio::time::timeout(Duration::from_secs(5), service.cancel()).await;
        }
    }

    /// 清理连接资源（调用方必须持有 transition_lock）
    ///
    /// - `mark_canceled=true`：用户主动断开，在途调用记为 canceled；
    /// - `mark_canceled=false`：连接失联，abort 但不置 canceled，使其以 transport_closed 结束。
    async fn cleanup_connection_locked(
        &self,
        mark_canceled: bool,
    ) -> Option<RunningService<RoleClient, AppClientHandler>> {
        let service = self.service.lock().await.take();
        let entries: Vec<InFlight> = self.inflight.lock().await.drain().map(|(_, e)| e).collect();
        for entry in entries {
            if mark_canceled {
                entry.canceled.store(true, Ordering::SeqCst);
            }
            if let Some(abort) = entry.abort {
                abort.abort();
            }
        }
        self.input.connection_closed(&self.server_id);
        self.active_calls.clear();
        *self.capabilities.write().await = None;
        if let Some(task) = self.subscription_task.lock().await.take() {
            task.abort();
        }
        for task in self.sse_workers.lock().await.drain(..) {
            task.abort();
        }
        service
    }

    /// 失败路径/监控共用：原子判定 generation + 状态后置 `Lost` 并清理（幂等，仅一方生效）
    async fn mark_lost_if_current(&self, generation: u64, reason: String) -> bool {
        let service = {
            let _guard = self.transition_lock.lock().await;
            if self.current_generation() != generation {
                return false;
            }
            let state = self.state.read().await.clone();
            match state {
                ConnectionState::Ready { .. } | ConnectionState::Degraded { .. } => {}
                ConnectionState::Error {
                    error: McpError::OAuthRequired { .. },
                } => {
                    // 保留 OAuthRequired 状态，只回收资源
                    let service = self.cleanup_connection_locked(false).await;
                    return service.is_some();
                }
                _ => return false,
            }
            let service = self.cleanup_connection_locked(false).await;
            if service.is_none() {
                return false;
            }
            self.set_state(ConnectionState::Lost {
                reason,
                can_reconnect: true,
            })
            .await;
            self.wire.push_system(i18n::t("connection.lost"));
            tracing::warn!(server_id = %self.server_id, "MCP 连接断开（lost）");
            service
        };
        drop(service);
        true
    }

    /// 服务器进程退出 / 传输关闭监控（绑定 generation）
    async fn start_monitor_locked(self: &Arc<Self>, generation: u64) {
        let this = Arc::clone(self);
        let task = tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(500)).await;
                if this.current_generation() != generation {
                    break;
                }
                let closed = {
                    let guard = this.service.lock().await;
                    match guard.as_ref() {
                        // is_closed：显式关闭/取消；is_transport_closed：服务循环因传输结束而退出（子进程退出等）
                        Some(service) => {
                            service.is_closed() || service.peer().is_transport_closed()
                        }
                        None => break,
                    }
                };
                if closed {
                    this.mark_lost_if_current(generation, i18n::t("connection.closed_by_server"))
                        .await;
                    break;
                }
            }
        });
        if let Some(old) = self.monitor_task.lock().await.replace(task) {
            old.abort();
        }
    }

    /// 现代世代：订阅列表变更（使用传入的 service，不依赖 self.service，可在 Ready 可见前执行）
    async fn subscribe_list_changed_peer(
        &self,
        service: &RunningService<RoleClient, AppClientHandler>,
    ) -> Result<tokio::task::JoinHandle<()>, McpError> {
        let peer = service.peer().clone();
        let server_caps = peer.peer_info().map(|info| info.capabilities.clone());
        let unknown_caps = server_caps.as_ref().is_none_or(|caps| {
            caps.tools.is_none() && caps.resources.is_none() && caps.prompts.is_none()
        });
        let mut builder = SubscriptionFilter::builder();
        if unknown_caps
            || server_caps
                .as_ref()
                .is_some_and(|caps| caps.tools.is_some())
        {
            builder = builder.tools_list_changed();
        }
        if unknown_caps
            || server_caps
                .as_ref()
                .is_some_and(|caps| caps.resources.is_some())
        {
            builder = builder.resources_list_changed();
        }
        if unknown_caps
            || server_caps
                .as_ref()
                .is_some_and(|caps| caps.prompts.is_some())
        {
            builder = builder.prompts_list_changed();
        }
        let filter = builder.build();
        // listen 会等待服务器确认；Subscription::next 拉取后续通知
        let mut subscription =
            peer.listen(filter)
                .await
                .map_err(|e| McpError::HandshakeFailed {
                    message: i18n::ta("connection.subscribe_failed", &[("error", e.to_string())]),
                })?;
        let hub = Arc::clone(&self.hub);
        let task = tokio::spawn(async move {
            while let Ok(Some(notification)) = subscription.next().await {
                let value = serde_json::to_value(&notification).unwrap_or(Value::Null);
                let method = value
                    .get("method")
                    .and_then(|m| m.as_str())
                    .unwrap_or("notifications/unknown")
                    .to_string();
                hub.push_notification(&method, value);
            }
        });
        Ok(task)
    }

    async fn peer(&self) -> Result<rmcp::service::Peer<RoleClient>, McpError> {
        let guard = self.service.lock().await;
        match guard.as_ref() {
            Some(service) => Ok(service.peer().clone()),
            None => Err(McpError::Internal {
                message: i18n::t("connection.not_available"),
            }),
        }
    }

    /// 能力快照（缓存优先；`refresh=true` 强制重拉）
    pub async fn capabilities(&self, refresh: bool) -> Result<CapabilitySnapshot, McpError> {
        if !refresh && let Some(snapshot) = self.capabilities.read().await.clone() {
            return Ok(snapshot);
        }
        match self.fetch_capabilities().await {
            Ok(snapshot) => {
                *self.capabilities.write().await = Some(snapshot.clone());
                Ok(snapshot)
            }
            Err(e) => {
                self.wire.push_system(i18n::ta(
                    "connection.capability_failed",
                    &[("error", e.message())],
                ));
                // 失败回退上次快照并标注过期
                let mut guard = self.capabilities.write().await;
                if let Some(previous) = guard.as_mut() {
                    previous.stale = true;
                    return Ok(previous.clone());
                }
                Err(e)
            }
        }
    }

    /// 按服务器声明的 capabilities 枚举，避免向旧/轻量服务器发送未实现的可选方法。
    ///
    /// 旧协议服务器常见只实现 `tools/list`，或声明了 `resources` 却未实现
    /// `resources/templates/list`。这些方法返回 `-32601` 时应降级为空列表并给出
    /// 警告，而不是让整个能力枚举失败。
    async fn fetch_capabilities(&self) -> Result<CapabilitySnapshot, McpError> {
        let generation = self.current_generation();
        let peer = self.peer().await?;
        let base_url = self.http_url.lock().await.clone();
        let server_caps = peer.peer_info().map(|info| info.capabilities.clone());
        // 未声明任何已知能力（旧服务器或能力集缺失）时保守地探测全部列表，
        // 保持对非标准服务器的兼容性。
        let unknown_caps = server_caps.as_ref().is_none_or(|caps| {
            caps.tools.is_none() && caps.resources.is_none() && caps.prompts.is_none()
        });
        let tools_enabled = unknown_caps
            || server_caps
                .as_ref()
                .is_some_and(|caps| caps.tools.is_some());
        let resources_enabled = unknown_caps
            || server_caps
                .as_ref()
                .is_some_and(|caps| caps.resources.is_some());
        let prompts_enabled = unknown_caps
            || server_caps
                .as_ref()
                .is_some_and(|caps| caps.prompts.is_some());

        // 整个枚举共享一个超时预算，避免多个可选能力依次超时导致等待时间翻倍。
        let deadline =
            Instant::now() + Duration::from_secs(self.settings.request_timeout_secs.max(1));
        let mut warnings = Vec::new();
        let mut skipped = Vec::new();

        // tools/list 是核心能力：声明后若失败（-32601 除外）仍视为错误。
        let tools = if tools_enabled {
            let result =
                tokio::time::timeout(remaining_timeout(deadline), peer.list_all_tools()).await;
            if let Ok(Err(error)) = &result {
                self.maybe_mark_oauth_required(generation, error).await;
                self.maybe_mark_lost_after_service_error(generation, error)
                    .await;
            }
            let (items, warning) = handle_list_result(
                "tools/list",
                true,
                self.oauth_enabled(),
                base_url.as_ref(),
                result,
            )?;
            if let Some(warning) = warning {
                warnings.push(warning);
            }
            items
        } else {
            skipped.push(i18n::t("connection.skip_tools"));
            Vec::new()
        };

        // resources/prompts 及可选的模板列表属于增强能力：失败降级为警告，
        // 避免一个未实现的可选方法拖垮工具列表。
        let (resources, templates) = if resources_enabled {
            let result =
                tokio::time::timeout(remaining_timeout(deadline), peer.list_all_resources()).await;
            if let Ok(Err(error)) = &result {
                self.maybe_mark_oauth_required(generation, error).await;
                self.maybe_mark_lost_after_service_error(generation, error)
                    .await;
            }
            let (resources, warning) = handle_list_result(
                "resources/list",
                false,
                self.oauth_enabled(),
                base_url.as_ref(),
                result,
            )?;
            if let Some(warning) = warning {
                warnings.push(warning);
            }
            let result = tokio::time::timeout(
                remaining_timeout(deadline),
                peer.list_all_resource_templates(),
            )
            .await;
            if let Ok(Err(error)) = &result {
                self.maybe_mark_oauth_required(generation, error).await;
                self.maybe_mark_lost_after_service_error(generation, error)
                    .await;
            }
            let (templates, warning) = handle_list_result(
                "resources/templates/list",
                false,
                self.oauth_enabled(),
                base_url.as_ref(),
                result,
            )?;
            if let Some(warning) = warning {
                warnings.push(warning);
            }
            (resources, templates)
        } else {
            skipped.push(i18n::t("connection.skip_resources"));
            (Vec::new(), Vec::new())
        };

        let prompts = if prompts_enabled {
            let result =
                tokio::time::timeout(remaining_timeout(deadline), peer.list_all_prompts()).await;
            if let Ok(Err(error)) = &result {
                self.maybe_mark_oauth_required(generation, error).await;
                self.maybe_mark_lost_after_service_error(generation, error)
                    .await;
            }
            let (items, warning) = handle_list_result(
                "prompts/list",
                false,
                self.oauth_enabled(),
                base_url.as_ref(),
                result,
            )?;
            if let Some(warning) = warning {
                warnings.push(warning);
            }
            items
        } else {
            skipped.push(i18n::t("connection.skip_prompts"));
            Vec::new()
        };

        if !skipped.is_empty() {
            let separator = i18n::t("common.list_separator");
            self.wire.push_system(i18n::ta(
                "connection.skipped_summary",
                &[("items", skipped.join(&separator))],
            ));
        }
        for warning in &warnings {
            self.wire.push_system(i18n::ta(
                "connection.capability_degraded",
                &[("warning", warning.clone())],
            ));
        }

        Ok(CapabilitySnapshot {
            server_id: self.server_id.clone(),
            tools: tools.iter().map(convert_tool).collect(),
            resources: resources.iter().map(convert_resource).collect(),
            resource_templates: templates.iter().map(convert_template).collect(),
            prompts: prompts.iter().map(convert_prompt).collect(),
            fetched_at: Utc::now(),
            stale: false,
            warnings,
        })
    }

    /// 健康探测：现代世代用幂等枚举探测，旧世代发送 ping 请求
    pub async fn probe(&self) -> Result<ProbeResult, McpError> {
        let generation = self.current_generation();
        let peer = self.peer().await?;
        let era = match self.state().await {
            ConnectionState::Ready { handshake } => handshake.lifecycle,
            _ => LifecycleEra::Modern,
        };
        let timeout = Duration::from_secs(self.settings.request_timeout_secs.max(1));
        let started = Instant::now();

        let result = match era {
            LifecycleEra::Modern => {
                // 现代世代无 ping：按服务器声明的能力选择一次幂等枚举作为探测。
                let server_caps = peer.peer_info().map(|info| info.capabilities.clone());
                tokio::time::timeout(timeout, async {
                    match server_caps.as_ref() {
                        Some(caps)
                            if caps.tools.is_some()
                                || (caps.resources.is_none() && caps.prompts.is_none()) =>
                        {
                            peer.list_all_tools().await.map(|tools| {
                                i18n::ta(
                                    "connection.available_tools",
                                    &[("count", tools.len().to_string())],
                                )
                            })
                        }
                        Some(caps) if caps.resources.is_some() => {
                            peer.list_all_resources().await.map(|items| {
                                i18n::ta(
                                    "connection.available_resources",
                                    &[("count", items.len().to_string())],
                                )
                            })
                        }
                        Some(caps) if caps.prompts.is_some() => {
                            peer.list_all_prompts().await.map(|items| {
                                i18n::ta(
                                    "connection.available_prompts",
                                    &[("count", items.len().to_string())],
                                )
                            })
                        }
                        Some(_) => Ok(i18n::t("connection.available_none")),
                        None => peer.list_all_tools().await.map(|tools| {
                            i18n::ta(
                                "connection.available_tools",
                                &[("count", tools.len().to_string())],
                            )
                        }),
                    }
                })
                .await
            }
            LifecycleEra::Legacy => {
                let request = ClientRequest::PingRequest(PingRequest {
                    method: Default::default(),
                    extensions: Default::default(),
                });
                tokio::time::timeout(timeout, peer.send_request(request))
                    .await
                    .map(|r| r.map(|_| i18n::t("connection.available_ping")))
            }
        };

        match result {
            Ok(Ok(detail)) => Ok(ProbeResult {
                ok: true,
                rtt_ms: started.elapsed().as_millis() as u64,
                detail,
            }),
            Ok(Err(e)) => {
                self.maybe_mark_oauth_required(generation, &e).await;
                self.maybe_mark_lost_after_service_error(generation, &e)
                    .await;
                Ok(ProbeResult {
                    ok: false,
                    rtt_ms: started.elapsed().as_millis() as u64,
                    detail: i18n::ta("connection.probe_failed", &[("error", e.to_string())]),
                })
            }
            Err(_) => {
                self.mark_lost_if_current(generation, i18n::t("connection.probe_timeout"))
                    .await;
                Ok(ProbeResult {
                    ok: false,
                    rtt_ms: started.elapsed().as_millis() as u64,
                    detail: i18n::t("connection.probe_timeout"),
                })
            }
        }
    }

    /// 调用工具（低层请求：可控超时 / 可取消 / 进度归因 / 不自动驱动 MRTR）
    pub async fn call_tool(&self, name: &str, arguments: Value) -> CallRecord {
        self.call_tool_with_id(None, name, arguments).await
    }

    /// 调用工具（指定 call_id：UI 先拿到 id 再发起，便于"取消"按钮使用）
    pub async fn call_tool_with_id(
        &self,
        call_id: Option<String>,
        name: &str,
        arguments: Value,
    ) -> CallRecord {
        self.call_tool_with_options(
            name,
            arguments,
            CallOptions {
                call_id,
                ..Default::default()
            },
        )
        .await
    }

    /// 调用工具（测试运行器：独立 call_id / timeout / origin）。
    pub async fn call_tool_with_options(
        &self,
        name: &str,
        arguments: Value,
        options: CallOptions,
    ) -> CallRecord {
        let record_params = serde_json::json!({ "name": name, "arguments": arguments.clone() });
        let arguments = match arguments {
            Value::Object(map) => Some(map),
            Value::Null => None,
            other => {
                let mut record = self
                    .failed_record(
                        CallMethod::ToolsCall,
                        name,
                        other,
                        CallError::Validation {
                            message: i18n::t("connection.args_object_required"),
                        },
                    )
                    .await;
                if let Some(call_id) = options.call_id {
                    record.id = call_id;
                }
                record.origin = options.origin;
                return record;
            }
        };
        let spec = InvocationSpec::Tool {
            name: name.to_string(),
            arguments,
        };
        self.invoke(
            CallMethod::ToolsCall,
            name.to_string(),
            spec,
            record_params,
            options,
        )
        .await
    }

    /// 读取资源
    pub async fn read_resource(&self, uri: &str) -> CallRecord {
        self.read_resource_with_options(uri, CallOptions::default())
            .await
    }

    pub async fn read_resource_with_options(&self, uri: &str, options: CallOptions) -> CallRecord {
        let spec = InvocationSpec::Resource {
            uri: uri.to_string(),
        };
        self.invoke(
            CallMethod::ResourcesRead,
            uri.to_string(),
            spec,
            serde_json::json!({ "uri": uri }),
            options,
        )
        .await
    }

    /// 获取提示词
    pub async fn get_prompt(&self, name: &str, arguments: Value) -> CallRecord {
        self.get_prompt_with_options(name, arguments, CallOptions::default())
            .await
    }

    pub async fn get_prompt_with_options(
        &self,
        name: &str,
        arguments: Value,
        options: CallOptions,
    ) -> CallRecord {
        let spec = InvocationSpec::Prompt {
            name: name.to_string(),
            arguments: match &arguments {
                Value::Object(map) => Some(map.clone()),
                _ => None,
            },
        };
        self.invoke(
            CallMethod::PromptsGet,
            name.to_string(),
            spec,
            serde_json::json!({ "name": name, "arguments": arguments }),
            options,
        )
        .await
    }

    /// 统一调用管线：超时 + 取消句柄 + 进度令牌 + MRTR 处理 + 记录组装
    async fn invoke(
        &self,
        method: CallMethod,
        target: String,
        spec: InvocationSpec,
        params: Value,
        options: CallOptions,
    ) -> CallRecord {
        let call_id = options
            .call_id
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let origin = options.origin.clone();
        let input = options
            .input_handler
            .clone()
            .unwrap_or_else(|| Arc::clone(&self.input));
        let active = Arc::new(ActiveCall::new(
            Arc::clone(&input),
            method.clone(),
            target.clone(),
        ));
        let _active_guard = self
            .active_calls
            .insert(call_id.clone(), Arc::clone(&active));
        let _input_guard = CallInputGuard::new(Arc::clone(&input), call_id.clone());
        let mut options = options;
        options.call_id = Some(call_id.clone());
        options.input_handler = None;
        let (mut record, traces) = self
            .invoke_inner(method, target, spec, params, options, Arc::clone(&input))
            .await;
        record.id = call_id.clone();
        record.origin = origin;

        let (mut frames, mut rounds) = if self.settings.capture_enabled {
            let server_inputs = active.take_server_inputs();
            let captures = self.wire.take_captures(&call_id);
            build_call_rounds(&captures, &traces, server_inputs)
        } else {
            (None, None)
        };
        let drop_last_response = (record.status == CallStatus::Canceled
            || (record.result.is_none()
                && matches!(
                    record.error.as_ref(),
                    Some(CallError::Timeout { .. } | CallError::TransportClosed { .. })
                )))
            && traces
                .last()
                .is_some_and(|trace| trace.input_requests.is_none());
        if drop_last_response {
            if let Some(rounds) = rounds.as_mut()
                && let Some(last) = rounds.rounds.last_mut()
                && last.response.is_some()
            {
                last.response = None;
                last.truncated = true;
                rounds.truncated = true;
            }
            if let Some(frames) = frames.as_mut()
                && frames.response.is_some()
                && rounds
                    .as_ref()
                    .is_none_or(|rounds| rounds.rounds.len() <= 1)
            {
                frames.response = None;
                frames.truncated = true;
            }
        }
        if frames
            .as_ref()
            .is_some_and(|item| item.request.is_none() && item.response.is_none())
        {
            frames = None;
        }
        record.frames = frames;
        record.rounds = rounds;
        record
    }

    /// 发送一轮请求；返回结果或取消/错误，不写记录
    async fn send_once(
        &self,
        peer: &Peer<RoleClient>,
        request: ClientRequest,
        call_id: &str,
        timeout_secs: u64,
        generation: u64,
    ) -> RoundOutcome {
        let options = PeerRequestOptions::with_timeout(Duration::from_secs(timeout_secs))
            .with_meta(RequestMetaObject::with_progress_token(ProgressToken(
                rmcp::model::NumberOrString::String(std::sync::Arc::from(call_id)),
            )));
        let handle = match peer.send_cancellable_request(request, options).await {
            Ok(handle) => handle,
            Err(error) => {
                self.maybe_mark_oauth_required(generation, &error).await;
                self.maybe_mark_lost_after_service_error(generation, &error)
                    .await;
                let base_url = self.http_url.lock().await.clone();
                return RoundOutcome::Error {
                    error: CallError::from_service_error(
                        &error,
                        timeout_secs,
                        self.oauth_enabled(),
                        base_url.as_ref(),
                    ),
                    rpc_id: None,
                };
            }
        };
        self.wire.link_capture(&handle.id, call_id);
        let rpc_id = handle.id.clone();
        let (response_tx, response_rx) = tokio::sync::oneshot::channel();
        let responder = tokio::spawn(async move {
            let result = handle.await_response().await;
            let _ = response_tx.send(result);
        });
        let canceled = Arc::new(AtomicBool::new(false));
        self.inflight.lock().await.insert(
            call_id.to_string(),
            InFlight {
                abort: Some(responder.abort_handle()),
                rpc_id: Some(rpc_id.clone()),
                canceled: Arc::clone(&canceled),
            },
        );
        let response = response_rx.await;
        self.inflight.lock().await.remove(call_id);
        match response {
            Ok(Ok(result)) => RoundOutcome::Response {
                result: Box::new(result),
                rpc_id: Some(rpc_id),
            },
            Ok(Err(error)) => {
                self.maybe_mark_oauth_required(generation, &error).await;
                self.maybe_mark_lost_after_service_error(generation, &error)
                    .await;
                let base_url = self.http_url.lock().await.clone();
                RoundOutcome::Error {
                    error: CallError::from_service_error(
                        &error,
                        timeout_secs,
                        self.oauth_enabled(),
                        base_url.as_ref(),
                    ),
                    rpc_id: Some(rpc_id),
                }
            }
            Err(_) => {
                if canceled.load(Ordering::SeqCst) {
                    RoundOutcome::Canceled {
                        rpc_id: Some(rpc_id),
                    }
                } else {
                    RoundOutcome::Error {
                        error: CallError::TransportClosed {
                            reason: i18n::t("connection.closed_by_server"),
                        },
                        rpc_id: Some(rpc_id),
                    }
                }
            }
        }
    }

    async fn invoke_inner(
        &self,
        method: CallMethod,
        target: String,
        spec: InvocationSpec,
        params: Value,
        options: CallOptions,
        input: Arc<dyn InputHandler>,
    ) -> (CallRecord, Vec<RoundTrace>) {
        let started = Instant::now();
        let generation = self.current_generation();
        let call_id = options
            .call_id
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let timeout_secs = options
            .timeout_secs
            .unwrap_or(self.settings.request_timeout_secs)
            .max(1);

        let peer = match self.peer().await {
            Ok(peer) => peer,
            Err(error) => {
                let record = self
                    .record_with_error(
                        method,
                        target,
                        params,
                        started,
                        None,
                        CallError::TransportClosed {
                            reason: error.message(),
                        },
                    )
                    .await;
                return (record, Vec::new());
            }
        };
        let protocol_version = match self.state().await {
            ConnectionState::Ready { handshake } => handshake.protocol_version,
            _ => "unknown".to_string(),
        };

        let mut traces = Vec::new();
        let mut input_responses: Option<InputResponses> = None;
        let mut request_state: Option<String> = None;
        let mut round_no = 0u32;

        loop {
            round_no += 1;
            if round_no > MAX_MRTR_ROUNDS {
                let record = self
                    .record_with_error(
                        method,
                        target,
                        params,
                        started,
                        Some(protocol_version),
                        CallError::InputRoundsExceeded,
                    )
                    .await;
                return (record, traces);
            }
            let request = spec.build(input_responses.clone(), request_state.clone());
            let outcome = self
                .send_once(&peer, request, &call_id, timeout_secs, generation)
                .await;
            match outcome {
                RoundOutcome::Response { result, rpc_id } => match *result {
                    ServerResult::InputRequiredResult(result) => {
                        // 非交互模式（测试运行器/probe）遇到任意 input_required 立即失败
                        if !input.interactive() {
                            traces.push(RoundTrace {
                                rpc_id,
                                input_requests: result.input_requests.as_ref().map(|requests| {
                                    serde_json::to_value(requests).unwrap_or(Value::Null)
                                }),
                                input_responses: None,
                            });
                            let record = self
                                .record_with_error(
                                    method,
                                    target,
                                    params,
                                    started,
                                    Some(protocol_version),
                                    CallError::InputRequired,
                                )
                                .await;
                            return (record, traces);
                        }
                        let has_input_requests = result
                            .input_requests
                            .as_ref()
                            .is_some_and(|requests| !requests.is_empty());
                        let input_requests_value = result
                            .input_requests
                            .as_ref()
                            .map(|requests| serde_json::to_value(requests).unwrap_or(Value::Null));
                        traces.push(RoundTrace {
                            rpc_id,
                            input_requests: input_requests_value,
                            input_responses: None,
                        });
                        if !has_input_requests {
                            if result.request_state.is_none() {
                                let record = self
                                    .record_with_error(
                                        method,
                                        target,
                                        params,
                                        started,
                                        Some(protocol_version),
                                        CallError::InputInvalid {
                                            message: i18n::t("connection.input_required_missing"),
                                        },
                                    )
                                    .await;
                                return (record, traces);
                            }
                            input_responses = None;
                            request_state = result.request_state;
                            mrtr_backoff(round_no).await;
                            continue;
                        }
                        let requests = result.input_requests.unwrap_or_default();
                        let context = InputContext {
                            server_id: self.server_id.clone(),
                            server_name: self.server_name.clone(),
                            call_id: Some(call_id.clone()),
                            method: Some(method.clone()),
                            target: Some(target.clone()),
                            round: round_no,
                        };
                        match input
                            .request(
                                context,
                                requests,
                                Duration::from_secs(INPUT_WAIT_TIMEOUT_SECS),
                            )
                            .await
                        {
                            Ok(answers) => {
                                let answers_value =
                                    serde_json::to_value(&answers).unwrap_or(Value::Null);
                                if let Some(trace) = traces.last_mut() {
                                    trace.input_responses = Some(answers_value);
                                }
                                input_responses = Some(answers);
                                request_state = result.request_state;
                                continue;
                            }
                            Err(error) => {
                                let record = self
                                    .input_error_record(
                                        method,
                                        target,
                                        params,
                                        started,
                                        Some(protocol_version),
                                        error,
                                    )
                                    .await;
                                return (record, traces);
                            }
                        }
                    }
                    ServerResult::CallToolResult(result) => {
                        traces.push(RoundTrace {
                            rpc_id,
                            input_requests: None,
                            input_responses: None,
                        });
                        let is_error = result.is_error.unwrap_or(false);
                        let value = serde_json::to_value(&result).unwrap_or(Value::Null);
                        let error = if is_error {
                            Some(CallError::RpcError {
                                code: 0,
                                message: i18n::t("connection.tool_is_error"),
                                data: Some(value.clone()),
                            })
                        } else {
                            None
                        };
                        let record = self
                            .finish_record(
                                method,
                                target,
                                params,
                                started,
                                Some(protocol_version),
                                Some(value),
                                error,
                                None,
                            )
                            .await;
                        return (record, traces);
                    }
                    ServerResult::ReadResourceResult(result) => {
                        traces.push(RoundTrace {
                            rpc_id,
                            input_requests: None,
                            input_responses: None,
                        });
                        let value = serde_json::to_value(&result).unwrap_or(Value::Null);
                        let record = self
                            .finish_record(
                                method,
                                target,
                                params,
                                started,
                                Some(protocol_version),
                                Some(value),
                                None,
                                None,
                            )
                            .await;
                        return (record, traces);
                    }
                    ServerResult::GetPromptResult(result) => {
                        traces.push(RoundTrace {
                            rpc_id,
                            input_requests: None,
                            input_responses: None,
                        });
                        let value = serde_json::to_value(&result).unwrap_or(Value::Null);
                        let record = self
                            .finish_record(
                                method,
                                target,
                                params,
                                started,
                                Some(protocol_version),
                                Some(value),
                                None,
                                None,
                            )
                            .await;
                        return (record, traces);
                    }
                    ServerResult::CreateTaskResult(result) => {
                        traces.push(RoundTrace {
                            rpc_id,
                            input_requests: None,
                            input_responses: None,
                        });
                        let record = self
                            .record_with_error(
                                method,
                                target,
                                params,
                                started,
                                Some(protocol_version),
                                CallError::TaskUnsupported {
                                    task_id: Some(result.task.task_id.clone()),
                                },
                            )
                            .await;
                        return (record, traces);
                    }
                    other => {
                        traces.push(RoundTrace {
                            rpc_id,
                            input_requests: None,
                            input_responses: None,
                        });
                        let value = serde_json::to_value(&other).unwrap_or(Value::Null);
                        let record = self
                            .finish_record(
                                method,
                                target,
                                params,
                                started,
                                Some(protocol_version),
                                Some(value),
                                None,
                                None,
                            )
                            .await;
                        return (record, traces);
                    }
                },
                RoundOutcome::Canceled { rpc_id } => {
                    traces.push(RoundTrace {
                        rpc_id,
                        input_requests: None,
                        input_responses: None,
                    });
                    let record = self
                        .finish_record(
                            method,
                            target,
                            params,
                            started,
                            Some(protocol_version),
                            None,
                            None,
                            Some(CallStatus::Canceled),
                        )
                        .await;
                    return (record, traces);
                }
                RoundOutcome::Error { error, rpc_id } => {
                    traces.push(RoundTrace {
                        rpc_id,
                        input_requests: None,
                        input_responses: None,
                    });
                    let record = self
                        .record_with_error(
                            method,
                            target,
                            params,
                            started,
                            Some(protocol_version),
                            error,
                        )
                        .await;
                    return (record, traces);
                }
            }
        }
    }

    async fn input_error_record(
        &self,
        method: CallMethod,
        target: String,
        params: Value,
        started: Instant,
        protocol_version: Option<String>,
        error: InputError,
    ) -> CallRecord {
        match error {
            InputError::Canceled => {
                self.finish_record(
                    method,
                    target,
                    params,
                    started,
                    protocol_version,
                    None,
                    None,
                    Some(CallStatus::Canceled),
                )
                .await
            }
            InputError::Timeout { timeout_secs } => {
                self.record_with_error(
                    method,
                    target,
                    params,
                    started,
                    protocol_version,
                    CallError::InputTimeout { timeout_secs },
                )
                .await
            }
            InputError::Unsupported { kind } => {
                self.record_with_error(
                    method,
                    target,
                    params,
                    started,
                    protocol_version,
                    CallError::InputUnsupported { input_kind: kind },
                )
                .await
            }
            InputError::Disconnected => {
                self.record_with_error(
                    method,
                    target,
                    params,
                    started,
                    protocol_version,
                    CallError::TransportClosed {
                        reason: i18n::t("connection.disconnected"),
                    },
                )
                .await
            }
            InputError::NoPending
            | InputError::InvalidAnswer { .. }
            | InputError::Invalid { .. } => {
                let message = error.to_string();
                self.record_with_error(
                    method,
                    target,
                    params,
                    started,
                    protocol_version,
                    CallError::InputInvalid { message },
                )
                .await
            }
        }
    }

    /// 401/refresh 失效：置连接状态、清能力快照，并通知 OAuth 服务清 cache（绑定代际）
    async fn mark_oauth_required(&self, generation: u64, challenge: OAuthChallenge) {
        let sink = {
            let _guard = self.transition_lock.lock().await;
            if self.current_generation() != generation {
                return;
            }
            if !matches!(
                *self.state.read().await,
                ConnectionState::Ready { .. } | ConnectionState::Degraded { .. }
            ) {
                return;
            }
            *self.last_oauth_challenge.lock().await = Some(challenge.clone());
            *self.capabilities.write().await = None;
            self.set_state(ConnectionState::Error {
                error: McpError::OAuthRequired {
                    detail: Some(challenge.raw),
                    resource_metadata_url: challenge.resource_metadata_url,
                    required_scope: challenge.required_scope,
                },
            })
            .await;
            self.auth_state.read().await.clone()
        };
        if let Some(sink) = sink {
            sink.on_auth_required(&self.server_id).await;
        }
    }

    /// 调用/probe/能力枚举失败时检查认证失败类型
    async fn maybe_mark_oauth_required(&self, generation: u64, error: &ServiceError) {
        if !self.oauth_enabled() {
            return;
        }
        let base = self.http_url.lock().await.clone();
        let failure = match error {
            ServiceError::TransportSend(error) => {
                classify_auth_failure(error.error.as_ref(), true, base.as_ref())
            }
            _ => None,
        };
        match failure {
            Some(AuthFailure::Unauthorized(challenge)) => {
                self.mark_oauth_required(generation, challenge).await;
            }
            Some(AuthFailure::InsufficientScope(challenge)) => {
                // 403 是调用级权限不足：保留连接，只记录挑战供“补充授权”
                let _guard = self.transition_lock.lock().await;
                if self.current_generation() == generation
                    && matches!(
                        *self.state.read().await,
                        ConnectionState::Ready { .. } | ConnectionState::Degraded { .. }
                    )
                {
                    *self.last_oauth_challenge.lock().await = Some(challenge);
                }
            }
            Some(AuthFailure::Forbidden { .. } | AuthFailure::Transient(_)) | None => {}
        }
    }

    /// 传输层发送失败/传输关闭时判断是否置 Lost（OAuth 认证失败/4xx/协议错误不置）
    async fn maybe_mark_lost_after_service_error(
        &self,
        generation: u64,
        error: &ServiceError,
    ) -> bool {
        let reason = match error {
            ServiceError::TransportClosed => i18n::t("connection.closed_by_server"),
            ServiceError::TransportSend(transport_error) => {
                let base = self.http_url.lock().await.clone();
                match classify_transport_send(transport_error, self.oauth_enabled(), base.as_ref())
                {
                    TransportFailure::Network => describe_transport_send_error(transport_error),
                    TransportFailure::HttpServer { status } => i18n::ta(
                        "connection.http_status_error",
                        &[("status", status.to_string())],
                    ),
                    TransportFailure::AuthHandled
                    | TransportFailure::HttpClient { .. }
                    | TransportFailure::AuthHttp { .. }
                    | TransportFailure::Protocol { .. } => return false,
                }
            }
            _ => return false,
        };
        self.mark_lost_if_current(generation, reason).await
    }

    /// 取消在途调用：中止本地等待 + 取消待输入 + 发送 `notifications/cancelled`（尽力而为）
    pub async fn cancel_call(&self, call_id: &str) -> bool {
        let entry = self.inflight.lock().await.remove(call_id);
        let Some(entry) = entry else { return false };
        entry
            .canceled
            .store(true, std::sync::atomic::Ordering::SeqCst);
        if let Some(abort) = entry.abort {
            abort.abort();
        }
        let input = self
            .active_calls
            .get(call_id)
            .map(|call| Arc::clone(&call.input))
            .unwrap_or_else(|| Arc::clone(&self.input));
        input.cancel_call(call_id);
        if let Ok(peer) = self.peer().await {
            let _ = peer
                .notify_cancelled(rmcp::model::CancelledNotificationParam::new(
                    entry.rpc_id,
                    Some(i18n::ta(
                        "connection.user_canceled",
                        &[("call_id", call_id.to_string())],
                    )),
                ))
                .await;
        }
        true
    }

    /// 健康探测记录（用于历史落库；耗时取探测 RTT）
    pub async fn record_probe(&self, result: &ProbeResult) -> CallRecord {
        let started = Instant::now();
        let error = if result.ok {
            None
        } else {
            Some(CallError::Internal {
                message: result.detail.clone(),
            })
        };
        let mut record = self
            .finish_record(
                CallMethod::Probe,
                "probe".to_string(),
                serde_json::json!({}),
                started,
                None,
                Some(serde_json::to_value(result).unwrap_or(Value::Null)),
                error,
                None,
            )
            .await;
        record.duration_ms = result.rtt_ms;
        record
    }

    async fn failed_record(
        &self,
        method: CallMethod,
        target: &str,
        params: Value,
        error: CallError,
    ) -> CallRecord {
        let started = Instant::now();
        self.record_with_error(method, target.to_string(), params, started, None, error)
            .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn record_with_error(
        &self,
        method: CallMethod,
        target: String,
        params: Value,
        started: Instant,
        protocol_version: Option<String>,
        error: CallError,
    ) -> CallRecord {
        self.finish_record(
            method,
            target,
            params,
            started,
            protocol_version,
            None,
            Some(error),
            None,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn finish_record(
        &self,
        method: CallMethod,
        target: String,
        params: Value,
        started: Instant,
        protocol_version: Option<String>,
        result: Option<Value>,
        error: Option<CallError>,
        status_override: Option<CallStatus>,
    ) -> CallRecord {
        let size_bytes = result
            .as_ref()
            .and_then(|v| serde_json::to_vec(v).ok())
            .map(|b| b.len() as u64)
            .unwrap_or(0);
        let status = status_override.unwrap_or_else(|| {
            if error.is_some() {
                CallStatus::Error
            } else {
                CallStatus::Ok
            }
        });
        CallRecord {
            id: uuid::Uuid::new_v4().to_string(),
            server_id: self.server_id.clone(),
            server_name: self.server_name.clone(),
            method,
            target,
            params,
            result,
            error,
            status,
            duration_ms: started.elapsed().as_millis() as u64,
            protocol_version: protocol_version.unwrap_or_else(|| "unknown".to_string()),
            transport: self.transport_kind().await,
            truncated: false,
            size_bytes,
            origin: CallOrigin::Manual,
            frames: None,
            rounds: None,
            created_at: Utc::now(),
        }
    }
}

fn serialized_rounds_len(rounds: &CallRounds) -> usize {
    serde_json::to_vec(rounds)
        .map(|bytes| bytes.len())
        .unwrap_or(usize::MAX)
}

/// 组装 frames + rounds；预算裁剪在落库前完成
fn build_call_rounds(
    captures: &[CapturedExchange],
    traces: &[RoundTrace],
    mut server_inputs: Vec<ServerInput>,
) -> (Option<CallFrames>, Option<CallRounds>) {
    let mut by_key = std::collections::HashMap::new();
    for capture in captures {
        if let Some(rpc_id) = &capture.rpc_id {
            by_key.insert(rpc_id.to_string(), capture.clone());
        }
    }
    let mut rounds = Vec::with_capacity(traces.len());
    for (index, trace) in traces.iter().enumerate() {
        let key = trace
            .rpc_id
            .as_ref()
            .and_then(|id| serde_json::to_value(id).ok())
            .map(|value| value.to_string());
        let capture = key.and_then(|key| by_key.remove(&key));
        let rpc_id = capture
            .as_ref()
            .and_then(|capture| capture.rpc_id.clone())
            .or_else(|| {
                trace
                    .rpc_id
                    .as_ref()
                    .and_then(|id| serde_json::to_value(id).ok())
            });
        let truncated = capture
            .as_ref()
            .map(|capture| capture.truncated)
            .unwrap_or(true);
        rounds.push(CallRound {
            round: index as u32 + 1,
            rpc_id,
            request: capture.as_ref().and_then(|capture| capture.request.clone()),
            response: capture
                .as_ref()
                .and_then(|capture| capture.response.clone()),
            input_requests: trace.input_requests.clone(),
            input_responses: trace.input_responses.clone(),
            truncated,
        });
    }
    let frames = rounds.first().map(|round| CallFrames {
        rpc_id: round.rpc_id.clone(),
        request: round.request.clone(),
        response: round.response.clone(),
        truncated: round.truncated,
    });
    let needs_rounds = traces.len() > 1
        || traces
            .iter()
            .any(|trace| trace.input_requests.is_some() || trace.input_responses.is_some())
        || !server_inputs.is_empty();
    if !needs_rounds {
        return (frames, None);
    }

    let mut truncated = false;
    for input in &mut server_inputs {
        let bytes = serde_json::to_vec(input)
            .map(|bytes| bytes.len())
            .unwrap_or(usize::MAX);
        if bytes > SERVER_INPUT_MAX_BYTES {
            input.request = Value::String("[truncated]".to_string());
            input.response = None;
            input.truncated = true;
            truncated = true;
        }
    }
    let mut rounds = CallRounds {
        rounds,
        server_inputs,
        truncated,
    };
    if serialized_rounds_len(&rounds) > ROUNDS_MAX_BYTES {
        rounds.truncated = true;
        let len = rounds.rounds.len();
        for (index, round) in rounds.rounds.iter_mut().enumerate() {
            if index > 0 && index + 1 < len {
                round.request = None;
                round.response = None;
                round.truncated = true;
            }
        }
    }
    if serialized_rounds_len(&rounds) > ROUNDS_MAX_BYTES {
        rounds.server_inputs.clear();
    }
    if serialized_rounds_len(&rounds) > ROUNDS_MAX_BYTES {
        let len = rounds.rounds.len();
        for (index, round) in rounds.rounds.iter_mut().enumerate() {
            if index + 1 < len {
                round.request = None;
                round.response = None;
                round.input_requests = None;
                round.input_responses = None;
                round.truncated = true;
            }
        }
    }
    (frames, Some(rounds))
}

async fn mrtr_backoff(round: u32) {
    let shift = round.saturating_sub(1).min(3);
    let millis = (50u64.saturating_mul(1u64 << shift)).min(250);
    tokio::time::sleep(Duration::from_millis(millis)).await;
}

/// 处理单个列表枚举结果：
/// - 传输关闭/取消：始终视为致命错误；
/// - `-32601`：服务器未实现该方法，降级为空列表；
/// - 非核心能力（`fatal=false`）的其他错误或超时：降级为空列表并给出警告；
/// - 核心能力（`fatal=true`）的其他错误或超时：返回错误。
fn handle_list_result<T>(
    label: &str,
    fatal: bool,
    oauth_enabled: bool,
    base_url: Option<&Url>,
    result: Result<Result<Vec<T>, ServiceError>, tokio::time::error::Elapsed>,
) -> Result<(Vec<T>, Option<String>), McpError> {
    if let Ok(Err(error)) = &result
        && oauth_enabled
        && let Some(failure) = classify_auth_failure(error, true, base_url)
    {
        return match failure {
            AuthFailure::Unauthorized(challenge) | AuthFailure::InsufficientScope(challenge) => {
                Err(McpError::OAuthRequired {
                    detail: Some(challenge.raw),
                    resource_metadata_url: challenge.resource_metadata_url,
                    required_scope: challenge.required_scope,
                })
            }
            AuthFailure::Forbidden { status, detail } if fatal => Err(McpError::Unauthorized {
                status,
                detail: Some(detail),
            }),
            AuthFailure::Forbidden { .. } => Ok((
                Vec::new(),
                Some(i18n::ta(
                    "connection.skipped_403",
                    &[("label", label.to_string())],
                )),
            )),
            AuthFailure::Transient(message) if !fatal => Ok((
                Vec::new(),
                Some(i18n::ta(
                    "connection.skipped_auth_transient",
                    &[("label", label.to_string()), ("message", message)],
                )),
            )),
            AuthFailure::Transient(message) => Err(McpError::TransportFailed {
                message: i18n::ta("connection.auth_transient", &[("message", message)]),
            }),
        };
    }
    match result {
        Ok(Ok(items)) => Ok((items, None)),
        Ok(Err(error)) if is_connection_fatal(&error) => Err(McpError::Internal {
            message: i18n::ta(
                "connection.enumerate_failed",
                &[("label", label.to_string()), ("error", error.to_string())],
            ),
        }),
        Ok(Err(error)) if is_method_not_found(&error) => Ok((
            Vec::new(),
            Some(i18n::ta(
                "connection.method_not_found_empty",
                &[("label", label.to_string())],
            )),
        )),
        Ok(Err(error)) if !fatal => Ok((
            Vec::new(),
            Some(i18n::ta(
                "connection.enumerate_failed_empty",
                &[("label", label.to_string()), ("error", error.to_string())],
            )),
        )),
        Ok(Err(error)) => Err(McpError::Internal {
            message: i18n::ta(
                "connection.enumerate_failed",
                &[("label", label.to_string()), ("error", error.to_string())],
            ),
        }),
        Err(_) if !fatal => Ok((
            Vec::new(),
            Some(i18n::ta(
                "connection.enumerate_timeout_skipped",
                &[("label", label.to_string())],
            )),
        )),
        Err(_) => Err(McpError::Internal {
            message: i18n::ta(
                "connection.enumerate_timeout",
                &[("label", label.to_string())],
            ),
        }),
    }
}

/// 共享超时预算的剩余时间（至少 1ms，避免已耗尽时立即误判）。
fn remaining_timeout(deadline: Instant) -> Duration {
    deadline
        .saturating_duration_since(Instant::now())
        .max(Duration::from_millis(1))
}

/// 传输层错误：连接已不可用，继续枚举其他能力没有意义。
fn is_connection_fatal(error: &ServiceError) -> bool {
    matches!(
        error,
        ServiceError::TransportClosed
            | ServiceError::TransportSend(_)
            | ServiceError::Cancelled { .. }
    )
}

/// JSON-RPC `-32601 Method not found`（服务器未实现该方法）。
fn is_method_not_found(error: &ServiceError) -> bool {
    matches!(
        error,
        ServiceError::McpError(data)
            if data.code == rmcp::model::ErrorCode::METHOD_NOT_FOUND
    )
}

/// 初始化错误 → 中文可读分类（v0.3.0：OAuth 与非 OAuth 401 分离）
fn map_initialize_error(
    e: &rmcp::service::ClientInitializeError,
    oauth_enabled: bool,
    base_url: Option<&Url>,
) -> McpError {
    use rmcp::service::ClientInitializeError;

    // 1) 认证失败：401/403（服务端要求授权）
    if e.is_authorization_required() {
        let detail = e.auth_challenge().map(ToString::to_string);
        let challenge = detail
            .as_deref()
            .map(|raw| OAuthChallenge::from_header(raw, base_url));
        if oauth_enabled {
            if let Some(challenge) = challenge {
                return McpError::OAuthRequired {
                    detail: Some(challenge.raw),
                    resource_metadata_url: challenge.resource_metadata_url,
                    required_scope: challenge.required_scope,
                };
            }
            return McpError::OAuthRequired {
                detail,
                resource_metadata_url: None,
                required_scope: None,
            };
        }
        let status = if challenge
            .as_ref()
            .is_some_and(OAuthChallenge::is_insufficient_scope)
        {
            403
        } else {
            401
        };
        return McpError::Unauthorized { status, detail };
    }

    // 2) 初始化阶段已经暴露 AuthError（如刷新失败）时也按 OAuth 分类
    if oauth_enabled && let Some(auth_error) = find_auth_error(e) {
        return match auth_error {
            AuthError::TokenRefreshFailed(message) => McpError::TransportFailed {
                message: i18n::ta(
                    "connection.oauth_refresh_failed",
                    &[("message", message.to_string())],
                ),
            },
            AuthError::InsufficientScope { required_scope, .. } => McpError::OAuthRequired {
                detail: Some(format!(
                    "Bearer error=\"insufficient_scope\", scope=\"{required_scope}\""
                )),
                resource_metadata_url: None,
                required_scope: Some(required_scope.clone()),
            },
            _ => McpError::OAuthRequired {
                detail: Some(strip_type_parameters(&auth_error.to_string())),
                resource_metadata_url: None,
                required_scope: None,
            },
        };
    }

    match e {
        // 3) 版本不受支持：透传服务器支持列表
        ClientInitializeError::NoCompatibleProtocolVersion {
            server_supported, ..
        } => McpError::UnsupportedProtocolVersion {
            supported: server_supported.iter().map(ToString::to_string).collect(),
        },
        // 4) discover 与旧世代握手均失败：汇总两段原因便于排障
        ClientInitializeError::LegacyFallbackFailed { discover, fallback } => {
            McpError::HandshakeFailed {
                message: i18n::ta(
                    "connection.negotiation_failed",
                    &[
                        ("discover", discover.to_string()),
                        ("fallback", fallback.to_string()),
                    ],
                ),
            }
        }
        // 5) 传输层发送失败：细分连接被拒 / 超时 / 其他
        ClientInitializeError::TransportError { error, context } => {
            if oauth_enabled && find_auth_error_in(error.error.as_ref()).is_some() {
                return McpError::OAuthRequired {
                    detail: Some(strip_type_parameters(&error.to_string())),
                    resource_metadata_url: None,
                    required_scope: None,
                };
            }
            map_transport_error(error, context)
        }
        // 6) 兜底：保留原始文本（去除泛型噪音）；对常见文本形态做宽松分类
        other => {
            let text = strip_type_parameters(&other.to_string());
            let lower = text.to_lowercase();
            if lower.contains("401")
                || lower.contains("403")
                || lower.contains("unauthorized")
                || lower.contains("authorization required")
            {
                let challenge = OAuthChallenge::from_header(&text, base_url);
                if oauth_enabled {
                    return McpError::OAuthRequired {
                        detail: Some(challenge.raw),
                        resource_metadata_url: challenge.resource_metadata_url,
                        required_scope: challenge.required_scope,
                    };
                }
                return McpError::Unauthorized {
                    status: if challenge.is_insufficient_scope() {
                        403
                    } else {
                        401
                    },
                    detail: Some(text),
                };
            }
            if lower.contains("no compatible protocol version") {
                return McpError::UnsupportedProtocolVersion {
                    supported: Vec::new(),
                };
            }
            McpError::HandshakeFailed { message: text }
        }
    }
}

/// 在初始化错误 source 链中查找 rmcp AuthError
fn find_auth_error(e: &rmcp::service::ClientInitializeError) -> Option<&AuthError> {
    use rmcp::service::ClientInitializeError;
    match e {
        ClientInitializeError::TransportError { error, .. } => {
            find_auth_error_in(error.error.as_ref())
        }
        ClientInitializeError::LegacyFallbackFailed { fallback, .. } => find_auth_error(fallback),
        _ => None,
    }
}

/// 沿 source 链查找认证错误
fn find_auth_error_in<'a>(error: &'a (dyn std::error::Error + 'static)) -> Option<&'a AuthError> {
    let mut source: Option<&(dyn std::error::Error + 'static)> = Some(error);
    while let Some(current) = source {
        if let Some(auth) = current.downcast_ref::<AuthError>() {
            return Some(auth);
        }
        source = current.source();
    }
    None
}

/// 供 `CallError::from_service_error` 复用（OAuth 已启用时）
pub(crate) fn classify_oauth_service_error(
    error: &rmcp::transport::DynamicTransportError,
    base_url: Option<&Url>,
) -> Option<AuthFailure> {
    classify_auth_failure(error.error.as_ref(), true, base_url)
}

/// 连接已建立后的认证失败分类（只在 OAuth 模式下返回 Some）
#[derive(Debug)]
pub(crate) enum AuthFailure {
    Unauthorized(OAuthChallenge),
    InsufficientScope(OAuthChallenge),
    Forbidden { status: u16, detail: String },
    Transient(String),
}

fn classify_auth_failure(
    error: &(dyn std::error::Error + 'static),
    oauth_enabled: bool,
    base_url: Option<&Url>,
) -> Option<AuthFailure> {
    if !oauth_enabled {
        return None;
    }
    let mut source: Option<&(dyn std::error::Error + 'static)> = Some(error);
    while let Some(current) = source {
        if let Some(auth) = current.downcast_ref::<AuthError>() {
            return match auth {
                AuthError::AuthorizationRequired | AuthError::TokenRefreshRejected(_) => {
                    Some(AuthFailure::Unauthorized(OAuthChallenge::from_header(
                        &strip_type_parameters(&auth.to_string()),
                        base_url,
                    )))
                }
                AuthError::InsufficientScope { required_scope, .. } => {
                    Some(AuthFailure::InsufficientScope(OAuthChallenge {
                        raw: format!(
                            "Bearer error=\"insufficient_scope\", scope=\"{required_scope}\""
                        ),
                        error: Some("insufficient_scope".to_string()),
                        required_scope: Some(required_scope.clone()),
                        resource_metadata_url: None,
                    }))
                }
                AuthError::TokenRefreshFailed(message) => {
                    Some(AuthFailure::Transient(message.clone()))
                }
                AuthError::CredentialStoreError(message) => {
                    Some(AuthFailure::Transient(message.clone()))
                }
                _ => None,
            };
        }
        if let Some(required) =
            current.downcast_ref::<rmcp::transport::streamable_http_client::AuthRequiredError>()
        {
            return Some(AuthFailure::Unauthorized(OAuthChallenge::from_header(
                &required.www_authenticate_header,
                base_url,
            )));
        }
        if let Some(scope) = current
            .downcast_ref::<rmcp::transport::streamable_http_client::InsufficientScopeError>()
        {
            let challenge = OAuthChallenge::from_header(&scope.www_authenticate_header, base_url);
            return if challenge.is_insufficient_scope() {
                Some(AuthFailure::InsufficientScope(challenge))
            } else {
                Some(AuthFailure::Forbidden {
                    status: 403,
                    detail: scope.www_authenticate_header.clone(),
                })
            };
        }
        if let Some(reqwest) = current.downcast_ref::<reqwest::Error>()
            && let Some(status) = reqwest.status()
            && status == reqwest::StatusCode::FORBIDDEN
        {
            return Some(AuthFailure::Forbidden {
                status: 403,
                detail: strip_type_parameters(&reqwest.to_string()),
            });
        }
        source = current.source();
    }
    None
}

/// 传输层发送错误分类（供失联判定与 CallError 映射共用）
pub(crate) enum TransportFailure {
    /// OAuth 模式下已由认证分类器接管，不置 Lost
    AuthHandled,
    /// 网络级失败（连接被拒/重置/超时/传输关闭等）：置 Lost
    Network,
    /// 服务器返回 4xx（非认证）：不置 Lost，映射 HttpStatus
    HttpClient { status: u16, detail: String },
    /// 服务器返回 5xx（非 JSON-RPC 错误体）：置 Lost，映射 TransportClosed
    HttpServer { status: u16 },
    /// 非 OAuth 的 401/403 认证挑战：不置 Lost，映射 HttpStatus
    AuthHttp { status: u16, detail: String },
    /// 协议/内容类型等非网络错误：不置 Lost，映射 ProtocolError
    Protocol { detail: String },
}

/// 显式分类 rmcp 传输错误包装（见 v0.8.9 03-技术方案 1.2）
pub(crate) fn classify_transport_send(
    error: &rmcp::transport::DynamicTransportError,
    oauth_enabled: bool,
    base_url: Option<&Url>,
) -> TransportFailure {
    if oauth_enabled && classify_auth_failure(error.error.as_ref(), true, base_url).is_some() {
        return TransportFailure::AuthHandled;
    }
    if let Some(inner) = error
        .error
        .downcast_ref::<StreamableHttpError<reqwest::Error>>()
    {
        return match inner {
            StreamableHttpError::Client(reqwest_error) => {
                if let Some(status) = reqwest_error.status()
                    && status.is_client_error()
                {
                    TransportFailure::HttpClient {
                        status: status.as_u16(),
                        detail: strip_type_parameters(&reqwest_error.to_string()),
                    }
                } else {
                    TransportFailure::Network
                }
            }
            StreamableHttpError::AuthRequired(err) => {
                if oauth_enabled {
                    TransportFailure::AuthHandled
                } else {
                    TransportFailure::AuthHttp {
                        status: 401,
                        detail: err.www_authenticate_header.clone(),
                    }
                }
            }
            StreamableHttpError::InsufficientScope(err) => {
                if oauth_enabled {
                    TransportFailure::AuthHandled
                } else {
                    TransportFailure::AuthHttp {
                        status: 403,
                        detail: err.www_authenticate_header.clone(),
                    }
                }
            }
            StreamableHttpError::Auth(auth_error) => {
                if oauth_enabled {
                    TransportFailure::AuthHandled
                } else {
                    TransportFailure::Protocol {
                        detail: strip_type_parameters(&auth_error.to_string()),
                    }
                }
            }
            StreamableHttpError::UnexpectedServerResponse(preview) => {
                match parse_http_status_preview(preview) {
                    Some((status, _)) if status >= 500 => TransportFailure::HttpServer { status },
                    Some((status, detail)) if status >= 400 => {
                        TransportFailure::HttpClient { status, detail }
                    }
                    _ => TransportFailure::Protocol {
                        detail: strip_type_parameters(preview),
                    },
                }
            }
            StreamableHttpError::SessionRecoveryTimeout
            | StreamableHttpError::ControlRequestTimeout => TransportFailure::Network,
            other => TransportFailure::Protocol {
                detail: strip_type_parameters(&other.to_string()),
            },
        };
    }
    let text = strip_type_parameters(&error.to_string());
    if extract_send_error_url(&text).is_some() {
        TransportFailure::Network
    } else {
        TransportFailure::Protocol { detail: text }
    }
}

/// 解析 rmcp `UnexpectedServerResponse("HTTP <status>: ...")` 预览文本
pub(crate) fn parse_http_status_preview(text: &str) -> Option<(u16, String)> {
    let rest = text.strip_prefix("HTTP ")?;
    let status_text: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    if status_text.len() != 3 {
        return None;
    }
    let status: u16 = status_text.parse().ok()?;
    Some((status, text.to_string()))
}

/// 传输失败原因的本地化可读文本（不含 SDK 泛型噪音）
pub(crate) fn describe_transport_send_error(
    error: &rmcp::transport::DynamicTransportError,
) -> String {
    match map_transport_error(error, "send request") {
        McpError::TransportFailed { message } => message,
        other => other.message(),
    }
}

/// 传输层发送错误 → 中文定向提示（v0.1.2）
///
/// 三层策略：
/// 1. 结构化下探 `reqwest::Error`（连接被拒 / 超时 / 其他）；
/// 2. 文本兜底：reqwest 风格 `error sending request for url (<url>)` → 定向提示；
/// 3. 净化 SDK 泛型噪音后透传。
fn map_transport_error(error: &rmcp::transport::DynamicTransportError, context: &str) -> McpError {
    let stage = translate_transport_stage(context);

    if let Some(reqwest_error) = find_reqwest_error(error) {
        let url = reqwest_error
            .url()
            .map(ToString::to_string)
            .unwrap_or_else(|| i18n::t("connection.unknown_address"));
        let message = if reqwest_error.is_connect() {
            i18n::ta(
                "connection.connect_refused",
                &[("url", url.clone()), ("stage", stage.to_string())],
            )
        } else if reqwest_error.is_timeout() {
            i18n::ta(
                "connection.connect_timeout_url",
                &[("url", url.clone()), ("stage", stage.to_string())],
            )
        } else {
            i18n::ta(
                "connection.send_failed_url",
                &[
                    ("url", url.clone()),
                    ("error", reqwest_error.to_string()),
                    ("stage", stage.to_string()),
                ],
            )
        };
        return McpError::TransportFailed { message };
    }

    let text = strip_type_parameters(&error.to_string());
    if let Some(url) = extract_send_error_url(&text) {
        return McpError::TransportFailed {
            message: i18n::ta(
                "connection.connect_refused_or_timeout",
                &[("url", url), ("stage", stage.to_string())],
            ),
        };
    }

    McpError::TransportFailed {
        message: i18n::ta(
            "connection.text_with_stage",
            &[("text", text), ("context", context.to_string())],
        ),
    }
}

/// 下探 `reqwest::Error`：先按已知包装类型直接匹配，再沿 source 链查找
fn find_reqwest_error(error: &rmcp::transport::DynamicTransportError) -> Option<&reqwest::Error> {
    // Streamable HTTP 客户端的 `Client(E)` 变体不暴露 source，需直接下探
    if let Some(inner) = error.error.downcast_ref::<
        rmcp::transport::streamable_http_client::StreamableHttpError<reqwest::Error>,
    >()
        && let rmcp::transport::streamable_http_client::StreamableHttpError::Client(req) = inner
    {
        return Some(req);
    }

    let mut source: Option<&(dyn std::error::Error + 'static)> = Some(error.error.as_ref());
    while let Some(current) = source {
        if let Some(reqwest_error) = current.downcast_ref::<reqwest::Error>() {
            return Some(reqwest_error);
        }
        source = current.source();
    }
    None
}

/// 从 `error sending request for url (<url>)` 文本中提取 URL（文本兜底用）
fn extract_send_error_url(text: &str) -> Option<String> {
    const MARKER: &str = "error sending request for url (";
    let start = text.find(MARKER)? + MARKER.len();
    let end = text[start..].find(')')? + start;
    if end <= start {
        return None;
    }
    Some(text[start..end].to_string())
}

/// 传输阶段名 → 中文可读（保持简短）
fn translate_transport_stage(context: &str) -> String {
    match context {
        "send discover request" => i18n::t("connection.stage_discover"),
        "send initialize request" => i18n::t("connection.stage_initialize"),
        "send initialized notification" => i18n::t("connection.stage_initialized"),
        "send request" => i18n::t("connection.stage_send"),
        _ => i18n::t("connection.stage_connect"),
    }
}

/// 去除 Rust 泛型类型参数噪音（`WorkerTransport<...>` → `WorkerTransport`），
/// 仅用于展示文本（原始细节仍可通过日志/报文查看）。
fn strip_type_parameters(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    let mut depth = 0usize;
    for ch in text.chars() {
        match ch {
            '<' => depth += 1,
            '>' => {
                depth = depth.saturating_sub(1);
            }
            _ if depth == 0 => result.push(ch),
            _ => {}
        }
    }
    // 压缩多余空白
    result.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 由 ServerPeerInfo 组装握手信息
fn build_handshake(info: Option<&ServerPeerInfo>) -> Handshake {
    match info {
        Some(info) => Handshake {
            server_name: info
                .server_info
                .as_ref()
                .map(|i| i.name.to_string())
                .unwrap_or_else(|| "unknown".to_string()),
            server_version: info
                .server_info
                .as_ref()
                .map(|i| i.version.to_string())
                .unwrap_or_default(),
            protocol_version: info.protocol_version.to_string(),
            lifecycle: if info.protocol_version.has_initialize() {
                LifecycleEra::Legacy
            } else {
                LifecycleEra::Modern
            },
            capabilities: serde_json::to_value(&info.capabilities).unwrap_or(Value::Null),
            instructions: info.instructions.clone(),
        },
        None => Handshake {
            server_name: "unknown".to_string(),
            server_version: String::new(),
            protocol_version: "unknown".to_string(),
            lifecycle: LifecycleEra::Legacy,
            capabilities: Value::Null,
            instructions: None,
        },
    }
}

/// rmcp Tool → ToolInfo
fn convert_tool(tool: &rmcp::model::Tool) -> ToolInfo {
    ToolInfo {
        name: tool.name.to_string(),
        title: tool.title.clone(),
        description: tool.description.as_ref().map(ToString::to_string),
        input_schema: Some(Value::Object(tool.input_schema.as_ref().clone())),
        output_schema: tool
            .output_schema
            .as_ref()
            .map(|s| Value::Object(s.as_ref().clone())),
        annotations: tool
            .annotations
            .as_ref()
            .and_then(|a| serde_json::to_value(a).ok()),
    }
}

/// rmcp Resource → ResourceInfo
fn convert_resource(resource: &rmcp::model::Resource) -> ResourceInfo {
    ResourceInfo {
        uri: resource.uri.clone(),
        name: resource.name.clone(),
        title: resource.title.clone(),
        description: resource.description.clone(),
        mime_type: resource.mime_type.clone(),
        size: resource.size,
        annotations: resource
            .annotations
            .as_ref()
            .and_then(|a| serde_json::to_value(a).ok()),
    }
}

/// rmcp ResourceTemplate → ResourceTemplateInfo
fn convert_template(template: &rmcp::model::ResourceTemplate) -> ResourceTemplateInfo {
    ResourceTemplateInfo {
        uri_template: template.uri_template.clone(),
        name: template.name.clone(),
        title: template.title.clone(),
        description: template.description.clone(),
        mime_type: template.mime_type.clone(),
    }
}

/// rmcp Prompt → PromptInfo
fn convert_prompt(prompt: &rmcp::model::Prompt) -> PromptInfo {
    PromptInfo {
        name: prompt.name.clone(),
        title: prompt.title.clone(),
        description: prompt.description.clone(),
        arguments: prompt
            .arguments
            .as_ref()
            .map(|args| {
                args.iter()
                    .map(|arg| PromptArgument {
                        name: arg.name.clone(),
                        description: arg.description.clone(),
                        required: arg.required.unwrap_or(false),
                    })
                    .collect()
            })
            .unwrap_or_default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_auth_error_requires_oauth_flag() {
        let error = rmcp::transport::streamable_http_client::AuthRequiredError::new(
            "Bearer error=\"invalid_token\"".to_string(),
        );
        assert!(
            classify_auth_failure(&error, true, None).is_some(),
            "OAuth 模式应识别 401"
        );
        assert!(
            classify_auth_failure(&error, false, None).is_none(),
            "非 OAuth 模式不得归类为 OAuthRequired"
        );
    }

    #[test]
    fn classify_insufficient_scope_and_forbidden() {
        let step = rmcp::transport::streamable_http_client::InsufficientScopeError::new(
            "Bearer error=\"insufficient_scope\", scope=\"write\"".to_string(),
            Some("write".to_string()),
        );
        assert!(matches!(
            classify_auth_failure(&step, true, None),
            Some(AuthFailure::InsufficientScope(challenge))
                if challenge.required_scope.as_deref() == Some("write")
        ));

        let plain = rmcp::transport::streamable_http_client::InsufficientScopeError::new(
            "Bearer realm=\"mcp\"".to_string(),
            None,
        );
        assert!(matches!(
            classify_auth_failure(&plain, true, None),
            Some(AuthFailure::Forbidden { status: 403, .. })
        ));
    }

    #[test]
    fn strip_type_parameters_removes_generics() {
        let raw = "Send message error Transport [rmcp::transport::worker::WorkerTransport\
                   <rmcp::transport::streamable_http_client::StreamableHttpClientWorker\
                   <reqwest::async_impl::client::Client>>] error: Client error: \
                   error sending request for url (http://127.0.0.1/mcp), when send discover request";
        let cleaned = strip_type_parameters(raw);
        assert!(cleaned.contains("WorkerTransport"));
        assert!(!cleaned.contains("reqwest::async_impl"));
        assert!(!cleaned.contains('<'));
        assert!(cleaned.contains("error sending request for url (http://127.0.0.1/mcp)"));
    }

    #[test]
    fn strip_type_parameters_keeps_urls_with_generic_like_text() {
        let raw = "connect to https://example.com/mcp failed (code <abc>)";
        let cleaned = strip_type_parameters(raw);
        assert_eq!(cleaned, "connect to https://example.com/mcp failed (code )");
    }

    #[test]
    fn translate_stage_names() {
        assert_eq!(
            translate_transport_stage("send discover request"),
            "阶段：协议协商（server/discover）"
        );
        assert_eq!(
            translate_transport_stage("send initialize request"),
            "阶段：握手（initialize）"
        );
        assert_eq!(translate_transport_stage("other"), "阶段：建立连接");
    }

    #[test]
    fn transport_error_text_fallback_extracts_url_and_cleans() {
        // 模拟 rmcp 传输错误文本（含泛型噪音 + reqwest 发送失败描述）
        let err = rmcp::transport::DynamicTransportError::from_parts(
            "test-transport",
            std::any::TypeId::of::<()>(),
            Box::new(std::io::Error::other(
                "Client error: error sending request for url (http://127.0.0.1/mcp)",
            )),
        );
        let mapped = map_transport_error(&err, "send discover request");
        match mapped {
            McpError::TransportFailed { message } => {
                assert!(
                    message.contains("无法连接服务器"),
                    "应给出定向提示：{message}"
                );
                assert!(
                    message.contains("http://127.0.0.1/mcp"),
                    "应包含目标地址：{message}"
                );
                assert!(
                    message.contains("server/discover"),
                    "应包含阶段信息：{message}"
                );
                assert!(!message.contains('<'), "不应包含泛型噪音：{message}");
            }
            other => panic!("期望 TransportFailed，实际：{other:?}"),
        }
    }

    #[test]
    fn extract_url_from_send_error() {
        let text = "Transport [x] error: Client error: error sending request for url (http://127.0.0.1/mcp), when send discover request";
        assert_eq!(
            extract_send_error_url(text),
            Some("http://127.0.0.1/mcp".to_string())
        );
        assert_eq!(extract_send_error_url("no url here"), None);
    }

    #[test]
    fn convert_tool_preserves_schema_property_order() {
        // tools/list 反序列化依赖 serde_json 的 preserve_order，否则 BTreeMap 会按字母序重排。
        let tool: rmcp::model::Tool = serde_json::from_value(serde_json::json!({
            "name": "ordered",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "zeta": { "type": "string" },
                    "alpha": { "type": "string" },
                    "middle": { "type": "string" }
                },
                "required": ["alpha"]
            }
        }))
        .expect("构造工具定义");

        let info = convert_tool(&tool);
        let keys: Vec<String> = info
            .input_schema
            .as_ref()
            .and_then(|schema| schema.get("properties"))
            .and_then(|properties| properties.as_object())
            .map(|properties| properties.keys().cloned().collect())
            .unwrap_or_default();
        assert_eq!(keys, vec!["zeta", "alpha", "middle"]);
    }
}

#[cfg(test)]
mod v089_tests {
    use super::*;
    use std::any::TypeId;

    fn ready_state() -> ConnectionState {
        ConnectionState::Ready {
            handshake: Handshake {
                server_name: "mock".to_string(),
                server_version: "1".to_string(),
                protocol_version: "2026-07-28".to_string(),
                lifecycle: LifecycleEra::Modern,
                capabilities: Value::Null,
                instructions: None,
            },
        }
    }

    #[test]
    fn parse_http_status_preview_extracts_status_and_detail() {
        let parsed = parse_http_status_preview("HTTP 503 Service Unavailable: down");
        assert!(matches!(parsed, Some((503, _))));
        assert!(parse_http_status_preview("HTTP 400: bad").is_some());
        assert!(parse_http_status_preview("expect json, got").is_none());
        assert!(parse_http_status_preview("HTTP nope").is_none());
    }

    #[test]
    fn classify_transport_send_text_fallback() {
        let network = rmcp::transport::DynamicTransportError::from_parts(
            "test",
            TypeId::of::<()>(),
            Box::new(std::io::Error::other(
                "error sending request for url (http://127.0.0.1:1/mcp)",
            )),
        );
        assert!(matches!(
            classify_transport_send(&network, false, None),
            TransportFailure::Network
        ));

        let protocol = rmcp::transport::DynamicTransportError::from_parts(
            "test",
            TypeId::of::<()>(),
            Box::new(std::io::Error::other("unexpected content type")),
        );
        assert!(matches!(
            classify_transport_send(&protocol, false, None),
            TransportFailure::Protocol { .. }
        ));
    }

    #[test]
    fn describe_transport_send_error_has_no_sdk_generics() {
        let network = rmcp::transport::DynamicTransportError::from_parts(
            "test",
            TypeId::of::<()>(),
            Box::new(std::io::Error::other(
                "error sending request for url (http://127.0.0.1:1/mcp)",
            )),
        );
        let message = describe_transport_send_error(&network);
        assert!(!message.is_empty());
        assert!(!message.contains("reqwest::"));
        assert!(!message.contains('<'));
    }

    #[tokio::test]
    async fn mark_lost_requires_current_generation_and_callable_state() {
        let h = ConnectionHandle::new(
            "s",
            "s",
            None,
            TransportKind::Stdio,
            RuntimeSettings::default(),
        );
        h.generation.store(5, Ordering::SeqCst);
        *h.state.write().await = ready_state();
        assert!(!h.mark_lost_if_current(4, "stale".to_string()).await);
        assert!(matches!(
            *h.state.read().await,
            ConnectionState::Ready { .. }
        ));

        *h.state.write().await = ConnectionState::Disconnected;
        assert!(!h.mark_lost_if_current(5, "disconnect".to_string()).await);
        assert!(matches!(
            *h.state.read().await,
            ConnectionState::Disconnected
        ));

        *h.state.write().await = ConnectionState::Error {
            error: McpError::OAuthRequired {
                detail: None,
                resource_metadata_url: None,
                required_scope: None,
            },
        };
        assert!(!h.mark_lost_if_current(5, "oauth".to_string()).await);
        assert!(matches!(
            *h.state.read().await,
            ConnectionState::Error {
                error: McpError::OAuthRequired { .. }
            }
        ));
    }
}
