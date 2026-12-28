import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import {
  buildArgumentsSkeleton,
  buildOptionalArgumentsSkeleton,
  isCompactField,
  isFieldRequired,
  isEmptyValue,
  mergeMissingFields,
  parseJsonErrorInfo,
  requiredKeysOf,
  simpleControlType,
  skeletonForField,
  validateAgainstSchema,
  type FormLayout,
  type SchemaObject,
} from "../lib/schema";
import { translate, useT } from "../i18n";
import { toolHeaderParams } from "../lib/headerParams";
import { isSensitiveKey } from "../lib/sensitive";
import { usePreferenceStore } from "../stores/preferences";
import { writeClipboardText } from "../lib/clipboard";
import { historySuggestions } from "../lib/paramHistory";
import type { DraftPatch } from "../stores/drafts";
import { JsonEditor } from "./JsonEditor";
import { ParamHistoryInput } from "./ParamHistoryInput";

export type SchemaValidation = {
  /** 当前表单/JSON 文本对应的参数 */
  value: Record<string, unknown>;
  /** Schema 校验错误（JSON 解析失败时为空） */
  errors: string[];
  /** JSON 模式解析失败信息 */
  parseError: string | null;
  /** 仅 JSON 模式：存在且为空的顶层可选字段名 */
  emptyOptionalKeys: string[];
};

export type SchemaFormSnapshot = {
  values: Record<string, unknown>;
  jsonText: string;
  jsonMode: boolean;
  jsonError: string | null;
  touched: string[];
  submitted: boolean;
  jsonTouched: boolean;
};

export type SchemaFormHandle = {
  /** 提交前校验：展示错误、聚焦第一个错误字段，并返回当前参数 */
  validate: () => SchemaValidation;
  /** 只读取当前参数，不触发错误展示（供「仍要发送」使用） */
  readValue: () => SchemaValidation;
  /** 用历史参数回填（保持当前表单/JSON 模式） */
  apply: (value: Record<string, unknown>) => void;
  /** 清空参数 */
  clear: () => void;
  /** 读取当前内部状态（含 JSON 文本/模式），供撤销使用 */
  snapshot: () => SchemaFormSnapshot;
  /** 恢复快照，并触发一次 onChange */
  restore: (snapshot: SchemaFormSnapshot) => void;
};

function parseArguments(text: string): {
  value: Record<string, unknown> | null;
  error: string | null;
} {
  try {
    const parsed = JSON.parse(text || "{}") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { value: null, error: translate("schemaForm.parseNotObject") };
    }
    return { value: parsed as Record<string, unknown>, error: null };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const info = parseJsonErrorInfo(text, message);
    return {
      value: null,
      error: info
        ? translate("schemaForm.parseFailedAt", {
            line: info.line,
            column: info.column,
            error: message,
          })
        : translate("schemaForm.parseFailed", { error: message }),
    };
  }
}

/** JSON 模式下存在但为空的顶层可选字段 */
function findEmptyOptionalKeys(
  root: SchemaObject,
  value: Record<string, unknown>,
): string[] {
  return Object.entries(root.properties ?? {})
    .filter(([key, field]) => !isFieldRequired(root, key, field))
    .filter(
      ([key]) =>
        Object.prototype.hasOwnProperty.call(value, key) &&
        isEmptyValue(value[key]),
    )
    .map(([key]) => key);
}

/** 必填空值时的边框/底色 */
function missingClass(missing: boolean): string {
  return missing ? "border-red-300 bg-red-50/40" : "border-slate-200";
}

/** 工具栏开关按钮样式 */
function toggleButtonClass(active: boolean): string {
  return active
    ? "rounded border border-sky-300 bg-sky-50 px-2 py-0.5 text-xs text-sky-700"
    : "rounded border border-slate-200 px-2 py-0.5 text-xs text-slate-500 hover:bg-slate-50";
}

/** 速查面板展示 Schema 值：对象/数组用 JSON，避免 [object Object] */
function formatSchemaValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "null";
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/** JSON Schema 驱动表单：基础类型自动控件；数组/对象/嵌套降级为 JSON 编辑 */
export function SchemaForm({
  schema,
  onChange,
  onDirty,
  initial,
  initialJsonText,
  initialJsonMode,
  onDraftChange,
  maskSensitive = false,
  showHeaderParams = false,
  fieldHistory,
  layout = "single",
  onLayoutChange,
  ref,
}: {
  schema: unknown;
  onChange: (value: Record<string, unknown>) => void;
  /** 任何输入（含 JSON 解析失败）都触发，用于清除“已载入历史参数”提示 */
  onDirty?: () => void;
  /** 预填参数（重放场景） */
  initial?: Record<string, unknown> | null;
  /** P2：恢复的 JSON 原文（仅在挂载时读取） */
  initialJsonText?: string;
  /** P2：恢复时是否停留在 JSON 模式（仅在挂载时读取） */
  initialJsonMode?: boolean;
  /** P2：参数/原文/模式变化时上报完整草稿 */
  onDraftChange?: (draft: DraftPatch) => void;
  /** 表单模式把敏感字段渲染为 password（JSON 模式不掩码） */
  maskSensitive?: boolean;
  /** 显示 MCP 2026-07-28 x-mcp-header 参数徽标；由调用方按传输/协议 gate */
  showHeaderParams?: boolean;
  /** 接口页字段级历史值建议；不传则不启用（如交互输入对话框） */
  fieldHistory?: Record<string, readonly string[]>;
  /** 参数布局：默认单列；double 时短字段两列并排，长字段整行 */
  layout?: FormLayout;
  /** 提供时在工具栏显示双列快捷开关；点击上报目标布局，由调用方持久化 */
  onLayoutChange?: (layout: FormLayout) => void;
  ref?: Ref<SchemaFormHandle>;
}) {
  const { t } = useT();
  const root = useMemo(() => (schema ?? {}) as SchemaObject, [schema]);
  const headerParams = useMemo(() => {
    if (!showHeaderParams) return new Map<string, string>();
    return new Map(
      toolHeaderParams(schema).map((item) => [item.argument, item.header]),
    );
  }, [schema, showHeaderParams]);
  const fields = useMemo(() => Object.entries(root.properties ?? {}), [root]);
  const requiredFirst = usePreferenceStore((state) => state.requiredFirst);
  const setRequiredFirst = usePreferenceStore(
    (state) => state.setRequiredFirst,
  );
  // 必填优先只做稳定分组，组内仍保持服务端原始声明顺序。
  const orderedFields = useMemo(() => {
    if (!requiredFirst) return fields;
    const required = fields.filter(([key, field]) =>
      isFieldRequired(root, key, field),
    );
    const optional = fields.filter(
      ([key, field]) => !isFieldRequired(root, key, field),
    );
    if (required.length === 0 || optional.length === 0) return fields;
    return [...required, ...optional];
  }, [fields, requiredFirst, root]);
  const [values, setValues] = useState<Record<string, unknown>>(initial ?? {});
  const [jsonMode, setJsonMode] = useState(initialJsonMode ?? false);
  const [jsonText, setJsonText] = useState(
    initialJsonText ?? JSON.stringify(initial ?? {}, null, 2),
  );
  const [jsonError, setJsonError] = useState<string | null>(() =>
    initialJsonMode && initialJsonText
      ? parseArguments(initialJsonText).error
      : null,
  );
  const [touched, setTouched] = useState<Set<string>>(() => new Set());
  const [submitted, setSubmitted] = useState(false);
  const [jsonTouched, setJsonTouched] = useState(() => Boolean(jsonError));
  const [validateNonce, setValidateNonce] = useState(0);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [copyFailedField, setCopyFailedField] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const requiredNames = useMemo(
    () =>
      fields
        .filter(([key, field]) => isFieldRequired(root, key, field))
        .map(([key]) => key),
    [fields, root],
  );

  const optionalNames = useMemo(
    () =>
      fields
        .filter(([key, field]) => !isFieldRequired(root, key, field))
        .map(([key]) => key),
    [fields, root],
  );

  const autoTemplateText = useMemo(
    () =>
      JSON.stringify(
        mergeMissingFields(values, buildArgumentsSkeleton(schema)),
        null,
        2,
      ),
    [schema, values],
  );

  const parsedJson = useMemo(
    () => (jsonMode ? parseArguments(jsonText) : null),
    [jsonMode, jsonText],
  );

  const isAutoTemplate = jsonMode && jsonText === autoTemplateText;
  const hasRequiredPlaceholder =
    Boolean(parsedJson?.value) &&
    requiredNames.some((name) => isEmptyValue(parsedJson?.value?.[name]));

  const emptyOptionalKeys = useMemo(
    () =>
      jsonMode && parsedJson?.value
        ? findEmptyOptionalKeys(root, parsedJson.value)
        : [],
    [jsonMode, parsedJson, root],
  );

  const emitDraft = useCallback(
    (
      args: Record<string, unknown>,
      text: string | undefined,
      mode: boolean,
    ) => {
      onDraftChange?.({ args, jsonText: text, jsonMode: mode });
    },
    [onDraftChange],
  );

  const errors = useMemo(() => {
    if (!jsonMode) return validateAgainstSchema(schema, values);
    if (!parsedJson?.value) return parsedJson?.error ? [parsedJson.error] : [];
    return validateAgainstSchema(schema, parsedJson.value);
  }, [jsonMode, parsedJson, schema, values]);

  function update(key: string, value: unknown) {
    onDirty?.();
    const next = { ...values, [key]: value };
    setValues(next);
    onChange(next);
    emitDraft(next, jsonMode ? jsonText : undefined, jsonMode);
  }

  function touch(key: string) {
    setTouched((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }

  const readValue = useCallback((): SchemaValidation => {
    if (!jsonMode) {
      return {
        value: values,
        errors: validateAgainstSchema(schema, values),
        parseError: null,
        emptyOptionalKeys: [],
      };
    }
    const parsed = parseArguments(jsonText);
    if (!parsed.value) {
      return {
        value: {},
        errors: [],
        parseError: parsed.error,
        emptyOptionalKeys: [],
      };
    }
    return {
      value: parsed.value,
      errors: validateAgainstSchema(schema, parsed.value),
      parseError: null,
      emptyOptionalKeys: findEmptyOptionalKeys(root, parsed.value),
    };
  }, [jsonMode, jsonText, root, schema, values]);

  const validate = useCallback((): SchemaValidation => {
    const result = readValue();
    if (result.parseError) {
      setJsonError(result.parseError);
      setJsonTouched(true);
    }
    setSubmitted(true);
    setValidateNonce((value) => value + 1);
    return result;
  }, [readValue]);

  const apply = useCallback(
    (value: Record<string, unknown>) => {
      const nextText = JSON.stringify(value, null, 2);
      setValues(value);
      setJsonText(nextText);
      setJsonError(null);
      setTouched(new Set());
      setSubmitted(false);
      setJsonTouched(false);
      onChange(value);
      emitDraft(value, jsonMode ? nextText : undefined, jsonMode);
    },
    [emitDraft, jsonMode, onChange],
  );

  const clear = useCallback(() => {
    onDirty?.();
    apply({});
  }, [apply, onDirty]);

  const snapshot = useCallback(
    (): SchemaFormSnapshot => ({
      values,
      jsonText,
      jsonMode,
      jsonError,
      touched: [...touched],
      submitted,
      jsonTouched,
    }),
    [jsonError, jsonMode, jsonText, jsonTouched, submitted, touched, values],
  );

  const restore = useCallback(
    (next: SchemaFormSnapshot) => {
      setValues(next.values);
      setJsonText(next.jsonText);
      setJsonMode(next.jsonMode);
      setJsonError(next.jsonError);
      setTouched(new Set(next.touched));
      setSubmitted(next.submitted);
      setJsonTouched(next.jsonTouched);
      onChange(next.values);
      emitDraft(
        next.values,
        next.jsonMode ? next.jsonText : undefined,
        next.jsonMode,
      );
    },
    [emitDraft, onChange],
  );

  useImperativeHandle(
    ref,
    () => ({ validate, readValue, apply, clear, snapshot, restore }),
    [apply, clear, readValue, restore, snapshot, validate],
  );

  // 提交失败后聚焦第一个错误控件（等本次渲染把 aria-invalid 刷到 DOM 上）
  useEffect(() => {
    if (validateNonce === 0) return;
    const node = containerRef.current?.querySelector<HTMLElement>(
      '[aria-invalid="true"]',
    );
    node?.focus();
    node?.scrollIntoView?.({ block: "nearest" });
  }, [validateNonce]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  function switchToJson() {
    setJsonText(autoTemplateText);
    setJsonError(null);
    setJsonTouched(false);
    setSubmitted(false);
    setTouched(new Set());
    setJsonMode(true);
    emitDraft(values, autoTemplateText, true);
  }

  function switchToForm() {
    if (jsonText === autoTemplateText) {
      setJsonError(null);
      setJsonTouched(false);
      setSubmitted(false);
      setTouched(new Set());
      setJsonMode(false);
      emitDraft(values, undefined, false);
      return;
    }
    const parsed = parseArguments(jsonText);
    if (!parsed.value) {
      setJsonError(parsed.error);
      setJsonTouched(true);
      return;
    }
    setValues(parsed.value);
    onChange(parsed.value);
    setJsonError(null);
    setSubmitted(false);
    setTouched(new Set());
    setJsonMode(false);
    emitDraft(parsed.value, undefined, false);
  }

  function applySkeleton(kind: "required" | "optional") {
    const parsed = parseArguments(jsonText);
    if (!parsed.value) {
      setJsonError(parsed.error);
      setJsonTouched(true);
      return;
    }
    const additions =
      kind === "required"
        ? buildArgumentsSkeleton(schema)
        : buildOptionalArgumentsSkeleton(schema);
    const merged = mergeMissingFields(parsed.value, additions);
    const nextText = JSON.stringify(merged, null, 2);
    setJsonText(nextText);
    setValues(merged);
    setJsonError(null);
    setJsonTouched(false);
    setSubmitted(false);
    setTouched(new Set());
    onDirty?.();
    onChange(merged);
    emitDraft(merged, nextText, true);
  }

  function formatJson() {
    const parsed = parseArguments(jsonText);
    if (!parsed.value) {
      setJsonError(parsed.error);
      setJsonTouched(true);
      return;
    }
    const nextText = JSON.stringify(parsed.value, null, 2);
    setJsonText(nextText);
    setJsonError(null);
    setJsonTouched(false);
    onDirty?.();
    emitDraft(values, nextText, true);
  }

  function insertField(key: string) {
    const parsed = parseArguments(jsonText);
    if (!parsed.value) {
      setJsonError(parsed.error);
      setJsonTouched(true);
      return;
    }
    if (Object.prototype.hasOwnProperty.call(parsed.value, key)) return;
    const field = root.properties?.[key];
    if (!field) return;
    const next = mergeMissingFields(parsed.value, {
      [key]: skeletonForField(field),
    });
    const nextText = JSON.stringify(next, null, 2);
    setJsonText(nextText);
    setValues(next);
    setJsonError(null);
    setJsonTouched(false);
    setSubmitted(false);
    setTouched(new Set());
    onDirty?.();
    onChange(next);
    emitDraft(next, nextText, true);
  }

  function clearCopyTimer() {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }

  async function copyFieldName(key: string) {
    try {
      await writeClipboardText(key);
      setCopyFailedField(null);
      setCopiedField(key);
      clearCopyTimer();
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedField(null);
        copyTimerRef.current = null;
      }, 1400);
    } catch {
      setCopiedField(null);
      setCopyFailedField(key);
      clearCopyTimer();
      copyTimerRef.current = window.setTimeout(() => {
        setCopyFailedField(null);
        copyTimerRef.current = null;
      }, 1400);
    }
  }

  return (
    <div ref={containerRef} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-slate-400">
          {t("schemaForm.args")}
          {requiredNames.length > 0 ? (
            <span className="ml-2 text-red-500">
              {t("schemaForm.requiredCount", {
                count: requiredNames.length,
              })}
            </span>
          ) : null}
        </span>
        <div className="flex flex-wrap items-center justify-end gap-1">
          {!jsonMode && requiredNames.length > 0 ? (
            <button
              type="button"
              aria-pressed={requiredFirst}
              className={toggleButtonClass(requiredFirst)}
              title={t("schemaForm.requiredFirstTitle")}
              onClick={() => setRequiredFirst(!requiredFirst)}
            >
              {t("schemaForm.requiredFirst")}
            </button>
          ) : null}
          {!jsonMode && fields.length > 0 && onLayoutChange ? (
            <button
              type="button"
              aria-pressed={layout === "double"}
              className={toggleButtonClass(layout === "double")}
              title={t("schemaForm.compactLayoutTitle")}
              onClick={() =>
                onLayoutChange(layout === "double" ? "single" : "double")
              }
            >
              {t("schemaForm.compactLayout")}
            </button>
          ) : null}
          {jsonMode ? (
            <>
              <button
                type="button"
                className="rounded border border-slate-200 px-2 py-0.5 text-xs text-slate-500 hover:bg-slate-50"
                title={t("schemaForm.fillRequiredTitle")}
                onClick={() => applySkeleton("required")}
              >
                {t("schemaForm.fillRequired")}
              </button>
              {optionalNames.length > 0 ? (
                <button
                  type="button"
                  className="rounded border border-slate-200 px-2 py-0.5 text-xs text-slate-500 hover:bg-slate-50"
                  title={t("schemaForm.insertOptionalTitle")}
                  onClick={() => applySkeleton("optional")}
                >
                  {t("schemaForm.insertOptional")}
                </button>
              ) : null}
              <button
                type="button"
                className="rounded border border-slate-200 px-2 py-0.5 text-xs text-slate-500 hover:bg-slate-50"
                title={t("schemaForm.formatJsonTitle")}
                onClick={formatJson}
              >
                {t("schemaForm.formatJson")}
              </button>
            </>
          ) : null}
          <button
            type="button"
            className="rounded border border-slate-200 px-2 py-0.5 text-xs text-slate-500 hover:bg-slate-50"
            title={t("schemaForm.clearTitle")}
            onClick={clear}
          >
            {t("schemaForm.clear")}
          </button>
          <button
            type="button"
            className="rounded border border-slate-200 px-2 py-0.5 text-xs text-slate-500 hover:bg-slate-50"
            onClick={jsonMode ? switchToForm : switchToJson}
          >
            {jsonMode ? t("schemaForm.formMode") : t("schemaForm.jsonMode")}
          </button>
        </div>
      </div>

      {jsonMode ? (
        <div className="space-y-1">
          {requiredNames.length > 0 ? (
            <div className="text-[11px] text-red-500">
              {t("schemaForm.requiredFields", {
                names: requiredNames.join(t("common.listSeparator")),
              })}
            </div>
          ) : null}
          <JsonEditor
            value={jsonText}
            onChange={(text) => {
              onDirty?.();
              setJsonText(text);
              const parsed = parseArguments(text);
              if (!parsed.value) {
                setJsonError(parsed.error);
                emitDraft(values, text, true);
                return;
              }
              setJsonError(null);
              setValues(parsed.value);
              onChange(parsed.value);
              emitDraft(parsed.value, text, true);
            }}
            onBlur={() => setJsonTouched(true)}
            ariaLabel={t("schemaForm.argsJsonAria")}
            invalid={Boolean(jsonError)}
            schema={schema}
          />
          {isAutoTemplate && hasRequiredPlaceholder ? (
            <div className="text-[11px] text-slate-400">
              {t("schemaForm.skeletonHint")}
            </div>
          ) : null}
          {submitted && emptyOptionalKeys.length > 0 ? (
            <ul role="alert" className="space-y-0.5 text-xs text-amber-700">
              {emptyOptionalKeys.map((key) => (
                <li key={key}>
                  {t("schemaForm.emptyOptionalWarning", { key })}
                </li>
              ))}
            </ul>
          ) : null}
          <details className="rounded border border-slate-200 bg-slate-50/50">
            <summary className="cursor-pointer px-2 py-1 text-xs text-slate-500">
              {t("schemaForm.referenceTitle")} ({fields.length})
            </summary>
            <div className="space-y-2 border-t border-slate-200 p-2">
              <div className="text-[11px] text-slate-400">
                {t("schemaForm.referenceHint")}
              </div>
              {!parsedJson?.value ? (
                <div className="text-[11px] text-amber-700">
                  {t("schemaForm.referenceInvalid")}
                </div>
              ) : null}
              {fields.length === 0 ? (
                <div className="text-[11px] text-slate-400">
                  {t("schemaForm.referenceEmpty")}
                </div>
              ) : (
                fields.map(([key, field]) => {
                  const required = isFieldRequired(root, key, field);
                  const exists = Boolean(
                    parsedJson?.value &&
                    Object.prototype.hasOwnProperty.call(parsedJson.value, key),
                  );
                  const canInsert = Boolean(parsedJson?.value) && !exists;
                  const insertAria = exists
                    ? t("schemaForm.referenceExistsAria", { key })
                    : canInsert
                      ? t("schemaForm.referenceInsertAria", { key })
                      : t("schemaForm.referenceInvalid");
                  const enumValues =
                    field.enum && field.enum.length > 0
                      ? field.enum.map(formatSchemaValue).join(" / ")
                      : null;
                  const itemEnum =
                    field.type === "array" &&
                    field.items?.enum &&
                    field.items.enum.length > 0
                      ? field.items.enum.map(formatSchemaValue).join(" / ")
                      : null;
                  const defaultValue = Object.prototype.hasOwnProperty.call(
                    field,
                    "default",
                  )
                    ? formatSchemaValue(field.default)
                    : null;
                  const exampleValue = field.examples?.length
                    ? formatSchemaValue(field.examples[0])
                    : Object.prototype.hasOwnProperty.call(field, "example")
                      ? formatSchemaValue(field.example)
                      : null;
                  const constValue = Object.prototype.hasOwnProperty.call(
                    field,
                    "const",
                  )
                    ? formatSchemaValue(field.const)
                    : null;
                  const nestedRequired = requiredKeysOf(field);
                  const itemRequired =
                    field.type === "array" ? requiredKeysOf(field.items) : [];
                  return (
                    <div
                      key={key}
                      className="space-y-1 border-b border-slate-200 pb-2 last:border-0 last:pb-0"
                    >
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="font-mono text-xs text-slate-700">
                          {key}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {field.type ?? "any"}
                        </span>
                        <span
                          className={
                            required
                              ? "rounded bg-red-50 px-1 py-0.5 text-[10px] font-medium text-red-600"
                              : "rounded bg-slate-100 px-1 py-0.5 text-[10px] text-slate-500"
                          }
                        >
                          {required
                            ? t("schemaForm.required")
                            : t("schemaForm.referenceOptional")}
                        </span>
                        <div className="ml-auto flex items-center gap-1">
                          <button
                            type="button"
                            disabled={!canInsert}
                            aria-label={insertAria}
                            title={insertAria}
                            className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                            onClick={() => insertField(key)}
                          >
                            {exists
                              ? t("schemaForm.referenceInserted")
                              : t("schemaForm.referenceInsert")}
                          </button>
                          <button
                            type="button"
                            aria-label={t("schemaForm.referenceCopyAria", {
                              key,
                            })}
                            title={t("schemaForm.referenceCopyAria", { key })}
                            className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] text-slate-600 hover:bg-slate-50"
                            onClick={() => void copyFieldName(key)}
                          >
                            {copiedField === key
                              ? t("schemaForm.referenceCopied")
                              : copyFailedField === key
                                ? t("schemaForm.referenceCopyFailed")
                                : t("schemaForm.referenceCopy")}
                          </button>
                        </div>
                      </div>
                      {field.description ? (
                        <div className="text-[11px] text-slate-500">
                          {field.description}
                        </div>
                      ) : null}
                      {nestedRequired.length > 0 ? (
                        <div className="text-[11px] text-red-500">
                          {t("schemaForm.nestedRequired", {
                            names: nestedRequired.join(
                              t("common.listSeparator"),
                            ),
                          })}
                        </div>
                      ) : null}
                      {itemRequired.length > 0 ? (
                        <div className="text-[11px] text-red-500">
                          {t("schemaForm.itemRequired", {
                            names: itemRequired.join(t("common.listSeparator")),
                          })}
                        </div>
                      ) : null}
                      {enumValues ? (
                        <div className="text-[11px] text-slate-500">
                          {t("schemaForm.referenceEnum", {
                            values: enumValues,
                          })}
                        </div>
                      ) : itemEnum ? (
                        <div className="text-[11px] text-slate-500">
                          {t("schemaForm.referenceEnum", {
                            values: itemEnum,
                          })}
                        </div>
                      ) : null}
                      {defaultValue !== null ? (
                        <div className="text-[11px] text-slate-500">
                          {t("schemaForm.referenceDefault", {
                            value: defaultValue,
                          })}
                        </div>
                      ) : null}
                      {exampleValue !== null ? (
                        <div className="text-[11px] text-slate-500">
                          {t("schemaForm.referenceExample", {
                            value: exampleValue,
                          })}
                        </div>
                      ) : null}
                      {constValue !== null ? (
                        <div className="text-[11px] text-slate-500">
                          {t("schemaForm.referenceConst", {
                            value: constValue,
                          })}
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          </details>
        </div>
      ) : fields.length === 0 ? (
        <div className="text-xs text-slate-400">{t("schemaForm.noArgs")}</div>
      ) : (
        <div className="param-form-fields">
          <div
            className={
              layout === "double"
                ? "param-form-grid param-form-grid--double"
                : "param-form-grid"
            }
          >
            {orderedFields.map(([key, field]) => {
              const required = isFieldRequired(root, key, field);
              const control = simpleControlType(field);
              const current = values[key];
              const missing = required && isEmptyValue(current);
              const showMissing = missing && (submitted || touched.has(key));
              const nestedRequired = requiredKeysOf(field);
              const itemRequired =
                field.type === "array" ? requiredKeysOf(field.items) : [];
              return (
                <div
                  key={key}
                  className={
                    layout === "double" && !isCompactField(field)
                      ? "space-y-1 param-form-field--wide"
                      : "space-y-1"
                  }
                >
                  <label className="flex flex-wrap items-center gap-1 text-xs text-slate-600">
                    {required ? (
                      <span className="text-red-500" aria-hidden="true">
                        *
                      </span>
                    ) : null}
                    <span
                      className={
                        required ? "font-medium text-slate-800" : undefined
                      }
                    >
                      {key}
                    </span>
                    {required ? (
                      <span className="rounded bg-red-50 px-1 py-0.5 text-[10px] font-medium text-red-600">
                        {t("schemaForm.required")}
                      </span>
                    ) : null}
                    <span className="text-slate-400">{field.type ?? ""}</span>
                    {headerParams.has(key) ? (
                      <span
                        className="rounded bg-sky-50 px-1 py-0.5 text-[10px] font-medium text-sky-700"
                        title={t("schemaForm.httpHeaderTitle", {
                          header: headerParams.get(key) ?? "",
                        })}
                      >
                        {t("schemaForm.httpHeader")}
                      </span>
                    ) : null}
                  </label>
                  {field.description ? (
                    <div className="text-xs text-slate-400">
                      {field.description}
                    </div>
                  ) : null}
                  {nestedRequired.length > 0 ? (
                    <div className="text-[11px] text-red-500">
                      {t("schemaForm.nestedRequired", {
                        names: nestedRequired.join(t("common.listSeparator")),
                      })}
                    </div>
                  ) : null}
                  {itemRequired.length > 0 ? (
                    <div className="text-[11px] text-red-500">
                      {t("schemaForm.itemRequired", {
                        names: itemRequired.join(t("common.listSeparator")),
                      })}
                    </div>
                  ) : null}
                  {control === "boolean" ? (
                    <span
                      className={
                        showMissing
                          ? "inline-flex rounded border border-red-300 p-0.5"
                          : "inline-flex"
                      }
                    >
                      <input
                        type="checkbox"
                        aria-label={key}
                        aria-required={required || undefined}
                        aria-invalid={showMissing || undefined}
                        checked={current === true}
                        onChange={(e) => update(key, e.target.checked)}
                        onBlur={() => touch(key)}
                      />
                    </span>
                  ) : control === "enum" ? (
                    <select
                      aria-label={key}
                      aria-required={required || undefined}
                      aria-invalid={showMissing || undefined}
                      className={`w-full rounded border px-2 py-1 text-sm ${missingClass(showMissing)}`}
                      value={typeof current === "string" ? current : ""}
                      onChange={(e) => update(key, e.target.value)}
                      onBlur={() => touch(key)}
                    >
                      <option value="">
                        {t("schemaForm.selectPlaceholder")}
                      </option>
                      {(field.enum ?? []).map((option) => (
                        <option key={String(option)} value={String(option)}>
                          {String(option)}
                        </option>
                      ))}
                    </select>
                  ) : control === "number" ? (
                    <ParamHistoryInput
                      type="number"
                      kind="number"
                      ariaLabel={key}
                      ariaRequired={required || undefined}
                      ariaInvalid={showMissing || undefined}
                      className={`w-full rounded border px-2 py-1 text-sm ${missingClass(showMissing)}`}
                      value={typeof current === "number" ? String(current) : ""}
                      onChange={(next) =>
                        update(key, next === "" ? undefined : Number(next))
                      }
                      onBlur={() => touch(key)}
                      suggestions={historySuggestions(
                        fieldHistory,
                        key,
                        "number",
                      )}
                    />
                  ) : control === "string" ? (
                    <ParamHistoryInput
                      type={
                        maskSensitive && isSensitiveKey(key)
                          ? "password"
                          : "text"
                      }
                      autoComplete={
                        maskSensitive && isSensitiveKey(key) ? "off" : undefined
                      }
                      ariaLabel={key}
                      ariaRequired={required || undefined}
                      ariaInvalid={showMissing || undefined}
                      className={`w-full rounded border px-2 py-1 text-sm ${missingClass(showMissing)}`}
                      value={typeof current === "string" ? current : ""}
                      onChange={(next) => update(key, next)}
                      onBlur={() => touch(key)}
                      suggestions={historySuggestions(
                        fieldHistory,
                        key,
                        "string",
                      )}
                    />
                  ) : (
                    <textarea
                      aria-label={key}
                      aria-required={required || undefined}
                      aria-invalid={showMissing || undefined}
                      placeholder={t("schemaForm.complexPlaceholder")}
                      className={`h-20 w-full rounded border p-2 font-mono text-xs ${missingClass(showMissing)}`}
                      value={
                        typeof current === "string"
                          ? current
                          : JSON.stringify(current ?? "")
                      }
                      onChange={(e) => {
                        try {
                          update(key, JSON.parse(e.target.value));
                        } catch {
                          // 输入过程中允许非 JSON 文本，提交前由校验兜底
                          update(key, e.target.value);
                        }
                      }}
                      onBlur={() => touch(key)}
                    />
                  )}
                  {missing && touched.has(key) && !submitted ? (
                    <div className="text-[11px] text-red-500">
                      {t("schemaForm.missingField")}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {submitted || (jsonMode && jsonTouched && jsonError) ? (
        errors.length > 0 ? (
          <ul role="alert" className="space-y-0.5 text-xs text-red-500">
            {errors.map((error) => (
              <li key={error}>{error}</li>
            ))}
          </ul>
        ) : null
      ) : null}
    </div>
  );
}
