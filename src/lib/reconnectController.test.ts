import { afterEach, describe, expect, it, vi } from "vitest";
import {
  backoffDelay,
  createReconnectController,
  type ReconnectControllerDeps,
} from "./reconnectController";
import type {
  ConnectionState,
  ServerSummary,
} from "../types/models";

const lost: ConnectionState = {
  state: "lost",
  reason: "连接已关闭",
  can_reconnect: true,
};

const ready: ConnectionState = {
  state: "ready",
  handshake: {
    server_name: "mock",
    server_version: "1.0.0",
    protocol_version: "2026-07-28",
    lifecycle: "modern",
    capabilities: {},
    instructions: null,
  },
};

function server(
  id: string,
  state: ConnectionState,
  enabled = true,
): ServerSummary {
  return {
    id,
    name: id,
    transport: "stdio",
    enabled,
    tags: [],
    last_connected_at: null,
    state,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function controller(overrides: Partial<ReconnectControllerDeps> = {}) {
  const invalidate = vi.fn();
  const deps: ReconnectControllerDeps = {
    connect: vi.fn(async () => ready),
    reconnect: vi.fn(async () => ready),
    now: () => 1000,
    random: () => 0.5,
    setTimeout: vi.fn(),
    clearTimeout: vi.fn(),
    invalidate,
    ...overrides,
  };
  return { ctrl: createReconnectController(deps), deps, invalidate };
}

describe("reconnectController（v0.8.9 阶段 1）", () => {
  it("同一服务器重连单飞，pending 期间复用同一 Promise", async () => {
    const pending = deferred<ConnectionState>();
    const reconnect = vi.fn(() => pending.promise);
    const { ctrl, invalidate } = controller({ reconnect });

    const first = ctrl.reconnectNow("s1");
    const second = ctrl.reconnectNow("s1");
    expect(first).toBe(second);
    expect(reconnect).toHaveBeenCalledTimes(1);
    expect(ctrl.getEntry("s1")).toMatchObject({
      pending: true,
      kind: "reconnect",
    });

    pending.resolve(ready);
    await expect(first).resolves.toEqual(ready);
    expect(ctrl.getEntry("s1")).toMatchObject({
      pending: false,
      kind: null,
      lastError: null,
      suppressed: false,
    });
    expect(invalidate).toHaveBeenCalledWith("s1", "manual");
  });

  it("失败记录 ErrorInfo 并向调用方抛出", async () => {
    const reconnect = vi.fn(async () => {
      throw { kind: "transport_failed", message: "无法连接服务器" };
    });
    const { ctrl } = controller({ reconnect });

    await expect(ctrl.reconnectNow("s1")).rejects.toBeTruthy();
    const entry = ctrl.getEntry("s1");
    expect(entry.pending).toBe(false);
    expect(entry.lastError?.kind).toBe("transport_failed");
    expect(entry.lastError?.message).toContain("无法连接服务器");
  });

  it("connectNow 调用 connect API", async () => {
    const connect = vi.fn(async () => ({ state: "disconnected" }) as ConnectionState);
    const { ctrl } = controller({ connect });
    await ctrl.connectNow("s1");
    expect(connect).toHaveBeenCalledWith("s1");
    expect(ctrl.getEntry("s1").kind).toBeNull();
  });

  it("cancelAuto 设置 suppressed 并清空自动会话", () => {
    const { ctrl } = controller();
    ctrl.sync([server("s1", { state: "lost", reason: "断开", can_reconnect: true })]);
    ctrl.cancelAuto("s1");
    expect(ctrl.getEntry("s1")).toMatchObject({
      auto: false,
      suppressed: true,
      attempts: 0,
      nextRetryAt: null,
    });
  });

  it("sync ready 清除 suppressed/lastError；disconnected 不清 suppressed", async () => {
    const reconnect = vi.fn(async () => {
      throw { kind: "config", message: "配置错误" };
    });
    const { ctrl } = controller({ reconnect });
    await expect(ctrl.reconnectNow("s1")).rejects.toBeTruthy();
    expect(ctrl.getEntry("s1").lastError?.kind).toBe("config");

    ctrl.cancelAuto("s1");
    ctrl.sync([server("s1", { state: "disconnected" })]);
    expect(ctrl.getEntry("s1").suppressed).toBe(true);
    expect(ctrl.getEntry("s1").lastError).toBeNull();

    ctrl.sync([server("s1", ready)]);
    expect(ctrl.getEntry("s1")).toMatchObject({
      suppressed: false,
      lastError: null,
      attempts: 0,
      auto: false,
      nextRetryAt: null,
    });
  });

  it("sync 移除停用/消失服务器并清理条目", () => {
    const { ctrl } = controller();
    ctrl.sync([server("s1", { state: "lost", reason: "断开", can_reconnect: true })]);
    ctrl.sync([]);
    expect(ctrl.getEntry("s1").pending).toBe(false);
    ctrl.sync([server("s2", { state: "disconnected" }, false)]);
    expect(ctrl.getEntry("s2").suppressed).toBe(true);
  });

  it("forget 清理条目，进行中结果不再写回", async () => {
    const pending = deferred<ConnectionState>();
    const reconnect = vi.fn(() => pending.promise);
    const { ctrl } = controller({ reconnect });
    const p = ctrl.reconnectNow("s1");
    ctrl.forget("s1");
    expect(ctrl.getEntry("s1").pending).toBe(false);
    pending.resolve(ready);
    await p;
    expect(ctrl.getEntry("s1").pending).toBe(false);
  });

  it("reset 后旧在途结果不改写新状态", async () => {
    const pending = deferred<ConnectionState>();
    const reconnect = vi.fn(() => pending.promise);
    const { ctrl } = controller({ reconnect });
    const p = ctrl.reconnectNow("s1");
    ctrl.reset();
    expect(ctrl.getEntry("s1").pending).toBe(false);
    pending.resolve(ready);
    await p;
    expect(ctrl.getEntry("s1").pending).toBe(false);
  });

  it("setAutoEnabled(false) 保持 suppressed 不误设", () => {
    const { ctrl } = controller();
    ctrl.sync([server("s1", { state: "lost", reason: "断开", can_reconnect: true })]);
    ctrl.setAutoEnabled(false);
    expect(ctrl.isAutoEnabled()).toBe(false);
    expect(ctrl.getEntry("s1").suppressed).toBe(false);
  });
});

function autoController(options: {
  reconnect?: ReconnectControllerDeps["reconnect"];
  random?: () => number;
} = {}) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-15T00:00:00Z"));
  const invalidate = vi.fn();
  const reconnect =
    options.reconnect ?? vi.fn(async () => ready);
  const deps: ReconnectControllerDeps = {
    connect: vi.fn(async () => ready),
    reconnect,
    now: () => Date.now(),
    random: options.random ?? (() => 0.5),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    invalidate,
  };
  return { ctrl: createReconnectController(deps), deps, invalidate };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("reconnectController（v0.8.9 阶段 3 自动重连）", () => {
  it("backoffDelay 基础序列、抖动与封顶", () => {
    expect(backoffDelay(1, () => 0.5)).toBe(500);
    expect(backoffDelay(2, () => 0.5)).toBe(1000);
    expect(backoffDelay(7, () => 0.5)).toBe(30000);
    expect(backoffDelay(8, () => 0.5)).toBe(30000);
    expect(backoffDelay(1, () => 0)).toBe(400);
    expect(backoffDelay(1, () => 1)).toBe(600);
    expect(backoffDelay(7, () => 1)).toBe(30000);
    expect(backoffDelay(7, () => 0)).toBe(24000);
  });

  it("lost + 自动开启：500ms 后第 1 次，失败按退避继续，成功清空", async () => {
    const reconnect = vi
      .fn<ReconnectControllerDeps["reconnect"]>()
      .mockRejectedValueOnce({ kind: "transport_failed", message: "失败" })
      .mockResolvedValueOnce(ready);
    const { ctrl } = autoController({ reconnect });
    ctrl.setAutoEnabled(true);
    ctrl.sync([server("s1", lost)]);

    let entry = ctrl.getEntry("s1");
    expect(entry).toMatchObject({ auto: true, attempts: 1, pending: false });
    expect(entry.nextRetryAt).toBe(Date.now() + 500);

    await vi.advanceTimersByTimeAsync(499);
    expect(reconnect).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(reconnect).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(0);
    entry = ctrl.getEntry("s1");
    expect(entry.lastError?.kind).toBe("transport_failed");
    expect(entry).toMatchObject({ auto: true, attempts: 2, pending: false });
    expect(entry.nextRetryAt).toBe(Date.now() + 1000);

    await vi.advanceTimersByTimeAsync(1000);
    expect(reconnect).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(0);
    entry = ctrl.getEntry("s1");
    expect(entry).toMatchObject({
      pending: false,
      auto: false,
      attempts: 0,
      nextRetryAt: null,
      suppressed: false,
      lastError: null,
    });
  });

  it("退避封顶 30000ms 且带抖动", async () => {
    const reconnect = vi.fn(async () => {
      throw { kind: "connect_timeout", message: "超时" };
    });
    const { ctrl } = autoController({ reconnect, random: () => 1 });
    ctrl.setAutoEnabled(true);
    ctrl.sync([server("s1", lost)]);

    const expectedDelays = [600, 1200, 2400, 4800, 9600, 18000, 30000, 30000];
    for (const delay of expectedDelays) {
      const before = Date.now();
      expect(ctrl.getEntry("s1").nextRetryAt).toBe(before + delay);
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(ctrl.getEntry("s1").nextRetryAt).toBe(before + delay);
      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(reconnect).toHaveBeenCalledTimes(expectedDelays.length);
    expect(ctrl.getEntry("s1").nextRetryAt).toBe(Date.now() + 30000);
  });

  it("非可重试失败立即停止并抑制旧 lost 快照重启", async () => {
    const reconnect = vi.fn(async () => {
      throw { kind: "oauth_required", message: "需要登录" };
    });
    const { ctrl } = autoController({ reconnect });
    ctrl.setAutoEnabled(true);
    ctrl.sync([server("s1", lost)]);
    await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(0);

    const entry = ctrl.getEntry("s1");
    expect(entry).toMatchObject({
      pending: false,
      auto: false,
      suppressed: true,
      nextRetryAt: null,
    });
    expect(entry.lastError?.kind).toBe("oauth_required");

    // 旧 lost 快照不再构建会话
    ctrl.sync([server("s1", lost)]);
    expect(ctrl.getEntry("s1").auto).toBe(false);
    await vi.advanceTimersByTimeAsync(60000);
    expect(reconnect).toHaveBeenCalledTimes(1);
    expect(ctrl.getEntry("s1").nextRetryAt).toBeNull();
  });

  it("初始 error 不自动开始；可重试 error 仅保持已有会话", async () => {
    const reconnect = vi.fn(async () => ready);
    const { ctrl } = autoController({ reconnect });
    ctrl.setAutoEnabled(true);
    ctrl.sync([
      server("s1", {
        state: "error",
        error: { kind: "transport_failed", message: "无法连接" },
      }),
    ]);
    expect(ctrl.getEntry("s1")).toMatchObject({
      auto: false,
      attempts: 0,
      nextRetryAt: null,
    });
    await vi.advanceTimersByTimeAsync(10000);
    expect(reconnect).not.toHaveBeenCalled();

    // 已有自动会话的服务器遇到可重试 error 继续调度（不重复建定时器）
    ctrl.sync([server("s2", lost)]);
    ctrl.sync([
      server("s1", {
        state: "error",
        error: { kind: "transport_failed", message: "无法连接" },
      }),
      server("s2", lost),
    ]);
    expect(ctrl.getEntry("s2").auto).toBe(true);
    expect(ctrl.getEntry("s2").attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(0);
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  it("pending 期间短暂 disconnected/connecting 快照不清会话且不重复调度", async () => {
    const pending = deferred<ConnectionState>();
    const reconnect = vi.fn(() => pending.promise);
    const { ctrl } = autoController({ reconnect });
    ctrl.setAutoEnabled(true);
    ctrl.sync([server("s1", lost)]);
    await vi.advanceTimersByTimeAsync(500);
    expect(ctrl.getEntry("s1")).toMatchObject({
      pending: true,
      auto: true,
      attempts: 1,
    });

    ctrl.sync([server("s1", { state: "disconnected" })]);
    ctrl.sync([server("s1", { state: "connecting" })]);
    expect(ctrl.getEntry("s1")).toMatchObject({ pending: true, auto: true });

    pending.resolve(ready);
    await Promise.resolve();
    await Promise.resolve();
    expect(ctrl.getEntry("s1")).toMatchObject({
      pending: false,
      auto: false,
      attempts: 0,
      suppressed: false,
    });
    await vi.advanceTimersByTimeAsync(10000);
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  it("自动会话存在时 disconnected 视为瞬态，等待定时器仍触发", async () => {
    const reconnect = vi.fn(async () => ready);
    const { ctrl } = autoController({ reconnect });
    ctrl.setAutoEnabled(true);
    ctrl.sync([server("s1", lost)]);
    ctrl.sync([server("s1", { state: "disconnected" })]);
    expect(ctrl.getEntry("s1").auto).toBe(true);
    expect(ctrl.getEntry("s1").attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(0);
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  it("cancelAuto 后 disconnected 再旧 lost 不重建，ready 清除抑制后可再次自动", async () => {
    const reconnect = vi.fn(async () => ready);
    const { ctrl } = autoController({ reconnect });
    ctrl.setAutoEnabled(true);
    ctrl.sync([server("s1", lost)]);
    ctrl.cancelAuto("s1");
    ctrl.sync([server("s1", { state: "disconnected" })]);
    expect(ctrl.getEntry("s1").suppressed).toBe(true);
    ctrl.sync([server("s1", lost)]);
    expect(ctrl.getEntry("s1").auto).toBe(false);
    await vi.advanceTimersByTimeAsync(60000);
    expect(reconnect).not.toHaveBeenCalled();

    ctrl.sync([server("s1", ready)]);
    expect(ctrl.getEntry("s1").suppressed).toBe(false);
    ctrl.sync([server("s1", lost)]);
    expect(ctrl.getEntry("s1").auto).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(0);
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  it("设置关闭→开启恢复自动调度，且不因关闭设置误设 suppressed", async () => {
    const reconnect = vi.fn(async () => ready);
    const { ctrl } = autoController({ reconnect });
    ctrl.setAutoEnabled(false);
    ctrl.sync([server("s1", lost)]);
    expect(ctrl.getEntry("s1").suppressed).toBe(false);
    expect(ctrl.getEntry("s1").nextRetryAt).toBeNull();
    await vi.advanceTimersByTimeAsync(10000);
    expect(reconnect).not.toHaveBeenCalled();

    ctrl.setAutoEnabled(true);
    ctrl.sync([server("s1", lost)]);
    expect(ctrl.getEntry("s1")).toMatchObject({
      auto: true,
      attempts: 1,
      suppressed: false,
    });
    await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(0);
    expect(reconnect).toHaveBeenCalledTimes(1);

    // 已建立自动会话后关闭设置：暂停保留 auto，重新开启后恢复
    const reconnect2 = vi.fn(async () => ready);
    const second = autoController({ reconnect: reconnect2 });
    second.ctrl.setAutoEnabled(true);
    second.ctrl.sync([server("s2", lost)]);
    expect(second.ctrl.getEntry("s2").auto).toBe(true);
    second.ctrl.setAutoEnabled(false);
    second.ctrl.sync([server("s2", lost)]);
    expect(second.ctrl.getEntry("s2")).toMatchObject({
      auto: true,
      nextRetryAt: null,
      suppressed: false,
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(reconnect2).not.toHaveBeenCalled();

    second.ctrl.setAutoEnabled(true);
    second.ctrl.sync([server("s2", lost)]);
    expect(second.ctrl.getEntry("s2").nextRetryAt).not.toBeNull();
    await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(0);
    expect(reconnect2).toHaveBeenCalledTimes(1);
  });

  it("手动立即重连清等待定时器与 nextRetryAt，失败后继续下一轮退避", async () => {
    const reconnect = vi
      .fn<ReconnectControllerDeps["reconnect"]>()
      .mockRejectedValueOnce({ kind: "transport_failed", message: "失败" })
      .mockResolvedValueOnce(ready);
    const { ctrl } = autoController({ reconnect });
    ctrl.setAutoEnabled(true);
    ctrl.sync([server("s1", lost)]);
    expect(ctrl.getEntry("s1").nextRetryAt).not.toBeNull();

    await expect(ctrl.reconnectNow("s1")).rejects.toBeTruthy();
    expect(reconnect).toHaveBeenCalledTimes(1);
    expect(ctrl.getEntry("s1").nextRetryAt).toBe(Date.now() + 1000);
    expect(ctrl.getEntry("s1").attempts).toBe(2);

    await vi.advanceTimersByTimeAsync(999);
    expect(reconnect).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(reconnect).toHaveBeenCalledTimes(2);
    expect(ctrl.getEntry("s1").auto).toBe(false);
  });

  it("自动重连在途时 cancelAuto 且请求先成功：不清 suppressed、不重启调度", async () => {
    const pending = deferred<ConnectionState>();
    const reconnect = vi.fn(() => pending.promise);
    const { ctrl } = autoController({ reconnect });
    ctrl.setAutoEnabled(true);
    ctrl.sync([server("s1", lost)]);
    await vi.advanceTimersByTimeAsync(500);
    expect(ctrl.getEntry("s1").pending).toBe(true);

    ctrl.cancelAuto("s1");
    expect(ctrl.getEntry("s1").suppressed).toBe(true);
    pending.resolve(ready);
    await Promise.resolve();
    await Promise.resolve();
    expect(ctrl.getEntry("s1")).toMatchObject({
      pending: false,
      suppressed: true,
      auto: false,
    });
    ctrl.sync([server("s1", lost)]);
    expect(ctrl.getEntry("s1").auto).toBe(false);
    await vi.advanceTimersByTimeAsync(60000);
    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  it("多服务器互不影响；forget/停用清理定时器", async () => {
    const reconnect = vi.fn(async () => ready);
    const { ctrl } = autoController({ reconnect });
    ctrl.setAutoEnabled(true);
    ctrl.sync([server("a", lost), server("b", lost)]);
    expect(ctrl.getEntry("a").attempts).toBe(1);
    expect(ctrl.getEntry("b").attempts).toBe(1);

    ctrl.cancelAuto("a");
    ctrl.forget("b");
    await vi.advanceTimersByTimeAsync(1000);
    expect(reconnect).not.toHaveBeenCalled();

    ctrl.sync([server("c", lost)]);
    ctrl.sync([server("c", { state: "disconnected" }, false)]);
    expect(ctrl.getEntry("c").suppressed).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(reconnect).not.toHaveBeenCalled();
  });
});
