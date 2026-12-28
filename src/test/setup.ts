import "@testing-library/jest-dom/vitest";
import { configure } from "@testing-library/react";
import { beforeEach, vi } from "vitest";
import { applyLocale } from "../stores/locale";
import { setReconnectInvalidate, reconnectController } from "../stores/reconnect";

// 本机 jsdom 环境初始化较慢，放宽异步断言等待（避免并发跑测时假超时）
configure({ asyncUtilTimeout: 5000 });

// 生产默认英文；现有断言以中文为主，测试统一从 zh-CN 开始。
beforeEach(() => {
  applyLocale("zh-CN");
  setReconnectInvalidate(null);
  reconnectController.reset();
});

// Tauri IPC 全局 mock（各测试按需注入实现）
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

// Tauri 事件模块全局 mock（组件挂载时不会真实调用 IPC）
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

// CodeMirror 6 在 jsdom 下需要的浏览器 API（v0.8.3）
if (typeof Range !== "undefined") {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () =>
      ({
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        toJSON: () => ({}),
      }) as DOMRect;
  }
}

if (typeof window !== "undefined" && typeof ResizeObserver === "undefined") {
  class ResizeObserverMock {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (window as unknown as { ResizeObserver: unknown }).ResizeObserver =
    ResizeObserverMock;
}

if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

if (typeof document !== "undefined" && !document.elementFromPoint) {
  document.elementFromPoint = () => null;
}
