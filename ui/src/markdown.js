/* Small sanitized markdown renderer, matching the one used by the Agent
   Harness module. Raw HTML in the source is escaped; only the tags generated
   here reach the DOM. */

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
}[character]));

const inline = (value) => escapeHtml(value)
  .replace(/`([^`]+)`/g, "<code>$1</code>")
  .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
  .replace(/(^|\W)\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
  .replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>',
  );

const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown", ".mdown", ".mkd"]);

export function isMarkdownFile(file) {
  const mime = String(file?.mime || "").toLowerCase();
  if (mime === "text/markdown" || mime === "text/x-markdown") return true;
  const name = String(file?.name || "").toLowerCase();
  const index = name.lastIndexOf(".");
  return index >= 0 && MARKDOWN_EXTENSIONS.has(name.slice(index));
}

export function renderMarkdown(value) {
  const source = String(value ?? "");
  const chunks = source.split(/```/);
  let output = "";
  chunks.forEach((chunk, index) => {
    if (index % 2 === 1) {
      const firstBreak = chunk.indexOf("\n");
      const language = firstBreak > 0 && !chunk.slice(0, firstBreak).includes(" ")
        ? chunk.slice(0, firstBreak)
        : "";
      const code = firstBreak > 0 && language ? chunk.slice(firstBreak + 1) : chunk;
      output += `<pre class="md-code" data-lang="${escapeHtml(language)}"><code>${escapeHtml(code.replace(/\n$/, ""))}</code></pre>`;
      return;
    }
    for (const block of chunk.split(/\n{2,}/)) {
      const trimmed = block.trim();
      if (!trimmed) continue;
      if (/^([-*_])\1{2,}$/.test(trimmed)) {
        output += "<hr>";
        continue;
      }
      const lines = trimmed.split("\n");
      if (lines.every((line) => /^\s*>\s?/.test(line))) {
        const quoted = lines.map((line) => line.replace(/^\s*>\s?/, "")).join("\n");
        output += `<blockquote>${inline(quoted).replace(/\n/g, "<br>")}</blockquote>`;
        continue;
      }
      if (
        /^([-*]|\d+\.)\s+/m.test(trimmed)
        && lines.every((line) => /^([-*]|\d+\.)\s+/.test(line.trim()))
      ) {
        const ordered = /^\d+\.\s+/.test(trimmed.trim());
        const items = lines
          .map((line) => line.replace(/^\s*([-*]|\d+\.)\s+/, ""))
          .map(inline)
          .join("</li><li>");
        output += `<${ordered ? "ol" : "ul"}><li>${items}</li></${ordered ? "ol" : "ul"}>`;
        continue;
      }
      if (/^#{1,6}\s+/.test(trimmed)) {
        const level = trimmed.match(/^#+/)[0].length;
        output += `<h${Math.min(level, 6)}>${inline(trimmed.replace(/^#+\s+/, ""))}</h${Math.min(level, 6)}>`;
        continue;
      }
      output += `<p>${inline(trimmed).replace(/\n/g, "<br>")}</p>`;
    }
  });
  return output || `<p class="muted">${escapeHtml(source)}</p>`;
}
