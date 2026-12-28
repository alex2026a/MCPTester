/**
 * 重连控制器单例（v0.8.9）
 *
 * - 注入真实 API 与定时器；
 * - queryClient 失效由 ConnectionAutoReconnect 通过 setReconnectInvalidate 注册，
 *   不直接引用模块级全局 queryClient；
 * - 测试通过 src/test/setup.ts 的 beforeEach 调用 reset() 隔离。
 */

import { useSyncExternalStore } from "react";
import { connectServer, reconnectServer } from "../api/servers";
import {
  createReconnectController,
  type ReconnectEntry,
} from "../lib/reconnectController";

let invalidateFn: ((serverId: string) => void) | null = null;

/** 注册/注销当前 Provider 的查询失效器（由 ConnectionAutoReconnect 调用） */
export function setReconnectInvalidate(
  fn: ((serverId: string) => void) | null,
) {
  invalidateFn = fn;
}

export const reconnectController = createReconnectController({
  connect: (id) => connectServer(id),
  reconnect: (id) => reconnectServer(id),
  now: () => Date.now(),
  random: () => Math.random(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
  invalidate: (serverId) => {
    invalidateFn?.(serverId);
  },
});

export function useReconnectEntry(serverId?: string): ReconnectEntry {
  const id = serverId ?? "";
  return useSyncExternalStore(
    reconnectController.subscribe,
    () => reconnectController.getEntry(id),
    () => reconnectController.getEntry(id),
  );
}
