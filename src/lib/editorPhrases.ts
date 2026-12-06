/**
 * CodeMirror 6 可见文案映射（v0.8.3）
 *
 * EditorState.phrases 的 key 是 CodeMirror 内部英文原文，不是项目 catalog key；
 * 占位符使用 `$` / `$1`，不是 `{{count}}`。`on line` 没有 `$`，
 * CodeMirror 会在短语后拼接行号。
 */

import type { TFunction } from "../i18n";

export function buildEditorPhrases(t: TFunction): Record<string, string> {
  return {
    Find: t("jsonEditor.find"),
    Replace: t("jsonEditor.replace"),
    next: t("jsonEditor.next"),
    previous: t("jsonEditor.previous"),
    all: t("jsonEditor.all"),
    "match case": t("jsonEditor.matchCase"),
    regexp: t("jsonEditor.regexp"),
    "by word": t("jsonEditor.byWord"),
    replace: t("jsonEditor.replaceAction"),
    "replace all": t("jsonEditor.replaceAll"),
    close: t("jsonEditor.close"),
    "Fold line": t("jsonEditor.foldLine"),
    "Unfold line": t("jsonEditor.unfoldLine"),
    "Go to line": t("jsonEditor.goToLine"),
    go: t("jsonEditor.go"),
    "current match": t("jsonEditor.currentMatch"),
    "replaced $ matches": t("jsonEditor.replacedMatches"),
    "replaced match on line $": t("jsonEditor.replacedMatchOnLine"),
    "on line": t("jsonEditor.onLine"),
  };
}
