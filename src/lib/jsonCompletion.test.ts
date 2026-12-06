import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { CompletionContext } from "@codemirror/autocomplete";
import {
  completionsAt,
  schemaCompletionSource,
  type JsonCompletionResult,
} from "./jsonCompletion";

const schema = {
  type: "object",
  properties: {
    text: { type: "string", description: "回显文本" },
    mode: { type: "string", enum: ["fast", "slow"] },
    level: { type: "integer", enum: [1, 2] },
    flag: { type: "boolean" },
    nested: { type: "object", properties: { a: { type: "string" } } },
  },
  required: ["text"],
};

function applyOption(
  text: string,
  result: JsonCompletionResult,
  label: string,
): string {
  const option = result.options.find((item) => item.label === label);
  if (!option) throw new Error(`missing option: ${label}`);
  return text.slice(0, result.from) + option.apply + text.slice(result.to);
}

describe("completionsAt", () => {
  it("空对象补全顶层键，apply 带骨架值", () => {
    const text = "{}";
    const result = completionsAt(text, 1, schema);
    expect(result?.filter).toBe(false);
    expect(result?.options.map((option) => option.label)).toContain("text");
    expect(
      result?.options.find((option) => option.label === "text")?.apply,
    ).toBe('"text": ""');
    expect(JSON.parse(applyOption(text, result!, "text"))).toEqual({
      text: "",
    });
  });

  it("已有键和逗号后补全", () => {
    const text = '{"a": 1, }';
    const result = completionsAt(text, 9, schema);
    expect(JSON.parse(applyOption(text, result!, "text"))).toEqual({
      a: 1,
      text: "",
    });
  });

  it("已有键内部只改名，保留原值", () => {
    const text = '{"a": 1, "b": 2}';
    const result = completionsAt(text, 11, schema);
    expect(JSON.parse(applyOption(text, result!, "text"))).toEqual({
      a: 1,
      text: 2,
    });
  });

  it("缺逗号时改名补逗号", () => {
    const text = '{"a": 1 "b": 2}';
    const result = completionsAt(text, 10, schema);
    expect(JSON.parse(applyOption(text, result!, "text"))).toEqual({
      a: 1,
      text: 2,
    });
  });

  it("未闭合键插入完整键值对", () => {
    const text = '{"te"}';
    const result = completionsAt(text, 4, schema);
    expect(JSON.parse(applyOption(text, result!, "text"))).toEqual({
      text: "",
    });
  });

  it("字符串 enum 的裸值位置提供候选", () => {
    const text = '{"mode": }';
    const result = completionsAt(text, 9, schema);
    expect(result?.options.map((option) => option.label)).toEqual([
      "fast",
      "slow",
    ]);
    expect(JSON.parse(applyOption(text, result!, "fast"))).toEqual({
      mode: "fast",
    });
  });

  it("字符串 enum 的值字符串提供候选", () => {
    const text = '{"mode": ""}';
    const result = completionsAt(text, 10, schema);
    expect(JSON.parse(applyOption(text, result!, "slow"))).toEqual({
      mode: "slow",
    });
  });

  it("boolean 部分 token 替换而不是追加", () => {
    const text = '{"flag": tru}';
    const result = completionsAt(text, 12, schema);
    expect(JSON.parse(applyOption(text, result!, "true"))).toEqual({
      flag: true,
    });
  });

  it("数字 enum 部分 token 替换而不是追加", () => {
    const text = '{"level": 1}';
    const result = completionsAt(text, 11, schema);
    expect(JSON.parse(applyOption(text, result!, "2"))).toEqual({
      level: 2,
    });
  });

  it("根数组与嵌套对象返回 null", () => {
    expect(completionsAt("[]", 1, schema)).toBeNull();
    expect(completionsAt('{"nested": {}}', 12, schema)).toBeNull();
  });

  it("值结束后没有逗号时不提供键补全", () => {
    expect(completionsAt('{"a": 1}', 8, schema)).toBeNull();
  });

  it("非法文本不抛异常", () => {
    expect(() => completionsAt('{"a":', 5, schema)).not.toThrow();
    expect(() => completionsAt("", 0, schema)).not.toThrow();
  });

  it("已存在的键标注", () => {
    const result = completionsAt('{"text": "x", }', 14, schema);
    const option = result?.options.find((item) => item.label === "text");
    expect(option?.detail).toContain("已存在");
  });
});

describe("schemaCompletionSource", () => {
  it("可从纯函数文件直接调用", () => {
    const state = EditorState.create({ doc: "{}" });
    const context = new CompletionContext(state, 1, true);
    const result = schemaCompletionSource(() => schema)(context);
    expect(result?.options.map((option) => option.label)).toContain("text");
    expect(result?.filter).toBe(false);
  });
});
