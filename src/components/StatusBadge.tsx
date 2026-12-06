import { useT } from "../i18n";
import type { MessageKey } from "../i18n/types";
import { errorTitle, toErrorInfo } from "../lib/errors";
import type { ConnectionState } from "../types/models";

const LABELS: Record<string, { key: MessageKey; color: string }> = {
  disconnected: { key: "servers.status.disconnected", color: "bg-conn-idle" },
  connecting: { key: "servers.status.connecting", color: "bg-conn-connecting animate-pulse" },
  ready: { key: "servers.status.ready", color: "bg-conn-ok" },
  degraded: { key: "servers.status.degraded", color: "bg-conn-degraded" },
  lost: { key: "servers.status.lost", color: "bg-conn-lost" },
  error: { key: "servers.status.badgeError", color: "bg-conn-lost" },
};

/**
 * 连接状态徽标：色点 + 文本（错误态显示人话标题，v0.1.1 不再暴露内部枚举名）。
 * `showDetail=false` 只保留状态文本，用于页头等空间紧张的位置；
 * 协议版本/世代/断开原因可在服务器页查看。
 */
export function StatusBadge({
  state,
  showDetail = true,
}: {
  state: ConnectionState;
  showDetail?: boolean;
}) {
  const { t } = useT();
  const label = LABELS[state.state] ?? LABELS.disconnected;
  const detail =
    state.state === "ready"
      ? `${state.handshake.protocol_version} · ${
          state.handshake.lifecycle === "modern"
            ? t("servers.generation.modern")
            : t("servers.generation.legacy")
        }`
      : state.state === "error"
        ? errorTitle(state.error.kind)
        : state.state === "lost" || state.state === "degraded"
          ? state.reason
          : "";
  const tooltip =
    state.state === "error" ? toErrorInfo(state.error).message : undefined;
  return (
    <span
      className="inline-flex items-center gap-1.5 text-xs text-slate-500"
      title={tooltip}
    >
      <span className={`h-2.5 w-2.5 rounded-full ${label.color}`} />
      {t(label.key)}
      {showDetail && detail ? (
        <span className="text-slate-400">· {detail}</span>
      ) : null}
    </span>
  );
}
