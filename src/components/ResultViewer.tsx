/**
 * 结果视图（v0.1.3）
 *
 * - 元信息条（状态 / 耗时 / 协议 / 传输 / 时间 / 大小）+ 调用记录复制菜单；
 * - 结构化错误单独展示（不再与报文重复）；
 * - MessageViewer 三页签（渲染 / 结构 / 原文）+ 截断结果出口。
 */

import { useCallback, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { CopyExchangeButton } from "./CopyExchangeButton";
import { MessageViewer } from "./json/MessageViewer";
import { formatBytes, formatDateTime } from "./json/format";
import { useT } from "../i18n";
import type { MessageKey } from "../i18n/types";
import { buildRequestEnvelope } from "../lib/exchange";
import { confirmLargeResultRead } from "../lib/largeResult";
import { getFullResultPath, readFullResult } from "../api/history";
import { toast } from "../stores/toast";
import type { CallFrames, CallRecord } from "../types/models";

type ResultTab = "response" | "request" | "input";

const STATUS_KEY: Record<string, MessageKey> = {
  ok: "result.ok",
  error: "result.error",
  canceled: "result.canceled",
};

export function ResultViewer({
  record,
  fill = false,
}: {
  record: CallRecord;
  /** 在 Explorer 分栏结果区铺满；History 保持默认 max-h-96 */
  fill?: boolean;
}) {
  // 记录切换时重置页签、完整结果弹窗与复制状态
  return <ResultViewerBody key={record.id} record={record} fill={fill} />;
}

function ResultViewerBody({
  record,
  fill,
}: {
  record: CallRecord;
  fill: boolean;
}) {
  const { t } = useT();
  const rounds = record.rounds?.rounds ?? null;
  const serverInputs = record.rounds?.server_inputs ?? [];
  const [activeTab, setActiveTab] = useState<ResultTab>("response");
  const [roundIndex, setRoundIndex] = useState(() =>
    rounds ? Math.max(0, rounds.length - 1) : 0,
  );
  const safeRoundIndex = rounds
    ? Math.min(roundIndex, Math.max(0, rounds.length - 1))
    : 0;
  const currentRound = rounds ? rounds[safeRoundIndex] : null;
  const isFinalRound = !rounds || safeRoundIndex >= rounds.length - 1;
  const currentFrames: CallFrames | null = currentRound
    ? {
        rpc_id: currentRound.rpc_id,
        request: currentRound.request,
        response: currentRound.response,
        truncated: currentRound.truncated,
      }
    : (record.frames ?? null);
  const requestEnvelope = buildRequestEnvelope(record, currentFrames);
  const requestAvailable = requestEnvelope !== null;
  const tab: ResultTab =
    activeTab === "request" && requestAvailable
      ? "request"
      : activeTab === "input" && serverInputs.length > 0
        ? "input"
        : "response";
  const frameCount =
    Number(Boolean(currentFrames?.request)) +
    Number(Boolean(currentFrames?.response));
  const frameBadge =
    frameCount === 2 && !currentFrames?.truncated
      ? { text: t("result.frameOriginal"), className: "text-emerald-600" }
      : frameCount > 0 || currentFrames?.truncated
        ? { text: t("result.framePartial"), className: "text-amber-600" }
        : { text: t("result.frameRebuilt"), className: "text-slate-400" };
  const isError = record.status === "error";
  const transportClosed =
    record.error?.kind === "transport_closed" ? record.error : null;
  const errorMessage = transportClosed
    ? transportClosed.reason
      ? t("result.transportClosedWithReason", {
          reason: transportClosed.reason,
        })
      : t("result.transportClosed")
    : (record.error?.message ?? t("result.errorFallback"));
  const statusKey = STATUS_KEY[record.status];
  const status = {
    text: statusKey ? t(statusKey) : record.status,
    className:
      record.status === "ok"
        ? "text-emerald-600"
        : record.status === "error"
          ? "text-red-600"
          : "text-slate-500",
  };
  const [fullText, setFullText] = useState<string | null>(null);
  const [loadingFull, setLoadingFull] = useState(false);
  const [showRawResponse, setShowRawResponse] = useState(false);

  const openFull = useCallback(() => {
    void (async () => {
      if (!(await confirmLargeResultRead(record))) return;
      setLoadingFull(true);
      try {
        setFullText(await readFullResult(record.id));
      } catch (error) {
        toast.fromError(error, t("result.readFullFailed"));
      } finally {
        setLoadingFull(false);
      }
    })();
  }, [record, t]);

  const reveal = useCallback(() => {
    void getFullResultPath(record.id)
      .then((path) => {
        if (!path) {
          toast.error(t("result.fullNotFound"), {
            message: t("result.fullNotFoundDescription"),
          });
          return;
        }
        return revealItemInDir(path);
      })
      .catch((error) => toast.fromError(error, t("result.openFolderFailed")));
  }, [record.id, t]);

  const hasResult = record.result !== null && record.result !== undefined;

  return (
    <div
      className={
        fill
          ? "flex h-full min-h-0 flex-col p-2 text-sm"
          : `rounded-lg border p-3 text-sm ${
              isError ? "border-red-200 bg-red-50" : "border-slate-200 bg-white"
            }`
      }
    >
      <div
        className={`mb-2 flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500 ${
          fill ? "px-1" : ""
        }`}
      >
        <span className={status.className}>{status.text}</span>
        <span className="text-slate-300">·</span>
        <span>{t("result.duration", { ms: record.duration_ms })}</span>
        <span className="text-slate-300">·</span>
        <span>
          {record.protocol_version || t("result.unknownProtocol")}
        </span>
        <span className="text-slate-300">·</span>
        <span>{record.transport}</span>
        <span className="text-slate-300">·</span>
        <span>{formatDateTime(record.created_at)}</span>
        <span className="ml-auto flex items-center gap-1.5">
          <CopyExchangeButton
            key={record.id}
            record={record}
            frames={currentFrames}
            rounds={rounds}
            roundIndex={safeRoundIndex}
            primaryAction={tab === "request" ? "request" : "response"}
          />
          {record.truncated ? (
            <span className="rounded bg-amber-100 px-1 py-0.5 text-[10px] text-amber-700">
              {t("result.truncated")}
            </span>
          ) : null}
          <span>{formatBytes(record.size_bytes)}</span>
        </span>
      </div>

      <div
        className={`mb-2 flex shrink-0 flex-wrap items-center gap-1 text-[11px] ${
          fill ? "px-1" : ""
        }`}
      >
        <button
          type="button"
          className={`rounded px-2 py-0.5 ${
            tab === "response"
              ? "bg-slate-800 text-white"
              : "border border-slate-200 text-slate-600 hover:bg-slate-50"
          }`}
          aria-pressed={tab === "response"}
          onClick={() => setActiveTab("response")}
        >
          {t("result.response")}
        </button>
        <button
          type="button"
          className={`rounded px-2 py-0.5 disabled:cursor-not-allowed disabled:opacity-40 ${
            tab === "request"
              ? "bg-slate-800 text-white"
              : "border border-slate-200 text-slate-600 hover:bg-slate-50"
          }`}
          aria-pressed={tab === "request"}
          disabled={!requestAvailable}
          title={
            requestAvailable
              ? t("result.requestAvailableHint")
              : t("result.probeNoRequest")
          }
          onClick={() => setActiveTab("request")}
        >
          {t("result.request")}
        </button>
        {serverInputs.length > 0 ? (
          <button
            type="button"
            className={`rounded px-2 py-0.5 ${
              tab === "input"
                ? "bg-slate-800 text-white"
                : "border border-slate-200 text-slate-600 hover:bg-slate-50"
            }`}
            aria-pressed={tab === "input"}
            onClick={() => setActiveTab("input")}
          >
            {t("result.input", { count: serverInputs.length })}
          </button>
        ) : null}
        {rounds && rounds.length > 1 ? (
          <label className="ml-1 flex items-center gap-1 text-[10px] text-slate-500">
            {t("result.rounds")}
            <select
              aria-label={t("result.rounds")}
              className="rounded border border-slate-200 bg-white px-1 py-0.5 text-[10px]"
              value={safeRoundIndex}
              onChange={(event) => {
                setRoundIndex(Number(event.target.value));
                setShowRawResponse(false);
              }}
            >
              {rounds.map((round, index) => (
                <option key={round.round} value={index}>
                  {t("result.round", { round: round.round })}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <span
          className={`ml-1 text-[10px] ${frameBadge.className}`}
          title={
            currentFrames?.truncated
              ? t("result.frameTooltipTruncated")
              : frameCount > 0
                ? t("result.frameTooltipOriginal")
                : t("result.frameTooltipRebuilt")
          }
        >
          {frameBadge.text}
        </span>
        {tab === "response" && currentFrames?.response ? (
          <button
            type="button"
            className="ml-auto rounded border border-slate-200 px-1.5 py-0.5 text-[10px] text-slate-600 hover:bg-slate-50"
            onClick={() => setShowRawResponse(true)}
          >
            {t("result.rawResponseFrame")}
          </button>
        ) : null}
      </div>

      {tab === "response" && isFinalRound && isError && record.error ? (
        <div className="mb-2 flex shrink-0 items-start gap-2 rounded border border-red-200 bg-white/70 p-2 text-xs text-red-700">
          {record.error.kind ? (
            <span className="shrink-0 rounded bg-red-100 px-1 py-0.5 font-mono text-[10px]">
              {record.error.kind}
            </span>
          ) : null}
          <div className="min-w-0 space-y-1">
            <p className="break-all">{errorMessage}</p>
            {record.error.required_scope ? (
              <p className="text-amber-700">
                {t("result.missingScope", {
                  scope: record.error.required_scope,
                })}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      {tab === "response" && isFinalRound && record.truncated ? (
        <div className="mb-2 flex shrink-0 flex-wrap items-center gap-2 rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-700">
          <span>{t("result.truncatedNotice")}</span>
          <button
            type="button"
            className="rounded border border-amber-300 bg-white px-1.5 py-0.5 hover:bg-amber-100 disabled:opacity-50"
            disabled={loadingFull}
            onClick={openFull}
          >
            {loadingFull ? t("result.reading") : t("result.openFull")}
          </button>
          <button
            type="button"
            className="rounded border border-amber-300 bg-white px-1.5 py-0.5 hover:bg-amber-100"
            onClick={reveal}
          >
            {t("result.revealInFolder")}
          </button>
        </div>
      ) : null}

      {tab === "response" && !isFinalRound ? (
        <div className="mb-2 shrink-0 rounded border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] text-sky-700">
          {t("result.waitingRound", {
            round: rounds?.[rounds.length - 1]?.round ?? "?",
          })}
        </div>
      ) : null}

      <div
        className={tab === "response" && fill ? "min-h-0 flex-1" : undefined}
        hidden={tab !== "response"}
      >
        {isFinalRound ? (
          hasResult ? (
            <MessageViewer
              key={`${record.id}:response`}
              value={record.result}
              method={record.method}
              sizeBytes={record.size_bytes}
              truncated={record.truncated}
              onOpenFullResult={record.truncated ? openFull : undefined}
              onRevealFullResult={record.truncated ? reveal : undefined}
              showCopy={false}
              fill={fill}
              contentClassName={fill ? undefined : "max-h-96 overflow-auto"}
            />
          ) : record.status === "canceled" ? (
            <div className="text-xs text-slate-400">
              {t("result.canceledNoResult")}
            </div>
          ) : null
        ) : currentFrames?.response ? (
          <MessageViewer
            key={`${record.id}:round:${safeRoundIndex}:response`}
            value={currentFrames.response}
            tabs={["tree", "raw"]}
            showCopy={false}
            fill={fill}
            contentClassName={fill ? undefined : "max-h-96 overflow-auto"}
          />
        ) : (
          <div className="text-xs text-slate-400">
            {t("result.noRoundResponse")}
          </div>
        )}
      </div>

      <div
        className={tab === "request" && fill ? "min-h-0 flex-1" : undefined}
        hidden={tab !== "request"}
      >
        {requestEnvelope ? (
          <>
            {record.error?.kind === "validation" ? (
              <div className="mb-2 shrink-0 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-700">
                {t("result.validationNotSent")}
              </div>
            ) : null}
            <MessageViewer
              key={`${record.id}:request`}
              value={requestEnvelope}
              defaultTab="tree"
              tabs={["tree", "raw"]}
              showCopy={false}
              fill={fill}
              contentClassName={fill ? undefined : "max-h-96 overflow-auto"}
            />
          </>
        ) : (
          <div className="text-xs text-slate-400">
            {t("result.probeNoRequest")}
          </div>
        )}
      </div>

      <div
        className={tab === "input" && fill ? "min-h-0 flex-1 overflow-auto" : undefined}
        hidden={tab !== "input"}
      >
        {serverInputs.length > 0 ? (
          <div className="space-y-2">
            {serverInputs.map((input, index) => (
              <div
                key={`${record.id}:server-input:${index}`}
                className="rounded border border-slate-200 p-2"
              >
                <div className="mb-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                  <span>{t("result.legacyInput", { index: index + 1 })}</span>
                  <span className="text-slate-300">·</span>
                  <span>{input.kind}</span>
                  <span className="text-slate-300">·</span>
                  <span>{formatDateTime(input.at)}</span>
                  {input.truncated ? (
                    <span className="rounded bg-amber-100 px-1 py-0.5 text-[10px] text-amber-700">
                      {t("result.cropped")}
                    </span>
                  ) : null}
                </div>
                <MessageViewer
                  value={{ request: input.request, response: input.response }}
                  defaultTab="tree"
                  tabs={["tree", "raw"]}
                  showCopy={false}
                  contentClassName="max-h-60 overflow-auto"
                />
              </div>
            ))}
          </div>
        ) : (
          <div className="text-xs text-slate-400">{t("result.noInputs")}</div>
        )}
      </div>

      {fullText !== null ? (
        <FullResultDialog
          text={fullText}
          onClose={() => setFullText(null)}
          onReveal={reveal}
        />
      ) : null}

      {showRawResponse && currentFrames?.response ? (
        <RawFrameDialog
          value={currentFrames.response}
          onClose={() => setShowRawResponse(false)}
        />
      ) : null}
    </div>
  );
}

function RawFrameDialog({
  value,
  onClose,
}: {
  value: unknown;
  onClose: () => void;
}) {
  const { t } = useT();
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 p-6"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-[1000px] max-w-full flex-col rounded-lg bg-white p-3 shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-2 flex items-center gap-2">
          <h3 className="text-sm font-semibold text-slate-800">
            {t("result.rawFrameTitle")}
          </h3>
          <span className="text-[11px] text-slate-400">
            {t("result.rawFrameHint")}
          </span>
          <button
            type="button"
            className="ml-auto rounded bg-slate-800 px-2 py-1 text-[11px] text-white hover:bg-slate-700"
            onClick={onClose}
          >
            {t("result.close")}
          </button>
        </div>
        <div className="min-h-0 flex-1">
          <MessageViewer
            value={value}
            defaultTab="tree"
            tabs={["tree", "raw"]}
            contentClassName="max-h-[70vh] overflow-auto"
          />
        </div>
      </div>
    </div>
  );
}

function FullResultDialog({
  text,
  onClose,
  onReveal,
}: {
  text: string;
  onClose: () => void;
  onReveal: () => void;
}) {
  const { t, formatNumber } = useT();
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 p-6"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-[1000px] max-w-full flex-col rounded-lg bg-white p-3 shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-2 flex items-center gap-2">
          <h3 className="text-sm font-semibold text-slate-800">
            {t("result.fullResult")}
          </h3>
          <span className="text-[11px] text-slate-400">
            {formatBytes(new Blob([text]).size)} ·{" "}
            {t("result.charCount", { count: formatNumber(text.length) })}
          </span>
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              className="rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-50"
              onClick={onReveal}
            >
              {t("result.revealInFolder")}
            </button>
            <button
              type="button"
              className="rounded bg-slate-800 px-2 py-1 text-[11px] text-white hover:bg-slate-700"
              onClick={onClose}
            >
              {t("result.close")}
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1">
          <MessageViewer
            text={text}
            defaultTab="raw"
            tabs={["tree", "raw"]}
            contentClassName="max-h-[70vh] overflow-auto"
          />
        </div>
      </div>
    </div>
  );
}
