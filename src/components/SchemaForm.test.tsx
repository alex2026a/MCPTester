import { createRef } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SchemaForm, type SchemaFormHandle } from "./SchemaForm";
import { validateAgainstSchema } from "../lib/schema";
import { usePreferenceStore } from "../stores/preferences";

// 真实 CodeMirror 由 JsonEditor.test.tsx 覆盖；这里用 textarea 保持交互测试稳定。
vi.mock("./JsonEditor", async () => {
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

const schema = {
  type: "object",
  properties: {
    text: { type: "string", description: "要回显的文本" },
    count: { type: "number" },
    flag: { type: "boolean" },
    mode: { type: "string", enum: ["fast", "slow"] },
  },
  required: ["text"],
};

describe("SchemaForm", () => {
  beforeEach(() => {
    usePreferenceStore.setState({ requiredFirst: false });
  });

  it("按 Schema 生成基础控件", () => {
    render(<SchemaForm schema={schema} onChange={() => {}} />);
    expect(screen.getByLabelText("text")).toBeInTheDocument();
    expect(screen.getByLabelText("count")).toHaveAttribute("type", "number");
    expect(screen.getByLabelText("flag")).toHaveAttribute("type", "checkbox");
    expect(screen.getByLabelText("mode").tagName).toBe("SELECT");
  });

  it("默认按 Schema 声明顺序渲染，可切换必填优先", async () => {
    const { container } = render(
      <SchemaForm
        schema={{
          type: "object",
          properties: {
            zeta: { type: "string" },
            alpha: { type: "string" },
            middle: { type: "string" },
          },
          required: ["alpha"],
        }}
        onChange={() => {}}
      />,
    );
    const labels = () =>
      [...container.querySelectorAll("[aria-label]")].map((node) =>
        node.getAttribute("aria-label"),
      );
    expect(labels()).toEqual(["zeta", "alpha", "middle"]);

    const toggle = screen.getByRole("button", { name: "必填优先" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(toggle);
    expect(labels()).toEqual(["alpha", "zeta", "middle"]);
    expect(toggle).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(toggle);
    expect(labels()).toEqual(["zeta", "alpha", "middle"]);
  });

  it("JSON 模式不展示必填优先开关", async () => {
    render(<SchemaForm schema={schema} onChange={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    expect(
      screen.queryByRole("button", { name: "必填优先" }),
    ).not.toBeInTheDocument();
  });

  it("参数布局：默认单列，双列短字段并排、长字段整行", () => {
    const layoutSchema = {
      type: "object",
      properties: {
        page: { type: "integer" },
        page_size: { type: "integer" },
        keyword: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        status: { type: "string", enum: ["open", "closed"] },
      },
    };
    const { container, rerender } = render(
      <SchemaForm schema={layoutSchema} onChange={() => {}} />,
    );
    const grid = () => container.querySelector(".param-form-grid");
    expect(grid()).not.toHaveClass("param-form-grid--double");
    expect(
      screen.getByLabelText("page").closest(".param-form-field--wide"),
    ).toBeNull();

    rerender(
      <SchemaForm schema={layoutSchema} onChange={() => {}} layout="double" />,
    );
    expect(grid()).toHaveClass("param-form-grid--double");
    const wide = (key: string) =>
      screen.getByLabelText(key).closest(".param-form-field--wide");
    expect(wide("page")).toBeNull();
    expect(wide("page_size")).toBeNull();
    expect(wide("status")).toBeNull();
    expect(wide("keyword")).not.toBeNull();
    expect(wide("tags")).not.toBeNull();
  });

  it("工具栏双列开关切换布局并仅在表单模式显示", async () => {
    const onLayoutChange = vi.fn();
    const { rerender } = render(
      <SchemaForm
        schema={schema}
        onChange={() => {}}
        onLayoutChange={onLayoutChange}
      />,
    );
    const toggle = screen.getByRole("button", { name: "双列" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(toggle);
    expect(onLayoutChange).toHaveBeenLastCalledWith("double");

    rerender(
      <SchemaForm
        schema={schema}
        onChange={() => {}}
        layout="double"
        onLayoutChange={onLayoutChange}
      />,
    );
    expect(screen.getByRole("button", { name: "双列" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await userEvent.click(screen.getByRole("button", { name: "双列" }));
    expect(onLayoutChange).toHaveBeenLastCalledWith("single");

    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    expect(
      screen.queryByRole("button", { name: "双列" }),
    ).not.toBeInTheDocument();
  });

  it("showHeaderParams 仅对 x-mcp-header 字段显示 HTTP 头徽标", () => {
    const headerSchema = {
      type: "object",
      properties: {
        region: { type: "string", "x-mcp-header": "Region" },
        number: { type: "number", "x-mcp-header": "Number" },
        name: { type: "string" },
      },
    };
    const { rerender } = render(
      <SchemaForm schema={headerSchema} onChange={() => {}} showHeaderParams />,
    );
    const badge = screen.getByText("HTTP 头");
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveAttribute(
      "title",
      expect.stringContaining("Mcp-Param-Region"),
    );
    expect(screen.getAllByText("HTTP 头")).toHaveLength(1);

    rerender(
      <SchemaForm
        schema={headerSchema}
        onChange={() => {}}
        showHeaderParams={false}
      />,
    );
    expect(screen.queryByText("HTTP 头")).not.toBeInTheDocument();
  });

  it("maskSensitive 把敏感字符串渲染为 password", () => {
    render(
      <SchemaForm
        schema={{
          type: "object",
          properties: {
            token: { type: "string" },
            name: { type: "string" },
          },
        }}
        onChange={() => {}}
        maskSensitive
      />,
    );
    expect(screen.getByLabelText("token")).toHaveAttribute("type", "password");
    expect(screen.getByLabelText("name")).toHaveAttribute("type", "text");
  });

  it("fieldHistory 为字符串/数字字段提供历史建议，敏感字段不提供", async () => {
    const onChange = vi.fn();
    render(
      <SchemaForm
        schema={{
          type: "object",
          properties: {
            text: { type: "string" },
            count: { type: "number" },
            token: { type: "string" },
          },
        }}
        onChange={onChange}
        fieldHistory={{
          text: ["hello", "world", "Bearer abc"],
          count: ["42", "bad"],
          token: ["secret-value"],
        }}
      />,
    );
    const text = screen.getByLabelText("text");
    expect(text).toHaveAttribute("role", "combobox");
    await userEvent.click(text);
    expect(screen.getByRole("option", { name: "hello" })).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "Bearer abc" }),
    ).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("option", { name: "hello" }));
    expect(onChange).toHaveBeenLastCalledWith({ text: "hello" });

    const count = screen.getByLabelText("count");
    await userEvent.click(count);
    expect(screen.getByRole("option", { name: "42" })).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "bad" }),
    ).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("option", { name: "42" }));
    expect(onChange).toHaveBeenLastCalledWith({ text: "hello", count: 42 });

    expect(screen.getByLabelText("token")).not.toHaveAttribute("role");
  });

  it("未操作时不提示必填，提交后给出错误", async () => {
    const ref = createRef<SchemaFormHandle>();
    render(<SchemaForm ref={ref} schema={schema} onChange={() => {}} />);

    expect(screen.queryByText("缺少必填参数「text」")).not.toBeInTheDocument();

    let result: ReturnType<SchemaFormHandle["validate"]> | undefined;
    await act(async () => {
      result = ref.current?.validate();
    });

    expect(result?.errors).toEqual(["缺少必填参数「text」"]);
    expect(await screen.findByText("缺少必填参数「text」")).toBeInTheDocument();
  });

  it("输入后回调最新的参数值", async () => {
    const onChange = vi.fn();
    render(<SchemaForm schema={schema} onChange={onChange} />);
    await userEvent.type(screen.getByLabelText("text"), "hi");
    expect(onChange).toHaveBeenLastCalledWith({ text: "hi" });
  });

  it("JSON 模式可切换并解析参数", async () => {
    const onChange = vi.fn();
    render(<SchemaForm schema={schema} onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    const textarea = screen.getByLabelText("参数 JSON");
    await userEvent.clear(textarea);
    await userEvent.type(textarea, '{{"text": "json-mode"}');
    expect(onChange).toHaveBeenLastCalledWith({ text: "json-mode" });
  });

  it("JSON 模式按当前文本校验，解析失败时不回退旧参数", async () => {
    const ref = createRef<SchemaFormHandle>();
    render(<SchemaForm ref={ref} schema={schema} onChange={() => {}} />);

    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    const textarea = screen.getByLabelText("参数 JSON");
    await userEvent.clear(textarea);
    await userEvent.type(textarea, '{{"text": "json-mode", "count": 2}');

    const ok = ref.current?.readValue();
    expect(ok?.parseError).toBeNull();
    expect(ok?.value).toEqual({ text: "json-mode", count: 2 });
    expect(ok?.errors).toEqual([]);

    await userEvent.clear(textarea);
    await userEvent.type(textarea, "{{");
    const broken = ref.current?.readValue();
    expect(broken?.parseError).toBeTruthy();
    expect(broken?.value).toEqual({});
  });

  it("无参数时展示空态", () => {
    render(
      <SchemaForm
        schema={{ type: "object", properties: {}, required: [] }}
        onChange={() => {}}
      />,
    );
    expect(screen.getByText("该接口无参数")).toBeInTheDocument();
  });

  it("必填字段显示标记，失焦后才出现红框", async () => {
    render(<SchemaForm schema={schema} onChange={() => {}} />);
    expect(screen.getAllByText("必填").length).toBeGreaterThan(0);

    const text = screen.getByLabelText("text");
    expect(text).toHaveAttribute("aria-required", "true");
    expect(text).not.toHaveClass("border-red-300");
    expect(screen.queryByText("此参数必填")).not.toBeInTheDocument();
    expect(screen.getByLabelText("count")).not.toHaveAttribute("aria-required");
    expect(screen.getByLabelText("count")).not.toHaveClass("border-red-300");

    await userEvent.click(text);
    await userEvent.tab();

    expect(text).toHaveClass("border-red-300");
    expect(text).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("此参数必填")).toBeInTheDocument();
  });

  it("兼容字段级 required: true", () => {
    const ref = createRef<SchemaFormHandle>();
    render(
      <SchemaForm
        ref={ref}
        schema={{
          type: "object",
          properties: { query: { type: "string", required: true } },
        }}
        onChange={() => {}}
      />,
    );
    expect(screen.getByLabelText("query")).toHaveAttribute(
      "aria-required",
      "true",
    );
    expect(screen.queryByText("缺少必填参数「query」")).not.toBeInTheDocument();

    act(() => {
      ref.current?.validate();
    });
    expect(screen.getByText("缺少必填参数「query」")).toBeInTheDocument();
  });

  it("apply 可回填表单与 JSON 模式，clear 清空并通知", async () => {
    const ref = createRef<SchemaFormHandle>();
    const onChange = vi.fn();
    render(<SchemaForm ref={ref} schema={schema} onChange={onChange} />);

    act(() => ref.current?.apply({ text: "loaded", count: 2 }));
    expect(screen.getByLabelText("text")).toHaveValue("loaded");
    expect(screen.getByLabelText("count")).toHaveValue(2);
    expect(onChange).toHaveBeenLastCalledWith({ text: "loaded", count: 2 });

    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    act(() => ref.current?.apply({ text: "json", count: 3 }));
    expect(screen.getByLabelText("参数 JSON")).toHaveValue(
      JSON.stringify({ text: "json", count: 3 }, null, 2),
    );

    act(() => ref.current?.clear());
    expect(screen.getByLabelText("参数 JSON")).toHaveValue("{}");
    expect(onChange).toHaveBeenLastCalledWith({});
  });

  it("snapshot/restore 可恢复 JSON 非法文本，并只触发一次 onChange", async () => {
    const ref = createRef<SchemaFormHandle>();
    const onChange = vi.fn();
    render(<SchemaForm ref={ref} schema={schema} onChange={onChange} />);

    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    const textarea = screen.getByLabelText("参数 JSON");
    fireEvent.change(textarea, { target: { value: "{{" } });

    let snapshot: ReturnType<SchemaFormHandle["snapshot"]> | undefined;
    act(() => {
      snapshot = ref.current?.snapshot();
    });
    expect(snapshot?.jsonMode).toBe(true);
    expect(snapshot?.jsonText).toBe("{{");

    onChange.mockClear();
    act(() => {
      if (snapshot) ref.current?.restore(snapshot);
    });
    expect(screen.getByLabelText("参数 JSON")).toHaveValue("{{");
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("清空按钮清空当前参数", async () => {
    const onChange = vi.fn();
    render(<SchemaForm schema={schema} onChange={onChange} />);
    await userEvent.type(screen.getByLabelText("text"), "hello");

    await userEvent.click(screen.getByRole("button", { name: "清空" }));
    expect(screen.getByLabelText("text")).toHaveValue("");
    expect(onChange).toHaveBeenLastCalledWith({});
  });

  it("JSON 非法输入也触发 onDirty", async () => {
    const onDirty = vi.fn();
    render(
      <SchemaForm schema={schema} onChange={() => {}} onDirty={onDirty} />,
    );

    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    const textarea = screen.getByLabelText("参数 JSON");
    await userEvent.clear(textarea);
    await userEvent.type(textarea, "{{");
    expect(onDirty).toHaveBeenCalled();
  });

  it("校验函数覆盖必填/类型/枚举", () => {
    expect(validateAgainstSchema(schema, { text: "x" })).toEqual([]);
    expect(validateAgainstSchema(schema, { text: "x", count: "no" })).toEqual([
      "参数「count」应为数字",
    ]);
    expect(validateAgainstSchema(schema, { text: "x", mode: "other" })).toEqual(
      ["参数「mode」必须是以下值之一：fast / slow"],
    );
  });

  it("进入 JSON 模式生成必填骨架且不触发 onChange", async () => {
    const onChange = vi.fn();
    render(<SchemaForm schema={schema} onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    expect(screen.getByLabelText("参数 JSON")).toHaveValue(
      JSON.stringify({ text: "" }, null, 2),
    );
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText(/已按 Schema 补全必填字段/)).toBeInTheDocument();
  });

  it("已有值只补缺失必填，不覆盖已有值", async () => {
    const onChange = vi.fn();
    render(
      <SchemaForm
        schema={schema}
        initial={{ flag: true, count: 2 }}
        onChange={onChange}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    expect(screen.getByLabelText("参数 JSON")).toHaveValue(
      JSON.stringify({ flag: true, count: 2, text: "" }, null, 2),
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  it("未编辑骨架切回表单不提交占位值", async () => {
    const onChange = vi.fn();
    render(<SchemaForm schema={schema} onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    onChange.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "表单模式" }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByLabelText("text")).toHaveValue("");
  });

  it("补全必填 / 插入可选 / 格式化", async () => {
    const onChange = vi.fn();
    render(<SchemaForm schema={schema} onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    const textarea = screen.getByLabelText("参数 JSON");
    fireEvent.change(textarea, { target: { value: "{}" } });
    onChange.mockClear();

    await userEvent.click(screen.getByRole("button", { name: "补全必填" }));
    expect(textarea).toHaveValue(JSON.stringify({ text: "" }, null, 2));
    expect(onChange).toHaveBeenLastCalledWith({ text: "" });

    await userEvent.click(screen.getByRole("button", { name: "插入可选" }));
    expect(JSON.parse((textarea as HTMLTextAreaElement).value)).toEqual({
      text: "",
      count: null,
      flag: null,
      mode: "",
    });

    onChange.mockClear();
    fireEvent.change(textarea, { target: { value: '{"text":"x"}' } });
    onChange.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "格式化" }));
    expect(textarea).toHaveValue(JSON.stringify({ text: "x" }, null, 2));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("插入可选后 validate 返回空可选参数并显示提示", async () => {
    const ref = createRef<SchemaFormHandle>();
    render(<SchemaForm ref={ref} schema={schema} onChange={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    const textarea = screen.getByLabelText("参数 JSON");
    fireEvent.change(textarea, {
      target: { value: '{"text":"x","count":null}' },
    });

    let result: ReturnType<SchemaFormHandle["validate"]> | undefined;
    act(() => {
      result = ref.current?.validate();
    });
    expect(result?.errors).toEqual([]);
    expect(result?.emptyOptionalKeys).toEqual(["count"]);
    expect(screen.getByText(/可选参数「count」为空/)).toBeInTheDocument();
  });

  it("必填 number 清空后切 JSON 仍补回 null", async () => {
    render(
      <SchemaForm
        schema={{
          type: "object",
          properties: { count: { type: "number" } },
          required: ["count"],
        }}
        initial={{ count: undefined }}
        onChange={() => {}}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    expect(screen.getByLabelText("参数 JSON")).toHaveValue(
      JSON.stringify({ count: null }, null, 2),
    );
  });

  it("必填 array/object 骨架为 null，校验报缺失", async () => {
    const ref = createRef<SchemaFormHandle>();
    render(
      <SchemaForm
        ref={ref}
        schema={{
          type: "object",
          properties: {
            tags: { type: "array", items: { type: "string" } },
            filter: { type: "object", properties: {} },
          },
          required: ["tags", "filter"],
        }}
        onChange={() => {}}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    expect(screen.getByLabelText("参数 JSON")).toHaveValue(
      JSON.stringify({ tags: null, filter: null }, null, 2),
    );
    const result = ref.current?.readValue();
    expect(result?.errors).toEqual([
      "缺少必填参数「tags」",
      "缺少必填参数「filter」",
    ]);
  });

  it("解析错误显示行列", async () => {
    const ref = createRef<SchemaFormHandle>();
    render(<SchemaForm ref={ref} schema={schema} onChange={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    const textarea = screen.getByLabelText("参数 JSON");
    fireEvent.change(textarea, { target: { value: '{"text":}' } });
    let result: ReturnType<SchemaFormHandle["validate"]> | undefined;
    act(() => {
      result = ref.current?.validate();
    });
    expect(result?.parseError).toMatch(/第 1 行/);
    expect(screen.getByText(/第 1 行/)).toBeInTheDocument();
  });

  it("参数速查展示类型、必填、枚举与描述", async () => {
    render(<SchemaForm schema={schema} onChange={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    await userEvent.click(screen.getByText(/参数速查/));

    expect(screen.getByText("要回显的文本")).toBeInTheDocument();
    expect(screen.getByText("可选值：fast / slow")).toBeInTheDocument();
    expect(screen.getAllByText("可选").length).toBeGreaterThan(0);
    expect(screen.getAllByText("必填").length).toBeGreaterThan(0);
  });

  it("速查插入缺失字段，已存在字段禁用", async () => {
    render(<SchemaForm schema={schema} onChange={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    await userEvent.click(screen.getByText(/参数速查/));

    await userEvent.click(
      screen.getByRole("button", { name: "插入参数 count" }),
    );
    expect(
      JSON.parse(
        (screen.getByLabelText("参数 JSON") as HTMLTextAreaElement).value,
      ),
    ).toEqual({ text: "", count: null });

    const existing = screen.getByRole("button", { name: "text 已存在" });
    expect(existing).toBeDisabled();
  });

  it("JSON 非法时速查插入禁用并提示", async () => {
    render(<SchemaForm schema={schema} onChange={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    fireEvent.change(screen.getByLabelText("参数 JSON"), {
      target: { value: "{" },
    });
    await userEvent.click(screen.getByText(/参数速查/));

    expect(screen.getByText("先修复 JSON 解析错误再插入")).toBeInTheDocument();
    const insertButtons = screen.getAllByRole("button", {
      name: "先修复 JSON 解析错误再插入",
    });
    expect(insertButtons.length).toBeGreaterThan(0);
    for (const button of insertButtons) {
      expect(button).toBeDisabled();
    }
  });

  it("复制参数名成功与失败", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    try {
      render(<SchemaForm schema={schema} onChange={() => {}} />);
      await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
      await userEvent.click(screen.getByText(/参数速查/));

      await userEvent.click(
        screen.getByRole("button", { name: "复制参数名 count" }),
      );
      await waitFor(() => expect(writeText).toHaveBeenCalledWith("count"));
      expect(await screen.findByText("已复制")).toBeInTheDocument();

      writeText.mockRejectedValueOnce(new Error("denied"));
      await userEvent.click(
        screen.getByRole("button", { name: "复制参数名 text" }),
      );
      expect(await screen.findByText("复制失败")).toBeInTheDocument();
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: undefined,
      });
    }
  });

  it("展示默认值、示例与固定值", async () => {
    render(
      <SchemaForm
        schema={{
          type: "object",
          properties: {
            text: { type: "string", default: "hello", examples: ["world"] },
            fixed: { const: "only" },
            obj: { type: "object", default: { a: 1 } },
          },
          required: ["text", "fixed"],
        }}
        onChange={() => {}}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    await userEvent.click(screen.getByText(/参数速查/));

    expect(screen.getByText("默认值：hello")).toBeInTheDocument();
    expect(screen.getByText("示例：world")).toBeInTheDocument();
    expect(screen.getByText("固定值：only")).toBeInTheDocument();
    expect(screen.getByText('默认值：{"a":1}')).toBeInTheDocument();
  });

  it("onDraftChange 上报表单/JSON/清空", async () => {
    const onDraftChange = vi.fn();
    render(
      <SchemaForm
        schema={schema}
        onChange={() => {}}
        onDraftChange={onDraftChange}
      />,
    );

    await userEvent.type(screen.getByLabelText("text"), "hi");
    expect(onDraftChange).toHaveBeenLastCalledWith({
      args: { text: "hi" },
      jsonText: undefined,
      jsonMode: false,
    });

    await userEvent.click(screen.getByRole("button", { name: "JSON 模式" }));
    expect(onDraftChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        args: { text: "hi" },
        jsonMode: true,
        jsonText: expect.any(String),
      }),
    );

    fireEvent.change(screen.getByLabelText("参数 JSON"), {
      target: { value: '{"text":"x"}' },
    });
    expect(onDraftChange).toHaveBeenLastCalledWith({
      args: { text: "x" },
      jsonText: '{"text":"x"}',
      jsonMode: true,
    });

    await userEvent.click(screen.getByRole("button", { name: "表单模式" }));
    expect(onDraftChange).toHaveBeenLastCalledWith({
      args: { text: "x" },
      jsonText: undefined,
      jsonMode: false,
    });

    await userEvent.click(screen.getByRole("button", { name: "清空" }));
    expect(onDraftChange).toHaveBeenLastCalledWith({
      args: {},
      jsonText: undefined,
      jsonMode: false,
    });
  });

  it("恢复 initialJsonText / initialJsonMode", async () => {
    const text = JSON.stringify({ text: "x" }, null, 2);
    render(
      <SchemaForm
        schema={schema}
        onChange={() => {}}
        initial={{ text: "x" }}
        initialJsonText={text}
        initialJsonMode
      />,
    );
    expect(screen.getByLabelText("参数 JSON")).toHaveValue(text);
    await userEvent.click(screen.getByRole("button", { name: "表单模式" }));
    expect(screen.getByLabelText("text")).toHaveValue("x");
  });

  it("恢复非法原文后立即显示错误并可 validate", async () => {
    const ref = createRef<SchemaFormHandle>();
    render(
      <SchemaForm
        ref={ref}
        schema={schema}
        onChange={() => {}}
        initialJsonText='{"text":}'
        initialJsonMode
      />,
    );
    expect(screen.getByText(/第 1 行/)).toBeInTheDocument();

    let result: ReturnType<SchemaFormHandle["validate"]> | undefined;
    act(() => {
      result = ref.current?.validate();
    });
    expect(result?.parseError).toMatch(/第 1 行/);
  });
});
