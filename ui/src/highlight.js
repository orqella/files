import React, { useMemo } from "react";
import hljs from "highlight.js/lib/common";

const LANGUAGE_ALIASES = {
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  tsx: "typescript",
  py: "python",
  rb: "ruby",
  rs: "rust",
  kt: "kotlin",
  kts: "kotlin",
  cs: "csharp",
  "c#": "csharp",
  "c++": "cpp",
  h: "c",
  hpp: "cpp",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  fish: "bash",
  yml: "yaml",
  md: "markdown",
  toml: "ini",
  html: "xml",
  htm: "xml",
  vue: "xml",
  svelte: "xml",
  gql: "graphql",
  patch: "diff",
  wat: "wasm",
  "objective-c": "objectivec",
  objc: "objectivec",
};

const LANGUAGE_BY_EXTENSION = {
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascript",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".json": "json",
  ".jsonc": "json",
  ".css": "css",
  ".scss": "scss",
  ".less": "less",
  ".html": "xml",
  ".htm": "xml",
  ".xml": "xml",
  ".svg": "xml",
  ".vue": "xml",
  ".svelte": "xml",
  ".py": "python",
  ".pyw": "python",
  ".rs": "rust",
  ".go": "go",
  ".java": "java",
  ".c": "c",
  ".h": "c",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".hh": "cpp",
  ".cs": "csharp",
  ".swift": "swift",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".rb": "ruby",
  ".php": "php",
  ".pl": "perl",
  ".lua": "lua",
  ".r": "r",
  ".sh": "bash",
  ".bash": "bash",
  ".zsh": "bash",
  ".fish": "bash",
  ".shell": "bash",
  ".env": "bash",
  ".sql": "sql",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".toml": "ini",
  ".ini": "ini",
  ".cfg": "ini",
  ".conf": "ini",
  ".md": "markdown",
  ".markdown": "markdown",
  ".diff": "diff",
  ".patch": "diff",
  ".graphql": "graphql",
  ".gql": "graphql",
  ".m": "objectivec",
  ".mm": "objectivec",
  ".vb": "vbnet",
  ".wat": "wasm",
};

const LANGUAGE_BY_FILENAME = {
  makefile: "makefile",
  gnumakefile: "makefile",
  rakefile: "ruby",
  gemfile: "ruby",
};

export function normalizeLanguage(value) {
  let key = String(value ?? "").trim().toLowerCase();
  if (key.startsWith("language-")) key = key.slice("language-".length);
  return LANGUAGE_ALIASES[key] || key;
}

export function languageForFile(file, text = "") {
  const name = String(file?.name || "").toLowerCase();
  const base = name.split(/[\\/]/).pop() || "";
  if (LANGUAGE_BY_FILENAME[base]) return LANGUAGE_BY_FILENAME[base];
  const index = base.lastIndexOf(".");
  const extension = index >= 0 ? base.slice(index) : "";
  if (LANGUAGE_BY_EXTENSION[extension]) return LANGUAGE_BY_EXTENSION[extension];

  const firstLine = String(text ?? "").split("\n", 1)[0];
  const shebang = firstLine.match(/^#!\s*(?:\/usr\/bin\/env\s+)?(\S+)/);
  if (!shebang) return "";
  const command = shebang[1].split("/").pop().split(".")[0].toLowerCase();
  if (command.includes("python")) return "python";
  if (command === "node" || command === "deno") return "javascript";
  if (["bash", "sh", "zsh", "fish"].includes(command)) return "bash";
  if (command === "ruby") return "ruby";
  if (command === "perl") return "perl";
  if (command === "php") return "php";
  return "";
}

export function highlightCode(value, language) {
  const normalized = normalizeLanguage(language);
  if (!normalized || !hljs.getLanguage(normalized)) return null;
  try {
    return hljs.highlight(String(value ?? ""), {
      language: normalized,
      ignoreIllegals: true,
    }).value;
  } catch (_) {
    return null;
  }
}

export function CodePreview({ text, file }) {
  const language = useMemo(() => languageForFile(file, text), [file, text]);
  const html = useMemo(() => highlightCode(text, language), [text, language]);
  if (!html) return React.createElement("pre", null, text);
  return React.createElement(
    "pre",
    { className: "files-code" },
    React.createElement("code", {
      className: `hljs language-${language}`,
      dangerouslySetInnerHTML: { __html: html },
    }),
  );
}
