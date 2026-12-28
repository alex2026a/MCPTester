import {
  useCallback,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EmptyState } from "../components/EmptyState";
import { ErrorDetailDialog } from "../components/ErrorDetailDialog";
import { ExportPreviewDialog } from "../components/ExportPreviewDialog";
import { ImportDialog } from "../components/ImportDialog";
import { OAuthDiagnosticsDialog } from "../components/OAuthDiagnosticsDialog";
import { OAuthLoginDialog } from "../components/OAuthLoginDialog";
import { ServerConfigDialog } from "../components/ServerConfigDialog";
import { ServerForm } from "../components/ServerForm";
import { StatusBadge } from "../components/StatusBadge";
import { getAppInfo } from "../api/app";
import { clearOAuthRegistration, logoutOAuth } from "../api/oauth";
import {
  addServer,
  deleteServer,
  disconnectServer,
  duplicateServer,
  exportServers,
  getServer,
  listServers,
  previewExportServers,
  probeServer,
  reorderServers,
  testServerConnection,
  updateServer,
  type ImportReport,
} from "../api/servers";
import { translate, useT } from "../i18n";
import type { MessageKey } from "../i18n/types";
import { confirmAction } from "../lib/confirm";
import { reconnectController } from "../stores/reconnect";
import { toErrorInfo, type ErrorInfo } from "../lib/errors";
import { moveItem } from "../lib/serverOrder";
import { useInterfaceSelectionStore } from "../stores/interfaceSelection";
import { toast } from "../stores/toast";
import type {
  ServerConfig,
  ServerDraft,
  ServerSummary,
  TransportKind,
} from "../types/models";

const TRANSPORT_KEYS: Record<TransportKind, MessageKey> = {
  stdio: "servers.transport.stdio",
  streamable_http: "servers.transport.http",
  sse: "servers.transport.sse",
};

/** 服务器页：列表 + 连接管理 + 新建/编辑 */
export function Servers() {
  const { t } = useT();
  const queryClient = useQueryClient();
  const servers = useQuery({ queryKey: ["servers"], queryFn: listServers });
  const appInfo = useQuery({ queryKey: ["appInfo"], queryFn: getAppInfo });

  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<ServerConfig | null>(null);
  const [detail, setDetail] = useState<ErrorInfo | null>(null);
  const [oauthServer, setOauthServer] = useState<ServerSummary | null>(null);
  const [diagnosticsServer, setDiagnosticsServer] =
    useState<ServerSummary | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<"claude" | "vscode">(
    "claude",
  );
  const [configJson, setConfigJson] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const dragIdRef = useRef<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    id: string;
    after: boolean;
  } | null>(null);

  const exportLoad = useCallback(
    () => previewExportServers(exportFormat),
    [exportFormat],
  );

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["servers"] });
  };

  const connect = useMutation({
    mutationFn: (id: string) => reconnectController.connectNow(id),
    onSuccess: invalidate,
    onError: (error) => {
      toast.fromError(error);
      invalidate();
    },
  });
  const disconnect = useMutation({
    mutationFn: async (id: string) => {
      reconnectController.cancelAuto(id);
      await disconnectServer(id);
    },
    onSuccess: invalidate,
  });
  const reconnect = useMutation({
    mutationFn: (id: string) => reconnectController.reconnectNow(id),
    onSuccess: invalidate,
    onError: (error) => {
      toast.fromError(error);
      invalidate();
    },
  });
  const save = useMutation({
    mutationFn: async (draft: ServerDraft) => {
      if (editing) return updateServer(editing.id, draft);
      return addServer(draft);
    },
    onSuccess: (saved) => {
      const wasConnected = editing
        ? servers.data?.find((server) => server.id === editing.id)?.state
            .state === "ready"
        : false;
      const savedId = saved.id;
      setShowForm(false);
      setEditing(null);
      invalidate();
      if (wasConnected) {
        toast.success(translate("servers.toast.saved"), {
          message: translate("servers.toast.reconnectMessage"),
          action: {
            label: translate("servers.toast.reconnectAction"),
            run: () => reconnect.mutate(savedId),
          },
        });
      }
    },
    onError: (error) =>
      toast.fromError(error, translate("servers.toast.saveFailed")),
  });
  const probe = useMutation({
    mutationFn: (id: string) => probeServer(id),
    onSuccess: (result) => {
      if (result.ok) {
        toast.success(
          translate("servers.toast.probeOk", { ms: result.rtt_ms }),
          {
            message: result.detail,
          },
        );
      } else {
        toast.error(translate("servers.toast.probeFailed"), {
          message: result.detail,
          sticky: true,
        });
      }
    },
    onError: (error) =>
      toast.fromError(error, translate("servers.toast.probeFailed")),
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      reconnectController.cancelAuto(id);
      await deleteServer(id);
    },
    onSuccess: (_data, id) => {
      reconnectController.forget(id);
      queryClient.removeQueries({ queryKey: ["interface-usage", id] });
      useInterfaceSelectionStore.getState().clearServer(id);
      invalidate();
    },
    onError: (error) =>
      toast.fromError(error, translate("servers.toast.deleteFailed")),
  });
  const logout = useMutation({
    mutationFn: async (id: string) => {
      reconnectController.cancelAuto(id);
      return logoutOAuth(id);
    },
    onSuccess: (result) => {
      toast.success(
        translate(
          result.revoked
            ? "servers.toast.logoutRevoked"
            : "servers.toast.logoutLocal",
        ),
        result.detail ? { message: result.detail } : undefined,
      );
      invalidate();
    },
    onError: (error) =>
      toast.fromError(error, translate("servers.toast.logoutFailed")),
  });
  const clearRegistration = useMutation({
    mutationFn: async (id: string) => {
      reconnectController.cancelAuto(id);
      return clearOAuthRegistration(id);
    },
    onSuccess: (result) => {
      toast.success(
        translate(
          result.cleared
            ? "servers.toast.registrationCleared"
            : "servers.toast.registrationNone",
        ),
      );
      invalidate();
    },
    onError: (error) =>
      toast.fromError(error, translate("servers.toast.registrationFailed")),
  });
  const duplicate = useMutation({
    mutationFn: (id: string) => duplicateServer(id),
    onSuccess: (config, id) => {
      const source = servers.data?.find((server) => server.id === id);
      const pending =
        (config.http?.headers ?? []).some(
          (item) => item.secret && !item.value,
        ) ||
        (config.stdio?.env ?? []).some((item) => item.secret && !item.value);
      const messages = [
        pending ? translate("servers.toast.duplicatePending") : null,
        source?.oauth?.configured
          ? translate("servers.toast.duplicateOauth")
          : null,
      ].filter((item): item is string => Boolean(item));
      toast.success(
        translate("servers.toast.duplicated", { name: config.name }),
        {
          message: messages.length > 0 ? messages.join(" · ") : undefined,
        },
      );
      invalidate();
    },
    onError: (error) =>
      toast.fromError(error, translate("servers.toast.duplicateFailed")),
  });
  const reorder = useMutation<
    void,
    unknown,
    string[],
    { previous?: ServerSummary[] }
  >({
    mutationFn: (ids) => reorderServers(ids),
    onMutate: async (ids) => {
      await queryClient.cancelQueries({ queryKey: ["servers"] });
      const previous = queryClient.getQueryData<ServerSummary[]>(["servers"]);
      if (previous) {
        const byId = new Map(previous.map((server) => [server.id, server]));
        const ordered = ids
          .map((id) => byId.get(id))
          .filter((server): server is ServerSummary => Boolean(server));
        const remaining = previous.filter((server) => !ids.includes(server.id));
        queryClient.setQueryData(["servers"], [...ordered, ...remaining]);
      }
      return { previous };
    },
    onError: (error, _ids, context) => {
      if (context?.previous) {
        queryClient.setQueryData(["servers"], context.previous);
      }
      toast.fromError(error, translate("servers.toast.reorderFailed"));
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["servers"] });
    },
  });

  async function startEdit(id: string) {
    const config = await getServer(id);
    setEditing(config);
    setShowForm(true);
  }

  const serverList = servers.data ?? [];

  function resetDrag() {
    dragIdRef.current = null;
    setDragId(null);
    setDropTarget(null);
  }

  function saveOrder(ids: string[]) {
    if (reorder.isPending) return;
    const current = serverList.map((server) => server.id);
    if (
      ids.length === current.length &&
      ids.every((id, index) => id === current[index])
    ) {
      return;
    }
    reorder.mutate(ids);
  }

  function moveBy(id: string, direction: -1 | 1) {
    const ids = serverList.map((server) => server.id);
    const from = ids.indexOf(id);
    const to = from + direction;
    if (from < 0 || to < 0 || to >= ids.length) return;
    saveOrder(moveItem(ids, from, to));
  }

  function handleDragStart(
    event: DragEvent<HTMLButtonElement>,
    server: ServerSummary,
  ) {
    if (reorder.isPending) {
      event.preventDefault();
      return;
    }
    dragIdRef.current = server.id;
    setDragId(server.id);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", server.id);
  }

  function handleDragOver(
    event: DragEvent<HTMLDivElement>,
    server: ServerSummary,
  ) {
    const sourceId = dragIdRef.current;
    if (!sourceId || sourceId === server.id) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const rect = event.currentTarget.getBoundingClientRect();
    const after = event.clientY > rect.top + rect.height / 2;
    setDropTarget((current) =>
      current?.id === server.id && current.after === after
        ? current
        : { id: server.id, after },
    );
  }

  function handleDrop(event: DragEvent<HTMLDivElement>, server: ServerSummary) {
    event.preventDefault();
    const sourceId = dragIdRef.current;
    if (!sourceId || sourceId === server.id) {
      resetDrag();
      return;
    }
    const ids = serverList.map((item) => item.id);
    const from = ids.indexOf(sourceId);
    const target = ids.indexOf(server.id);
    if (from < 0 || target < 0) {
      resetDrag();
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const after = event.clientY > rect.top + rect.height / 2;
    let insertAt = target + (after ? 1 : 0);
    if (from < insertAt) insertAt -= 1;
    const nextIds = moveItem(ids, from, insertAt);
    resetDrag();
    saveOrder(nextIds);
  }

  function handleKeyboard(event: KeyboardEvent<HTMLButtonElement>, id: string) {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    moveBy(id, event.key === "ArrowUp" ? -1 : 1);
  }

  return (
    <section className="flex h-full flex-col">
      <div className="mb-2 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h2 className="text-xl font-semibold text-slate-800">
            {t("servers.title")}
          </h2>
          {appInfo.data?.portable ? (
            <span
              className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] text-emerald-700"
              title={t("servers.portableDataDirTitle", {
                path: appInfo.data.data_dir,
              })}
            >
              {t("servers.portable")}
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="rounded border border-slate-200 px-3 py-1.5 text-sm hover:bg-slate-50"
            onClick={() => setImportOpen(true)}
          >
            {t("servers.importAction")}
          </button>
          <button
            type="button"
            className="rounded border border-slate-200 px-3 py-1.5 text-sm hover:bg-slate-50"
            onClick={() => setExportOpen(true)}
          >
            {t("servers.exportAction")}
          </button>
          <button
            type="button"
            className="rounded bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700"
            onClick={() => {
              setEditing(null);
              setShowForm(true);
            }}
          >
            {t("servers.newServer")}
          </button>
        </div>
      </div>

      {serverList.length > 1 ? (
        <p className="mb-3 text-[11px] text-slate-400">
          {t("servers.reorderHint")}
        </p>
      ) : null}

      {appInfo.data?.config_error ? (
        <div className="mb-3 rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-600">
          {t("servers.configError", { error: appInfo.data.config_error })}
        </div>
      ) : appInfo.data?.config_changed ? (
        <div className="mb-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
          {t("servers.configChanged")}
        </div>
      ) : null}

      {showForm ? (
        <div className="mb-4">
          <ServerForm
            initial={editing}
            submitting={save.isPending}
            plaintextCredentials={Boolean(
              appInfo.data?.portable || editing?.origin,
            )}
            onSubmit={(draft) => save.mutate(draft)}
            onTest={(draft) => testServerConnection(draft, editing?.id ?? null)}
            onCancel={() => {
              setShowForm(false);
              setEditing(null);
            }}
          />
        </div>
      ) : null}

      <div className="flex-1 space-y-3 overflow-y-auto">
        {servers.isLoading ? (
          <div className="text-sm text-slate-400">{t("common.loading")}</div>
        ) : servers.isError ? (
          <div className="text-sm text-red-500">
            {t("servers.loadFailed", { error: String(servers.error) })}
          </div>
        ) : (servers.data ?? []).length === 0 ? (
          <EmptyState
            title={t("servers.emptyTitle")}
            description={t("servers.emptyDescription")}
          />
        ) : (
          serverList.map((server) => {
            const ready = server.state.state === "ready";
            const busy =
              connect.isPending || disconnect.isPending || reconnect.isPending;
            const stateError =
              server.state.state === "error"
                ? toErrorInfo(server.state.error)
                : null;
            const oauthRequired =
              server.state.state === "error" &&
              server.state.error.kind === "oauth_required";
            const oauthConfigured = Boolean(server.oauth?.configured);
            const oauthAuthorized = Boolean(server.oauth?.authorized);
            const oauthStepUp = Boolean(server.oauth?.step_up_required);
            const oauthRequiredScope = server.oauth?.required_scope ?? null;
            const dropClass =
              dropTarget?.id === server.id
                ? dropTarget.after
                  ? "border-b-2 border-b-sky-500"
                  : "border-t-2 border-t-sky-500"
                : "";
            return (
              <div
                key={server.id}
                onDragOver={(event) => handleDragOver(event, server)}
                onDrop={(event) => handleDrop(event, server)}
                className={`flex items-center justify-between rounded-lg border border-slate-200 bg-white p-3 ${
                  dragId === server.id ? "opacity-50" : ""
                } ${dropClass}`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <button
                    type="button"
                    draggable={!reorder.isPending}
                    onDragStart={(event) => handleDragStart(event, server)}
                    onDragEnd={resetDrag}
                    onKeyDown={(event) => handleKeyboard(event, server.id)}
                    disabled={reorder.isPending}
                    className="shrink-0 cursor-grab rounded px-1 py-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-40"
                    aria-label={t("servers.reorderItem", {
                      name: server.name,
                    })}
                    title={t("servers.reorderItemHint")}
                  >
                    ⠿
                  </button>
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-slate-800">
                        {server.name}
                      </span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500">
                        {t(TRANSPORT_KEYS[server.transport])}
                      </span>
                      {server.origin?.source === "config" ? (
                        <span
                          className="rounded bg-sky-50 px-1.5 py-0.5 text-[11px] text-sky-600"
                          title={t("servers.configFileHint")}
                        >
                          {t("servers.configFile")}
                        </span>
                      ) : null}
                      {oauthConfigured ? (
                        <span
                          className={`rounded px-1.5 py-0.5 text-[11px] ${
                            oauthAuthorized && !oauthRequired && !oauthStepUp
                              ? "bg-emerald-50 text-emerald-600"
                              : "bg-amber-50 text-amber-700"
                          }`}
                          title={
                            server.oauth?.refreshable
                              ? t("servers.oauth.authorizedTitle", {
                                  expires: server.oauth.expires_at
                                    ? t("servers.oauth.expires", {
                                        time: server.oauth.expires_at,
                                      })
                                    : "",
                                })
                              : t("servers.oauth.sessionTitle")
                          }
                        >
                          {oauthRequired
                            ? t("servers.oauth.required")
                            : oauthStepUp
                              ? t("servers.oauth.stepUp")
                              : oauthAuthorized
                                ? t("servers.oauth.loggedIn")
                                : t("servers.oauth.notLoggedIn")}
                        </span>
                      ) : null}
                      {server.oauth?.allow_insecure_http ? (
                        <span
                          className="rounded bg-red-50 px-1.5 py-0.5 text-[11px] text-red-600"
                          title={t("servers.oauth.insecureHint")}
                        >
                          {t("servers.oauth.insecure")}
                        </span>
                      ) : null}
                    </div>
                    <StatusBadge state={server.state} />
                    {oauthStepUp ? (
                      <p className="text-[11px] text-amber-700">
                        {t("servers.oauth.missingScope", {
                          scope:
                            oauthRequiredScope ??
                            t("servers.oauth.scopeFromChallenge"),
                        })}
                      </p>
                    ) : null}
                    {stateError ? (
                      <button
                        type="button"
                        className="block max-w-xl truncate text-left text-[11px] text-red-500 hover:underline"
                        title={stateError.message}
                        onClick={() => setDetail(stateError)}
                      >
                        {stateError.message}
                        {t("servers.details")}
                      </button>
                    ) : null}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2 text-xs">
                  {ready ? (
                    <>
                      <button
                        type="button"
                        className="rounded border border-slate-200 px-2 py-1 hover:bg-slate-50"
                        onClick={() => disconnect.mutate(server.id)}
                        disabled={busy}
                      >
                        {t("servers.actions.disconnect")}
                      </button>
                      <button
                        type="button"
                        className="rounded border border-slate-200 px-2 py-1 hover:bg-slate-50"
                        onClick={() => probe.mutate(server.id)}
                      >
                        {t("servers.actions.probe")}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="rounded border border-slate-200 px-2 py-1 hover:bg-slate-50"
                      onClick={() => connect.mutate(server.id)}
                      disabled={busy}
                    >
                      {server.state.state === "connecting"
                        ? t("servers.actions.connecting")
                        : t("servers.actions.connect")}
                    </button>
                  )}
                  {server.state.state === "lost" ||
                  server.state.state === "error" ? (
                    <button
                      type="button"
                      className="rounded border border-slate-200 px-2 py-1 hover:bg-slate-50"
                      onClick={() => reconnect.mutate(server.id)}
                      disabled={busy}
                    >
                      {t("servers.actions.reconnect")}
                    </button>
                  ) : null}
                  {oauthRequired ||
                  oauthStepUp ||
                  (oauthConfigured && !oauthAuthorized) ? (
                    <button
                      type="button"
                      className="rounded border border-sky-200 bg-sky-50 px-2 py-1 text-sky-700 hover:bg-sky-100"
                      onClick={() => setOauthServer(server)}
                    >
                      {oauthStepUp
                        ? t("servers.actions.stepUp")
                        : t("servers.actions.login")}
                    </button>
                  ) : null}
                  {oauthConfigured && oauthAuthorized && !oauthRequired ? (
                    <button
                      type="button"
                      className="rounded border border-slate-200 px-2 py-1 hover:bg-slate-50 disabled:opacity-50"
                      onClick={() => logout.mutate(server.id)}
                      disabled={logout.isPending}
                    >
                      {t("servers.actions.logout")}
                    </button>
                  ) : null}
                  {oauthConfigured ? (
                    <button
                      type="button"
                      className="rounded border border-slate-200 px-2 py-1 hover:bg-slate-50"
                      onClick={() => setDiagnosticsServer(server)}
                    >
                      {t("servers.actions.diagnostics")}
                    </button>
                  ) : null}
                  {oauthConfigured ? (
                    <button
                      type="button"
                      className="rounded border border-amber-200 px-2 py-1 text-amber-700 hover:bg-amber-50 disabled:opacity-50"
                      onClick={() => {
                        void (async () => {
                          if (
                            await confirmAction(
                              t("servers.confirm.clearRegistration"),
                            )
                          ) {
                            clearRegistration.mutate(server.id);
                          }
                        })();
                      }}
                      disabled={clearRegistration.isPending}
                    >
                      {t("servers.actions.clearRegistration")}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="rounded border border-slate-200 px-2 py-1 hover:bg-slate-50"
                    onClick={() =>
                      setConfigJson({ id: server.id, name: server.name })
                    }
                  >
                    JSON
                  </button>
                  <button
                    type="button"
                    className="rounded border border-slate-200 px-2 py-1 hover:bg-slate-50 disabled:opacity-50"
                    disabled={duplicate.isPending}
                    onClick={() => duplicate.mutate(server.id)}
                  >
                    {t("servers.actions.copy")}
                  </button>
                  <button
                    type="button"
                    className="rounded border border-slate-200 px-2 py-1 hover:bg-slate-50"
                    onClick={() => void startEdit(server.id)}
                  >
                    {t("servers.actions.edit")}
                  </button>
                  <button
                    type="button"
                    className="rounded border border-red-100 px-2 py-1 text-red-500 hover:bg-red-50"
                    onClick={() => {
                      void (async () => {
                        if (
                          await confirmAction(
                            t("servers.confirm.delete", {
                              name: server.name,
                            }),
                          )
                        ) {
                          remove.mutate(server.id);
                        }
                      })();
                    }}
                  >
                    {t("servers.actions.delete")}
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {oauthServer ? (
        <OAuthLoginDialog
          serverId={oauthServer.id}
          serverName={oauthServer.name}
          onClose={() => setOauthServer(null)}
          onAuthorized={() => {
            const id = oauthServer.id;
            invalidate();
            reconnect.mutate(id);
          }}
        />
      ) : null}

      {diagnosticsServer ? (
        <OAuthDiagnosticsDialog
          serverId={diagnosticsServer.id}
          serverName={diagnosticsServer.name}
          onClose={() => setDiagnosticsServer(null)}
        />
      ) : null}

      {detail ? (
        <ErrorDetailDialog info={detail} onClose={() => setDetail(null)} />
      ) : null}

      {importOpen ? (
        <ImportDialog
          onClose={() => setImportOpen(false)}
          onImported={(report: ImportReport) => {
            toast.success(
              translate("servers.toast.imported", {
                added: report.added,
                skipped: report.skipped.length,
                failed: report.failed.length,
              }),
            );
            setImportOpen(false);
            invalidate();
          }}
        />
      ) : null}

      {exportOpen ? (
        <ExportPreviewDialog
          key={exportFormat}
          title={t("servers.export.title")}
          defaultFilename={`mcptester-servers-${new Date()
            .toISOString()
            .slice(0, 10)
            .replace(/-/g, "")}.json`}
          load={exportLoad}
          onSave={(path) => exportServers(exportFormat, path)}
          onClose={() => setExportOpen(false)}
          extra={
            <select
              className="rounded border border-slate-200 px-2 py-1 text-xs"
              value={exportFormat}
              onChange={(event) =>
                setExportFormat(event.target.value as "claude" | "vscode")
              }
            >
              <option value="claude">{t("servers.export.claudeFormat")}</option>
              <option value="vscode">{t("servers.export.vscodeFormat")}</option>
            </select>
          }
        />
      ) : null}

      {configJson ? (
        <ServerConfigDialog
          serverId={configJson.id}
          serverName={configJson.name}
          onClose={() => setConfigJson(null)}
        />
      ) : null}
    </section>
  );
}
