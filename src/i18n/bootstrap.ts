/** 启动语言解析（v0.8.0）：设置成功优先，失败回退缓存/默认英文。 */

import { getSettings } from "../api/settings";
import { readCachedLocale } from "../stores/locale";
import {
  DEFAULT_LOCALE,
  normalizeLocale,
  type Locale,
} from "./types";

export async function bootstrapLocale(
  loadSettings: () => Promise<{ locale: string }> = getSettings,
  readCache: () => Locale | null = readCachedLocale,
): Promise<Locale> {
  const fallback = readCache() ?? DEFAULT_LOCALE;
  try {
    const settings = await loadSettings();
    return normalizeLocale(settings.locale);
  } catch {
    return fallback;
  }
}
