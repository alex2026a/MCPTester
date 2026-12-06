import { useMutation, useQueryClient } from "@tanstack/react-query";
import { connectServer, reconnectServer } from "../api/servers";
import { translate, useT } from "../i18n";
import { toast } from "../stores/toast";
import type { ServerSummary } from "../types/models";
import { StatusBadge } from "./StatusBadge";

interface ServerStatusActionsProps {
  server?: ServerSummary;
  className?: string;
}

/** 当前服务器状态 + 就地连接/重连 */
export function ServerStatusActions({
  server,
  className,
}: ServerStatusActionsProps) {
  const { t } = useT();
  const queryClient = useQueryClient();

  const connect = useMutation({
    mutationFn: () => connectServer(server?.id ?? ""),
    onError: (error) =>
      toast.fromError(error, translate("servers.statusActions.connectFailed")),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["servers"] });
    },
  });

  const reconnect = useMutation({
    mutationFn: () => reconnectServer(server?.id ?? ""),
    onError: (error) =>
      toast.fromError(
        error,
        translate("servers.statusActions.reconnectFailed"),
      ),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["servers"] });
    },
  });

  if (!server) return null;

  const state = server.state.state;
  const oauthRequired =
    server.state.state === "error" &&
    server.state.error.kind === "oauth_required";
  const pending = connect.isPending || reconnect.isPending;
  const action =
    state === "disconnected"
      ? ("connect" as const)
      : state === "degraded" || state === "lost" || state === "error"
        ? ("reconnect" as const)
        : null;

  return (
    <span className={`inline-flex items-center gap-2 ${className ?? ""}`}>
      <StatusBadge state={server.state} showDetail={false} />
      {oauthRequired ? (
        <span className="text-[11px] text-amber-600">
          {t("servers.statusActions.needLogin")}
        </span>
      ) : null}
      {state === "connecting" ? (
        <button
          type="button"
          className="rounded border border-slate-200 px-2 py-1 text-xs text-slate-400"
          disabled
        >
          {t("servers.statusActions.connecting")}
        </button>
      ) : action ? (
        <button
          type="button"
          className="rounded border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 disabled:opacity-50"
          disabled={pending}
          title={
            action === "connect"
              ? t("servers.statusActions.connectServer")
              : state === "degraded"
                ? t("servers.statusActions.degradedHint")
                : state === "lost"
                  ? t("servers.statusActions.lostHint")
                  : t("servers.statusActions.errorHint")
          }
          onClick={() => {
            if (action === "connect") connect.mutate();
            else reconnect.mutate();
          }}
        >
          {pending
            ? t("servers.statusActions.processing")
            : action === "connect"
              ? t("servers.statusActions.connect")
              : t("servers.statusActions.reconnect")}
        </button>
      ) : null}
    </span>
  );
}
