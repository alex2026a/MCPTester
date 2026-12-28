import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ParamHistoryInput } from "./ParamHistoryInput";

function Harness({
  suggestions,
  kind = "string",
  initial = "",
}: {
  suggestions?: readonly string[];
  kind?: "string" | "number";
  initial?: string;
}) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <ParamHistoryInput
        ariaLabel="text"
        value={value}
        onChange={setValue}
        suggestions={suggestions}
        kind={kind}
      />
      <output data-testid="value">{value}</output>
    </>
  );
}

describe("ParamHistoryInput", () => {
  it("未提供建议时保持普通输入框", async () => {
    render(<Harness />);
    const input = screen.getByLabelText("text");
    expect(input).not.toHaveAttribute("role");
    await userEvent.click(input);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("聚焦展示建议并排除当前值，输入时按子串过滤", async () => {
    render(<Harness suggestions={["alpha", "beta", "alphabet"]} />);
    const input = screen.getByLabelText("text");
    await userEvent.click(input);
    const listbox = screen.getByRole("listbox", { name: "text 的历史值" });
    const names = () =>
      Array.from(listbox.querySelectorAll('[role="option"]')).map(
        (node) => node.textContent,
      );
    expect(names()).toEqual(["alpha", "beta", "alphabet"]);

    await userEvent.type(input, "alp");
    expect(names()).toEqual(["alpha", "alphabet"]);
  });

  it("键盘上下选择、回车确认、Esc 关闭", async () => {
    render(<Harness suggestions={["one", "two"]} />);
    const input = screen.getByLabelText("text");
    await userEvent.click(input);

    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("option", { name: "one" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("option", { name: "two" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await userEvent.keyboard("{Enter}");
    expect(screen.getByTestId("value")).toHaveTextContent("two");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    await userEvent.clear(input);
    await userEvent.click(input);
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("输入法组合期间不打开下拉，组合结束后恢复", async () => {
    render(<Harness suggestions={["中文"]} />);
    const input = screen.getByLabelText("text");
    fireEvent.focus(input);
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    fireEvent.compositionStart(input);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    fireEvent.compositionEnd(input);
    expect(screen.getByRole("listbox")).toBeInTheDocument();
  });

  it("数字字段只显示可解析为数字的建议", async () => {
    render(<Harness kind="number" suggestions={["12", "abc", "3.5"]} />);
    const input = screen.getByLabelText("text");
    await userEvent.click(input);
    const options = screen
      .getAllByRole("option")
      .map((node) => node.textContent);
    expect(options).toEqual(["12", "3.5"]);
    await userEvent.click(screen.getByRole("option", { name: "3.5" }));
    expect(screen.getByTestId("value")).toHaveTextContent("3.5");
  });

  it("点击选项后值更新且下拉关闭", async () => {
    render(<Harness suggestions={["first", "second"]} />);
    await userEvent.click(screen.getByLabelText("text"));
    await userEvent.click(screen.getByRole("option", { name: "second" }));
    expect(screen.getByTestId("value")).toHaveTextContent("second");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
