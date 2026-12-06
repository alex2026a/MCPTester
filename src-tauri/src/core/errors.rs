//! 应用统一错误类型（M2 起扩展 McpError / CallError，见设计文档 04 第 1 节）
//!
//! v0.8.0：Display 按当前 locale 生成，供命令层直接 `to_string()`。

// M1 脚手架：部分变体在 M2 仓储/命令层接入后被构造，届时移除此 allow
#![allow(dead_code)]

use crate::i18n;

/// 应用层错误
#[derive(Debug)]
pub enum AppError {
    /// 平台凭据库初始化失败
    CredentialStoreUnavailable(String),

    /// 凭据读写失败
    Credential(String),

    /// 凭据不存在（keyring 无对应条目）
    CredentialNotFound,

    /// 数据库错误
    Database(String),

    /// IO 错误
    Io(std::io::Error),
}

impl std::fmt::Display for AppError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let text = match self {
            AppError::CredentialStoreUnavailable(error) => i18n::ta(
                "core.credential_store_unavailable",
                &[("error", error.clone())],
            ),
            AppError::Credential(error) => {
                i18n::ta("core.credential_failed", &[("error", error.clone())])
            }
            AppError::CredentialNotFound => i18n::t("core.credential_not_found"),
            AppError::Database(error) => {
                i18n::ta("core.database", &[("error", error.clone())])
            }
            AppError::Io(error) => {
                i18n::ta("core.io", &[("error", error.to_string())])
            }
        };
        formatter.write_str(&text)
    }
}

impl std::error::Error for AppError {}

impl From<std::io::Error> for AppError {
    fn from(error: std::io::Error) -> Self {
        AppError::Io(error)
    }
}
