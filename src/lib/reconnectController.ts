/**
 * 重连控制器（v0.8.9）
 *
 * 状态机要点：
 * - 每服务器单飞（同一时刻一个连接/重连 Promise）；
 * - 条目快照不可变，供 useSyncExternalStore 订阅；
 * - `auto` 会话可跨设置暂停保留；`suppressed` 仅由非可重试失败/cancelAuto 设置，
 *   仅 ready 的成功结算或 reset 清除；`autoEnabled=false` 只暂停不设 suppressed；
 * - 唯一调度入口 scheduleNext（sync 建立会话、失败处理器继续退避）；
 * - clearWaitTimer 同步清 timer 与 nextRetryAt 并递增 waitToken；
 * - 操作结算校验 sessionToken/waitToken，过期结果不得清除 suppressed/重启调度。
 */

import { toErrorInfo, type ErrorInfo } from "./errors";
import { isRetryableConnectionErrorKind } from "./connection";
import type { ConnectionState, ServerSummary } from "../types/models";

export interface ReconnectEntry {
  pending: boolean;
  kind: "connect" | "reconnect" | null;
  /** 已安排的自动重连次数（下一次/当前尝试序号） */
  attempts: number;
  /** 已安排的下一次自动重试时间戳 */
  nextRetryAt: number | null;
  /** 自动会话是否存在（可跨设置暂停保留） */
  auto: boolean;
  /** 禁止由旧快照/非可重试错误重启自动会话 */
  suppressed: boolean;
  lastError: ErrorInfo | null;
}

export const EMPTY_RECONNECT_ENTRY: ReconnectEntry = Object.freeze({
  pending: false,
  kind: null,
  attempts: 0,
  nextRetryAt: null,
  auto: false,
  suppressed: false,
  lastError: null,
});

export interface ReconnectControllerDeps {
  connect(id: string): Promise<ConnectionState>;
  reconnect(id: string): Promise<ConnectionState>;
  now(): number;
  random(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** 可选：操作 settled 后失效查询（由 Provider 注入当前客户端） */
  invalidate?(serverId: string, source: "manual" | "auto"): void;
  /** 测试可注入错误转换（默认 toErrorInfo） */
  describeError?(error: unknown): ErrorInfo;
}

export interface ReconnectController {
  getEntry(serverId: string): ReconnectEntry;
  subscribe(listener: () => void): () => void;
  connectNow(serverId: string): Promise<ConnectionState>;
  reconnectNow(serverId: string): Promise<ConnectionState>;
  cancelAuto(serverId: string): void;
  forget(serverId: string): void;
  setAutoEnabled(enabled: boolean): void;
  isAutoEnabled(): boolean;
  sync(servers: ServerSummary[]): void;
  reset(): void;
}

const BACKOFF_BASE_MS = [500, 1000, 2000, 4000, 8000, 15000, 30000];
export const MAX_BACKOFF_MS = 30000;

/** 指数退避 + ±20% 抖动（封顶 30000ms）；attempt 从 1 开始 */
export function backoffDelay(
  attempt: number,
  random: () => number,
): number {
  const index = Math.max(0, attempt - 1);
  const base = BACKOFF_BASE_MS[Math.min(index, BACKOFF_BASE_MS.length - 1)];
  const factor = 0.8 + random() * 0.4;
  return Math.min(MAX_BACKOFF_MS, Math.round(base * factor));
}

interface MutableEntry {
  entry: ReconnectEntry;
  enabled: boolean;
  timer: unknown | null;
  waitToken: number;
  sessionToken: number;
}

export function createReconnectController(
  deps: ReconnectControllerDeps,
): ReconnectController {
  const entries = new Map<string, MutableEntry>();
  const inflight = new Map<string, Promise<ConnectionState>>();
  const listeners = new Set<() => void>();
  let autoEnabled = false;
  let resetCounter = 0;

  const describe = deps.describeError ?? toErrorInfo;

  const notify = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  const getEntry = (serverId: string): ReconnectEntry =>
    entries.get(serverId)?.entry ?? EMPTY_RECONNECT_ENTRY;

  const patchEntry = (serverId: string, patch: Partial<ReconnectEntry>) => {
    const existing = entries.get(serverId);
    if (!existing) return;
    existing.entry = { ...existing.entry, ...patch };
    notify();
  };

  const ensureEntry = (serverId: string): MutableEntry => {
    let existing = entries.get(serverId);
    if (!existing) {
      existing = {
        entry: EMPTY_RECONNECT_ENTRY,
        enabled: true,
        timer: null,
        waitToken: 0,
        sessionToken: 0,
      };
      entries.set(serverId, existing);
    }
    return existing;
  };

  /** 统一等待清理：清 timer、置 nextRetryAt=null、递增 waitToken */
  const clearWaitTimer = (serverId: string) => {
    const existing = entries.get(serverId);
    if (!existing) return;
    if (existing.timer !== null) {
      deps.clearTimeout(existing.timer);
      existing.timer = null;
    }
    existing.waitToken += 1;
    if (existing.entry.nextRetryAt !== null) {
      existing.entry = { ...existing.entry, nextRetryAt: null };
      notify();
    }
  };

  /** 暂停自动调度（清等待/attempts，保留 auto 与 suppressed，不设 suppressed） */
  const pauseAuto = (serverId: string) => {
    const existing = entries.get(serverId);
    if (!existing) return;
    clearWaitTimer(serverId);
    if (
      existing.entry.attempts !== 0 ||
      existing.entry.nextRetryAt !== null
    ) {
      existing.entry = {
        ...existing.entry,
        attempts: 0,
        nextRetryAt: null,
      };
      notify();
    }
  };

  /** 非可重试/用户取消：阻断自动会话，直到 ready 成功结算或 reset */
  const endAutoBlocked = (serverId: string) => {
    const existing = entries.get(serverId);
    if (!existing) return;
    clearWaitTimer(serverId);
    existing.sessionToken += 1;
    existing.entry = {
      ...existing.entry,
      auto: false,
      attempts: 0,
      nextRetryAt: null,
      suppressed: true,
    };
    notify();
  };

  const scheduleNext = (serverId: string, expectedSession?: number) => {
    const existing = entries.get(serverId);
    if (!existing) return;
    if (
      !autoEnabled ||
      !existing.enabled ||
      !existing.entry.auto ||
      existing.entry.suppressed ||
      existing.entry.pending ||
      existing.timer !== null ||
      existing.entry.nextRetryAt !== null
    ) {
      return;
    }
    if (
      expectedSession !== undefined &&
      existing.sessionToken !== expectedSession
    ) {
      return;
    }
    const attempt = existing.entry.attempts + 1;
    const delay = backoffDelay(attempt, deps.random);
    existing.waitToken += 1;
    const waitToken = existing.waitToken;
    const sessionToken = existing.sessionToken;
    existing.entry = {
      ...existing.entry,
      attempts: attempt,
      nextRetryAt: deps.now() + delay,
    };
    notify();
    existing.timer = deps.setTimeout(() => {
      const current = entries.get(serverId);
      if (!current) return;
      if (
        current.waitToken !== waitToken ||
        current.sessionToken !== sessionToken
      ) {
        return;
      }
      current.timer = null;
      if (current.entry.nextRetryAt !== null) {
        current.entry = { ...current.entry, nextRetryAt: null };
        notify();
      }
      if (
        !autoEnabled ||
        !current.enabled ||
        !current.entry.auto ||
        current.entry.suppressed ||
        current.entry.pending
      ) {
        return;
      }
      void runOperation(serverId, "reconnect", "auto").catch(() => {});
    }, delay);
  };

  const finishSuccess = (
    serverId: string,
    mutable: MutableEntry,
    opSession: number,
    resetAtStart: number,
    source: "manual" | "auto",
  ) => {
    if (resetAtStart !== resetCounter) return;
    const current = entries.get(serverId);
    if (!current) return;
    if (current !== mutable || current.sessionToken !== opSession) {
      // 在途期间被 cancelAuto/endAutoBlocked/调度代际变化：只清 pending，不清 suppressed
      patchEntry(serverId, { pending: false, kind: null });
      deps.invalidate?.(serverId, source);
      return;
    }
    clearWaitTimer(serverId);
    current.entry = {
      ...current.entry,
      pending: false,
      kind: null,
      attempts: 0,
      nextRetryAt: null,
      auto: false,
      suppressed: false,
      lastError: null,
    };
    notify();
    deps.invalidate?.(serverId, source);
  };

  const finishFailure = (
    serverId: string,
    mutable: MutableEntry,
    opSession: number,
    resetAtStart: number,
    source: "manual" | "auto",
    error: unknown,
  ) => {
    const info = describe(error);
    if (resetAtStart !== resetCounter) return;
    const current = entries.get(serverId);
    if (!current) return;
    if (current !== mutable || current.sessionToken !== opSession) {
      patchEntry(serverId, {
        pending: false,
        kind: null,
        lastError: info,
      });
      deps.invalidate?.(serverId, source);
      return;
    }
    const retryable = isRetryableConnectionErrorKind(info.kind);
    const wasAutoSession = current.entry.auto;
    patchEntry(serverId, {
      pending: false,
      kind: null,
      lastError: info,
    });
    if (wasAutoSession && !current.entry.suppressed) {
      if (retryable && autoEnabled && current.enabled) {
        scheduleNext(serverId, current.sessionToken);
      } else if (retryable) {
        pauseAuto(serverId);
      } else {
        endAutoBlocked(serverId);
      }
    }
    deps.invalidate?.(serverId, source);
  };

  const runOperation = (
    serverId: string,
    kind: "connect" | "reconnect",
    source: "manual" | "auto",
  ): Promise<ConnectionState> => {
    const existingPromise = inflight.get(serverId);
    if (existingPromise) return existingPromise;
    const mutable = ensureEntry(serverId);
    const resetAtStart = resetCounter;
    const opSession = mutable.sessionToken;
    clearWaitTimer(serverId);
    patchEntry(serverId, { pending: true, kind });

    const operation = (async () => {
      try {
        const state =
          kind === "connect"
            ? await deps.connect(serverId)
            : await deps.reconnect(serverId);
        finishSuccess(serverId, mutable, opSession, resetAtStart, source);
        return state;
      } catch (error) {
        finishFailure(
          serverId,
          mutable,
          opSession,
          resetAtStart,
          source,
          error,
        );
        throw error;
      } finally {
        inflight.delete(serverId);
      }
    })();

    inflight.set(serverId, operation);
    return operation;
  };

  const connectNow = (serverId: string) =>
    runOperation(serverId, "connect", "manual");

  const reconnectNow = (serverId: string) =>
    runOperation(serverId, "reconnect", "manual");

  const cancelAuto = (serverId: string) => {
    const existing = entries.get(serverId);
    if (!existing) {
      const created = ensureEntry(serverId);
      created.entry = { ...EMPTY_RECONNECT_ENTRY, suppressed: true };
      notify();
      return;
    }
    clearWaitTimer(serverId);
    existing.sessionToken += 1;
    existing.entry = {
      ...existing.entry,
      attempts: 0,
      nextRetryAt: null,
      auto: false,
      suppressed: true,
    };
    notify();
  };

  const forget = (serverId: string) => {
    const existing = entries.get(serverId);
    if (existing?.timer !== null && existing?.timer !== undefined) {
      deps.clearTimeout(existing.timer);
    }
    const had = entries.delete(serverId);
    const pending = inflight.get(serverId);
    if (pending) {
      inflight.delete(serverId);
    }
    if (had || pending) notify();
  };

  const setAutoEnabled = (enabled: boolean) => {
    autoEnabled = enabled;
    if (!enabled) {
      for (const serverId of [...entries.keys()]) {
        pauseAuto(serverId);
      }
    }
  };

  const isAutoEnabled = () => autoEnabled;

  const sync = (servers: ServerSummary[]) => {
    const seen = new Set<string>();
    for (const server of servers) {
      seen.add(server.id);
      const mutable = ensureEntry(server.id);
      mutable.enabled = server.enabled;
      if (!server.enabled) {
        cancelAuto(server.id);
        continue;
      }
      const entry = mutable.entry;
      // pending 期间忽略状态变化（重连中 backend 会短暂 disconnected/connecting）
      if (entry.pending) continue;
      switch (server.state.state) {
        case "ready":
          clearWaitTimer(server.id);
          if (
            entry.auto ||
            entry.attempts !== 0 ||
            entry.nextRetryAt !== null ||
            entry.suppressed ||
            entry.lastError !== null
          ) {
            mutable.entry = {
              ...mutable.entry,
              attempts: 0,
              nextRetryAt: null,
              auto: false,
              suppressed: false,
              lastError: null,
            };
            notify();
          }
          break;
        case "disconnected":
          // 不清除 suppressed（防取消后旧 lost 快照复活会话）
          if (entry.auto) {
            // 自动会话存在时视为重连中的瞬态
            break;
          }
          if (
            entry.attempts !== 0 ||
            entry.nextRetryAt !== null ||
            entry.lastError !== null
          ) {
            clearWaitTimer(server.id);
            patchEntry(server.id, {
              attempts: 0,
              nextRetryAt: null,
              lastError: null,
            });
          }
          break;
        case "connecting":
          break;
        case "lost":
        case "degraded":
          if (entry.suppressed) {
            clearWaitTimer(server.id);
            break;
          }
          if (!autoEnabled) {
            pauseAuto(server.id);
            break;
          }
          if (!entry.auto) {
            patchEntry(server.id, {
              auto: true,
              attempts: 0,
              nextRetryAt: null,
            });
          }
          scheduleNext(server.id);
          break;
        case "error": {
          const kind =
            server.state.state === "error" ? server.state.error.kind : null;
          if (!isRetryableConnectionErrorKind(kind)) {
            endAutoBlocked(server.id);
            break;
          }
          if (!autoEnabled) {
            pauseAuto(server.id);
            break;
          }
          if (entry.auto && !entry.suppressed) {
            scheduleNext(server.id);
          }
          break;
        }
        default:
          break;
      }
    }
    for (const serverId of [...entries.keys()]) {
      if (!seen.has(serverId)) {
        forget(serverId);
      }
    }
  };

  const reset = () => {
    resetCounter += 1;
    for (const existing of entries.values()) {
      if (existing.timer !== null) {
        deps.clearTimeout(existing.timer);
      }
    }
    entries.clear();
    inflight.clear();
    autoEnabled = false;
    notify();
  };

  return {
    getEntry,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    connectNow,
    reconnectNow,
    cancelAuto,
    forget,
    setAutoEnabled,
    isAutoEnabled,
    sync,
    reset,
  };
}
