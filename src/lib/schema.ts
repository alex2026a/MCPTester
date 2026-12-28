/** JSON Schema 基础校验（子集：required / type / enum；复杂关键字交由服务端） */

import { translate } from "../i18n";

export type SchemaObject = {
  type?: string;
  properties?: Record<string, SchemaObject>;
  /** 标准 JSON Schema 为根级数组；兼容部分服务端在字段上使用 boolean 的写法 */
  required?: string[] | boolean;
  /** false = 明确禁止额外字段；缺省/true/对象 = 允许 */
  additionalProperties?: boolean | SchemaObject;
  enum?: unknown[];
  description?: string;
  items?: SchemaObject;
  /** v0.8.3：只用于速查面板展示，不参与自动骨架 */
  const?: unknown;
  default?: unknown;
  examples?: unknown[];
  example?: unknown;
  /** 字符串长度上限（用于双列布局判定短字段） */
  maxLength?: number;
  /** JSON Schema format（如 date / date-time） */
  format?: string;
};

/** 字段是否必填（根级 required 数组 + 字段级 required: true） */
export function isFieldRequired(
  root: SchemaObject,
  key: string,
  field: SchemaObject,
): boolean {
  return (
    (Array.isArray(root.required) && root.required.includes(key)) ||
    field.required === true
  );
}

/** 读取嵌套 schema 的必填字段名（用于复杂类型提示） */
export function requiredKeysOf(schema: SchemaObject | undefined): string[] {
  return schema && Array.isArray(schema.required) ? schema.required : [];
}

/** 必填判空：undefined / null / 空字符串 */
export function isEmptyValue(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

export function validateAgainstSchema(
  schema: unknown,
  value: Record<string, unknown>,
): string[] {
  const errors: string[] = [];
  if (!schema || typeof schema !== "object") return errors;
  const root = schema as SchemaObject;
  const requiredKeys = new Set<string>(
    Array.isArray(root.required) ? root.required : [],
  );
  for (const [key, field] of Object.entries(root.properties ?? {})) {
    if (field.required === true) requiredKeys.add(key);
  }
  for (const key of requiredKeys) {
    if (isEmptyValue(value[key])) {
      errors.push(translate("servers.schema.missingRequired", { key }));
    }
  }
  for (const [key, field] of Object.entries(root.properties ?? {})) {
    const v = value[key];
    if (isEmptyValue(v)) continue;
    switch (field.type) {
      case "string":
        if (typeof v !== "string")
          errors.push(translate("servers.schema.expectString", { key }));
        break;
      case "number":
      case "integer":
        if (typeof v !== "number")
          errors.push(translate("servers.schema.expectNumber", { key }));
        break;
      case "boolean":
        if (typeof v !== "boolean")
          errors.push(translate("servers.schema.expectBoolean", { key }));
        break;
      case "object":
        if (typeof v !== "object" || Array.isArray(v))
          errors.push(translate("servers.schema.expectObject", { key }));
        break;
      case "array":
        if (!Array.isArray(v))
          errors.push(translate("servers.schema.expectArray", { key }));
        break;
      default:
        break;
    }
    if (field.enum && !field.enum.includes(v)) {
      errors.push(
        translate("servers.schema.enum", {
          key,
          values: field.enum.join(" / "),
        }),
      );
    }
  }
  return errors;
}

/** 历史参数回填时的 Schema 漂移处理（只处理顶层字段）。 */
export function filterKnownTopLevel(
  schema: unknown,
  params: Record<string, unknown>,
): {
  value: Record<string, unknown>;
  dropped: number;
  unknown: number;
  disallowsAdditional: boolean;
} {
  const root =
    schema && typeof schema === "object" ? (schema as SchemaObject) : null;
  const properties = root?.properties;
  const paramsKeys = Object.keys(params);

  if (!properties) {
    return {
      value: params,
      dropped: 0,
      unknown: 0,
      disallowsAdditional: false,
    };
  }

  const propertyNames = Object.keys(properties);
  if (propertyNames.length === 0) {
    if (root?.additionalProperties === false && paramsKeys.length > 0) {
      return {
        value: params,
        dropped: 0,
        unknown: paramsKeys.length,
        disallowsAdditional: true,
      };
    }
    return {
      value: params,
      dropped: 0,
      unknown: 0,
      disallowsAdditional: false,
    };
  }

  if (root?.additionalProperties === false) {
    const value = Object.fromEntries(
      Object.entries(params).filter(([key]) => key in properties),
    );
    return {
      value,
      dropped: paramsKeys.length - Object.keys(value).length,
      unknown: 0,
      disallowsAdditional: false,
    };
  }

  return {
    value: params,
    dropped: 0,
    unknown: paramsKeys.filter((key) => !(key in properties)).length,
    disallowsAdditional: false,
  };
}

/** 参数表单布局：单列，或双列（仅短字段并排） */
export type FormLayout = "single" | "double";

/** 宽松解析参数表单布局；未知值回退单列 */
export function normalizeFormLayout(value: unknown): FormLayout {
  return value === "double" ? "double" : "single";
}

/** 字段类型是否支持自动控件（复杂类型降级为 JSON 编辑） */
export function simpleControlType(
  field: SchemaObject,
): "string" | "number" | "boolean" | "enum" | null {
  if (field.enum && field.enum.length > 0) return "enum";
  switch (field.type) {
    case "string":
      return "string";
    case "number":
    case "integer":
      return "number";
    case "boolean":
      return "boolean";
    default:
      return null;
  }
}

/**
 * 双列布局下是否算短字段：
 * - number / integer / boolean / enum 始终可并排；
 * - string 仅在声明了较短 maxLength（≤ 64）或日期格式时可并排；
 * - 未限制长度的 string 与复杂类型（textarea）仍占整行。
 */
export function isCompactField(field: SchemaObject): boolean {
  const control = simpleControlType(field);
  if (control === null) return false;
  if (control !== "string") return true;
  if (
    typeof field.maxLength === "number" &&
    Number.isFinite(field.maxLength) &&
    field.maxLength >= 0 &&
    field.maxLength <= 64
  ) {
    return true;
  }
  return field.format === "date" || field.format === "date-time";
}

/* -------------------------------------------------------------------------- */
/* v0.8.3：JSON 模式参数骨架、合并与错误定位                                   */
/* -------------------------------------------------------------------------- */

/** JSON 解析错误的位置信息（offset 用于编辑器诊断） */
export type JsonErrorInfo = {
  line: number;
  column: number;
  offset: number;
};

function cloneJsonValue(value: unknown): unknown {
  if (value === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(value)) as unknown;
  } catch {
    return null;
  }
}

/** 安全写入自有属性，避免 __proto__ 字段名触发原型 setter */
function setOwn(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

/**
 * 骨架占位值：
 * - string（含 string enum）→ ""；
 * - number/boolean/array/object/非字符串 enum → null；
 * - const 是唯一合法值时使用 const；
 * - default/examples/example 只用于速查面板，不进入骨架。
 */
function skeletonValue(field: SchemaObject): unknown {
  if (Object.prototype.hasOwnProperty.call(field, "const")) {
    return cloneJsonValue(field.const);
  }
  if (field.type === "string") return "";
  return null;
}

function buildObjectSkeleton(
  root: SchemaObject,
  includeOptional: boolean,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(root.properties ?? {})) {
    const required = isFieldRequired(root, key, field);
    if (!required && !includeOptional) continue;
    setOwn(result, key, skeletonValue(field));
  }
  return result;
}

/** 按 Schema 生成顶层骨架；默认只含必填字段 */
export function buildArgumentsSkeleton(
  schema: unknown,
  options?: { includeOptional?: boolean },
): Record<string, unknown> {
  if (!schema || typeof schema !== "object") return {};
  return buildObjectSkeleton(
    schema as SchemaObject,
    options?.includeOptional ?? false,
  );
}

/** 只生成可选字段的骨架（供「插入可选」使用） */
export function buildOptionalArgumentsSkeleton(
  schema: unknown,
): Record<string, unknown> {
  if (!schema || typeof schema !== "object") return {};
  const root = schema as SchemaObject;
  const result: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(root.properties ?? {})) {
    if (isFieldRequired(root, key, field)) continue;
    setOwn(result, key, skeletonValue(field));
  }
  return result;
}

/** 单个字段的骨架值（供速查面板/补全使用） */
export function skeletonForField(field: SchemaObject): unknown {
  return skeletonValue(field);
}

/**
 * 只追加缺失字段：
 * - 保留 current 的键顺序和值（false/0/null/空字符串都不覆盖）；
 * - 自有但值为 undefined 的键视为缺失；
 * - 使用 defineProperty 写入，避免 __proto__ setter。
 */
export function mergeMissingFields(
  current: Record<string, unknown>,
  additions: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(current)) {
    setOwn(next, key, value);
  }
  for (const [key, value] of Object.entries(additions)) {
    if (
      !Object.prototype.hasOwnProperty.call(next, key) ||
      next[key] === undefined
    ) {
      setOwn(next, key, value);
    }
  }
  return next;
}

function lineColumnAt(
  text: string,
  offset: number,
): { line: number; column: number } {
  const clamped = Math.min(Math.max(offset, 0), text.length);
  const lines = text.slice(0, clamped).split(/\r\n|\r|\n/);
  return {
    line: lines.length,
    column: (lines[lines.length - 1]?.length ?? 0) + 1,
  };
}

function offsetFromLineColumn(
  text: string,
  line: number,
  column: number,
): number {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\n") {
      starts.push(index + 1);
    } else if (char === "\r") {
      if (text[index + 1] === "\n") index += 1;
      starts.push(index + 1);
    }
  }
  const lineIndex = Math.min(Math.max(line - 1, 0), starts.length - 1);
  const start = starts[lineIndex] ?? 0;
  const end =
    lineIndex + 1 < starts.length
      ? (starts[lineIndex + 1] ?? text.length)
      : text.length;
  return Math.min(start + Math.max(column - 1, 0), end);
}

/**
 * 解析 JSON 错误位置：
 * - "at position N" / "line X column Y" 精确解析；
 * - 当前 V8 的 "Unexpected token ... is not valid JSON" 没有位置，
 *   用最后一个非空白字符作为近似位置；
 * - "Unexpected end of JSON input" 用文本末尾。
 */
export function parseJsonErrorInfo(
  text: string,
  message: string,
): JsonErrorInfo | null {
  const positionMatch = /at position\s+(\d+)/i.exec(message);
  if (positionMatch) {
    const offset = Math.min(Math.max(Number(positionMatch[1]), 0), text.length);
    return { ...lineColumnAt(text, offset), offset };
  }

  const explicit = /line\s+(\d+)\s+column\s+(\d+)/i.exec(message);
  if (explicit) {
    const line = Math.max(Number(explicit[1]), 1);
    const column = Math.max(Number(explicit[2]), 1);
    return {
      line,
      column,
      offset: offsetFromLineColumn(text, line, column),
    };
  }

  if (/Unexpected end of JSON input/i.test(message)) {
    return { ...lineColumnAt(text, text.length), offset: text.length };
  }

  if (/Unexpected token|is not valid JSON/i.test(message)) {
    let offset = text.length;
    while (offset > 0 && /\s/.test(text[offset - 1] ?? "")) offset -= 1;
    if (offset > 0) offset -= 1;
    return { ...lineColumnAt(text, offset), offset };
  }

  return null;
}
