/** 压测图表共享坐标/阶段工具（v0.8.1）。 */

import { formatNumber, formatPercent } from "../../i18n/format";
import type { Locale } from "../../i18n/types";
import type { LoadRunStatus, LoadStage } from "../../types/loadtest";

export interface StageBand {
  /** 0-based；展示时统一 +1。 */
  index: number;
  startMs: number;
  endMs: number;
  fromVus: number;
  targetVus: number;
  rampMs: number;
}

function safeNumber(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function buildStageBands(stages: LoadStage[]): StageBand[] {
  let startMs = 0;
  let fromVus = 0;
  return stages.map((stage, index) => {
    const durationMs = Math.max(0, safeNumber(stage.duration_secs)) * 1000;
    const rampMs = Math.min(
      Math.max(0, safeNumber(stage.ramp_secs)) * 1000,
      durationMs,
    );
    const targetVus = Math.max(0, Math.round(safeNumber(stage.target_vus)));
    const endMs = startMs + durationMs;
    const band: StageBand = {
      index,
      startMs,
      endMs,
      fromVus,
      targetVus,
      rampMs,
    };
    startMs = endMs;
    fromVus = targetVus;
    return band;
  });
}

/**
 * 完成/中止运行的最后一个 series 点会把 target_vus 归零（停止调度），
 * 直接绘图会在图尾出现一次假跌零；用前一个目标值补齐。
 */
export function sanitizeTargetVus(values: number[]): number[] {
  if (values.length < 2) return values;
  const last = values[values.length - 1];
  const previous = values[values.length - 2];
  if (last !== 0 || previous <= 0) return values;
  return [...values.slice(0, -1), previous];
}

export function totalDurationMs(stages: LoadStage[]): number {
  return stages.reduce((sum, stage) => {
    const secs = Math.max(0, safeNumber(stage.duration_secs));
    return sum + secs * 1000;
  }, 0);
}

/**
 * 1/2/5 × 10ⁿ 的 nice ticks。
 *
 * `integer` 用于 VU/ms，步长至少为 1，避免 0.5 VU 的刻度。
 */
export function niceTicks(
  maxValue: number,
  targetCount = 4,
  integer = false,
): { max: number; ticks: number[] } {
  const safeMax = Math.max(1, safeNumber(maxValue, 1));
  const count = Math.max(1, Math.round(targetCount));
  const rough = safeMax / count;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const residual = rough / magnitude;
  let step =
    (residual <= 1 ? 1 : residual <= 2 ? 2 : residual <= 5 ? 5 : 10) *
    magnitude;
  if (integer) {
    step = Math.max(1, Math.ceil(step));
  }
  step = Math.max(step, Number.EPSILON);
  const axisMax = round6(Math.ceil(safeMax / step) * step);
  const ticks: number[] = [];
  for (let value = 0; value <= axisMax + step / 2; value += step) {
    ticks.push(round6(value));
  }
  return { max: axisMax, ticks };
}

/** 轴上的短时长：0s、45s、1m 30s、2h。 */
export function formatShortDuration(ms: number): string {
  const totalMs = Math.max(0, safeNumber(ms));
  const secs = totalMs / 1000;
  if (secs < 10) {
    const rounded = Math.round(secs * 10) / 10;
    return Number.isInteger(rounded) ? `${rounded}s` : `${rounded.toFixed(1)}s`;
  }
  const whole = Math.round(secs);
  if (whole < 60) return `${whole}s`;
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  if (minutes < 60) return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return restMinutes === 0 ? `${hours}h` : `${hours}h ${restMinutes}m`;
}

/** 图表值格式化；错误率调用方传 0–100 的百分比数值。 */
export function formatChartValue(
  value: number,
  unit: string | undefined,
  locale: Locale,
): string {
  const safe = safeNumber(value);
  if (unit === "%") {
    const digits = safe > 0 && safe < 1 ? 2 : safe < 10 ? 1 : 0;
    return formatPercent(safe / 100, locale, digits);
  }
  if (unit === "ms") return `${formatNumber(safe, locale)}ms`;
  if (unit === "req/s") return `${formatNumber(safe, locale)} req/s`;
  if (unit === "VU") return `${formatNumber(safe, locale)} VU`;
  return unit
    ? `${formatNumber(safe, locale)} ${unit}`
    : formatNumber(safe, locale);
}

/** 均匀抽样索引；保留首尾，去重。 */
export function sampleIndices(length: number, maxPoints = 300): number[] {
  if (!Number.isFinite(length) || length <= 0) return [];
  const count = Math.max(1, Math.round(maxPoints));
  if (length <= count) {
    return Array.from({ length }, (_, index) => index);
  }
  const result: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const sample = Math.round((index / (count - 1)) * (length - 1));
    if (result[result.length - 1] !== sample) result.push(sample);
  }
  return result;
}

/** 历史图 X 域：completed 用计划时长，取消/中止用最后 tick。 */
export function resolveXMax(
  status: LoadRunStatus,
  plannedMs: number,
  lastAtMs: number,
): number {
  const planned = Math.max(0, safeNumber(plannedMs));
  const lastAt = Math.max(0, safeNumber(lastAtMs));
  if (status === "completed" && planned > 0) return planned;
  if (lastAt > 0) {
    return planned > 0 ? Math.min(planned, lastAt) : lastAt;
  }
  return Math.max(1000, planned);
}
