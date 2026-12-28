/**
 * 请求区 / 结果区分栏比例常量与限幅工具。
 */

/** 结果区最小占比（请求区保留足够编辑空间） */
export const MIN_SPLIT_RATIO = 0.25;
/** 结果区最大占比 */
export const MAX_SPLIT_RATIO = 0.8;
/** 默认结果区占比，对应原先 3:2 的请求/结果高度 */
export const DEFAULT_SPLIT_RATIO = 0.4;

/** 将比例夹在合法区间并保留 4 位小数，避免浮点误差累积 */
export function clampSplitRatio(
  value: number,
  min = MIN_SPLIT_RATIO,
  max = MAX_SPLIT_RATIO,
): number {
  if (!Number.isFinite(value)) return DEFAULT_SPLIT_RATIO;
  const clamped = Math.min(max, Math.max(min, value));
  return Math.round(clamped * 10000) / 10000;
}
