import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChonkyActions, FullFileBrowser } from "chonky2";

const NODE = (context) => context?.node?.id || "local";
const PREFS_PREFIX = "files.prefs.";
const ROOTS_PREFIX = "files.roots.";

const api = (path, method = "GET", body) =>
  window.orqella.call("backend.request", {
    method,
    path,
    ...(body !== undefined ? { body } : {}),
  });

const storage = {
  async get(key) {
    const value = await window.orqella.call("storage.get", { key });
    return value == null ? null : value;
  },
  async set(key, value) {
    await window.orqella.call("storage.set", { key, value });
  },
};

function fileData(entry) {
  return {
    id: entry.path,
    name: entry.name,
    isDir: Boolean(entry.is_dir),
    size: entry.is_dir || entry.size == null ? undefined : entry.size,
    modDate: entry.mtime ? new Date(entry.mtime * 1000) : undefined,
    kind: entry.kind,
    mime: entry.mime || null,
    isHidden: false,
  };
}

function chainFor(rootName, path) {
  const chain = [{ id: "/", name: rootName || "Home", isDir: true }];
  let current = "";
  for (const part of path.split("/").filter(Boolean)) {
    current += `/${part}`;
    chain.push({ id: current, name: part, isDir: true });
  }
  return chain;
}

function rootLabel(item) {
  return item?.name || item?.path?.split(/[\\/]/).filter(Boolean).pop() || item?.path || "Root";
}

function mergeRoots(serverRoots, customRoots) {
  const seen = new Set();
  const merged = [];
  for (const item of [...customRoots, ...(serverRoots || [])]) {
    if (!item?.path || seen.has(item.path)) continue;
    seen.add(item.path);
    merged.push({ name: rootLabel(item), path: item.path });
  }
  return merged;
}

function timestamp() {
  return new Date()
    .toISOString()
    .slice(0, 19)
    .replace(/[:T]/g, "-");
}

function errorText(error) {
  const message = String(error?.message || error || "Something went wrong.");
  if (/has not been granted permission/.test(message)) {
    return `${message} Open Settings → Modules, select Files, and grant the requested permissions.`;
  }
  return message;
}

function formatBytes(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return "—";
  if (number < 1024) return `${Math.round(number)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let size = number / 1024;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${size >= 10 ? Math.round(size) : size.toFixed(1)} ${units[index]}`;
}

const IMAGE_EXTENSIONS = new Set([
  ".avif", ".bmp", ".gif", ".heic", ".heif", ".ico", ".jpeg", ".jpg",
  ".png", ".svg", ".tif", ".tiff", ".webp",
]);
const VIDEO_EXTENSIONS = new Set([
  ".3gp", ".avi", ".flv", ".m2ts", ".m4v", ".mkv", ".mov", ".mp4",
  ".mpeg", ".mpg", ".ogm", ".ogv", ".ts", ".webm", ".wmv",
]);
const AUDIO_EXTENSIONS = new Set([
  ".aac", ".aiff", ".alac", ".flac", ".m4a", ".mp3", ".oga", ".ogg",
  ".opus", ".wav", ".weba", ".wma",
]);
const TEXT_EXTENSIONS = new Set([
  ".bash", ".c", ".cfg", ".cjs", ".conf", ".cpp", ".css", ".csv", ".env",
  ".fish", ".go", ".graphql", ".h", ".hpp", ".html", ".ini", ".java",
  ".js", ".json", ".jsonc", ".jsx", ".kt", ".log", ".lua", ".mjs", ".md",
  ".markdown", ".php", ".pl", ".proto", ".py", ".r", ".rb", ".rs", ".sh",
  ".sql", ".svelte", ".swift", ".toml", ".ts", ".tsv", ".tsx", ".txt",
  ".vue", ".xml", ".yaml", ".yml", ".zsh",
]);

function extensionOf(name) {
  const value = String(name || "");
  const index = value.lastIndexOf(".");
  return index >= 0 ? value.slice(index).toLowerCase() : "";
}

function kindFor(file) {
  const mime = String(file?.mime || "").toLowerCase();
  const extension = extensionOf(file?.name);
  if (mime.startsWith("image/") || IMAGE_EXTENSIONS.has(extension)) return "image";
  if (mime.startsWith("video/") || VIDEO_EXTENSIONS.has(extension)) return "video";
  if (mime.startsWith("audio/") || AUDIO_EXTENSIONS.has(extension)) return "audio";
  if (mime.startsWith("text/") || TEXT_EXTENSIONS.has(extension)) return "text";
  return "none";
}

function canUseMedia(context) {
  if (typeof window !== "undefined" && window.__ORQELLA_MODULE_ORIGIN) return false;
  const origin = context?.origin;
  return !origin || location.origin === origin;
}

function FilesApp({ context }) {
  const node = NODE(context);
  const config = context?.config || {};
  const darkMode = context?.theme === "dark";
  const [serverRoots, setServerRoots] = useState([]);
  const [customRoots, setCustomRoots] = useState([]);
  const [root, setRoot] = useState("");
  const [path, setPath] = useState("/");
  const [hidden, setHidden] = useState(false);
  const [files, setFiles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [toast, setToast] = useState(null);
  const [preview, setPreview] = useState(null);
  const [truncated, setTruncated] = useState(false);
  const generation = useRef(0);
  const toastTimer = useRef(null);
  const mediaPrefix = useRef("");
  const mediaPrefixPromise = useRef(null);
  const roots = useMemo(
    () => mergeRoots(serverRoots, customRoots),
    [serverRoots, customRoots],
  );
  const rootName = useMemo(
    () => roots.find((item) => item.path === root)?.name || "Files",
    [roots, root],
  );

  const showToast = useCallback((message, bad = false) => {
    setToast({ message, bad });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4200);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  const saveRoots = useCallback((items) => {
    storage.set(`${ROOTS_PREFIX}${node}`, items).catch(() => {});
  }, [node]);

  const savePrefs = useCallback((next) => {
    storage.set(`${PREFS_PREFIX}${node}`, next).catch(() => {});
  }, [node]);

  const loadWith = useCallback(async (nextRoot, nextPath, nextHidden) => {
    if (!nextRoot) return;
    const generationId = ++generation.current;
    setRoot(nextRoot);
    setPath(nextPath || "/");
    setHidden(Boolean(nextHidden));
    setLoading(true);
    setError("");
    setNotice("");
    savePrefs({ root: nextRoot, path: nextPath || "/", hidden: Boolean(nextHidden) });
    try {
      const query = new URLSearchParams({
        root: nextRoot,
        path: nextPath || "/",
        hidden: nextHidden ? "1" : "0",
      });
      const result = await api(`/api/list?${query}`);
      if (generationId !== generation.current) return;
      setPath(result.path || nextPath || "/");
      setFiles((result.entries || []).map(fileData));
      setTruncated(Boolean(result.truncated));
      if (result.truncated) {
        setNotice("This folder has more entries than the browser shows. Open a subfolder or use search.");
      }
    } catch (loadError) {
      if (generationId !== generation.current) return;
      setFiles([]);
      setError(errorText(loadError));
    } finally {
      if (generationId === generation.current) setLoading(false);
    }
  }, [savePrefs]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const status = await api("/api/roots");
        if (!alive) return;
        setServerRoots(status.roots || []);
        const savedRoots = await storage.get(`${ROOTS_PREFIX}${node}`).catch(() => null);
        const savedPrefs = await storage.get(`${PREFS_PREFIX}${node}`).catch(() => null);
        if (!alive) return;
        const custom = Array.isArray(savedRoots)
          ? savedRoots.filter((item) => item && typeof item.path === "string")
          : [];
        setCustomRoots(custom);
        const merged = mergeRoots(status.roots || [], custom);
        const wanted = savedPrefs?.root && merged.some((item) => item.path === savedPrefs.root)
          ? savedPrefs.root
          : merged[0]?.path || "";
        const wantedPath = typeof savedPrefs?.path === "string" ? savedPrefs.path : "/";
        const wantedHidden = Boolean(savedPrefs?.hidden);
        if (!wanted) {
          setError("The Files sidecar did not report any usable roots.");
          setLoading(false);
          return;
        }
        await loadWith(wanted, wantedPath, wantedHidden);
      } catch (initError) {
        if (!alive) return;
        setError(errorText(initError));
        setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [loadWith, node]);

  const changeRoot = (event) => {
    const nextRoot = event.target.value;
    savePrefs({ root: nextRoot, path: "/", hidden });
    loadWith(nextRoot, "/", hidden);
  };

  const chooseRoot = async () => {
    try {
      const result = await window.orqella.call("system.pick_directory", {
        node,
        title: "Choose a folder",
      });
      if (!result || result.cancelled || !result.path) return;
      const nextCustom = mergeRoots([], [
        ...customRoots,
        { name: rootLabel({ path: result.path }), path: result.path },
      ]);
      setCustomRoots(nextCustom);
      saveRoots(nextCustom);
      savePrefs({ root: result.path, path: "/", hidden });
      loadWith(result.path, "/", hidden);
    } catch (pickError) {
      showToast(errorText(pickError), true);
    }
  };

  const refresh = () => loadWith(root, path, hidden);

  const toggleHidden = (event) => {
    const next = event.target.checked;
    savePrefs({ root, path, hidden: next });
    loadWith(root, path, next);
  };

  const download = useCallback(async (items) => {
    const selected = (items || []).filter(Boolean);
    if (!selected.length) return;
    if (selected.some((item) => item.kind === "symlink" || item.kind === "other")) {
      showToast("Symlinks and special files cannot be downloaded.", true);
      return;
    }
    const folders = selected.filter((item) => item.isDir);
    const archive = folders.length > 0 || selected.length > 1;
    if (archive && config.archive_downloads === false) {
      showToast("Enable folder and multi-file downloads in the module settings first.", true);
      return;
    }
    const name = archive ? `files-${timestamp()}.zip` : selected[0].name;
    const query = new URLSearchParams({ root });
    if (archive) {
      query.set("archive", "1");
      query.set("name", name);
      for (const item of selected) query.append("path", item.id);
    } else {
      query.set("path", selected[0].id);
    }
    setNotice("");
    showToast(`Preparing ${name}…`);
    try {
      const prepare = window.orqella.download
        ? window.orqella.download.bind(window.orqella)
        : (params) => window.orqella.call("download.prepare", params);
      const result = await prepare({ path: `/download?${query}`, filename: name });
      showToast(`Downloading ${result?.filename || name}`);
    } catch (downloadError) {
      showToast(errorText(downloadError), true);
    }
  }, [config.archive_downloads, root, showToast]);

  const ensureMediaPrefix = useCallback(async () => {
    if (mediaPrefix.current) return mediaPrefix.current;
    if (mediaPrefixPromise.current) return mediaPrefixPromise.current;
    const promise = (async () => {
      const capability = await window.orqella.call("media.capability", {
        ttl_secs: 6 * 60 * 60,
      });
      const prefix = capability?.prefix;
      if (!prefix) throw new Error("Streaming is not available on this daemon.");
      if (context?.module?.remote_node && !String(prefix).startsWith("/n/")) {
        throw new Error("Streaming from another machine needs a newer hub build.");
      }
      mediaPrefix.current = prefix;
      return prefix;
    })();
    mediaPrefixPromise.current = promise;
    try {
      return await promise;
    } finally {
      mediaPrefixPromise.current = null;
    }
  }, [context]);

  const openPreview = useCallback(async (file) => {
    if (!file || file.isDir) return;
    if (file.kind === "symlink" || file.kind === "other") {
      showToast("Symlinks and special files cannot be previewed.", true);
      return;
    }
    const kind = kindFor(file);
    const query = new URLSearchParams({ root, path: file.id });
    if ((kind === "video" || kind === "audio" || kind === "image") && canUseMedia(context)) {
      try {
        const prefix = await ensureMediaPrefix();
        setPreview({
          file,
          kind,
          loading: false,
          mediaUrl: `${prefix}download?${query}`,
          content_type: file.mime || "",
          size: file.size,
        });
        return;
      } catch (mediaError) {
        if (kind !== "image") {
          setPreview({
            file,
            kind,
            loading: false,
            error: `${errorText(mediaError)} Download the file to play it.`,
          });
          return;
        }
      }
    } else if (kind === "video" || kind === "audio") {
      setPreview({
        file,
        kind,
        loading: false,
        error: "Streaming is not available in this view. Download the file to play it.",
      });
      return;
    }
    setPreview({ file, kind, loading: true });
    try {
      const result = await api(`/api/preview?${query}`);
      setPreview({ file, kind: result.kind || kind, loading: false, ...result });
    } catch (previewError) {
      setPreview({ file, kind, loading: false, error: errorText(previewError) });
    }
  }, [context, ensureMediaPrefix, root, showToast]);

  useEffect(() => {
    if (!preview) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape") setPreview(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [preview]);

  const onFileAction = useCallback((data) => {
    if (data.id === ChonkyActions.OpenFiles.id) {
      const target = data.payload?.targetFile || data.payload?.files?.[0];
      if (!target) return;
      if (target.isDir) {
        loadWith(root, target.id, hidden);
      } else {
        openPreview(target);
      }
      return;
    }
    if (data.id === ChonkyActions.DownloadFiles.id) {
      download(data.state?.selectedFilesForAction || data.payload?.files || []);
      return;
    }
    if (
      data.id === ChonkyActions.MoveFiles.id
      || data.id === ChonkyActions.CopyFilesTo.id
      || data.id === ChonkyActions.DropFiles.id
    ) {
      showToast("This browser is read-only.", true);
      loadWith(root, path, hidden);
    }
  }, [download, hidden, loadWith, openPreview, path, root, showToast]);

  const fileActions = useMemo(
    () => [ChonkyActions.DownloadFiles],
    [],
  );
  const folderChain = useMemo(
    () => chainFor(rootName, path),
    [path, rootName],
  );
  const defaultView = config.default_view === "grid"
    ? ChonkyActions.EnableGridView.id
    : ChonkyActions.EnableListView.id;

  return (
    <main className="files-page">
      <header className="files-head">
        <div className="files-heading">
          <p className="eyebrow">Files</p>
          <div className="row wrap files-title-row">
            <h1>{rootName}</h1>
            <span className="chip">Read-only</span>
            {truncated ? <span className="chip warn">Truncated</span> : null}
          </div>
          <p className="small muted files-root-path" title={root}>{root}</p>
        </div>
        <div className="files-actions">
          <label className="files-root-select">
            <span className="small muted">Root</span>
            <select className="field" value={root} onChange={changeRoot} disabled={!roots.length}>
              {roots.map((item) => (
                <option key={item.path} value={item.path}>{item.name} — {item.path}</option>
              ))}
            </select>
          </label>
          <button type="button" className="button ghost" onClick={chooseRoot}>Choose folder</button>
          <label className="config-check files-hidden">
            <input type="checkbox" checked={hidden} onChange={toggleHidden} />
            <span>Hidden</span>
          </label>
          <button type="button" className="button ghost" onClick={refresh} disabled={loading}>Refresh</button>
        </div>
      </header>

      {notice ? <p className="files-notice small">{notice}</p> : null}

      <section className="files-browser" aria-busy={loading}>
        {error ? (
          <div className="empty files-error">
            <p>{error}</p>
            <button type="button" className="button" onClick={() => window.location.reload()}>Try again</button>
          </div>
        ) : (
          <FullFileBrowser
            files={files}
            folderChain={folderChain}
            fileActions={fileActions}
            onFileAction={onFileAction}
            defaultFileViewActionId={defaultView}
            disableDefaultFileActions={[ChonkyActions.ToggleHiddenFiles.id]}
            darkMode={darkMode}
            loading={loading}
          />
        )}
      </section>

      {preview ? (
        <div
          className="files-preview-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) setPreview(null);
          }}
        >
          <section
            className="files-preview"
            role="dialog"
            aria-modal="true"
            aria-label={`Preview ${preview.file.name}`}
          >
            <header className="files-preview-head">
              <div>
                <p className="eyebrow">Preview</p>
                <h2>{preview.file.name}</h2>
                <p className="small muted">
                  {formatBytes(preview.size ?? preview.file.size)}
                  {preview.content_type ? ` · ${preview.content_type}` : ""}
                  {preview.truncated ? " · truncated" : ""}
                </p>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="Close preview"
                onClick={() => setPreview(null)}
              >
                ×
              </button>
            </header>
            <div className="files-preview-body">
              {preview.loading ? (
                <p className="muted">Loading preview…</p>
              ) : preview.error ? (
                <div className="files-preview-message">
                  <p>{preview.error}</p>
                </div>
              ) : preview.kind === "video" && preview.mediaUrl ? (
                <video
                  className="files-preview-media"
                  src={preview.mediaUrl}
                  controls
                  playsInline
                  preload="metadata"
                  autoPlay
                  onError={() => setPreview((current) => (
                    current
                      ? {
                        ...current,
                        error: "This video format is not playable in this browser. Download it to open it locally.",
                      }
                      : current
                  ))}
                />
              ) : preview.kind === "audio" && preview.mediaUrl ? (
                <div className="files-preview-audio-wrap">
                  <div className="files-preview-audio-glyph" aria-hidden="true">♪</div>
                  <audio
                    className="files-preview-audio"
                    src={preview.mediaUrl}
                    controls
                    preload="metadata"
                    autoPlay
                    onError={() => setPreview((current) => (
                      current
                        ? {
                          ...current,
                          error: "This audio format is not playable in this browser. Download it to open it locally.",
                        }
                        : current
                    ))}
                  />
                </div>
              ) : preview.kind === "image" && preview.mediaUrl ? (
                <img
                  src={preview.mediaUrl}
                  alt={preview.file.name}
                  onError={() => setPreview((current) => (
                    current
                      ? {
                        ...current,
                        error: "This image could not be loaded. Download it to open it locally.",
                      }
                      : current
                  ))}
                />
              ) : preview.kind === "image" && preview.data ? (
                <img
                  src={`data:${preview.content_type};base64,${preview.data}`}
                  alt={preview.file.name}
                  onError={() => setPreview((current) => (
                    current
                      ? {
                        ...current,
                        kind: "none",
                        error: "This image format cannot be previewed in this browser. Download it to open it locally.",
                      }
                      : current
                  ))}
                />
              ) : preview.kind === "text" ? (
                <pre>{preview.text}</pre>
              ) : preview.reason === "too_large" ? (
                <div className="files-preview-message">
                  <p>This file is too large to preview inline. Download it to open it locally.</p>
                </div>
              ) : (
                <div className="files-preview-message">
                  <p>No inline preview for this file type.</p>
                </div>
              )}
            </div>
            <footer className="files-preview-foot">
              <button
                type="button"
                className="button"
                onClick={() => download([preview.file])}
                disabled={preview.loading}
              >
                Download
              </button>
              <button type="button" className="button ghost" onClick={() => setPreview(null)}>
                Close
              </button>
            </footer>
          </section>
        </div>
      ) : null}

      {toast ? (
        <div className={`files-toast${toast.bad ? " bad" : ""}`} role="status">
          {toast.message}
        </div>
      ) : null}
    </main>
  );
}

window.orqella.ready((context) => {
  const mount = document.getElementById("files-root");
  if (!mount) return;
  createRoot(mount).render(<FilesApp context={context} />);
});
