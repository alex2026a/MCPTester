import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { EmptyState } from "../components/EmptyState";
import { ExportPreviewDialog } from "../components/ExportPreviewDialog";
import { ServerSelect } from "../components/ServerSelect";
import { ServerStatusActions } from "../components/ServerStatusActions";
import { ConnectionBanner } from "../components/ConnectionBanner";
import { CaseEditor } from "../components/testing/CaseEditor";
import { GenerationDialog } from "../components/testing/GenerationDialog";
import { LlmDialog } from "../components/testing/LlmDialog";
import { RunDialog } from "../components/testing/RunDialog";
import { RunProgress } from "../components/testing/RunProgress";
import { SuiteDialog } from "../components/testing/SuiteDialog";
import {
  deleteTestCases,
  deleteTestSuite,
  diffContract,
  duplicateTestCase,
  exportTestSuite,
  getActiveTestRun,
  importTestCases,
  listTestCases,
  listTestSuites,
  reorderTestCases,
} from "../api/tests";
import { getAppInfo } from "../api/app";
import { listServers } from "../api/servers";
import { translate, useT } from "../i18n";
import { confirmAction } from "../lib/confirm";
import { methodLabelKey, riskLabelKey } from "../lib/testingLabels";
import { pickDefaultServerId } from "../lib/serverOrder";
import { toast } from "../stores/toast";
import type { TestCase, TestSuiteSummary } from "../types/testing";
import { TagChips } from "../components/testing/TagChips";

/** 测试用例库（M1）：套件/用例 CRUD、排序、批量删除、导入导出、契约漂移。 */
export function Tests() {
  const { t } = useT();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const servers = useQuery({ queryKey: ["servers"], queryFn: listServers });
  const appInfo = useQuery({ queryKey: ["appInfo"], queryFn: getAppInfo });
  const [serverId, setServerId] = useState(
    () => searchParams.get("server_id") ?? "",
  );
  const [suiteId, setSuiteId] = useState(
    () => searchParams.get("suite_id") ?? "",
  );
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [suiteDialog, setSuiteDialog] = useState<{
    suite?: TestSuiteSummary;
  } | null>(null);
  const [editor, setEditor] = useState<TestCase | "new" | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [generateOpen, setGenerateOpen] = useState(false);
  const [runDialog, setRunDialog] = useState<"suite" | "selected" | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [llmOpen, setLlmOpen] = useState(false);
  const [contractDiff, setContractDiff] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const serverList = servers.data ?? [];
  const activeServerId = serverList.some((server) => server.id === serverId)
    ? serverId
    : pickDefaultServerId(serverList, appInfo.data?.default_server_id);
  const activeServer = serverList.find(
    (server) => server.id === activeServerId,
  );
  const ready = activeServer?.state.state === "ready";

  const suites = useQuery({
    queryKey: ["test-suites", activeServerId],
    queryFn: () => listTestSuites(activeServerId || null),
    enabled: Boolean(activeServerId),
  });
  const suiteList = suites.data ?? [];
  const activeSuite =
    suiteList.find((suite) => suite.id === suiteId) ?? suiteList[0];

  const cases = useQuery({
    queryKey: ["test-cases", activeSuite?.id],
    queryFn: () => listTestCases(activeSuite?.id ?? ""),
    enabled: Boolean(activeSuite?.id),
  });
  const activeRun = useQuery({
    queryKey: ["active-test-run"],
    queryFn: getActiveTestRun,
    refetchInterval: 5000,
  });
  const caseList = cases.data ?? [];
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedCases = caseList.filter((item) => selectedSet.has(item.id));

  const invalidateCases = () => {
    void queryClient.invalidateQueries({ queryKey: ["test-cases"] });
    void queryClient.invalidateQueries({ queryKey: ["test-suites"] });
  };

  const removeCases = useMutation({
    mutationFn: (ids: string[]) => deleteTestCases(ids),
    onSuccess: (count) => {
      toast.success(translate("tests.toast.deletedCases", { count }));
      setSelectedIds([]);
      invalidateCases();
    },
    onError: (error) =>
      toast.fromError(error, translate("tests.toast.deleteCaseFailed")),
  });

  const removeSuite = useMutation({
    mutationFn: (id: string) => deleteTestSuite(id),
    onSuccess: () => {
      toast.success(translate("tests.toast.suiteDeleted"));
      setSuiteId("");
      setSelectedIds([]);
      invalidateCases();
    },
    onError: (error) =>
      toast.fromError(error, translate("tests.toast.deleteSuiteFailed")),
  });

  const duplicate = useMutation({
    mutationFn: (id: string) => duplicateTestCase(id),
    onSuccess: () => {
      toast.success(translate("tests.toast.duplicated"));
      invalidateCases();
    },
    onError: (error) =>
      toast.fromError(error, translate("tests.toast.duplicateFailed")),
  });

  const move = useMutation({
    mutationFn: ({ ids }: { ids: string[] }) =>
      reorderTestCases(activeSuite?.id ?? "", ids),
    onSuccess: invalidateCases,
    onError: (error) =>
      toast.fromError(error, translate("tests.toast.reorderFailed")),
  });

  const importCases = useMutation({
    mutationFn: (json: string) =>
      importTestCases(activeSuite?.id ?? "", json, "import"),
    onSuccess: (report) => {
      toast.success(
        translate("tests.toast.imported", { count: report.added }),
        {
          message:
            report.failed.length > 0
              ? translate("tests.toast.importFailedCount", {
                  count: report.failed.length,
                })
              : undefined,
        },
      );
      if (report.failed.length > 0) {
        console.warn("import failed", report.failed);
      }
      invalidateCases();
    },
    onError: (error) =>
      toast.fromError(error, translate("tests.toast.importFailed")),
  });

  const compareContract = useMutation({
    mutationFn: () => diffContract(activeSuite?.id ?? ""),
    onSuccess: (diff) => {
      if (!diff.changed) {
        setContractDiff(translate("tests.toast.contractUnchanged"));
        return;
      }
      const parts = [
        translate("tests.toast.contractAdded", {
          count: diff.added.length,
        }),
        translate("tests.toast.contractRemoved", {
          count: diff.removed.length,
        }),
        translate("tests.toast.contractModified", {
          count: diff.modified.length,
        }),
      ];
      setContractDiff(parts.join(" · "));
    },
    onError: (error) =>
      toast.fromError(error, translate("tests.toast.contractFailed")),
  });

  function toggle(id: string) {
    setSelectedIds((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );
  }

  function toggleAll() {
    setSelectedIds((current) =>
      current.length === caseList.length ? [] : caseList.map((item) => item.id),
    );
  }

  function moveCase(id: string, direction: -1 | 1) {
    if (!activeSuite) return;
    const index = caseList.findIndex((item) => item.id === id);
    const next = index + direction;
    if (index < 0 || next < 0 || next >= caseList.length) return;
    const ids = caseList.map((item) => item.id);
    [ids[index], ids[next]] = [ids[next], ids[index]];
    move.mutate({ ids });
  }

  return (
    <section className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-xl font-semibold text-slate-800">
          {t("tests.title")}
        </h2>
        <ServerSelect
          servers={serverList}
          value={activeServerId}
          onChange={(id) => {
            setServerId(id);
            setSuiteId("");
            setSelectedIds([]);
            setContractDiff(null);
          }}
          placeholder={t("tests.selectServer")}
          className="rounded border border-slate-200 px-2 py-1 text-xs"
          ariaLabel={t("tests.selectServer")}
        />
        <ServerStatusActions key={activeServer?.id} server={activeServer} />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="rounded border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 disabled:opacity-50"
            disabled={!activeServerId}
            onClick={() => setSuiteDialog({})}
          >
            {t("tests.newSuite")}
          </button>
          <button
            type="button"
            className="rounded border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 disabled:opacity-50"
            disabled={!activeSuite}
            onClick={() => fileInputRef.current?.click()}
          >
            {t("tests.import")}
          </button>
          <button
            type="button"
            className="rounded border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 disabled:opacity-50"
            disabled={!activeSuite}
            onClick={() => setExportOpen(true)}
          >
            {t("tests.exportSuite")}
          </button>
          <button
            type="button"
            className="rounded bg-slate-800 px-2 py-1 text-xs text-white hover:bg-slate-700 disabled:opacity-50"
            disabled={!activeSuite}
            onClick={() => setEditor("new")}
          >
            {t("tests.newCase")}
          </button>
          <button
            type="button"
            className="rounded border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 disabled:opacity-50"
            disabled={!activeSuite || !ready}
            title={!ready ? t("tests.serverNotConnected") : undefined}
            onClick={() => setGenerateOpen(true)}
          >
            {t("tests.generateCases")}
          </button>
          <button
            type="button"
            className="rounded border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 disabled:opacity-50"
            disabled={!activeSuite || !ready}
            title={!ready ? t("tests.serverNotConnected") : undefined}
            onClick={() => setLlmOpen(true)}
          >
            {t("tests.llmAssist")}
          </button>

          <button
            type="button"
            className="rounded border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 disabled:opacity-50"
            disabled={
              !activeSuite || !ready || Boolean(runId || activeRun.data)
            }
            title={!ready ? t("tests.serverNotConnected") : undefined}
            onClick={() => setRunDialog("suite")}
          >
            {t("tests.runSuite")}
          </button>
          <button
            type="button"
            className="rounded border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 disabled:opacity-50"
            disabled={
              selectedCases.length === 0 ||
              !ready ||
              Boolean(runId || activeRun.data)
            }
            title={!ready ? t("tests.serverNotConnected") : undefined}
            onClick={() => setRunDialog("selected")}
          >
            {t("tests.runSelected")}
          </button>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (!file || !activeSuite) return;
            const text = await file.text();
            importCases.mutate(text);
          }}
        />
      </div>

      {activeServer && !ready ? (
        <ConnectionBanner
          server={activeServer}
          description={
            activeServer.state.state === "connecting"
              ? t("tests.serverConnecting", { name: activeServer.name })
              : t("tests.serverUnavailable", { name: activeServer.name })
          }
        />
      ) : null}

      {runId || activeRun.data ? (
        <RunProgress
          runId={runId ?? activeRun.data?.run_id ?? ""}
          onClose={() => {
            setRunId(null);
            void queryClient.invalidateQueries({
              queryKey: ["active-test-run"],
            });
          }}
          onFinished={(id) => {
            setRunId(null);
            void queryClient.invalidateQueries({
              queryKey: ["active-test-run"],
            });
            invalidateCases();
            navigate(`/reports?run=${encodeURIComponent(id)}`);
          }}
        />
      ) : null}

      {!activeServerId ? (
        <EmptyState
          title={t("tests.selectServerFirst")}
          description={t("tests.selectServerDescription")}
        />
      ) : (
        <div className="flex min-h-0 flex-1 gap-3">
          <aside className="w-64 shrink-0 overflow-y-auto rounded-lg border border-slate-200 bg-white p-2">
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="text-xs font-medium text-slate-500">
                {t("tests.suites")}
              </span>
              <span className="text-[11px] text-slate-400">
                {suiteList.length}
              </span>
            </div>
            {suites.isLoading ? (
              <div className="p-2 text-xs text-slate-400">
                {t("tests.loading")}
              </div>
            ) : suiteList.length === 0 ? (
              <div className="p-2 text-xs text-slate-400">
                {t("tests.noSuites")}
              </div>
            ) : (
              suiteList.map((suite) => (
                <button
                  key={suite.id}
                  type="button"
                  className={`mb-1 block w-full rounded px-2 py-2 text-left text-xs ${
                    activeSuite?.id === suite.id
                      ? "bg-slate-800 text-white"
                      : "hover:bg-slate-100"
                  }`}
                  onClick={() => {
                    setSuiteId(suite.id);
                    setSelectedIds([]);
                    setContractDiff(null);
                  }}
                >
                  <div className="flex items-center gap-2">
                    <span className="truncate">{suite.name}</span>
                    <span
                      className={`ml-auto ${
                        activeSuite?.id === suite.id
                          ? "text-slate-300"
                          : "text-slate-400"
                      }`}
                    >
                      {suite.enabled_count}/{suite.case_count}
                    </span>
                  </div>
                  {suite.last_run_status ? (
                    <div className="mt-0.5 text-[10px] opacity-70">
                      {t("tests.lastRun", {
                        status: suite.last_run_status,
                      })}
                    </div>
                  ) : null}
                </button>
              ))
            )}
            {activeSuite ? (
              <div className="mt-2 flex flex-wrap gap-1 border-t border-slate-100 pt-2">
                <button
                  type="button"
                  className="rounded border border-slate-200 px-1.5 py-1 text-[11px] hover:bg-slate-50"
                  onClick={() => setSuiteDialog({ suite: activeSuite })}
                >
                  {t("tests.edit")}
                </button>
                <button
                  type="button"
                  className="rounded border border-red-100 px-1.5 py-1 text-[11px] text-red-500 hover:bg-red-50"
                  onClick={() => {
                    void (async () => {
                      if (
                        await confirmAction(
                          t("tests.deleteSuiteConfirm", {
                            name: activeSuite.name,
                          }),
                        )
                      ) {
                        removeSuite.mutate(activeSuite.id);
                      }
                    })();
                  }}
                >
                  {t("tests.delete")}
                </button>
                <button
                  type="button"
                  className="rounded border border-slate-200 px-1.5 py-1 text-[11px] hover:bg-slate-50 disabled:opacity-50"
                  disabled={!ready}
                  title={!ready ? t("tests.serverNotConnected") : undefined}
                  onClick={() => compareContract.mutate()}
                >
                  {t("tests.contractDrift")}
                </button>
              </div>
            ) : null}
            {contractDiff ? (
              <div className="mt-2 rounded bg-slate-50 p-2 text-[11px] text-slate-500">
                {contractDiff}
              </div>
            ) : null}
          </aside>

          <div className="min-w-0 flex-1 overflow-y-auto rounded-lg border border-slate-200 bg-white">
            {!activeSuite ? (
              <EmptyState
                title={t("tests.noSuiteTitle")}
                description={t("tests.noSuiteDescription")}
              />
            ) : cases.isLoading ? (
              <div className="p-3 text-xs text-slate-400">
                {t("tests.loadingCases")}
              </div>
            ) : caseList.length === 0 ? (
              <EmptyState
                title={t("tests.noCasesTitle")}
                description={t("tests.noCasesDescription")}
              />
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-2 text-xs">
                  <label className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={
                        caseList.length > 0 &&
                        selectedIds.length === caseList.length
                      }
                      onChange={toggleAll}
                    />
                    {t("tests.selectAll")}
                  </label>
                  <span className="text-slate-400">
                    {t("tests.selectedCount", {
                      selected: selectedIds.length,
                      total: caseList.length,
                    })}
                  </span>
                  <button
                    type="button"
                    className="rounded border border-red-100 px-2 py-1 text-red-500 hover:bg-red-50 disabled:opacity-50"
                    disabled={selectedCases.length === 0}
                    onClick={() => {
                      void (async () => {
                        if (
                          await confirmAction(
                            t("tests.deleteSelectedConfirm", {
                              count: selectedCases.length,
                            }),
                          )
                        ) {
                          removeCases.mutate(
                            selectedCases.map((item) => item.id),
                          );
                        }
                      })();
                    }}
                  >
                    {t("tests.deleteSelected")}
                  </button>
                </div>
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500">
                    <tr>
                      <th className="w-8 px-2 py-2" />
                      <th className="px-2 py-2">{t("tests.colName")}</th>
                      <th className="px-2 py-2">{t("tests.colMethodTarget")}</th>
                      <th className="px-2 py-2">{t("tests.colTags")}</th>
                      <th className="px-2 py-2">{t("tests.colRisk")}</th>
                      <th className="px-2 py-2">{t("tests.colPriority")}</th>
                      <th className="px-2 py-2">{t("tests.colEnabled")}</th>
                      <th className="w-40 px-2 py-2">{t("tests.colActions")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {caseList.map((item) => (
                      <tr key={item.id} className="border-t border-slate-100">
                        <td className="px-2 py-2">
                          <input
                            type="checkbox"
                            checked={selectedSet.has(item.id)}
                            onChange={() => toggle(item.id)}
                          />
                        </td>
                        <td className="max-w-64 px-2 py-2">
                          <button
                            type="button"
                            className="truncate text-left font-medium text-slate-800 hover:underline"
                            onClick={() => setEditor(item)}
                          >
                            {item.name}
                          </button>
                          {item.generation_note ? (
                            <div className="truncate text-[10px] text-slate-400">
                              {item.generation_note}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-2 py-2 text-slate-500">
                          <div>
                            {(() => {
                              const methodKey = methodLabelKey(item.method);
                              return methodKey ? t(methodKey) : item.method;
                            })()}
                          </div>
                          <div className="max-w-48 truncate">{item.target}</div>
                        </td>
                        <td className="px-2 py-2 text-slate-500">
                          <TagChips tags={item.tags} />
                        </td>
                        <td className="px-2 py-2">
                          <span
                            className={
                              item.risk === "destructive"
                                ? "text-red-600"
                                : item.risk === "unknown"
                                  ? "text-amber-600"
                                  : "text-slate-500"
                            }
                          >
                            {(() => {
                              const riskKey = riskLabelKey(item.risk);
                              return riskKey ? t(riskKey) : item.risk;
                            })()}
                          </span>
                        </td>
                        <td className="px-2 py-2 text-slate-500">
                          {item.priority.toUpperCase()}
                        </td>
                        <td className="px-2 py-2 text-slate-500">
                          {item.enabled ? t("tests.yes") : t("tests.no")}
                        </td>
                        <td className="px-2 py-2">
                          <div className="flex flex-wrap gap-1">
                            <button
                              type="button"
                              className="rounded border border-slate-200 px-1.5 py-0.5 hover:bg-slate-50"
                              onClick={() => setEditor(item)}
                            >
                              {t("tests.edit")}
                            </button>
                            <button
                              type="button"
                              className="rounded border border-slate-200 px-1.5 py-0.5 hover:bg-slate-50"
                              onClick={() => duplicate.mutate(item.id)}
                            >
                              {t("servers.actions.copy")}
                            </button>
                            <button
                              type="button"
                              className="rounded border border-slate-200 px-1.5 py-0.5 hover:bg-slate-50"
                              onClick={() => moveCase(item.id, -1)}
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              className="rounded border border-slate-200 px-1.5 py-0.5 hover:bg-slate-50"
                              onClick={() => moveCase(item.id, 1)}
                            >
                              ↓
                            </button>
                            <button
                              type="button"
                              className="rounded border border-red-100 px-1.5 py-0.5 text-red-500 hover:bg-red-50"
                              onClick={() => removeCases.mutate([item.id])}
                            >
                              {t("tests.delete")}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </div>
        </div>
      )}

      {suiteDialog ? (
        <SuiteDialog
          servers={serverList}
          suite={suiteDialog.suite}
          defaultServerId={activeServerId}
          onClose={() => setSuiteDialog(null)}
          onSaved={(id) => {
            setSuiteId(id);
            void queryClient.invalidateQueries({ queryKey: ["test-suites"] });
          }}
        />
      ) : null}

      {editor ? (
        <CaseEditor
          key={editor === "new" ? "new" : editor.id}
          suiteId={activeSuite?.id ?? ""}
          testCase={editor === "new" ? undefined : editor}
          onClose={() => setEditor(null)}
          onSaved={invalidateCases}
        />
      ) : null}

      {llmOpen && activeSuite && activeServerId ? (
        <LlmDialog
          suiteId={activeSuite.id}
          serverId={activeServerId}
          onClose={() => setLlmOpen(false)}
          onSaved={invalidateCases}
        />
      ) : null}

      {runDialog && activeSuite && activeServerId ? (
        <RunDialog
          mode={runDialog}
          suiteId={activeSuite.id}
          serverId={activeServerId}
          caseIds={selectedCases.map((item) => item.id)}
          caseCount={selectedCases.length}
          onClose={() => setRunDialog(null)}
          onStarted={(id) => {
            setRunId(id);
            void queryClient.invalidateQueries({
              queryKey: ["active-test-run"],
            });
          }}
        />
      ) : null}

      {generateOpen && activeSuite && activeServerId ? (
        <GenerationDialog
          suiteId={activeSuite.id}
          serverId={activeServerId}
          onClose={() => setGenerateOpen(false)}
          onSaved={invalidateCases}
        />
      ) : null}

      {exportOpen && activeSuite ? (
        <ExportPreviewDialog
          title={t("tests.exportTitle")}
          defaultFilename={`mcptester-suite-${activeSuite.name}.json`}
          load={() => exportTestSuite(activeSuite.id)}
          onSave={(path) => exportTestSuite(activeSuite.id, path)}
          onClose={() => setExportOpen(false)}
        />
      ) : null}
    </section>
  );
}
