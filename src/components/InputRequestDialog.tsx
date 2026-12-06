/**
 * 交互输入对话框（v0.6.0）
 *
 * - 表单模式复用 SchemaForm；URL 模式只打开链接并确认；
 * - 多条请求一次提交；每条可接受或拒绝；
 * - 最小化只隐藏，不卸载，保留表单状态。
 */

import { useId, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { SchemaForm, type SchemaFormHandle } from "./SchemaForm";
import { translate, useT } from "../i18n";
import { formatTime } from "../i18n/format";
import { getLocale } from "../stores/locale";
import { toast } from "../stores/toast";
import type { InputAction, InputAnswer } from "../types/input";
import type { PendingInput } from "../stores/inputRequests";

function expiresText(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return formatTime(date, getLocale());
}

export function InputRequestDialog({
  item,
  visible,
  onRespond,
  onCancel,
  onMinimize,
}: {
  item: PendingInput;
  visible: boolean;
  onRespond: (answers: InputAnswer[]) => Promise<void>;
  onCancel: () => Promise<void>;
  onMinimize: () => void;
}) {
  const { t } = useT();
  const titleId = useId();
  const [actions, setActions] = useState<Record<string, InputAction>>(() =>
    Object.fromEntries(item.requests.map((request) => [request.key, "accept"])),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const forms = useRef<Record<string, SchemaFormHandle | null>>({});

  const target = item.context.target
    ? `${item.context.server_name} · ${item.context.target}`
    : item.context.server_name;
  const expires = expiresText(item.expiresAt);
  const round =
    item.context.round > 1
      ? t("inputRequest.round", { round: item.context.round })
      : "";

  function setAction(key: string, action: InputAction) {
    setActions((current) => ({ ...current, [key]: action }));
  }

  function openLink(url: string) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        toast.error(translate("inputRequest.unsupportedProtocol"), {
          message: translate("inputRequest.httpOnly"),
        });
        return;
      }
    } catch {
      toast.error(translate("inputRequest.invalidLink"), { message: url });
      return;
    }
    void openUrl(url).catch((reason) => {
      toast.fromError(reason, translate("inputRequest.openLinkFailed"));
    });
  }

  async function submit() {
    setError(null);
    const answers: InputAnswer[] = [];
    for (const request of item.requests) {
      const action = actions[request.key] ?? "accept";
      if (action === "decline") {
        answers.push({ key: request.key, action });
        continue;
      }
      if (request.mode === "url") {
        answers.push({ key: request.key, action });
        continue;
      }
      const form = forms.current[request.key];
      if (!form) {
        setError(t("inputRequest.formNotReady"));
        return;
      }
      const result = form.validate();
      if (result.parseError) {
        setError(result.parseError);
        return;
      }
      if (result.errors.length > 0) {
        setError(t("inputRequest.fixFormErrors"));
        return;
      }
      if (result.emptyOptionalKeys.length > 0) {
        setError(t("inputRequest.fixFormErrors"));
        return;
      }
      answers.push({ key: request.key, action, content: result.value });
    }

    setBusy(true);
    try {
      await onRespond(answers);
    } catch (reason) {
      toast.fromError(reason, translate("inputRequest.submitFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    setBusy(true);
    try {
      await onCancel();
    } catch (reason) {
      toast.fromError(reason, translate("inputRequest.cancelFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className={
        visible
          ? "fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
          : "hidden"
      }
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) {
          event.stopPropagation();
          onMinimize();
        }
      }}
    >
      <div className="flex max-h-[calc(100vh-2rem)] w-full max-w-2xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
        <header className="border-b border-slate-200 px-4 py-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2
                id={titleId}
                className="text-base font-semibold text-slate-800"
              >
                {t("inputRequest.title")}
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                {round}
                {target}
                {expires ? t("inputRequest.expires", { time: expires }) : ""}
              </p>
            </div>
            <button
              type="button"
              className="rounded border border-slate-200 px-2 py-1 text-xs text-slate-600 hover:bg-slate-50"
              onClick={onMinimize}
              disabled={busy}
            >
              {t("inputRequest.later")}
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <div className="mb-3 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {t("inputRequest.warning")}
          </div>
          <div className="space-y-3">
            {item.requests.map((request) => {
              const action = actions[request.key] ?? "accept";
              return (
                <section
                  key={request.key}
                  className="rounded-lg border border-slate-200 p-3"
                >
                  <div className="mb-2 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[11px] text-slate-400">
                        {request.mode === "url"
                          ? t("inputRequest.urlMode")
                          : t("inputRequest.formMode")}
                      </div>
                      <p className="whitespace-pre-wrap text-sm text-slate-700">
                        {request.message}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-1 text-xs">
                      <button
                        type="button"
                        aria-pressed={action === "accept"}
                        className={`rounded px-2 py-1 ${
                          action === "accept"
                            ? "bg-slate-800 text-white"
                            : "border border-slate-200 text-slate-600 hover:bg-slate-50"
                        }`}
                        onClick={() => setAction(request.key, "accept")}
                        disabled={busy}
                      >
                        {t("inputRequest.accept")}
                      </button>
                      <button
                        type="button"
                        aria-pressed={action === "decline"}
                        className={`rounded px-2 py-1 ${
                          action === "decline"
                            ? "bg-amber-600 text-white"
                            : "border border-slate-200 text-slate-600 hover:bg-slate-50"
                        }`}
                        onClick={() => setAction(request.key, "decline")}
                        disabled={busy}
                      >
                        {t("inputRequest.decline")}
                      </button>
                    </div>
                  </div>

                  {action === "decline" ? (
                    <p className="text-xs text-slate-500">
                      {t("inputRequest.declineHint")}
                    </p>
                  ) : request.mode === "url" ? (
                    <div className="space-y-2">
                      <button
                        type="button"
                        className="rounded bg-slate-800 px-3 py-1.5 text-xs text-white hover:bg-slate-700 disabled:opacity-50"
                        onClick={() => request.url && openLink(request.url)}
                        disabled={!request.url || busy}
                      >
                        {t("inputRequest.openLink")}
                      </button>
                      <div className="break-all text-xs text-slate-500">
                        {request.url ?? t("inputRequest.noUrl")}
                      </div>
                      <p className="text-xs text-slate-500">
                        {t("inputRequest.completeHint")}
                      </p>
                    </div>
                  ) : (
                    <SchemaForm
                      ref={(handle) => {
                        forms.current[request.key] = handle;
                      }}
                      schema={request.schema ?? {}}
                      onChange={() => {}}
                      maskSensitive
                    />
                  )}
                </section>
              );
            })}
          </div>
          {error ? (
            <div role="alert" className="mt-3 text-xs text-red-600">
              {error}
            </div>
          ) : null}
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-4 py-3">
          <button
            type="button"
            className="rounded border border-red-200 px-3 py-1.5 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50"
            onClick={() => void cancel()}
            disabled={busy}
          >
            {t("inputRequest.cancelCall")}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="rounded border border-slate-200 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50"
              onClick={onMinimize}
              disabled={busy}
            >
              {t("inputRequest.later")}
            </button>
            <button
              type="button"
              className="rounded bg-slate-800 px-4 py-1.5 text-xs text-white hover:bg-slate-700 disabled:opacity-50"
              onClick={() => void submit()}
              disabled={busy}
            >
              {busy
                ? t("inputRequest.submitting")
                : item.requests.length > 1
                  ? t("inputRequest.submitAll", {
                      count: item.requests.length,
                    })
                  : t("inputRequest.submit")}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
