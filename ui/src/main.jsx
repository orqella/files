import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChonkyActions, ChonkyIconName, FullFileBrowser, ToolbarButton, defineFileAction } from "chonky2";
import { isMarkdownFile, MarkdownPreview } from "./markdown.js";
import { CodePreview } from "./highlight.js";
import { fileSystemPath } from "./paths.js";
import { openViewRecovery } from "./recovery.js";

const CopyPathAction = defineFileAction({
  id: "files.copy-path",
  requiresSelection: true,
  button: {
    name: "Copy path",
    contextMenu: true,
    icon: ChonkyIconName.copy,
    tooltip: "Copy path",
  },
});

const ChooseFolderAction = defineFileAction({
  id: "files.choose-folder",
  button: {
    name: "Choose folder",
    toolbar: true,
    group: "Options",
    icon: ChonkyIconName.folder,
  },
});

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
const BROWSER_IMAGE_EXTENSIONS = new Set([
  ".avif", ".bmp", ".gif", ".ico", ".jpeg", ".jpg", ".png", ".svg", ".webp",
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

const MSE_MIMES = [
  'video/mp4; codecs="avc1.4d4029,mp4a.40.2"',
  'video/mp4; codecs="avc1.640029,mp4a.40.2"',
  'video/mp4; codecs="avc1.4d401f,mp4a.40.2"',
  'video/mp4; codecs="avc1.42E01E,mp4a.40.2"',
  'video/mp4; codecs="avc1.4d4029"',
  "video/mp4",
];

function supportsNativeHls() {
  try {
    return document.createElement("video").canPlayType("application/vnd.apple.mpegurl") !== "";
  } catch (_) {
    return false;
  }
}

function mediaSourceSupport() {
  const Ctor = window.ManagedMediaSource || window.MediaSource || null;
  if (!Ctor) return null;
  let tester = null;
  if (window.MediaSource && typeof window.MediaSource.isTypeSupported === "function") {
    tester = window.MediaSource.isTypeSupported.bind(window.MediaSource);
  } else if (typeof Ctor.isTypeSupported === "function") {
    tester = Ctor.isTypeSupported.bind(Ctor);
  }
  let mimes = MSE_MIMES.slice();
  if (tester) {
    const supported = MSE_MIMES.filter((mime) => {
      try {
        return tester(mime);
      } catch (_) {
        return false;
      }
    });
    mimes = supported.length ? supported : MSE_MIMES.slice(0, 2);
  }
  return { Ctor, mimes };
}

function streamWsUrl(root, path, wsPath) {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const query = new URLSearchParams({ root, path });
  return `${scheme}://${location.host}${wsPath}/ws/stream?${query}`;
}

async function copyText(value) {
  const text = String(value ?? "");
  if (!text) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) {}
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, text.length);
    const copied = document.execCommand("copy");
    area.remove();
    return copied;
  } catch (_) {
    return false;
  }
}

let nativeFullscreenSequence = 0;

function requestNativeDesktopFullscreen(enabled) {
  return new Promise((resolve) => {
    let settled = false;
    const id = `fullscreen-${Date.now()}-${++nativeFullscreenSequence}`;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("message", onMessage);
      clearTimeout(timer);
      resolve(Boolean(ok));
    };
    const onMessage = (event) => {
      if (event.data?.type !== "orqella:native-fullscreen-result" || event.data.id !== id) return;
      finish(event.data.ok);
    };
    const timer = setTimeout(() => finish(false), 2000);
    window.addEventListener("message", onMessage);
    try {
      window.parent.postMessage({
        type: "orqella:native-fullscreen",
        id,
        enabled: Boolean(enabled),
      }, "*");
    } catch (_) {
      finish(false);
    }
  });
}

function VideoPreview({ file, root, wsPath, mode, src, onError }) {
  const videoRef = useRef(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setReady(false);
    const timer = setTimeout(() => setReady(true), 12000);
    return () => clearTimeout(timer);
  }, [file.id, mode]);

  useEffect(() => {
    if (mode !== "mse") return undefined;
    const video = videoRef.current;
    if (!video) return undefined;
    const support = mediaSourceSupport();
    if (!support) {
      onError();
      return undefined;
    }
    let source = null;
    let buffer = null;
    let socket = null;
    let objectUrl = "";
    let closed = false;
    let failed = false;
    let started = false;
    let received = 0;
    let watchdog = null;
    const queue = [];

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (watchdog) {
        clearTimeout(watchdog);
        watchdog = null;
      }
      try { if (socket) socket.close(); } catch (_) {}
      socket = null;
      try {
        if (source && source.readyState === "open" && !(buffer && buffer.updating)) {
          source.endOfStream();
        }
      } catch (_) {}
      try {
        video.pause();
        video.removeAttribute("src");
        video.load();
      } catch (_) {}
      if (objectUrl) {
        try { URL.revokeObjectURL(objectUrl); } catch (_) {}
        objectUrl = "";
      }
    };

    const fail = () => {
      if (failed || closed) return;
      failed = true;
      cleanup();
      onError();
    };

    watchdog = setTimeout(() => {
      if (!started) fail();
    }, 15000);

    const pump = () => {
      if (closed || !buffer || buffer.updating || !queue.length) return;
      if (!source || source.readyState !== "open") return;
      const chunk = queue.shift();
      try {
        buffer.appendBuffer(chunk);
      } catch (_) {
        fail();
      }
    };

    const maybeEnd = () => {
      if (closed || !source || source.readyState !== "open" || !buffer) return;
      if (socket && socket.readyState !== WebSocket.CLOSED) return;
      if (queue.length || buffer.updating) return;
      try { source.endOfStream(); } catch (_) {}
    };

    try {
      source = new support.Ctor();
      objectUrl = URL.createObjectURL(source);
      video.src = objectUrl;
      video.play().catch(() => {});
    } catch (_) {
      fail();
      return cleanup;
    }

    source.addEventListener("sourceopen", () => {
      for (const mime of support.mimes) {
        try {
          buffer = source.addSourceBuffer(mime);
          break;
        } catch (_) {
          buffer = null;
        }
      }
      if (!buffer) {
        fail();
        return;
      }
      try { buffer.mode = "segments"; } catch (_) {}
      const onUpdate = () => {
        pump();
        if (!started && buffer && buffer.buffered.length) {
          const end = buffer.buffered.end(buffer.buffered.length - 1);
          if (end > 0.15) {
            started = true;
            if (watchdog) {
              clearTimeout(watchdog);
              watchdog = null;
            }
            video.play().catch(() => {});
          }
        }
        maybeEnd();
      };
      buffer.addEventListener("updateend", onUpdate);
      buffer.addEventListener("error", fail);
      pump();
    });

    try {
      socket = new WebSocket(streamWsUrl(root, file.id, wsPath));
      socket.binaryType = "arraybuffer";
      socket.onmessage = (event) => {
        if (typeof event.data === "string") {
          try {
            const message = JSON.parse(event.data);
            if (message?.error) fail();
          } catch (_) {}
          return;
        }
        queue.push(new Uint8Array(event.data));
        received += event.data.byteLength;
        pump();
      };
      socket.onerror = () => {
        if (!received) fail();
      };
      socket.onclose = () => {
        if (!received) fail();
        else maybeEnd();
      };
    } catch (_) {
      fail();
    }

    return cleanup;
  }, [file.id, mode, onError, root, wsPath]);

  useEffect(() => {
    if (mode === "mse") return undefined;
    const video = videoRef.current;
    if (!video) return undefined;
    let timer = null;
    let done = false;
    const clear = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const settle = () => {
      done = true;
      clear();
    };
    const arm = () => {
      clear();
      if (done) return;
      timer = setTimeout(() => {
        if (!done && !video.paused) onError();
      }, 12000);
    };
    const onPlaying = () => settle();
    video.addEventListener("playing", onPlaying);
    video.addEventListener("play", arm);
    if (!video.paused) arm();
    return () => {
      clear();
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("play", arm);
    };
  }, [mode, onError, src]);

  return (
    <div className="files-preview-player">
      <video
        ref={videoRef}
        className={`files-preview-media${ready ? " is-ready" : ""}`}
        src={mode === "mse" ? undefined : src}
        controls
        playsInline
        preload="metadata"
        autoPlay
        onCanPlay={() => setReady(true)}
        onPlaying={() => setReady(true)}
        onError={() => {
          setReady(true);
          if (mode !== "mse") onError();
        }}
      />
      {!ready ? (
        <div className="files-preview-loading" role="status" aria-live="polite">
          <span className="files-preview-spinner" aria-hidden="true" />
          <span>Loading video…</span>
        </div>
      ) : null}
    </div>
  );
}

function FilesApp({ context, recovery }) {
  const node = NODE(context);
  const [choosing, setChoosing] = useState(false);
  const standalone = context?.standalone === true;
  const chooseMachine = async () => {
    setChoosing(true);
    try {
      await window.orqella.call("instances.pick", {});
    } catch {
      showToast("Could not switch machines. Check the connection and try again.", true);
    } finally {
      setChoosing(false);
    }
  };
  const config = context?.config || {};
  const darkMode = context?.theme === "dark";
  const client = context?.client || "browser";
  const computer = context?.node?.name || context?.module?.remote_node || "this computer";
  const destination = client === "mobile" || client === "android" || client === "ios" ? "this phone or tablet" : "this device";
  const grants = context?.module?.granted_permissions;
  const downloadBlocked = standalone || (Array.isArray(grants) &&
    (!grants.includes("backend") || !grants.includes("downloads")));
  const downloadBusy = useRef(false);
  const [transfer, setTransfer] = useState(recovery?.initial?.downloadUncertain
    ? "Download unconfirmed. Check Downloads before retrying." : "");
  const [recoveryError, setRecoveryError] = useState(recovery?.error || "");
  const [savedPreview, setSavedPreview] = useState(recovery?.initial?.preview || null);
  const transferId = useRef(0);
  useEffect(() => {
    if ((!context?.paused && !downloadBlocked) || !downloadBusy.current) return;
    transferId.current++;
    downloadBusy.current = false;
    setTransfer("Download unconfirmed. Check Downloads before retrying.");
  }, [context?.paused, downloadBlocked]);
  const isDesktop = client === "desktop"
    || /WebKitGTK|Tauri/i.test(typeof navigator !== "undefined" ? navigator.userAgent || "" : "");
  const [serverRoots, setServerRoots] = useState([]);
  const [customRoots, setCustomRoots] = useState([]);
  const [root, setRoot] = useState("");
  const [path, setPath] = useState("/");
  const [hidden, setHidden] = useState(false);
  const [files, setFiles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [failedLoad, setFailedLoad] = useState(null);
  const [notice, setNotice] = useState("");
  const [toast, setToast] = useState(null);
  const [preview, setPreview] = useState(null);
  const [shellFullscreen, setShellFullscreen] = useState(false);
  const [capabilities, setCapabilities] = useState({ ffmpeg: false, hls: false });
  const [thumbsReady, setThumbsReady] = useState(false);
  const generation = useRef(0);
  const hasView = useRef(false);
  const toastTimer = useRef(null);
  const mediaPrefix = useRef("");
  const mediaPrefixPromise = useRef(null);
  const thumbsUnavailable = useRef(false);
  const thumbUrlCache = useRef(new Map());
  const thumbPending = useRef(new Map());
  const thumbGeneration = useRef(0);
  const locationRef = useRef({ root: "", path: "" });
  const previewRef = useRef(null);
  const previewRequest = useRef(0);
  const swipeStart = useRef(null);
  const stageRef = useRef(null);
  const browserRef = useRef(null);
  const fileBrowserRef = useRef(null);
  const initialVisual = useRef(recovery?.initial);
  const pendingVisual = useRef(null);
  const visual = useRef({
    selection: [], scroll: 0,
    view: recovery?.initial?.view || (config.default_view === "grid" ? "grid" : "list"),
  });
  const [visualRevision, setVisualRevision] = useState(0);
  const roots = useMemo(
    () => mergeRoots(serverRoots, customRoots),
    [serverRoots, customRoots],
  );
  const rootName = useMemo(
    () => roots.find((item) => item.path === root)?.name || "Files",
    [roots, root],
  );
  const HiddenFilesAction = useMemo(
    () => defineFileAction({
      id: "files.toggle-hidden",
      button: {
        name: hidden ? "Hide hidden files" : "Show hidden files",
        toolbar: true,
        group: "Options",
        icon: ChonkyIconName.hidden,
      },
    }),
    [hidden],
  );
  const modulePath = useMemo(() => {
    const id = encodeURIComponent(context?.module?.id || "files");
    const remote = context?.module?.remote_node;
    return remote ? `/n/${encodeURIComponent(remote)}/m/${id}` : `/m/${id}`;
  }, [context]);

  useEffect(() => {
    previewRef.current = preview;
  }, [preview]);

  useEffect(() => {
    if (!hasView.current || !root || pendingVisual.current) return;
    void recovery?.save?.({
      root, path, hidden, preview: preview?.file?.id || savedPreview,
      ...visual.current,
      downloadUncertain: downloadBusy.current || transfer.includes("Download unconfirmed"),
    }, setRecoveryError);
  }, [root, path, hidden, preview?.file?.id, savedPreview, transfer, recovery, visualRevision]);

  useEffect(() => {
    if (loading || !pendingVisual.current || !browserRef.current) return;
    // Chonky mounts its virtual list after measuring the container. Observe that
    // mount rather than guessing a delay or scrolling a different document.
    const apply = () => {
      const saved = pendingVisual.current, handle = fileBrowserRef.current;
      const list = browserRef.current?.querySelector(".chonky-listContainer, .chonky-gridContainer");
      if (!saved || !handle || (!list && files.length)) return;
      pendingVisual.current = null;
      handle.setFileSelection(new Set(saved.selection));
      if (list) list.scrollTop = saved.scroll;
      setVisualRevision(value => value + 1);
    };
    const observer = new MutationObserver(apply);
    observer.observe(browserRef.current, { subtree: true, childList: true });
    const frame = requestAnimationFrame(apply);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [loading, files]);

  const showToast = useCallback((message, bad = false) => {
    setToast({ message, bad });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4200);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  // Let the module paint and finish its first directory request before asking
  // the sidecar for thumbnails. The delay keeps opening Files from competing
  // with a burst of ffmpeg work on the first frame.
  useEffect(() => {
    let cancelled = false;
    let idle = 0;
    const enable = () => {
      if (!cancelled) setThumbsReady(true);
    };
    const timer = setTimeout(() => {
      if (typeof window.requestIdleCallback === "function") {
        idle = window.requestIdleCallback(enable, { timeout: 1200 });
      } else {
        enable();
      }
    }, 700);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (idle && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idle);
      }
    };
  }, []);

  const saveRoots = useCallback((items) => {
    storage.set(`${ROOTS_PREFIX}${node}`, items).catch(() => {});
  }, [node]);

  const savePrefs = useCallback((next) => {
    storage.set(`${PREFS_PREFIX}${node}`, next).catch(() => {});
  }, [node]);

  const loadWith = useCallback(async (nextRoot, nextPath, nextHidden) => {
    if (!nextRoot) return false;
    const generationId = ++generation.current;
    setLoading(true);
    setError("");
    setFailedLoad(null);
    setNotice("");
    try {
      const query = new URLSearchParams({
        root: nextRoot,
        path: nextPath || "/",
        hidden: nextHidden ? "1" : "0",
      });
      const result = await api(`/api/list?${query}`);
      if (generationId !== generation.current) return false;
      const resolvedPath = result.path || nextPath || "/";
      const previous = locationRef.current;
      const entries = (result.entries || []).map(fileData);
      const saved = initialVisual.current;
      const restoring = saved?.root === nextRoot && saved?.path === resolvedPath;
      const sameFolder = previous.root === nextRoot && previous.path === resolvedPath;
      const current = restoring ? saved : sameFolder ? visual.current : { selection: [], scroll: 0 };
      const available = new Set(entries.map(file => file.id));
      visual.current = {
        ...visual.current,
        selection: (current.selection || []).filter(id => available.has(id)),
        scroll: current.scroll || 0,
      };
      pendingVisual.current = visual.current;
      if (restoring) initialVisual.current = null;
      locationRef.current = { root: nextRoot, path: resolvedPath };
      if (previous.root !== nextRoot || previous.path !== resolvedPath) {
        if (previous.root) setSavedPreview(null);
        // Thumbnail URLs belong to the folder that produced them. Drop them
        // when the folder changes so nothing outlives the open directory.
        thumbGeneration.current += 1;
        thumbUrlCache.current.clear();
        thumbPending.current.clear();
      }
      setRoot(nextRoot);
      setPath(resolvedPath);
      setHidden(Boolean(nextHidden));
      setFiles(entries);
      hasView.current = true;
      savePrefs({ root: nextRoot, path: resolvedPath, hidden: Boolean(nextHidden) });
      if (result.truncated) {
        setNotice("This folder has more entries than the browser shows. Open a subfolder or use search.");
      }
      return true;
    } catch (loadError) {
      if (generationId !== generation.current) return false;
      const message = errorText(loadError);
      setFailedLoad({ root: nextRoot, path: nextPath || "/", hidden: Boolean(nextHidden) });
      if (!hasView.current) {
        // There is no last-known-good view yet. Show the attempted location so
        // the root selector and retry controls still have context.
        setRoot(nextRoot);
        setPath(nextPath || "/");
        setHidden(Boolean(nextHidden));
        setFiles([]);
      }
      setError(message);
      return false;
    } finally {
      if (generationId === generation.current) setLoading(false);
    }
  }, [savePrefs]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [status, runtime] = await Promise.all([
          api("/api/roots"),
          api("/api/status").catch(() => null),
        ]);
        if (!alive) return;
        setCapabilities({
          ffmpeg: Boolean(runtime?.ffmpeg),
          hls: Boolean(runtime?.hls),
        });
        setServerRoots(status.roots || []);
        const savedRoots = await storage.get(`${ROOTS_PREFIX}${node}`).catch(() => null);
        const savedPrefs = recovery?.initial || await storage.get(`${PREFS_PREFIX}${node}`).catch(() => null);
        if (!alive) return;
        const custom = Array.isArray(savedRoots)
          ? savedRoots.filter((item) => item && typeof item.path === "string")
          : [];
        setCustomRoots(custom);
        const merged = mergeRoots(status.roots || [], custom);
        const wanted = recovery?.initial?.root || (savedPrefs?.root && merged.some((item) => item.path === savedPrefs.root)
          ? savedPrefs.root
          : merged[0]?.path || "");
        const wantedPath = typeof savedPrefs?.path === "string" ? savedPrefs.path : "/";
        const wantedHidden = Boolean(savedPrefs?.hidden);
        if (!wanted) {
          setError("The Files sidecar did not report any usable roots.");
          setLoading(false);
          return;
        }
        let opened = await loadWith(wanted, wantedPath, wantedHidden);
        if (!alive) return;
        if (recovery?.initial) return; // Keep the exact attempted location on failure.
        if (!opened && wantedPath !== "/") {
          const fallback = await loadWith(wanted, "/", wantedHidden);
          if (!alive) return;
          if (fallback) {
            showToast(`Could not open ${wantedPath}; showing the root instead.`, true);
          }
          opened = fallback;
        }
        if (!opened && merged[0]?.path && wanted !== merged[0].path) {
          const fallback = await loadWith(merged[0].path, "/", wantedHidden);
          if (!alive) return;
          if (fallback) {
            showToast(`Could not open ${rootLabel({ path: wanted })}; showing ${rootLabel(merged[0])}.`, true);
          }
        }
      } catch (initError) {
        if (!alive) return;
        setError(errorText(initError));
        setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [loadWith, node, showToast, recovery]);

  const changeRoot = (event) => {
    const nextRoot = event.target.value;
    loadWith(nextRoot, "/", hidden);
  };

  const chooseRoot = useCallback(async () => {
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
      loadWith(result.path, "/", hidden);
    } catch (pickError) {
      showToast(errorText(pickError), true);
    }
  }, [customRoots, hidden, loadWith, node, saveRoots, showToast]);

  const refresh = () => loadWith(root, path, hidden);

  const retry = () => {
    if (failedLoad) {
      loadWith(failedLoad.root, failedLoad.path, failedLoad.hidden);
    } else {
      refresh();
    }
  };

  const dismissError = () => {
    setError("");
    setFailedLoad(null);
  };

  const download = useCallback(async (items) => {
    if (downloadBusy.current || downloadBlocked || context?.paused) return;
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
    downloadBusy.current = true;
    const request = ++transferId.current;
    const route = `From ${computer} → Downloads on ${destination}`;
    const preparing = `${route} · Preparing ${archive ? "archive" : "file"}…`;
    setTransfer(preparing);
    showToast(preparing);
    try {
      await recovery?.save?.({
        root, path, hidden, preview: previewRef.current?.file?.id || savedPreview,
        ...visual.current,
        downloadUncertain: true,
      }, setRecoveryError);
      if (request !== transferId.current) return;
      const prepare = window.orqella.download
        ? window.orqella.download.bind(window.orqella)
        : (params) => window.orqella.call("download.prepare", params);
      const result = await prepare({ path: `/download?${query}`, filename: name });
      if (request !== transferId.current) return;
      const accepted = `${route} · Download request accepted for ${result?.filename || name}. Check the device for progress and completion.`;
      setTransfer(accepted);
      showToast(accepted);
    } catch (downloadError) {
      if (request !== transferId.current) return;
      const message = `${route} · Download unconfirmed. Check Downloads before retrying. ${errorText(downloadError)}`;
      setTransfer(message);
      showToast(message, true);
    } finally {
      if (request === transferId.current) downloadBusy.current = false;
    }
  }, [config.archive_downloads, root, path, hidden, savedPreview, recovery, showToast, downloadBlocked, context?.paused, computer, destination]);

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

  const prepareHls = useCallback(async (file, query) => {
    const info = await api(`/api/hls?${query}`);
    if (!info?.playlist) {
      throw new Error(info?.error || "Could not prepare the video stream.");
    }
    const prefix = await ensureMediaPrefix();
    return {
      mode: "hls",
      mediaUrl: `${prefix}${String(info.playlist).replace(/^\/+/, "")}`,
      duration: info.duration,
    };
  }, [ensureMediaPrefix]);

  const prepareDirect = useCallback(async (file, query) => {
    const prefix = await ensureMediaPrefix();
    return {
      mode: "direct",
      mediaUrl: `${prefix}download?${query}`,
    };
  }, [ensureMediaPrefix]);

  const videoModes = useMemo(() => {
    const modes = [];
    if (isDesktop) {
      // Never use MSE in the desktop shell. WebKitGTK's MSE path can abort
      // the web process, and MediaSource blob URLs are unreliable in module
      // frames. The daemon's media route supports Range, so direct playback
      // streams the file without buffering it in the page.
      if (capabilities.hls && canUseMedia(context) && supportsNativeHls()) modes.push("hls");
      if (canUseMedia(context)) modes.push("direct");
    } else {
      if (capabilities.hls && canUseMedia(context) && supportsNativeHls()) modes.push("hls");
      if (capabilities.ffmpeg && mediaSourceSupport()) modes.push("mse");
      if (canUseMedia(context)) modes.push("direct");
    }
    return modes;
  }, [capabilities, context, isDesktop]);

  const startVideo = useCallback(async (file, query, tried = [], requestId = 0) => {
    const base = {
      file,
      kind: "video",
      loading: false,
      content_type: file.mime || "",
      size: file.size,
      request: requestId,
    };
    const current = () => previewRequest.current === requestId;
    const attempted = new Set(tried);
    for (const mode of videoModes) {
      if (attempted.has(mode)) continue;
      try {
        if (mode === "mse") {
          if (current()) setPreview({ ...base, mode, tried: [...attempted, mode] });
          return;
        }
        const prepared = mode === "hls"
          ? await prepareHls(file, query)
          : await prepareDirect(file, query);
        if (current()) setPreview({ ...base, ...prepared, tried: [...attempted, mode] });
        return;
      } catch (_) {
        attempted.add(mode);
      }
    }
    if (!current()) return;
    setPreview({
      ...base,
      tried: [...attempted],
      error: "This video could not be played in this browser. Download it to open it locally.",
    });
  }, [prepareDirect, prepareHls, videoModes]);

  const requestFullscreenHost = useCallback(async (enabled) => {
    try {
      const result = await window.orqella.call("shell.fullscreen", { enabled });
      if (result?.ok) return true;
    } catch (_) {
      // Older shells do not have the host method; try the desktop shim.
    }
    return requestNativeDesktopFullscreen(enabled);
  }, []);

  const togglePreviewFullscreen = useCallback(async () => {
    const stage = stageRef.current;
    const video = stage?.querySelector("video");
    if (isDesktop) {
      const next = !shellFullscreen;
      if (await requestFullscreenHost(next)) {
        setShellFullscreen(next);
        return;
      }
    }
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return;
      }
      const target = video || stage;
      if (!target) return;
      const request = target.requestFullscreen || target.webkitRequestFullscreen;
      if (typeof request === "function") {
        await request.call(target);
        return;
      }
      if (typeof video?.webkitEnterFullscreen === "function") {
        video.webkitEnterFullscreen();
        return;
      }
      showToast("Fullscreen is not available in this shell.", true);
    } catch (_) {
      try {
        if (typeof video?.webkitEnterFullscreen === "function") {
          video.webkitEnterFullscreen();
          return;
        }
      } catch (_) {}
      showToast("Fullscreen is not available in this shell.", true);
    }
  }, [isDesktop, requestFullscreenHost, shellFullscreen, showToast]);

  useEffect(() => {
    if (preview || !shellFullscreen) return;
    setShellFullscreen(false);
    requestFullscreenHost(false).catch(() => {});
  }, [preview, requestFullscreenHost, shellFullscreen]);

  const openPreview = useCallback(async (file) => {
    if (!file || file.isDir) return;
    if (file.kind === "symlink" || file.kind === "other") {
      showToast("Symlinks and special files cannot be previewed.", true);
      return;
    }
    const requestId = ++previewRequest.current;
    const current = () => previewRequest.current === requestId;
    const kind = kindFor(file);
    const query = new URLSearchParams({ root, path: file.id });
    if (kind === "video") {
      setPreview({ file, kind, loading: true, request: requestId });
      await startVideo(file, query, [], requestId);
      return;
    }
    if (kind === "audio") {
      if (!canUseMedia(context)) {
        setPreview({
          file,
          kind,
          loading: false,
          request: requestId,
          error: "Streaming is not available in this view. Download the file to play it.",
        });
        return;
      }
      try {
        const prefix = await ensureMediaPrefix();
        if (!current()) return;
        setPreview({
          file,
          kind,
          loading: false,
          request: requestId,
          mediaUrl: `${prefix}download?${query}`,
          content_type: file.mime || "",
          size: file.size,
        });
      } catch (audioError) {
        if (!current()) return;
        setPreview({
          file,
          kind,
          loading: false,
          request: requestId,
          error: `${errorText(audioError)} Download the file to play it.`,
        });
      }
      return;
    }
    if (kind === "image" && canUseMedia(context)) {
      try {
        const prefix = await ensureMediaPrefix();
        if (!current()) return;
        setPreview({
          file,
          kind,
          loading: false,
          request: requestId,
          mediaUrl: `${prefix}download?${query}`,
          content_type: file.mime || "",
          size: file.size,
        });
        return;
      } catch (_) {
        // Fall back to the base64 preview below.
      }
    }
    setPreview({ file, kind, loading: true, request: requestId });
    try {
      const result = await api(`/api/preview?${query}`);
      if (!current()) return;
      setPreview({ file, kind: result.kind || kind, loading: false, request: requestId, ...result });
    } catch (previewError) {
      if (!current()) return;
      setPreview({ file, kind, loading: false, request: requestId, error: errorText(previewError) });
    }
  }, [ensureMediaPrefix, root, showToast, startVideo]);

  const closePreview = useCallback(() => {
    previewRequest.current += 1;
    setPreview(null);
  }, []);

  const imageFiles = useMemo(
    () => files.filter(
      (file) => !file.isDir
        && file.kind !== "symlink"
        && file.kind !== "other"
        && kindFor(file) === "image",
    ),
    [files],
  );

  const imageIndex = useMemo(() => {
    if (!preview || preview.kind !== "image") return -1;
    return imageFiles.findIndex((file) => file.id === preview.file.id);
  }, [imageFiles, preview]);

  const navigateImage = useCallback((step) => {
    if (imageFiles.length < 2) return;
    const index = imageFiles.findIndex((file) => file.id === preview?.file?.id);
    if (index < 0) return;
    const next = imageFiles[(index + step + imageFiles.length) % imageFiles.length];
    if (!next || next.id === preview?.file?.id) return;
    openPreview(next);
  }, [imageFiles, openPreview, preview]);

  const canThumbnail = useCallback((file) => {
    if (!file || file.isDir || file.kind === "symlink" || file.kind === "other") return false;
    if (!thumbsReady || thumbsUnavailable.current || !canUseMedia(context)) return false;
    const kind = kindFor(file);
    if (kind === "image") {
      return capabilities.ffmpeg || BROWSER_IMAGE_EXTENSIONS.has(extensionOf(file.name));
    }
    return kind === "video" && capabilities.ffmpeg;
  }, [capabilities.ffmpeg, context, thumbsReady]);

  const resolveThumbnail = useCallback((file) => {
    if (!canThumbnail(file)) return Promise.resolve(null);
    const version = file.modDate instanceof Date ? file.modDate.getTime() : 0;
    const key = `${root}\u0000${file.id}\u0000${version}\u0000${file.size ?? 0}`;
    if (thumbUrlCache.current.has(key)) {
      return Promise.resolve(thumbUrlCache.current.get(key));
    }
    if (thumbPending.current.has(key)) return thumbPending.current.get(key);
    const generation = thumbGeneration.current;
    const promise = ensureMediaPrefix().then((prefix) => {
      const query = new URLSearchParams({ root, path: file.id });
      if (file.modDate instanceof Date) {
        query.set("v", `${version}-${file.size ?? 0}`);
      }
      const url = `${prefix}api/thumb?${query}`;
      if (thumbGeneration.current === generation) thumbUrlCache.current.set(key, url);
      return url;
    }).catch(() => {
      thumbsUnavailable.current = true;
      if (thumbGeneration.current === generation) thumbUrlCache.current.set(key, null);
      return null;
    });
    thumbPending.current.set(key, promise);
    promise.then(() => {
      if (thumbPending.current.get(key) === promise) thumbPending.current.delete(key);
    });
    return promise;
  }, [canThumbnail, ensureMediaPrefix, root]);

  // Chonky only renders entries near the viewport, so this runs for the rows
  // being scrolled into view. A thumbnail is best effort: until the sidecar
  // answers, the entry keeps its icon.
  const thumbnailGenerator = useCallback(
    (file) => (canThumbnail(file) ? resolveThumbnail(file) : null),
    [canThumbnail, resolveThumbnail],
  );

  const fileByPath = useMemo(() => {
    const map = new Map();
    for (const file of files) map.set(file.id, file);
    return map;
  }, [files]);

  // Chonky's desktop list view does not render thumbnails, only fixed-size
  // type icons. Replace the icon inside visible rows once the best-effort
  // thumbnail resolves. Rows are virtualised, so this also covers scrolling.
  useEffect(() => {
    const container = browserRef.current;
    if (!container) return undefined;
    let cancelled = false;

    const attach = (row, url) => {
      if (cancelled || !url || !row.isConnected) return;
      const icon = row.querySelector(".chonky-listCellName .chonky-fileIcon");
      if (!icon || icon.querySelector("img.files-list-thumb")) return;
      const image = document.createElement("img");
      image.className = "files-list-thumb";
      image.alt = "";
      image.draggable = false;
      image.decoding = "async";
      image.addEventListener("error", () => {
        image.remove();
        icon.classList.remove("files-has-list-thumb");
        row.dataset.filesThumb = "failed";
      }, { once: true });
      image.src = url;
      icon.classList.add("files-has-list-thumb");
      icon.appendChild(image);
    };

    const scan = () => {
      if (cancelled) return;
      const rows = container.querySelectorAll(".chonky-listFileEntry[data-chonky-file-id]");
      for (const row of rows) {
        const path = row.getAttribute("data-chonky-file-id");
        if (!path) continue;
        const file = fileByPath.get(path);
        const version = file?.modDate instanceof Date ? file.modDate.getTime() : 0;
        const marker = `${root}\u0000${path}\u0000${version}\u0000${file?.size ?? 0}`;
        if (row.dataset.filesThumbFor === marker) {
          // React can re-render the icon cell after we append to it. Put the
          // thumbnail back when that happens, without fetching it again.
          if (
            row.dataset.filesThumb === "done"
            && file
            && canThumbnail(file)
            && !row.querySelector(".chonky-listCellName img.files-list-thumb")
          ) {
            resolveThumbnail(file).then((url) => {
              if (url && row.dataset.filesThumbFor === marker) attach(row, url);
            });
          }
          continue;
        }
        const previousIcon = row.querySelector(".chonky-listCellName .chonky-fileIcon");
        previousIcon?.querySelector("img.files-list-thumb")?.remove();
        previousIcon?.classList.remove("files-has-list-thumb");
        row.dataset.filesThumbFor = marker;
        if (!file || !canThumbnail(file)) {
          row.dataset.filesThumb = "skip";
          continue;
        }
        row.dataset.filesThumb = "pending";
        resolveThumbnail(file).then((url) => {
          if (cancelled || row.dataset.filesThumbFor !== marker) return;
          row.dataset.filesThumb = url ? "done" : "none";
          if (url) attach(row, url);
        });
      }
    };

    // MutationObserver batches DOM changes, so a direct scan is already
    // coalesced. Avoid requestAnimationFrame here: background tabs never fire
    // it, which would leave list thumbnails unloaded until the tab is focused.
    const observer = new MutationObserver(scan);
    observer.observe(container, { childList: true, subtree: true });
    scan();
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [canThumbnail, fileByPath, resolveThumbnail]);

  const handleVideoError = useCallback(() => {
    const current = previewRef.current;
    if (!current || current.kind !== "video") return;
    const query = new URLSearchParams({ root, path: current.file.id });
    startVideo(
      current.file,
      query,
      current.tried || [current.mode],
      current.request ?? previewRequest.current,
    );
  }, [root, startVideo]);

  useEffect(() => {
    if (!preview) return undefined;
    const onKeyDown = (event) => {
      if (
        preview.kind === "image"
        && (event.key === "ArrowLeft" || event.key === "ArrowRight")
        && !event.altKey && !event.ctrlKey && !event.metaKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        navigateImage(event.key === "ArrowRight" ? 1 : -1);
        return;
      }
      if (event.key !== "Escape") return;

      // Escape first leaves fullscreen. Only a second Escape closes the
      // preview. The desktop shell owns a native window fullscreen state; the
      // browser owns document fullscreen; iOS videos own their native player.
      if (shellFullscreen) {
        event.preventDefault();
        event.stopPropagation();
        setShellFullscreen(false);
        requestFullscreenHost(false).catch(() => {});
        return;
      }

      const fullscreenElement = document.fullscreenElement || document.webkitFullscreenElement;
      if (fullscreenElement) {
        event.preventDefault();
        event.stopPropagation();
        const exit =
          document.exitFullscreen || document.webkitExitFullscreen;
        if (typeof exit === "function") {
          try {
            const result = exit.call(document);
            if (result && typeof result.catch === "function") result.catch(() => {});
          } catch (_) {}
        }
        return;
      }

      const video = stageRef.current?.querySelector("video");
      if (video?.webkitDisplayingFullscreen) {
        event.preventDefault();
        event.stopPropagation();
        try {
          video.webkitExitFullscreen?.();
        } catch (_) {}
        return;
      }

      closePreview();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closePreview, navigateImage, preview, requestFullscreenHost, shellFullscreen]);

  const onPreviewTouchStart = (event) => {
    if (preview?.kind !== "image" || event.touches?.length !== 1) {
      swipeStart.current = null;
      return;
    }
    const touch = event.touches[0];
    swipeStart.current = { x: touch.clientX, y: touch.clientY, time: Date.now() };
  };

  const onPreviewTouchEnd = (event) => {
    const start = swipeStart.current;
    swipeStart.current = null;
    if (!start || preview?.kind !== "image") return;
    const touch = event.changedTouches?.[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
    if (Date.now() - start.time > 1000) return;
    navigateImage(dx < 0 ? 1 : -1);
  };

  const onFileAction = useCallback((data) => {
    if (data.id === ChonkyActions.ChangeSelection.id) {
      if (!pendingVisual.current && !loading) {
        visual.current = { ...visual.current, selection: [...data.payload.selection] };
        setVisualRevision(value => value + 1);
      }
      return;
    }
    if ([ChonkyActions.EnableGridView.id, ChonkyActions.EnableListView.id].includes(data.id)) {
      visual.current = { ...visual.current, scroll: 0,
        view: data.id === ChonkyActions.EnableGridView.id ? "grid" : "list" };
      setVisualRevision(value => value + 1);
      return;
    }
    if (data.id === ChooseFolderAction.id) {
      chooseRoot();
      return;
    }
    if (data.id === HiddenFilesAction.id) {
      loadWith(root, path, !hidden);
      return;
    }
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
    if (data.id === CopyPathAction.id) {
      const selected = data.state?.selectedFilesForAction || [];
      const trigger = data.state?.contextMenuTriggerFile || null;
      let target = selected;
      if (trigger && !selected.some((file) => file.id === trigger.id)) {
        target = [trigger];
      } else if (!target.length && trigger) {
        target = [trigger];
      } else if (!target.length) {
        target = data.payload?.files || [];
      }
      const paths = target
        .map((file) => fileSystemPath(root, file.id))
        .filter(Boolean);
      if (!paths.length) return;
      copyText(paths.join("\n")).then((copied) => {
        showToast(
          copied
            ? (paths.length === 1 ? "Path copied" : `${paths.length} paths copied`)
            : "Could not copy the path.",
          !copied,
        );
      });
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
  }, [chooseRoot, download, hidden, HiddenFilesAction, loadWith, loading, openPreview, path, root, showToast]);

  const fileActions = useMemo(
    () => [
      ...downloadBlocked ? [] : [ChonkyActions.DownloadFiles],
      CopyPathAction,
      ...standalone ? [] : [ChooseFolderAction],
      HiddenFilesAction,
    ],
    [HiddenFilesAction, standalone, downloadBlocked],
  );
  const folderChain = useMemo(
    () => chainFor(rootName, path),
    [path, rootName],
  );
  const defaultView = (recovery?.initial?.view || config.default_view) === "grid"
    ? ChonkyActions.EnableGridView.id
    : ChonkyActions.EnableListView.id;

  const machine = context?.instances?.navigation === 1 && (
    <button type="button" className="files-machine files-toolbar-root files-toolbar-root-select"
      onClick={chooseMachine} aria-haspopup="dialog" disabled={choosing || context.paused}
      title={context.node.name} aria-label={`Choose machine, currently ${context.node.name}`}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
        <rect x="2" y="3" width="20" height="14" rx="2" /><path d="M12 17v4M7 21h10" />
      </svg>
      <span>{choosing ? "Choosing…" : context.node.name}</span>
    </button>
  );

  return (
    <main className="files-page">
      <div className="files-scope small">
        <details>
          <summary>Read-only browser · {computer} · Access &amp; downloads</summary>
          <p>The helper runs as your OS user outside the file sandbox. It can access files beyond the folder shown. Only allow a helper you trust.</p>
          <p>From {computer} → Downloads on {destination}. For very large files use the desktop or mobile app. Folder and multiple selections require archive downloads.</p>
        </details>
        {standalone ? <p>Downloads unavailable from this icon. In the regular dashboard, open Files on {computer} → {rootName}{path}.</p>
          : downloadBlocked ? <p>Review Files helper and download access in Hub settings → Apps on {computer}.</p> : null}
        {context?.paused && <p role="status">Connection paused. Check Downloads before retrying.</p>}
        {transfer && <p role="status">{transfer}</p>}
        {!downloadBusy.current && transfer.includes("Download unconfirmed") &&
          <button type="button" className="button ghost small-button" onClick={() => setTransfer("")}>
            I've checked Downloads
          </button>}
        {recoveryError && <p role="status">{recoveryError}</p>}
      </div>
      {savedPreview && !loading && !error && <div className="files-notice">
        <span>Saved preview: {savedPreview}</span>
        <button type="button" className="button ghost small-button" disabled={context?.paused ||
          !files.some(file => file.id === savedPreview && !file.isDir)} onClick={() => {
          const file = files.find(file => file.id === savedPreview);
          if (file) { setSavedPreview(null); openPreview(file); }
        }}>Reopen saved preview</button>
        <button type="button" className="button ghost small-button" onClick={() => setSavedPreview(null)}>Dismiss</button>
      </div>}
      {error && !hasView.current && machine}
      {notice ? <p className="files-notice small">{notice}</p> : null}

      {error && hasView.current ? (
        <div className="files-notice files-load-error" role="alert">
          <span>{error}</span>
          <span className="files-load-error-actions">
            <button type="button" className="button ghost small-button" onClick={retry} disabled={loading}>
              Retry
            </button>
            <button type="button" className="button ghost small-button" onClick={dismissError}>
              Dismiss
            </button>
          </span>
        </div>
      ) : null}

      <section className="files-browser" aria-busy={loading} ref={browserRef} onScrollCapture={event => {
        if (pendingVisual.current || loading ||
            !event.target.matches(".chonky-listContainer, .chonky-gridContainer")) return;
        visual.current = { ...visual.current, scroll: event.target.scrollTop };
        setVisualRevision(value => value + 1);
      }}>
        {error && !hasView.current ? (
          <div className="empty files-error">
            <p>{error}</p>
            <div className="files-error-actions">
              <button type="button" className="button" onClick={retry} disabled={loading}>
                Retry
              </button>
              {roots[0] && root !== roots[0].path ? (
                <button
                  type="button"
                  className="button ghost"
                  onClick={() => loadWith(roots[0].path, "/", hidden)}
                >
                  Open {rootLabel(roots[0])}
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <FullFileBrowser
            ref={fileBrowserRef}
            files={files}
            folderChain={folderChain}
            fileActions={fileActions}
            onFileAction={onFileAction}
            toolbarStart={(
              <div className="files-location">
                {machine}
                <label className="files-toolbar-root">
                  <select
                    className="files-toolbar-root-select"
                    value={root}
                    onChange={changeRoot}
                    disabled={!roots.length}
                    title={root}
                    aria-label="Root folder"
                  >
                    {roots.map((item) => (
                      <option key={item.path} value={item.path} title={item.path}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
            toolbarEnd={(
              <ToolbarButton
                text="Refresh"
                tooltip="Refresh"
                icon={ChonkyIconName.refresh}
                iconOnly
                onClick={refresh}
                disabled={loading}
              />
            )}
            defaultFileViewActionId={defaultView}
            disableDefaultFileActions={[ChonkyActions.ToggleHiddenFiles.id]}
            thumbnailGenerator={thumbnailGenerator}
            darkMode={darkMode}
            loading={loading}
          />
        )}
      </section>

      {preview ? (
        <div
          className={`files-preview-backdrop${shellFullscreen ? " is-shell-fullscreen" : ""}`}
          onClick={(event) => {
            if (event.target === event.currentTarget) closePreview();
          }}
        >
          <section
            ref={stageRef}
            className={`files-preview${shellFullscreen ? " is-shell-fullscreen" : ""}`}
            role="dialog"
            aria-modal="true"
            aria-label={`Preview ${preview.file.name}`}
          >
            <div className="files-preview-controls">
              {preview.kind === "video" ? (
                <button
                  type="button"
                  className="files-preview-control"
                  aria-label="Fullscreen"
                  title="Fullscreen"
                  onClick={togglePreviewFullscreen}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M8 3H3v5" />
                    <path d="M16 3h5v5" />
                    <path d="M8 21H3v-5" />
                    <path d="M16 21h5v-5" />
                  </svg>
                </button>
              ) : null}
              {!downloadBlocked && <button
                type="button"
                className="files-preview-control"
                aria-label="Download file"
                title="Download"
                onClick={() => download([preview.file])}
                disabled={preview.loading || context?.paused || downloadBusy.current}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 3v12" />
                  <path d="m7 10 5 5 5-5" />
                  <path d="M5 21h14" />
                </svg>
              </button>}
              <button
                type="button"
                className="files-preview-control"
                aria-label="Close preview"
                title="Close"
                onClick={closePreview}
              >
                ×
              </button>
            </div>
            {preview.kind === "image" && imageIndex >= 0 && imageFiles.length > 1 ? (
              <div className="files-preview-nav">
                <button
                  type="button"
                  className="files-preview-nav-button"
                  aria-label="Previous image"
                  title="Previous image"
                  onClick={() => navigateImage(-1)}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m15 5-7 7 7 7" />
                  </svg>
                </button>
                <button
                  type="button"
                  className="files-preview-nav-button"
                  aria-label="Next image"
                  title="Next image"
                  onClick={() => navigateImage(1)}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m9 5 7 7-7 7" />
                  </svg>
                </button>
              </div>
            ) : null}
            {preview.kind === "image" && imageIndex >= 0 && imageFiles.length > 1 ? (
              <div className="files-preview-count" aria-live="polite">
                {imageIndex + 1} / {imageFiles.length}
              </div>
            ) : null}
            <div
              className={`files-preview-body${preview.kind === "text" ? " is-text" : ""}${preview.kind === "image" ? " is-image" : ""}`}
              onTouchStart={onPreviewTouchStart}
              onTouchEnd={onPreviewTouchEnd}
            >
              {preview.loading ? (
                <div className="files-preview-loading" role="status" aria-live="polite">
                  <span className="files-preview-spinner" aria-hidden="true" />
                  <span>Loading preview…</span>
                </div>
              ) : preview.error ? (
                <div className="files-preview-message">
                  <p>{preview.error}</p>
                </div>
              ) : preview.kind === "video" && preview.mode ? (
                <VideoPreview
                  file={preview.file}
                  root={root}
                  wsPath={modulePath}
                  mode={preview.mode}
                  src={preview.mediaUrl}
                  onError={handleVideoError}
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
                  key={preview.file.id}
                  src={preview.mediaUrl}
                  alt={preview.file.name}
                  draggable={false}
                  onError={() => setPreview((current) => (
                    current && current.file.id === preview.file.id
                      ? {
                        ...current,
                        error: "This image could not be loaded. Download it to open it locally.",
                      }
                      : current
                  ))}
                />
              ) : preview.kind === "image" && preview.data ? (
                <img
                  key={preview.file.id}
                  src={`data:${preview.content_type};base64,${preview.data}`}
                  alt={preview.file.name}
                  draggable={false}
                  onError={() => setPreview((current) => (
                    current && current.file.id === preview.file.id
                      ? {
                        ...current,
                        kind: "none",
                        error: "This image format cannot be previewed in this browser. Download it to open it locally.",
                      }
                      : current
                  ))}
                />
              ) : preview.kind === "text" ? (
                isMarkdownFile(preview.file) ? (
                  <MarkdownPreview text={preview.text} />
                ) : (
                  <CodePreview text={preview.text} file={preview.file} />
                )
              ) : preview.reason === "binary" ? (
                <div className="files-preview-message">
                  <p>This file contains binary data, so it can't be previewed as text. Download it to open it locally.</p>
                </div>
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

window.orqella.ready(async (context) => {
  const mount = document.getElementById("files-root");
  if (!mount) return;
  const root = createRoot(mount);
  let latest = context, recovery, mounted = false;
  const render = next => {
    const grants = next.module?.granted_permissions;
    if (Array.isArray(grants) && !grants.includes("backend")) {
      root.render(<p role="status">Files access is off. Review the helper in Settings → Apps on {next.node?.name || "this computer"}.</p>);
      return;
    }
    root.render(<FilesApp context={next} recovery={recovery} />);
  };
  window.orqella.onContext?.(next => {
    latest = next;
    if (mounted) render(next);
  });
  recovery = await openViewRecovery(context);
  mounted = true;
  render(latest);
});
