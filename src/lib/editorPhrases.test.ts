import { describe, expect, it } from "vitest";
import { buildEditorPhrases } from "./editorPhrases";
import { translate } from "../i18n";
import { applyLocale } from "../stores/locale";

describe("buildEditorPhrases", () => {
  it("使用 CodeMirror 实际 phrase key", () => {
    applyLocale("zh-CN");
    const phrases = buildEditorPhrases(translate);
    expect(phrases.Find).toBe("查找");
    expect(phrases.Replace).toBe("替换");
    expect(phrases["match case"]).toBe("区分大小写");
    expect(phrases["Fold line"]).toBe("折叠行");
    expect(phrases["Go to line"]).toBe("跳到行");
    expect(phrases["current match"]).toBe("当前匹配");
  });

  it("保留 CM 的 $ 占位符，on line 不带占位符", () => {
    applyLocale("zh-CN");
    const phrases = buildEditorPhrases(translate);
    expect(phrases["replaced $ matches"]).toContain("$");
    expect(phrases["replaced match on line $"]).toContain("$");
    expect(phrases["on line"]).toBe("行号");
    expect(phrases["on line"]).not.toContain("$");
  });

  it("英文 phrases 使用英文原文", () => {
    applyLocale("en-US");
    const phrases = buildEditorPhrases(translate);
    expect(phrases.Find).toBe("Find");
    expect(phrases.replace).toBe("replace");
    expect(phrases["on line"]).toBe("on line");
  });
});
