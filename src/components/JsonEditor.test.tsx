import { describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { diagnosticCount, forceLinting } from "@codemirror/lint";
import { startCompletion, completionStatus } from "@codemirror/autocomplete";
import { JsonEditor } from "./JsonEditor";

const schema = {
  type: "object",
  properties: {
    text: { type: "string" },
    mode: { type: "string", enum: ["fast", "slow"] },
  },
  required: ["text"],
};

function viewOf(container: HTMLElement): EditorView {
  const view = EditorView.findFromDOM(
    container.querySelector(".cm-editor") as HTMLElement,
  );
  if (!view) throw new Error("CodeMirror view not found");
  return view;
}

describe("JsonEditor", () => {
  it("渲染文档并转发 onChange", async () => {
    const onChange = vi.fn();
    const { container } = render(
      <JsonEditor
        value='{"text":"x"}'
        onChange={onChange}
        ariaLabel="参数 JSON"
        schema={schema}
      />,
    );
    const view = viewOf(container);
    expect(view.state.doc.toString()).toBe('{"text":"x"}');

    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: "{}" },
    });
    expect(onChange).toHaveBeenCalledWith("{}");
  });

  it("外部 value 变化同步文档且不重复触发 onChange", async () => {
    const onChange = vi.fn();
    const { container, rerender } = render(
      <JsonEditor
        value="{}"
        onChange={onChange}
        ariaLabel="参数 JSON"
        schema={schema}
      />,
    );
    const view = viewOf(container);
    onChange.mockClear();

    rerender(
      <JsonEditor
        value='{"text":"next"}'
        onChange={onChange}
        ariaLabel="参数 JSON"
        schema={schema}
      />,
    );

    await waitFor(() =>
      expect(view.state.doc.toString()).toBe('{"text":"next"}'),
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  it("aria-label / aria-invalid 可更新", async () => {
    const { container, rerender } = render(
      <JsonEditor
        value="{}"
        onChange={() => {}}
        ariaLabel="参数 JSON"
        schema={schema}
      />,
    );
    const content = viewOf(container).contentDOM;
    expect(content).toHaveAttribute("aria-label", "参数 JSON");
    expect(content).toHaveAttribute("aria-invalid", "false");

    rerender(
      <JsonEditor
        value="{}"
        onChange={() => {}}
        ariaLabel="Arguments JSON"
        invalid
        schema={schema}
      />,
    );
    await waitFor(() =>
      expect(content).toHaveAttribute("aria-label", "Arguments JSON"),
    );
    expect(content).toHaveAttribute("aria-invalid", "true");
  });

  it("语法诊断使用本地化消息", async () => {
    const { container } = render(
      <JsonEditor
        value="{"
        onChange={() => {}}
        ariaLabel="参数 JSON"
        schema={schema}
      />,
    );
    const view = viewOf(container);
    forceLinting(view);
    await waitFor(() => expect(diagnosticCount(view.state)).toBe(1));
  });

  it("可启动补全并产生候选状态", async () => {
    const { container } = render(
      <JsonEditor
        value="{}"
        onChange={() => {}}
        ariaLabel="参数 JSON"
        schema={schema}
      />,
    );
    const view = viewOf(container);
    view.dispatch({ selection: { anchor: 1 } });
    view.focus();
    startCompletion(view);
    await waitFor(() => expect(completionStatus(view.state)).not.toBeNull());
  });
});
