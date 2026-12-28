import { describe, expect, it } from "vitest";
import {
  historySuggestions,
  isHistoryFieldName,
  promptHistoryFields,
  sanitizeHistoryValues,
  schemaHistoryFields,
} from "./paramHistory";

describe("paramHistory 纯函数", () => {
  it("识别敏感字段名（规范化后精确匹配）", () => {
    expect(isHistoryFieldName("text")).toBe(true);
    expect(isHistoryFieldName("max_tokens")).toBe(true);
    expect(isHistoryFieldName("token")).toBe(false);
    expect(isHistoryFieldName("apiKey")).toBe(false);
    expect(isHistoryFieldName("x-api-key")).toBe(false);
    expect(isHistoryFieldName("password")).toBe(false);
    expect(isHistoryFieldName("")).toBe(false);
  });

  it("过滤空值、超长值和疑似密钥值并去重", () => {
    const values = sanitizeHistoryValues([
      "hello",
      "  ",
      "Bearer abc.def",
      "sk-12345678",
      "hello",
      "x".repeat(501),
      "world",
    ]);
    expect(values).toEqual(["hello", "world"]);
    expect(sanitizeHistoryValues(undefined)).toEqual([]);
  });

  it("工具 Schema 只收集字符串/数字、非枚举、非敏感字段", () => {
    const fields = schemaHistoryFields({
      type: "object",
      properties: {
        text: { type: "string" },
        count: { type: "number" },
        mode: { type: "string", enum: ["a", "b"] },
        flag: { type: "boolean" },
        nested: { type: "object" },
        token: { type: "string" },
        max_tokens: { type: "integer" },
      },
    });
    expect(fields).toEqual(["text", "count", "max_tokens"]);
  });

  it("Prompt 参数只收集非敏感字段名", () => {
    expect(
      promptHistoryFields([
        { name: "who" },
        { name: "apiKey" },
        { name: "topic" },
      ]),
    ).toEqual(["who", "topic"]);
  });

  it("按字段提取建议并过滤敏感字段、密钥值与无效数字", () => {
    const history = {
      text: ["hello", "Bearer token"],
      count: ["42", "bad", "42"],
      token: ["secret-value"],
    };
    expect(historySuggestions(history, "text")).toEqual(["hello"]);
    expect(historySuggestions(history, "count", "number")).toEqual(["42"]);
    expect(historySuggestions(history, "token")).toBeUndefined();
    expect(historySuggestions(history, "missing")).toBeUndefined();
    expect(historySuggestions(undefined, "text")).toBeUndefined();
  });
});
