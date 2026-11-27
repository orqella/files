(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const node = () => window.orqella.context?.node?.id || "local";
  const bytes = (value) => {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return "—";
    const units = ["B", "KB", "MB", "GB", "TB", "PB"];
    let index = 0;
    let size = number;
    while (size >= 1024 && index < units.length - 1) {
      size /= 1024;
      index += 1;
    }
    return `${size >= 10 || index === 0 ? Math.round(size) : size.toFixed(1)} ${units[index]}`;
  };
  const trim = (value, max) => {
    const text = String(value || "");
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  };

  window.orqella.ready(async (context) => {
    $("files-open").onclick = () => {
      window.orqella.call("module.open", { path: "/" }).catch((error) => {
        console.error(error);
      });
    };
    const results = await Promise.allSettled([
      window.orqella.call("backend.request", { method: "GET", path: "/api/status" }),
      window.orqella.call("system.metrics", { node: context.node?.id || "local" }),
    ]);
    const status = results[0].status === "fulfilled" ? results[0].value : null;
    const metrics = results[1].status === "fulfilled" ? results[1].value : null;
    if (!status) {
      $("files-name").textContent = "Files";
      $("files-roots").textContent = "The Files sidecar is not running.";
      $("files-badge").textContent = "Offline";
      $("files-badge").classList.add("bad");
      return;
    }
    $("files-name").textContent = "Files";
    const roots = Array.isArray(status.roots) ? status.roots : [];
    const home = roots.find((root) => root.name === "Home") || roots[0];
    $("files-roots").textContent = home
      ? `${trim(home.path, 48)} · ${roots.length} root${roots.length === 1 ? "" : "s"}`
      : "No filesystem roots were reported.";
    $("files-roots").title = home?.path || "";
    const disks = Array.isArray(metrics?.disks) ? metrics.disks : [];
    const prefix = home?.path || "";
    const disk = disks
      .filter((item) => item && typeof item.mount === "string" && prefix.startsWith(item.mount))
      .sort((a, b) => b.mount.length - a.mount.length)[0]
      || disks.find((item) => item.mount === "/")
      || disks[0];
    if (disk && Number(disk.available) > 0) {
      $("files-disk").textContent = `${bytes(disk.available)} free of ${bytes(disk.total)}`;
    } else {
      $("files-disk").textContent = "Read-only browser";
    }
  });
})();
