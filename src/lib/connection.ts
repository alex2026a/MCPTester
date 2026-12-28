/**
 * 连接状态动作判定纯函数（v0.8.9）
 *
 * - 可重试的连接错误仅 transport_failed / connect_timeout；
 * - oauth_required / unauthorized / config / credential_* 等非可重试错误引导到服务器页；
 * - 横幅与页头按钮共用同一判定，避免规则分叉。
 */

import type { ConnectionState } from "../types/models";

/** 自动重连与「重连」按钮可用的错误类别 */
export const RETRYABLE_CONNECTION_ERROR_KINDS = [
  "transport_failed",
  "connect_timeout",
] as const;

export function isRetryableConnectionErrorKind(
  kind: string | null | undefined,
): boolean {
  return (
    typeof kind === "string" &&
    (RETRYABLE_CONNECTION_ERROR_KINDS as readonly string[]).includes(kind)
  );
}

export type ConnectionAction = "connect" | "reconnect" | "open-servers" | "none";

/** 根据连接状态决定主操作 */
export function connectionActionFor(state: ConnectionState): ConnectionAction {
  switch (state.state) {
    case "disconnected":
      return "connect";
    case "degraded":
    case "lost":
      return "reconnect";
    case "error":
      return isRetryableConnectionErrorKind(state.error.kind)
        ? "reconnect"
        : "open-servers";
    case "connecting":
    case "ready":
    default:
      return "none";
  }
}
