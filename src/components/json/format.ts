/** 展示格式化工具（v0.1.3）；日期委托 i18n 语言化格式（v0.8.0） */

import { formatDateTime as formatDateTimeAt } from "../../i18n/format";
import { getLocale } from "../../stores/locale";

/** 字节数 → 人类可读（B / KB / MB / GB） */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

/** 耗时（毫秒）→ 人类可读 */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "—";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
}

/** 时间 → HH:mm:ss.SSS（报文列表用） */
export function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

/** 时间 → 当前语言的本地日期时间 */
export function formatDateTime(iso: string): string {
  return formatDateTimeAt(iso, getLocale());
}
