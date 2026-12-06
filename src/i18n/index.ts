/** 前端 i18n 运行时（v0.8.0）：插值、复数、fallback 与 React hook。 */

import { useMemo } from "react";
import { getLocale, useLocaleStore } from "../stores/locale";
import { formatDateTime, formatNumber, formatPercent } from "./format";
import { enUS } from "./en-US";
import { zhCN } from "./zh-CN";
import type {
  Locale,
  MessageKey,
  PluralKey,
} from "./types";

export type Params = Record<string, string | number>;

export interface TFunction {
  (key: MessageKey, params?: Params): string;
  (key: PluralKey, params: { count: number } & Params): string;
}

export interface TranslateAtFunction {
  (locale: Locale, key: MessageKey, params?: Params): string;
  (locale: Locale, key: PluralKey, params: { count: number } & Params): string;
}

type Catalog = unknown;

const CATALOGS: Record<Locale, Catalog> = {
  "zh-CN": zhCN,
  "en-US": enUS,
};

function lookup(catalog: Catalog, key: string): string | undefined {
  let current: unknown = catalog;
  for (const part of key.split(".")) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === "string" ? current : undefined;
}

function interpolate(template: string, params?: Params): string {
  if (!params) return template;
  return template.replace(
    /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g,
    (match, name: string) =>
      params[name] === undefined ? match : String(params[name]),
  );
}

function resolveKey(
  locale: Locale,
  key: MessageKey | PluralKey,
  params?: Params,
): string {
  if (params && typeof params.count === "number") {
    const category = new Intl.PluralRules(locale).select(params.count);
    const pluralKey = `${key}_${category}`;
    if (lookup(CATALOGS[locale], pluralKey) !== undefined) return pluralKey;
    const otherKey = `${key}_other`;
    if (lookup(CATALOGS[locale], otherKey) !== undefined) return otherKey;
  }
  return key;
}

function translateAtImpl(
  locale: Locale,
  key: MessageKey | PluralKey,
  params?: Params,
): string {
  const resolved = resolveKey(locale, key, params);
  const text =
    lookup(CATALOGS[locale], resolved) ??
    lookup(CATALOGS["en-US"], resolved) ??
    resolved;
  if (import.meta.env.DEV && text === resolved && resolved.includes(".")) {
    console.warn(`[i18n] missing key: ${resolved}`);
  }
  return interpolate(text, params);
}

export const translateAt = translateAtImpl as TranslateAtFunction;

export const translate: TFunction = ((key, params) =>
  translateAtImpl(getLocale(), key, params)) as TFunction;

/** 纯函数给测试/边缘场景使用；正常组件不需要直接调用。 */
export function translatePluralAt(
  locale: Locale,
  key: PluralKey,
  count: number,
): string {
  return translateAtImpl(locale, key, { count });
}

export function useT() {
  const locale = useLocaleStore((state) => state.locale);
  return useMemo(() => {
    const t = ((key: MessageKey | PluralKey, params?: Params) =>
      translateAtImpl(locale, key, params)) as TFunction;
    return {
      locale,
      t,
      formatDate: (value: string | number | Date) =>
        formatDateTime(value, locale),
      formatNumber: (value: number) => formatNumber(value, locale),
      formatPercent: (ratio: number, digits?: number) =>
        formatPercent(ratio, locale, digits),
    };
  }, [locale]);
}
