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
