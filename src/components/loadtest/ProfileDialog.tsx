import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { previewLoadTest, startLoadTest } from "../../api/loadtest";
import { useT, type TFunction } from "../../i18n";
import type { MessageKey } from "../../i18n/types";
import { confirmAction } from "../../lib/confirm";
import { toast } from "../../stores/toast";
import type { TestCase, TestRisk } from "../../types/testing";
import type {
  LoadProfile,
  LoadScenario,
  LoadSessionMode,
  LoadStage,
} from "../../types/loadtest";
import {
  MAX_LOAD_OPERATIONS,
  SHARE_UNITS,
  equalShares,
  formatShareDraft,
  normalizeShares,
  parseShareDraft,
  sharesToPercents,
  sumShares,
  type ShareInputMode,
} from "../../lib/loadAllocation";
import { Field, Modal } from "../testing/SuiteDialog";
import { StageProfileChart } from "./StageProfileChart";

interface Props {
  serverId: string;
  suiteId: string;
  suiteName: string;
  cases: TestCase[];
  onClose: () => void;
  onStarted: (
    runId: string,
    profileName: string,
    stages: LoadStage[],
  ) => void;
}

const RISK_KEY: Record<TestRisk, MessageKey> = {
  read_only: "profileDialog.riskReadOnly",
  write: "profileDialog.riskWrite",
  unknown: "profileDialog.riskUnknown",
  destructive: "profileDialog.riskDestructive",
};

const RISK_CLASS: Record<TestRisk, string> = {
  read_only: "bg-emerald-50 text-emerald-600",
  write: "bg-amber-50 text-amber-700",
  unknown: "bg-slate-100 text-slate-600",
  destructive: "bg-red-50 text-red-600",
};

const MAX_TOTAL_SECS = 7200;
const MAX_SCENARIOS = 50;
const MAX_SCENARIO_STEPS = 50;

type LoadModel = "single" | "scenario";

let scenarioSeq = 0;

function newScenarioId(): string {
  scenarioSeq += 1;
  return `scenario-${Date.now().toString(36)}-${scenarioSeq}`;
}

function uniqueStepCaseIds(scenarios: LoadScenario[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const scenario of scenarios) {
    for (const caseId of scenario.steps) {
      if (!seen.has(caseId)) {
        seen.add(caseId);
        ids.push(caseId);
      }
    }
  }
  return ids;
}

interface AllocationEntry {
  enabled: boolean;
  /** 原始输入草稿：百分比 "25.0"，权重 "250"。 */
  draft: string;
}

function initialEntries(cases: TestCase[]): Record<string, AllocationEntry> {
  const eligible = cases.filter(
    (item) => item.enabled && item.risk !== "destructive",
  );
  const selected = eligible.slice(0, MAX_LOAD_OPERATIONS);
  const shares = equalShares(selected.length);
  return Object.fromEntries(
    cases.map((item) => {
      const index = selected.findIndex((candidate) => candidate.id === item.id);
      return [
        item.id,
        {
          enabled: index >= 0,
          draft:
            index >= 0 ? formatShareDraft(shares[index], "percent") : "0.0",
        },
      ];
    }),
  );
}

function validateLocal(profile: LoadProfile, t: TFunction): string | null {
  if (!profile.name.trim()) return t("profileDialog.nameRequired");
  if (profile.stages.length === 0) return t("profileDialog.stageRequired");
  if (
    profile.stages.some(
      (stage) =>
        !Number.isFinite(stage.duration_secs) ||
        !Number.isInteger(stage.duration_secs) ||
        stage.duration_secs <= 0,
    )
  ) {
    return t("profileDialog.durationPositive");
  }
  if (
    profile.stages.some(
      (stage) =>
        !Number.isFinite(stage.target_vus) ||
        !Number.isInteger(stage.target_vus) ||
        stage.target_vus <= 0,
    )
  ) {
    return t("profileDialog.targetVusPositive");
  }
  const badRampIndex = profile.stages.findIndex(
    (stage) =>
      !Number.isFinite(stage.ramp_secs) ||
      !Number.isInteger(stage.ramp_secs) ||
      stage.ramp_secs < 0 ||
      stage.ramp_secs > stage.duration_secs,
  );
  if (badRampIndex >= 0) {
    return t("profileDialog.stageRampRange", {
      index: badRampIndex + 1,
      max: profile.stages[badRampIndex].duration_secs,
    });
  }
  const total = profile.stages.reduce(
    (sum, stage) => sum + stage.duration_secs,
    0,
  );
  if (total > MAX_TOTAL_SECS) {
    return t("profileDialog.totalTooLong", { max: MAX_TOTAL_SECS });
  }
  if (profile.think_time_min_ms > profile.think_time_max_ms) {
    return t("profileDialog.thinkOrder");
  }
  if (
    profile.abort_error_rate !== null &&
    (!Number.isFinite(profile.abort_error_rate) ||
      profile.abort_error_rate < 0 ||
      profile.abort_error_rate > 1)
  ) {
    return t("profileDialog.abortErrorRange");
  }
  if (
    profile.abort_p99_ms !== null &&
    (!Number.isFinite(profile.abort_p99_ms) || profile.abort_p99_ms <= 0)
  ) {
    return t("profileDialog.abortP99Positive");
  }
  if ((profile.scenarios?.length ?? 0) === 0 && profile.operations.length === 0) {
    return t("profileDialog.operationRequired");
  }
  return null;
}

/** 压测配置对话框：阶段、调用占比、风险授权。 */
export function ProfileDialog({
  serverId,
  suiteId,
  suiteName,
  cases,
  onClose,
  onStarted,
}: Props) {
  const { t, formatPercent } = useT();
  const [name, setName] = useState(
    t("profileDialog.defaultName", { suite: suiteName }),
  );
  const [sessionMode, setSessionMode] = useState<LoadSessionMode>("per_vu");
  const [stages, setStages] = useState<LoadStage[]>([
    { duration_secs: 60, target_vus: 10, ramp_secs: 0 },
  ]);
  const [thinkMin, setThinkMin] = useState(0);
  const [thinkMax, setThinkMax] = useState(0);
  const [timeoutSecs, setTimeoutSecs] = useState(30);
  const [abortErrorRate, setAbortErrorRate] = useState("0.2");
  const [abortP99, setAbortP99] = useState("");
  const [allowWrite, setAllowWrite] = useState(false);
  const [allowUnknown, setAllowUnknown] = useState(false);
  const [confirmProduction, setConfirmProduction] = useState(false);
  const [previewVersion, setPreviewVersion] = useState(0);
  const [mode, setMode] = useState<ShareInputMode>("percent");
  const [entries, setEntries] = useState<Record<string, AllocationEntry>>(() =>
    initialEntries(cases),
  );
  const [loadModel, setLoadModel] = useState<LoadModel>("single");
  const [scenarios, setScenarios] = useState<LoadScenario[]>([]);

  const previewQuery = useQuery({
    queryKey: ["load-preview", serverId, suiteId, previewVersion],
    queryFn: () => previewLoadTest(serverId, suiteId, buildProfile()),
    retry: false,
    refetchOnWindowFocus: false,
    placeholderData: (previous) => previous,
  });
  const preview = previewQuery.data ?? null;
  const previewError = previewQuery.error ? String(previewQuery.error) : null;

  function caseRisk(item: TestCase): TestRisk {
    return (
      preview?.operations.find((operation) => operation.case_id === item.id)
        ?.effective_risk ?? item.risk
    );
  }

  const scenarioCaseIdSet = new Set(uniqueStepCaseIds(scenarios));
  const selectedCases =
    loadModel === "scenario"
      ? cases.filter((item) => scenarioCaseIdSet.has(item.id))
      : cases.filter(
          (item) => entries[item.id]?.enabled && caseRisk(item) !== "destructive",
        );
  const selectedUnits = selectedCases.map((item) =>
    parseShareDraft(entries[item.id]?.draft ?? "", mode),
  );
  const totalUnits = sumShares(selectedUnits);
  const weightShares = sharesToPercents(selectedUnits);
  const weightPercentByCase = new Map<string, number>();
  selectedCases.forEach((item, index) => {
    weightPercentByCase.set(item.id, weightShares[index] ?? 0);
  });

  function allocationError(): string | null {
    if (selectedCases.length === 0) return null;
    if (selectedCases.length > MAX_LOAD_OPERATIONS) {
      return t("profileDialog.maxSelected", {
        max: MAX_LOAD_OPERATIONS,
        count: selectedCases.length,
      });
    }
    if (selectedUnits.every((unit) => unit === 0)) {
      return mode === "percent"
        ? t("profileDialog.percentZero")
        : t("profileDialog.weightZero");
    }
    if (selectedUnits.some((unit) => unit < 1 || unit > SHARE_UNITS)) {
      return mode === "percent"
        ? t("profileDialog.percentRange")
        : t("profileDialog.weightRange");
    }
    if (mode === "percent" && totalUnits !== SHARE_UNITS) {
      return t("profileDialog.percentSum", {
        current: formatPercent(totalUnits / SHARE_UNITS),
      });
    }
    return null;
  }

  function scenarioError(): string | null {
    if (scenarios.length === 0) {
      return t("profileDialog.scenarioCountRequired");
    }
    if (scenarios.length > MAX_SCENARIOS) {
      return t("profileDialog.scenarioMax", { max: MAX_SCENARIOS });
    }
    for (const scenario of scenarios) {
      if (!scenario.name.trim()) {
        return t("profileDialog.scenarioNameRequired");
      }
      if (scenario.steps.length === 0) {
        return t("profileDialog.scenarioEmpty");
      }
      if (scenario.steps.length > MAX_SCENARIO_STEPS) {
        return t("profileDialog.scenarioStepMax", { max: MAX_SCENARIO_STEPS });
      }
      if (
        !Number.isFinite(scenario.weight) ||
        scenario.weight < 1 ||
        scenario.weight > 1000
      ) {
        return t("profileDialog.scenarioWeightRange");
      }
      for (const caseId of scenario.steps) {
        const item = cases.find((candidate) => candidate.id === caseId);
        if (!item || !item.enabled) {
          return t("profileDialog.scenarioStepMissing");
        }
        if (caseRisk(item) === "destructive") {
          return t("profileDialog.destructiveForbidden");
        }
      }
    }
    return null;
  }

  function buildProfile(): LoadProfile {
    const scenarioDefs = scenarios.map((scenario) => ({
      ...scenario,
      name: scenario.name.trim(),
      steps: [...scenario.steps],
    }));
    const operations =
      loadModel === "scenario"
        ? uniqueStepCaseIds(scenarioDefs).map((caseId) => ({
            case_id: caseId,
            weight: 1,
          }))
        : cases
            .filter(
              (item) =>
                entries[item.id]?.enabled && caseRisk(item) !== "destructive",
            )
            .map((item) => ({
              case_id: item.id,
              weight: Math.min(
                SHARE_UNITS,
                Math.max(1, parseShareDraft(entries[item.id]?.draft ?? "", mode)),
              ),
            }));
    return {
      name: name.trim(),
      session_mode: sessionMode,
      stages,
      think_time_min_ms: thinkMin,
      think_time_max_ms: thinkMax,
      timeout_secs: timeoutSecs,
      operations,
      scenarios: loadModel === "scenario" ? scenarioDefs : [],
      allow_write: allowWrite,
      allow_unknown: allowUnknown,
      abort_error_rate: abortErrorRate.trim() ? Number(abortErrorRate) : null,
      abort_p99_ms: abortP99.trim() ? Number(abortP99) : null,
      seed: 20261112,
    };
  }

  const profile = buildProfile();
  const localError =
    validateLocal(profile, t) ??
    (loadModel === "scenario" ? scenarioError() : allocationError());
  const previewOperations = preview?.operations ?? [];
  const riskReady =
    previewQuery.isSuccess &&
    !previewQuery.isError &&
    !previewQuery.isRefetchError &&
    !previewQuery.isFetching &&
    preview !== null &&
    selectedCases.every((item) => {
      const operation = previewOperations.find(
        (candidate) => candidate.case_id === item.id,
      );
      return operation?.allowed === true;
    });

  const start = useMutation({
    mutationFn: () =>
      startLoadTest(serverId, suiteId, buildProfile(), confirmProduction),
    onSuccess: (runId) => {
      toast.info(t("profileDialog.started"));
      onStarted(runId, profile.name, stages);
      onClose();
    },
    onError: (error) => toast.fromError(error, t("profileDialog.startFailed")),
  });

  const productionNeedsConfirm =
    Boolean(preview?.production) &&
    (allowWrite || allowUnknown) &&
    !confirmProduction;
  const canStart =
    !localError && !productionNeedsConfirm && !start.isPending && riskReady;
  const startDisabledReason =
    localError ??
    (previewQuery.isFetching
      ? t("profileDialog.riskEvaluating")
      : previewQuery.isError || previewQuery.isRefetchError
        ? t("profileDialog.riskFailed")
        : !riskReady
          ? t("profileDialog.riskNotReady")
          : productionNeedsConfirm
            ? t("profileDialog.productionConfirm")
            : undefined);

  const advancedSummary = t("profileDialog.advancedSummary", {
    min: thinkMin,
    max: thinkMax,
    timeout: timeoutSecs,
    rate: abortErrorRate.trim()
      ? abortErrorRate
      : t("profileDialog.advancedSummaryOff"),
  });
  const totalSecs = profile.stages.reduce(
    (sum, stage) => sum + stage.duration_secs,
    0,
  );
  const maxVus = Math.max(
    ...profile.stages.map((stage) => stage.target_vus),
    0,
  );
  const scenarioWeightTotal = scenarios.reduce(
    (sum, scenario) =>
      sum + (Number.isFinite(scenario.weight) ? scenario.weight : 0),
    0,
  );
  const stepCaseOptions = cases.filter(
    (item) => item.enabled && caseRisk(item) !== "destructive",
  );
  const footerStatus =
    localError ??
    (previewQuery.isFetching
      ? t("profileDialog.riskEvaluating")
      : previewQuery.isError || previewQuery.isRefetchError
        ? t("profileDialog.riskUnavailable")
        : !riskReady
          ? t("profileDialog.riskNotReady")
          : productionNeedsConfirm
            ? t("profileDialog.productionConfirm")
            : loadModel === "scenario"
              ? t("profileDialog.scenarioFooter", {
                  count: scenarios.length,
                  steps: scenarios.reduce(
                    (sum, scenario) => sum + scenario.steps.length,
                    0,
                  ),
                  secs: totalSecs,
                  vus: maxVus,
                })
              : t("profileDialog.footerSummary", {
                  count: selectedCases.length,
                  secs: totalSecs,
                  vus: maxVus,
                }));

  const weightModeDisabled =
    selectedCases.length > 0 &&
    !(
      selectedUnits.every((unit) => unit >= 1 && unit <= SHARE_UNITS) &&
      totalUnits === SHARE_UNITS
    );
  const percentModeDisabled =
    selectedCases.length > 0 &&
    (totalUnits <= 0 || selectedUnits.some((unit) => unit < 0));
  const percentTotalValid =
    totalUnits === SHARE_UNITS &&
    selectedUnits.every((unit) => unit >= 1 && unit <= SHARE_UNITS);

  function updateStage(index: number, patch: Partial<LoadStage>) {
    setStages((current) =>
      current.map((stage, itemIndex) => {
        if (itemIndex !== index) return stage;
        const next: LoadStage = { ...stage, ...patch };
        if (!Number.isFinite(next.duration_secs)) next.duration_secs = 0;
        if (!Number.isFinite(next.target_vus)) next.target_vus = 0;
        if (!Number.isFinite(next.ramp_secs)) next.ramp_secs = 0;
        return next;
      }),
    );
  }

  function updateDraft(id: string, draft: string) {
    setEntries((current) => {
      const entry = current[id];
      if (!entry) return current;
      return { ...current, [id]: { ...entry, draft } };
    });
  }

  function canonicalizeDraft(id: string) {
    setEntries((current) => {
      const entry = current[id];
      if (!entry) return current;
      const units = parseShareDraft(entry.draft, mode);
      return {
        ...current,
        [id]: { ...entry, draft: formatShareDraft(units, mode) },
      };
    });
  }

  function rebalance(
    current: Record<string, AllocationEntry>,
    options?: { equalizeZero?: boolean },
  ): Record<string, AllocationEntry> {
    const selected = cases.filter(
      (item) => current[item.id]?.enabled && caseRisk(item) !== "destructive",
    );
    if (selected.length === 0) return current;
    const units = selected.map((item) =>
      parseShareDraft(current[item.id]?.draft ?? "", mode),
    );
    if (!options?.equalizeZero && units.every((unit) => unit <= 0)) {
      return current;
    }
    const normalized = normalizeShares(units);
    if (normalized.length !== selected.length) return current;
    const next = { ...current };
    selected.forEach((item, index) => {
      next[item.id] = {
        ...next[item.id],
        draft: formatShareDraft(normalized[index], mode),
      };
    });
    return next;
  }

  function toggleOperation(id: string, enabled: boolean) {
    setEntries((current) => {
      const entry = current[id];
      if (!entry) return current;
      if (enabled) {
        const selected = cases.filter(
          (item) =>
            current[item.id]?.enabled && caseRisk(item) !== "destructive",
        );
        if (selected.length >= MAX_LOAD_OPERATIONS) {
          return current;
        }
      }
      const units = parseShareDraft(entry.draft, mode);
      const next = {
        ...current,
        [id]: {
          ...entry,
          enabled,
          draft:
            enabled && units <= 0 ? formatShareDraft(1, mode) : entry.draft,
        },
      };
      return mode === "percent" ? rebalance(next) : next;
    });
    setPreviewVersion((current) => current + 1);
  }

  function setAllOperations(enabled: boolean) {
    setEntries((current) => {
      if (!enabled) {
        return Object.fromEntries(
          cases.map((item) => [
            item.id,
            { ...current[item.id], enabled: false },
          ]),
        );
      }
      const eligible = cases.filter(
        (item) => item.enabled && caseRisk(item) !== "destructive",
      );
      const selectedIds = new Set(
        cases
          .filter((item) => current[item.id]?.enabled)
          .map((item) => item.id),
      );
      for (const item of eligible) {
        if (selectedIds.size >= MAX_LOAD_OPERATIONS) break;
        selectedIds.add(item.id);
      }
      const next = Object.fromEntries(
        cases.map((item) => {
          const allowed = eligible.some(
            (candidate) => candidate.id === item.id,
          );
          const selected = allowed && selectedIds.has(item.id);
          const entry = current[item.id];
          const units = parseShareDraft(entry?.draft ?? "", mode);
          return [
            item.id,
            {
              enabled: selected,
              draft:
                selected && units <= 0
                  ? formatShareDraft(1, mode)
                  : (entry?.draft ?? formatShareDraft(0, mode)),
            },
          ];
        }),
      );
      return mode === "percent" ? rebalance(next) : next;
    });
    setPreviewVersion((current) => current + 1);
  }

  function equalize() {
    setEntries((current) => {
      const selected = cases.filter(
        (item) => current[item.id]?.enabled && caseRisk(item) !== "destructive",
      );
      if (selected.length === 0) return current;
      const shares =
        mode === "percent"
          ? equalShares(selected.length)
          : selected.map(() => 1);
      const next = { ...current };
      selected.forEach((item, index) => {
        next[item.id] = {
          ...next[item.id],
          draft: formatShareDraft(shares[index], mode),
        };
      });
      return next;
    });
  }

  function normalize() {
    setEntries((current) => rebalance(current, { equalizeZero: true }));
  }

  function eligibleStepCases(): TestCase[] {
    return cases.filter(
      (item) => item.enabled && caseRisk(item) !== "destructive",
    );
  }

  function scenariosFromEntries(): LoadScenario[] {
    const selected = cases.filter(
      (item) =>
        entries[item.id]?.enabled && caseRisk(item) !== "destructive",
    );
    return selected.map((item) => ({
      id: newScenarioId(),
      name: item.name,
      weight: Math.min(
        1000,
        Math.max(1, parseShareDraft(entries[item.id]?.draft ?? "", mode)),
      ),
      steps: [item.id],
    }));
  }

  function switchLoadModel(next: LoadModel) {
    if (next === loadModel) return;
    if (next === "scenario" && scenarios.length === 0) {
      setScenarios(scenariosFromEntries());
    }
    setLoadModel(next);
    setPreviewVersion((current) => current + 1);
  }

  async function regenerateScenarios() {
    if (
      scenarios.length > 0 &&
      !(await confirmAction(t("profileDialog.scenarioRegenerateConfirm")))
    ) {
      return;
    }
    setScenarios(scenariosFromEntries());
    setPreviewVersion((current) => current + 1);
  }

  function updateScenario(id: string, patch: Partial<LoadScenario>) {
    setScenarios((current) =>
      current.map((scenario) =>
        scenario.id === id ? { ...scenario, ...patch } : scenario,
      ),
    );
  }

  function addScenario() {
    if (scenarios.length >= MAX_SCENARIOS) return;
    const first = eligibleStepCases()[0];
    setScenarios((current) => [
      ...current,
      {
        id: newScenarioId(),
        name: t("profileDialog.scenarioDefaultName", {
          index: current.length + 1,
        }),
        weight: 1,
        steps: first ? [first.id] : [],
      },
    ]);
    setPreviewVersion((current) => current + 1);
  }

  function deleteScenario(id: string) {
    setScenarios((current) =>
      current.filter((scenario) => scenario.id !== id),
    );
    setPreviewVersion((current) => current + 1);
  }

  function addStep(scenarioId: string, caseId: string) {
    if (!caseId) return;
    setScenarios((current) =>
      current.map((scenario) => {
        if (scenario.id !== scenarioId) return scenario;
        if (scenario.steps.length >= MAX_SCENARIO_STEPS) return scenario;
        return { ...scenario, steps: [...scenario.steps, caseId] };
      }),
    );
    setPreviewVersion((current) => current + 1);
  }

  function removeStep(scenarioId: string, index: number) {
    setScenarios((current) =>
      current.map((scenario) =>
        scenario.id === scenarioId
          ? {
              ...scenario,
              steps: scenario.steps.filter(
                (_, itemIndex) => itemIndex !== index,
              ),
            }
          : scenario,
      ),
    );
    setPreviewVersion((current) => current + 1);
  }

  function moveStep(scenarioId: string, index: number, delta: number) {
    setScenarios((current) =>
      current.map((scenario) => {
        if (scenario.id !== scenarioId) return scenario;
        const target = index + delta;
        if (target < 0 || target >= scenario.steps.length) return scenario;
        const steps = [...scenario.steps];
        const [item] = steps.splice(index, 1);
        steps.splice(target, 0, item);
        return { ...scenario, steps };
      }),
    );
  }

  async function changeMode(nextMode: ShareInputMode) {
    if (nextMode === mode) return;
    if (nextMode === "weight") {
      if (
        selectedCases.length > 0 &&
        !(
          selectedUnits.every((unit) => unit >= 1 && unit <= SHARE_UNITS) &&
          totalUnits === SHARE_UNITS
        )
      ) {
        return;
      }
      setEntries((current) =>
        Object.fromEntries(
          cases.map((item) => {
            const units = parseShareDraft(
              current[item.id]?.draft ?? "",
              "percent",
            );
            return [
              item.id,
              {
                ...current[item.id],
                draft: formatShareDraft(units, "weight"),
              },
            ];
          }),
        ),
      );
      setMode("weight");
      return;
    }

    if (
      selectedCases.length > 0 &&
      (totalUnits <= 0 || selectedUnits.some((unit) => unit < 0))
    ) {
      return;
    }
    const hasZero = selectedUnits.some((unit) => unit === 0);
    const hasTiny =
      totalUnits > 0 &&
      selectedUnits.some((unit) => unit > 0 && unit / totalUnits < 0.001);
    if (hasZero || hasTiny) {
      const message =
        hasZero && hasTiny
          ? t("profileDialog.modeSwitchZero")
          : hasZero
            ? t("profileDialog.modeSwitchSomeZero")
            : t("profileDialog.modeSwitchTiny");
      if (!(await confirmAction(message))) return;
    }

    const normalizedSelected = normalizeShares(selectedUnits);
    const selectedTotal = totalUnits;
    setEntries((current) => {
      const allWeights = cases.map((item) =>
        parseShareDraft(current[item.id]?.draft ?? "", "weight"),
      );
      const denominator =
        selectedTotal > 0 ? selectedTotal : Math.max(1, sumShares(allWeights));
      const next = { ...current };
      let selectedIndex = 0;
      for (const item of cases) {
        const entry = current[item.id];
        if (!entry) continue;
        const selected = entry.enabled && caseRisk(item) !== "destructive";
        let units: number;
        if (selected) {
          units = normalizedSelected[selectedIndex] ?? 0;
          selectedIndex += 1;
        } else {
          const unit = parseShareDraft(entry.draft, "weight");
          units = Math.min(
            SHARE_UNITS,
            Math.max(0, Math.round((unit / denominator) * SHARE_UNITS)),
          );
        }
        next[item.id] = {
          ...entry,
          draft: formatShareDraft(units, "percent"),
        };
      }
      return next;
    });
    setMode("percent");
  }

  return (
    <Modal
      title={t("profileDialog.title")}
      wide
      onClose={onClose}
      footer={
        <div className="flex items-center gap-2">
          <span
            title={footerStatus}
            className={`mr-auto min-w-0 truncate text-[11px] ${
              localError ? "text-red-600" : "text-slate-400"
            }`}
          >
            {footerStatus}
          </span>
          <button
            type="button"
            className="rounded border border-slate-200 px-3 py-1.5 text-xs hover:bg-slate-50"
            onClick={onClose}
          >
            {t("profileDialog.cancel")}
          </button>
          <button
            type="button"
            className="rounded bg-slate-800 px-3 py-1.5 text-xs text-white hover:bg-slate-700 disabled:opacity-50"
            disabled={!canStart}
            title={startDisabledReason}
            onClick={() => start.mutate()}
          >
            {start.isPending
              ? t("profileDialog.starting")
              : t("profileDialog.start")}
          </button>
        </div>
      }
    >
      <div className="grid gap-4 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <div className="min-w-0 space-y-4">
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="col-span-2">
              <Field label={t("profileDialog.name")}>
                <input
                  className="w-full rounded border border-slate-200 px-2 py-1.5"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
            </div>
            <div className="col-span-2">
              <div className="mb-1 text-xs text-slate-500">
                {t("profileDialog.loadModel")}
              </div>
              <div className="inline-flex overflow-hidden rounded border border-slate-200">
                <button
                  type="button"
                  aria-pressed={loadModel === "single"}
                  className={`px-2 py-1 text-[11px] ${
                    loadModel === "single"
                      ? "bg-slate-800 text-white"
                      : "bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                  onClick={() => switchLoadModel("single")}
                >
                  {t("profileDialog.loadModelSingle")}
                </button>
                <button
                  type="button"
                  aria-pressed={loadModel === "scenario"}
                  className={`px-2 py-1 text-[11px] ${
                    loadModel === "scenario"
                      ? "bg-slate-800 text-white"
                      : "bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                  onClick={() => switchLoadModel("scenario")}
                >
                  {t("profileDialog.loadModelScenario")}
                </button>
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                {t("profileDialog.loadModelHint")}
              </div>
            </div>
            <div className="col-span-2">
              <Field label={t("profileDialog.sessionMode")}>
                <select
                  className="w-full rounded border border-slate-200 px-2 py-1.5"
                  value={sessionMode}
                  onChange={(event) =>
                    setSessionMode(event.target.value as LoadSessionMode)
                  }
                >
                  <option value="per_vu">
                    {t("profileDialog.sessionPerVu")}
                  </option>
                  <option value="shared">
                    {t("profileDialog.sessionShared")}
                  </option>
                </select>
              </Field>
            </div>
          </div>

          <details className="rounded border border-slate-200 bg-slate-50/50">
            <summary className="cursor-pointer select-none px-3 py-1.5 text-xs font-medium text-slate-500">
              {t("profileDialog.advanced")}
              <span className="ml-2 font-normal text-[11px] text-slate-400">
                {advancedSummary}
              </span>
            </summary>
            <div className="grid grid-cols-2 gap-3 border-t border-slate-100 p-3 text-xs">
              <Field label={t("profileDialog.thinkMin")}>
                <input
                  type="number"
                  min={0}
                  className="w-full rounded border border-slate-200 px-2 py-1.5"
                  value={thinkMin}
                  onChange={(event) => setThinkMin(Number(event.target.value))}
                />
              </Field>
              <Field label={t("profileDialog.thinkMax")}>
                <input
                  type="number"
                  min={0}
                  className="w-full rounded border border-slate-200 px-2 py-1.5"
                  value={thinkMax}
                  onChange={(event) => setThinkMax(Number(event.target.value))}
                />
              </Field>
              <Field label={t("profileDialog.callTimeout")}>
                <input
                  type="number"
                  min={1}
                  max={300}
                  className="w-full rounded border border-slate-200 px-2 py-1.5"
                  value={timeoutSecs}
                  onChange={(event) =>
                    setTimeoutSecs(Number(event.target.value))
                  }
                />
              </Field>
              <Field label={t("profileDialog.abortErrorRate")}>
                <input
                  className="w-full rounded border border-slate-200 px-2 py-1.5"
                  value={abortErrorRate}
                  onChange={(event) => setAbortErrorRate(event.target.value)}
                  placeholder="0.2"
                />
              </Field>
              <Field label={t("profileDialog.abortP99")}>
                <input
                  className="w-full rounded border border-slate-200 px-2 py-1.5"
                  value={abortP99}
                  onChange={(event) => setAbortP99(event.target.value)}
                  placeholder={t("profileDialog.abortP99Placeholder")}
                />
              </Field>
              <p className="self-end text-[11px] text-slate-400">
                {t("profileDialog.advancedNote")}
              </p>
            </div>
          </details>

          <div>
            <div className="mb-2 flex items-center justify-between text-xs font-medium text-slate-500">
              <span>{t("profileDialog.stages")}</span>
              <button
                type="button"
                className="rounded border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-50"
                onClick={() =>
                  setStages((current) => {
                    const previous = current[current.length - 1];
                    return [
                      ...current,
                      {
                        duration_secs: 30,
                        target_vus: previous?.target_vus ?? 10,
                        ramp_secs: 0,
                      },
                    ];
                  })
                }
              >
                {t("profileDialog.addStage")}
              </button>
            </div>
            <div className="overflow-x-auto">
              <div className="grid grid-cols-[1.75rem_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2 px-0.5 text-[10px] text-slate-400">
                <span>#</span>
                <span>{t("profileDialog.stageDuration")}</span>
                <span>{t("profileDialog.stageTarget")}</span>
                <span>{t("profileDialog.stageRamp")}</span>
                <span />
              </div>
              <div className="mt-1 space-y-2">
                {stages.map((stage, index) => (
                  <div
                    key={index}
                    className="grid grid-cols-[1.75rem_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2 text-xs"
                  >
                    <span className="text-slate-400">#{index + 1}</span>
                    <input
                      type="number"
                      min={1}
                      step={1}
                      aria-label={t("profileDialog.stageDurationAria", {
                        index: index + 1,
                      })}
                      className="w-full min-w-0 rounded border border-slate-200 px-2 py-1"
                      value={stage.duration_secs}
                      onChange={(event) =>
                        updateStage(index, {
                          duration_secs: Number(event.target.value),
                        })
                      }
                      onBlur={() =>
                        setStages((current) =>
                          current.map((item, itemIndex) =>
                            itemIndex === index
                              ? {
                                  ...item,
                                  ramp_secs: Math.min(
                                    item.ramp_secs,
                                    item.duration_secs,
                                  ),
                                }
                              : item,
                          ),
                        )
                      }
                    />
                    <input
                      type="number"
                      min={1}
                      step={1}
                      aria-label={t("profileDialog.stageTargetAria", {
                        index: index + 1,
                      })}
                      className="w-full min-w-0 rounded border border-slate-200 px-2 py-1"
                      value={stage.target_vus}
                      onChange={(event) =>
                        updateStage(index, {
                          target_vus: Number(event.target.value),
                        })
                      }
                    />
                    <input
                      type="number"
                      min={0}
                      max={stage.duration_secs}
                      step={1}
                      aria-label={t("profileDialog.stageRampAria", {
                        index: index + 1,
                      })}
                      className="w-full min-w-0 rounded border border-slate-200 px-2 py-1"
                      value={stage.ramp_secs}
                      onChange={(event) =>
                        updateStage(index, {
                          ramp_secs: Number(event.target.value),
                        })
                      }
                    />
                    <button
                      type="button"
                      className="rounded border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-50 disabled:opacity-40"
                      disabled={stages.length <= 1}
                      onClick={() =>
                        setStages((current) =>
                          current.filter(
                            (_, itemIndex) => itemIndex !== index,
                          ),
                        )
                      }
                    >
                      {t("profileDialog.delete")}
                    </button>
                  </div>
                ))}
              </div>
            </div>
            <div className="mt-1 text-[11px] text-slate-400">
              {t("profileDialog.stagesSummary", {
                secs: stages.reduce(
                  (sum, stage) => sum + stage.duration_secs,
                  0,
                ),
                vus: Math.max(...stages.map((stage) => stage.target_vus), 0),
              })}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-400">
              {t("profileDialog.stagesNote")}
            </div>
            <div className="mt-2">
              <StageProfileChart stages={stages} />
              <div className="mt-1 text-[10px] text-slate-400">
                {t("profileDialog.stagePreviewNote")}
              </div>
            </div>
          </div>
        </div>

        <div
          className="min-w-0 space-y-2"
          hidden={loadModel !== "single"}
        >
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500">
            <span>
              {t("profileDialog.operations", { count: cases.length })}
            </span>
            {mode === "percent" ? (
              selectedCases.length === 0 ? (
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500">
                  {t("profileDialog.noneSelected")}
                </span>
              ) : (
                <span
                  role="status"
                  className={`rounded px-1.5 py-0.5 text-[11px] ${
                    percentTotalValid
                      ? "bg-emerald-50 text-emerald-600"
                      : "bg-red-50 text-red-600"
                  }`}
                >
                  {t("profileDialog.percentTotal", {
                    value: formatPercent(totalUnits / SHARE_UNITS),
                  })}
                  {percentTotalValid ? "" : t("profileDialog.percentTotalHint")}
                </span>
              )
            ) : (
              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500">
                {selectedCases.length === 0
                  ? t("profileDialog.noneSelected")
                  : t("profileDialog.weightTotal", { value: totalUnits })}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex overflow-hidden rounded border border-slate-200">
              <button
                type="button"
                aria-pressed={mode === "percent"}
                className={`px-2 py-1 text-[11px] ${
                  mode === "percent"
                    ? "bg-slate-800 text-white"
                    : "bg-white text-slate-600 hover:bg-slate-50"
                } disabled:opacity-40`}
                disabled={percentModeDisabled}
                onClick={() => void changeMode("percent")}
              >
                {t("profileDialog.percentMode")}
              </button>
              <button
                type="button"
                aria-pressed={mode === "weight"}
                className={`px-2 py-1 text-[11px] ${
                  mode === "weight"
                    ? "bg-slate-800 text-white"
                    : "bg-white text-slate-600 hover:bg-slate-50"
                } disabled:opacity-40`}
                disabled={weightModeDisabled}
                onClick={() => void changeMode("weight")}
              >
                {t("profileDialog.weightMode")}
              </button>
            </div>
            <button
              type="button"
              className="rounded border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-50 disabled:opacity-40"
              disabled={selectedCases.length === 0}
              onClick={equalize}
            >
              {t("profileDialog.equalize")}
            </button>
            {mode === "percent" ? (
              <button
                type="button"
                className="rounded border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-50 disabled:opacity-40"
                disabled={selectedCases.length === 0}
                onClick={normalize}
              >
                {t("profileDialog.normalize")}
              </button>
            ) : null}
            <button
              type="button"
              className="rounded border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-50"
              onClick={() => setAllOperations(true)}
            >
              {t("profileDialog.selectAll")}
            </button>
            <button
              type="button"
              className="rounded border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-50"
              onClick={() => setAllOperations(false)}
            >
              {t("profileDialog.selectNone")}
            </button>
            <button
              type="button"
              className="ml-auto rounded border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-50 disabled:opacity-50"
              disabled={previewQuery.isFetching}
              onClick={() => setPreviewVersion((current) => current + 1)}
            >
              {previewQuery.isFetching
                ? t("profileDialog.evaluating")
                : t("profileDialog.reevaluate")}
            </button>
          </div>
          <div className="flex max-h-[min(36vh,440px)] flex-col overflow-hidden rounded border border-slate-200">
            <div className="grid grid-cols-[20px_minmax(0,1fr)_44px_92px] items-center gap-2 border-b border-slate-100 bg-slate-50 px-3 py-1 text-[10px] text-slate-400">
              <span />
              <span>{t("profileDialog.colCase")}</span>
              <span className="text-center">{t("profileDialog.colRisk")}</span>
              <span className="text-right">
                {mode === "percent"
                  ? t("profileDialog.colShare")
                  : t("profileDialog.colWeight")}
              </span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-1">
              {cases.map((item) => {
                const entry = entries[item.id] ?? {
                  enabled: false,
                  draft: "0.0",
                };
                const effectiveRisk = caseRisk(item);
                const destructive = effectiveRisk === "destructive";
                const atCap = selectedCases.length >= MAX_LOAD_OPERATIONS;
                const checkboxDisabled =
                  destructive || (!entry.enabled && atCap);
                const inputDisabled = !entry.enabled || destructive;
                return (
                  <div
                    key={item.id}
                    className="grid grid-cols-[20px_minmax(0,1fr)_44px_92px] items-center gap-2 rounded px-2 py-1 text-xs hover:bg-slate-50"
                  >
                    <input
                      type="checkbox"
                      aria-label={t("profileDialog.selectCaseAria", {
                        name: item.name,
                      })}
                      checked={entry.enabled && !destructive}
                      disabled={checkboxDisabled}
                      title={
                        destructive
                          ? t("profileDialog.destructiveForbidden")
                          : checkboxDisabled
                            ? t("profileDialog.maxSelection", {
                                max: MAX_LOAD_OPERATIONS,
                              })
                            : undefined
                      }
                      onChange={(event) =>
                        toggleOperation(item.id, event.target.checked)
                      }
                    />
                    <div className="min-w-0">
                      <div className="truncate text-slate-700">{item.name}</div>
                      <div className="truncate text-[10px] text-slate-400">
                        {item.method} · {item.target}
                      </div>
                    </div>
                    <span
                      className={`justify-self-center whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] ${RISK_CLASS[effectiveRisk]}`}
                    >
                      {t(RISK_KEY[effectiveRisk])}
                    </span>
                    {mode === "percent" ? (
                      <div className="flex items-center justify-end gap-1">
                        <input
                          type="text"
                          inputMode="decimal"
                          className="w-16 rounded border border-slate-200 px-1 py-0.5 text-right tabular-nums disabled:bg-slate-50 disabled:text-slate-400"
                          value={entry.draft}
                          disabled={inputDisabled}
                          aria-label={t("profileDialog.shareAria", {
                            name: item.name,
                          })}
                          onChange={(event) =>
                            updateDraft(item.id, event.target.value)
                          }
                          onBlur={() => canonicalizeDraft(item.id)}
                        />
                        <span className="text-slate-400">%</span>
                      </div>
                    ) : (
                      <div className="flex flex-col items-end gap-0.5">
                        <input
                          type="text"
                          inputMode="numeric"
                          className="w-16 rounded border border-slate-200 px-1 py-0.5 text-right tabular-nums disabled:bg-slate-50 disabled:text-slate-400"
                          value={entry.draft}
                          disabled={inputDisabled}
                          aria-label={t("profileDialog.weightAria", {
                            name: item.name,
                          })}
                          onChange={(event) =>
                            updateDraft(item.id, event.target.value)
                          }
                          onBlur={() => canonicalizeDraft(item.id)}
                        />
                        <span className="text-[10px] leading-none text-slate-400">
                          {entry.enabled && !destructive
                            ? t("profileDialog.approxPercent", {
                                value: formatPercent(
                                  (weightPercentByCase.get(item.id) ?? 0) / 100,
                                ),
                              })
                            : "-"}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          <div
            className="text-[11px] text-slate-400"
            title={t("profileDialog.tipTitle")}
          >
            {mode === "percent"
              ? t("profileDialog.percentTip")
              : t("profileDialog.weightTip")}
          </div>
          {cases.filter(
            (item) => item.enabled && caseRisk(item) !== "destructive",
          ).length > MAX_LOAD_OPERATIONS ? (
            <div className="mt-1 text-[11px] text-amber-600">
              {t("profileDialog.capWarning", {
                max: MAX_LOAD_OPERATIONS,
              })}
            </div>
          ) : null}
        </div>

        <div
          className="min-w-0 space-y-2"
          hidden={loadModel !== "scenario"}
        >
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500">
            <span>
              {t("profileDialog.scenarios", { count: scenarios.length })}
            </span>
            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500">
              {t("profileDialog.scenarioWeightTotal", {
                value: scenarioWeightTotal,
              })}
            </span>
            <button
              type="button"
              className="rounded border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-50 disabled:opacity-50"
              disabled={previewQuery.isFetching}
              onClick={() => void regenerateScenarios()}
            >
              {t("profileDialog.scenarioRegenerate")}
            </button>
            <button
              type="button"
              className="rounded border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-50 disabled:opacity-50"
              disabled={previewQuery.isFetching}
              onClick={() => setPreviewVersion((current) => current + 1)}
            >
              {previewQuery.isFetching
                ? t("profileDialog.evaluating")
                : t("profileDialog.reevaluate")}
            </button>
            <button
              type="button"
              className="rounded border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-50 disabled:opacity-40"
              disabled={scenarios.length >= MAX_SCENARIOS}
              title={
                scenarios.length >= MAX_SCENARIOS
                  ? t("profileDialog.scenarioMax", { max: MAX_SCENARIOS })
                  : undefined
              }
              onClick={addScenario}
            >
              {t("profileDialog.addScenario")}
            </button>
          </div>
          <div className="max-h-[min(36vh,440px)] space-y-2 overflow-y-auto pr-1">
            {scenarios.length === 0 ? (
              <div className="rounded border border-slate-200 px-3 py-6 text-center text-xs text-slate-400">
                {t("profileDialog.noneScenario")}
              </div>
            ) : (
              scenarios.map((scenario, scenarioIndex) => (
                <div
                  key={scenario.id}
                  className="rounded border border-slate-200 p-2"
                >
                  <div className="flex items-center gap-2">
                    <input
                      className="min-w-0 flex-1 rounded border border-slate-200 px-2 py-1 text-xs"
                      value={scenario.name}
                      aria-label={t("profileDialog.scenarioNameAria", {
                        index: scenarioIndex + 1,
                      })}
                      onChange={(event) =>
                        updateScenario(scenario.id, {
                          name: event.target.value,
                        })
                      }
                    />
                    <input
                      type="number"
                      min={1}
                      max={1000}
                      className="w-16 rounded border border-slate-200 px-1 py-1 text-right text-xs tabular-nums"
                      value={scenario.weight}
                      aria-label={t("profileDialog.scenarioWeightAria", {
                        name: scenario.name,
                      })}
                      onChange={(event) =>
                        updateScenario(scenario.id, {
                          weight: Number(event.target.value),
                        })
                      }
                    />
                    <span className="w-12 text-right text-[10px] text-slate-400">
                      {scenarioWeightTotal > 0 && scenario.weight > 0
                        ? t("profileDialog.scenarioApprox", {
                            value: formatPercent(
                              scenario.weight / scenarioWeightTotal,
                            ),
                          })
                        : "-"}
                    </span>
                    <button
                      type="button"
                      className="rounded border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-50"
                      onClick={() => deleteScenario(scenario.id)}
                    >
                      {t("profileDialog.delete")}
                    </button>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-400">
                    {t("profileDialog.scenarioSteps")}
                  </div>
                  <div className="mt-1 space-y-0.5">
                    {scenario.steps.length === 0 ? (
                      <div className="px-1 text-[11px] text-red-500">
                        {t("profileDialog.scenarioEmpty")}
                      </div>
                    ) : (
                      scenario.steps.map((caseId, stepIndex) => {
                        const item = cases.find(
                          (candidate) => candidate.id === caseId,
                        );
                        const risk = item ? caseRisk(item) : "unknown";
                        return (
                          <div
                            key={`${caseId}-${stepIndex}`}
                            className="flex items-center gap-1 rounded bg-slate-50 px-1.5 py-0.5 text-[11px]"
                          >
                            <span className="w-4 text-slate-400">
                              {stepIndex + 1}
                            </span>
                            <span className="min-w-0 flex-1 truncate text-slate-700">
                              {item?.name ?? caseId}
                            </span>
                            <span
                              className={`whitespace-nowrap rounded px-1 py-0.5 text-[10px] ${RISK_CLASS[risk]}`}
                            >
                              {t(RISK_KEY[risk])}
                            </span>
                            <span className="text-[10px] text-slate-400">
                              {item?.method}
                            </span>
                            <button
                              type="button"
                              className="rounded border border-slate-200 px-1 text-[10px] hover:bg-white disabled:opacity-30"
                              disabled={stepIndex === 0}
                              aria-label={`${t("profileDialog.moveStepUp")} ${stepIndex + 1}`}
                              onClick={() =>
                                moveStep(scenario.id, stepIndex, -1)
                              }
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              className="rounded border border-slate-200 px-1 text-[10px] hover:bg-white disabled:opacity-30"
                              disabled={stepIndex === scenario.steps.length - 1}
                              aria-label={`${t("profileDialog.moveStepDown")} ${stepIndex + 1}`}
                              onClick={() =>
                                moveStep(scenario.id, stepIndex, 1)
                              }
                            >
                              ↓
                            </button>
                            <button
                              type="button"
                              className="rounded border border-red-100 px-1 text-[10px] text-red-500 hover:bg-red-50"
                              aria-label={`${t("profileDialog.removeStep")} ${stepIndex + 1}`}
                              onClick={() =>
                                removeStep(scenario.id, stepIndex)
                              }
                            >
                              ×
                            </button>
                          </div>
                        );
                      })
                    )}
                  </div>
                  <div className="mt-1">
                    <select
                      className="w-full rounded border border-slate-200 px-1 py-1 text-[11px] disabled:opacity-40"
                      value=""
                      disabled={
                        scenario.steps.length >= MAX_SCENARIO_STEPS ||
                        stepCaseOptions.length === 0
                      }
                      aria-label={t("profileDialog.addStepAria", {
                        name: scenario.name,
                      })}
                      onChange={(event) =>
                        addStep(scenario.id, event.target.value)
                      }
                    >
                      <option value="">{t("profileDialog.addStep")}</option>
                      {stepCaseOptions.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                    {scenario.steps.length >= MAX_SCENARIO_STEPS ? (
                      <div className="mt-1 text-[10px] text-amber-600">
                        {t("profileDialog.scenarioStepMax", {
                          max: MAX_SCENARIO_STEPS,
                        })}
                      </div>
                    ) : null}
                  </div>
                </div>
              ))
            )}
          </div>
          <div className="text-[11px] text-slate-400">
            {t("profileDialog.scenarioNote")}
          </div>
        </div>
      </div>
      <div className="mt-4 space-y-2 rounded border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
        <div className="font-medium">{t("profileDialog.riskTitle")}</div>
        <div>{t("profileDialog.riskDescription")}</div>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={allowWrite}
            onChange={(event) => {
              setAllowWrite(event.target.checked);
              setPreviewVersion((current) => current + 1);
            }}
          />
          {t("profileDialog.allowWrite")}
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={allowUnknown}
            onChange={(event) => {
              setAllowUnknown(event.target.checked);
              setPreviewVersion((current) => current + 1);
            }}
          />
          {t("profileDialog.allowUnknown")}
        </label>
        {preview?.production ? (
          <label className="flex items-center gap-2 font-medium text-red-600">
            <input
              type="checkbox"
              checked={confirmProduction}
              onChange={(event) => setConfirmProduction(event.target.checked)}
            />
            {t("profileDialog.productionAck")}
          </label>
        ) : null}
        {preview?.warnings.map((warning) => (
          <div key={warning}>{warning}</div>
        ))}
        {preview?.operations
          .filter((operation) => !operation.allowed)
          .slice(0, 5)
          .map((operation) => (
            <div key={operation.case_id} className="text-red-600">
              {t("profileDialog.operationReason", {
                name: operation.name,
                reason: operation.reason ?? t("profileDialog.opNotRunnable"),
              })}
            </div>
          ))}
        {previewError ? (
          <div className="text-red-600">
            {t("profileDialog.previewError", { error: previewError })}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
