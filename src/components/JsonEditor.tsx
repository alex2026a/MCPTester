/**
 * CodeMirror 6 JSON 编辑器（v0.8.3）
 *
 * - 行号、语法高亮、括号匹配、折叠、搜索；
 * - 本地化语法诊断；
 * - 顶层 Schema 补全（见 lib/jsonCompletion）；
 * - 受控 value，外部 apply/格式化/草稿恢复后同步文档。
 */

import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { basicSetup } from "codemirror";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, tooltips } from "@codemirror/view";
import { json } from "@codemirror/lang-json";
import { linter } from "@codemirror/lint";
import { translate, useT } from "../i18n";
import { buildEditorPhrases } from "../lib/editorPhrases";
import { schemaCompletionSource } from "../lib/jsonCompletion";
import { parseJsonErrorInfo } from "../lib/schema";

export type JsonEditorProps = {
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  ariaLabel: string;
  invalid?: boolean;
  schema: unknown;
};

const editorTheme = EditorView.theme({
  "&": {
    border: "1px solid #e2e8f0",
    borderRadius: "4px",
    backgroundColor: "#fff",
  },
  "&.cm-focused": { outline: "2px solid #bae6fd", outlineOffset: "0" },
  ".cm-scroller": {
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: "12px",
    minHeight: "10rem",
    maxHeight: "28rem",
    overflow: "auto",
  },
  ".cm-gutters": {
    backgroundColor: "#f8fafc",
    color: "#94a3b8",
    borderRight: "1px solid #e2e8f0",
  },
});

const jsonSyntaxLinter = linter((view) => {
  const text = view.state.doc.toString();
  try {
    JSON.parse(text || "{}");
    return [];
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const info = parseJsonErrorInfo(text, message);
    const offset = info?.offset ?? 0;
    return [
      {
        from: offset,
        to: Math.min(offset + 1, text.length),
        severity: "error" as const,
        message: translate("schemaForm.parseFailedAt", {
          line: info?.line ?? 1,
          column: info?.column ?? 1,
          error: message,
        }),
      },
    ];
  }
});

export function JsonEditor({
  value,
  onChange,
  onBlur,
  ariaLabel,
  invalid = false,
  schema,
}: JsonEditorProps) {
  const { t } = useT();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onBlurRef = useRef(onBlur);
  const schemaRef = useRef(schema);
  const valueRef = useRef(value);
  const ariaLabelRef = useRef(ariaLabel);
  const invalidRef = useRef(invalid);
  const applyingRef = useRef(false);
  const phrasesCompartment = useRef(new Compartment());

  const phrases = useMemo(() => buildEditorPhrases(t), [t]);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    onBlurRef.current = onBlur;
  }, [onBlur]);

  useEffect(() => {
    schemaRef.current = schema;
  }, [schema]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: valueRef.current,
        extensions: [
          basicSetup,
          json(),
          phrasesCompartment.current.of(
            EditorState.phrases.of(buildEditorPhrases(translate)),
          ),
          jsonSyntaxLinter,
          EditorState.languageData.of(() => [
            {
              autocomplete: schemaCompletionSource(() => schemaRef.current),
            },
          ]),
          EditorView.contentAttributes.of({
            "aria-label": ariaLabelRef.current,
            "aria-invalid": invalidRef.current ? "true" : "false",
            spellcheck: "false",
          }),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            if (applyingRef.current) return;
            onChangeRef.current(update.state.doc.toString());
          }),
          EditorView.domEventHandlers({
            blur: () => {
              onBlurRef.current?.();
              return false;
            },
          }),
          tooltips({ parent: document.body }),
          editorTheme,
        ],
      }),
    });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const content = viewRef.current?.contentDOM;
    content?.setAttribute("aria-label", ariaLabel);
  }, [ariaLabel]);

  useLayoutEffect(() => {
    const content = viewRef.current?.contentDOM;
    content?.setAttribute("aria-invalid", invalid ? "true" : "false");
  }, [invalid]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: phrasesCompartment.current.reconfigure(
        EditorState.phrases.of(phrases),
      ),
    });
  }, [phrases]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    applyingRef.current = true;
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
    });
    applyingRef.current = false;
  }, [value]);

  return <div ref={hostRef} />;
}
