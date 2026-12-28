import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { cancelLoadTest } from "../../api/loadtest";
import { useT } from "../../i18n";
import { formatTime } from "../../i18n/format";
import type { MessageKey } from "../../i18n/types";
import { confirmAction } from "../../lib/confirm";
import { toast } from "../../stores/toast";
import type {
  LoadErrorSample,
  LoadStage,
  LoadTick,
  LoadRunStatus,
} from "../../types/loadtest";
import { buildStageBands, formatShortDuration, totalDurationMs } from "./chart";
import { SeriesChart } from "./SeriesChart";

interface Finished {
  run_id: string;
  status: string;
  stop_reason?: string | null;
}

type ChartTick = Pick<
  LoadTick,
  | "elapsed_ms"
  | "stage_index"
  | "stage_count"
  | "target_vus"
  | "active_vus"
  | "eligible"
  | "rps"
  | "tps"
  | "scenario_mode"
  | "p95_ms"
  | "p99_ms"
  | "error_rate"
>;

const MAX_LIVE_TICKS = 7200;

function toChartTick(tick: LoadTick): ChartTick {
  return {
    elapsed_ms: tick.elapsed_ms,
    stage_index: tick.stage_index,
    stage_count: tick.stage_count,
    target_vus: tick.target_vus,
    active_vus: tick.active_vus,
    eligible: tick.eligible,
    rps: tick.rps,
    tps: tick.tps ?? tick.rps,
    scenario_mode: tick.scenario_mode ?? false,
    p95_ms: tick.p95_ms,
    p99_ms: tick.p99_ms,
    error_rate: tick.error_rate,
  };
}

interface Props {
  runId: string;
  suiteName: string;
  profileName: string;
  startedAt: string;
  stages: LoadStage[];
  latest?: LoadTick | null;
  onFinished: (runId: string) => void;
  onClose: () => void;
}

const STATUS_KEY: Record<LoadRunStatus, MessageKey> = {
  running: "loadTest.status.running",
  completed: "loadTest.status.completed",
  failed: "loadTest.status.failed",
  canceled: "loadTest.status.canceled",
  interrupted: "loadTest.status.interrupted",
  aborted: "loadTest.status.aborted",
};

function statusLabel(status: string): MessageKey | null {
  return STATUS_KEY[status as LoadRunStatus] ?? null;
}

/** 实时看板：监听 loadtest://tick，展示 TPS/分位/错误率。 */
export function LiveDashboard({
  runId,
  suiteName,
  profileName,
  startedAt,
  stages,
  latest,
  onFinished,
  onClose,
}: Props) {
  const { t, locale, formatPercent } = useT();
  const stageList = stages ?? [];
  const bands = buildStageBands(stageList);
  const totalMs = totalDurationMs(stageList);
  const [ticks, setTicks] = useState<ChartTick[]>(
    latest ? [toChartTick(latest)] : [],
  );
  const [recentErrors, setRecentErrors] = useState<LoadErrorSample[]>(
    latest?.recent_errors ?? [],
  );
  const [finished, setFinished] = useState<Finished | null>(null);
  const [stopping, setStopping] = useState(false);

  useEffect(() => {
    let disposed = false;
    const unlistenTick = listen<LoadTick>("loadtest://tick", (event) => {
      if (disposed || event.payload.run_id !== runId) return;
      setTicks((current) =>
        [...current, toChartTick(event.payload)].slice(-MAX_LIVE_TICKS),
      );
      setRecentErrors(event.payload.recent_errors);
    });
    const unlistenFinished = listen<Finished>(
      "loadtest://run-finished",
      (event) => {
        if (disposed || event.payload.run_id !== runId) return;
        setFinished(event.payload);
        const key = statusLabel(event.payload.status);
        toast.info(t("liveDashboard.finishedToast"), {
          message: t("liveDashboard.finishedMessage", {
            status: key ? t(key) : event.payload.status,
          }),
        });
        onFinished(runId);
      },
    );
    return () => {
      disposed = true;
      void unlistenTick.then((unlisten) => unlisten());
      void unlistenFinished.then((unlisten) => unlisten());
    };
  }, [runId, onFinished, t]);

  const current = ticks[ticks.length - 1];
  const scenarioMode = current?.scenario_mode ?? false;
  const times = ticks.map((tick) => tick.elapsed_ms);
  const elapsed = current?.elapsed_ms ?? 0;
  const stageProgress =
    current && current.stage_count > 0
      ? `${Math.min(current.stage_index + 1, current.stage_count)}/${current.stage_count}`
      : "-";

  async function stop() {
    if (!(await confirmAction(t("liveDashboard.stopConfirm")))) return;
    setStopping(true);
    void cancelLoadTest(runId)
      .then(() => toast.info(t("liveDashboard.stopRequested")))
      .catch((error) => toast.fromError(error, t("liveDashboard.stopFailed")))
      .finally(() => setStopping(false));
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-slate-700">
          {t("liveDashboard.running")}
        </span>
        <span className="text-xs text-slate-400">
          {t("liveDashboard.meta", {
            suite: suiteName,
            profile: profileName,
            duration: formatShortDuration(elapsed),
            time: formatTime(startedAt, locale),
          })}
        </span>
        <span className="rounded bg-sky-50 px-2 py-0.5 text-[11px] text-sky-700">
          {t("liveDashboard.stage", { progress: stageProgress })}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {finished ? (
            <button
              type="button"
              className="rounded bg-slate-800 px-2 py-1 text-xs text-white hover:bg-slate-700"
              onClick={() => onFinished(runId)}
            >
              {t("liveDashboard.viewResult")}
            </button>
          ) : (
            <button
              type="button"
              className="rounded border border-red-100 px-2 py-1 text-xs text-red-500 hover:bg-red-50 disabled:opacity-50"
              disabled={stopping}
              onClick={() => void stop()}
            >
              {stopping ? t("liveDashboard.stopping") : t("liveDashboard.stop")}
            </button>
          )}
          <button
            type="button"
            className="rounded border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50"
            onClick={onClose}
          >
            {t("liveDashboard.collapse")}
          </button>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-6">
        <Metric
          label={t("liveDashboard.tps")}
          value={current ? (current.tps ?? current.rps).toFixed(1) : "-"}
        />
        <Metric
          label={t("liveDashboard.callRps")}
          value={current ? current.rps.toFixed(1) : "-"}
        />
        <Metric label="p95" value={current ? `${current.p95_ms}ms` : "-"} />
        <Metric label="p99" value={current ? `${current.p99_ms}ms` : "-"} />
        <Metric
          label={t("liveDashboard.errorRate")}
          value={current ? formatPercent(current.error_rate) : "-"}
          tone={current && current.error_rate > 0.05 ? "bad" : undefined}
        />
        <Metric
          label={t("liveDashboard.activeVus")}
          value={current ? `${current.active_vus}/${current.target_vus}` : "-"}
        />
      </div>

      <div className="mt-3 grid gap-2 md:grid-cols-2">
        <SeriesChart
          series={[
            {
              label: t("runResult.chartTargetVus"),
              color: "#94a3b8",
              values: ticks.map((tick) => tick.target_vus),
              dashed: true,
            },
            {
              label: t("runResult.chartActiveVus"),
              color: "#0284c7",
              values: ticks.map((tick) => tick.active_vus),
            },
          ]}
          times={times}
          xMaxMs={totalMs || undefined}
          stages={bands}
          showStageLabels
          unit={t("runResult.unitVus")}
        />
        <SeriesChart
          series={[
            {
              label: t("runResult.chartTps"),
              color: "#0284c7",
              values: ticks.map((tick) => tick.tps ?? tick.rps),
            },
            ...(scenarioMode
              ? [
                  {
                    label: t("runResult.chartCallRps"),
                    color: "#94a3b8",
                    values: ticks.map((tick) => tick.rps),
                    dashed: true,
                  },
                ]
              : []),
          ]}
          times={times}
          xMaxMs={totalMs || undefined}
          stages={bands}
          unit={t("runResult.unitTps")}
        />
        <SeriesChart
          series={[
            {
              label: "p95",
              color: "#7c3aed",
              values: ticks.map((tick) => tick.p95_ms),
            },
            {
              label: "p99",
              color: "#db2777",
              values: ticks.map((tick) => tick.p99_ms),
            },
          ]}
          times={times}
          xMaxMs={totalMs || undefined}
          stages={bands}
          unit="ms"
        />
        <SeriesChart
          series={[
            {
              label: t("runResult.chartErrorRate"),
              color: "#dc2626",
              values: ticks.map((tick) => tick.error_rate * 100),
            },
          ]}
          times={times}
          xMaxMs={totalMs || undefined}
          stages={bands}
          unit="%"
        />
      </div>
      <div className="mt-2 rounded border border-slate-200 bg-white p-2">
        <div className="text-[10px] text-slate-400">
          {t("liveDashboard.recentErrors")}
        </div>
        <div className="mt-1 max-h-24 space-y-1 overflow-y-auto text-[11px]">
          {recentErrors.length === 0 ? (
            <div className="text-slate-400">{t("liveDashboard.none")}</div>
          ) : (
            recentErrors.map((error, index) => (
              <div
                key={`${error.at}-${index}`}
                className="truncate text-red-600"
              >
                {error.case_name} · {error.status} · {error.message}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

function Metric({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "bad";
}) {
  return (
    <div className="rounded border border-slate-100 bg-slate-50 px-2 py-1.5">
      <div className="text-[10px] text-slate-400">{label}</div>
      <div
        className={`text-sm font-semibold ${
          tone === "bad" ? "text-red-600" : "text-slate-700"
        }`}
      >
        {value}
      </div>
    </div>
  );
}
