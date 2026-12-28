#!/usr/bin/env node
/**
 * 根据 package.json 同步版本徽章与 README 中的版本号。
 *
 * 用法：
 *   node scripts/update-badges.mjs          # 写入更新
 *   node scripts/update-badges.mjs --check  # 只校验，过期时以非 0 退出
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const checkOnly = process.argv.includes("--check");

const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const version = String(pkg.version ?? "").trim();
if (!version) {
  console.error("package.json 中未找到 version。");
  process.exit(1);
}

// Verdana 11px Bold 的近似字宽，用于还原 shields.io 徽章排版。
const CHAR_WIDTHS = {
  0: 7, 1: 7, 2: 7, 3: 7, 4: 7, 5: 7, 6: 7, 7: 7, 8: 7, 9: 7,
  ".": 4, "-": 4.5, "+": 6.5,
  A: 8, B: 7, C: 8, D: 8, E: 7, F: 6, G: 8, H: 8, I: 4, J: 5, K: 8,
  L: 6, M: 9, N: 8, O: 9, P: 7, Q: 9, R: 8, S: 7, T: 7, U: 8, V: 8,
  W: 11, X: 7, Y: 7, Z: 7,
  a: 7, b: 7, c: 6, d: 7, e: 7, f: 4, g: 7, h: 7, i: 3, j: 4, k: 6,
  l: 3, m: 10, n: 7, o: 7, p: 7, q: 7, r: 5, s: 6, t: 4, u: 7, v: 6,
  w: 9, x: 6, y: 6, z: 6,
};

function measureText(text) {
  let width = 0;
  for (const ch of text) {
    width += CHAR_WIDTHS[ch] ?? 7;
  }
  return Math.round(width);
}

function escapeXml(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderVersionBadge(value) {
  const label = "version";
  const safeVersion = escapeXml(value);
  const labelTextWidth = measureText(label);
  const messageTextWidth = measureText(value);
  const labelWidth = labelTextWidth + 10;
  const messageWidth = messageTextWidth + 10;
  const totalWidth = labelWidth + messageWidth;
  const labelX = Math.round((labelWidth / 2 + 1) * 10);
  const messageX = Math.round((labelWidth + messageWidth / 2 - 1) * 10);
  const labelLength = labelTextWidth * 10;
  const messageLength = messageTextWidth * 10;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="20" role="img" aria-label="version: ${safeVersion}">` +
    `<title>version: ${safeVersion}</title>` +
    `<filter id="blur"><feGaussianBlur stdDeviation="16"/></filter>` +
    `<linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient>` +
    `<clipPath id="r"><rect width="${totalWidth}" height="20" rx="3"/></clipPath>` +
    `<g clip-path="url(#r)"><rect width="${labelWidth}" height="20" fill="#555"/>` +
    `<rect x="${labelWidth}" width="${messageWidth}" height="20" fill="#2f6feb"/>` +
    `<rect width="${totalWidth}" height="20" fill="url(#s)"/></g>` +
    `<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="110">` +
    `<g transform="scale(.1)"><g aria-hidden="true" fill="#010101">` +
    `<text x="${labelX}" y="150" fill-opacity=".8" filter="url(#blur)" textLength="${labelLength}">${label}</text>` +
    `<text x="${labelX}" y="150" fill-opacity=".3" textLength="${labelLength}">${label}</text></g>` +
    `<text x="${labelX}" y="140" textLength="${labelLength}">${label}</text></g>` +
    `<g transform="scale(.1)"><g aria-hidden="true" fill="#010101">` +
    `<text x="${messageX}" y="150" fill-opacity=".8" filter="url(#blur)" textLength="${messageLength}">${safeVersion}</text>` +
    `<text x="${messageX}" y="150" fill-opacity=".3" textLength="${messageLength}">${safeVersion}</text></g>` +
    `<text x="${messageX}" y="140" textLength="${messageLength}">${safeVersion}</text></g></g></svg>`
  );
}

const targets = [
  {
    file: "assets/badges/version.svg",
    content: renderVersionBadge(version),
  },
  {
    file: "README.md",
    rules: [
      {
        pattern: /alt="version [^"]+"/g,
        replacement: `alt="version ${version}"`,
        description: "版本徽章 alt 文本",
      },
      {
        pattern: /(> Current version: \*\*v)[^*]+(\*\*)/g,
        replacement: `$1${version}$2`,
        description: "当前版本文案",
      },
    ],
  },
  {
    file: "README.zh-CN.md",
    rules: [
      {
        pattern: /alt="version [^"]+"/g,
        replacement: `alt="version ${version}"`,
        description: "版本徽章 alt 文本",
      },
      {
        pattern: /(> 当前版本为 \*\*v)[^*]+(\*\*)/g,
        replacement: `$1${version}$2`,
        description: "当前版本文案",
      },
    ],
  },
];

const errors = [];
const writes = [];

for (const target of targets) {
  const filePath = path.join(root, target.file);
  const current = fs.readFileSync(filePath, "utf8");
  let next = target.content;

  if (target.rules) {
    next = current;
    for (const rule of target.rules) {
      rule.pattern.lastIndex = 0;
      if (!rule.pattern.test(current)) {
        errors.push(`${target.file} 中未找到${rule.description}`);
        continue;
      }
      rule.pattern.lastIndex = 0;
      next = next.replace(rule.pattern, rule.replacement);
    }
  }

  if (next !== current) {
    writes.push({ file: target.file, filePath, content: next });
  }
}

if (errors.length > 0) {
  for (const message of errors) {
    console.error(`错误：${message}`);
  }
  process.exit(1);
}

if (checkOnly) {
  if (writes.length > 0) {
    console.error("以下文件的版本信息已过期：");
    for (const item of writes) {
      console.error(`  - ${item.file}`);
    }
    console.error("请运行 pnpm badges 同步版本徽章与 README 版本号。");
    process.exit(1);
  }
  console.log(`版本信息一致：v${version}`);
  process.exit(0);
}

if (writes.length === 0) {
  console.log(`版本信息已是最新：v${version}`);
  process.exit(0);
}

for (const item of writes) {
  fs.writeFileSync(item.filePath, item.content, "utf8");
  console.log(`已更新 ${item.file}`);
}
console.log(`版本徽章与 README 已同步到 v${version}`);
