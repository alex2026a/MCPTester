/**
 * 中文残留扫描（v0.8.0）
 *
 * 产品代码中的界面文案必须走 i18n；这里用 TypeScript AST 检查字符串字面量、
 * 模板片段与 JSX 文本。注释不进入 AST，因此中文注释不会误报。
 */

import ts from "typescript";
import { describe, expect, it } from "vitest";

const CJK = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;

const SOURCES = import.meta.glob("../**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

function isProductPath(path: string): boolean {
  if (
    path.startsWith("./") ||
    path.startsWith("../i18n/") ||
    path.startsWith("../test/")
  ) {
    return false;
  }
  return !/\.test\.[^.]+$/.test(path);
}

function scanFile(path: string, text: string): string[] {
  const source = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const violations: string[] = [];
  const rel = path.replace(/^\.\.\//, "");

  function visit(node: ts.Node) {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node)
    ) {
      if (CJK.test(node.getText(source))) {
        const { line, character } = source.getLineAndCharacterOfPosition(
          node.getStart(source),
        );
        violations.push(
          `${rel}:${line + 1}:${character + 1} ${node.getText(source).trim()}`,
        );
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  return violations;
}

describe("产品代码中文残留", () => {
  it("src 下除 i18n/测试外不含中文字面量", () => {
    const violations = Object.entries(SOURCES)
      .filter(([path]) => isProductPath(path))
      .flatMap(([path, text]) => scanFile(path, text));
    expect(violations).toEqual([]);
  });
});
