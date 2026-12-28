import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { save } from "@tauri-apps/plugin-dialog";
import { EmptyState } from "../components/EmptyState";
import { Field, Modal } from "../components/testing/SuiteDialog";
import { RunCaseDetail } from "../components/testing/RunCaseDetail";
import {
  compareTestRuns,
  exportTestReport,
  getTestRun,
  getTestRunCase,
  listTestRunCases,
  listTestRuns,
  rerunFailedTestCases,
  setTestBaseline,
} from "../api/tests";
import { toast } from "../stores/toast";
import {
  CASE_STATUS_CLASS,
  CASE_STATUS_VALUES,
  caseStatusLabel,
  failureKindLabel,
  RUN_STATUS_CLASS,
  runStatusLabel,
  skipReasonLabel,
  stopReasonLabel,
} from "../components/testing/labels";
import { useT } from "../i18n";
import type {
  RunComparison,
  TestRunCaseStatus,
  TestRunStatus,
} from "../types/testing";

export function Reports() {
  const { t, formatDate, formatPercent } = useT();
  const queryClient = useQueryClient();
  const [runStatus, setRunStatus] = useState<"" | TestRunStatus>("");
  const [searchParams, setSearchParams] = useSearchParams();
  // 当前运行由 URL 的 run 参数决定，便于从测试页「查看报告」直接定位。
  const selectedRunId = searchParams.get("run") ?? "";
  const [caseFilter, setCaseFilter] = useState<{
    runId: string;
    status: "" | TestRunCaseStatus;
  }>({ runId: "", status: "" });
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [baseRunId, setBaseRunId] = useState("");
  const [comparison, setComparison] = useState<RunComparison | null>(null);
  const [includeSensitive, setIncludeSensitive] = useState(false);

  const runs = useQuery({
    queryKey: ["test-runs", runStatus],
    queryFn: () =>
      listTestRuns(
        { status: runStatus || null },
        0,
        100,
      ),
    refetchInterval: 5000,
  });
  const runList = runs.data?.items ?? [];
  const activeRun =
    runList.find((run) => run.id === selectedRunId) ?? runList[0];
  const effectiveCaseStatus =
    caseFilter.runId === activeRun?.id ? caseFilter.status : "";

  const detail = useQuery({
    queryKey: ["test-run", activeRun?.id],
    queryFn: () => getTestRun(activeRun?.id ?? ""),
    enabled: Boolean(activeRun?.id),
  });

  const cases = useQuery({
    queryKey: ["test-run-cases", activeRun?.id, effectiveCaseStatus],
    queryFn: () =>
      listTestRunCases(
        activeRun?.id ?? "",
        { status: effectiveCaseStatus || null },
        0,
        500,
      ),
    enabled: Boolean(activeRun?.id),
  });

  const caseDetail = useQuery({
    queryKey: ["test-run-case", selectedCaseId],
    queryFn: () => getTestRunCase(selectedCaseId ?? ""),
    enabled: Boolean(selectedCaseId),
  });

  const baseline = useMutation({
    mutationFn: (runId: string) => setTestBaseline(runId),
    onSuccess: () => {
      toast.success(t("reports.baselineSet"));
      void queryClient.invalidateQueries({ queryKey: ["test-runs"] });
    },
    onError: (error) => toast.fromError(error, t("reports.baselineFailed")),
  });

  const rerun = useMutation({
    mutationFn: (runId: string) =>
      rerunFailedTestCases(runId, {
        stop_on_failure: false,
        retry_count: 0,
        allow_write: false,
        allow_destructive: false,
        allow_unknown: false,
        post_case_health: false,
        seed: 20261021,
      }),
    onSuccess: () => {
      toast.success(t("reports.rerunStarted"));
      void queryClient.invalidateQueries({ queryKey: ["test-runs"] });
    },
    onError: (error) => toast.fromError(error, t("reports.rerunFailedToast")),
  });

  const compare = useMutation({
    mutationFn: () => compareTestRuns(baseRunId, activeRun?.id ?? ""),
    onSuccess: (result) => setComparison(result),
    onError: (error) => toast.fromError(error, t("reports.compareFailed")),
  });

  async function exportReport(format: "html" | "json" | "junit" | "md") {
    if (!activeRun) return;
    const extension = format === "junit" ? "xml" : format === "md" ? "md" : format;
    const path = await save({
      title: t("reports.exportTitle"),
      defaultPath: `mcptester-report-${activeRun.id.slice(0, 8)}.${extension}`,
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
    });
    if (!path) return;
    try {
      await exportTestReport(
        activeRun.id,
        format,
        path,
        false,
        includeSensitive,
      );
      toast.success(t("reports.exported"), { message: path });
    } catch (error) {
      toast.fromError(error, t("reports.exportFailed"));
    }
  }

  const totals = detail.data?.run.summary;
  const coverage = detail.data?.coverage ?? totals?.coverage;
  const failedCount = (totals?.failed ?? 0) + (totals?.error ?? 0);
  const caseItems = cases.data?.items ?? [];
  const caseTotal = cases.data?.total ?? 0;

  return (
    <section className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-xl font-semibold text-slate-800">
          {t("reports.title")}
        </h2>
        <select
          className="rounded border border-slate-200 px-2 py-1 text-xs"
          value={runStatus}
          onChange={(event) => {
            setRunStatus(event.target.value as "" | TestRunStatus);
            setSearchParams({}, { replace: true });
            setCaseFilter({ runId: "", status: "" });
          }}
        >
          <option value="">{t("reports.allStatuses")}</option>
          <option value="completed">{t("labels.run.completed")}</option>
          <option value="failed">{t("labels.run.failed")}</option>
          <option value="canceled">{t("labels.run.canceled")}</option>
          <option value="running">{t("labels.run.running")}</option>
          <option value="interrupted">{t("labels.run.interrupted")}</option>
        </select>
        <label className="ml-auto flex items-center gap-1 text-[11px] text-slate-500">
          <input
            type="checkbox"
            checked={includeSensitive}
            onChange={(event) => setIncludeSensitive(event.target.checked)}
          />
          {t("reports.includeSensitive")}
        </label>
        {activeRun ? (
          <>
            <button
              type="button"
              className="rounded border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50"
              onClick={() => baseline.mutate(activeRun.id)}
            >
              {t("reports.setBaseline")}
            </button>
            <button
              type="button"
              className="rounded border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 disabled:opacity-50"
              disabled={failedCount === 0 || rerun.isPending}
              onClick={() => rerun.mutate(activeRun.id)}
            >
              {t("reports.rerunFailed", { count: failedCount })}
            </button>
            <button
              type="button"
              className="rounded border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50"
              onClick={() => {
                setBaseRunId("");
                setComparison(null);
                setCompareOpen(true);
              }}
            >
              {t("reports.compareBaseline")}
            </button>
            <div className="flex items-center gap-1">
              {(["html", "json", "junit", "md"] as const).map((format) => (
                <button
                  key={format}
                  type="button"
                  className="rounded border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50"
                  onClick={() => void exportReport(format)}
                >
                  {format === "junit" ? "JUnit" : format.toUpperCase()}
                </button>
              ))}
            </div>
          </>
        ) : null}
      </div>

      {runs.isLoading ? (
        <div className="p-3 text-xs text-slate-400">
          {t("reports.loadingRuns")}
        </div>
      ) : runList.length === 0 ? (
        <EmptyState
          title={t("reports.noRunsTitle")}
          description={t("reports.noRunsDescription")}
        />
      ) : (
        <div className="flex min-h-0 flex-1 gap-3">
          <aside className="w-80 shrink-0 overflow-y-auto rounded-lg border border-slate-200 bg-white">
            {runList.map((run) => (
              <button
                key={run.id}
                type="button"
                className={`block w-full border-b border-slate-100 px-3 py-2 text-left text-xs last:border-b-0 ${
                  activeRun?.id === run.id ? "bg-slate-100" : "hover:bg-slate-50"
                }`}
                onClick={() => {
                  setSearchParams({ run: run.id }, { replace: true });
                  setSelectedCaseId(null);
                  setCaseFilter({ runId: "", status: "" });
                }}
              >
                <div className="flex items-center gap-2">
                  <span className={`font-medium ${RUN_STATUS_CLASS[run.status]}`}>
                    {runStatusLabel(run.status)}
                  </span>
                  <span className="truncate text-slate-800">
                    {run.suite_name}
                  </span>
                  {run.baseline ? (
                    <span className="ml-auto rounded bg-emerald-100 px-1 text-[10px] text-emerald-700">
                      {t("reports.baselineBadge")}
                    </span>
                  ) : null}
                </div>
                <div className="mt-0.5 text-slate-400">
                  {t("reports.runMeta", {
                    server: run.server_name,
                    count: run.total,
                    rate: formatPercent(run.effective_pass_rate),
                    time: formatDate(run.started_at),
                  })}
                </div>
              </button>
            ))}
          </aside>

          <div className="min-w-0 flex-1 overflow-y-auto">
            {!activeRun || detail.isLoading ? (
              <div className="text-xs text-slate-400">
                {t("reports.loadingReport")}
              </div>
            ) : detail.data && totals ? (
              <div className="space-y-3">
                {detail.data.run.stop_reason ? (
                  <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    {t("reports.stopReason", {
                      reason: stopReasonLabel(detail.data.run.stop_reason),
                    })}
                  </div>
                ) : null}

                <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                  <SummaryCard
                    label={t("reports.all")}
                    value={totals.total}
                    active={!effectiveCaseStatus}
                    ariaLabel={t("reports.showAllCases", {
                      count: totals.total,
                    })}
                    onClick={() => setCaseFilter({ runId: "", status: "" })}
                  />
                  {CASE_STATUS_VALUES.map((value) => {
                    const label = caseStatusLabel(value);
                    return (
                      <SummaryCard
                        key={value}
                        label={label}
                        value={totals[value]}
                        className={CASE_STATUS_CLASS[value]}
                        active={effectiveCaseStatus === value}
                        ariaLabel={t("reports.filterAria", {
                          label,
                          count: totals[value],
                        })}
                        onClick={() =>
                          setCaseFilter({
                            runId: activeRun?.id ?? "",
                            status:
                              effectiveCaseStatus === value ? "" : value,
                          })
                        }
                      />
                    );
                  })}
                  <SummaryCard
                    label={t("reports.effectivePassRate")}
                    value={formatPercent(totals.effective_pass_rate)}
                    className="text-emerald-600"
                  />
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-3">
                  <h3 className="mb-2 text-xs font-medium text-slate-500">
                    {t("reports.coverage")}
                  </h3>
                  <div className="grid grid-cols-2 gap-2 text-xs md:grid-cols-4">
                    <CoverageItem
                      label="Tools"
                      covered={coverage?.tools_covered ?? 0}
                      total={coverage?.tools_total ?? 0}
                    />
                    <CoverageItem
                      label="Resources"
                      covered={coverage?.resources_covered ?? 0}
                      total={coverage?.resources_total ?? 0}
                    />
                    <CoverageItem
                      label="Prompts"
                      covered={coverage?.prompts_covered ?? 0}
                      total={coverage?.prompts_total ?? 0}
                    />
                    <CoverageItem
                      label={t("reports.requiredParams")}
                      covered={coverage?.required_params_covered ?? 0}
                      total={coverage?.required_params_total ?? 0}
                    />
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white">
                  <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-2">
                    <span className="text-xs font-medium text-slate-600">
                      {t("reports.caseResults")}
                    </span>
                    {effectiveCaseStatus ? (
                      <span className="text-[11px] text-slate-500">
                        {t("reports.filter", {
                          label: caseStatusLabel(effectiveCaseStatus),
                        })}
                      </span>
                    ) : null}
                    <span className="text-[11px] text-slate-400">
                      {t("reports.caseCount", {
                        shown: caseTotal,
                        total: totals.total,
                      })}
                    </span>
                    <div className="ml-auto flex items-center gap-2">
                      {effectiveCaseStatus ? (
                        <button
                          type="button"
                          className="rounded border border-slate-200 px-2 py-0.5 text-[11px] text-slate-600 hover:bg-slate-50"
                          onClick={() =>
                            setCaseFilter({ runId: "", status: "" })
                          }
                        >
                          {t("reports.clearFilter")}
                        </button>
                      ) : null}
                    </div>
                  </div>
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-500">
                      <tr>
                        <th className="px-2 py-2">{t("reports.colStatus")}</th>
                        <th className="px-2 py-2">{t("reports.colCase")}</th>
                        <th className="px-2 py-2">
                          {t("reports.colMethodTarget")}
                        </th>
                        <th className="px-2 py-2">
                          {t("reports.colDuration")}
                        </th>
                        <th className="px-2 py-2">
                          {t("reports.colFailureKind")}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {cases.isLoading ? (
                        <tr>
                          <td
                            colSpan={5}
                            className="px-2 py-6 text-center text-slate-400"
                          >
                            {t("reports.loadingCaseResults")}
                          </td>
                        </tr>
                      ) : cases.isError ? (
                        <tr>
                          <td colSpan={5} className="px-2 py-6 text-center">
                            <span className="text-red-500">
                              {t("reports.caseResultsFailed")}
                            </span>
                            <button
                              type="button"
                              className="ml-2 rounded border border-slate-200 px-2 py-0.5 text-slate-600 hover:bg-slate-50"
                              onClick={() => void cases.refetch()}
                            >
                              {t("reports.retry")}
                            </button>
                          </td>
                        </tr>
                      ) : caseItems.length === 0 ? (
                        <tr>
                          <td
                            colSpan={5}
                            className="px-2 py-6 text-center text-slate-400"
                          >
                            {totals.total === 0
                              ? t("reports.noCasesRun")
                              : t("reports.noMatchingCases")}
                            {effectiveCaseStatus ? (
                              <button
                                type="button"
                                className="ml-2 rounded border border-slate-200 px-2 py-0.5 text-slate-600 hover:bg-slate-50"
                                onClick={() =>
                                  setCaseFilter({ runId: "", status: "" })
                                }
                              >
                                {t("reports.clearFilter")}
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      ) : (
                        caseItems.map((item) => (
                          <tr
                            key={item.id}
                            className="cursor-pointer border-t border-slate-100 hover:bg-slate-50"
                            onClick={() => setSelectedCaseId(item.id)}
                          >
                            <td
                              className={`px-2 py-2 ${CASE_STATUS_CLASS[item.status]}`}
                            >
                              {caseStatusLabel(item.status)}
                            </td>
                            <td className="max-w-64 px-2 py-2">
                              <div className="truncate text-slate-800">
                                {item.case_name}
                              </div>
                              {item.status === "skipped" ? (
                                <div className="truncate text-[10px] text-slate-400">
                                  {t("reports.skipReasonShort", {
                                    reason: skipReasonLabel(item.skip_reason),
                                  })}
                                </div>
                              ) : item.message ? (
                                <div className="truncate text-[10px] text-slate-400">
                                  {item.message}
                                </div>
                              ) : null}
                            </td>
                            <td className="px-2 py-2 text-slate-500">
                              {item.method} · {item.target}
                            </td>
                            <td className="px-2 py-2 text-slate-500">
                              {item.duration_ms}ms
                            </td>
                            <td className="px-2 py-2 text-slate-500">
                              {item.failure_kind
                                ? failureKindLabel(item.failure_kind)
                                : "-"}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white p-3 text-[11px] text-slate-500">
                  {t("reports.manifest", {
                    app: detail.data.run.manifest.app_version,
                    protocol: detail.data.run.manifest.protocol_version,
                    transport: detail.data.run.manifest.transport,
                    hash: detail.data.run.manifest.capability_hash,
                    seed: detail.data.run.manifest.seed,
                  })}
                  {detail.data.run.manifest.capability_stale
                    ? t("reports.capabilityStale")
                    : ""}
                </div>
              </div>
            ) : (
              <div className="text-sm text-red-500">
                {t("reports.reportFailed")}
              </div>
            )}
          </div>
        </div>
      )}

      {selectedCaseId ? (
        <Modal
          title={t("reports.caseDetailTitle")}
          xwide
          onClose={() => setSelectedCaseId(null)}
        >
          {caseDetail.isLoading ? (
            <div className="text-xs text-slate-400">
              {t("reports.loading")}
            </div>
          ) : caseDetail.data ? (
            <RunCaseDetail detail={caseDetail.data} />
          ) : (
            <div className="text-xs text-red-500">
              {t("reports.caseDetailFailed")}
            </div>
          )}
        </Modal>
      ) : null}

      {compareOpen ? (
        <Modal
          title={t("reports.compareTitle")}
          onClose={() => setCompareOpen(false)}
        >
          <div className="space-y-3 text-sm">
            <Field label={t("reports.baselineRun")}>
              <select
                className="w-full rounded border border-slate-200 px-2 py-1.5"
                value={baseRunId}
                onChange={(event) => setBaseRunId(event.target.value)}
              >
                <option value="">{t("reports.selectPlaceholder")}</option>
                {runList
                  .filter((run) => run.id !== activeRun?.id)
                  .map((run) => (
                    <option key={run.id} value={run.id}>
                      {formatDate(run.started_at)} · {run.suite_name} ·{" "}
                      {runStatusLabel(run.status)}
                    </option>
                  ))}
              </select>
            </Field>
            <button
              type="button"
              className="rounded bg-slate-800 px-3 py-1.5 text-xs text-white hover:bg-slate-700 disabled:opacity-50"
              disabled={!baseRunId || compare.isPending}
              onClick={() => compare.mutate()}
            >
              {compare.isPending
                ? t("reports.comparing")
                : t("reports.startCompare")}
            </button>
            {comparison ? <ComparisonView value={comparison} /> : null}
          </div>
        </Modal>
      ) : null}
    </section>
  );
}

function SummaryCard({
  label,
  value,
  className,
  active,
  onClick,
  ariaLabel,
}: {
  label: string;
  value: number | string;
  className?: string;
  active?: boolean;
  onClick?: () => void;
  ariaLabel?: string;
}) {
  const body = (
    <>
      <div className="text-[11px] text-slate-400">{label}</div>
      <div className={`text-lg font-semibold ${className ?? "text-slate-800"}`}>
        {value}
      </div>
    </>
  );
  const base = `rounded-lg border p-2 ${
    active
      ? "border-slate-800 bg-slate-50 ring-1 ring-slate-800"
      : "border-slate-200 bg-white"
  }`;
  if (!onClick) {
    return <div className={base}>{body}</div>;
  }
  return (
    <button
      type="button"
      className={`${base} w-full text-left hover:border-slate-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500`}
      aria-label={ariaLabel}
      aria-pressed={Boolean(active)}
      onClick={onClick}
    >
      {body}
    </button>
  );
}

function CoverageItem({
  label,
  covered,
  total,
}: {
  label: string;
  covered: number;
  total: number;
}) {
  const percent = total > 0 ? Math.round((covered / total) * 100) : 0;
  return (
    <div>
      <div className="flex justify-between text-slate-500">
        <span>{label}</span>
        <span>
          {covered}/{total} · {percent}%
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded bg-slate-100">
        <div className="h-full bg-sky-500" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

function ComparisonView({ value }: { value: RunComparison }) {
  const { t } = useT();
  const rows: { label: string; items: typeof value.new_failures }[] = [
    { label: t("reports.comparison.newFailures"), items: value.new_failures },
    { label: t("reports.comparison.fixed"), items: value.fixed },
    {
      label: t("reports.comparison.stillFailing"),
      items: value.still_failing,
    },
    {
      label: t("reports.comparison.warningChanges"),
      items: value.warning_changes,
    },
    { label: t("reports.comparison.errors"), items: value.error_cases },
    { label: t("reports.comparison.newCases"), items: value.new_cases },
    {
      label: t("reports.comparison.removedCases"),
      items: value.removed_cases,
    },
  ];
  return (
    <div className="space-y-2 text-xs">
      <div className="grid grid-cols-3 gap-2">
        <SummaryCard
          label={t("reports.comparison.newFailures")}
          value={value.new_failures.length}
        />
        <SummaryCard
          label={t("reports.comparison.fixed")}
          value={value.fixed.length}
        />
        <SummaryCard
          label={t("reports.comparison.stillFailing")}
          value={value.still_failing.length}
        />
      </div>
      {rows.map((row) =>
        row.items.length > 0 ? (
          <details key={row.label} open>
            <summary className="cursor-pointer text-slate-600">
              {t("reports.comparisonCount", {
                label: row.label,
                count: row.items.length,
              })}
            </summary>
            <ul className="mt-1 list-disc pl-5 text-slate-500">
              {row.items.map((item) => (
                <li key={item.key}>{item.name}</li>
              ))}
            </ul>
          </details>
        ) : null,
      )}
      <div className="text-slate-400">
        {t("reports.delta", {
          rate: (
            Number.isFinite(value.effective_pass_rate_delta)
              ? value.effective_pass_rate_delta * 100
              : 0
          ).toFixed(1),
          duration: value.duration_delta_ms,
        })}
        {value.contract_changed ? t("reports.contractChanged") : ""}
      </div>
    </div>
  );
}
