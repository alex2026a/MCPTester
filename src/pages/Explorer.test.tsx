import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { Explorer } from "./Explorer";
import { applyLocale } from "../stores/locale";
import { useDraftStore } from "../stores/drafts";
import { useInterfaceSelectionStore } from "../stores/interfaceSelection";
import { useReplayStore } from "../stores/replay";
import { useToastStore } from "../stores/toast";
import type {
  CapabilitySnapshot,
  ConnectionState,
  InterfaceUsage,
  ServerSummary,
} from "../types/models";

const invokeMock = vi.mocked(invoke);

// 真实 CodeMirror 由 JsonEditor.test.tsx 覆盖；这里用 textarea 保持交互测试稳定。
vi.mock("../components/JsonEditor", async () => {
  const { createElement } = await import("react");
  return {
    JsonEditor: (props: {
      value: string;
      onChange: (value: string) => void;
      onBlur?: () => void;
      ariaLabel: string;
      invalid?: boolean;
    }) =>
      createElement("textarea", {
        "aria-label": props.ariaLabel,
        value: props.value,
        onChange: (event: { target: { value: string } }) =>
          props.onChange(event.target.value),
        onBlur: props.onBlur,
        "aria-invalid": props.invalid ? true : undefined,
      }),
  };
});

const server: ServerSummary = {
  id: "srv-1",
  name: "Mock Server",
  transport: "stdio",
  enabled: true,
  tags: [],
  last_connected_at: null,
  state: {
    state: "ready",
    handshake: {
      server_name: "mock",
      server_version: "1.0.0",
      protocol_version: "2025-06-18",
      lifecycle: "modern",
      capabilities: {},
      instructions: null,
    },
  },
};

const snapshot: CapabilitySnapshot = {
  server_id: "srv-1",
  tools: [
    {
      name: "echo",
      title: null,
      description: "回显文本",
      input_schema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
      },
      output_schema: null,
      annotations: null,
    },
  ],
  resources: [],
  resource_templates: [
    {
      uri_template: "file:///{path}",
      name: "files",
      title: null,
      description: null,
      mime_type: null,
    },
  ],
  prompts: [
    {
      name: "greet",
      title: null,
      description: null,
      arguments: [{ name: "who", description: null, required: true }],
    },
  ],
  fetched_at: "2026-10-20T00:00:00Z",
  stale: false,
  warnings: [],
};

function LocationProbe() {
  const location = useLocation();
  return (
    <div data-testid="explorer-location">
      {`${location.pathname}${location.search}`}
    </div>
  );
}

function renderExplorer() {
  return renderExplorerWithClient().ui;
}

function renderExplorerWithClient() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const ui = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/explorer"]}>
        <Explorer />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client, ui };
}

const echoUsage: InterfaceUsage = {
  server_id: "srv-1",
  category: "tools",
  interface_key: "echo",
  last_used_at: "2026-11-21T10:00:00.000Z",
  use_count: 1,
  pinned_at: null,
};

const defaultSettings = {
  locale: "zh-CN",
  request_timeout_secs: 30,
  connect_timeout_secs: 15,
  history_retention_days: 30,
  history_max_rows: 10000,
  stderr_buffer_lines: 2000,
  notification_buffer_lines: 1000,
  auto_reconnect: true,
  auto_refresh_on_list_changed: true,
  test_call_retention_days: 30,
  test_call_max_rows: 5000,
  test_run_retention_days: 90,
  test_run_max_rows: 100,
  load_run_retention_days: 30,
  load_run_max_rows: 50,
  explorer_recent_limit: 10,
  param_history_enabled: true,
  param_form_layout: "single" as "single" | "double",
};

const defaultInvoke = ((cmd: string) => {
  switch (cmd) {
    case "list_servers":
      return Promise.resolve([server]);
    case "get_app_info":
      return Promise.resolve({
        version: "0.1.3",
        data_dir: "C:\\data",
        log_dir: "C:\\logs",
        supported_protocol_versions: ["2026-07-28", "2025-06-18"],
        portable: false,
        data_dir_source: "appdata",
        config_path: null,
        config_status: "not_found",
        config_error: null,
        config_changed: false,
        default_server_id: null,
        auto_connect: false,
      });
    case "get_capabilities":
      return Promise.resolve(snapshot);
    case "get_settings":
      return Promise.resolve(defaultSettings);
    case "list_interface_usage":
      return Promise.resolve([]);
    case "record_interface_usage":
    case "set_interface_pinned":
    case "clear_interface_usage":
      return Promise.resolve(undefined);
    case "preview_capability_export":
      return Promise.resolve(
        "server_name,server_id,category\r\nMock Server,srv-1,tool\r\n",
      );
    case "list_param_history":
      return Promise.resolve({});
    case "list_recent_call_params":
      return Promise.resolve([
        {
          id: "call-1",
          created_at: "2026-10-26T10:32:05Z",
          status: "ok",
          duration_ms: 320,
          origin: "manual",
          preview: 'text="loaded"',
          param_count: 1,
          repeat_count: 1,
          params_bytes: 32,
        },
      ]);
    case "get_call_params":
      return Promise.resolve({
        name: "echo",
        arguments: { text: "loaded" },
      });
    case "call_tool":
      return Promise.resolve({
        id: "call-1",
        server_id: "srv-1",
        server_name: "Mock Server",
        method: "tools_call",
        target: "echo",
        params: {},
        result: null,
        error: null,
        status: "ok",
        duration_ms: 1,
        protocol_version: "2026-07-28",
        transport: "stdio",
        truncated: false,
        size_bytes: 0,
        created_at: "2026-10-20T00:00:00Z",
      });
    default:
      return Promise.reject(new Error(`未 mock 的命令：${cmd}`));
  }
}) as typeof invoke;

function mockCapabilities(next: CapabilitySnapshot) {
  invokeMock.mockImplementation(((cmd: string) => {
    if (cmd === "get_capabilities") return Promise.resolve(next);
    return defaultInvoke(cmd);
  }) as typeof invoke);
}

beforeEach(() => {
  invokeMock.mockReset();
  useDraftStore.getState().clearAll();
  useInterfaceSelectionStore.getState().clearAll();
  useReplayStore.getState().setReplay(null);
  useToastStore.setState({ toasts: [] });
  invokeMock.mockImplementation(defaultInvoke);
});

describe("Explorer 历史重放", () => {
  it("英文界面渲染接口页", async () => {
    applyLocale("en-US");
    renderExplorer();

    expect(
      await screen.findByRole("heading", { name: "Explorer" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "Refresh interfaces" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Tools/ })).toBeInTheDocument();
  });

  it("启动配置的默认服务器优先于列表第一项", async () => {
    const second: ServerSummary = {
      ...server,
      id: "srv-2",
      name: "Second Server",
    };
    invokeMock.mockImplementation(((cmd: string) => {
      switch (cmd) {
        case "list_servers":
          return Promise.resolve([server, second]);
        case "get_app_info":
          return Promise.resolve({
            version: "0.1.3",
            data_dir: "C:\\data",
            log_dir: "C:\\logs",
            supported_protocol_versions: ["2026-07-28"],
            portable: false,
            data_dir_source: "appdata",
            config_path: "C:\\mcptester.config.json",
            config_status: "applied",
            config_error: null,
            config_changed: false,
            default_server_id: "srv-2",
            auto_connect: false,
          });
        case "get_capabilities":
          return Promise.resolve({ ...snapshot, server_id: "srv-2" });
        default:
          return defaultInvoke(cmd);
      }
    }) as typeof invoke);

    renderExplorer();

    const select = await screen.findByRole("combobox");
    await waitFor(() => expect(select).toHaveValue("srv-2"));
  });

  it("工具重放定位到服务器、工具并回填参数", async () => {
    useReplayStore.getState().setReplay({
      serverId: "srv-1",
      method: "tools_call",
      target: "echo",
      params: { name: "echo", arguments: { text: "hello" } },
    });

    renderExplorer();

    const input = await screen.findByLabelText("text");
    expect(input).toHaveValue("hello");
    expect(
      screen.getByText("已载入历史重放：tools/call · echo"),
    ).toBeInTheDocument();
    await waitFor(() => expect(useReplayStore.getState().replay).toBeNull());

    // 参数变化不应导致表单重挂载（历史版本 key 含 JSON.stringify(toolArgs)，会逐字丢焦点）
    await userEvent.type(input, "!");
    expect(input).toHaveValue("hello!");
    expect(input).toHaveFocus();
  });

  it("Prompt 重放回填参数", async () => {
    useReplayStore.getState().setReplay({
      serverId: "srv-1",
      method: "prompts_get",
      target: "greet",
      params: { name: "greet", arguments: { who: "世界" } },
    });

    renderExplorer();

    expect(await screen.findByLabelText("who")).toHaveValue("世界");
    expect(
      screen.getByText("已载入历史重放：prompts/get · greet"),
    ).toBeInTheDocument();
  });

  it("资源重放自动匹配资源模板并回填变量", async () => {
    useReplayStore.getState().setReplay({
      serverId: "srv-1",
      method: "resources_read",
      target: "file:///docs/readme.md",
      params: { uri: "file:///docs/readme.md" },
    });

    renderExplorer();

    expect(await screen.findByLabelText("path")).toHaveValue("docs/readme.md");
    expect(
      screen.getByText(
        "已载入历史重放：resources/read · file:///docs/readme.md",
      ),
    ).toBeInTheDocument();
  });
});

describe("Explorer 能力降级与事件面板", () => {
  it("能力枚举降级提示展示在接口页顶部", async () => {
    invokeMock.mockImplementation(((cmd: string) => {
      switch (cmd) {
        case "list_servers":
          return Promise.resolve([server]);
        case "get_app_info":
          return Promise.resolve({
            version: "0.1.3",
            data_dir: "C:\\data",
            log_dir: "C:\\logs",
            supported_protocol_versions: ["2026-07-28"],
            portable: false,
            data_dir_source: "appdata",
            config_path: null,
            config_status: "not_found",
            config_error: null,
            config_changed: false,
            default_server_id: null,
            auto_connect: false,
          });
        case "get_capabilities":
          return Promise.resolve({
            ...snapshot,
            warnings: [
              "resources/templates/list 返回 -32601（Method not found），已按空列表处理",
            ],
          });
        default:
          return defaultInvoke(cmd);
      }
    }) as typeof invoke);

    renderExplorer();

    expect(
      await screen.findByText("部分能力未启用或枚举失败："),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/resources\/templates\/list 返回 -32601/),
    ).toBeInTheDocument();
  });

  it("服务器未连接时仍保留事件面板入口", async () => {
    invokeMock.mockImplementation(((cmd: string) => {
      switch (cmd) {
        case "list_servers":
          return Promise.resolve([
            { ...server, state: { state: "disconnected" } },
          ]);
        case "get_app_info":
          return Promise.resolve({
            version: "0.1.3",
            data_dir: "C:\\data",
            log_dir: "C:\\logs",
            supported_protocol_versions: ["2026-07-28"],
            portable: false,
            data_dir_source: "appdata",
            config_path: null,
            config_status: "not_found",
            config_error: null,
            config_changed: false,
            default_server_id: null,
            auto_connect: false,
          });
        default:
          return defaultInvoke(cmd);
      }
    }) as typeof invoke);

    renderExplorer();

    expect((await screen.findAllByText("服务器未连接")).length).toBeGreaterThan(
      0,
    );
    expect(
      screen.getByRole("button", { name: /事件面板/ }),
    ).toBeInTheDocument();
  });
});

describe("Explorer 参数校验", () => {
  it("必填缺失时拦截发送，仍要发送可强制调用", async () => {
    renderExplorer();

    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    expect(await screen.findByLabelText("text")).toBeInTheDocument();
    expect(screen.queryByText("缺少必填参数「text」")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "发送调用" }));

    expect(screen.getByText("缺少必填参数「text」")).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith("call_tool", expect.anything());

    await userEvent.click(screen.getByRole("button", { name: "仍要发送" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "call_tool",
        expect.objectContaining({ id: "srv-1", name: "echo", arguments: {} }),
      ),
    );
  });

  it("填写必填参数后正常发送", async () => {
    renderExplorer();

    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    const input = await screen.findByLabelText("text");
    await userEvent.type(input, "hello");
    await userEvent.click(screen.getByRole("button", { name: "发送调用" }));

    expect(
      screen.queryByRole("button", { name: "仍要发送" }),
    ).not.toBeInTheDocument();
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "call_tool",
        expect.objectContaining({
          id: "srv-1",
          name: "echo",
          arguments: { text: "hello" },
        }),
      ),
    );
  });

  it("JSON 模式生成必填骨架，空可选参数发送前确认", async () => {
    mockCapabilities({
      ...snapshot,
      tools: [
        {
          ...snapshot.tools[0],
          input_schema: {
            type: "object",
            properties: {
              text: { type: "string" },
              note: { type: "string" },
            },
            required: ["text"],
          },
        },
      ],
    });
    renderExplorer();

    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    await screen.findByLabelText("text");
    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    const textarea = screen.getByLabelText("参数 JSON");
    expect(textarea).toHaveValue(JSON.stringify({ text: "" }, null, 2));

    await userEvent.click(screen.getByRole("button", { name: "发送调用" }));
    expect(screen.getByText("缺少必填参数「text」")).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith("call_tool", expect.anything());

    fireEvent.change(textarea, {
      target: { value: '{"text":"hi","note":null}' },
    });
    await userEvent.click(screen.getByRole("button", { name: "发送调用" }));
    expect(screen.getByText(/可选参数「note」为空/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "仍要发送" }),
    ).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith("call_tool", expect.anything());

    await userEvent.click(screen.getByRole("button", { name: "仍要发送" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "call_tool",
        expect.objectContaining({
          id: "srv-1",
          name: "echo",
          arguments: { text: "hi", note: null },
        }),
      ),
    );
  });

  it("Prompt 必填缺失时拦截获取", async () => {
    renderExplorer();

    await userEvent.click(
      await screen.findByRole("button", { name: /^Prompts/ }),
    );
    await userEvent.click(await screen.findByRole("button", { name: /greet/ }));
    await userEvent.click(screen.getByRole("button", { name: "获取提示词" }));

    expect(screen.getByText("缺少必填参数：who")).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith(
      "get_prompt",
      expect.anything(),
    );
    expect(
      screen.getByRole("button", { name: "仍要发送" }),
    ).toBeInTheDocument();
  });

  it("历史参数可回填、可撤销，且不触发调用", async () => {
    renderExplorer();

    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    const input = await screen.findByLabelText("text");
    await userEvent.click(screen.getByRole("button", { name: /历史参数/ }));
    await userEvent.click(await screen.findByText('text="loaded"'));

    await waitFor(() => expect(input).toHaveValue("loaded"));
    expect(screen.getByText(/已载入/)).toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith("call_tool", expect.anything());

    await userEvent.click(screen.getByRole("button", { name: "撤销" }));
    expect(input).toHaveValue("");
  });

  it("Ctrl+Enter 发送工具调用，输入法组合态不发送", async () => {
    renderExplorer();

    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    const input = await screen.findByLabelText("text");
    await userEvent.type(input, "hello");

    fireEvent.keyDown(input, {
      key: "Enter",
      ctrlKey: true,
      isComposing: true,
    });
    expect(invokeMock).not.toHaveBeenCalledWith("call_tool", expect.anything());

    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "call_tool",
        expect.objectContaining({
          name: "echo",
          arguments: { text: "hello" },
        }),
      ),
    );
  });

  it("切换页签后回到工具，恢复未发送草稿；清空后不恢复", async () => {
    renderExplorer();

    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    const input = await screen.findByLabelText("text");
    await userEvent.type(input, "draft-value");

    await userEvent.click(
      await screen.findByRole("button", { name: /^Prompts/ }),
    );
    await userEvent.click(screen.getByRole("button", { name: /^Tools/ }));
    await userEvent.click(screen.getByRole("button", { name: /echo/ }));
    expect(await screen.findByLabelText("text")).toHaveValue("draft-value");

    await userEvent.click(screen.getByTitle("清空当前参数"));
    await userEvent.click(
      await screen.findByRole("button", { name: /^Prompts/ }),
    );
    await userEvent.click(screen.getByRole("button", { name: /^Tools/ }));
    await userEvent.click(screen.getByRole("button", { name: /echo/ }));
    expect(await screen.findByLabelText("text")).toHaveValue("");
  });

  it("切页签保留结果并提示旧结果归属，切回后恢复", async () => {
    renderExplorer();

    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    await userEvent.type(await screen.findByLabelText("text"), "hello");
    await userEvent.click(screen.getByRole("button", { name: "发送调用" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("call_tool", expect.anything()),
    );

    await userEvent.click(
      await screen.findByRole("button", { name: /^Prompts/ }),
    );
    expect(
      await screen.findByText(/上一次调用结果属于 工具「echo」/),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /^Tools/ }));
    await userEvent.click(screen.getByRole("button", { name: /echo/ }));
    await waitFor(() =>
      expect(
        screen.queryByText(/上一次调用结果属于 工具「echo」/),
      ).not.toBeInTheDocument(),
    );
  });

  it("JSON 解析失败时不发送，也不提供仍要发送", async () => {
    renderExplorer();

    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    await screen.findByLabelText("text");
    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    const textarea = screen.getByLabelText("参数 JSON");
    await userEvent.clear(textarea);
    await userEvent.type(textarea, "{{");

    await userEvent.click(screen.getByRole("button", { name: "发送调用" }));

    expect(screen.getByText(/JSON 解析失败/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "仍要发送" }),
    ).not.toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith("call_tool", expect.anything());
  });
});

describe("Explorer 接口搜索（v0.7.1）", () => {
  it("默认只搜索名称，切换名称+内容后显示描述命中", async () => {
    renderExplorer();

    await screen.findByRole("button", { name: /echo/ });
    const search = screen.getByRole("textbox", { name: "搜索接口" });
    await userEvent.type(search, "回显");

    expect(screen.getByText("没有匹配的接口")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /echo/ }),
    ).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "搜索全部内容" }));

    expect(
      await screen.findByRole("button", { name: /echo/ }),
    ).toBeInTheDocument();
    expect(screen.getByText("描述")).toBeInTheDocument();
    expect(screen.getByText("1 / 1")).toBeInTheDocument();
  });

  it("名称+内容可命中 Tool Schema 字段名", async () => {
    renderExplorer();

    await screen.findByRole("button", { name: /echo/ });
    const search = screen.getByRole("textbox", { name: "搜索接口" });
    await userEvent.type(search, "text");
    expect(screen.getByText("没有匹配的接口")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "名称+内容" }));

    expect(
      await screen.findByRole("button", { name: /echo/ }),
    ).toBeInTheDocument();
    expect(screen.getByText("字段")).toBeInTheDocument();
  });

  it("名称命中与内容命中分组展示", async () => {
    mockCapabilities({
      ...snapshot,
      tools: [
        snapshot.tools[0],
        {
          name: "search_files",
          title: null,
          description: "在项目中搜索文件",
          input_schema: null,
          output_schema: null,
          annotations: null,
        },
        {
          name: "weather",
          title: null,
          description: "查询天气。search 关键词只应作为内容命中",
          input_schema: null,
          output_schema: null,
          annotations: null,
        },
      ],
    });
    renderExplorer();

    const search = await screen.findByRole("textbox", { name: "搜索接口" });
    await userEvent.type(search, "search");
    await userEvent.click(screen.getByRole("button", { name: "名称+内容" }));

    expect(screen.getByText("名称匹配")).toBeInTheDocument();
    expect(screen.getByText("内容匹配")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /search_files/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /weather/ })).toBeInTheDocument();
    expect(screen.getByText("2 / 3")).toBeInTheDocument();
  });

  it("Prompts 参数名在名称+内容范围可搜索", async () => {
    renderExplorer();

    await userEvent.click(
      await screen.findByRole("button", { name: /^Prompts/ }),
    );
    const search = screen.getByRole("textbox", { name: "搜索接口" });
    await userEvent.type(search, "who");
    expect(screen.getByText("没有匹配的接口")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "名称+内容" }));

    expect(
      await screen.findByRole("button", { name: /greet/ }),
    ).toBeInTheDocument();
    expect(screen.getByText("参数")).toBeInTheDocument();
  });

  it("选中项被搜索过滤时保留选择并提示", async () => {
    renderExplorer();

    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    const search = screen.getByRole("textbox", { name: "搜索接口" });
    await userEvent.type(search, "greet");

    expect(screen.getByText("当前选中项不在筛选结果中")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "清空搜索" }));
    expect(
      screen.queryByText("当前选中项不在筛选结果中"),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /echo/ })).toBeInTheDocument();
  });

  it("Esc 清空搜索，Ctrl+F 聚焦搜索框", async () => {
    renderExplorer();

    await screen.findByRole("button", { name: /echo/ });
    const search = screen.getByRole("textbox", { name: "搜索接口" });
    await userEvent.type(search, "echo");
    expect(search).toHaveValue("echo");

    await userEvent.keyboard("{Escape}");
    expect(search).toHaveValue("");
    expect(screen.getByRole("button", { name: /echo/ })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /echo/ }));
    await userEvent.keyboard("{Control>}f{/Control}");
    expect(search).toHaveFocus();
  });
});

describe("Explorer 接口导出（v0.6.1）", () => {
  it("导出接口按钮调用预览命令，并支持切换格式", async () => {
    renderExplorer();

    const exportButton = await screen.findByRole("button", {
      name: "导出接口",
    });
    await waitFor(() => expect(exportButton).toBeEnabled());
    await userEvent.click(exportButton);

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("preview_capability_export", {
        id: "srv-1",
        format: "csv",
        includeSchema: false,
      }),
    );

    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "导出格式" }),
      "json",
    );
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("preview_capability_export", {
        id: "srv-1",
        format: "json",
        includeSchema: false,
      }),
    );

    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "导出格式" }),
      "csv_params",
    );
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("preview_capability_export", {
        id: "srv-1",
        format: "csv_params",
        includeSchema: false,
      }),
    );
  });

  it("未连接时导出按钮禁用", async () => {
    const disconnected: ServerSummary = {
      ...server,
      state: { state: "disconnected" },
    };
    invokeMock.mockImplementation(((cmd: string) => {
      switch (cmd) {
        case "list_servers":
          return Promise.resolve([disconnected]);
        case "get_app_info":
          return Promise.resolve(null);
        default:
          return Promise.resolve(null);
      }
    }) as typeof invoke);

    renderExplorer();
    const exportButton = await screen.findByRole("button", {
      name: "导出接口",
    });
    expect(exportButton).toBeDisabled();
  });

  it("现代 Streamable HTTP 工具显示 x-mcp-header 提示", async () => {
    const baseHandshake =
      server.state.state === "ready"
        ? server.state.handshake
        : {
            server_name: "mock",
            server_version: "1.0.0",
            protocol_version: "2026-07-28",
            lifecycle: "modern" as const,
            capabilities: {},
            instructions: null,
          };
    const modernServer: ServerSummary = {
      ...server,
      transport: "streamable_http",
      state: {
        state: "ready",
        handshake: {
          ...baseHandshake,
          protocol_version: "2026-07-28",
          lifecycle: "modern",
        },
      },
    };
    const modernSnapshot: CapabilitySnapshot = {
      ...snapshot,
      tools: [
        {
          ...snapshot.tools[0],
          input_schema: {
            type: "object",
            properties: {
              text: { type: "string" },
              region: { type: "string", "x-mcp-header": "Region" },
            },
            required: ["text"],
          },
        },
      ],
    };
    invokeMock.mockImplementation(((cmd: string) => {
      switch (cmd) {
        case "list_servers":
          return Promise.resolve([modernServer]);
        case "get_app_info":
          return Promise.resolve(null);
        case "get_capabilities":
          return Promise.resolve(modernSnapshot);
        case "list_recent_call_params":
          return Promise.resolve([]);
        default:
          return Promise.resolve(null);
      }
    }) as typeof invoke);

    renderExplorer();
    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    expect(
      await screen.findByText(/该工具会将 1 个参数作为/),
    ).toBeInTheDocument();
    expect(screen.getByText("HTTP 头")).toBeInTheDocument();
  });
});

describe("Explorer 收藏与选择恢复（v0.8.2 P1）", () => {
  it("收藏后进入收藏组，取消后回到最近使用", async () => {
    let pinned = false;
    invokeMock.mockImplementation(((cmd: string, args?: unknown) => {
      if (cmd === "list_interface_usage") {
        return Promise.resolve(
          pinned
            ? [{ ...echoUsage, pinned_at: "2026-11-21T11:00:00.000Z" }]
            : [],
        );
      }
      if (cmd === "set_interface_pinned") {
        pinned = Boolean((args as { pinned?: boolean } | undefined)?.pinned);
        return Promise.resolve(undefined);
      }
      return defaultInvoke(cmd);
    }) as typeof invoke);

    renderExplorer();

    await screen.findByRole("button", { name: /echo/ });
    await userEvent.click(screen.getByRole("button", { name: "收藏" }));

    expect(invokeMock).toHaveBeenCalledWith("set_interface_pinned", {
      serverId: "srv-1",
      category: "tools",
      key: "echo",
      pinned: true,
    });
    expect(await screen.findByText("收藏")).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "取消收藏" }),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "取消收藏" }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "set_interface_pinned",
        expect.objectContaining({ pinned: false }),
      ),
    );
  });

  it("收藏失败回滚并提示", async () => {
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd === "set_interface_pinned") {
        return Promise.reject(new Error("pin failed"));
      }
      if (cmd === "list_interface_usage") return Promise.resolve([]);
      return defaultInvoke(cmd);
    }) as typeof invoke);

    renderExplorer();

    await screen.findByRole("button", { name: /echo/ });
    await userEvent.click(screen.getByRole("button", { name: "收藏" }));

    await waitFor(() =>
      expect(
        useToastStore
          .getState()
          .toasts.some((item) => item.title === "更新收藏失败"),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "收藏" })).toBeInTheDocument(),
    );
  });

  it("切换页签恢复上次打开的接口与草稿", async () => {
    renderExplorer();

    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    await userEvent.type(await screen.findByLabelText("text"), "hello");

    await userEvent.click(
      await screen.findByRole("button", { name: /^Prompts/ }),
    );
    await userEvent.click(await screen.findByRole("button", { name: /greet/ }));

    await userEvent.click(screen.getByRole("button", { name: /^Tools/ }));

    const input = await screen.findByLabelText("text");
    expect(input).toHaveValue("hello");
  });

  it("无服务器时点击页签不崩溃", async () => {
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd === "list_servers") return Promise.resolve([]);
      return defaultInvoke(cmd);
    }) as typeof invoke);

    renderExplorer();

    expect(await screen.findByText("还没有服务器")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^Prompts/ }));
    expect(screen.getByText("还没有服务器")).toBeInTheDocument();
  });
});

describe("Explorer 最近使用（v0.8.2 P0）", () => {
  it("显示最近使用分组，调用后记录 used", async () => {
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd === "list_interface_usage") {
        return Promise.resolve([echoUsage]);
      }
      return defaultInvoke(cmd);
    }) as typeof invoke);

    renderExplorer();

    expect(await screen.findByText("最近使用")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /echo/ })).toHaveLength(1);

    await userEvent.click(screen.getByRole("button", { name: /echo/ }));
    await userEvent.type(await screen.findByLabelText("text"), "hello");
    await userEvent.click(screen.getByRole("button", { name: "发送调用" }));

    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("record_interface_usage", {
        serverId: "srv-1",
        category: "tools",
        key: "echo",
        event: "used",
      }),
    );
  });

  it("call_tool 失败时仍立即进入最近使用", async () => {
    let usageCalls = 0;
    invokeMock.mockImplementation(((cmd: string) => {
      switch (cmd) {
        case "list_interface_usage":
          usageCalls += 1;
          return Promise.resolve(usageCalls === 1 ? [] : [echoUsage]);
        case "call_tool":
          return Promise.reject(new Error("call failed"));
        default:
          return defaultInvoke(cmd);
      }
    }) as typeof invoke);

    renderExplorer();

    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    await userEvent.type(await screen.findByLabelText("text"), "hello");
    await userEvent.click(screen.getByRole("button", { name: "发送调用" }));

    expect(await screen.findByText("最近使用")).toBeInTheDocument();
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "record_interface_usage",
        expect.objectContaining({ key: "echo", event: "used" }),
      ),
    );
  });

  it("最近使用条数为 0 时隐藏分组", async () => {
    invokeMock.mockImplementation(((cmd: string) => {
      switch (cmd) {
        case "list_interface_usage":
          return Promise.resolve([echoUsage]);
        case "get_settings":
          return Promise.resolve({
            ...defaultSettings,
            explorer_recent_limit: 0,
          });
        default:
          return defaultInvoke(cmd);
      }
    }) as typeof invoke);

    renderExplorer();

    await screen.findByRole("button", { name: /echo/ });
    expect(screen.queryByText("最近使用")).not.toBeInTheDocument();
    expect(screen.queryByText("其他")).not.toBeInTheDocument();
  });
});

describe("Explorer 参数草稿（v0.8.3）", () => {
  it("非法 JSON 与 JSON 模式跨接口恢复", async () => {
    renderExplorer();

    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    await screen.findByLabelText("text");
    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    fireEvent.change(screen.getByLabelText("参数 JSON"), {
      target: { value: "{" },
    });

    await userEvent.click(screen.getByRole("button", { name: /^Prompts/ }));
    await userEvent.click(screen.getByRole("button", { name: /^Tools/ }));

    expect(await screen.findByLabelText("参数 JSON")).toHaveValue("{");
    expect(screen.getByText(/第 1 行/)).toBeInTheDocument();
  });

  it("JSON 模式清空后切走再回来为空", async () => {
    renderExplorer();

    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    await screen.findByLabelText("text");
    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    await userEvent.click(screen.getByTitle("清空当前参数"));

    await userEvent.click(screen.getByRole("button", { name: /^Prompts/ }));
    await userEvent.click(screen.getByRole("button", { name: /^Tools/ }));

    expect(await screen.findByLabelText("text")).toBeInTheDocument();
    expect(screen.queryByLabelText("参数 JSON")).not.toBeInTheDocument();
  });

  it("Prompt 草稿跨页签恢复", async () => {
    renderExplorer();

    await userEvent.click(
      await screen.findByRole("button", { name: /^Prompts/ }),
    );
    await userEvent.click(await screen.findByRole("button", { name: /greet/ }));
    await userEvent.type(await screen.findByLabelText("who"), "Ada");

    await userEvent.click(screen.getByRole("button", { name: /^Tools/ }));
    await userEvent.click(screen.getByRole("button", { name: /^Prompts/ }));

    expect(await screen.findByLabelText("who")).toHaveValue("Ada");
  });

  it("模板变量草稿跨页签恢复", async () => {
    renderExplorer();

    await userEvent.click(
      await screen.findByRole("button", { name: /资源模板/ }),
    );
    await userEvent.click(await screen.findByRole("button", { name: /files/ }));
    await userEvent.type(await screen.findByLabelText("path"), "a.txt");

    await userEvent.click(screen.getByRole("button", { name: /^Tools/ }));
    await userEvent.click(screen.getByRole("button", { name: /资源模板/ }));

    expect(await screen.findByLabelText("path")).toHaveValue("a.txt");
  });
});

describe("Explorer 断线态（v0.8.9）", () => {
  const readyState: ConnectionState = server.state;
  const lostState: ConnectionState = {
    state: "lost",
    reason: "连接已关闭（服务器退出或网络中断）",
    can_reconnect: true,
  };

  it("已缓存能力后失联：保留列表/参数/结果，禁用发送与快捷键，重连后恢复且不自动重发", async () => {
    // 该用例覆盖完整调用/失联/重连链路，放宽超时以适配并发测试环境

    let currentState: ConnectionState = readyState;
    const invokeWithState = ((cmd: string) => {
      switch (cmd) {
        case "list_servers":
          return Promise.resolve([{ ...server, state: currentState }]);
        case "reconnect_server":
          currentState = readyState;
          return Promise.resolve(readyState);
        default:
          return defaultInvoke(cmd);
      }
    }) as typeof invoke;
    invokeMock.mockImplementation(invokeWithState);

    const { client } = renderExplorerWithClient();
    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    const input = await screen.findByLabelText("text");
    await userEvent.type(input, "keep-me");
    await userEvent.click(screen.getByRole("button", { name: "发送调用" }));
    expect(await screen.findByText("成功")).toBeInTheDocument();
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "call_tool",
        expect.objectContaining({ name: "echo" }),
      ),
    );
    const callCountBefore = invokeMock.mock.calls.filter(
      ([cmd]) => cmd === "call_tool",
    ).length;

    act(() => {
      currentState = lostState;
      client.setQueryData(["servers"], [{ ...server, state: lostState }]);
    });

    const banner = await screen.findByRole("status");
    expect(within(banner).getByText(/连接已关闭/)).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: /echo/ }),
    ).toBeInTheDocument();
    expect(await screen.findByLabelText("text")).toHaveValue("keep-me");
    expect(screen.getByText("成功")).toBeInTheDocument();

    const sendButton = screen.getByRole("button", { name: "发送调用" });
    expect(sendButton).toBeDisabled();
    fireEvent.keyDown(await screen.findByLabelText("text"), {
      key: "Enter",
      ctrlKey: true,
    });
    expect(
      invokeMock.mock.calls.filter(([cmd]) => cmd === "call_tool").length,
    ).toBe(callCountBefore);

    await userEvent.click(
      within(screen.getByRole("status")).getByRole("button", { name: "重连" }),
    );
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("reconnect_server", {
        id: "srv-1",
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "发送调用" })).toBeEnabled(),
    );
    expect(
      invokeMock.mock.calls.filter(([cmd]) => cmd === "call_tool").length,
    ).toBe(callCountBefore);
  }, 60_000);

  it("断线时资源模板与提示词操作按钮禁用", async () => {
    let currentState: ConnectionState = readyState;
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd === "list_servers") {
        return Promise.resolve([{ ...server, state: currentState }]);
      }
      return defaultInvoke(cmd);
    }) as typeof invoke);
    const { client } = renderExplorerWithClient();
    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    await screen.findByLabelText("text");
    act(() => {
      currentState = lostState;
      client.setQueryData(["servers"], [{ ...server, state: lostState }]);
    });
    expect(await screen.findByRole("status")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /^资源模板/ }));
    await userEvent.click(await screen.findByRole("button", { name: /files/ }));
    expect(
      screen.getByRole("button", { name: "生成 URI 并读取" }),
    ).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: /^Prompts/ }));
    await userEvent.click(await screen.findByRole("button", { name: /greet/ }));
    expect(screen.getByRole("button", { name: "获取提示词" })).toBeDisabled();
  });

  it("已缓存能力但 capabilities 查询报错且非 ready 时仍保留布局", async () => {
    let currentState: ConnectionState = readyState;
    invokeMock.mockImplementation(((cmd: string) => {
      switch (cmd) {
        case "list_servers":
          return Promise.resolve([{ ...server, state: currentState }]);
        case "get_capabilities":
          if (currentState === readyState) return Promise.resolve(snapshot);
          return Promise.reject(new Error("capability failed"));
        default:
          return defaultInvoke(cmd);
      }
    }) as typeof invoke);

    const { client } = renderExplorerWithClient();
    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    const input = await screen.findByLabelText("text");

    act(() => {
      currentState = lostState;
      client.setQueryData(["servers"], [{ ...server, state: lostState }]);
      void client.invalidateQueries({ queryKey: ["capabilities", "srv-1"] });
    });

    expect(await screen.findByRole("status")).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: /echo/ }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("text")).toBe(input);
    expect(screen.getByRole("button", { name: "发送调用" })).toBeDisabled();
  });

  it("transport_closed 结果显示本地化原因与就近重连，且不自动重发", async () => {
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd === "call_tool") {
        return Promise.resolve({
          id: "call-lost",
          server_id: "srv-1",
          server_name: "Mock Server",
          method: "tools_call",
          target: "echo",
          params: {},
          result: null,
          error: {
            kind: "transport_closed",
            reason: "无法连接服务器 http://127.0.0.1:1/mcp（连接被拒绝）",
          },
          status: "error",
          duration_ms: 5,
          protocol_version: "2026-07-28",
          transport: "http",
          truncated: false,
          size_bytes: 0,
          created_at: "2026-10-20T00:00:00Z",
        });
      }
      return defaultInvoke(cmd);
    }) as typeof invoke);

    renderExplorer();
    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    await userEvent.type(await screen.findByLabelText("text"), "hello");
    await userEvent.click(screen.getByRole("button", { name: "发送调用" }));

    expect(
      await screen.findByText(/调用发送失败：连接可能已断开/),
    ).toBeInTheDocument();
    expect(screen.getByText(/连接已断开：无法连接服务器/)).toBeInTheDocument();
    const callCount = invokeMock.mock.calls.filter(
      ([cmd]) => cmd === "call_tool",
    ).length;
    await userEvent.click(
      within(screen.getByRole("status")).getByRole("button", { name: "重连" }),
    );
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("reconnect_server", {
        id: "srv-1",
      }),
    );
    expect(
      invokeMock.mock.calls.filter(([cmd]) => cmd === "call_tool").length,
    ).toBe(callCount);
  });

  it("http_status / protocol_error 不显示就近重连", async () => {
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd === "call_tool") {
        return Promise.resolve({
          id: "call-400",
          server_id: "srv-1",
          server_name: "Mock Server",
          method: "tools_call",
          target: "echo",
          params: {},
          result: null,
          error: {
            kind: "http_status",
            status: 400,
            message: "服务器返回 HTTP 400：bad request",
          },
          status: "error",
          duration_ms: 5,
          protocol_version: "2026-07-28",
          transport: "http",
          truncated: false,
          size_bytes: 0,
          created_at: "2026-10-20T00:00:00Z",
        });
      }
      return defaultInvoke(cmd);
    }) as typeof invoke);

    renderExplorer();
    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    await userEvent.type(await screen.findByLabelText("text"), "hello");
    await userEvent.click(screen.getByRole("button", { name: "发送调用" }));

    expect(
      await screen.findByText("服务器返回 HTTP 400：bad request"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/调用发送失败：连接可能已断开/),
    ).not.toBeInTheDocument();
  });

  it("首次打开即 disconnected 显示横幅与引导空状态", async () => {
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd === "list_servers") {
        return Promise.resolve([
          { ...server, state: { state: "disconnected" } },
        ]);
      }
      return defaultInvoke(cmd);
    }) as typeof invoke);

    renderExplorer();
    const banner = await screen.findByRole("status");
    expect(
      within(banner).getByRole("button", { name: "连接" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("服务器未连接").length).toBeGreaterThan(0);
    expect(
      screen.queryByRole("button", { name: /echo/ }),
    ).not.toBeInTheDocument();
  });
});

describe("Explorer 参数历史值提示（v0.8.10）", () => {
  function settingsWith(paramHistoryEnabled: boolean) {
    return {
      ...defaultSettings,
      param_history_enabled: paramHistoryEnabled,
    };
  }

  it("聚焦输入框显示历史值，选择后只更新输入不发送", async () => {
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd === "list_param_history") {
        return Promise.resolve({ text: ["历史一", "历史二"] });
      }
      return defaultInvoke(cmd);
    }) as typeof invoke);

    renderExplorer();
    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    const input = await screen.findByLabelText("text");
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "list_param_history",
        expect.objectContaining({
          serverId: "srv-1",
          method: "tools_call",
          target: "echo",
          fields: ["text"],
        }),
      ),
    );

    await userEvent.click(input);
    expect(
      await screen.findByRole("option", { name: "历史一" }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("option", { name: "历史一" }));
    expect(input).toHaveValue("历史一");
    expect(
      invokeMock.mock.calls.filter(([cmd]) => cmd === "call_tool"),
    ).toHaveLength(0);
  });

  it("Prompts 参数同样显示历史值", async () => {
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd === "list_param_history") {
        return Promise.resolve({ who: ["世界"] });
      }
      return defaultInvoke(cmd);
    }) as typeof invoke);

    renderExplorer();
    await userEvent.click(
      await screen.findByRole("button", { name: /^Prompts/ }),
    );
    await userEvent.click(await screen.findByRole("button", { name: /greet/ }));
    const input = await screen.findByLabelText("who");
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "list_param_history",
        expect.objectContaining({
          method: "prompts_get",
          target: "greet",
          fields: ["who"],
        }),
      ),
    );
    await userEvent.click(input);
    expect(
      await screen.findByRole("option", { name: "世界" }),
    ).toBeInTheDocument();
  });

  it("全局开关关闭时不查询也不显示下拉", async () => {
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd === "get_settings") {
        return Promise.resolve(settingsWith(false));
      }
      if (cmd === "list_param_history") {
        return Promise.resolve({ text: ["不应出现"] });
      }
      return defaultInvoke(cmd);
    }) as typeof invoke);

    renderExplorer();
    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    const input = await screen.findByLabelText("text");
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("get_settings"),
    );
    expect(input).not.toHaveAttribute("role");
    await userEvent.click(input);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith(
      "list_param_history",
      expect.anything(),
    );
  });
});

describe("Explorer 参数布局（双列）", () => {
  it("读取全局设置以双列渲染参数表单", async () => {
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd === "get_settings") {
        return Promise.resolve({
          ...defaultSettings,
          param_form_layout: "double",
        });
      }
      return defaultInvoke(cmd);
    }) as typeof invoke);

    const { container } = renderExplorer();
    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    await screen.findByLabelText("text");
    await waitFor(() =>
      expect(container.querySelector(".param-form-grid")).toHaveClass(
        "param-form-grid--double",
      ),
    );
    expect(screen.getByRole("button", { name: "双列" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("工具栏双列开关调用 update_settings 并刷新布局", async () => {
    const saved: Record<string, unknown>[] = [];
    invokeMock.mockImplementation(((
      cmd: string,
      args?: { settings?: Record<string, unknown> },
    ) => {
      if (cmd === "update_settings") {
        const next = args?.settings ?? {};
        saved.push(next);
        return Promise.resolve(next);
      }
      return defaultInvoke(cmd);
    }) as typeof invoke);

    const { container } = renderExplorer();
    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    await screen.findByLabelText("text");
    const toggle = screen.getByRole("button", { name: "双列" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");

    await userEvent.click(toggle);
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toEqual(
      expect.objectContaining({ param_form_layout: "double" }),
    );
    await waitFor(() =>
      expect(container.querySelector(".param-form-grid")).toHaveClass(
        "param-form-grid--double",
      ),
    );
    expect(screen.getByRole("button", { name: "双列" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await userEvent.click(screen.getByRole("button", { name: "双列" }));
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved[1]).toEqual(
      expect.objectContaining({ param_form_layout: "single" }),
    );
    await waitFor(() =>
      expect(container.querySelector(".param-form-grid")).not.toHaveClass(
        "param-form-grid--double",
      ),
    );
  });
});

describe("Explorer 结果最大化与分栏", () => {
  async function sendEcho(text = "hello") {
    renderExplorer();
    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    await userEvent.type(await screen.findByLabelText("text"), text);
    await userEvent.click(screen.getByRole("button", { name: "发送调用" }));
    return screen.findByRole("button", { name: "最大化" });
  }

  it("发送后可将结果最大化，摘要条保留接口信息且编辑状态不丢", async () => {
    await sendEcho("hello");
    expect(
      screen.getByRole("separator", { name: "调整请求区与响应区高度" }),
    ).toBeInTheDocument();
    const input = screen.getByLabelText("text");
    expect(input).toHaveValue("hello");

    await userEvent.click(screen.getByRole("button", { name: "最大化" }));
    expect(screen.getByText("请求：tools/call · echo")).toBeInTheDocument();
    expect(
      screen.queryByRole("separator", { name: "调整请求区与响应区高度" }),
    ).not.toBeInTheDocument();
    expect(input.closest(".hidden")).not.toBeNull();
    expect(screen.getByRole("button", { name: "还原" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await userEvent.click(screen.getByRole("button", { name: "编辑参数" }));
    expect(
      screen.queryByText("请求：tools/call · echo"),
    ).not.toBeInTheDocument();
    expect(input.closest(".hidden")).toBeNull();
    expect(input).toHaveValue("hello");
    expect(
      screen.getByRole("separator", { name: "调整请求区与响应区高度" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "最大化" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("最大化后收起结果仍显示请求表单，展开回到最大化，再还原分栏", async () => {
    await sendEcho("hi");
    await userEvent.click(screen.getByRole("button", { name: "最大化" }));
    expect(
      screen.getByText("请求：tools/call · echo"),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByTitle("收起结果"));
    expect(
      screen.queryByText("请求：tools/call · echo"),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText("text").closest(".hidden")).toBeNull();
    expect(screen.queryByTitle("最大化结果")).not.toBeInTheDocument();
    expect(screen.queryByTitle("还原分栏")).not.toBeInTheDocument();

    await userEvent.click(screen.getByTitle("展开结果"));
    expect(screen.getByText("请求：tools/call · echo")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "还原" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await userEvent.click(screen.getByRole("button", { name: "还原" }));
    expect(
      screen.queryByText("请求：tools/call · echo"),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "最大化" })).toBeInTheDocument();
    expect(
      screen.getByRole("separator", { name: "调整请求区与响应区高度" }),
    ).toBeInTheDocument();
  });

  it("切换标签页或接口后自动回到分栏", async () => {
    await sendEcho("hi");
    await userEvent.click(screen.getByRole("button", { name: "最大化" }));
    expect(screen.getByText("请求：tools/call · echo")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /^Prompts/ }));
    expect(
      screen.queryByText("请求：tools/call · echo"),
    ).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /^Tools/ }));
    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    expect(
      await screen.findByRole("button", { name: "最大化" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByRole("separator", { name: "调整请求区与响应区高度" }),
    ).toBeInTheDocument();
  });

  it("最大化时 Esc 还原分栏，模态浮层或输入控件上的 Esc 不触发", async () => {
    await sendEcho("hi");
    await userEvent.click(screen.getByRole("button", { name: "最大化" }));

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.appendChild(dialog);
    try {
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(screen.getByText("请求：tools/call · echo")).toBeInTheDocument();
    } finally {
      dialog.remove();
    }

    fireEvent.keyDown(screen.getByLabelText("text"), { key: "Escape" });
    expect(screen.getByText("请求：tools/call · echo")).toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(
      screen.queryByText("请求：tools/call · echo"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("separator", { name: "调整请求区与响应区高度" }),
    ).toBeInTheDocument();
  });
});

describe("Explorer 生成用例弹窗", () => {
  it("接口页点击生成用例原地打开弹窗且不跳转", async () => {
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd === "list_test_suites") {
        return Promise.resolve([
          {
            id: "suite-1",
            name: "回归套件",
            server_id: "srv-1",
            server_name: "Mock Server",
            case_count: 0,
            enabled_count: 0,
            baseline_run_id: null,
            last_run_at: null,
            last_run_status: null,
          },
        ]);
      }
      return defaultInvoke(cmd);
    }) as typeof invoke);

    renderExplorer();
    await userEvent.click(await screen.findByRole("button", { name: /echo/ }));
    expect(await screen.findByTestId("explorer-location")).toHaveTextContent(
      "/explorer",
    );

    await userEvent.click(
      await screen.findByRole("button", { name: "生成用例" }),
    );

    expect(await screen.findByText("为 echo 生成用例")).toBeInTheDocument();
    expect(screen.getByText("当前接口")).toBeInTheDocument();
    expect(screen.queryByText("生成范围")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("radio", { name: "指定接口" }),
    ).not.toBeInTheDocument();
    expect(await screen.findByLabelText("保存到套件")).toHaveValue("suite-1");
    expect(screen.getByTestId("explorer-location")).toHaveTextContent(
      "/explorer",
    );
  });
});
