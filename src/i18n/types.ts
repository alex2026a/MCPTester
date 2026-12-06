/** 国际化基础类型（v0.8.0）：语言、消息 key、复数 key 与英文 catalog 形状约束。 */

import type { zhCN } from "./zh-CN";

export type Locale = "zh-CN" | "en-US";

export const LOCALES: Locale[] = ["zh-CN", "en-US"];

/** 产品默认语言；P0a 的 UI 仍固定中文，P0b 起使用该默认值。 */
export const DEFAULT_LOCALE: Locale = "en-US";

type Paths<T> = {
  [K in keyof T & string]: T[K] extends string ? K : `${K}.${Paths<T[K]>}`;
}[keyof T & string];

/** 所有可用的文案 key（含复数 `_one` / `_other` 变体）。 */
export type MessageKey = Paths<typeof zhCN>;

/**
 * 从 `_one` / `_other` 反推复数 base key。
 *
 * `K` 必须是裸类型参数，条件类型才会对 `MessageKey` 联合分发；
 * 不要写成 `MessageKey extends ...`，否则整个联合不匹配，结果会退化为 `never`。
 */
type PluralBase<K extends string> = K extends `${infer Base}_one`
  ? Base
  : K extends `${infer Base}_other`
    ? Base
    : never;

/** 复数 base key；catalog 不写 base key，只写 `_one` / `_other`。 */
export type PluralKey = PluralBase<MessageKey>;

/** 英文 catalog 与中文 catalog 的 key 形状必须一致，值类型放宽为 string。 */
export type DeepString<T> = {
  [K in keyof T]: T[K] extends string
    ? string
    : T[K] extends object
      ? DeepString<T[K]>
      : T[K];
};

/** 宽松解析存储值：zh/zh-CN/zh-Hans → zh-CN；en/en-US → en-US；其他 → en-US。 */
export function normalizeLocale(value: string | null | undefined): Locale {
  if (!value) return DEFAULT_LOCALE;
  const lower = value.trim().toLowerCase();
  if (lower === "zh" || lower.startsWith("zh-")) return "zh-CN";
  if (lower === "en" || lower.startsWith("en-")) return "en-US";
  return DEFAULT_LOCALE;
}
