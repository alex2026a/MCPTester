/**
 * 请求区与结果区之间的可拖拽分隔条。
 *
 * - 指针拖拽调整结果区占比，比例限制在 [min, max]；
 * - 支持键盘方向键 / Home / End 调整；
 * - 双击复位默认比例。
 */

import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import {
  clampSplitRatio,
  DEFAULT_SPLIT_RATIO,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
} from "../lib/paneSplit";

const KEYBOARD_STEP = 0.05;

export function PaneDivider({
  ratio,
  onChange,
  onReset,
  min = MIN_SPLIT_RATIO,
  max = MAX_SPLIT_RATIO,
  defaultValue = DEFAULT_SPLIT_RATIO,
  ariaLabel,
}: {
  /** 结果区占比（0–1），例如 0.4 表示结果区占 40% */
  ratio: number;
  onChange: (ratio: number) => void;
  onReset?: () => void;
  min?: number;
  max?: number;
  defaultValue?: number;
  ariaLabel: string;
}) {
  const dividerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startRatio: number;
    height: number;
  } | null>(null);

  function endDrag() {
    if (!dragRef.current) return;
    const { pointerId } = dragRef.current;
    dragRef.current = null;
    try {
      dividerRef.current?.releasePointerCapture?.(pointerId);
    } catch {
      // 指针捕获可能已由浏览器释放，忽略
    }
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== undefined && event.button !== 0) return;
    const parent = dividerRef.current?.parentElement;
    const height = parent?.getBoundingClientRect().height ?? 0;
    if (height <= 0) return;
    event.preventDefault();
    dividerRef.current?.focus();
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startRatio: ratio,
      height,
    };
    try {
      dividerRef.current?.setPointerCapture?.(event.pointerId);
    } catch {
      // 不支持指针捕获时仍可通过冒泡收到 move 事件
    }
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const delta = (drag.startY - event.clientY) / drag.height;
    onChange(clampSplitRatio(drag.startRatio + delta, min, max));
  }

  function handlePointerEnd(event: PointerEvent<HTMLDivElement>) {
    if (!dragRef.current || dragRef.current.pointerId !== event.pointerId) {
      return;
    }
    endDrag();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    let next: number | null = null;
    if (event.key === "ArrowUp") next = ratio + KEYBOARD_STEP;
    else if (event.key === "ArrowDown") next = ratio - KEYBOARD_STEP;
    else if (event.key === "Home") next = min;
    else if (event.key === "End") next = max;
    if (next === null) return;
    event.preventDefault();
    onChange(clampSplitRatio(next, min, max));
  }

  function handleReset() {
    if (onReset) {
      onReset();
      return;
    }
    onChange(clampSplitRatio(defaultValue, min, max));
  }

  return (
    <div
      ref={dividerRef}
      role="separator"
      aria-orientation="horizontal"
      aria-label={ariaLabel}
      aria-valuemin={Math.round(min * 100)}
      aria-valuemax={Math.round(max * 100)}
      aria-valuenow={Math.round(ratio * 100)}
      tabIndex={0}
      title={ariaLabel}
      className="group flex h-1.5 shrink-0 cursor-row-resize touch-none items-center outline-none"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onDoubleClick={handleReset}
      onKeyDown={handleKeyDown}
    >
      <span className="h-px w-full bg-slate-200 transition-colors group-hover:bg-slate-400 group-focus-visible:bg-slate-500 group-active:bg-slate-500" />
    </div>
  );
}
