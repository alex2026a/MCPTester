import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { getCapabilities } from "../../api/servers";
import {
  generateTestCases,
  listTestSuites,
  saveGeneratedCases,
} from "../../api/tests";
import { translate, useT } from "../../i18n";
import type { MessageKey } from "../../i18n/types";
import {
  pickGenerationSuiteId,
  rememberGenerationSuiteId,
} from "../../lib/generationSuite";
import {
  TARGET_GROUPS,
  buildTargetOptions,
  encodeTargetKey,
  parseSelectedTargets,
  type TargetGroup,
} from "../../lib/generationTargets";
import {
  CATEGORY_LABEL_KEY,
  RISK_LABEL_KEY,
  caseMatchesCategory,
  methodLabelKey,
  riskLabelKey,
  type CaseCategory,
} from "../../lib/testingLabels";
import { toast } from "../../stores/toast";
import type {
  GenerationOptions,
  GenerationProfile,
  GenerationPreview,
  GenerationTarget,
  TestCaseDraft,
  TestRisk,
} from "../../types/testing";
import { Field, Modal } from "./SuiteDialog";
import { TagChips } from "./TagChips";

interface Props {
  serverId: string;
  /** 用例库入口传入当前活跃套件；为空时弹窗内加载并选择保存套件 */
  suiteId?: string | null;
  /** 接口页入口传入锁定目标：隐藏生成范围，仅只读显示当前接口 */
  lockedTarget?: GenerationTarget | null;
  onClose: () => void;
  onSaved: () => void;
  /** 保存成功后 toast「查看用例」动作 */
  onViewCases?: (suiteId: string) => void;
  /** 无可用套件时跳转用例页新建 */
  onManageSuites?: () => void;
}

const PROFILE_KEY: Record<GenerationProfile, MessageKey> = {
  smoke: "generationDialog.profileSmoke",
  standard: "generationDialog.profileStandard",
  thorough: "generationDialog.profileThorough",
};

const GROUP_KEY: Record<TargetGroup, MessageKey> = {
  tools: "testingLabels.group.tools",
  resources: "testingLabels.group.resources",
  templates: "testingLabels.group.templates",
  prompts: "testingLabels.group.prompts",
};

type ScopeMode = "all" | "selected";

/** 生成预览 → 勾选 → 原子保存；不自动执行。 */
export function GenerationDialog({
  serverId,
  suiteId,
  lockedTarget,
  onClose,
  onSaved,
  onViewCases,
  onManageSuites,
}: Props) {
  const { t } = useT();
  const locked = Boolean(lockedTarget);
  const needsSuiteSelection = !suiteId;
  const [profile, setProfile] = useState<GenerationProfile>("standard");
  const [includeBoundary, setIncludeBoundary] = useState(true);
  const [includeNegative, setIncludeNegative] = useState(true);
  const [includeResources, setIncludeResources] = useState(true);
  const [includePrompts, setIncludePrompts] = useState(true);
  const [useHistory, setUseHistory] = useState(true);
  const [allowDestructive, setAllowDestructive] = useState(false);
  const [maxCasesPerTool, setMaxCasesPerTool] = useState(12);
  const [maxTotal, setMaxTotal] = useState(300);
  const [scopeMode, setScopeMode] = useState<ScopeMode>(
    lockedTarget ? "selected" : "all",
  );
  const [selectedTargets, setSelectedTargets] = useState<Set<string>>(() =>
    lockedTarget ? new Set([encodeTargetKey(lockedTarget)]) : new Set(),
  );
  const [scopeExpanded, setScopeExpanded] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [targetQuery, setTargetQuery] = useState("");
  const [suiteChoice, setSuiteChoice] = useState(suiteId ?? "");
  const [preview, setPreview] = useState<GenerationPreview | null>(null);
  const [previewOptionsKey, setPreviewOptionsKey] = useState<string | null>(
    null,
  );
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [filterText, setFilterText] = useState("");
  const [filterTarget, setFilterTarget] = useState("all");
  const [filterCategory, setFilterCategory] = useState<"all" | CaseCategory>(
    "all",
  );
  const [filterRisk, setFilterRisk] = useState<"all" | TestRisk>("all");

  const inSelectedMode = scopeMode === "selected";
  const typeLocked = locked || inSelectedMode;
  const capabilities = useQuery({
    queryKey: ["capabilities", serverId],
    queryFn: () => getCapabilities(serverId),
    enabled: !locked,
  });
  const suites = useQuery({
    queryKey: ["test-suites", serverId],
    queryFn: () => listTestSuites(serverId),
    enabled: needsSuiteSelection,
  });
  const suiteList = suites.data ?? [];
  const resolvedSuiteId = suiteId
    ? suiteId
    : suiteList.some((suite) => suite.id === suiteChoice)
      ? suiteChoice
      : pickGenerationSuiteId(suiteList, serverId);
  const targetOptions = useMemo(
    () => buildTargetOptions(capabilities.data),
    [capabilities.data],
  );
  const targetCounts = useMemo(() => {
    const counts = { tools: 0, resources: 0, templates: 0, prompts: 0 };
    for (const option of targetOptions) counts[option.group] += 1;
    return counts;
  }, [targetOptions]);
  const visibleTargetOptions = useMemo(() => {
    const keyword = targetQuery.trim().toLowerCase();
    if (!keyword) return targetOptions;
    return targetOptions.filter((option) =>
      `${option.label} ${option.target} ${option.detail}`
        .toLowerCase()
        .includes(keyword),
    );
  }, [targetOptions, targetQuery]);
  const selectedTargetList = useMemo(
    () => parseSelectedTargets(selectedTargets),
    [selectedTargets],
  );

  const options: GenerationOptions = useMemo(
    () => ({
      target: null,
      scope: "all",
      targets: lockedTarget
        ? [lockedTarget]
        : inSelectedMode
          ? selectedTargetList
          : null,
      profile,
      include_boundary: includeBoundary,
      include_negative: includeNegative,
      include_resources: typeLocked ? true : includeResources,
      include_prompts: typeLocked ? true : includePrompts,
      use_history: useHistory,
      allow_destructive: allowDestructive,
      max_cases_per_tool: maxCasesPerTool,
      max_total: maxTotal,
      seed: 20261021,
    }),
    [
      lockedTarget,
      typeLocked,
      inSelectedMode,
      selectedTargetList,
      profile,
      includeBoundary,
      includeNegative,
      includeResources,
      includePrompts,
      useHistory,
      allowDestructive,
      maxCasesPerTool,
      maxTotal,
    ],
  );

  const optionsKey = useMemo(() => JSON.stringify(options), [options]);
  const previewStale = preview !== null && previewOptionsKey !== optionsKey;

  function resetPreviewFilters() {
    setFilterText("");
    setFilterTarget("all");
    setFilterCategory("all");
    setFilterRisk("all");
  }

  const generate = useMutation({
    mutationFn: (vars: {
      options: GenerationOptions;
      optionsKey: string;
    }) => generateTestCases(serverId, vars.options),
    onSuccess: (result, vars) => {
      setPreview(result);
      setPreviewOptionsKey(vars.optionsKey);
      setSelected(new Set(result.cases.map((_, index) => index)));
      resetPreviewFilters();
      if (result.warnings.length > 0) {
        toast.info?.(
          translate("generationDialog.warningsToast", {
            count: result.warnings.length,
          }),
        );
      }
    },
    onError: (error) =>
      toast.fromError(error, translate("generationDialog.generateFailed")),
  });

  const save = useMutation({
    mutationFn: async (targetSuiteId: string) => {
      if (!preview) {
        throw new Error(translate("generationDialog.previewRequired"));
      }
      const cases: TestCaseDraft[] = preview.cases.filter((_, index) =>
        selected.has(index),
      );
      if (cases.length === 0) {
        throw new Error(translate("generationDialog.selectAtLeastOne"));
      }
      if (!targetSuiteId) {
        throw new Error(translate("generationDialog.suiteRequired"));
      }
      // 能力快照是后端生成的不透明 JSON 字符串，必须原样回传，不能在 JS 里解析。
      return saveGeneratedCases(
        targetSuiteId,
        cases,
        preview.capability_hash,
        preview.capability_snapshot,
      );
    },
    onSuccess: (cases, targetSuiteId) => {
      rememberGenerationSuiteId(serverId, targetSuiteId);
      toast.success(
        translate("generationDialog.saved", { count: cases.length }),
        onViewCases
          ? {
              action: {
                label: translate("generationDialog.viewCases"),
                run: () => onViewCases(targetSuiteId),
              },
            }
          : undefined,
      );
      onSaved();
      onClose();
    },
    onError: (error) =>
      toast.fromError(error, translate("generationDialog.saveFailed")),
  });

  function toggle(index: number) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  function toggleTarget(key: string) {
    setSelectedTargets((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function selectVisibleTargets() {
    setSelectedTargets((current) => {
      const next = new Set(current);
      for (const option of visibleTargetOptions) next.add(option.key);
      return next;
    });
  }

  function resetScope() {
    setScopeMode("all");
    setSelectedTargets(new Set());
    setScopeExpanded(false);
  }

  const generateDisabled =
    generate.isPending ||
    (!locked && inSelectedMode && selectedTargets.size === 0);
  const scopeSummary = inSelectedMode
    ? t("generationDialog.scopeSelectedCount", {
        count: selectedTargets.size,
      })
    : capabilities.data
      ? t("generationDialog.scopeAllSummary", targetCounts)
      : t("generationDialog.scopeAll");

  const previewTargetOptions = useMemo(() => {
    if (!preview) return [];
    const byKey = new Map<string, { key: string; label: string }>();
    for (const item of preview.cases) {
      const key = encodeTargetKey({
        method: item.method,
        target: item.target,
      });
      if (!byKey.has(key)) {
        const methodKey = methodLabelKey(item.method);
        byKey.set(key, {
          key,
          label: `${methodKey ? t(methodKey) : item.method} · ${item.target}`,
        });
      }
    }
    return [...byKey.values()].sort((left, right) =>
      left.label.localeCompare(right.label),
    );
  }, [preview, t]);

  const visibleIndices = useMemo(() => {
    if (!preview) return [];
    const keyword = filterText.trim().toLowerCase();
    return preview.cases.reduce<number[]>((indices, item, index) => {
      if (keyword) {
        const haystack = [
          item.name,
          item.target,
          item.generation_note ?? "",
          item.description,
          item.tags.join(" "),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(keyword)) return indices;
      }
      if (
        filterTarget !== "all" &&
        encodeTargetKey({ method: item.method, target: item.target }) !==
          filterTarget
      ) {
        return indices;
      }
      if (
        filterCategory !== "all" &&
        !caseMatchesCategory(item.tags, filterCategory)
      ) {
        return indices;
      }
      if (filterRisk !== "all" && item.risk !== filterRisk) return indices;
      indices.push(index);
      return indices;
    }, []);
  }, [preview, filterText, filterTarget, filterCategory, filterRisk]);

  const activeFilter =
    filterText.trim() !== "" ||
    filterTarget !== "all" ||
    filterCategory !== "all" ||
    filterRisk !== "all";
  const allVisibleSelected =
    visibleIndices.length > 0 &&
    visibleIndices.every((index) => selected.has(index));

  function toggleVisible() {
    setSelected((current) => {
      const next = new Set(current);
      if (allVisibleSelected) {
        for (const index of visibleIndices) next.delete(index);
      } else {
        for (const index of visibleIndices) next.add(index);
      }
      return next;
    });
  }

  return (
    <Modal
      title={
        lockedTarget
          ? t("generationDialog.titleTarget", { target: lockedTarget.target })
          : t("generationDialog.title")
      }
      wide
      onClose={onClose}
    >
      {lockedTarget ? (
        <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
          <span className="text-slate-500">
            {t("generationDialog.lockedTargetLabel")}
          </span>
          <span className="font-medium text-slate-700">
            {lockedTarget.target}
          </span>
          {needsSuiteSelection ? (
            <>
              <span className="text-slate-300">|</span>
              <span className="text-slate-500">
                {t("generationDialog.saveToSuite")}
              </span>
              {suites.isLoading ? (
                <span className="text-slate-400">
                  {t("generationDialog.suiteLoading")}
                </span>
              ) : suites.isError ? (
                <span className="flex items-center gap-2 text-amber-600">
                  {t("generationDialog.suiteLoadFailed")}
                  <button
                    type="button"
                    className="rounded border border-slate-200 bg-white px-2 py-0.5 text-slate-600 hover:bg-slate-50"
                    onClick={() => void suites.refetch()}
                  >
                    {t("generationDialog.scopeRetry")}
                  </button>
                </span>
              ) : suiteList.length === 0 ? (
                <span className="flex items-center gap-2 text-amber-600">
                  {t("generationDialog.suiteEmpty")}
                  {onManageSuites ? (
                    <button
                      type="button"
                      className="rounded border border-slate-200 bg-white px-2 py-0.5 text-slate-600 hover:bg-slate-50"
                      onClick={onManageSuites}
                    >
                      {t("generationDialog.suiteGoCreate")}
                    </button>
                  ) : null}
                </span>
              ) : (
                <select
                  className="rounded border border-slate-200 bg-white px-2 py-1"
                  aria-label={t("generationDialog.saveToSuite")}
                  value={resolvedSuiteId}
                  onChange={(event) => {
                    setSuiteChoice(event.target.value);
                    rememberGenerationSuiteId(serverId, event.target.value);
                  }}
                >
                  {suiteList.map((suite) => (
                    <option key={suite.id} value={suite.id}>
                      {suite.name}
                    </option>
                  ))}
                </select>
              )}
            </>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-3 text-xs">
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-48">
            <Field label={t("generationDialog.profile")}>
              <select
                className="w-full rounded border border-slate-200 px-2 py-1.5"
                value={profile}
                onChange={(event) =>
                  setProfile(event.target.value as GenerationProfile)
                }
              >
                {Object.entries(PROFILE_KEY).map(([value, key]) => (
                  <option key={value} value={value}>
                    {t(key)}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-3 pb-1.5">
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={includeBoundary}
                onChange={(event) => setIncludeBoundary(event.target.checked)}
              />
              {t("generationDialog.boundary")}
            </label>
            <label className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={includeNegative}
                onChange={(event) => setIncludeNegative(event.target.checked)}
              />
              {t("generationDialog.negative")}
            </label>
            {!locked ? (
              <>
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={inSelectedMode || includeResources}
                    disabled={inSelectedMode}
                    onChange={(event) =>
                      setIncludeResources(event.target.checked)
                    }
                  />
                  {t("generationDialog.resources")}
                </label>
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={inSelectedMode || includePrompts}
                    disabled={inSelectedMode}
                    onChange={(event) =>
                      setIncludePrompts(event.target.checked)
                    }
                  />
                  {t("generationDialog.prompts")}
                </label>
              </>
            ) : null}
          </div>
          <div className="ml-auto">
            <button
              type="button"
              className="rounded bg-slate-800 px-3 py-1.5 text-xs text-white hover:bg-slate-700 disabled:opacity-50"
              disabled={generateDisabled}
              onClick={() => generate.mutate({ options, optionsKey })}
            >
              {generate.isPending
                ? t("generationDialog.generating")
                : preview
                  ? t("generationDialog.regenerate")
                  : t("generationDialog.generatePreview")}
            </button>
          </div>
        </div>

        {!locked ? (
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-slate-500">
                {t("generationDialog.scope")}
              </span>
              <button
                type="button"
                aria-expanded={scopeExpanded}
                className="flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-slate-600 hover:bg-slate-50"
                onClick={() => setScopeExpanded((open) => !open)}
              >
                <span>{scopeSummary}</span>
                <span aria-hidden="true">{scopeExpanded ? "▴" : "▾"}</span>
              </button>
              {inSelectedMode ? (
                <button
                  type="button"
                  className="rounded border border-slate-200 bg-white px-2 py-1 hover:bg-slate-50"
                  onClick={resetScope}
                >
                  {t("generationDialog.scopeResetAll")}
                </button>
              ) : null}
              {inSelectedMode && selectedTargets.size === 0 ? (
                <span className="text-amber-600">
                  {t("generationDialog.scopeNoneHint")}
                </span>
              ) : null}
            </div>

            {scopeExpanded ? (
              <div className="mt-2 space-y-2 rounded border border-slate-200 p-2">
                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-1">
                    <input
                      type="radio"
                      name="generation-scope"
                      checked={!inSelectedMode}
                      onChange={() => setScopeMode("all")}
                    />
                    {t("generationDialog.scopeAll")}
                  </label>
                  <label className="flex items-center gap-1">
                    <input
                      type="radio"
                      name="generation-scope"
                      checked={inSelectedMode}
                      onChange={() => setScopeMode("selected")}
                    />
                    {t("generationDialog.scopeSelected")}
                  </label>
                </div>

                {inSelectedMode ? (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        className="min-w-48 flex-1 rounded border border-slate-200 px-2 py-1"
                        placeholder={t(
                          "generationDialog.scopeSearchPlaceholder",
                        )}
                        aria-label={t(
                          "generationDialog.scopeSearchPlaceholder",
                        )}
                        value={targetQuery}
                        onChange={(event) =>
                          setTargetQuery(event.target.value)
                        }
                      />
                      <button
                        type="button"
                        className="rounded border border-slate-200 bg-white px-2 py-1 hover:bg-slate-50 disabled:opacity-50"
                        disabled={visibleTargetOptions.length === 0}
                        onClick={selectVisibleTargets}
                      >
                        {t("generationDialog.scopeSelectVisible")}
                      </button>
                      <button
                        type="button"
                        className="rounded border border-slate-200 bg-white px-2 py-1 hover:bg-slate-50 disabled:opacity-50"
                        disabled={selectedTargets.size === 0}
                        onClick={() => setSelectedTargets(new Set())}
                      >
                        {t("generationDialog.scopeClear")}
                      </button>
                    </div>
                    <p className="text-[10px] text-slate-400">
                      {t("generationDialog.scopeResourcesPromptsHint")}
                    </p>
                    {capabilities.isLoading ? (
                      <div className="py-2 text-center text-slate-400">
                        {t("generationDialog.scopeLoading")}
                      </div>
                    ) : capabilities.isError ? (
                      <div className="flex items-center justify-center gap-2 py-2 text-amber-600">
                        {t("generationDialog.scopeLoadFailed")}
                        <button
                          type="button"
                          className="rounded border border-slate-200 bg-white px-2 py-0.5 text-slate-600 hover:bg-slate-50"
                          onClick={() => void capabilities.refetch()}
                        >
                          {t("generationDialog.scopeRetry")}
                        </button>
                      </div>
                    ) : visibleTargetOptions.length === 0 ? (
                      <div className="py-2 text-center text-slate-400">
                        {t("generationDialog.scopeEmpty")}
                      </div>
                    ) : (
                      <div className="max-h-40 space-y-2 overflow-y-auto">
                        {TARGET_GROUPS.map((group) => {
                          const items = visibleTargetOptions.filter(
                            (option) => option.group === group,
                          );
                          if (items.length === 0) return null;
                          return (
                            <div key={group}>
                              <div className="mb-1 text-[10px] font-medium text-slate-400">
                                {t(GROUP_KEY[group])} ({items.length})
                              </div>
                              <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                                {items.map((option) => (
                                  <label
                                    key={option.key}
                                    className="flex min-w-0 items-start gap-1.5"
                                    title={option.detail || undefined}
                                  >
                                    <input
                                      type="checkbox"
                                      className="mt-0.5"
                                      aria-label={option.label}
                                      checked={selectedTargets.has(option.key)}
                                      onChange={() => toggleTarget(option.key)}
                                    />
                                    <span className="min-w-0">
                                      <span className="block truncate text-slate-700">
                                        {option.label}
                                      </span>
                                      {option.detail &&
                                      option.detail !== option.label ? (
                                        <span className="block truncate text-[10px] text-slate-400">
                                          {option.detail}
                                        </span>
                                      ) : null}
                                    </span>
                                  </label>
                                ))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        <div>
          <button
            type="button"
            aria-expanded={advancedOpen}
            className="flex items-center gap-1 text-slate-500 hover:text-slate-700"
            onClick={() => setAdvancedOpen((open) => !open)}
          >
            <span>{t("generationDialog.advancedOptions")}</span>
            <span aria-hidden="true">{advancedOpen ? "▾" : "▸"}</span>
          </button>
          {advancedOpen ? (
            <div className="mt-2 grid grid-cols-4 gap-3 rounded border border-slate-200 p-2">
              <Field label={t("generationDialog.maxPerTool")}>
                <input
                  type="number"
                  min={1}
                  max={50}
                  className="w-full rounded border border-slate-200 px-2 py-1.5"
                  value={maxCasesPerTool}
                  onChange={(event) =>
                    setMaxCasesPerTool(Number(event.target.value))
                  }
                />
              </Field>
              <Field label={t("generationDialog.maxTotal")}>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  className="w-full rounded border border-slate-200 px-2 py-1.5"
                  value={maxTotal}
                  onChange={(event) => setMaxTotal(Number(event.target.value))}
                />
              </Field>
              <Field label={t("generationDialog.seed")}>
                <input
                  className="w-full rounded border border-slate-200 bg-slate-50 px-2 py-1.5"
                  value={20261021}
                  readOnly
                />
              </Field>
              <div className="flex flex-col justify-end gap-1">
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={useHistory}
                    onChange={(event) => setUseHistory(event.target.checked)}
                  />
                  {t("generationDialog.useHistory")}
                </label>
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={allowDestructive}
                    onChange={(event) =>
                      setAllowDestructive(event.target.checked)
                    }
                  />
                  {t("generationDialog.allowDestructive")}
                </label>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {preview ? (
        <div className="mt-4 space-y-2">
          <div className="flex flex-wrap items-center gap-3 rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
            <span>
              {t("generationDialog.total", { count: preview.stats.total })}
            </span>
            <span className="text-emerald-600">
              {t("generationDialog.positive", {
                count: preview.stats.positive,
              })}
            </span>
            <span className="text-sky-600">
              {t("generationDialog.boundaryCount", {
                count: preview.stats.boundary,
              })}
            </span>
            <span className="text-amber-600">
              {t("generationDialog.negativeCount", {
                count: preview.stats.negative,
              })}
            </span>
            <span className="text-slate-500">
              {t("generationDialog.resourcesPrompts", {
                resources: preview.stats.resources,
                prompts: preview.stats.prompts,
              })}
            </span>
            <span className="ml-auto text-slate-500">
              {t("generationDialog.selected", {
                selected: selected.size,
                total: preview.cases.length,
              })}
            </span>
            <button
              type="button"
              className="rounded border border-slate-200 bg-white px-2 py-1 hover:bg-slate-50 disabled:opacity-50"
              disabled={visibleIndices.length === 0}
              onClick={toggleVisible}
            >
              {activeFilter
                ? allVisibleSelected
                  ? t("generationDialog.selectNoneVisible")
                  : t("generationDialog.selectAllVisible")
                : selected.size === preview.cases.length
                  ? t("generationDialog.selectNone")
                  : t("generationDialog.selectAll")}
            </button>
            <button
              type="button"
              className="rounded bg-emerald-600 px-3 py-1 text-white hover:bg-emerald-500 disabled:opacity-50"
              disabled={
                selected.size === 0 ||
                save.isPending ||
                previewStale ||
                !resolvedSuiteId
              }
              onClick={() => save.mutate(resolvedSuiteId)}
            >
              {save.isPending
                ? t("generationDialog.saving")
                : t("generationDialog.acceptSelected")}
            </button>
          </div>

          {previewStale ? (
            <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
              {t("generationDialog.previewStale")}
            </div>
          ) : null}

          {preview.warnings.length > 0 ? (
            <details className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-700">
              <summary className="cursor-pointer">
                {t("generationDialog.warnings", {
                  count: preview.warnings.length,
                })}
              </summary>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {preview.warnings.map((warning, index) => (
                  <li key={index}>{warning}</li>
                ))}
              </ul>
            </details>
          ) : null}

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <input
              className="min-w-40 flex-1 rounded border border-slate-200 px-2 py-1"
              placeholder={t("generationDialog.filterKeywordPlaceholder")}
              aria-label={t("generationDialog.filterKeywordPlaceholder")}
              value={filterText}
              onChange={(event) => setFilterText(event.target.value)}
            />
            <select
              className="rounded border border-slate-200 px-2 py-1"
              aria-label={t("generationDialog.filterTarget")}
              value={filterTarget}
              onChange={(event) => setFilterTarget(event.target.value)}
            >
              <option value="all">
                {t("generationDialog.filterTargetAll")}
              </option>
              {previewTargetOptions.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.label}
                </option>
              ))}
            </select>
            <select
              className="rounded border border-slate-200 px-2 py-1"
              aria-label={t("generationDialog.filterCategory")}
              value={filterCategory}
              onChange={(event) =>
                setFilterCategory(
                  event.target.value as "all" | CaseCategory,
                )
              }
            >
              <option value="all">
                {t("generationDialog.filterCategoryAll")}
              </option>
              {(Object.keys(CATEGORY_LABEL_KEY) as CaseCategory[]).map(
                (category) => (
                  <option key={category} value={category}>
                    {t(CATEGORY_LABEL_KEY[category])}
                  </option>
                ),
              )}
            </select>
            <select
              className="rounded border border-slate-200 px-2 py-1"
              aria-label={t("generationDialog.filterRisk")}
              value={filterRisk}
              onChange={(event) =>
                setFilterRisk(event.target.value as "all" | TestRisk)
              }
            >
              <option value="all">{t("generationDialog.filterRiskAll")}</option>
              {(Object.keys(RISK_LABEL_KEY) as TestRisk[]).map((risk) => (
                <option key={risk} value={risk}>
                  {t(RISK_LABEL_KEY[risk])}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="rounded border border-slate-200 bg-white px-2 py-1 hover:bg-slate-50 disabled:opacity-50"
              disabled={!activeFilter}
              onClick={resetPreviewFilters}
            >
              {t("generationDialog.clearFilters")}
            </button>
            {activeFilter ? (
              <span className="text-slate-500">
                {t("generationDialog.filterSummary", {
                  visible: visibleIndices.length,
                  total: preview.cases.length,
                })}
              </span>
            ) : null}
          </div>

          <div className="max-h-[45vh] overflow-y-auto rounded border border-slate-200">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 text-slate-500">
                <tr>
                  <th className="w-8 px-2 py-2" />
                  <th className="px-2 py-2">{t("generationDialog.colName")}</th>
                  <th className="px-2 py-2">
                    {t("generationDialog.colMethodTarget")}
                  </th>
                  <th className="px-2 py-2">{t("generationDialog.colRisk")}</th>
                  <th className="px-2 py-2">{t("generationDialog.colTags")}</th>
                </tr>
              </thead>
              <tbody>
                {visibleIndices.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5}
                      className="px-2 py-6 text-center text-slate-400"
                    >
                      {t("generationDialog.filterEmpty")}
                    </td>
                  </tr>
                ) : (
                  visibleIndices.map((index) => {
                    const item = preview.cases[index];
                    const methodKey = methodLabelKey(item.method);
                    const riskKey = riskLabelKey(item.risk);
                    const riskClass =
                      item.risk === "destructive"
                        ? "text-red-600"
                        : item.risk === "unknown"
                          ? "text-amber-600"
                          : "text-slate-500";
                    return (
                      <tr key={index} className="border-t border-slate-100">
                        <td className="px-2 py-1.5">
                          <input
                            type="checkbox"
                            checked={selected.has(index)}
                            onChange={() => toggle(index)}
                          />
                        </td>
                        <td className="px-2 py-1.5">
                          <div className="text-slate-800">{item.name}</div>
                          {item.generation_note ? (
                            <div className="text-[10px] text-slate-400">
                              {item.generation_note}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-2 py-1.5 text-slate-500">
                          <div>{methodKey ? t(methodKey) : item.method}</div>
                          <div className="max-w-48 truncate">{item.target}</div>
                        </td>
                        <td className={`px-2 py-1.5 ${riskClass}`}>
                          {riskKey ? t(riskKey) : item.risk}
                        </td>
                        <td className="px-2 py-1.5 text-slate-500">
                          <TagChips tags={item.tags} />
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="mt-4 rounded border border-dashed border-slate-200 p-6 text-center text-xs text-slate-400">
          {t("generationDialog.emptyHint")}
        </div>
      )}
    </Modal>
  );
}
