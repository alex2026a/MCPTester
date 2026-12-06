/**
 * JSON 模式顶层补全（v0.8.3）
 *
 * 只覆盖根对象的顶层属性与当前字段的 enum/boolean 值。
 * 文本非法时也尽量给出可用结果，不抛异常。
 */

import type {
  CompletionContext,
  CompletionResult,
} from "@codemirror/autocomplete";
import { translate } from "../i18n";
import { isFieldRequired, skeletonForField, type SchemaObject } from "./schema";

export type JsonCompletionOption = {
  label: string;
  apply: string;
  detail?: string;
  info?: string;
  type: "property" | "enum" | "constant";
};

export type JsonCompletionResult = {
  from: number;
  to: number;
  options: JsonCompletionOption[];
  /** 关闭 CM 默认前缀过滤，避免开引号参与匹配 */
  filter: false;
};

type RootContext = {
  text: string;
  pos: number;
  inString: boolean;
  stringStart: number;
};

function isEscaped(text: string, index: number): boolean {
  let count = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i -= 1) count += 1;
  return count % 2 === 1;
}

function previousSignificantIndex(text: string, from: number): number {
  for (let i = from; i >= 0; i -= 1) {
    if (!/\s/.test(text[i] ?? "")) return i;
  }
  return -1;
}

function findClosingQuote(text: string, from: number): number {
  for (let i = from; i < text.length; i += 1) {
    if (text[i] === '"' && !isEscaped(text, i)) return i;
  }
  return -1;
}

function parseStringLiteral(token: string): string | null {
  try {
    const value = JSON.parse(token) as unknown;
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

function findKeyBeforeColon(text: string, colonIndex: number): string | null {
  if (text[colonIndex] !== ":") return null;
  const close = previousSignificantIndex(text, colonIndex - 1);
  if (close < 0 || text[close] !== '"') return null;
  let start = close - 1;
  while (start >= 0) {
    if (text[start] === '"' && !isEscaped(text, start)) break;
    start -= 1;
  }
  if (start < 0) return null;
  return parseStringLiteral(text.slice(start, close + 1));
}

function enclosingKey(text: string, from: number): string | null {
  const colon = previousSignificantIndex(text, from - 1);
  if (colon < 0 || text[colon] !== ":") return null;
  return findKeyBeforeColon(text, colon);
}

function rootContext(text: string, pos: number): RootContext | null {
  let depth = 0;
  let inString = false;
  let stringStart = -1;
  let seenRoot = false;
  let rootIsObject = false;

  for (let i = 0; i < pos; i += 1) {
    const ch = text[i];
    if (inString) {
      if (ch === '"' && !isEscaped(text, i)) inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      stringStart = i;
      continue;
    }
    if (ch === "{" || ch === "[") {
      if (!seenRoot) {
        seenRoot = true;
        rootIsObject = ch === "{";
      }
      depth += 1;
    } else if (ch === "}" || ch === "]") {
      depth -= 1;
    }
  }

  if (!seenRoot || !rootIsObject || depth !== 1) return null;
  return {
    text,
    pos,
    inString,
    stringStart,
  };
}

function existingKeys(text: string): Set<string> {
  const result = new Set<string>();
  const pattern = /"((?:[^"\\]|\\.)*)"\s*:/g;
  let match: RegExpExecArray | null = pattern.exec(text);
  while (match) {
    const key = parseStringLiteral(`"${match[1]}"`);
    if (key !== null) result.add(key);
    match = pattern.exec(text);
  }
  return result;
}

function fieldDetail(
  root: SchemaObject,
  key: string,
  field: SchemaObject,
): string {
  const required = isFieldRequired(root, key, field);
  const type = field.type ?? "any";
  return `${type} · ${
    required
      ? translate("schemaForm.required")
      : translate("schemaForm.referenceOptional")
  }`;
}

function keyOptions(
  root: SchemaObject,
  text: string,
  comma: string,
  renameOnly: boolean,
): JsonCompletionOption[] {
  const existing = existingKeys(text);
  return Object.entries(root.properties ?? {}).map(([key, field]) => {
    const keyToken = JSON.stringify(key);
    const skeleton = JSON.stringify(skeletonForField(field));
    const exists = existing.has(key);
    return {
      label: key,
      apply: renameOnly
        ? `${comma}${keyToken}`
        : `${comma}${keyToken}: ${skeleton}`,
      detail: exists
        ? `${fieldDetail(root, key, field)} · ${translate("schemaForm.referenceInserted")}`
        : fieldDetail(root, key, field),
      info: field.description,
      type: "property",
    };
  });
}

function enumOptions(field: SchemaObject): JsonCompletionOption[] {
  const type = field.type ?? "any";
  return (field.enum ?? []).map((value) => ({
    label:
      typeof value === "string"
        ? value
        : (JSON.stringify(value) ?? String(value)),
    apply: JSON.stringify(value) ?? "null",
    detail: type,
    info: field.description,
    type: "enum",
  }));
}

function booleanOptions(): JsonCompletionOption[] {
  return ["true", "false"].map((value) => ({
    label: value,
    apply: value,
    type: "constant",
  }));
}

function tokenStart(text: string, pos: number): number {
  let start = pos;
  while (start > 0 && /[A-Za-z0-9_.+-]/.test(text[start - 1] ?? "")) {
    start -= 1;
  }
  return start;
}

export function completionsAt(
  text: string,
  pos: number,
  schema: unknown,
): JsonCompletionResult | null {
  if (!schema || typeof schema !== "object") return null;
  const root = schema as SchemaObject;
  if (!root.properties) return null;
  const context = rootContext(text, pos);
  if (!context) return null;

  const { inString, stringStart } = context;

  if (inString) {
    const before = previousSignificantIndex(text, stringStart - 1);
    const beforeChar = before >= 0 ? text[before] : "";
    const close = findClosingQuote(text, pos);
    const after = close >= 0 ? text.slice(close + 1) : "";
    const hasColon = close >= 0 && /^\s*:/.test(after);
    const to = close >= 0 ? close + 1 : pos;

    if (beforeChar === ":") {
      const key = enclosingKey(text, stringStart);
      const field = key ? root.properties[key] : undefined;
      if (!field?.enum?.length) return null;
      return {
        from: stringStart,
        to,
        options: enumOptions(field),
        filter: false,
      };
    }

    // key 字符串：缺逗号时 beforeChar 是值结束，不是 { 或 ,
    const comma = beforeChar === "{" || beforeChar === "," ? "" : ", ";
    return {
      from: stringStart,
      to,
      options: keyOptions(root, text, comma, hasColon),
      filter: false,
    };
  }

  const prev = previousSignificantIndex(text, pos - 1);
  const prevChar = prev >= 0 ? text[prev] : "";

  if (prevChar === "{" || prevChar === ",") {
    return {
      from: pos,
      to: pos,
      options: keyOptions(root, text, "", false),
      filter: false,
    };
  }

  const start = tokenStart(text, pos);
  if (start < pos) {
    const beforeToken = previousSignificantIndex(text, start - 1);
    if (beforeToken >= 0 && text[beforeToken] === ":") {
      const key = findKeyBeforeColon(text, beforeToken);
      const field = key ? root.properties[key] : undefined;
      if (field?.enum?.length) {
        return {
          from: start,
          to: pos,
          options: enumOptions(field),
          filter: false,
        };
      }
      if (field?.type === "boolean") {
        return {
          from: start,
          to: pos,
          options: booleanOptions(),
          filter: false,
        };
      }
    }
  }

  if (prevChar === ":") {
    const key = findKeyBeforeColon(text, prev);
    const field = key ? root.properties[key] : undefined;
    if (!field) return null;
    const from = tokenStart(text, pos);
    if (field.enum?.length) {
      return { from, to: pos, options: enumOptions(field), filter: false };
    }
    if (field.type === "boolean") {
      return { from, to: pos, options: booleanOptions(), filter: false };
    }
  }

  return null;
}

export function schemaCompletionSource(getSchema: () => unknown) {
  return (context: CompletionContext): CompletionResult | null => {
    const result = completionsAt(
      context.state.doc.toString(),
      context.pos,
      getSchema(),
    );
    if (!result) return null;
    return {
      from: result.from,
      to: result.to,
      options: result.options,
      filter: false,
    };
  };
}
