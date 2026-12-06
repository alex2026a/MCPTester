import { describe, expect, it } from "vitest";
import { translate, translateAt, translatePluralAt } from "./index";
import { enUS } from "./en-US";
import { zhCN } from "./zh-CN";
import {
  normalizeLocale,
  type MessageKey,
  type PluralKey,
} from "./types";

function leafKeys(value: unknown, prefix = ""): string[] {
  if (typeof value === "string") return [prefix];
  if (!value || typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(
    ([key, child]) => leafKeys(child, prefix ? `${prefix}.${key}` : key),
  );
}

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)]
    .map((match) => match[1])
    .sort();
}

function leaves(value: unknown, prefix = ""): Map<string, string> {
  if (typeof value === "string") return new Map([[prefix, value]]);
  if (!value || typeof value !== "object") return new Map();
  return new Map(
    Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => [
      ...leaves(child, prefix ? `${prefix}.${key}` : key),
    ]),
  );
}

describe("i18n catalog", () => {
  it("中文与英文 key 完全一致", () => {
    expect(leafKeys(enUS).sort()).toEqual(leafKeys(zhCN).sort());
  });

  it("中文与英文占位符完全一致", () => {
    const zh = leaves(zhCN);
    const en = leaves(enUS);
    for (const [key, text] of zh) {
      expect(placeholders(en.get(key) ?? ""), key).toEqual(placeholders(text));
    }
  });
});

describe("translateAt", () => {
  it("插值并回退英文/key", () => {
    expect(
      translateAt("en-US", "common.richTextSample", { value: "x" }),
    ).toBe("Sample x text");
    expect(
      translateAt("zh-CN", "common.richTextSample", { value: "x" }),
    ).toBe("示例 x 文本");
    expect(translateAt("en-US", "missing.key" as MessageKey)).toBe(
      "missing.key",
    );
  });

  it("复数支持 count=0/1/2，中文使用 other", () => {
    expect(translatePluralAt("en-US", "common.itemCount", 0)).toBe("0 items");
    expect(translatePluralAt("en-US", "common.itemCount", 1)).toBe("1 item");
    expect(translatePluralAt("en-US", "common.itemCount", 2)).toBe("2 items");
    expect(translatePluralAt("zh-CN", "common.itemCount", 1)).toBe("1 项");
  });

  it("复数 key 类型可用，宽签名会报错", () => {
    const key: PluralKey = "common.itemCount";
    expect(translateAt("en-US", key, { count: 2 })).toBe("2 items");
    // 测试 setup 每次重置 zh-CN；全局 translate 走当前语言。
    expect(translate(key, { count: 1 })).toBe("1 项");

    // @ts-expect-error 复数必须传 count
    expect(() => translate("common.itemCount")).not.toThrow();
    // @ts-expect-error 复数不能传空 params
    expect(() => translate("common.itemCount", {})).not.toThrow();
    // @ts-expect-error 不存在的 key
    expect(() => translate("app.nope")).not.toThrow();
  });
});

describe("normalizeLocale", () => {
  it("识别常见语言标记", () => {
    expect(normalizeLocale("zh")).toBe("zh-CN");
    expect(normalizeLocale("zh-Hans")).toBe("zh-CN");
    expect(normalizeLocale("en")).toBe("en-US");
    expect(normalizeLocale("en-GB")).toBe("en-US");
    expect(normalizeLocale("fr")).toBe("en-US");
    expect(normalizeLocale(null)).toBe("en-US");
  });
});
