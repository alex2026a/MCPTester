import { describe, expect, it } from "vitest";
import {
  CATEGORY_LABEL_KEY,
  METHOD_LABEL_KEY,
  RISK_LABEL_KEY,
  TAG_LABEL_KEY,
  caseMatchesCategory,
  methodLabelKey,
  riskLabelKey,
  tagLabelKey,
} from "./testingLabels";

describe("testingLabels", () => {
  it("方法/风险映射到已有 i18n key", () => {
    expect(methodLabelKey("tools_call")).toBe(
      METHOD_LABEL_KEY.tools_call,
    );
    expect(methodLabelKey("resources_read")).toBe(
      METHOD_LABEL_KEY.resources_read,
    );
    expect(methodLabelKey("prompts_get")).toBe(METHOD_LABEL_KEY.prompts_get);
    expect(methodLabelKey("unknown")).toBeNull();

    expect(riskLabelKey("read_only")).toBe("caseEditor.riskValue.readOnly");
    expect(riskLabelKey("destructive")).toBe(
      "caseEditor.riskValue.destructive",
    );
    expect(riskLabelKey("other")).toBeNull();
    expect(RISK_LABEL_KEY.write).toBe("caseEditor.riskValue.write");
  });

  it("内置与 taxonomy 预留的原始 tag 都有非空映射", () => {
    const expectedTags = [
      "positive",
      "positive:optional",
      "boundary",
      "boundary:min",
      "boundary:max",
      "boundary:enum",
      "boundary:invalid",
      "negative",
      "negative:missing_required",
      "negative:type",
      "negative:null",
      "negative:range",
      "negative:enum",
      "negative:format",
      "negative:additional_property",
      "negative:nested",
      "resource",
      "resource_template",
      "resource:invalid_uri",
      "prompt",
      "needs-review",
      "llm",
      "from-history",
      "prompt:missing_required",
      "smoke",
      "protocol:error",
    ];
    for (const tag of expectedTags) {
      expect(TAG_LABEL_KEY[tag], `缺少 ${tag} 的映射`).toBeTruthy();
      expect(tagLabelKey(tag), `缺少 ${tag} 的 key`).toBeTruthy();
    }
    expect(Object.keys(TAG_LABEL_KEY).sort()).toEqual([...expectedTags].sort());
    expect(tagLabelKey("custom:unknown")).toBeNull();
    expect(tagLabelKey("needs_review")).toBeNull();
  });

  it("类别映射完整", () => {
    expect(Object.keys(CATEGORY_LABEL_KEY).sort()).toEqual([
      "boundary",
      "negative",
      "positive",
      "prompt",
      "resource",
    ]);
  });

  it("类别按标签成员判定且可多命中", () => {
    const promptNegative = ["negative:missing_required", "prompt"];
    expect(caseMatchesCategory(promptNegative, "negative")).toBe(true);
    expect(caseMatchesCategory(promptNegative, "prompt")).toBe(true);
    expect(caseMatchesCategory(promptNegative, "positive")).toBe(false);

    const invalidResource = ["negative:missing_required", "resource:invalid_uri"];
    expect(caseMatchesCategory(invalidResource, "negative")).toBe(true);
    expect(caseMatchesCategory(invalidResource, "resource")).toBe(true);
    expect(caseMatchesCategory(invalidResource, "prompt")).toBe(false);

    expect(caseMatchesCategory(["positive", "resource"], "positive")).toBe(true);
    expect(caseMatchesCategory(["positive", "resource"], "resource")).toBe(true);
    expect(caseMatchesCategory(["boundary:max", "boundary"], "boundary")).toBe(
      true,
    );
    expect(caseMatchesCategory(["positive:optional"], "positive")).toBe(false);
    expect(caseMatchesCategory(["custom:tag"], "positive")).toBe(false);
    expect(caseMatchesCategory(["custom:tag"], "negative")).toBe(false);
  });
});
