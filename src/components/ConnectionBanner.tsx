/**
 * 统一连接横幅（v0.8.9）
 *
 * - 非 ready 状态显示原因与主操作；
 * - 可重试错误（transport_failed/connect_timeout）与 lost/degraded 提供重连；
 * - oauth_required/非可重试错误提供「前往服务器页」，不误导重复重连；
 * - pending 期间按钮禁用，与页头 ServerStatusActions 共享控制器单飞。
 */

import { useNavigate } from "react-router-dom";
import { useServerReconnect } from "../hooks/useServerReconnect";
import { useT } from "../i18n";
import { toErrorInfo } from "../lib/errors";
import {
  connectionActionFor,
  isRetryableConnectionErrorKind,
} from "../lib/connection";
import type { ServerSummary } from "../types/models";

interface ConnectionBannerProps {
  server?: ServerSummary;
  /** 覆盖主描述文案（如 Tests 页沿用现有 serverUnavailable 文案） */
  description?: string;
  className?: string;
}

export function ConnectionBanner({
  server,
  description,
  className,
}: ConnectionBannerProps) {
  const { t } = useT();
  const navigate = useNavigate();
  const { entry, pending, connect, reconnect } = useServerReconnect(
    server?.id,
  );

  if (!server) return null;
  const state = server.state;
  if (state.state === "ready") return null;

  const action = connectionActionFor(state);
  const isError = state.state === "error";
  const errorInfo = isError ? toErrorInfo(state.error) : null;
  const oauthRequired =
    isError && state.error.kind === "oauth_required";
  const retryableError =
    isError && isRetryableConnectionErrorKind(state.error.kind);
  const autoPending = pending && entry.kind === "reconnect";
  const showAutoAttempt = autoPending && entry.auto && entry.attempts > 0;
  const waitingAuto = entry.nextRetryAt !== null && entry.auto;

  const primaryLabel = (() => {
    if (state.state === "connecting") {
      return t("connectionBanner.connectingButton");
    }
    if (pending) {
      if (showAutoAttempt) {
        return t("connectionBanner.reconnectingAttempt", {
          attempt: entry.attempts,
        });
      }
      return autoPending
        ? t("connectionBanner.reconnecting")
        : t("connectionBanner.processing");
    }
    if (action === "connect") return t("connectionBanner.connect");
    if (action === "reconnect") {
      return waitingAuto
        ? t("connectionBanner.reconnectNow")
        : t("connectionBanner.reconnect");
    }
    return t("connectionBanner.openServers");
  })();

  const primaryAction = (() => {
    if (state.state === "connecting" || pending) return null;
    if (action === "connect") return connect;
    if (action === "reconnect") return reconnect;
    if (action === "open-servers") return () => navigate("/");
    return null;
  })();

  const mainText = (() => {
    if (description) return description;
    if (state.state === "connecting") {
      return showAutoAttempt
        ? t("connectionBanner.reconnectingAttempt", {
            attempt: entry.attempts,
          })
        : t("connectionBanner.connecting");
    }
    if (state.state === "disconnected") {
      return t("connectionBanner.disconnected");
    }
    if (state.state === "lost" || state.state === "degraded") {
      return state.reason || t("connectionBanner.lost");
    }
    if (state.state === "error") {
      return oauthRequired
        ? t("servers.statusActions.needLogin")
        : (errorInfo?.title ?? t("errors.generic"));
    }
    return "";
  })();

  const tone =
    state.state === "connecting"
      ? "border-sky-200 bg-sky-50 text-sky-700"
      : isError && !retryableError && !oauthRequired
        ? "border-red-200 bg-red-50 text-red-700"
        : "border-amber-200 bg-amber-50 text-amber-800";

  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex flex-wrap items-center gap-2 rounded border px-3 py-2 text-xs ${tone} ${className ?? ""}`}
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="break-all font-medium">{mainText}</div>
        {isError && errorInfo && state.state === "error" && !oauthRequired ? (
          <div className="text-[11px] opacity-90">
            {errorInfo.message}
            {errorInfo.hint ? ` · ${errorInfo.hint}` : ""}
          </div>
        ) : null}
        {waitingAuto && action === "reconnect" ? (
          <div className="text-[11px]">
            {t("connectionBanner.autoRetryWaiting", {
              attempt: entry.attempts,
            })}
          </div>
        ) : null}
        {entry.lastError ? (
          <div className="break-all text-[11px]">
            {t("connectionBanner.lastError", {
              message: entry.lastError.message,
            })}
          </div>
        ) : null}
      </div>
      {primaryAction ? (
        <button
          type="button"
          className="rounded border border-current/30 bg-white/70 px-2 py-1 text-xs hover:bg-white disabled:opacity-50"
          disabled={pending}
          onClick={() => {
            void primaryAction();
          }}
        >
          {primaryLabel}
        </button>
      ) : (
        <button
          type="button"
          className="rounded border border-current/30 bg-white/70 px-2 py-1 text-xs disabled:opacity-50"
          disabled
        >
          {primaryLabel}
        </button>
      )}
      {action === "reconnect" && !oauthRequired ? (
        <button
          type="button"
          className="rounded border border-current/30 bg-white/70 px-2 py-1 text-xs hover:bg-white disabled:opacity-50"
          disabled={pending}
          onClick={() => navigate("/")}
        >
          {t("connectionBanner.serverConfig")}
        </button>
      ) : null}
    </div>
  );
}
