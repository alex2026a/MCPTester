#!/usr/bin/env node
/**
 * IPC 命令契约校验。
 *
 * 三方一致性：
 * - Rust `#[tauri::command]` 函数（由 `cargo test --test ipc_registry` 保证与注册表一致）
 * - Rust `generate_handler!` 注册表
 * - 前端 `src/api/*.ts` 的 invoke 调用
 *
 * 本脚本额外校验：前端调用的每个命令都已在 Rust 注册，且 Rust 每个命令都有前端封装。
 * 解析失败（非字符串字面量、别名导入、格式异常的 generate_handler）一律非零退出。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const libPath = path.join(root, "src-tauri", "src", "lib.rs");
const commandsDir = path.join(root, "src-tauri", "src", "commands");
const apiDir = path.join(root, "src", "api");

const errors = [];

function fail(message) {
  errors.push(message);
}

function read(file) {
  return fs.readFileSync(file, "utf8");
}

function walk(dir, extension, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, extension, out);
    } else if (entry.isFile() && entry.name.endsWith(extension) && !entry.name.includes(".test.")) {
      out.push(full);
    }
  }
}

/** 去掉 Rust 注释，保留字符串字面量，避免注释里的 `]` 或逗号干扰扫描。 */
function stripRustComments(source) {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '"') {
      const start = i;
      i += 1;
      while (i < source.length) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      out += source.slice(start, i);
      continue;
    }
    if (ch === "/" && next === "/") {
      const end = source.indexOf("\n", i + 2);
      i = end === -1 ? source.length : end;
      out += " ";
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
      out += " ";
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function extractHandlerEntries(source) {
  const marker = "generate_handler!";
  const markerIndex = source.indexOf(marker);
  if (markerIndex === -1) {
    throw new Error("lib.rs 中未找到 generate_handler!");
  }
  const open = source.indexOf("[", markerIndex + marker.length);
  if (open === -1) {
    throw new Error("generate_handler! 后未找到 [");
  }

  let depth = 0;
  let close = -1;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "[") {
      depth += 1;
    } else if (source[i] === "]") {
      depth -= 1;
      if (depth === 0) {
        close = i;
        break;
      }
    }
  }
  if (close === -1) {
    throw new Error("generate_handler! 的 [] 不平衡");
  }

  const block = stripRustComments(source.slice(open + 1, close));
  const entries = block
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  for (const entry of entries) {
    if (!/^commands::[A-Za-z0-9_]+::[A-Za-z0-9_]+$/.test(entry)) {
      throw new Error(`无法识别的 generate_handler! 条目: ${JSON.stringify(entry)}`);
    }
  }
  return entries.map((entry) => entry.split("::").at(-1));
}

function countCommandAttributes() {
  const files = [];
  walk(commandsDir, ".rs", files);
  let count = 0;
  for (const file of files) {
    const source = stripRustComments(read(file));
    count += (source.match(/#\s*\[\s*tauri\s*::\s*command\b/g) ?? []).length;
  }
  return count;
}

function scanApiFile(file) {
  const source = read(file);
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const calls = [];

  function lineOf(node) {
    return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
  }

  function visit(node) {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === "@tauri-apps/api/core"
    ) {
      const clause = node.importClause;
      if (!clause || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) {
        fail(`${file}:${lineOf(node)} @tauri-apps/api/core 只允许命名导入`);
      } else {
        for (const element of clause.namedBindings.elements) {
          const imported = element.propertyName?.text ?? element.name.text;
          if (imported !== "invoke" || element.name.text !== "invoke") {
            fail(`${file}:${lineOf(element)} 只允许导入 invoke（禁止别名 ${element.name.text}）`);
          }
        }
      }
    }

    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "invoke"
    ) {
      const argument = node.arguments[0];
      if (
        !argument ||
        !(ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument))
      ) {
        fail(`${file}:${lineOf(node)} invoke 的第一个参数必须是字符串字面量`);
      } else {
        calls.push(argument.text);
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return calls;
}

function main() {
  const handlers = extractHandlerEntries(read(libPath));
  const commandCount = countCommandAttributes();

  if (handlers.length !== commandCount) {
    fail(`Rust 命令函数 ${commandCount} 个，但 generate_handler! 注册 ${handlers.length} 个`);
  }

  const apiFiles = [];
  walk(apiDir, ".ts", apiFiles);
  const tsCommands = apiFiles.flatMap(scanApiFile);

  const rustSet = new Set(handlers);
  const tsSet = new Set(tsCommands);

  const duplicates = tsCommands.filter((name, index) => tsCommands.indexOf(name) !== index);
  for (const name of new Set(duplicates)) {
    fail(`前端重复封装命令: ${name}`);
  }
  for (const name of tsSet) {
    if (!rustSet.has(name)) {
      fail(`前端调用了未注册的命令: ${name}`);
    }
  }
  for (const name of rustSet) {
    if (!tsSet.has(name)) {
      fail(`Rust 命令未在前端封装: ${name}`);
    }
  }

  if (errors.length > 0) {
    console.error("IPC 契约校验失败：");
    for (const error of errors) {
      console.error(`  - ${error}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(
    `IPC 契约通过：命令函数 ${commandCount}，注册 ${handlers.length}，前端 invoke ${tsCommands.length}`,
  );
}

main();
