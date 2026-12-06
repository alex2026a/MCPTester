import { describe, expect, it } from "vitest";
import { bootstrapLocale } from "./bootstrap";
import type { Locale } from "./types";

describe("bootstrapLocale", () => {
  it("优先使用设置语言", async () => {
    await expect(
      bootstrapLocale(async () => ({ locale: "zh-CN" }), () => "en-US"),
    ).resolves.toBe("zh-CN");
  });

  it("设置读取失败时回退缓存", async () => {
    await expect(
      bootstrapLocale(
        async () => {
          throw new Error("db unavailable");
        },
        () => "zh-CN",
      ),
    ).resolves.toBe("zh-CN");
  });

  it("设置与缓存都不可用时回退 en-US", async () => {
    await expect(
      bootstrapLocale(
        async () => {
          throw new Error("db unavailable");
        },
        () => null,
      ),
    ).resolves.toBe("en-US");
  });

  it("非法设置值归一为 en-US", async () => {
    await expect(
      bootstrapLocale(async () => ({ locale: "fr" }), () => null),
    ).resolves.toBe("en-US");
  });

  it("缓存类型保持 Locale", () => {
    const cache: () => Locale | null = () => "en-US";
    expect(cache()).toBe("en-US");
  });
});
