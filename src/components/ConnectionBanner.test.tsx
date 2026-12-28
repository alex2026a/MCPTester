import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { ConnectionBanner } from "./ConnectionBanner";
import type { ServerSummary } from "../types/models";
import { useToastStore } from "../stores/toast";
import { reconnectController } from "../stores/reconnect";

const invokeMock = vi.mocked(invoke);

function server(state: ServerSummary["state"]): ServerSummary {
  return {
    id: "srv-1",
    name: "Mock Server",
    transport: "stdio",
    enabled: true,
    tags: [],
    last_connected_at: null,
    state,
  };
}

function renderBanner(value: ServerSummary, description?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ConnectionBanner server={value} description={description} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue({ state: "disconnected" } as never);
  useToastStore.setState({ toasts: [] });
});

describe("ConnectionBanner（v0.8.9）", () => {
  it("ready 时不渲染横幅", () => {
    renderBanner(server({ state: "ready", handshake: {
      server_name: "mock",
      server_version: "1",
      protocol_version: "2026-07-28",
      lifecycle: "modern",
      capabilities: {},
      instructions: null,
    } }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("lost 显示原因、重连与服务器配置按钮，重连调用 reconnect_server", async () => {
    renderBanner(
      server({ state: "lost", reason: "连接已关闭（服务器退出或网络中断）", can_reconnect: true }),
    );
    const banner = screen.getByRole("status");
    expect(within(banner).getByText(/连接已关闭/)).toBeInTheDocument();
    expect(within(banner).getByRole("button", { name: "服务器配置" })).toBeInTheDocument();
    await userEvent.click(within(banner).getByRole("button", { name: "重连" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("reconnect_server", { id: "srv-1" }),
    );
  });

  it("disconnected 显示连接按钮并调用 connect_server", async () => {
    renderBanner(server({ state: "disconnected" }));
    const banner = screen.getByRole("status");
    await userEvent.click(within(banner).getByRole("button", { name: "连接" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("connect_server", { id: "srv-1" }),
    );
  });

  it("建议描述可覆盖主文案", () => {
    renderBanner(
      server({ state: "disconnected" }),
      "服务器「Mock Server」当前不可用，生成与运行类操作已禁用。",
    );
    expect(screen.getByText(/当前不可用/)).toBeInTheDocument();
  });

  it("connecting 显示禁用按钮", () => {
    renderBanner(server({ state: "connecting" }));
    expect(screen.getByRole("button", { name: "连接中…" })).toBeDisabled();
  });

  it("oauth_required 引导到服务器页，不显示重连", () => {
    renderBanner(
      server({
        state: "error",
        error: { kind: "oauth_required", message: "需要 OAuth 登录授权" },
      }),
    );
    const banner = screen.getByRole("status");
    expect(within(banner).getByText(/需要登录/)).toBeInTheDocument();
    expect(within(banner).getByRole("button", { name: "前往服务器页" })).toBeInTheDocument();
    expect(within(banner).queryByRole("button", { name: "重连" })).not.toBeInTheDocument();
  });

  it("自动等待时显示自动重试次数与立即重连按钮", async () => {
    reconnectController.setAutoEnabled(true);
    reconnectController.sync([
      server({ state: "lost", reason: "连接已关闭", can_reconnect: true }),
    ]);
    renderBanner(
      server({ state: "lost", reason: "连接已关闭", can_reconnect: true }),
    );
    const banner = screen.getByRole("status");
    expect(
      within(banner).getByText("将自动重试（第 1 次）"),
    ).toBeInTheDocument();
    await userEvent.click(
      within(banner).getByRole("button", { name: "立即重连" }),
    );
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("reconnect_server", {
        id: "srv-1",
      }),
    );
  });

  it("可重试错误 transport_failed 提供重连，非可重试 config 只提供服务器页", () => {
    const { unmount } = renderBanner(
      server({
        state: "error",
        error: { kind: "transport_failed", message: "无法连接服务器" },
      }),
    );
    expect(screen.getByRole("button", { name: "重连" })).toBeInTheDocument();
    unmount();

    renderBanner(
      server({
        state: "error",
        error: { kind: "config", message: "配置错误" },
      }),
    );
    expect(screen.getByRole("button", { name: "前往服务器页" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重连" })).not.toBeInTheDocument();
  });
});
