import { beforeEach, describe, expect, it } from "vitest";
import {
  applyLocale,
  cachedOrDefaultLocale,
  getLocale,
  readCachedLocale,
  useLocaleStore,
} from "./locale";

beforeEach(() => {
  localStorage.clear();
  applyLocale("zh-CN");
});

describe("locale store", () => {
  it("applyLocale 同步 store、html lang 与 localStorage", () => {
    applyLocale("en-US");
    expect(useLocaleStore.getState().locale).toBe("en-US");
    expect(getLocale()).toBe("en-US");
    expect(document.documentElement.lang).toBe("en-US");
    expect(localStorage.getItem("mcptester.locale")).toBe("en-US");
  });

  it("readCachedLocale 读取缓存，cachedOrDefaultLocale 兜底英文", () => {
    expect(readCachedLocale()).toBe("zh-CN");
    localStorage.clear();
    expect(readCachedLocale()).toBeNull();
    expect(cachedOrDefaultLocale()).toBe("en-US");
  });
});
