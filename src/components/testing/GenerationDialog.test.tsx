import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { GenerationDialog } from "./GenerationDialog";
import {
  readLastGenerationSuiteId,
  rememberGenerationSuiteId,
} from "../../lib/generationSuite";
import { useToastStore } from "../../stores/toast";
import type { CapabilitySnapshot } from "../../types/models";
import type {
  GenerationOptions,
  GenerationPreview,
  GenerationTarget,
  TestSuiteSummary,
} from "../../types/testing";

const invokeMock = vi.mocked(invoke);

const capabilities: CapabilitySnapshot = {
  server_id: "srv-1",
  tools: [
    {
      name: "echo",
      title: null,
      description: "回显文本",
      input_schema: null,
      output_schema: null,
      annotations: null,
    },
    {
      name: "greet",
      title: null,
      description: "问候",
      input_schema: null,
      output_schema: null,
      annotations: null,
    },
  ],
  resources: [
    {
      uri: "mock://doc/readme",
      name: "readme",
      title: null,
      description: "说明文档",
      mime_type: null,
      size: null,
      annotations: null,
    },
  ],
  resource_templates: [
    {
      uri_template: "mock://item/{id}",
      name: "item",
      title: null,
      description: null,
      mime_type: null,
    },
  ],
  prompts: [
    {
      name: "welcome",
      title: null,
      description: "欢迎语",
      arguments: [],
    },
  ],
  fetched_at: "2026-12-26T00:00:00Z",
  stale: false,
  warnings: [],
};

const preview: GenerationPreview = {
  server_id: "srv-1",
  capability_hash: "a".repeat(32),
  capability_snapshot: '{"server_id":"srv-1","tools":[]}',
  warnings: ["示例提示"],
  stats: {
    total: 1,
    positive: 1,
    boundary: 0,
    negative: 0,
    resources: 0,
    prompts: 0,
    read_only: 1,
    write: 0,
    destructive: 0,
    unknown: 0,
  },
  cases: [
    {
      name: "echo · 正向基线",
      description: "",
      method: "tools_call",
      target: "echo",
      arguments: { text: "hi" },
      expect: { outcome: "success", accept_as_warning: true },
      assertions: [],
      tags: ["positive", "needs-review", "custom:tag"],
      priority: "p0",
      risk: "read_only",
      source: "schema",
      generation_note: "required text",
      enabled: true,
      timeout_secs: null,
      retry_count: 0,
    },
  ],
};

const multiPreview: GenerationPreview = {
  ...preview,
  warnings: [],
  stats: {
    total: 6,
    positive: 2,
    boundary: 1,
    negative: 3,
    resources: 1,
    prompts: 1,
    read_only: 4,
    write: 1,
    destructive: 0,
    unknown: 1,
  },
  cases: [
    {
      ...preview.cases[0],
      name: "echo · 正向基线",
      target: "echo",
      method: "tools_call",
      tags: ["positive", "custom:tag"],
      risk: "read_only",
    },
    {
      ...preview.cases[0],
      name: "echo · 边界 · q=1",
      target: "echo",
      method: "tools_call",
      tags: ["boundary:min", "boundary"],
      risk: "read_only",
    },
    {
      ...preview.cases[0],
      name: "greet · 负向 · 缺少必填",
      target: "greet",
      method: "tools_call",
      tags: ["negative:missing_required", "negative"],
      risk: "write",
    },
    {
      ...preview.cases[0],
      name: "welcome · 负向 · 缺少参数",
      target: "welcome",
      method: "prompts_get",
      tags: ["negative:missing_required", "prompt"],
      risk: "read_only",
    },
    {
      ...preview.cases[0],
      name: "资源 · 非法 URI",
      target: "mcp://invalid/mcptester",
      method: "resources_read",
      tags: ["negative:missing_required", "resource:invalid_uri"],
      risk: "read_only",
    },
    {
      ...preview.cases[0],
      name: "echo · 自定义",
      target: "echo",
      method: "tools_call",
      tags: ["custom:tag"],
      risk: "unknown",
    },
  ],
};

const suites: TestSuiteSummary[] = [
  {
    id: "suite-1",
    name: "回归套件",
    server_id: "srv-1",
    server_name: "Mock Server",
    case_count: 1,
    enabled_count: 1,
    baseline_run_id: null,
    last_run_at: "2026-12-25T00:00:00Z",
    last_run_status: "completed",
  },
  {
    id: "suite-2",
    name: "冒烟套件",
    server_id: "srv-1",
    server_name: "Mock Server",
    case_count: 2,
    enabled_count: 2,
    baseline_run_id: null,
    last_run_at: "2026-12-26T00:00:00Z",
    last_run_status: "completed",
  },
];

function mockGenerate(result: GenerationPreview) {
  invokeMock.mockImplementation(((cmd: string) => {
    switch (cmd) {
      case "get_capabilities":
        return Promise.resolve(capabilities);
      case "list_test_suites":
        return Promise.resolve(suites);
      case "generate_test_cases":
        return Promise.resolve(result);
      case "save_generated_cases":
        return Promise.resolve([]);
      default:
        return Promise.resolve(null);
    }
  }) as never);
}

function rowCheckbox(name: string): HTMLInputElement {
  const row = screen.getByText(name).closest("tr");
  if (!row) throw new Error(`找不到用例行：${name}`);
  return within(row).getByRole("checkbox") as HTMLInputElement;
}

function renderDialog(props?: {
  suiteId?: string | null;
  lockedTarget?: GenerationTarget | null;
  onViewCases?: (suiteId: string) => void;
  onManageSuites?: () => void;
}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const suiteId =
    props && "suiteId" in props ? props.suiteId : "suite-1";
  return render(
    <QueryClientProvider client={client}>
      <GenerationDialog
        serverId="srv-1"
        suiteId={suiteId}
        lockedTarget={props?.lockedTarget}
        onClose={() => {}}
        onSaved={() => {}}
        onViewCases={props?.onViewCases}
        onManageSuites={props?.onManageSuites}
      />
    </QueryClientProvider>,
  );
}

async function expandScope() {
  await userEvent.click(
    screen.getByRole("button", { name: /^全部接口/ }),
  );
}

function lastGenerateOptions(): GenerationOptions {
  const calls = invokeMock.mock.calls.filter(
    ([cmd]) => cmd === "generate_test_cases",
  );
  const last = calls[calls.length - 1];
  if (!last) throw new Error("未调用 generate_test_cases");
  return (last[1] as { options: GenerationOptions }).options;
}

beforeEach(() => {
  localStorage.clear();
  useToastStore.setState({ toasts: [] });
  invokeMock.mockReset();
  invokeMock.mockImplementation(((cmd: string) => {
    switch (cmd) {
      case "get_capabilities":
        return Promise.resolve(capabilities);
      case "list_test_suites":
        return Promise.resolve(suites);
      case "generate_test_cases":
        return Promise.resolve(preview);
      case "save_generated_cases":
        return Promise.resolve([
          { ...preview.cases[0], id: "case-1", suite_id: "suite-1" },
        ]);
      default:
        return Promise.resolve(null);
    }
  }) as never);
});

describe("GenerationDialog", () => {
  it("生成预览并保存所选用例", async () => {
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "生成预览" }));

    const row = (await screen.findByText("echo · 正向基线")).closest("tr");
    expect(row).not.toBeNull();
    if (!row) throw new Error("找不到预览行");
    expect(screen.getByText(/共 1 条/)).toBeInTheDocument();
    expect(screen.getByText("示例提示")).toBeInTheDocument();
    expect(within(row).getByText("工具调用")).toBeInTheDocument();
    expect(within(row).getByText("只读")).toBeInTheDocument();
    expect(within(row).getByText("正向")).toBeInTheDocument();
    expect(within(row).getByText("需复核")).toBeInTheDocument();
    expect(within(row).getByText("custom:tag")).toBeInTheDocument();
    expect(within(row).getByTitle("positive")).toBeInTheDocument();
    expect(screen.queryByText("read_only")).not.toBeInTheDocument();
    expect(screen.queryByText("tools_call")).not.toBeInTheDocument();
    expect(screen.queryByText("needs-review")).not.toBeInTheDocument();
    expect(lastGenerateOptions()).toMatchObject({
      target: null,
      scope: "all",
      targets: null,
      include_resources: true,
      include_prompts: true,
    });

    await userEvent.click(screen.getByRole("button", { name: "接受所选" }));
    expect(invokeMock).toHaveBeenCalledWith(
      "save_generated_cases",
      expect.objectContaining({
        suiteId: "suite-1",
        capabilityHash: preview.capability_hash,
        capabilitySnapshot: preview.capability_snapshot,
      }),
    );
  });

  it("指定接口模式仅发送所选目标并强制包含资源与提示词", async () => {
    renderDialog();
    await expandScope();
    await userEvent.click(screen.getByRole("radio", { name: "指定接口" }));

    const echo = await screen.findByRole("checkbox", { name: "echo" });
    const resources = screen.getByRole("checkbox", { name: "资源" });
    const prompts = screen.getByRole("checkbox", { name: "提示词" });
    expect(resources).toBeDisabled();
    expect(resources).toBeChecked();
    expect(prompts).toBeDisabled();
    expect(prompts).toBeChecked();

    await userEvent.click(echo);
    expect(screen.getByText("已选 1 个接口")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "生成预览" }));
    expect(await screen.findByText("echo · 正向基线")).toBeInTheDocument();
    expect(lastGenerateOptions()).toMatchObject({
      target: null,
      scope: "all",
      targets: [{ method: "tools_call", target: "echo" }],
      include_resources: true,
      include_prompts: true,
    });

    await userEvent.click(screen.getByRole("radio", { name: "全部接口" }));
    expect(screen.getByRole("checkbox", { name: "资源" })).toBeEnabled();
    await userEvent.click(screen.getByRole("checkbox", { name: "资源" }));
    await userEvent.click(screen.getByRole("button", { name: "重新生成" }));
    await screen.findByText("echo · 正向基线");
    expect(lastGenerateOptions()).toMatchObject({
      target: null,
      scope: "all",
      targets: null,
      include_resources: false,
      include_prompts: true,
    });
  });

  it("接口列表支持搜索与全选当前列表", async () => {
    renderDialog();
    await expandScope();
    await userEvent.click(screen.getByRole("radio", { name: "指定接口" }));
    await screen.findByRole("checkbox", { name: "echo" });

    const search = screen.getByLabelText("搜索接口名称、URI 或描述");
    await userEvent.type(search, "greet");
    expect(
      screen.queryByRole("checkbox", { name: "echo" }),
    ).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "全选当前列表" }),
    );
    expect(screen.getByText("已选 1 个接口")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "greet" })).toBeChecked();

    await userEvent.click(screen.getByRole("button", { name: "清空选择" }));
    expect(screen.getByText("已选 0 个接口")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "greet" })).not.toBeChecked();
  });

  it("锁定目标时隐藏生成范围并默认选中最近运行的套件", async () => {
    const onViewCases = vi.fn();
    renderDialog({
      suiteId: null,
      lockedTarget: { method: "tools_call", target: "echo" },
      onViewCases,
    });
    expect(await screen.findByText("当前接口")).toBeInTheDocument();
    expect(screen.queryByText("生成范围")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("radio", { name: "指定接口" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("checkbox", { name: "资源" }),
    ).not.toBeInTheDocument();
    const suiteSelect = await screen.findByLabelText("保存到套件");
    expect(suiteSelect).toHaveValue("suite-2");

    await userEvent.click(screen.getByRole("button", { name: "生成预览" }));
    await screen.findByText("echo · 正向基线");
    expect(lastGenerateOptions()).toMatchObject({
      target: null,
      scope: "all",
      targets: [{ method: "tools_call", target: "echo" }],
      include_resources: true,
      include_prompts: true,
    });

    await userEvent.click(screen.getByRole("button", { name: "接受所选" }));
    expect(invokeMock).toHaveBeenCalledWith(
      "save_generated_cases",
      expect.objectContaining({ suiteId: "suite-2" }),
    );
    expect(readLastGenerationSuiteId("srv-1")).toBe("suite-2");
    const toast = useToastStore
      .getState()
      .toasts.find((item) => item.action?.label === "查看用例");
    expect(toast?.action).toBeTruthy();
    toast?.action?.run();
    expect(onViewCases).toHaveBeenCalledWith("suite-2");
  });

  it("锁定目标时记住上次选择并优先于最近运行与列表顺序", async () => {
    rememberGenerationSuiteId("srv-1", "suite-1");
    renderDialog({
      suiteId: null,
      lockedTarget: { method: "tools_call", target: "echo" },
    });
    const suiteSelect = await screen.findByLabelText("保存到套件");
    expect(suiteSelect).toHaveValue("suite-1");
    await userEvent.selectOptions(suiteSelect, "suite-2");
    expect(readLastGenerationSuiteId("srv-1")).toBe("suite-2");
  });

  it("锁定目标时套件加载失败可重试，无套件可跳转新建", async () => {
    let attempts = 0;
    const onManageSuites = vi.fn();
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd === "list_test_suites") {
        attempts += 1;
        return attempts === 1
          ? Promise.reject(new Error("套件加载失败"))
          : Promise.resolve([]);
      }
      if (cmd === "generate_test_cases") return Promise.resolve(preview);
      return Promise.resolve(null);
    }) as never);

    renderDialog({
      suiteId: null,
      lockedTarget: { method: "tools_call", target: "echo" },
      onManageSuites,
    });
    expect(
      await screen.findByText("加载套件列表失败"),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(
      await screen.findByText("该服务器暂无测试套件"),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "去用例页新建" }),
    );
    expect(onManageSuites).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "生成预览" }));
    expect(await screen.findByText("echo · 正向基线")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "接受所选" })).toBeDisabled();
  });

  it("生成范围与高级选项默认折叠", async () => {
    renderDialog();
    expect(
      await screen.findByRole("button", {
        name: "全部接口（2 工具 · 1 资源 · 1 模板 · 1 提示词）",
      }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.queryByRole("radio", { name: "指定接口" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText("每工具上限")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("随机种子")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("checkbox", { name: "使用历史成功参数" }),
    ).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "高级选项" }));
    expect(screen.getByLabelText("每工具上限")).toBeInTheDocument();
    expect(screen.getByLabelText("随机种子")).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "使用历史成功参数" }),
    ).toBeInTheDocument();
  });

  it("指定接口未选择任何接口时禁用生成并提示", async () => {
    renderDialog();
    await expandScope();
    await userEvent.click(screen.getByRole("radio", { name: "指定接口" }));
    await screen.findByRole("checkbox", { name: "echo" });

    const generateButton = screen.getByRole("button", { name: "生成预览" });
    expect(generateButton).toBeDisabled();
    expect(screen.getByText("请至少选择一个接口")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: "echo" }));
    expect(generateButton).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "清空选择" }));
    expect(generateButton).toBeDisabled();
  });

  it("接口列表加载中显示加载态", async () => {
    let resolveCapabilities!: (value: CapabilitySnapshot) => void;
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd === "get_capabilities") {
        return new Promise<CapabilitySnapshot>((resolve) => {
          resolveCapabilities = resolve;
        });
      }
      if (cmd === "generate_test_cases") return Promise.resolve(preview);
      return Promise.resolve(null);
    }) as never);

    renderDialog();
    await expandScope();
    await userEvent.click(screen.getByRole("radio", { name: "指定接口" }));
    expect(screen.getByText("正在加载接口列表…")).toBeInTheDocument();
    await act(async () => {
      resolveCapabilities(capabilities);
    });
    expect(
      await screen.findByRole("checkbox", { name: "echo" }),
    ).toBeInTheDocument();
  });

  it("接口列表加载失败后可重试", async () => {
    let attempts = 0;
    invokeMock.mockImplementation(((cmd: string) => {
      if (cmd === "get_capabilities") {
        attempts += 1;
        return attempts === 1
          ? Promise.reject(new Error("能力加载失败"))
          : Promise.resolve(capabilities);
      }
      if (cmd === "generate_test_cases") return Promise.resolve(preview);
      return Promise.resolve(null);
    }) as never);

    renderDialog();
    await expandScope();
    await userEvent.click(screen.getByRole("radio", { name: "指定接口" }));
    expect(
      await screen.findByText("加载接口列表失败"),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(
      await screen.findByRole("checkbox", { name: "echo" }),
    ).toBeInTheDocument();
  });

  it("预览支持关键词/接口/类别/风险筛选与组合筛选", async () => {
    mockGenerate(multiPreview);
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "生成预览" }));
    expect(await screen.findByText("echo · 正向基线")).toBeInTheDocument();
    expect(screen.getByText("资源 · 非法 URI")).toBeInTheDocument();

    const keyword = screen.getByLabelText("搜索名称、目标或备注");
    await userEvent.type(keyword, "边界");
    expect(screen.getByText("echo · 边界 · q=1")).toBeInTheDocument();
    expect(screen.queryByText("echo · 正向基线")).not.toBeInTheDocument();
    expect(screen.getByText("筛选结果 1 / 6")).toBeInTheDocument();
    expect(
      screen.queryByText(/生成参数已变更/),
    ).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(screen.getByText("echo · 正向基线")).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText("类别"), "negative");
    expect(screen.getByText("greet · 负向 · 缺少必填")).toBeInTheDocument();
    expect(screen.getByText("welcome · 负向 · 缺少参数")).toBeInTheDocument();
    expect(screen.getByText("资源 · 非法 URI")).toBeInTheDocument();
    expect(screen.queryByText("echo · 正向基线")).not.toBeInTheDocument();
    expect(screen.getByText("筛选结果 3 / 6")).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText("风险"), "write");
    expect(screen.getByText("greet · 负向 · 缺少必填")).toBeInTheDocument();
    expect(screen.queryByText("welcome · 负向 · 缺少参数")).not.toBeInTheDocument();
    expect(screen.getByText("筛选结果 1 / 6")).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText("风险"), "all");
    await userEvent.selectOptions(screen.getByLabelText("类别"), "all");
    await userEvent.selectOptions(
      screen.getByLabelText("接口"),
      screen.getByRole("option", { name: "工具调用 · greet" }),
    );
    expect(screen.getByText("greet · 负向 · 缺少必填")).toBeInTheDocument();
    expect(screen.queryByText("echo · 正向基线")).not.toBeInTheDocument();

    await userEvent.type(keyword, "不存在");
    expect(screen.getByText("没有符合筛选的用例")).toBeInTheDocument();
    expect(screen.getByText("筛选结果 0 / 6")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(screen.getByText("echo · 正向基线")).toBeInTheDocument();
  });

  it("类别按标签成员判定且未知标签可被关键词命中", async () => {
    mockGenerate(multiPreview);
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "生成预览" }));
    await screen.findByText("echo · 正向基线");

    await userEvent.selectOptions(screen.getByLabelText("类别"), "prompt");
    expect(screen.getByText("welcome · 负向 · 缺少参数")).toBeInTheDocument();
    expect(screen.queryByText("greet · 负向 · 缺少必填")).not.toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText("类别"), "resource");
    expect(screen.getByText("资源 · 非法 URI")).toBeInTheDocument();
    expect(screen.queryByText("echo · 正向基线")).not.toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText("类别"), "negative");
    expect(screen.getByText("welcome · 负向 · 缺少参数")).toBeInTheDocument();
    expect(screen.getByText("资源 · 非法 URI")).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText("类别"), "all");
    expect(screen.getByText("echo · 自定义")).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText("类别"), "positive");
    expect(screen.queryByText("echo · 自定义")).not.toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText("类别"), "all");
    await userEvent.type(
      screen.getByLabelText("搜索名称、目标或备注"),
      "custom:tag",
    );
    expect(screen.getByText("echo · 正向基线")).toBeInTheDocument();
    expect(screen.getByText("echo · 自定义")).toBeInTheDocument();
    expect(screen.getByText("筛选结果 2 / 6")).toBeInTheDocument();
  });

  it("筛选内全选只影响可见行并保留隐藏已选", async () => {
    mockGenerate(multiPreview);
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "生成预览" }));
    await screen.findByText("echo · 正向基线");
    expect(screen.getByText("已选 6 / 6")).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText("类别"), "negative");
    expect(
      screen.getByRole("button", { name: "取消全选当前筛选" }),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "取消全选当前筛选" }),
    );
    expect(screen.getByText("已选 3 / 6")).toBeInTheDocument();
    expect(rowCheckbox("greet · 负向 · 缺少必填")).not.toBeChecked();
    expect(rowCheckbox("welcome · 负向 · 缺少参数")).not.toBeChecked();
    expect(rowCheckbox("资源 · 非法 URI")).not.toBeChecked();

    await userEvent.click(
      screen.getByRole("button", { name: "全选当前筛选" }),
    );
    expect(screen.getByText("已选 6 / 6")).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: "取消全选当前筛选" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(screen.getByText("echo · 正向基线")).toBeInTheDocument();
    expect(rowCheckbox("echo · 正向基线")).toBeChecked();
    expect(rowCheckbox("echo · 边界 · q=1")).toBeChecked();
    expect(rowCheckbox("echo · 自定义")).toBeChecked();
    expect(rowCheckbox("greet · 负向 · 缺少必填")).not.toBeChecked();
    expect(screen.getByText("已选 3 / 6")).toBeInTheDocument();
  });

  it("选项变更后预览过期且重新生成清空筛选并全选", async () => {
    mockGenerate(multiPreview);
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "生成预览" }));
    await screen.findByText("echo · 正向基线");

    await userEvent.selectOptions(screen.getByLabelText("类别"), "negative");
    expect(screen.getByText("筛选结果 3 / 6")).toBeInTheDocument();
    const accept = screen.getByRole("button", { name: "接受所选" });
    expect(accept).toBeEnabled();
    expect(screen.queryByText(/生成参数已变更/)).not.toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText("档位"), "thorough");
    expect(
      screen.getByText("生成参数已变更，请点击“重新生成”后再接受用例"),
    ).toBeInTheDocument();
    expect(accept).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "重新生成" }));
    await screen.findByText("echo · 正向基线");
    expect(
      screen.queryByText(/生成参数已变更/),
    ).not.toBeInTheDocument();
    expect(accept).toBeEnabled();
    expect(screen.getByLabelText("类别")).toHaveValue("all");
    expect(screen.queryByText(/筛选结果/)).not.toBeInTheDocument();
    expect(screen.getByText("已选 6 / 6")).toBeInTheDocument();
    expect(lastGenerateOptions().profile).toBe("thorough");
  });
});
