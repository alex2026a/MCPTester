import { describe, expect, it } from "vitest";
import {
  buildStageBands,
  formatChartValue,
  formatShortDuration,
  niceTicks,
  resolveXMax,
  sampleIndices,
  sanitizeTargetVus,
  totalDurationMs,
} from "./chart";
import type { LoadStage } from "../../types/loadtest";

function stage(
  duration_secs: number,
  target_vus: number,
  ramp_secs = 0,
): LoadStage {
  return { duration_secs, target_vus, ramp_secs };
}

describe("chart 工具", () => {
  it("构建阶段带并累计时间", () => {
    const stages = [stage(60, 5), stage(60, 10, 10), stage(30, 10, 30)];
    const bands = buildStageBands(stages);
    expect(bands).toHaveLength(3);
    expect(bands[0]).toMatchObject({
      index: 0,
      startMs: 0,
      endMs: 60_000,
      fromVus: 0,
      targetVus: 5,
      rampMs: 0,
    });
    expect(bands[1]).toMatchObject({
      startMs: 60_000,
      endMs: 120_000,
      fromVus: 5,
      targetVus: 10,
      rampMs: 10_000,
    });
    expect(bands[2].rampMs).toBe(30_000);
    expect(totalDurationMs(stages)).toBe(150_000);
  });

  it("ramp 超过阶段时长时在阶段带内截断", () => {
    const bands = buildStageBands([stage(10, 10, 60)]);
    expect(bands[0].rampMs).toBe(10_000);
  });

  it("niceTicks 使用 1/2/5 步长", () => {
    expect(niceTicks(55)).toEqual({ max: 60, ticks: [0, 20, 40, 60] });
    expect(niceTicks(2, 4, true)).toEqual({ max: 2, ticks: [0, 1, 2] });
    expect(niceTicks(0)).toEqual({ max: 1, ticks: [0, 0.5, 1] });
  });

  it("sanitizeTargetVus 去掉完成收尾的假跌零", () => {
    expect(sanitizeTargetVus([5, 10, 0])).toEqual([5, 10, 10]);
    expect(sanitizeTargetVus([5, 10])).toEqual([5, 10]);
    expect(sanitizeTargetVus([0, 0])).toEqual([0, 0]);
    expect(sanitizeTargetVus([10])).toEqual([10]);
  });

  it("formatShortDuration 覆盖秒/分/小时", () => {
    expect(formatShortDuration(0)).toBe("0s");
    expect(formatShortDuration(999)).toBe("1s");
    expect(formatShortDuration(1000)).toBe("1s");
    expect(formatShortDuration(45_000)).toBe("45s");
    expect(formatShortDuration(90_000)).toBe("1m 30s");
    expect(formatShortDuration(3_600_000)).toBe("1h");
    expect(formatShortDuration(7_200_000)).toBe("2h");
    expect(formatShortDuration(-1)).toBe("0s");
    expect(formatShortDuration(Number.NaN)).toBe("0s");
  });

  it("sampleIndices 均匀抽样并保留首尾", () => {
    expect(sampleIndices(0)).toEqual([]);
    expect(sampleIndices(5, 10)).toEqual([0, 1, 2, 3, 4]);
    const sampled = sampleIndices(1000, 300);
    expect(sampled).toHaveLength(300);
    expect(sampled[0]).toBe(0);
    expect(sampled[sampled.length - 1]).toBe(999);
  });

  it("resolveXMax 区分 completed 与取消", () => {
    expect(resolveXMax("completed", 60_000, 65_000)).toBe(60_000);
    expect(resolveXMax("canceled", 60_000, 30_000)).toBe(30_000);
    expect(resolveXMax("aborted", 60_000, 30_000)).toBe(30_000);
    expect(resolveXMax("failed", 0, 5_000)).toBe(5_000);
    expect(resolveXMax("canceled", 60_000, 0)).toBe(60_000);
    expect(resolveXMax("completed", 0, 0)).toBe(1000);
  });

  it("formatChartValue 使用 locale 和百分比约定", () => {
    expect(formatChartValue(0.25, "%", "zh-CN")).toBe("0.25%");
    expect(formatChartValue(55, "req/s", "en-US")).toBe("55 req/s");
    expect(formatChartValue(200, "ms", "en-US")).toBe("200ms");
    expect(formatChartValue(10, "VU", "zh-CN")).toBe("10 VU");
  });
});
