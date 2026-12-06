/**
 * 统一错误信息模型（v0.1.1）
 *
 * - 结构化来源：`connect_server` / `reconnect_server` 失败返回
 *   `{ kind, message, raw }`；连接状态中的 `McpError`（kind + 字段）。
 * - 展示模型：人话标题 + 消息 + 修复建议 + 原始技术细节（可复制）。
 * - 其余命令（CRUD / 导入导出等）仍返回字符串，统一归一到"操作失败"。
 * - v0.8.0：标题/建议/兜底消息走 i18n；后端 message/raw 原样展示。
 */

import { translate } from "../i18n";
import type { MessageKey } from "../i18n/types";

/** Rust 侧结构化错误载荷（McpErrorInfo / McpError serde 形态） */
export interface ApiErrorInfo {
  kind: string;
  message?: string;
  raw?: string | null;
  // McpError 变体字段
  status?: number;
  detail?: string;
  supported?: string[];
  timeout_secs?: number;
  required_scope?: string;
  resource_metadata_url?: string;
}

/** UI 展示模型 */
export interface ErrorInfo {
  /** 结构化错误类别（普通字符串错误为 null） */
  kind: string | null;
  /** 人话标题（如"认证失败"） */
  title: string;
  /** 可读消息 */
  message: string;
  /** 修复建议 */
  hint: string | null;
  /** 原始技术细节（SDK / 服务器原文） */
  raw: string | null;
}

/** 错误类别 → catalog key（UI 唯一出处） */
const KIND_KEYS: Record<string, { title: MessageKey; hint: MessageKey }> = {
  spawn_failed: {
    title: "errors.kind.spawnFailed.title",
    hint: "errors.kind.spawnFailed.hint",
  },
  transport_failed: {
    title: "errors.kind.transportFailed.title",
    hint: "errors.kind.transportFailed.hint",
  },
  handshake_failed: {
    title: "errors.kind.handshakeFailed.title",
    hint: "errors.kind.handshakeFailed.hint",
  },
  unsupported_protocol_version: {
    title: "errors.kind.unsupportedProtocolVersion.title",
    hint: "errors.kind.unsupportedProtocolVersion.hint",
  },
  unauthorized: {
    title: "errors.kind.unauthorized.title",
    hint: "errors.kind.unauthorized.hint",
  },
  oauth_required: {
    title: "errors.kind.oauthRequired.title",
    hint: "errors.kind.oauthRequired.hint",
  },
  forbidden: {
    title: "errors.kind.forbidden.title",
    hint: "errors.kind.forbidden.hint",
  },
  auth_transient: {
    title: "errors.kind.authTransient.title",
    hint: "errors.kind.authTransient.hint",
  },
  oauth_port_in_use: {
    title: "errors.kind.oauthPortInUse.title",
    hint: "errors.kind.oauthPortInUse.hint",
  },
  oauth_invalid_redirect: {
    title: "errors.kind.oauthInvalidRedirect.title",
    hint: "errors.kind.oauthInvalidRedirect.hint",
  },
  oauth_metadata: {
    title: "errors.kind.oauthMetadata.title",
    hint: "errors.kind.oauthMetadata.hint",
  },
  oauth_registration: {
    title: "errors.kind.oauthRegistration.title",
    hint: "errors.kind.oauthRegistration.hint",
  },
  oauth_token_exchange: {
    title: "errors.kind.oauthTokenExchange.title",
    hint: "errors.kind.oauthTokenExchange.hint",
  },
  oauth_timeout: {
    title: "errors.kind.oauthTimeout.title",
    hint: "errors.kind.oauthTimeout.hint",
  },
  oauth_canceled: {
    title: "errors.kind.oauthCanceled.title",
    hint: "errors.kind.oauthCanceled.hint",
  },
  oauth_storage: {
    title: "errors.kind.oauthStorage.title",
    hint: "errors.kind.oauthStorage.hint",
  },
  oauth_config: {
    title: "errors.kind.oauthConfig.title",
    hint: "errors.kind.oauthConfig.hint",
  },
  oauth_internal: {
    title: "errors.kind.oauthInternal.title",
    hint: "errors.kind.oauthInternal.hint",
  },
  oauth_no_token: {
    title: "errors.kind.oauthNoToken.title",
    hint: "errors.kind.oauthNoToken.hint",
  },
  unsupported_client_capability: {
    title: "errors.kind.unsupportedClientCapability.title",
    hint: "errors.kind.unsupportedClientCapability.hint",
  },
  connect_timeout: {
    title: "errors.kind.connectTimeout.title",
    hint: "errors.kind.connectTimeout.hint",
  },
  config: {
    title: "errors.kind.config.title",
    hint: "errors.kind.config.hint",
  },
  credential_mask: {
    title: "errors.kind.credentialMask.title",
    hint: "errors.kind.credentialMask.hint",
  },
  credential_pending: {
    title: "errors.kind.credentialPending.title",
    hint: "errors.kind.credentialPending.hint",
  },
  internal: {
    title: "errors.kind.internal.title",
    hint: "errors.kind.internal.hint",
  },
};

/** 错误类别 → 人话标题（无映射时回退「错误」） */
export function errorTitle(kind: string | null | undefined): string {
  if (!kind) return translate("errors.generic");
  const meta = KIND_KEYS[kind];
  return meta
    ? translate(meta.title)
    : translate("errors.genericWithKind", { kind });
}

function isStructuredError(
  error: unknown,
): error is ApiErrorInfo & { kind: string } {
  return (
    !!error &&
    typeof error === "object" &&
    typeof (error as { kind?: unknown }).kind === "string"
  );
}

/** 由结构化 `McpError` 字段拼装可读消息（连接状态来源无中文 Display） */
function messageFromMcpError(error: ApiErrorInfo): string {
  switch (error.kind) {
    case "unauthorized":
      return error.detail
        ? `HTTP ${error.status ?? 401} · ${error.detail}`
        : `HTTP ${error.status ?? 401}`;
    case "unsupported_protocol_version":
      return error.supported && error.supported.length > 0
        ? translate("errors.message.supportedProtocols", {
            supported: error.supported.join(
              translate("common.listSeparator"),
            ),
          })
        : translate("errors.message.noSupportedProtocols");
    case "connect_timeout":
      return error.timeout_secs
        ? translate("errors.message.connectTimeout", {
            seconds: error.timeout_secs,
          })
        : translate("errors.message.connectTimeoutShort");
    default:
      return error.message ?? error.detail ?? error.kind;
  }
}

/** 任意错误 → 统一展示模型 */
export function toErrorInfo(error: unknown): ErrorInfo {
  if (isStructuredError(error)) {
    const meta = KIND_KEYS[error.kind];
    const message =
      typeof error.message === "string" && error.message.length > 0
        ? error.message
        : messageFromMcpError(error);
    const raw =
      error.raw ??
      (error.detail && error.kind === "unauthorized" ? null : (error.detail ?? null));
    return {
      kind: error.kind,
      title: meta ? translate(meta.title) : translate("errors.operationFailed"),
      message,
      hint: meta ? translate(meta.hint) : null,
      raw,
    };
  }

  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : JSON.stringify(error ?? translate("errors.unknownError"));
  return {
    kind: null,
    title: translate("errors.operationFailed"),
    message: message || translate("errors.unknownError"),
    hint: null,
    raw: null,
  };
}
