/**
 * 界面语言 store（v0.8.0）。
 *
 * 生产默认 `DEFAULT_LOCALE`（en-US）；测试 setup 每用例重置 zh-CN。
 * `applyLocale` 只负责 UI 状态/`<html lang>`/缓存；持久化到 DB 由
 * `persistLocale`（api/settings.ts）负责。
 */
import { create } from "zustand";
import {
  DEFAULT_LOCALE,
  normalizeLocale,
  type Locale,
} from "../i18n/types";

const CACHE_KEY = "mcptester.locale";

interface LocaleState {
  locale: Locale;
  setLocale: (locale: Locale) => void;
}

export const useLocaleStore = create<LocaleState>((set) => ({
  locale: DEFAULT_LOCALE,
  setLocale: (locale) => {
    const next = normalizeLocale(locale);
    if (typeof document !== "undefined") {
      document.documentElement.lang = next;
    }
    try {
      localStorage.setItem(CACHE_KEY, next);
    } catch {
      // WebView 隐私模式/存储不可用时忽略
    }
    set({ locale: next });
  },
}));

/** 立即应用语言（不写 DB）。 */
export function applyLocale(locale: Locale): void {
  useLocaleStore.getState().setLocale(locale);
}

/** 当前 UI 语言；供非组件模块使用。 */
export function getLocale(): Locale {
  return useLocaleStore.getState().locale;
}

/** 读取 localStorage 缓存；无缓存/非法值返回 null。 */
export function readCachedLocale(): Locale | null {
  try {
    const value = localStorage.getItem(CACHE_KEY);
    return value ? normalizeLocale(value) : null;
  } catch {
    return null;
  }
}

/** 供启动兜底使用：无缓存时返回产品默认语言。 */
export function cachedOrDefaultLocale(): Locale {
  return readCachedLocale() ?? DEFAULT_LOCALE;
}
