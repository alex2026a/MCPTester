import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { exportLlmPrompt, importLlmTestCases } from "../../api/tests";
import { translate, useT } from "../../i18n";
import { toast } from "../../stores/toast";
import type { GenerationOptions, ImportTestCasesReport } from "../../types/testing";
import { Modal } from "./SuiteDialog";

interface Props {
  suiteId: string;
  serverId: string;
  onClose: () => void;
  onSaved: () => void;
}

const OPTIONS: GenerationOptions = {
  scope: "all",
  profile: "standard",
  include_boundary: true,
  include_negative: true,
  include_resources: true,
  include_prompts: true,
  use_history: false,
  allow_destructive: false,
  max_cases_per_tool: 12,
  max_total: 30,
  seed: 20261021,
};

/** LLM 提示词导出 + 用例 JSON 导入（不调用模型 API）。 */
export function LlmDialog({ suiteId, serverId, onClose, onSaved }: Props) {
  const { t } = useT();
  const [prompt, setPrompt] = useState("");
  const [json, setJson] = useState("");
  const [report, setReport] = useState<ImportTestCasesReport | null>(null);

  const generate = useMutation({
    mutationFn: () => exportLlmPrompt(serverId, OPTIONS),
    onSuccess: (text) => {
      setPrompt(text);
      toast.success(translate("llmDialog.promptGenerated"));
    },
    onError: (error) =>
      toast.fromError(error, translate("llmDialog.generateFailed")),
  });

  const importCases = useMutation({
    mutationFn: () => importLlmTestCases(suiteId, json),
    onSuccess: (value) => {
      setReport(value);
      if (value.added > 0) {
        toast.success(
          translate("llmDialog.imported", { count: value.added }),
        );
        onSaved();
      } else {
        toast.error(translate("llmDialog.noCases"));
      }
    },
    onError: (error) =>
      toast.fromError(error, translate("llmDialog.importFailed")),
  });

  return (
    <Modal
      title={t("llmDialog.title")}
      wide
      onClose={onClose}
    >
      <div className="space-y-4 text-xs">
        <p className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-amber-700">
          {t("llmDialog.warning")}
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="rounded bg-slate-800 px-3 py-1.5 text-white hover:bg-slate-700 disabled:opacity-50"
            disabled={generate.isPending}
            onClick={() => generate.mutate()}
          >
            {generate.isPending
              ? t("llmDialog.generating")
              : t("llmDialog.generate")}
          </button>
          <button
            type="button"
            className="rounded border border-slate-200 px-3 py-1.5 hover:bg-slate-50 disabled:opacity-50"
            disabled={!prompt}
            onClick={() => {
              void navigator.clipboard
                .writeText(prompt)
                .then(() => toast.success(translate("llmDialog.promptCopied")))
                .catch((error) =>
                  toast.fromError(error, translate("llmDialog.copyFailed")),
                );
            }}
          >
            {t("llmDialog.copy")}
          </button>
          <span className="text-slate-400">{t("llmDialog.hint")}</span>
        </div>
        <textarea
          className="h-56 w-full rounded border border-slate-200 px-2 py-1.5 font-mono text-[11px]"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          placeholder={t("llmDialog.promptPlaceholder")}
        />
        <div>
          <div className="mb-1 text-slate-500">
            {t("llmDialog.importLabel")}
          </div>
          <textarea
            className="h-40 w-full rounded border border-slate-200 px-2 py-1.5 font-mono text-[11px]"
            value={json}
            onChange={(event) => setJson(event.target.value)}
            placeholder='{ "schema_version": 1, "cases": [ ... ] }'
          />
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="rounded bg-emerald-600 px-3 py-1.5 text-white hover:bg-emerald-500 disabled:opacity-50"
            disabled={!json.trim() || importCases.isPending}
            onClick={() => importCases.mutate()}
          >
            {importCases.isPending
              ? t("llmDialog.importing")
              : t("llmDialog.validateImport")}
          </button>
          {report ? (
            <span className="text-slate-500">
              {t("llmDialog.result", {
                added: report.added,
                failed: report.failed.length,
              })}
            </span>
          ) : null}
        </div>
        {report && report.failed.length > 0 ? (
          <ul className="max-h-32 list-disc overflow-y-auto pl-5 text-red-600">
            {report.failed.map((item) => (
              <li key={item.index}>
                {t("llmDialog.failureItem", {
                  index: item.index + 1,
                  name: item.name
                    ? t("llmDialog.failureName", { name: item.name })
                    : "",
                  reason: item.reason,
                })}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Modal>
  );
}
