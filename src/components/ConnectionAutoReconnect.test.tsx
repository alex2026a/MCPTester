import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { ConnectionAutoReconnect } from "./ConnectionAutoReconnect";
import { reconnectController } from "../stores/reconnect";
import type { ServerSummary } from "../types/models";

const invokeMock = vi.mocked(invoke);

const lostServer: ServerSummary = {
  id: "srv-1",
  name: "Mock Server",
  transport: "stdio",
  enabled: true,
  tags: [],
  last_connected_at: null,
  state: { state: "lost", reason: "连接已关闭", can_reconnect: true },
};

function settings(autoReconnect: boolean) {
  return {
    locale: "zh-CN",
    request_timeout_secs: 30,
    connect_timeout_secs: 15,
    history_retention_days: 30,
    history_max_rows: 10000,
    stderr_buffer_lines: 2000,
    notification_buffer_lines: 1000,
    auto_reconnect: autoReconnect,
    auto_refresh_on_list_changed: true,
    test_call_retention_days: 30,
    test_call_max_rows: 5000,
    test_run_retention_days: 90,
    test_run_max_rows: 100,
    load_run_retention_days: 30,
    load_run_max_rows: 50,
    explorer_recent_limit: 10,
    param_history_enabled: true,
  };
}

function renderHost() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <ConnectionAutoReconnect />
    </QueryClientProvider>,
  );
  return client;
}

beforeEach(() => {
  invokeMock.mockReset();
});

describe("ConnectionAutoReconnect（v0.8.9）", () => {
  it("settings 失败时 fail-closed，不建立自动会话", async () => {
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd === "list_servers") return Promise.resolve([lostServer]);
      if (cmd === "get_settings") {
        return Promise.reject(new Error("settings failed"));
      }
      return Promise.resolve(null);
    }) as never);

    renderHost();
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("get_settings"),
    );
    expect(reconnectController.isAutoEnabled()).toBe(false);
    expect(reconnectController.getEntry("srv-1").auto).toBe(false);
    expect(reconnectController.getEntry("srv-1").nextRetryAt).toBeNull();
  });

  it("settings 开启时为 lost 服务器建立自动会话，关闭后暂停", async () => {
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd === "list_servers") return Promise.resolve([lostServer]);
      if (cmd === "get_settings") return Promise.resolve(settings(true));
      return Promise.resolve(null);
    }) as never);

    const client = renderHost();
    await waitFor(() =>
      expect(reconnectController.getEntry("srv-1").nextRetryAt).not.toBeNull(),
    );
    expect(reconnectController.isAutoEnabled()).toBe(true);
    expect(reconnectController.getEntry("srv-1")).toMatchObject({
      auto: true,
      attempts: 1,
      suppressed: false,
    });
    expect(
      invokeMock.mock.calls.some(([cmd]) => cmd === "reconnect_server"),
    ).toBe(false);

    act(() => {
      client.setQueryData(["settings"], settings(false));
    });
    await waitFor(() =>
      expect(reconnectController.isAutoEnabled()).toBe(false),
    );
    expect(reconnectController.getEntry("srv-1").nextRetryAt).toBeNull();
    expect(reconnectController.getEntry("srv-1").suppressed).toBe(false);
  });

  it("settings 关闭时 lost 服务器不自动调度", async () => {
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd === "list_servers") return Promise.resolve([lostServer]);
      if (cmd === "get_settings") return Promise.resolve(settings(false));
      return Promise.resolve(null);
    }) as never);

    renderHost();
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("get_settings"),
    );
    expect(reconnectController.getEntry("srv-1").nextRetryAt).toBeNull();
    expect(reconnectController.getEntry("srv-1").auto).toBe(false);
  });
});
