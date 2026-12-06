/** 语言感知的日期/数字/百分比格式化（v0.8.0）。 */

import type { Locale } from "./types";

const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>();
const timeFormatters = new Map<string, Intl.DateTimeFormat>();
const numberFormatters = new Map<string, Intl.NumberFormat>();
const percentFormatters = new Map<string, Intl.NumberFormat>();

const DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
};

const TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
};

function toDate(value: string | number | Date): Date | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 日期时间：本地时区、24 小时制；无效输入按原文返回。 */
export function formatDateTime(
  value: string | number | Date,
  locale: Locale,
): string {
  const date = toDate(value);
  if (!date) return String(value);
  const key = `${locale}:datetime`;
  let formatter = dateTimeFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, DATE_TIME_OPTIONS);
    dateTimeFormatters.set(key, formatter);
  }
  return formatter.format(date);
}

/** 时间：本地时区、24 小时制。 */
export function formatTime(
  value: string | number | Date,
  locale: Locale,
): string {
  const date = toDate(value);
  if (!date) return String(value);
  const key = `${locale}:time`;
  let formatter = timeFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, TIME_OPTIONS);
    timeFormatters.set(key, formatter);
  }
  return formatter.format(date);
}

/** 数字：本地化千分位/小数分隔符。 */
export function formatNumber(value: number, locale: Locale): string {
  const key = `${locale}:number`;
  let formatter = numberFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale);
    numberFormatters.set(key, formatter);
  }
  return formatter.format(Number.isFinite(value) ? value : 0);
}

/**
 * 百分比：`ratio` 必须是 0–1（0.5 → 50.0%）。
 *
 * 不要传 0–100 的旧百分比值；P4 会删除旧 `formatPercentValue` 并把
 * `sharesToPercents` 的 0–100 数值在展示时除以 100。
 */
export function formatPercent(
  ratio: number,
  locale: Locale,
  digits = 1,
): string {
  const key = `${locale}:percent:${digits}`;
  let formatter = percentFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, {
      style: "percent",
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    percentFormatters.set(key, formatter);
  }
  return formatter.format(Number.isFinite(ratio) ? ratio : 0);
}
