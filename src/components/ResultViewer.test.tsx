import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import { ResultViewer } from "./ResultViewer";
import type { CallRecord } from "../types/models";

vi.mock("@tauri-apps/plugin-dialog", async () => {
  const actual = await vi.importActual<typeof import("@tauri-apps/plugin-dialog")>(
    "@tauri-apps/plugin-dialog",
  );
  return { ...actual, ask: vi.fn().mockResolvedValue(true) };
});

const invokeMock = vi.mocked(invoke);

function record(partial: Partial<CallRecord>): CallRecord {
  return {
    id: "c1",
    server_id: "s1",
    server_name: "mock",
    method: "tools_call",
    target: "echo",
    params: {},
    result: { content: [{ type: "text", text: "echo: hi" }] },
    error: null,
    status: "ok",
    duration_ms: 12,
    protocol_version: "2026-07-28",
    transport: "stdio",
    truncated: false,
    size_bytes: 10,
    origin: "manual",
    created_at: "2026-10-18T00:00:00Z",
    ...partial,
  };
}

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(null);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ResultViewer", () => {
  it("展示状态/耗时，并默认渲染 MCP 文本内容", () => {
    render(<ResultViewer record={record({})} />);
    expect(screen.getByText("成功")).toBeInTheDocument();
    expect(screen.getByText(/耗时 12ms/)).toBeInTheDocument();
    // 渲染页签：content[0].text 直接展示（无需在 JSON 里找）
    expect(screen.getByText("echo: hi")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "渲染" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "结构" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "原文" })).toBeInTheDocument();
  });

  it("可切换到结构与原文视图", async () => {
    render(<ResultViewer record={record({})} />);
    await userEvent.click(screen.getByRole("button", { name: "结构" }));
    expect(await screen.findByText("content")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "原文" }));
    expect(await screen.findByText(/"echo: hi"/)).toBeInTheDocument();
  });

  it("oauth_required 显示 required_scope", () => {
    render(
      <ResultViewer
        record={record({
          status: "error",
          result: null,
          error: {
            kind: "oauth_required",
            message: "需要 OAuth 登录授权",
            required_scope: "write",
          },
        })}
      />,
    );
    expect(screen.getByText(/缺少权限：write/)).toBeInTheDocument();
  });

  it("transport_closed 显示本地化标题与 reason", () => {
    render(
      <ResultViewer
        record={record({
          status: "error",
          result: null,
          error: {
            kind: "transport_closed",
            reason: "无法连接服务器 http://127.0.0.1:1/mcp（连接被拒绝）",
          },
        })}
      />,
    );
    expect(screen.getByText("transport_closed")).toBeInTheDocument();
    expect(
      screen.getByText(/连接已断开：无法连接服务器 http:\/\/127\.0\.0\.1:1\/mcp/),
    ).toBeInTheDocument();
  });

  it("http_status 与 protocol_error 显示 message", () => {
    const { unmount } = render(
      <ResultViewer
        record={record({
          status: "error",
          result: null,
          error: {
            kind: "http_status",
            status: 400,
            message: "服务器返回 HTTP 400：bad request",
          },
        })}
      />,
    );
    expect(
      screen.getByText("服务器返回 HTTP 400：bad request"),
    ).toBeInTheDocument();
    unmount();
    render(
      <ResultViewer
        record={record({
          status: "error",
          result: null,
          error: {
            kind: "protocol_error",
            message: "传输协议错误：unexpected content type",
          },
        })}
      />,
    );
    expect(
      screen.getByText("传输协议错误：unexpected content type"),
    ).toBeInTheDocument();
  });

  it("错误结果高亮并显示错误消息（仅一次）", () => {
    render(
      <ResultViewer
        record={record({
          status: "error",
          result: null,
          error: { kind: "timeout", message: "调用超时（1s）" },
        })}
      />,
    );
    expect(screen.getByText("失败")).toBeInTheDocument();
    expect(screen.getByText("timeout")).toBeInTheDocument();
    expect(screen.getAllByText("调用超时（1s）")).toHaveLength(1);
  });

  it("截断结果提供完整内容入口", async () => {
    invokeMock.mockImplementation((async (cmd: string) => {
      if (cmd === "read_full_result") return JSON.stringify({ content: [{ type: "text", text: "full" }] });
      return null;
    }) as typeof invoke);

    render(
      <ResultViewer
        record={record({ truncated: true, size_bytes: 2_000_000 })}
      />,
    );
    expect(screen.getByText("结果已截断")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "打开完整结果" }));
    expect(await screen.findByText("完整结果")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("read_full_result", { recordId: "c1" });
  });

  it("10MB+ 截断结果打开全文前也需要确认", async () => {
    invokeMock.mockImplementation((async (cmd: string) => {
      if (cmd === "read_full_result") {
        return JSON.stringify({ content: [{ type: "text", text: "full" }] });
      }
      return null;
    }) as typeof invoke);
    const confirm = vi.mocked(ask).mockResolvedValue(false);

    render(
      <ResultViewer
        record={record({ truncated: true, size_bytes: 12 * 1024 * 1024 })}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "打开完整结果" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(invokeMock).not.toHaveBeenCalledWith("read_full_result", {
      recordId: "c1",
    });

    confirm.mockResolvedValue(true);
    await userEvent.click(screen.getByRole("button", { name: "打开完整结果" }));
    expect(await screen.findByText("完整结果")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("read_full_result", { recordId: "c1" });
  });
});
