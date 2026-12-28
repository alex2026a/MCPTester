import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { EmptyState } from "../components/EmptyState";
import { ServerSelect } from "../components/ServerSelect";
import { ServerStatusActions } from "../components/ServerStatusActions";
import { ConnectionBanner } from "../components/ConnectionBanner";
import { LiveDashboard } from "../components/loadtest/LiveDashboard";
import { ProfileDialog } from "../components/loadtest/ProfileDialog";
import { RunResult } from "../components/loadtest/RunResult";
import { getActiveLoadTest, getLoadRun, listLoadRuns } from "../api/loadtest";
import { listServers } from "../api/servers";
import { listTestCases, listTestSuites } from "../api/tests";
import { useT } from "../i18n";
import type { MessageKey } from "../i18n/types";
import { pickDefaultServerId } from "../lib/serverOrder";
import type { LoadRunStatus, LoadStage } from "../types/loadtest";

const STATUS_KEY: Record<LoadRunStatus, MessageKey> = {
  running: "loadTest.status.running",
  completed: "loadTest.status.completed",
  failed: "loadTest.status.failed",
  canceled: "loadTest.status.canceled",
  interrupted: "loadTest.status.interrupted",
  aborted: "loadTest.status.aborted",
};

const STATUS_CLASS: Record<LoadRunStatus, string> = {
  running: "bg-sky-50 text-sky-700",
  completed: "bg-emerald-50 text-emerald-600",
  failed: "bg-red-50 text-red-600",
  canceled: "bg-slate-100 text-slate-600",
  interrupted: "bg-amber-50 text-amber-700",
  aborted: "bg-red-50 text-red-600",
};

/** 压测页：配置、实时看板、历史与结果。 */
export function LoadTest() {
  const { t, formatDate, formatPercent } = useT();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const servers = useQuery({ queryKey: ["servers"], queryFn: listServers });
  const [serverId, setServerId] = useState("");
  const [suiteId, setSuiteId] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [hiddenRunId, setHiddenRunId] = useState<string | null>(null);
  const [localActive, setLocalActive] = useState<{
    runId: string;
    suiteName: string;
    profileName: string;
    startedAt: string;
    stages: LoadStage[];
  } | null>(null);

  const serverList = servers.data ?? [];
  const activeServerId = serverId || pickDefaultServerId(serverList);
  const activeServer = serverList.find((item) => item.id === activeServerId);
  const ready = activeServer?.state.state === "ready";

  const suites = useQuery({
    queryKey: ["test-suites", activeServerId],
    queryFn: () => listTestSuites(activeServerId || null),
    enabled: Boolean(activeServerId),
  });
  const suiteList = suites.data ?? [];
  const activeSuite =
    suiteList.find((item) => item.id === suiteId) ?? suiteList[0];

  const cases = useQuery({
    queryKey: ["test-cases", activeSuite?.id],
    queryFn: () => listTestCases(activeSuite?.id ?? ""),
    enabled: Boolean(activeSuite?.id),
  });
  const caseList = useMemo(
    () => (cases.data ?? []).filter((item) => item.enabled),
    [cases.data],
  );

  const active = useQuery({
    queryKey: ["active-load-run"],
    queryFn: getActiveLoadTest,
    refetchInterval: 5000,
  });
  const runs = useQuery({
    queryKey: ["load-runs", activeServerId],
    queryFn: () => listLoadRuns(activeServerId || null, 0, 50),
    refetchInterval: 5000,
  });
  const runList = runs.data?.items ?? [];
  const selectedRunId = searchParams.get("run") ?? runList[0]?.id ?? "";
  const detail = useQuery({
    queryKey: ["load-run", selectedRunId],
    queryFn: () => getLoadRun(selectedRunId),
    enabled: Boolean(selectedRunId),
  });

  const liveCandidate = localActive
    ? {
        runId: localActive.runId,
        suiteName: localActive.suiteName,
        profileName: localActive.profileName,
        startedAt: localActive.startedAt,
        stages: localActive.stages,
      }
    : active.data
      ? {
          runId: active.data.run_id,
          suiteName: active.data.suite_name,
          profileName: active.data.profile_name,
          startedAt: active.data.started_at,
          stages: active.data.stages ?? [],
        }
      : null;
  const live =
    liveCandidate && hiddenRunId !== liveCandidate.runId ? liveCandidate : null;
  const latest =
    live && active.data?.run_id === live.runId ? active.data.latest : null;

  function selectRun(runId: string) {
    setSearchParams({ run: runId }, { replace: true });
  }

  function refresh(runId?: string) {
    void queryClient.invalidateQueries({ queryKey: ["load-runs"] });
    void queryClient.invalidateQueries({ queryKey: ["active-load-run"] });
    // 运行结束后 detail 的 key 仍是同一个 run_id；必须显式失效，
    // 否则会继续显示启动时缓存的「运行中 + 0」。
    void queryClient.invalidateQueries({
      queryKey: runId ? ["load-run", runId] : ["load-run"],
    });
  }

  return (
    <section className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-xl font-semibold text-slate-800">
          {t("loadTest.title")}
        </h2>
        <ServerSelect
          servers={serverList}
          value={activeServerId}
          onChange={(id) => {
            setServerId(id);
            setSuiteId("");
            setSearchParams({}, { replace: true });
          }}
          placeholder={t("loadTest.selectServer")}
          className="rounded border border-slate-200 px-2 py-1 text-xs"
          ariaLabel={t("loadTest.selectServerAria")}
        />
        <ServerStatusActions key={activeServer?.id} server={activeServer} />
        <select
          className="rounded border border-slate-200 px-2 py-1 text-xs"
          value={activeSuite?.id ?? ""}
          onChange={(event) => {
            setSuiteId(event.target.value);
            setSearchParams({}, { replace: true });
          }}
          disabled={suiteList.length === 0}
          aria-label={t("loadTest.selectSuiteAria")}
        >
          {suiteList.length === 0 ? (
            <option value="">{t("loadTest.noSuite")}</option>
          ) : (
            suiteList.map((suite) => (
              <option key={suite.id} value={suite.id}>
                {t("loadTest.suiteOption", {
                  name: suite.name,
                  count: suite.enabled_count,
                })}
              </option>
            ))
          )}
        </select>
        <button
          type="button"
          className="rounded bg-slate-800 px-3 py-1 text-xs text-white hover:bg-slate-700 disabled:opacity-50"
          disabled={
            !ready || !activeSuite || caseList.length === 0 || Boolean(live)
          }
          title={
            !ready
              ? t("loadTest.serverNotConnected")
              : !activeSuite
                ? t("loadTest.createSuiteFirst")
                : caseList.length === 0
                  ? t("loadTest.noEnabledCases")
                  : undefined
          }
          onClick={() => setDialogOpen(true)}
        >
          {t("loadTest.newLoadTest")}
        </button>
        <span className="ml-auto text-[11px] text-slate-400">
          {t("loadTest.scopeNote")}
        </span>
      </div>

      {activeServer && !ready ? (
        <ConnectionBanner server={activeServer} />
      ) : null}

      {live ? (
        <LiveDashboard
          runId={live.runId}
          suiteName={live.suiteName}
          profileName={live.profileName}
          startedAt={live.startedAt}
          stages={live.stages}
          latest={latest}
          onFinished={(runId) => {
            setLocalActive(null);
            setHiddenRunId(runId);
            selectRun(runId);
            refresh(runId);
          }}
          onClose={() => {
            setHiddenRunId(live.runId);
            setLocalActive(null);
          }}
        />
      ) : null}

      <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-[280px_minmax(0,1fr)]">
        <div className="flex min-h-0 flex-col rounded-lg border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2 text-xs font-medium text-slate-500">
            <span>{t("loadTest.history")}</span>
            <button
              type="button"
              className="text-[11px] text-slate-400 hover:text-slate-600"
              onClick={() => refresh()}
            >
              {t("loadTest.refresh")}
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {runs.isLoading ? (
              <div className="p-2 text-xs text-slate-400">
                {t("loadTest.loading")}
              </div>
            ) : runList.length === 0 ? (
              <div className="p-2 text-xs text-slate-400">
                {t("loadTest.noRuns")}
              </div>
            ) : (
              <div className="space-y-1">
                {runList.map((run) => (
                  <button
                    key={run.id}
                    type="button"
                    className={`w-full rounded border px-2 py-1.5 text-left text-xs ${
                      selectedRunId === run.id
                        ? "border-slate-300 bg-slate-50"
                        : "border-transparent hover:bg-slate-50"
                    }`}
                    onClick={() => selectRun(run.id)}
                  >
                    <div className="flex items-center gap-1">
                      <span className="min-w-0 flex-1 truncate font-medium text-slate-700">
                        {run.profile_name}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] ${STATUS_CLASS[run.status]}`}
                      >
                        {t(STATUS_KEY[run.status] ?? "loadTest.status.failed")}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate text-[10px] text-slate-400">
                      {run.suite_name} · {formatDate(run.started_at)}
                    </div>
                    <div className="mt-0.5 flex gap-2 text-[10px] text-slate-500">
                      <span>{t("loadTest.calls", { count: run.total })}</span>
                      <span>{formatPercent(run.success_rate, 0)}</span>
                      <span>
                        {(run.scenario_total ?? 0) > 0 ||
                        (run.tps ?? 0) > 0
                          ? `${(run.tps ?? 0).toFixed(1)} ${t("loadTest.tpsUnit")}`
                          : `${run.rps.toFixed(1)} req/s`}
                      </span>
                      <span>p95 {run.p95_ms}ms</span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="min-h-0 overflow-y-auto">
          {detail.isLoading ? (
            <div className="p-4 text-xs text-slate-400">
              {t("loadTest.loadingResult")}
            </div>
          ) : detail.data ? (
            <RunResult run={detail.data} />
          ) : (
            <EmptyState
              title={t("loadTest.emptyTitle")}
              description={t("loadTest.emptyDescription")}
            />
          )}
        </div>
      </div>

      {dialogOpen && activeServerId && activeSuite ? (
        <ProfileDialog
          serverId={activeServerId}
          suiteId={activeSuite.id}
          suiteName={activeSuite.name}
          cases={caseList}
          onClose={() => setDialogOpen(false)}
          onStarted={(runId, profileName, stages) => {
            setHiddenRunId(null);
            setLocalActive({
              runId,
              suiteName: activeSuite.name,
              profileName,
              startedAt: new Date().toISOString(),
              stages,
            });
            refresh();
          }}
        />
      ) : null}
    </section>
  );
}
