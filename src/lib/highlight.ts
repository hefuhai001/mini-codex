import hljs from "highlight.js/lib/core";

import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import markdown from "highlight.js/lib/languages/markdown";
import php from "highlight.js/lib/languages/php";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import scss from "highlight.js/lib/languages/scss";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

/**
 * 按需注册语言，避免把 highlight.js 的全量语言包（386 个）打进来。
 * 大多数别名（js/ts/jsx/tsx/sh/yml/html/svg/c++）由 highlight.js 自己维护，
 * 这里只补它没有的映射。
 */
const LANGUAGES: Record<string, Parameters<typeof hljs.registerLanguage>[1]> = {
  bash,
  c,
  cpp,
  csharp,
  css,
  diff,
  go,
  ini,
  java,
  javascript,
  json,
  kotlin,
  markdown,
  php,
  python,
  ruby,
  rust,
  scss,
  sql,
  swift,
  typescript,
  xml,
  yaml,
};

for (const [name, language] of Object.entries(LANGUAGES)) {
  hljs.registerLanguage(name, language);
}

/** highlight.js 未内置的常见写法 / 中文习惯叫法 */
const EXTRA_ALIASES: Record<string, string> = {
  console: "bash",
  shell: "bash",
  sh: "bash",
  zsh: "bash",
  powershell: "bash",
  ps1: "bash",
  cmd: "bash",
  vue: "xml",
  svelte: "xml",
  txt: "plaintext",
  text: "plaintext",
  md: "markdown",
  toml: "ini",
  conf: "ini",
  env: "ini",
  rs: "rust",
  py: "python",
  kt: "kotlin",
  cs: "csharp",
  yml: "yaml",
};

function resolveLanguage(language?: string): string | null {
  const raw = language?.trim().toLowerCase();
  if (!raw) return null;
  if (hljs.getLanguage(raw)) return raw;
  const alias = EXTRA_ALIASES[raw];
  if (alias && hljs.getLanguage(alias)) return alias;
  return null;
}

/** 常见扩展名 → highlight.js 语言名 */
const EXTENSION_LANGUAGE: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  css: "css",
  scss: "scss",
  less: "scss",
  html: "xml",
  htm: "xml",
  vue: "xml",
  svelte: "xml",
  svg: "xml",
  xml: "xml",
  md: "markdown",
  markdown: "markdown",
  py: "python",
  rs: "rust",
  go: "go",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  cs: "csharp",
  php: "php",
  rb: "ruby",
  swift: "swift",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  ps1: "bash",
  bat: "bash",
  cmd: "bash",
  yml: "yaml",
  yaml: "yaml",
  toml: "ini",
  ini: "ini",
  conf: "ini",
  env: "ini",
  properties: "ini",
  sql: "sql",
  diff: "diff",
  patch: "diff",
};

/** 根据文件路径猜一个 highlight.js 语言名，猜不出来返回空串 */
export function languageFromPath(path: string): string {
  const name = path.split("/").pop() ?? path;
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return "";
  return EXTENSION_LANGUAGE[name.slice(dot + 1).toLowerCase()] ?? "";
}

/**
 * 把源码转成带 <span class="hljs-*"> 的 HTML。
 * highlight.js 会转义输入内容，所以结果可以安全地交给 dangerouslySetInnerHTML。
 * 返回 null 表示语言未知或高亮失败，调用方应按纯文本渲染。
 */
export function highlightCode(code: string, language?: string): string | null {
  const resolved = resolveLanguage(language);
  if (!resolved) return null;
  try {
    return hljs.highlight(code, { language: resolved, ignoreIllegals: true }).value;
  } catch {
    return null;
  }
}
