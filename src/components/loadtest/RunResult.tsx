import { useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { exportLoadRun } from "../../api/loadtest";
import { useT } from "../../i18n";
import { formatTime } from "../../i18n/format";
import type { MessageKey } from "../../i18n/types";
import { toast } from "../../stores/toast";
import type {
  LoadCallStatus,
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
  sanitizeTargetVus,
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

const CALL_STATUS_KEY: Record<LoadCallStatus, MessageKey> = {
  ok: "runResult.distribution.success",
  tool_error: "runResult.distribution.toolError",
  rpc_error: "runResult.distribution.rpcError",
  timeout: "runResult.distribution.timeout",
  transport_error: "runResult.distribution.transportError",
  auth_error: "runResult.distribution.authError",
  canceled: "runResult.distribution.canceled",
  input_required: "runResult.distribution.inputRequired",
  other_error: "runResult.distribution.other",
};

type ResultTab = "overview" | "errors" | "info";

const TABS: { key: ResultTab; labelKey: MessageKey }[] = [
  { key: "overview", labelKey: "runResult.tabOverview" },
  { key: "errors", labelKey: "runResult.tabErrors" },
  { key: "info", labelKey: "runResult.tabInfo" },
];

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
  const { t, locale, formatDate, formatPercent } = useT();
  const [exporting, setExporting] = useState(false);
  const [tab, setTab] = useState<ResultTab>("overview");
  const summary = run.summary;
  const scenarioSummaries = summary.scenarios ?? [];
  const scenarioMode =
    (run.profile.scenarios?.length ?? 0) > 0 ||
    scenarioSummaries.length > 0;
  const scenarioWeightTotal = scenarioSummaries.reduce(
    (sum, item) => sum + item.weight,
    0,
  );
  const hasSamples = summary.eligible > 0;
  const totalErrors = Math.max(
    0,
    summary.total - summary.canceled - summary.ok,
  );
  const plannedMs = totalDurationMs(run.profile.stages);
  const lastAt = run.series[run.series.length - 1]?.at_ms ?? 0;
  const xMaxMs = resolveXMax(run.status, plannedMs, lastAt);
  const times = run.series.map((point) => point.at_ms);
  const stageBands = buildStageBands(run.profile.stages);
  const targetVus = sanitizeTargetVus(
    run.series.map((point) => point.target_vus),
  );
  const activeVus = run.series.map((point) => point.active_vus);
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
  const thinkTime =
    run.profile.think_time_min_ms === run.profile.think_time_max_ms
      ? `${run.profile.think_time_min_ms}ms`
      : `${run.profile.think_time_min_ms}–${run.profile.think_time_max_ms}ms`;
  const abortParts: string[] = [];
  if (run.profile.abort_error_rate !== null) {
    abortParts.push(
      t("runResult.abortErrorRateValue", {
        rate: formatPercent(run.profile.abort_error_rate),
      }),
    );
  }
  if (run.profile.abort_p99_ms !== null) {
    abortParts.push(
      t("runResult.abortP99Value", { ms: run.profile.abort_p99_ms }),
    );
  }
  const abortText =
    abortParts.length > 0
      ? abortParts.join(t("common.listSeparator"))
      : t("runResult.abortOff");
  const operationCount =
    run.operations.length > 0
      ? run.operations.length
      : run.profile.operations.length;
  const yes = t("runResult.yes");
  const no = t("runResult.no");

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
        <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-7">
          <Metric
            label={t("runResult.metricTotal")}
            value={String(summary.total)}
          />
          <Metric
            label={t("runResult.metricSuccessRate")}
            value={hasSamples ? formatPercent(summary.success_rate) : "-"}
          />
          <Metric
            label={t("runResult.metricTps")}
            value={(scenarioMode ? (summary.tps ?? 0) : summary.rps).toFixed(2)}
          />
          <Metric
            label={t("runResult.metricCallRps")}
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

      <div
        className="flex flex-wrap items-center gap-1 border-b border-slate-200 pb-1"
        role="tablist"
        aria-label={t("runResult.tabsAria")}
      >
        {TABS.map(({ key, labelKey }) => (
          <button
            key={key}
            id={`run-result-tab-${key}`}
            type="button"
            role="tab"
            aria-selected={tab === key}
            aria-controls={`run-result-panel-${key}`}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs ${
              tab === key
                ? "bg-slate-800 text-white"
                : "border border-slate-200 text-slate-600 hover:bg-slate-50"
            }`}
            onClick={() => setTab(key)}
          >
            {t(labelKey)}
            {key === "errors" && totalErrors > 0 ? (
              <span
                className={`rounded px-1 text-[10px] ${
                  tab === key
                    ? "bg-white/20 text-white"
                    : "bg-red-50 text-red-600"
                }`}
              >
                {totalErrors}
              </span>
            ) : null}
          </button>
        ))}
      </div>

      {tab === "overview" ? (
        <div
          id="run-result-panel-overview"
          role="tabpanel"
          aria-labelledby="run-result-tab-overview"
          className="space-y-3"
        >
          <div className="grid gap-2 md:grid-cols-2">
            <SeriesChart
              series={[
                {
                  label: t("runResult.chartTargetVus"),
                  color: "#94a3b8",
                  values: targetVus,
                  dashed: true,
                },
                {
                  label: t("runResult.chartActiveVus"),
                  color: "#0284c7",
                  values: activeVus,
                },
              ]}
              times={times}
              xMaxMs={xMaxMs}
              stages={stageBands}
              showStageLabels
              unit={t("runResult.unitVus")}
            />
            <SeriesChart
              series={[
                {
                  label: t("runResult.chartTps"),
                  color: "#0284c7",
                  values: run.series.map((point) =>
                    scenarioMode ? (point.tps ?? 0) : point.rps,
                  ),
                },
                ...(scenarioMode
                  ? [
                      {
                        label: t("runResult.chartCallRps"),
                        color: "#94a3b8",
                        values: run.series.map((point) => point.rps),
                        dashed: true,
                      },
                    ]
                  : []),
              ]}
              times={times}
              xMaxMs={xMaxMs}
              stages={stageBands}
              unit={t("runResult.unitTps")}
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

          {scenarioMode ? (
            <div className="rounded-lg border border-slate-200 bg-white p-3">
              <div className="mb-2 flex flex-wrap items-baseline gap-2 text-xs font-medium text-slate-500">
                <span>{t("runResult.scenarioBreakdown")}</span>
                <span className="text-[11px] font-normal text-slate-400">
                  {t("runResult.scenarioSummary", {
                    total: summary.scenario_total ?? 0,
                    rate: formatPercent(summary.scenario_success_rate ?? 0),
                  })}
                </span>
              </div>
              <div className="mb-1 text-[11px] text-slate-400">
                {t("runResult.scenarioNote")}
              </div>
              {scenarioSummaries.length === 0 ? (
                <div className="py-2 text-xs text-slate-400">
                  {t("runResult.noScenarioData")}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="text-[11px] text-slate-400">
                      <tr>
                        <th className="py-1 pr-3">{t("runResult.colScenario")}</th>
                        <th className="py-1 pr-3">{t("runResult.colSteps")}</th>
                        <th className="py-1 pr-3">
                          {t("runResult.colConfigured")}
                        </th>
                        <th className="py-1 pr-3">
                          {t("runResult.colTotalActual")}
                        </th>
                        <th className="py-1 pr-3">
                          {t("runResult.colSuccessRate")}
                        </th>
                        <th className="py-1 pr-3">{t("runResult.colTps")}</th>
                        <th className="py-1 pr-3">{t("runResult.colAvg")}</th>
                        <th className="py-1 pr-3">{t("runResult.colP95")}</th>
                        <th className="py-1">{t("runResult.colP99")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {scenarioSummaries.map((scenario) => {
                        const eligible =
                          scenario.total - scenario.canceled;
                        const configured =
                          scenarioWeightTotal > 0
                            ? formatPercent(
                                scenario.weight / scenarioWeightTotal,
                              )
                            : "-";
                        return (
                          <tr
                            key={scenario.scenario_id}
                            className="border-t border-slate-100"
                          >
                            <td className="py-1 pr-3 text-slate-700">
                              {scenario.name}
                            </td>
                            <td className="py-1 pr-3 text-slate-500">
                              {scenario.steps}
                            </td>
                            <td className="py-1 pr-3">
                              <div>{configured}</div>
                              <div className="text-[10px] text-slate-400">
                                {t("runResult.weight", {
                                  weight: scenario.weight,
                                })}
                              </div>
                            </td>
                            <td className="py-1 pr-3">
                              <div>{scenario.total}</div>
                              <div className="text-[10px] text-slate-400">
                                {scenario.canceled > 0
                                  ? t("runResult.canceledSuffix", {
                                      count: scenario.canceled,
                                    })
                                  : "-"}
                              </div>
                            </td>
                            <td className="py-1 pr-3">
                              {eligible > 0
                                ? formatPercent(scenario.success_rate)
                                : "-"}
                            </td>
                            <td className="py-1 pr-3 tabular-nums">
                              {scenario.tps.toFixed(2)}
                            </td>
                            <td className="py-1 pr-3">
                              {eligible > 0
                                ? `${scenario.avg_ms.toFixed(1)}ms`
                                : "-"}
                            </td>
                            <td className="py-1 pr-3">
                              {eligible > 0 ? `${scenario.p95_ms}ms` : "-"}
                            </td>
                            <td className="py-1">
                              {eligible > 0 ? `${scenario.p99_ms}ms` : "-"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}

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
                      <th className="py-1 pr-3">
                        {t("runResult.colConfigured")}
                      </th>
                      <th className="py-1 pr-3">
                        {t("runResult.colTotalActual")}
                      </th>
                      <th className="py-1 pr-3">{t("runResult.colOk")}</th>
                      <th className="py-1 pr-3">{t("runResult.colErrors")}</th>
                      <th className="py-1 pr-3">
                        {t("runResult.colSuccessRate")}
                      </th>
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
                        !scenarioMode &&
                        row.configured &&
                        configuredUnits.length > 0
                          ? formatPercent(
                              (configuredUnitByCase.get(row.caseId) ?? 0) /
                                SHARE_UNITS,
                            )
                          : "-";
                      const actualText = hasSamples
                        ? formatPercent(eligible / summary.eligible)
                        : "-";
                      return (
                        <tr
                          key={row.caseId}
                          className="border-t border-slate-100"
                        >
                          <td className="py-1 pr-3 text-slate-700">
                            {row.name}
                          </td>
                          <td className="py-1 pr-3">
                            <div>{configuredText}</div>
                            <div className="text-[10px] text-slate-400">
                              {row.configured && !scenarioMode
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
                            {eligible > 0
                              ? `${row.summary?.p95_ms ?? 0}ms`
                              : "-"}
                          </td>
                          <td className="py-1">
                            {eligible > 0
                              ? `${row.summary?.p99_ms ?? 0}ms`
                              : "-"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : tab === "errors" ? (
        <div
          id="run-result-panel-errors"
          role="tabpanel"
          aria-labelledby="run-result-tab-errors"
          className="rounded-lg border border-slate-200 bg-white p-3"
        >
          <div className="mb-2 flex flex-wrap items-baseline gap-2">
            <span className="text-xs font-medium text-slate-500">
              {t("runResult.errorSamples")}
            </span>
            {run.errors.length > 0 ? (
              <span className="text-[11px] text-slate-400">
                {t("runResult.errorSamplesSummary", {
                  total: totalErrors,
                  samples: run.errors.length,
                })}
              </span>
            ) : null}
          </div>
          {run.errors.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-400">
              {t("runResult.noErrorSamples")}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-[11px] text-slate-400">
                  <tr>
                    <th className="py-1 pr-3">{t("runResult.errorColTime")}</th>
                    <th className="py-1 pr-3">
                      {scenarioMode
                        ? t("runResult.errorColScenarioCase")
                        : t("runResult.errorColCase")}
                    </th>
                    <th className="py-1 pr-3">
                      {t("runResult.errorColStatus")}
                    </th>
                    <th className="py-1 pr-3">
                      {t("runResult.errorColDuration")}
                    </th>
                    <th className="py-1">{t("runResult.errorColMessage")}</th>
                  </tr>
                </thead>
                <tbody>
                  {run.errors.map((error, index) => (
                    <tr
                      key={`${error.at}-${index}`}
                      className="border-t border-slate-100 align-top"
                    >
                      <td className="whitespace-nowrap py-1 pr-3 text-slate-500">
                        {formatTime(error.at, locale)}
                      </td>
                      <td className="whitespace-nowrap py-1 pr-3 text-slate-700">
                        {error.scenario_name
                          ? `${error.scenario_name} · ${error.case_name}`
                          : error.case_name}
                      </td>
                      <td
                        className={`whitespace-nowrap py-1 pr-3 ${
                          error.status === "canceled"
                            ? "text-slate-500"
                            : "text-red-600"
                        }`}
                      >
                        {t(CALL_STATUS_KEY[error.status])}
                      </td>
                      <td className="whitespace-nowrap py-1 pr-3 text-slate-500">
                        {error.duration_ms}ms
                      </td>
                      <td className="break-words py-1 text-red-600">
                        {error.message}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div
          id="run-result-panel-info"
          role="tabpanel"
          aria-labelledby="run-result-tab-info"
          className="grid gap-2 md:grid-cols-2"
        >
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
              <span>{t("runResult.capabilityCounts")}</span>
              <span>
                {t("runResult.capabilityCountsValue", {
                  tools: run.manifest.tool_count,
                  resources: run.manifest.resource_count,
                  templates: run.manifest.template_count,
                  prompts: run.manifest.prompt_count,
                })}
              </span>
              <span>{t("runResult.startedAt")}</span>
              <span>{formatDate(run.started_at)}</span>
              <span>{t("runResult.finishedAt")}</span>
              <span>{run.finished_at ? formatDate(run.finished_at) : "-"}</span>
            </div>
            {run.manifest.capability_stale ? (
              <div className="mt-2 text-amber-600">{t("runResult.stale")}</div>
            ) : null}
            {run.manifest.production ? (
              <div className="mt-2 text-amber-600">
                {t("runResult.production")}
              </div>
            ) : null}
          </div>
          <div className="rounded-lg border border-slate-200 bg-white p-3 text-xs">
            <div className="mb-2 text-xs font-medium text-slate-500">
              {t("runResult.runConfig")}
            </div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-slate-600">
              <span>{t("runResult.configSessionMode")}</span>
              <span>
                {run.profile.session_mode === "shared"
                  ? t("profileDialog.sessionShared")
                  : t("profileDialog.sessionPerVu")}
              </span>
              <span>{t("runResult.configThinkTime")}</span>
              <span>{thinkTime}</span>
              <span>{t("runResult.configTimeout")}</span>
              <span>{run.profile.timeout_secs}s</span>
              <span>{t("runResult.configAbort")}</span>
              <span>{abortText}</span>
              <span>{t("runResult.configAuthorization")}</span>
              <span>
                {t("runResult.configAuthValue", {
                  write: run.profile.allow_write ? yes : no,
                  unknown: run.profile.allow_unknown ? yes : no,
                })}
              </span>
              <span>{t("runResult.configSeed")}</span>
              <span>{run.profile.seed}</span>
            </div>
            <div className="mt-2 text-[11px] text-slate-600">
              <div className="mb-1 text-slate-400">
                {t("runResult.configStages")}
              </div>
              <div className="space-y-0.5">
                {run.profile.stages.map((stage, index) => (
                  <div key={index}>
                    {t("runResult.configStageLine", {
                      index: index + 1,
                      secs: stage.duration_secs,
                      vus: stage.target_vus,
                      ramp: stage.ramp_secs,
                    })}
                  </div>
                ))}
              </div>
            </div>
            <div className="mt-2 text-[11px] text-slate-400">
              {t("runResult.configOperationCount", {
                count: operationCount,
              })}
            </div>
            {scenarioMode ? (
              <div className="mt-1 text-[11px] text-slate-400">
                {t("runResult.configScenarioCount", {
                  count: run.profile.scenarios?.length ?? 0,
                })}
              </div>
            ) : null}
            <div className="mt-1 text-[11px] text-slate-400">
              {t("runResult.riskSummaryValue", {
                readOnly: run.manifest.risk_summary.read_only,
                write: run.manifest.risk_summary.write,
                unknown: run.manifest.risk_summary.unknown,
                destructive: run.manifest.risk_summary.destructive,
              })}
            </div>
          </div>
        </div>
      )}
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
