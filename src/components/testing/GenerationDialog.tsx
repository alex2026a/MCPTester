import { useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { generateTestCases, saveGeneratedCases } from "../../api/tests";
import { translate, useT } from "../../i18n";
import type { MessageKey } from "../../i18n/types";
import { toast } from "../../stores/toast";
import type {
  GenerationOptions,
  GenerationProfile,
  GenerationPreview,
  TestCaseDraft,
} from "../../types/testing";
import { Field, Modal } from "./SuiteDialog";

interface Props {
  suiteId: string;
  serverId: string;
  target?: string | null;
  onClose: () => void;
  onSaved: () => void;
}

const PROFILE_KEY: Record<GenerationProfile, MessageKey> = {
  smoke: "generationDialog.profileSmoke",
  standard: "generationDialog.profileStandard",
  thorough: "generationDialog.profileThorough",
};

/** 生成预览 → 勾选 → 原子保存；不自动执行。 */
export function GenerationDialog({
  suiteId,
  serverId,
  target,
  onClose,
  onSaved,
}: Props) {
  const { t } = useT();
  const [profile, setProfile] = useState<GenerationProfile>("standard");
  const [includeBoundary, setIncludeBoundary] = useState(true);
  const [includeNegative, setIncludeNegative] = useState(true);
  const [includeResources, setIncludeResources] = useState(true);
  const [includePrompts, setIncludePrompts] = useState(true);
  const [useHistory, setUseHistory] = useState(true);
  const [allowDestructive, setAllowDestructive] = useState(false);
  const [maxCasesPerTool, setMaxCasesPerTool] = useState(12);
  const [maxTotal, setMaxTotal] = useState(300);
  const [preview, setPreview] = useState<GenerationPreview | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());

  const options: GenerationOptions = useMemo(
    () => ({
      target: target ?? null,
      scope: target ? "current" : "all",
      profile,
      include_boundary: includeBoundary,
      include_negative: includeNegative,
      include_resources: includeResources,
      include_prompts: includePrompts,
      use_history: useHistory,
      allow_destructive: allowDestructive,
      max_cases_per_tool: maxCasesPerTool,
      max_total: maxTotal,
      seed: 20261021,
    }),
    [
      target,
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

  const generate = useMutation({
    mutationFn: () => generateTestCases(serverId, options),
    onSuccess: (result) => {
      setPreview(result);
      setSelected(new Set(result.cases.map((_, index) => index)));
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
    mutationFn: async () => {
      if (!preview) {
        throw new Error(translate("generationDialog.previewRequired"));
      }
      const cases: TestCaseDraft[] = preview.cases.filter((_, index) =>
        selected.has(index),
      );
      if (cases.length === 0) {
        throw new Error(translate("generationDialog.selectAtLeastOne"));
      }
      // 能力快照是后端生成的不透明 JSON 字符串，必须原样回传，不能在 JS 里解析。
      return saveGeneratedCases(
        suiteId,
        cases,
        preview.capability_hash,
        preview.capability_snapshot,
      );
    },
    onSuccess: (cases) => {
      toast.success(
        translate("generationDialog.saved", { count: cases.length }),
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

  return (
    <Modal
      title={
        target
          ? t("generationDialog.titleTarget", { target })
          : t("generationDialog.title")
      }
      wide
      onClose={onClose}
    >
      <div className="grid grid-cols-4 gap-3 text-xs">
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
        <Field label={t("generationDialog.maxPerTool")}>
          <input
            type="number"
            min={1}
            max={50}
            className="w-full rounded border border-slate-200 px-2 py-1.5"
            value={maxCasesPerTool}
            onChange={(event) => setMaxCasesPerTool(Number(event.target.value))}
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
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            checked={includeResources}
            onChange={(event) => setIncludeResources(event.target.checked)}
          />
          {t("generationDialog.resources")}
        </label>
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            checked={includePrompts}
            onChange={(event) => setIncludePrompts(event.target.checked)}
          />
          {t("generationDialog.prompts")}
        </label>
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
            onChange={(event) => setAllowDestructive(event.target.checked)}
          />
          {t("generationDialog.allowDestructive")}
        </label>
        <div className="col-span-2 flex items-end justify-end gap-2">
          <button
            type="button"
            className="rounded bg-slate-800 px-3 py-1.5 text-xs text-white hover:bg-slate-700 disabled:opacity-50"
            disabled={generate.isPending}
            onClick={() => generate.mutate()}
          >
            {generate.isPending
              ? t("generationDialog.generating")
              : preview
                ? t("generationDialog.regenerate")
                : t("generationDialog.generatePreview")}
          </button>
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
              className="rounded border border-slate-200 bg-white px-2 py-1 hover:bg-slate-50"
              onClick={() =>
                setSelected(
                  selected.size === preview.cases.length
                    ? new Set()
                    : new Set(preview.cases.map((_, index) => index)),
                )
              }
            >
              {selected.size === preview.cases.length
                ? t("generationDialog.selectNone")
                : t("generationDialog.selectAll")}
            </button>
            <button
              type="button"
              className="rounded bg-emerald-600 px-3 py-1 text-white hover:bg-emerald-500 disabled:opacity-50"
              disabled={selected.size === 0 || save.isPending}
              onClick={() => save.mutate()}
            >
              {save.isPending
                ? t("generationDialog.saving")
                : t("generationDialog.acceptSelected")}
            </button>
          </div>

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
                {preview.cases.map((item, index) => (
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
                      <div>{item.method}</div>
                      <div className="max-w-48 truncate">{item.target}</div>
                    </td>
                    <td className="px-2 py-1.5 text-slate-500">{item.risk}</td>
                    <td className="px-2 py-1.5 text-slate-500">
                      {item.tags.join(", ")}
                    </td>
                  </tr>
                ))}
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
