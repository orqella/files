export function fileSystemPath(root, virtual) {
  const base = String(root ?? "").replace(/[\\/]+$/, "");
  const rest = String(virtual ?? "").replace(/^[\\/]+/, "");
  if (!rest) return base;
  const windows = /^[A-Za-z]:/.test(base) || (base.includes("\\") && !base.includes("/"));
  const separator = windows ? "\\" : "/";
  const normalizedBase = windows ? base.replace(/\//g, "\\") : base;
  const path = rest.split(/[\\/]+/).filter(Boolean).join(separator);
  if (!normalizedBase) return `${separator}${path}`;
  return `${normalizedBase}${separator}${path}`;
}
