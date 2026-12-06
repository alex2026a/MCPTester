/** 大结果读取保护（v0.4.2） */

import { formatBytes } from "../components/json/format";
import { translate } from "../i18n";
import { confirmAction } from "./confirm";
import type { CallRecord } from "../types/models";

/** 超过该大小的截断结果，读取全文前需要确认 */
export const LARGE_COPY_BYTES = 10 * 1024 * 1024;

/**
 * 读取完整结果前的确认。
 *
 * 仅对已截断且超过阈值的记录弹窗；返回 false 时调用方必须放弃读取，
 * 不能回退到截断的 `record.result`。
 */
export async function confirmLargeResultRead(
  record: Pick<CallRecord, "truncated" | "size_bytes">,
): Promise<boolean> {
  if (!record.truncated || record.size_bytes < LARGE_COPY_BYTES) return true;
  return confirmAction(
    translate("largeResult.confirm", {
      size: formatBytes(record.size_bytes),
    }),
  );
}
