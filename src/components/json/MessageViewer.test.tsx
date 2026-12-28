import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MessageViewer } from "./MessageViewer";

const payload = {
  content: [{ type: "text", text: "echo: hi" }],
  structuredContent: {
    items: [{ id: 1, name: "demo" }],
  },
};

describe("MessageViewer 全屏布局", () => {
  it.each([false, true])(
    "全屏后三个页签都撑满容器且无 calc 固定高度（fill=%s）",
    async (fill) => {
      const { container } = render(
        <MessageViewer
          value={payload}
          method="tools_call"
          fill={fill}
          contentClassName="max-h-80 overflow-auto"
        />,
      );

      await userEvent.click(screen.getByRole("button", { name: "全屏" }));
      const dialog = screen.getByRole("dialog");
      const card = dialog.firstElementChild as HTMLElement;
      expect(card).toHaveClass("flex", "min-h-0", "flex-1", "flex-col");
      const bodyWrapper = card.children[1] as HTMLElement;
      expect(bodyWrapper).toHaveClass("min-h-0", "flex-1");

      // 渲染页签
      const rendered = bodyWrapper.firstElementChild as HTMLElement;
      expect(rendered).toHaveClass("h-full", "min-h-0", "overflow-auto");

      // 结构页签
      await userEvent.click(screen.getByRole("button", { name: "结构" }));
      const treeScroll = bodyWrapper.querySelector(
        ".overflow-auto.font-mono",
      ) as HTMLElement;
      expect(treeScroll).toBeTruthy();
      expect(treeScroll).toHaveClass("h-full", "overflow-auto");

      // 原文页签
      await userEvent.click(screen.getByRole("button", { name: "原文" }));
      const rawWrapper = bodyWrapper.firstElementChild as HTMLElement;
      expect(rawWrapper).toHaveClass("flex", "min-h-0", "h-full", "flex-col");
      const rawScroll = bodyWrapper.querySelector(
        ".overflow-auto.font-mono",
      ) as HTMLElement;
      expect(rawScroll).toBeTruthy();
      expect(rawScroll).toHaveClass("min-h-0", "flex-1", "overflow-auto");
      expect(rawScroll.className).not.toContain("max-h-[calc(");

      expect(container.querySelector('[class*="calc(100vh"]')).toBeNull();
    },
  );

  it("非全屏保持 contentClassName 的高度限制", async () => {
    render(
      <MessageViewer
        value={payload}
        method="tools_call"
        contentClassName="max-h-80 overflow-auto"
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "原文" }));
    const scroll = document.querySelector(
      ".overflow-auto.font-mono",
    ) as HTMLElement;
    expect(scroll).toBeTruthy();
    expect(scroll).toHaveClass("max-h-80", "overflow-auto");
    expect(scroll).not.toHaveClass("flex-1");
  });

  it("退出全屏后移除铺满容器", async () => {
    render(<MessageViewer value={payload} method="tools_call" />);

    await userEvent.click(screen.getByRole("button", { name: "全屏" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "退出全屏" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "原文" }));
    const scroll = document.querySelector(
      ".overflow-auto.font-mono",
    ) as HTMLElement;
    expect(scroll).toHaveClass("max-h-80", "overflow-auto");
    expect(scroll).not.toHaveClass("flex-1");
  });
});
