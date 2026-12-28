import type { CapabilitySnapshot } from "../types/models";
import type { GenerationTarget, TestMethod } from "../types/testing";

export type TargetGroup = "tools" | "resources" | "templates" | "prompts";

export const TARGET_GROUPS: TargetGroup[] = [
  "tools",
  "resources",
  "templates",
  "prompts",
];

export interface TargetOption {
  key: string;
  method: TestMethod;
  target: string;
  label: string;
  detail: string;
  group: TargetGroup;
}

/** 目标唯一键：JSON 数组避免 URI 中分隔符歧义。 */
export function encodeTargetKey(target: GenerationTarget): string {
  return JSON.stringify([target.method, target.target]);
}

export function decodeTargetKey(key: string): GenerationTarget {
  const parsed: unknown = JSON.parse(key);
  if (
    Array.isArray(parsed) &&
    parsed.length === 2 &&
    typeof parsed[0] === "string" &&
    typeof parsed[1] === "string"
  ) {
    return { method: parsed[0] as TestMethod, target: parsed[1] };
  }
  throw new Error("invalid generation target key");
}

/** 从选中键集合解析目标并按 method + target 排序，保证 options key 稳定。 */
export function parseSelectedTargets(keys: Iterable<string>): GenerationTarget[] {
  return [...keys].map(decodeTargetKey).sort((left, right) => {
    const byMethod = left.method.localeCompare(right.method);
    return byMethod !== 0 ? byMethod : left.target.localeCompare(right.target);
  });
}

/** 把能力快照展开为可按类型分组选择的生成目标列表。 */
export function buildTargetOptions(
  snapshot: CapabilitySnapshot | null | undefined,
): TargetOption[] {
  if (!snapshot) return [];
  const options: TargetOption[] = [];
  for (const tool of snapshot.tools ?? []) {
    const target: GenerationTarget = { method: "tools_call", target: tool.name };
    options.push({
      key: encodeTargetKey(target),
      method: target.method,
      target: target.target,
      label: tool.name,
      detail: tool.description ?? "",
      group: "tools",
    });
  }
  for (const resource of snapshot.resources ?? []) {
    const target: GenerationTarget = {
      method: "resources_read",
      target: resource.uri,
    };
    options.push({
      key: encodeTargetKey(target),
      method: target.method,
      target: target.target,
      label: resource.name || resource.uri,
      detail: resource.uri,
      group: "resources",
    });
  }
  for (const template of snapshot.resource_templates ?? []) {
    const target: GenerationTarget = {
      method: "resources_read",
      target: template.uri_template,
    };
    options.push({
      key: encodeTargetKey(target),
      method: target.method,
      target: target.target,
      label: template.name || template.uri_template,
      detail: template.uri_template,
      group: "templates",
    });
  }
  for (const prompt of snapshot.prompts ?? []) {
    const target: GenerationTarget = {
      method: "prompts_get",
      target: prompt.name,
    };
    options.push({
      key: encodeTargetKey(target),
      method: target.method,
      target: target.target,
      label: prompt.name,
      detail: prompt.description ?? "",
      group: "prompts",
    });
  }
  return options;
}
