/**
 * 接口页输入参数历史值提示的纯函数与边界过滤。
 *
 * - 字段名敏感判断与后端 `call_repo::is_sensitive_field_name` 保持一致；
 * - 值级过滤复用 `looksLikeSecret`，与后端正则规则保持一致；
 * - 后端已做一次过滤，前端在渲染前再次过滤（纵深防御）。
 */

import { isSensitiveKey, looksLikeSecret } from "./sensitive";
import { simpleControlType, type SchemaObject } from "./schema";

/** 单个建议值最大字符数（与后端一致） */
export const PARAM_HISTORY_MAX_VALUE_CHARS = 500;
/** 单字段最多展示条数（防御性上限） */
export const PARAM_HISTORY_MAX_ITEMS = 20;

/** 字段是否允许历史建议（敏感字段不提示） */
export function isHistoryFieldName(key: string): boolean {
  return key.length > 0 && !isSensitiveKey(key);
}

/** 过滤无效、超长、疑似密钥值与重复项，保持原有顺序 */
export function sanitizeHistoryValues(
  values: readonly string[] | undefined,
): string[] {
  if (!values || values.length === 0) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    if (
      value.trim() === "" ||
      [...value].length > PARAM_HISTORY_MAX_VALUE_CHARS
    ) {
      continue;
    }
    if (looksLikeSecret(value) || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
    if (result.length >= PARAM_HISTORY_MAX_ITEMS) break;
  }
  return result;
}

/** 工具 Schema 中适合提供历史建议的字段：字符串/数字、非枚举、非敏感 */
export function schemaHistoryFields(schema: unknown): string[] {
  const root = (schema ?? {}) as SchemaObject;
  const fields = Object.entries(root.properties ?? {});
  return fields
    .filter(([key, field]) => {
      const control = simpleControlType(field);
      return (
        (control === "string" || control === "number") &&
        isHistoryFieldName(key)
      );
    })
    .map(([key]) => key);
}

/** Prompt 参数中适合提供历史建议的字段名 */
export function promptHistoryFields(
  args: readonly { name: string }[],
): string[] {
  return args.map((arg) => arg.name).filter(isHistoryFieldName);
}

/** 某字段可用的历史建议；无该字段建议时返回 undefined（保持普通输入框） */
export function historySuggestions(
  history: Record<string, readonly string[]> | undefined,
  field: string,
  kind: "string" | "number" = "string",
): string[] | undefined {
  if (!history || !isHistoryFieldName(field)) return undefined;
  if (!Object.prototype.hasOwnProperty.call(history, field)) return undefined;
  const raw = history[field];
  if (!Array.isArray(raw)) return undefined;
  const values = sanitizeHistoryValues(raw).filter(
    (value) => kind === "string" || Number.isFinite(Number(value)),
  );
  return values.length > 0 ? values : undefined;
}
