import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { CodePreview, highlightCode, languageForFile } from "../ui/src/highlight.js";

test("maps common extensions and filenames", () => {
  assert.equal(languageForFile({ name: "app.js" }), "javascript");
  assert.equal(languageForFile({ name: "main.py" }), "python");
  assert.equal(languageForFile({ name: "lib.rs" }), "rust");
  assert.equal(languageForFile({ name: "index.tsx" }), "typescript");
  assert.equal(languageForFile({ name: "Makefile" }), "makefile");
  assert.equal(languageForFile({ name: "Gemfile" }), "ruby");
  assert.equal(languageForFile({ name: "README.md" }), "markdown");
  assert.equal(languageForFile({ name: "notes.txt" }), "");
});

test("detects shebang scripts", () => {
  assert.equal(languageForFile({ name: "script" }, "#!/usr/bin/env python3\nprint('hi')"), "python");
  assert.equal(languageForFile({ name: "script" }, "#!/bin/bash\necho hi"), "bash");
  assert.equal(languageForFile({ name: "script" }, "#!/usr/bin/env node\nconsole.log(1)"), "javascript");
});

test("highlights known languages and escapes source", () => {
  const html = highlightCode("const value = '<tag>';", "js");
  assert.match(html, /hljs-keyword/);
  assert.match(html, /&lt;tag&gt;/);
  assert.doesNotMatch(html, /<tag>/);
});

test("does not guess an unsupported language", () => {
  assert.equal(highlightCode("plain text", "not-a-language"), null);
  assert.equal(highlightCode("plain text", ""), null);
});

test("code previews render highlighted or plain pre blocks", () => {
  const highlighted = renderToStaticMarkup(
    React.createElement(CodePreview, {
      file: { name: "app.js" },
      text: "const answer = 42;",
    }),
  );
  assert.match(highlighted, /class="files-code"/);
  assert.match(highlighted, /class="hljs language-javascript"/);
  assert.match(highlighted, /hljs-keyword/);

  const plain = renderToStaticMarkup(
    React.createElement(CodePreview, {
      file: { name: "notes.txt" },
      text: "just some notes",
    }),
  );
  assert.match(plain, /^<pre>just some notes<\/pre>$/);
});
