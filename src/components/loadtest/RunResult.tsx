import { useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { exportLoadRun } from "../../api/loadtest";
import { useT } from "../../i18n";
import type { MessageKey } from "../../i18n/types";
import { toast } from "../../stores/toast";
import type {
  LoadOperationSummary,
  LoadRun,
  LoadRunStatus,
} from "../../types/loadtest";
import {
  SHARE_UNITS,
  normalizeShares,
  sumShares,
} from "../../lib/loadAllocation";
import {
  buildStageBands,
  formatShortDuration,
  resolveXMax,
  totalDurationMs,
} from "./chart";
import { SeriesChart } from "./SeriesChart";

const STATUS_KEY: Record<LoadRunStatus, MessageKey> = {
  running: "loadTest.status.running",
  completed: "loadTest.status.completed",
  failed: "loadTest.status.failed",
  canceled: "loadTest.status.canceled",
  interrupted: "loadTest.status.interrupted",
  aborted: "loadTest.status.aborted",
};

const STOP_REASON_KEY: Record<string, MessageKey> = {
  user: "runResult.stopReasonCode.user",
  connect_failed: "runResult.stopReasonCode.connect_failed",
  error_rate: "runResult.stopReasonCode.error_rate",
  p99: "runResult.stopReasonCode.p99",
  transport_error: "runResult.stopReasonCode.transport_error",
  idle: "runResult.stopReasonCode.idle",
  already_running: "runResult.stopReasonCode.already_running",
};

interface ConfiguredOperationRow {
  caseId: string;
  name: string;
  weight: number;
  summary?: LoadOperationSummary;
}

interface OperationRow extends ConfiguredOperationRow {
  configured: boolean;
}

/** 压测结果详情。 */
export function RunResult({ run }: { run: LoadRun }) {
  const { t, formatDate, formatPercent } = useT();
  const [exporting, setExporting] = useState(false);
  const summary = run.summary;
  const hasSamples = summary.eligible > 0;
  const plannedMs = totalDurationMs(run.profile.stages);
  const lastAt = run.series[run.series.length - 1]?.at_ms ?? 0;
  const xMaxMs = resolveXMax(run.status, plannedMs, lastAt);
  const times = run.series.map((point) => point.at_ms);
  const stageBands = buildStageBands(run.profile.stages);
  const distinctStatusKey = STATUS_KEY[run.status];
  const stopReasonKey = run.stop_reason
    ? STOP_REASON_KEY[run.stop_reason]
    : undefined;
  const distributions: { key: MessageKey; value: number; tone: string }[] = [
    {
      key: "runResult.distribution.success",
      value: summary.ok,
      tone: "text-emerald-600",
    },
    {
      key: "runResult.distribution.toolError",
      value: summary.tool_error,
      tone: "text-amber-600",
    },
    {
      key: "runResult.distribution.rpcError",
      value: summary.rpc_error,
      tone: "text-red-600",
    },
    {
      key: "runResult.distribution.timeout",
      value: summary.timeout,
      tone: "text-red-600",
    },
    {
      key: "runResult.distribution.transportError",
      value: summary.transport_error,
      tone: "text-red-600",
    },
    {
      key: "runResult.distribution.authError",
      value: summary.auth_error,
      tone: "text-red-600",
    },
    {
      key: "runResult.distribution.canceled",
      value: summary.canceled,
      tone: "text-slate-500",
    },
    {
      key: "runResult.distribution.inputRequired",
      value: summary.input_required,
      tone: "text-amber-600",
    },
    {
      key: "runResult.distribution.other",
      value: summary.other_error,
      tone: "text-red-600",
    },
  ];

  const summaryOperations = summary.operations ?? [];
  const summaryByCase = new Map(
    summaryOperations.map((operation) => [operation.case_id, operation]),
  );
  const configured: ConfiguredOperationRow[] =
    (run.operations ?? []).length > 0
      ? run.operations.map((operation) => ({
          caseId: operation.case_id,
          name: operation.name,
          weight: operation.weight,
          summary: summaryByCase.get(operation.case_id),
        }))
      : (run.profile.operations ?? []).map((operation) => {
          const item = summaryByCase.get(operation.case_id);
          return {
            caseId: operation.case_id,
            name: item?.name ?? operation.case_id,
            weight: operation.weight,
            summary: item,
          };
        });
  const configuredWeights = configured.map((row) => row.weight);
  const configuredUnits =
    sumShares(configuredWeights) > 0 ? normalizeShares(configuredWeights) : [];
  const configuredUnitByCase = new Map<string, number>();
  if (configuredUnits.length > 0) {
    configured.forEach((row, index) =>
      configuredUnitByCase.set(row.caseId, configuredUnits[index] ?? 0),
    );
  }
  const configuredIds = new Set(configured.map((row) => row.caseId));
  const extras: OperationRow[] = summaryOperations
    .filter((operation) => !configuredIds.has(operation.case_id))
    .map((operation) => ({
      caseId: operation.case_id,
      name: operation.name,
      weight: 0,
      summary: operation,
      configured: false,
    }));
  const rows: OperationRow[] = [
    ...configured.map((row) => ({ ...row, configured: true })),
    ...extras,
  ];

  async function exportJson() {
    const path = await save({
      title: t("runResult.exportTitle"),
      defaultPath: `mcptester-load-${run.id.slice(0, 8)}.json`,
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (!path) return;
    setExporting(true);
    try {
      await exportLoadRun(run.id, path);
      toast.success(t("runResult.exported"), { message: path });
    } catch (error) {
      toast.fromError(error, t("runResult.exportFailed"));
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-slate-800">
            {run.profile_name}
          </h3>
          <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
            {distinctStatusKey ? t(distinctStatusKey) : run.status}
          </span>
          <span className="text-xs text-slate-400">
            {run.suite_name} · {run.server_name}
          </span>
          {run.stop_reason ? (
            <span className="text-[11px] text-red-500">
              {t("runResult.stopReason", {
                reason: stopReasonKey ? t(stopReasonKey) : run.stop_reason,
              })}
            </span>
          ) : null}
          <button
            type="button"
            className="ml-auto rounded border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 disabled:opacity-50"
            disabled={exporting}
            onClick={() => void exportJson()}
          >
            {exporting ? t("runResult.exporting") : t("runResult.exportJson")}
          </button>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-6">
          <Metric
            label={t("runResult.metricTotal")}
            value={String(summary.total)}
          />
          <Metric
            label={t("runResult.metricSuccessRate")}
            value={hasSamples ? formatPercent(summary.success_rate) : "-"}
          />
          <Metric
            label={t("runResult.metricRps")}
            value={summary.rps.toFixed(2)}
          />
          <Metric
            label={t("runResult.metricP95")}
            value={hasSamples ? `${summary.p95_ms}ms` : "-"}
          />
          <Metric
            label={t("runResult.metricP99")}
            value={hasSamples ? `${summary.p99_ms}ms` : "-"}
          />
          <Metric
            label={t("runResult.metricDuration")}
            value={formatShortDuration(summary.duration_ms)}
          />
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
          {distributions.map(({ key, value, tone }) => (
            <span key={key} className={tone}>
              {t(key)} {value}
            </span>
          ))}
          {!hasSamples ? (
            <span className="text-slate-400">{t("runResult.noSamples")}</span>
          ) : null}
        </div>
      </div>

      <div className="grid gap-2 md:grid-cols-3">
        <SeriesChart
          series={[
            {
              label: t("runResult.chartRps"),
              color: "#0284c7",
              values: run.series.map((point) => point.rps),
            },
          ]}
          times={times}
          xMaxMs={xMaxMs}
          stages={stageBands}
          showStageLabels
          unit={t("runResult.unitRps")}
        />
        <SeriesChart
          series={[
            {
              label: t("runResult.chartP95"),
              color: "#7c3aed",
              values: run.series.map((point) => point.p95_ms),
            },
            {
              label: t("runResult.chartP99"),
              color: "#db2777",
              values: run.series.map((point) => point.p99_ms),
            },
          ]}
          times={times}
          xMaxMs={xMaxMs}
          stages={stageBands}
          unit={t("runResult.unitMs")}
        />
        <SeriesChart
          series={[
            {
              label: t("runResult.chartErrorRate"),
              color: "#dc2626",
              values: run.series.map((point) => point.error_rate * 100),
            },
          ]}
          times={times}
          xMaxMs={xMaxMs}
          stages={stageBands}
          unit="%"
        />
      </div>

      <div className="rounded-lg border border-slate-200 bg-white p-3">
        <div className="mb-2 text-xs font-medium text-slate-500">
          {t("runResult.operationBreakdown")}
        </div>
        <div className="mb-1 text-[11px] text-slate-400">
          {t("runResult.operationNote")}
        </div>
        {rows.length === 0 ? (
          <div className="py-2 text-xs text-slate-400">
            {t("runResult.noOperationData")}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-[11px] text-slate-400">
                <tr>
                  <th className="py-1 pr-3">{t("runResult.colCase")}</th>
                  <th className="py-1 pr-3">{t("runResult.colConfigured")}</th>
                  <th className="py-1 pr-3">{t("runResult.colTotalActual")}</th>
                  <th className="py-1 pr-3">{t("runResult.colOk")}</th>
                  <th className="py-1 pr-3">{t("runResult.colErrors")}</th>
                  <th className="py-1 pr-3">{t("runResult.colSuccessRate")}</th>
                  <th className="py-1 pr-3">{t("runResult.colAvg")}</th>
                  <th className="py-1 pr-3">{t("runResult.colP95")}</th>
                  <th className="py-1">{t("runResult.colP99")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const eligible = row.summary?.eligible ?? 0;
                  const total = row.summary?.total ?? 0;
                  const canceled = row.summary?.canceled ?? 0;
                  const configuredText =
                    row.configured && configuredUnits.length > 0
                      ? formatPercent(
                          (configuredUnitByCase.get(row.caseId) ?? 0) /
                            SHARE_UNITS,
                        )
                      : "-";
                  const actualText = hasSamples
                    ? formatPercent(eligible / summary.eligible)
                    : "-";
                  return (
                    <tr key={row.caseId} className="border-t border-slate-100">
                      <td className="py-1 pr-3 text-slate-700">{row.name}</td>
                      <td className="py-1 pr-3">
                        <div>{configuredText}</div>
                        <div className="text-[10px] text-slate-400">
                          {row.configured
                            ? t("runResult.weight", { weight: row.weight })
                            : "-"}
                        </div>
                      </td>
                      <td className="py-1 pr-3">
                        <div>{total}</div>
                        <div className="text-[10px] text-slate-400">
                          {t("runResult.actual", { value: actualText })}
                          {canceled > 0
                            ? t("runResult.canceledSuffix", {
                                count: canceled,
                              })
                            : ""}
                        </div>
                      </td>
                      <td className="py-1 pr-3 text-emerald-600">
                        {row.summary?.ok ?? 0}
                      </td>
                      <td className="py-1 pr-3 text-red-600">
                        {row.summary?.errors ?? 0}
                      </td>
                      <td className="py-1 pr-3">
                        {eligible > 0
                          ? formatPercent(row.summary?.success_rate ?? 0)
                          : "-"}
                      </td>
                      <td className="py-1 pr-3">
                        {eligible > 0
                          ? `${(row.summary?.avg_ms ?? 0).toFixed(1)}ms`
                          : "-"}
                      </td>
                      <td className="py-1 pr-3">
                        {eligible > 0 ? `${row.summary?.p95_ms ?? 0}ms` : "-"}
                      </td>
                      <td className="py-1">
                        {eligible > 0 ? `${row.summary?.p99_ms ?? 0}ms` : "-"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="grid gap-2 md:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white p-3">
          <div className="mb-2 text-xs font-medium text-slate-500">
            {t("runResult.errorSamples")}
          </div>
          <div className="max-h-48 space-y-1 overflow-y-auto text-[11px]">
            {run.errors.length === 0 ? (
              <div className="text-slate-400">
                {t("runResult.noErrorSamples")}
              </div>
            ) : (
              run.errors.map((error, index) => (
                <div key={`${error.at}-${index}`} className="text-red-600">
                  {error.case_name} · {error.status} · {error.duration_ms}ms ·{" "}
                  {error.message}
                </div>
              ))
            )}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-3 text-xs">
          <div className="mb-2 text-xs font-medium text-slate-500">
            {t("runResult.environment")}
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-slate-600">
            <span>{t("runResult.appVersion")}</span>
            <span>{run.manifest.app_version}</span>
            <span>{t("runResult.transport")}</span>
            <span>{run.manifest.transport}</span>
            <span>{t("runResult.protocol")}</span>
            <span>{run.manifest.protocol_version}</span>
            <span>{t("runResult.lifecycle")}</span>
            <span>{run.manifest.lifecycle}</span>
            <span>{t("runResult.capabilityHash")}</span>
            <span className="truncate">{run.manifest.capability_hash}</span>
            <span>{t("runResult.startedAt")}</span>
            <span>{formatDate(run.started_at)}</span>
            <span>{t("runResult.finishedAt")}</span>
            <span>{run.finished_at ? formatDate(run.finished_at) : "-"}</span>
          </div>
          {run.manifest.capability_stale ? (
            <div className="mt-2 text-amber-600">{t("runResult.stale")}</div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div
      data-testid={`metric-${label}`}
      className="rounded border border-slate-100 bg-slate-50 px-2 py-1.5"
    >
      <div className="text-[10px] text-slate-400">{label}</div>
      <div className="text-sm font-semibold text-slate-700">{value}</div>
    </div>
  );
}
