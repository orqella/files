import React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown", ".mdown", ".mkd"]);
const REMARK_PLUGINS = [remarkGfm];

function MarkdownLink({ node, href, children, ...props }) {
  const external = typeof href === "string" && /^(https?:|mailto:)/i.test(href);
  if (!external) {
    return React.createElement("span", { className: "md-link" }, children);
  }
  return React.createElement("a", {
    ...props,
    href,
    target: "_blank",
    rel: "noreferrer noopener",
  }, children);
}

function MarkdownTable({ node, children, ...props }) {
  return React.createElement(
    "div",
    { className: "md-table-wrap" },
    React.createElement("table", props, children),
  );
}

function MarkdownImage({ node, src, alt, title, ...props }) {
  const label = alt || title || "image";
  const external = typeof src === "string" && /^https?:\/\//i.test(src);
  if (external) {
    return React.createElement("a", {
      ...props,
      className: "md-image",
      href: src,
      target: "_blank",
      rel: "noreferrer noopener",
      title,
    }, `[image: ${label}]`);
  }
  return React.createElement("span", { className: "md-image" }, `[image: ${label}]`);
}

const COMPONENTS = {
  a: MarkdownLink,
  table: MarkdownTable,
  img: MarkdownImage,
};

export function isMarkdownFile(file) {
  const mime = String(file?.mime || "").toLowerCase();
  if (mime === "text/markdown" || mime === "text/x-markdown") return true;
  const name = String(file?.name || "").toLowerCase();
  const index = name.lastIndexOf(".");
  return index >= 0 && MARKDOWN_EXTENSIONS.has(name.slice(index));
}

export function MarkdownPreview({ text }) {
  return React.createElement(
    "div",
    { className: "files-markdown" },
    React.createElement(ReactMarkdown, {
      remarkPlugins: REMARK_PLUGINS,
      components: COMPONENTS,
    }, String(text ?? "")),
  );
}
