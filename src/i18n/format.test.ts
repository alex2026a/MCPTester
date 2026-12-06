import { describe, expect, it } from "vitest";
import {
  formatDateTime,
  formatNumber,
  formatPercent,
  formatTime,
} from "./format";

describe("formatPercent", () => {
  it("接受 0–1 ratio 并固定小数位", () => {
    expect(formatPercent(0, "en-US")).toBe("0.0%");
    expect(formatPercent(0.5, "en-US")).toBe("50.0%");
    expect(formatPercent(1, "en-US")).toBe("100.0%");
    expect(formatPercent(1.234, "en-US")).toBe("123.4%");
    expect(formatPercent(0.5834, "zh-CN")).toBe("58.3%");
    expect(formatPercent(Number.NaN, "en-US")).toBe("0.0%");
  });

  it("支持指定小数位", () => {
    expect(formatPercent(0.5, "en-US", 0)).toBe("50%");
    expect(formatPercent(0.5, "en-US", 2)).toBe("50.00%");
  });
});

describe("formatNumber", () => {
  it("使用语言化千分位", () => {
    expect(formatNumber(1234.5, "en-US")).toBe("1,234.5");
    expect(formatNumber(1234.5, "zh-CN")).toBe("1,234.5");
  });
});

describe("formatDateTime / formatTime", () => {
  it("格式化有效日期并保留无效原文", () => {
    const date = "2026-11-14T12:34:56Z";
    expect(formatDateTime(date, "en-US")).toContain("2026");
    expect(formatTime(date, "en-US")).toMatch(/\d{2}:\d{2}:\d{2}/);
    expect(formatDateTime("not-a-date", "en-US")).toBe("not-a-date");
  });
});
