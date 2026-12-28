//! 连接管理器：多服务器并发连接的生命周期编排（见设计文档 03 第 3.1 节）

use std::collections::HashMap;
use std::sync::{Arc, Weak};

use tokio::sync::Mutex;

use rmcp::transport::auth::AuthorizationManager;

use crate::i18n;

use super::connection::ConnectionHandle;
use super::error::McpError;
use super::input::{InputBroker, UiInputHandler};
use super::models::{ConnectionState, RuntimeSettings, ServerConfig, TransportKind};
use super::oauth::AuthStateSink;

/// 连接管理器（应用级单例，由 AppState 持有）
pub struct ConnectionManager {
    settings: RuntimeSettings,
    connections: Mutex<HashMap<String, Arc<ConnectionHandle>>>,
    /// 按服务器操作锁（Weak 表：无人等待/持有时自动清理）
    operation_locks: Mutex<HashMap<String, Weak<Mutex<()>>>>,
    auth_state: Option<Arc<dyn AuthStateSink>>,
    input: Arc<InputBroker>,
}

impl ConnectionManager {
    pub fn new(settings: RuntimeSettings, auth_state: Option<Arc<dyn AuthStateSink>>) -> Self {
        Self {
            settings,
            connections: Mutex::new(HashMap::new()),
            operation_locks: Mutex::new(HashMap::new()),
            auth_state,
            input: Arc::new(InputBroker::new()),
        }
    }

    /// 应用级输入挂起表（Tauri 事件与命令共用）
    pub fn input(&self) -> &Arc<InputBroker> {
        &self.input
    }

    /// 当前生效的运行时设置
    pub fn settings(&self) -> &RuntimeSettings {
        &self.settings
    }

    /// 获取已存在的连接句柄
    pub async fn handle(&self, server_id: &str) -> Option<Arc<ConnectionHandle>> {
        self.connections.lock().await.get(server_id).cloned()
    }

    /// 获取或创建连接句柄（不发起连接）
    pub async fn get_or_create(&self, config: &ServerConfig) -> Arc<ConnectionHandle> {
        let mut guard = self.connections.lock().await;
        if let Some(existing) = guard.get(&config.id) {
            return Arc::clone(existing);
        }
        let handle = ConnectionHandle::new_with_input(
            config.id.clone(),
            config.name.clone(),
            config.protocol_version_pin.clone(),
            config.transport.clone(),
            self.settings.clone(),
            Arc::new(UiInputHandler::new(Arc::clone(&self.input))),
        );
        if let Some(sink) = &self.auth_state {
            handle.set_auth_state_sink(Arc::clone(sink)).await;
        }
        guard.insert(config.id.clone(), Arc::clone(&handle));
        handle
    }

    /// 获取该服务器的操作锁 Arc（供命令层与连接生命周期统一串行化）
    pub async fn server_operation_lock(&self, server_id: &str) -> Arc<Mutex<()>> {
        let mut guard = self.operation_locks.lock().await;
        guard.retain(|_, weak| weak.strong_count() > 0);
        if let Some(existing) = guard.get(server_id).and_then(Weak::upgrade) {
            return existing;
        }
        let lock = Arc::new(Mutex::new(()));
        guard.insert(server_id.to_string(), Arc::downgrade(&lock));
        lock
    }

    /// 获取该服务器的操作锁（返回 OwnedMutexGuard）
    pub async fn lock_server_operation(&self, server_id: &str) -> tokio::sync::OwnedMutexGuard<()> {
        self.server_operation_lock(server_id)
            .await
            .lock_owned()
            .await
    }

    /// 连接（若存在非 Disconnected 旧状态则先安全断开再连）
    pub async fn connect(
        &self,
        config: &ServerConfig,
        auth_manager: Option<AuthorizationManager>,
    ) -> Result<Arc<ConnectionHandle>, McpError> {
        let handle = self.get_or_create(config).await;
        if !matches!(handle.state().await, ConnectionState::Disconnected) {
            handle.disconnect().await;
        }
        let result = match config.transport {
            TransportKind::Stdio => {
                let stdio = config.stdio.as_ref().ok_or_else(|| McpError::Config {
                    message: i18n::t("server.missing_stdio"),
                })?;
                handle.connect_stdio(stdio).await
            }
            TransportKind::StreamableHttp => {
                let http = config.http.as_ref().ok_or_else(|| McpError::Config {
                    message: i18n::t("server.missing_http"),
                })?;
                handle.connect_http(http, auth_manager).await
            }
            TransportKind::Sse => {
                let http = config.http.as_ref().ok_or_else(|| McpError::Config {
                    message: i18n::t("server.missing_sse"),
                })?;
                handle.connect_sse(http).await
            }
        };
        result.map(|_| handle)
    }

    /// 断开（保留句柄，可重连）
    pub async fn disconnect(&self, server_id: &str) {
        if let Some(handle) = self.handle(server_id).await {
            handle.disconnect().await;
        }
    }

    /// 移除句柄并断开（删除服务器时调用）
    pub async fn remove(&self, server_id: &str) {
        let handle = self.connections.lock().await.remove(server_id);
        if let Some(handle) = handle {
            handle.disconnect().await;
        }
    }

    /// 全部连接句柄（事件转发/退出清理用）
    pub async fn all_handles(&self) -> Vec<(String, Arc<ConnectionHandle>)> {
        let guard = self.connections.lock().await;
        guard
            .iter()
            .map(|(id, handle)| (id.clone(), Arc::clone(handle)))
            .collect()
    }

    /// 退出清理：断开全部连接（应用退出流程调用）
    pub async fn shutdown_all(&self) {
        let handles: Vec<Arc<ConnectionHandle>> = {
            let mut guard = self.connections.lock().await;
            guard.drain().map(|(_, handle)| handle).collect()
        };
        for handle in handles {
            handle.disconnect().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn operation_locks_are_shared_per_server_and_cleaned() {
        let manager = ConnectionManager::new(RuntimeSettings::default(), None);
        let a1 = manager.server_operation_lock("a").await;
        let a2 = manager.server_operation_lock("a").await;
        let b = manager.server_operation_lock("b").await;
        assert!(Arc::ptr_eq(&a1, &a2), "同一服务器的操作锁应复用同一 Arc");
        assert!(!Arc::ptr_eq(&a1, &b), "不同服务器应使用独立锁");

        // 互斥语义：持锁期间第二次 lock_server_operation 会等待
        let first_guard = a1.clone().lock_owned().await;
        let manager_arc = Arc::new(manager);
        let waiter = {
            let manager = Arc::clone(&manager_arc);
            tokio::spawn(async move {
                let _guard = manager.lock_server_operation("a").await;
            })
        };
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        assert!(!waiter.is_finished(), "持锁期间同 id 应等待");
        drop(first_guard);
        waiter.await.expect("等待任务失败");

        drop(a1);
        drop(a2);
        drop(b);
        // Weak 表清理：无强引用后再次获取创建新锁并清理失效项
        let _a3 = manager_arc.server_operation_lock("a").await;
        let map = manager_arc.operation_locks.lock().await;
        assert_eq!(map.len(), 1, "应清理失效 Weak 项");
    }
}
