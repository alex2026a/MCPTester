import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, within } from "@testing-library/react";
import { PaneDivider } from "./PaneDivider";
import {
  clampSplitRatio,
  DEFAULT_SPLIT_RATIO,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
} from "../lib/paneSplit";

function renderDivider(options?: {
  ratio?: number;
  onChange?: (ratio: number) => void;
  onReset?: () => void;
}) {
  const onChange = options?.onChange ?? vi.fn();
  const onReset = options?.onReset;
  const { container } = render(
    <div>
      <PaneDivider
        ratio={options?.ratio ?? DEFAULT_SPLIT_RATIO}
        onChange={onChange}
        onReset={onReset}
        ariaLabel="调整区域高度"
      />
    </div>,
  );
  const separator = within(container).getByRole("separator", {
    name: "调整区域高度",
  });
  const parent = container.firstElementChild as HTMLElement;
  return { separator, parent, onChange };
}

function mockParentHeight(parent: HTMLElement, height: number) {
  vi.spyOn(parent, "getBoundingClientRect").mockReturnValue({
    height,
  } as DOMRect);
}

describe("PaneDivider", () => {
  it("暴露分隔条无障碍属性与当前比例", () => {
    const { separator } = renderDivider({ ratio: 0.4 });
    expect(separator).toHaveAttribute("role", "separator");
    expect(separator).toHaveAttribute("aria-orientation", "horizontal");
    expect(separator).toHaveAttribute("aria-valuemin", "25");
    expect(separator).toHaveAttribute("aria-valuemax", "80");
    expect(separator).toHaveAttribute("aria-valuenow", "40");
    expect(separator).toHaveAttribute("tabindex", "0");
  });

  it("键盘方向键与 Home/End 调整并限幅", () => {
    const onChange = vi.fn();
    const { separator } = renderDivider({ ratio: 0.4, onChange });

    fireEvent.keyDown(separator, { key: "ArrowUp" });
    expect(onChange).toHaveBeenLastCalledWith(0.45);

    fireEvent.keyDown(separator, { key: "ArrowDown" });
    expect(onChange).toHaveBeenLastCalledWith(0.35);

    fireEvent.keyDown(separator, { key: "Home" });
    expect(onChange).toHaveBeenLastCalledWith(MIN_SPLIT_RATIO);

    fireEvent.keyDown(separator, { key: "End" });
    expect(onChange).toHaveBeenLastCalledWith(MAX_SPLIT_RATIO);

    fireEvent.keyDown(separator, { key: "ArrowUp" });
    expect(onChange).toHaveBeenLastCalledWith(0.45);
  });

  it("位于上限时继续上移仍保持上限", () => {
    const onChange = vi.fn();
    const { separator } = renderDivider({ ratio: 0.8, onChange });
    fireEvent.keyDown(separator, { key: "ArrowUp" });
    expect(onChange).toHaveBeenLastCalledWith(MAX_SPLIT_RATIO);
  });

  it("双击优先调用复位回调，否则恢复默认比例", () => {
    const onReset = vi.fn();
    const first = renderDivider({ ratio: 0.7, onReset });
    fireEvent.doubleClick(first.separator);
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(first.onChange).not.toHaveBeenCalled();

    const onChange = vi.fn();
    const second = renderDivider({ ratio: 0.7, onChange });
    fireEvent.doubleClick(second.separator);
    expect(onChange).toHaveBeenLastCalledWith(DEFAULT_SPLIT_RATIO);
  });

  it("指针拖拽按容器高度换算比例并限制在合法区间", () => {
    const onChange = vi.fn();
    const { separator, parent } = renderDivider({ ratio: 0.4, onChange });
    mockParentHeight(parent, 400);

    fireEvent.pointerDown(separator, { clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(separator, { clientY: 220, pointerId: 1 });
    expect(onChange).toHaveBeenLastCalledWith(0.6);

    // 超过上限时夹紧到最大比例
    fireEvent.pointerMove(separator, { clientY: -200, pointerId: 1 });
    expect(onChange).toHaveBeenLastCalledWith(MAX_SPLIT_RATIO);

    fireEvent.pointerUp(separator, { pointerId: 1 });
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");

    // 松手后移动不再触发变化
    onChange.mockClear();
    fireEvent.pointerMove(separator, { clientY: 100, pointerId: 1 });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("clampSplitRatio 处理非法值与边界", () => {
    expect(clampSplitRatio(Number.NaN)).toBe(DEFAULT_SPLIT_RATIO);
    expect(clampSplitRatio(Number.POSITIVE_INFINITY)).toBe(DEFAULT_SPLIT_RATIO);
    expect(clampSplitRatio(0.1)).toBe(MIN_SPLIT_RATIO);
    expect(clampSplitRatio(0.99)).toBe(MAX_SPLIT_RATIO);
    expect(clampSplitRatio(0.45000000000000007)).toBe(0.45);
  });
});
