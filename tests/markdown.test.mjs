import assert from "node:assert/strict";
import test from "node:test";

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { isMarkdownFile, MarkdownPreview } from "../ui/src/markdown.js";

const render = (text) => renderToStaticMarkup(React.createElement(MarkdownPreview, { text }));

test("renders CommonMark and GFM tables, tasks, and code", () => {
  const html = render([
    "# Title",
    "",
    "Some **bold** and *italic* and `code`.",
    "",
    "| Name | Value |",
    "| --- | --- |",
    "| One | 1 |",
    "",
    "- [ ] todo",
    "- [x] done",
    "",
    "```js",
    'const value = "<tag>";',
    "```",
  ].join("\n"));
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<table>/);
  assert.match(html, /<th>Name<\/th>/);
  assert.match(html, /type="checkbox"/);
  assert.match(html, /class="language-js hljs"/);
  assert.match(html, /hljs-keyword/);
  assert.match(html, /&lt;tag&gt;/);
});

test("does not render raw HTML from the document", () => {
  const html = render("<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>");
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /<img/);
});

test("only external links remain anchors", () => {
  const safe = render("[docs](https://example.com/docs)");
  assert.match(safe, /<a href="https:\/\/example.com\/docs" target="_blank" rel="noreferrer noopener">docs<\/a>/);
  const relative = render("[local](docs/readme.md)");
  assert.match(relative, /<span class="md-link">local<\/span>/);
  const unsafe = render("[click](javascript:alert(1))");
  assert.doesNotMatch(unsafe, /javascript:/);
  assert.doesNotMatch(unsafe, /<a /);
});

test("renders images as labels or external links", () => {
  const remote = render("![diagram](https://example.com/diagram.png)");
  assert.match(remote, /\[image: diagram\]/);
  assert.match(remote, /href="https:\/\/example.com\/diagram.png"/);
  const local = render("![diagram](images/diagram.png)");
  assert.match(local, /<span class="md-image">\[image: diagram\]<\/span>/);
});

test("identifies markdown files by extension or MIME type", () => {
  assert.equal(isMarkdownFile({ name: "README.md" }), true);
  assert.equal(isMarkdownFile({ name: "GUIDE.MARKDOWN" }), true);
  assert.equal(isMarkdownFile({ name: "notes.txt" }), false);
  assert.equal(isMarkdownFile({ name: "document", mime: "text/markdown" }), true);
});
