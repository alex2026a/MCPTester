import { useServerReconnect } from "../hooks/useServerReconnect";
import { useT } from "../i18n";
import { connectionActionFor } from "../lib/connection";
import type { ServerSummary } from "../types/models";
import { StatusBadge } from "./StatusBadge";

interface ServerStatusActionsProps {
  server?: ServerSummary;
  className?: string;
}

/** 当前服务器状态 + 就地连接/重连（与 ConnectionBanner 共用单飞控制器与动作规则） */
export function ServerStatusActions({
  server,
  className,
}: ServerStatusActionsProps) {
  const { t } = useT();
  const { entry, pending, connect, reconnect } = useServerReconnect(
    server?.id,
  );

  if (!server) return null;

  const state = server.state;
  const action = connectionActionFor(state);
  const oauthRequired =
    state.state === "error" && state.error.kind === "oauth_required";
  const title =
    action === "connect"
      ? t("servers.statusActions.connectServer")
      : state.state === "degraded"
        ? t("servers.statusActions.degradedHint")
        : state.state === "lost"
          ? t("servers.statusActions.lostHint")
          : t("servers.statusActions.errorHint");

  return (
    <span className={`inline-flex items-center gap-2 ${className ?? ""}`}>
      <StatusBadge state={state} showDetail={false} />
      {oauthRequired ? (
        <span className="text-[11px] text-amber-600">
          {t("servers.statusActions.needLogin")}
        </span>
      ) : null}
      {pending ? (
        <button
          type="button"
          className="rounded border border-slate-200 px-2 py-1 text-xs text-slate-400"
          disabled
        >
          {t("servers.statusActions.processing")}
        </button>
      ) : state.state === "connecting" ? (
        <button
          type="button"
          className="rounded border border-slate-200 px-2 py-1 text-xs text-slate-400"
          disabled
        >
          {t("servers.statusActions.connecting")}
        </button>
      ) : action === "connect" || action === "reconnect" ? (
        <button
          type="button"
          className="rounded border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 disabled:opacity-50"
          disabled={entry.pending || pending}
          title={title}
          onClick={() => {
            if (action === "connect") void connect();
            else void reconnect();
          }}
        >
          {action === "connect"
            ? t("servers.statusActions.connect")
            : t("servers.statusActions.reconnect")}
        </button>
      ) : null}
    </span>
  );
}
