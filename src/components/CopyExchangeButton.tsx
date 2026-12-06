/**
 * 调用记录复制菜单
 *
 * 一个主按钮 + 菜单，避免在结果区堆三个平级按钮：
 * - 主按钮默认复制响应 body（最高频）；
 * - 菜单提供请求、成对 Markdown/JSON、请求参数、完整 JSON-RPC 响应；
 * - 截断结果先读取 `results/<id>.json`，避免复制半截 JSON。
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { readFullResult } from "../api/history";
import { getServer } from "../api/servers";
import { translate, useT } from "../i18n";
import type { MessageKey } from "../i18n/types";
import { writeClipboardText } from "../lib/clipboard";
import { buildHttpSkeleton } from "../lib/httpSkeleton";
import { buildTextDigest } from "../lib/textDigest";
import {
  buildAllRoundsText,
  buildPairJson,
  buildPairMarkdown,
  buildRequestParamsText,
  buildRequestText,
  buildRawResponseBodyText,
  buildResponseBodyText,
  buildResponseEnvelopeText,
  buildServerInputsText,
} from "../lib/exchange";
import { confirmLargeResultRead } from "../lib/largeResult";
import { findSensitiveFields } from "../lib/sensitive";
import { toErrorInfo } from "../lib/errors";
import { formatBytes } from "./json/format";
import { toast } from "../stores/toast";
import type { CallFrames, CallRecord, CallRound } from "../types/models";

type CopyAction =
  | "request"
  | "response"
  | "pair-markdown"
  | "pair-json"
  | "all-rounds"
  | "server-inputs"
  | "params"
  | "response-envelope"
  | "http-skeleton"
  | "text-digest";

interface MenuEntry {
  action: CopyAction;
  label: string;
  hint: string;
  disabled: boolean;
  separator?: boolean;
}

interface Placement {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
}

const MENU_WIDTH = 264;

const ACTION_KEY: Record<CopyAction, MessageKey> = {
  request: "copy.request",
  response: "copy.response",
  "pair-markdown": "copy.pairMarkdown",
  "pair-json": "copy.pairJson",
  "all-rounds": "copy.allRounds",
  "server-inputs": "copy.serverInputs",
  params: "copy.params",
  "response-envelope": "copy.responseEnvelope",
  "http-skeleton": "copy.httpSkeleton",
  "text-digest": "copy.textDigest",
};

export function CopyExchangeButton({
  record,
  frames,
  rounds,
  roundIndex,
  primaryAction = "response",
}: {
  record: CallRecord;
  /** 当前轮帧；缺省用 record.frames（v0.5.0 兼容） */
  frames?: CallFrames | null;
  /** MRTR 全部轮次；用于「复制全部轮次」 */
  rounds?: CallRound[] | null;
  roundIndex?: number;
  primaryAction?: "request" | "response";
}) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [busy, setBusy] = useState<CopyAction | null>(null);
  const [copiedAction, setCopiedAction] = useState<CopyAction | null>(null);
  const [redact, setRedact] = useState(false);

  const activeFrames = frames ?? record.frames ?? null;
  const activeRounds = rounds ?? record.rounds?.rounds ?? null;
  const activeRoundIndex = Math.min(
    roundIndex ?? Math.max(0, (activeRounds?.length ?? 1) - 1),
    Math.max(0, (activeRounds?.length ?? 1) - 1),
  );
  const roundLabel =
    activeRounds && activeRounds.length > 0
      ? t("copy.round", {
          index: activeRoundIndex + 1,
          total: activeRounds.length,
        })
      : null;
  const finalRound =
    !activeRounds ||
    activeRounds.length === 0 ||
    activeRoundIndex >= activeRounds.length - 1;
  const serverInputs = record.rounds?.server_inputs ?? [];

  const groupRef = useRef<HTMLSpanElement | null>(null);
  const caretRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const fullResultRef = useRef<{ id: string; value: unknown } | null>(null);
  const timerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  const sensitiveFields = useMemo(
    () => findSensitiveFields(record.params),
    [record.params],
  );
  const sensitiveKeys = useMemo(
    () => [...new Set(sensitiveFields.map((hit) => hit.key))].slice(0, 3),
    [sensitiveFields],
  );
  const roundPrefix = roundLabel
    ? t("copy.roundPrefix", { label: roundLabel })
    : "";
  const frameNote = activeFrames?.truncated
    ? t("copy.frameTruncated", { prefix: roundPrefix })
    : activeFrames?.request || activeFrames?.response
      ? t("copy.frameOriginal", { prefix: roundPrefix })
      : t("copy.frameRebuilt", { prefix: roundPrefix });

  const hasResponse = finalRound
    ? record.truncated ||
      (record.result !== null && record.result !== undefined) ||
      Boolean(record.error) ||
      Boolean(activeFrames?.response)
    : Boolean(activeFrames?.response);
  const hasRpcResponse =
    record.method !== "probe" &&
    (finalRound
      ? record.truncated ||
        (record.result !== null && record.result !== undefined) ||
        record.error?.kind === "rpc_error" ||
        Boolean(activeFrames?.response)
      : Boolean(activeFrames?.response));

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (
        groupRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onResize = () => setOpen(false);
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (
        menuRef.current?.contains(target) ||
        groupRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      caretRef.current?.focus();
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("scroll", onScroll, true);
    document.addEventListener("focusin", onFocusIn, true);
    window.addEventListener("resize", onResize);
    document.addEventListener("keydown", onKeyDown);
    menuRef.current?.focus({ preventScroll: true });

    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("focusin", onFocusIn, true);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  function openMenu() {
    const group = groupRef.current;
    if (!group) return;
    const rect = group.getBoundingClientRect();
    const width = Math.min(MENU_WIDTH, window.innerWidth - 16);
    const left = Math.max(
      8,
      Math.min(rect.right - width, window.innerWidth - width - 8),
    );
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const openUp = spaceBelow < 300 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(
      120,
      Math.min(360, openUp ? spaceAbove : spaceBelow),
    );
    setPlacement({
      left,
      width,
      maxHeight,
      ...(openUp
        ? { bottom: window.innerHeight - rect.top + 6 }
        : { top: rect.bottom + 6 }),
    });
    setOpen(true);
  }

  function closeMenu(focusCaret: boolean) {
    setOpen(false);
    if (focusCaret) caretRef.current?.focus();
  }

  async function resolveFullResult(): Promise<
    { canceled: true } | { canceled: false; value: unknown | undefined }
  > {
    if (!record.truncated) return { canceled: false, value: undefined };
    if (fullResultRef.current?.id === record.id) {
      return { canceled: false, value: fullResultRef.current.value };
    }
    if (!(await confirmLargeResultRead(record))) {
      return { canceled: true };
    }
    const text = await readFullResult(record.id);
    let value: unknown = text;
    try {
      value = JSON.parse(text) as unknown;
    } catch {
      // 完整结果文件理论上一定是合法 JSON；保留原文兜底
    }
    fullResultRef.current = { id: record.id, value };
    return { canceled: false, value };
  }

  async function copy(action: CopyAction) {
    if (busy !== null) return;
    setOpen(false);
    setBusy(action);
    try {
      const needsFull =
        finalRound &&
        (action === "response" ||
          action === "response-envelope" ||
          action === "pair-markdown" ||
          action === "pair-json" ||
          action === "text-digest");
      let fullResult: unknown | undefined;
      if (needsFull) {
        const resolved = await resolveFullResult();
        if (resolved.canceled) return;
        fullResult = resolved.value;
      }

      let text: string | null = null;
      switch (action) {
        case "request":
          text = buildRequestText(record, activeFrames, redact);
          break;
        case "response":
          text = finalRound
            ? buildResponseBodyText(record, fullResult, redact)
            : buildRawResponseBodyText(activeFrames, redact);
          break;
        case "response-envelope":
          text = buildResponseEnvelopeText(
            record,
            finalRound ? fullResult : undefined,
            activeFrames,
            redact,
          );
          break;
        case "params":
          text = buildRequestParamsText(record, redact);
          break;
        case "pair-markdown":
          text = buildPairMarkdown(record, fullResult, activeFrames, redact);
          break;
        case "pair-json":
          text = buildPairJson(record, fullResult, activeFrames, redact);
          break;
        case "all-rounds":
          text = buildAllRoundsText(record, activeRounds, redact);
          break;
        case "server-inputs":
          text = buildServerInputsText(serverInputs, redact);
          break;
        case "text-digest":
          text = buildTextDigest(record, fullResult, redact);
          break;
        case "http-skeleton": {
          const server = await getServer(record.server_id);
          const requestText = buildRequestText(record, activeFrames, true);
          text = requestText
            ? buildHttpSkeleton(server, requestText, record.protocol_version)
            : null;
          break;
        }
      }

      if (!text) {
        toast.error(translate("copy.empty"), {
          message:
            action === "response-envelope"
              ? translate("copy.noRpcResponse")
              : action === "http-skeleton"
                ? translate("copy.skeletonOnly")
                : action === "text-digest"
                  ? translate("copy.noTextDigest")
                  : translate("copy.noRequestResponse"),
        });
        return;
      }

      await writeClipboardText(text);
      setCopiedAction(action);
      if (action !== "response") {
        toast.success(translate("copy.copied"), {
          message: translate(ACTION_KEY[action]),
        });
      }
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => setCopiedAction(null), 1400);
    } catch (error) {
      const isReadFailure =
        action === "response" ||
        action === "response-envelope" ||
        action === "pair-markdown" ||
        action === "pair-json";
      const info = toErrorInfo(error);
      const title =
        action === "http-skeleton"
          ? translate("copy.skeletonFailed")
          : isReadFailure
            ? translate("copy.readFailed")
            : translate("copy.copyFailed");
      toast.error(title, {
        message: info.message,
        detail: info.kind ? info : undefined,
        action: {
          label: translate("copy.retry"),
          run: () => {
            if (!mountedRef.current) return;
            void copy(action);
          },
        },
      });
    } finally {
      setBusy(null);
    }
  }

  const entries: MenuEntry[] = [
    {
      action: "request",
      label: t("copy.copyRequest"),
      hint:
        record.method === "probe"
          ? t("copy.probeNoRequest")
          : t("copy.fullRequest"),
      disabled: record.method === "probe",
    },
    {
      action: "response",
      label: t("copy.copyResponse"),
      hint: finalRound
        ? hasResponse
          ? record.truncated
            ? t("copy.fullResultApprox", {
                size: formatBytes(record.size_bytes),
              })
            : t("copy.responseHint")
          : t("copy.noResponse")
        : t("copy.waitingRound"),
      disabled: !hasResponse,
    },
    {
      action: "pair-markdown",
      label: t("copy.copyPair"),
      hint: finalRound ? t("copy.pairHint") : t("copy.lastRoundOnly"),
      disabled: !finalRound,
    },
    {
      action: "pair-json",
      label: t("copy.copyPairJson"),
      hint: finalRound ? t("copy.pairJsonHint") : t("copy.lastRoundOnlyShort"),
      disabled: !finalRound,
    },
    ...(activeRounds && activeRounds.length > 1
      ? [
          {
            action: "all-rounds" as const,
            label: t("copy.copyAllRounds"),
            hint: t("copy.allRoundsHint", { count: activeRounds.length }),
            disabled: false,
          },
        ]
      : []),
    ...(serverInputs.length > 0
      ? [
          {
            action: "server-inputs" as const,
            label: t("copy.copyServerInputs"),
            hint: t("copy.serverInputsHint", {
              count: serverInputs.length,
            }),
            disabled: false,
          },
        ]
      : []),
    {
      action: "params",
      label: t("copy.copyParams"),
      hint:
        record.method === "probe"
          ? t("copy.probeNoParams")
          : t("copy.paramsOnly"),
      disabled: record.method === "probe",
      separator: true,
    },
    {
      action: "response-envelope",
      label: t("copy.copyEnvelope"),
      hint: hasRpcResponse
        ? t("copy.envelopeHint")
        : t("copy.envelopeUnavailable"),
      disabled: !hasRpcResponse,
    },
    {
      action: "http-skeleton",
      label: t("copy.copySkeleton"),
      hint:
        record.transport === "streamable_http"
          ? t("copy.skeletonHint")
          : t("copy.skeletonHttpOnly"),
      disabled:
        record.transport !== "streamable_http" ||
        record.method === "probe" ||
        record.error?.kind === "validation",
      separator: true,
    },
    {
      action: "text-digest",
      label: t("copy.copyText"),
      hint: finalRound ? t("copy.textHint") : t("copy.textWaiting"),
      disabled: !finalRound || (record.result === null && !record.truncated),
    },
  ];

  const readingFull =
    busy !== null &&
    finalRound &&
    record.truncated &&
    (busy === "response" ||
      busy === "response-envelope" ||
      busy === "pair-markdown" ||
      busy === "pair-json" ||
      busy === "text-digest");
  const primaryAvailable =
    primaryAction === "request" ? record.method !== "probe" : hasResponse;
  const primaryLabel =
    primaryAction === "request"
      ? t("copy.copyRequest")
      : t("copy.copyResponse");
  const mainLabel =
    busy !== null
      ? readingFull
        ? t("copy.reading")
        : t("copy.copying")
      : copiedAction === primaryAction
        ? t("copy.copied")
        : primaryLabel;

  function handleMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    event.preventDefault();
    const nodes = menuRef.current?.querySelectorAll<HTMLButtonElement>(
      '[role="menuitem"]:not(:disabled), [role="menuitemcheckbox"]:not(:disabled)',
    );
    if (!nodes || nodes.length === 0) return;
    const items = Array.from(nodes);
    const active = document.activeElement;
    const current =
      active instanceof HTMLButtonElement ? items.indexOf(active) : -1;
    let next = 0;
    if (event.key === "ArrowDown") {
      next = current < 0 ? 0 : (current + 1) % items.length;
    } else if (event.key === "ArrowUp") {
      next = current <= 0 ? items.length - 1 : current - 1;
    } else if (event.key === "End") {
      next = items.length - 1;
    }
    items[next]?.focus();
  }

  return (
    <span ref={groupRef} className="inline-flex shrink-0">
      <button
        type="button"
        className="whitespace-nowrap rounded-l border border-slate-200 px-2 py-0.5 text-[11px] text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
        disabled={busy !== null || !primaryAvailable}
        title={
          primaryAction === "request"
            ? record.method === "probe"
              ? t("copy.probeNoRequest")
              : t("copy.requestJsonRpc")
            : hasResponse
              ? record.truncated
                ? t("copy.responseFull", {
                    size: formatBytes(record.size_bytes),
                  })
                : t("copy.responseHintLong")
              : t("copy.noResponse")
        }
        onClick={() => void copy(primaryAction)}
      >
        {mainLabel}
      </button>
      <button
        ref={caretRef}
        type="button"
        className="rounded-r border border-l-0 border-slate-200 px-1.5 py-0.5 text-[11px] text-slate-500 hover:bg-slate-50 disabled:opacity-40"
        aria-label={t("copy.moreOptions")}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t("copy.moreOptions")}
        disabled={busy !== null}
        onClick={() => {
          if (open) closeMenu(true);
          else openMenu();
        }}
      >
        ▾
      </button>

      {open && placement
        ? createPortal(
            <div
              ref={menuRef}
              role="menu"
              aria-label={t("copy.menuAria")}
              aria-orientation="vertical"
              tabIndex={-1}
              className="fixed z-50 overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 text-xs shadow-xl outline-none"
              style={{
                left: placement.left,
                width: placement.width,
                maxHeight: placement.maxHeight,
                top: placement.top,
                bottom: placement.bottom,
              }}
              onKeyDown={handleMenuKeyDown}
            >
              <div className="px-3 py-1 text-[10px] font-medium text-slate-400">
                {t("copy.menuAria")}
              </div>
              <div className="border-y border-slate-100">
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={redact}
                  aria-label={t("copy.redactAria")}
                  title={t("copy.redactHint")}
                  className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-slate-50"
                  onClick={() => setRedact((value) => !value)}
                >
                  <span
                    className={`mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border text-[9px] ${
                      redact
                        ? "border-slate-700 bg-slate-700 text-white"
                        : "border-slate-300 text-transparent"
                    }`}
                    aria-hidden="true"
                  >
                    ✓
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-slate-700">
                      {t("copy.redactLabel")}
                    </span>
                    <span className="block text-[10px] text-slate-400">
                      {t("copy.redactNote")}
                    </span>
                  </span>
                </button>
              </div>
              {entries.map((entry) => (
                <div key={entry.action} role="none">
                  {entry.separator ? (
                    <div className="my-1 border-t border-slate-100" />
                  ) : null}
                  <button
                    type="button"
                    role="menuitem"
                    aria-label={entry.label}
                    disabled={entry.disabled || busy !== null}
                    title={entry.hint}
                    className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                    onClick={() => void copy(entry.action)}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-slate-700">
                        {entry.label}
                      </span>
                      <span className="block text-[10px] text-slate-400">
                        {entry.hint}
                      </span>
                    </span>
                  </button>
                </div>
              ))}
              <div className="mt-1 space-y-0.5 border-t border-slate-100 px-3 py-1.5 text-[10px] leading-4">
                <div className="text-slate-400">{frameNote}</div>
                {redact ? (
                  <div className="text-emerald-600">
                    {t("copy.redactedOn")}
                  </div>
                ) : sensitiveFields.length > 0 ? (
                  <div className="text-amber-600">
                    {t("copy.sensitiveParams", {
                      count: sensitiveFields.length,
                      keys: sensitiveKeys.join(t("common.listSeparator")),
                      more:
                        sensitiveFields.length > sensitiveKeys.length
                          ? t("copy.sensitiveMore")
                          : "",
                    })}
                  </div>
                ) : (
                  <div className="text-slate-400">
                    {t("copy.sensitiveCheck")}
                  </div>
                )}
              </div>
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}
