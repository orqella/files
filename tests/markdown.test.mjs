import assert from "node:assert/strict";
import test from "node:test";

import { isMarkdownFile, renderMarkdown } from "../ui/src/markdown.js";

test("renders headings, lists, quotes, and code fences", () => {
  const html = renderMarkdown([
    "# Title",
    "",
    "Some **bold** and *italic* and `code`.",
    "",
    "- one",
    "- two",
    "",
    "> quoted",
    "",
    "```js",
    'const value = "<tag>";',
    "```",
  ].join("\n"));
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.match(html, /<blockquote>quoted<\/blockquote>/);
  assert.match(html, /<pre class="md-code" data-lang="js">/);
  assert.match(html, /&lt;tag&gt;/);
});

test("escapes raw HTML from the document", () => {
  const html = renderMarkdown("<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>");
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /<img/);
});

test("only links absolute HTTP(S) URLs", () => {
  const safe = renderMarkdown("[docs](https://example.com/docs)");
  assert.match(safe, /<a href="https:\/\/example.com\/docs" target="_blank" rel="noreferrer noopener">docs<\/a>/);
  const unsafe = renderMarkdown("[click](javascript:alert(1))");
  assert.match(unsafe, /\[click\]\(javascript:alert\(1\)\)/);
  assert.doesNotMatch(unsafe, /<a /);
});

test("identifies markdown files by extension or MIME type", () => {
  assert.equal(isMarkdownFile({ name: "README.md" }), true);
  assert.equal(isMarkdownFile({ name: "GUIDE.MARKDOWN" }), true);
  assert.equal(isMarkdownFile({ name: "notes.txt" }), false);
  assert.equal(isMarkdownFile({ name: "document", mime: "text/markdown" }), true);
});
