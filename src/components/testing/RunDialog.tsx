import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { runTestCases, runTestSuite } from "../../api/tests";
import { translate, useT } from "../../i18n";
import { toast } from "../../stores/toast";
import type { RunOptions } from "../../types/testing";
import { Field, Modal } from "./SuiteDialog";

interface Props {
  mode: "suite" | "selected";
  suiteId: string;
  serverId: string;
  caseIds: string[];
  caseCount: number;
  onClose: () => void;
  onStarted: (runId: string) => void;
}

export function RunDialog({
  mode,
  suiteId,
  serverId,
  caseIds,
  caseCount,
  onClose,
  onStarted,
}: Props) {
  const { t } = useT();
  const [stopOnFailure, setStopOnFailure] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [timeoutSecs, setTimeoutSecs] = useState("");
  const [allowWrite, setAllowWrite] = useState(false);
  const [allowDestructive, setAllowDestructive] = useState(false);
  const [allowUnknown, setAllowUnknown] = useState(false);
  const [postCaseHealth, setPostCaseHealth] = useState(false);

  const start = useMutation({
    mutationFn: async () => {
      const options: RunOptions = {
        case_ids: mode === "selected" ? caseIds : null,
        stop_on_failure: stopOnFailure,
        retry_count: retryCount,
        timeout_secs: timeoutSecs ? Number(timeoutSecs) : null,
        allow_write: allowWrite,
        allow_destructive: allowDestructive,
        allow_unknown: allowUnknown,
        post_case_health: postCaseHealth,
        seed: 20261021,
      };
      if (mode === "selected") {
        return runTestCases(serverId, caseIds, options);
      }
      return runTestSuite(suiteId, options);
    },
    onSuccess: (runId) => {
      toast.info(translate("runDialog.started"));
      onStarted(runId);
      onClose();
    },
    onError: (error) =>
      toast.fromError(error, translate("runDialog.startFailed")),
  });

  return (
    <Modal
      title={
        mode === "suite"
          ? t("runDialog.titleSuite")
          : t("runDialog.titleSelected", { count: caseCount })
      }
      onClose={onClose}
    >
      <div className="space-y-3 text-sm">
        <p className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-700">
          {t("runDialog.warning")}
        </p>
        <div className="grid grid-cols-2 gap-3 text-xs">
          <Field label={t("runDialog.timeout")}>
            <input
              className="w-full rounded border border-slate-200 px-2 py-1.5"
              value={timeoutSecs}
              onChange={(event) => setTimeoutSecs(event.target.value)}
              inputMode="numeric"
              placeholder={t("runDialog.timeoutPlaceholder")}
            />
          </Field>
          <Field label={t("runDialog.retry")}>
            <input
              type="number"
              min={0}
              max={3}
              className="w-full rounded border border-slate-200 px-2 py-1.5"
              value={retryCount}
              onChange={(event) => setRetryCount(Number(event.target.value))}
            />
          </Field>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={stopOnFailure}
              onChange={(event) => setStopOnFailure(event.target.checked)}
            />
            {t("runDialog.stopOnFailure")}
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={postCaseHealth}
              onChange={(event) => setPostCaseHealth(event.target.checked)}
            />
            {t("runDialog.healthEvery20")}
          </label>
          <label className="flex items-center gap-2 text-amber-700">
            <input
              type="checkbox"
              checked={allowWrite}
              onChange={(event) => setAllowWrite(event.target.checked)}
            />
            {t("runDialog.allowWrite")}
          </label>
          <label className="flex items-center gap-2 text-amber-700">
            <input
              type="checkbox"
              checked={allowUnknown}
              onChange={(event) => setAllowUnknown(event.target.checked)}
            />
            {t("runDialog.allowUnknown")}
          </label>
          <label className="flex items-center gap-2 text-red-600">
            <input
              type="checkbox"
              checked={allowDestructive}
              onChange={(event) =>
                setAllowDestructive(event.target.checked)
              }
            />
            {t("runDialog.allowDestructive")}
          </label>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            className="rounded border border-slate-200 px-3 py-1.5 text-xs hover:bg-slate-50"
            onClick={onClose}
          >
            {t("runDialog.cancel")}
          </button>
          <button
            type="button"
            className="rounded bg-slate-800 px-3 py-1.5 text-xs text-white hover:bg-slate-700 disabled:opacity-50"
            disabled={start.isPending}
            onClick={() => start.mutate()}
          >
            {start.isPending
              ? t("runDialog.starting")
              : t("runDialog.start")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
