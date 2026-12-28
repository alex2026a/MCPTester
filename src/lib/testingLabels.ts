import type { MessageKey } from "../i18n/types";
import type { TestMethod, TestRisk } from "../types/testing";

/** 预览筛选的类别（按标签成员判定，一条用例可命中多个类别）。 */
export type CaseCategory =
  | "positive"
  | "boundary"
  | "negative"
  | "resource"
  | "prompt";

export const METHOD_LABEL_KEY: Record<TestMethod, MessageKey> = {
  tools_call: "testingLabels.method.toolsCall",
  resources_read: "testingLabels.method.resourcesRead",
  prompts_get: "testingLabels.method.promptsGet",
};

/** 风险文案复用既有 caseEditor.riskValue.*，不重复定义 catalog。 */
export const RISK_LABEL_KEY: Record<TestRisk, MessageKey> = {
  read_only: "caseEditor.riskValue.readOnly",
  write: "caseEditor.riskValue.write",
  unknown: "caseEditor.riskValue.unknown",
  destructive: "caseEditor.riskValue.destructive",
};

export const CATEGORY_LABEL_KEY: Record<CaseCategory, MessageKey> = {
  positive: "testingLabels.category.positive",
  boundary: "testingLabels.category.boundary",
  negative: "testingLabels.category.negative",
  resource: "testingLabels.category.resource",
  prompt: "testingLabels.category.prompt",
};

/** 原始 tag（含连字符/冒号）→ i18n key；覆盖当前实现与 v0.2.1 taxonomy 全部标签。 */
export const TAG_LABEL_KEY: Record<string, MessageKey> = {
  positive: "testingLabels.tag.positive",
  "positive:optional": "testingLabels.tag.positiveOptional",
  boundary: "testingLabels.tag.boundary",
  "boundary:min": "testingLabels.tag.boundaryMin",
  "boundary:max": "testingLabels.tag.boundaryMax",
  "boundary:enum": "testingLabels.tag.boundaryEnum",
  "boundary:invalid": "testingLabels.tag.boundaryInvalid",
  negative: "testingLabels.tag.negative",
  "negative:missing_required": "testingLabels.tag.negativeMissingRequired",
  "negative:type": "testingLabels.tag.negativeType",
  "negative:null": "testingLabels.tag.negativeNull",
  "negative:range": "testingLabels.tag.negativeRange",
  "negative:enum": "testingLabels.tag.negativeEnum",
  "negative:format": "testingLabels.tag.negativeFormat",
  "negative:additional_property": "testingLabels.tag.negativeAdditionalProperty",
  "negative:nested": "testingLabels.tag.negativeNested",
  resource: "testingLabels.tag.resource",
  resource_template: "testingLabels.tag.resourceTemplate",
  "resource:invalid_uri": "testingLabels.tag.resourceInvalidUri",
  prompt: "testingLabels.tag.prompt",
  "needs-review": "testingLabels.tag.needsReview",
  llm: "testingLabels.tag.llm",
  "from-history": "testingLabels.tag.fromHistory",
  "prompt:missing_required": "testingLabels.tag.promptMissingRequired",
  smoke: "testingLabels.tag.smoke",
  "protocol:error": "testingLabels.tag.protocolError",
};

function hasOwn(record: Record<string, MessageKey>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

export function methodLabelKey(method: string): MessageKey | null {
  return hasOwn(METHOD_LABEL_KEY, method)
    ? METHOD_LABEL_KEY[method as TestMethod]
    : null;
}

export function riskLabelKey(risk: string): MessageKey | null {
  return hasOwn(RISK_LABEL_KEY, risk) ? RISK_LABEL_KEY[risk as TestRisk] : null;
}

export function tagLabelKey(tag: string): MessageKey | null {
  return hasOwn(TAG_LABEL_KEY, tag) ? TAG_LABEL_KEY[tag] : null;
}

/** 类别按标签成员判定（facet 语义）：资源/提示词负向用例也会命中“负向”。 */
export function caseMatchesCategory(
  tags: string[],
  category: CaseCategory,
): boolean {
  switch (category) {
    case "positive":
      return tags.includes("positive");
    case "boundary":
      return tags.some(
        (tag) => tag === "boundary" || tag.startsWith("boundary:"),
      );
    case "negative":
      return tags.some(
        (tag) => tag === "negative" || tag.startsWith("negative:"),
      );
    case "resource":
      return tags.some(
        (tag) =>
          tag === "resource" ||
          tag === "resource_template" ||
          tag.startsWith("resource:"),
      );
    case "prompt":
      return tags.includes("prompt");
  }
}
