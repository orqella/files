#!/usr/bin/env python3
"""Orqella Files sidecar.

Serves a small, read-only filesystem API for the Files module. The daemon
calls `/api/list` through `backend.request` and streams `/download` through
`download.prepare`. The sidecar binds loopback only and requires the module
token the daemon injects.

The default root is the real user's home from `ORQELLA_HOST_HOME`; a sidecar's
`HOME` is the module data directory. A root is a UX boundary, not a privilege
boundary: the sidecar runs as the logged-in user with `sandbox = false`, like
the other first-party modules.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import math
import mimetypes
import os
import platform
import re
import shutil
import subprocess
import sys
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Optional
from urllib.parse import parse_qs, urlparse

TOKEN = os.environ.get("ORQELLA_MODULE_TOKEN", "")
try:
    CONFIG = json.loads(os.environ.get("ORQELLA_MODULE_CONFIG") or "{}")
except json.JSONDecodeError:
    CONFIG = {}

PLATFORM = platform.system()
IS_WINDOWS = PLATFORM == "Windows"
IS_MACOS = PLATFORM == "Darwin"
VERSION = "0.2.7"
CHUNK = 256 * 1024
MAX_ENTRIES = 5000
MAX_ARCHIVE_FILES = 20000
MAX_ARCHIVE_BYTES = 100 * 1024 ** 3
MAX_IMAGE_PREVIEW_BYTES = 8 * 1024 * 1024
MAX_TEXT_PREVIEW_BYTES = 256 * 1024
FOLLOW_SYMLINKS = bool(CONFIG.get("follow_symlinks", False))
ALLOW_PROTECTED = bool(CONFIG.get("allow_protected", False))

def _resolve_binary(value: object, name: str) -> Optional[str]:
    candidate = str(value or "").strip() or shutil.which(name) or ""
    if candidate:
        candidate = os.path.expanduser(candidate)
    if candidate and os.path.isfile(candidate):
        return candidate
    return None


FFMPEG = _resolve_binary(CONFIG.get("ffmpeg_path"), "ffmpeg")
FFPROBE = _resolve_binary(CONFIG.get("ffprobe_path"), "ffprobe")
DATA_DIR = Path(__file__).resolve().parent.parent / "data"
HLS_DIR = DATA_DIR / "hls"
HLS_SESSIONS: dict[str, dict] = {}
HLS_LOCK = threading.Lock()
HLS_TTL = 3 * 60 * 60
HLS_MAX = 10
HLS_SEGMENT_SECONDS = 4.0
HLS_SEGMENT_SEM = threading.BoundedSemaphore(2)
TRANSCODE_SEM = threading.BoundedSemaphore(2)
THUMB_DIR = DATA_DIR / "thumbs"
THUMB_LOCK = threading.Lock()
THUMB_SEM = threading.BoundedSemaphore(3)
THUMB_VIDEO_SEM = threading.BoundedSemaphore(1)
THUMB_MAX_EDGE = 256
THUMB_MAX_FILES = 2000
THUMB_MAX_BYTES = 96 * 1024 * 1024
THUMB_TTL_SECONDS = 14 * 24 * 60 * 60
THUMB_CLEANUP_INTERVAL = 60 * 60
THUMB_RAW_MAX_BYTES = 24 * 1024 * 1024
THUMB_FILTER = (
    f"scale='min({THUMB_MAX_EDGE},iw)':'min({THUMB_MAX_EDGE},ih)'"
    ":force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2"
)
_thumb_last_cleanup = 0.0
MAX_WS_FRAME = 4 * 1024 * 1024
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

IMAGE_EXTENSIONS = {
    ".avif",
    ".bmp",
    ".gif",
    ".heic",
    ".heif",
    ".ico",
    ".jpeg",
    ".jpg",
    ".png",
    ".svg",
    ".tif",
    ".tiff",
    ".webp",
}
BROWSER_IMAGE_EXTENSIONS = {
    ".avif",
    ".bmp",
    ".gif",
    ".ico",
    ".jpeg",
    ".jpg",
    ".png",
    ".svg",
    ".webp",
}
VIDEO_EXTENSIONS = {
    ".3gp",
    ".avi",
    ".flv",
    ".m2ts",
    ".m4v",
    ".mkv",
    ".mov",
    ".mp4",
    ".mpeg",
    ".mpg",
    ".ogm",
    ".ogv",
    ".ts",
    ".webm",
    ".wmv",
}
IMAGE_MIME_BY_EXTENSION = {
    ".avif": "image/avif",
    ".bmp": "image/bmp",
    ".gif": "image/gif",
    ".heic": "image/heic",
    ".heif": "image/heif",
    ".ico": "image/x-icon",
    ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".tif": "image/tiff",
    ".tiff": "image/tiff",
    ".webp": "image/webp",
}
TEXT_SAMPLE_BYTES = 8 * 1024
BINARY_SIGNATURES = (
    b"\x7fELF",
    b"PK\x03\x04",
    b"PK\x05\x06",
    b"PK\x07\x08",
    b"%PDF-",
    b"\x89PNG\r\n\x1a\n",
    b"GIF87a",
    b"GIF89a",
    b"\xff\xd8\xff",
    b"\x1f\x8b",
    b"BZh",
    b"7z\xbc\xaf\x27\x1c",
    b"Rar!\x1a\x07",
    b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1",
    b"SQLite format 3\x00",
    b"OggS",
    b"fLaC",
    b"ID3",
)


def looks_binary(raw: bytes) -> bool:
    if not raw:
        return False
    # UTF-16 text legitimately contains NUL bytes.
    if raw.startswith(b"\xff\xfe") or raw.startswith(b"\xfe\xff"):
        return False
    if any(raw.startswith(signature) for signature in BINARY_SIGNATURES):
        return True
    if raw[4:8] == b"ftyp":
        return True
    if b"\x00" in raw:
        return True
    sample = raw[:TEXT_SAMPLE_BYTES]
    control = sum(
        1
        for byte in sample
        if (byte < 0x20 and byte not in (0x09, 0x0A, 0x0C, 0x0D)) or byte == 0x7F
    )
    return control / len(sample) > 0.05


def decode_text(raw: bytes) -> str:
    if raw.startswith(b"\xff\xfe") or raw.startswith(b"\xfe\xff"):
        return raw.decode("utf-16", "replace")
    if raw.startswith(b"\xef\xbb\xbf"):
        raw = raw[3:]
    return raw.decode("utf-8", "replace")


def fallback_home() -> str:
    if IS_WINDOWS:
        return os.environ.get("USERPROFILE") or os.path.expanduser("~")
    try:
        import pwd

        return pwd.getpwuid(os.getuid()).pw_dir
    except Exception:
        return os.path.expanduser("~")


HOST_HOME = os.path.normpath(os.environ.get("ORQELLA_HOST_HOME") or fallback_home())


def protected_paths() -> list[str]:
    home = HOST_HOME
    paths = [
        os.path.join(home, ".ssh"),
        os.path.join(home, ".gnupg"),
        os.path.join(home, ".aws"),
        os.path.join(home, ".azure"),
        os.path.join(home, ".kube"),
        os.path.join(home, ".docker"),
        os.path.join(home, ".password-store"),
        os.path.join(home, ".netrc"),
        os.path.join(home, ".git-credentials"),
        os.path.join(home, ".config", "orqella"),
        os.path.join(home, ".local", "share", "orqella"),
        os.path.join(home, "Library", "Application Support", "orqella"),
        os.path.join(home, "Library", "Keychains"),
    ]
    appdata = os.environ.get("APPDATA")
    localappdata = os.environ.get("LOCALAPPDATA")
    if IS_WINDOWS:
        appdata = appdata or os.path.join(home, "AppData", "Roaming")
        localappdata = localappdata or os.path.join(home, "AppData", "Local")
    if appdata:
        paths.append(os.path.join(appdata, "orqella"))
    if localappdata:
        paths.append(os.path.join(localappdata, "orqella"))
    return [os.path.normcase(os.path.realpath(path)) for path in paths]


PROTECTED_PATHS = protected_paths()


def is_protected_path(path: str) -> bool:
    """Cheap protected-path check for a path already inside a resolved root.

    It deliberately does not call realpath: listing a folder can touch thousands
    of entries, and resolving every entry against every protected prefix is slow
    on network and removable filesystems. Symlink targets are checked with the
    full resolver when they are followed.
    """
    if ALLOW_PROTECTED:
        return False
    target = os.path.normcase(os.path.abspath(path))
    for protected in PROTECTED_PATHS:
        if target == protected or target.startswith(protected + os.sep):
            return True
    return False


def is_protected(real_path: str) -> bool:
    if ALLOW_PROTECTED:
        return False
    return is_protected_path(os.path.realpath(real_path))


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def normalized_root(raw: str) -> str:
    if not raw or "\x00" in raw:
        raise ApiError(400, "a root is required")
    root = os.path.realpath(os.path.expanduser(raw))
    if not os.path.isabs(root) or not os.path.isdir(root):
        raise ApiError(400, "the selected root is not a directory")
    if not ALLOW_PROTECTED and is_protected(root):
        raise ApiError(403, "the selected root is protected")
    return root


def virtual_parts(virtual: str, allow_empty: bool = False) -> list[str]:
    text = (virtual or "/").strip()
    if not text.startswith("/"):
        raise ApiError(400, "paths must start with /")
    if "\x00" in text or "\\" in text:
        raise ApiError(400, "invalid path")
    parts = [part for part in text.split("/") if part]
    if any(part in (".", "..") for part in parts):
        raise ApiError(400, "invalid path")
    if not parts and not allow_empty:
        return []
    return parts


def resolve_path(root_raw: str, virtual: str, allow_empty: bool = False) -> tuple[str, str, str]:
    root = normalized_root(root_raw)
    parts = virtual_parts(virtual, allow_empty=allow_empty)
    candidate = os.path.join(root, *parts)
    real = os.path.realpath(candidate)
    root_key = os.path.normcase(root)
    real_key = os.path.normcase(real)
    try:
        common = os.path.normcase(os.path.commonpath([root_key, real_key]))
    except ValueError:
        raise ApiError(403, "path is outside the selected root") from None
    if common != root_key:
        raise ApiError(403, "path is outside the selected root")
    if not ALLOW_PROTECTED and is_protected(real):
        raise ApiError(403, "path is protected")
    if os.path.islink(candidate) and not FOLLOW_SYMLINKS:
        raise ApiError(403, "symlinks are disabled")
    clean = "/" + "/".join(parts)
    return root, real, clean


def safe_name(name: str) -> bool:
    try:
        name.encode("utf-8")
        return True
    except UnicodeEncodeError:
        return False


def parent_virtual(clean: str) -> Optional[str]:
    if clean == "/":
        return None
    parent = clean.rsplit("/", 1)[0]
    return parent or "/"


def list_directory(root: str, virtual: str, show_hidden: bool) -> dict:
    _, real, clean = resolve_path(root, virtual, allow_empty=True)
    if not os.path.isdir(real):
        raise ApiError(400, "not a directory")
    entries = []
    truncated = False
    with os.scandir(real) as iterator:
        for entry in iterator:
            if len(entries) > MAX_ENTRIES:
                # Stop walking a very large directory once the browser has more
                # than enough entries. The header still reports truncation, and
                # the sidecar avoids stat-ing tens of thousands of files.
                truncated = True
                break
            name = entry.name
            if not show_hidden and name.startswith("."):
                continue
            if not safe_name(name):
                continue
            link = entry.is_symlink()
            if link and not FOLLOW_SYMLINKS:
                is_dir = False
                kind = "symlink"
            else:
                try:
                    is_dir = entry.is_dir(follow_symlinks=True)
                except OSError:
                    is_dir = False
                kind = "dir" if is_dir else "file"
                if not is_dir:
                    try:
                        if not entry.is_file(follow_symlinks=True):
                            kind = "other"
                    except OSError:
                        kind = "other"
            if link and FOLLOW_SYMLINKS:
                protected = is_protected(entry.path)
            else:
                protected = is_protected_path(entry.path)
            if protected:
                continue
            try:
                stat = entry.stat(follow_symlinks=FOLLOW_SYMLINKS or not link)
            except OSError:
                stat = None
            size = None
            mtime = None
            mime = None
            if stat is not None:
                mtime = int(stat.st_mtime)
                if kind == "file":
                    size = int(stat.st_size)
                    mime = mimetypes.guess_type(name)[0]
            entries.append(
                {
                    "name": name,
                    "path": clean.rstrip("/") + "/" + name,
                    "is_dir": is_dir,
                    "kind": kind,
                    "size": size,
                    "mtime": mtime,
                    "mime": mime,
                }
            )
    entries.sort(key=lambda item: (not item["is_dir"], item["name"].casefold()))
    if len(entries) > MAX_ENTRIES:
        truncated = True
    return {
        "root": root,
        "path": clean,
        "parent": parent_virtual(clean),
        "entries": entries[:MAX_ENTRIES],
        "truncated": truncated,
    }


def standard_roots() -> list[dict]:
    roots: list[dict] = []
    seen: set[str] = set()

    def add(name: str, path: str) -> None:
        try:
            real = os.path.realpath(path)
        except OSError:
            return
        key = os.path.normcase(real)
        if key in seen or not os.path.isdir(real):
            return
        seen.add(key)
        roots.append({"id": real, "name": name, "path": real})

    add("Home", HOST_HOME)
    for name in ("Desktop", "Documents", "Downloads", "Pictures", "Music", "Videos"):
        add(name, os.path.join(HOST_HOME, name))
    if IS_WINDOWS:
        for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ":
            drive = f"{letter}:\\"
            if os.path.isdir(drive):
                add(f"{letter}:", drive)
    elif IS_MACOS:
        volumes = "/Volumes"
        if os.path.isdir(volumes):
            for name in sorted(os.listdir(volumes))[:20]:
                path = os.path.join(volumes, name)
                if os.path.isdir(path) and os.path.realpath(path) != "/":
                    add(name, path)
    else:
        for base in ("/media", "/mnt"):
            if not os.path.isdir(base):
                continue
            try:
                names = sorted(os.listdir(base))[:20]
            except OSError:
                continue
            for name in names:
                add(name, os.path.join(base, name))
    return roots


def collect_archive(root_raw: str, paths: list[str]) -> tuple[list[tuple[str, str, bool]], int]:
    root = normalized_root(root_raw)
    if not paths:
        raise ApiError(400, "select at least one path")
    selected = [resolve_path(root_raw, path) for path in paths]
    entries: list[tuple[str, str, bool]] = []
    total = 0
    for _, real, _ in selected:
        if os.path.isdir(real):
            arcname = os.path.relpath(real, root)
            entries.append((real, "." if arcname == "." else arcname, True))
            for dirpath, dirnames, filenames in os.walk(real):
                dirnames[:] = [
                    name
                    for name in dirnames
                    if not os.path.islink(os.path.join(dirpath, name))
                    and not is_protected_path(os.path.join(dirpath, name))
                ]
                for name in dirnames:
                    path = os.path.join(dirpath, name)
                    entries.append((path, os.path.relpath(path, root), True))
                for name in filenames:
                    path = os.path.join(dirpath, name)
                    if os.path.islink(path) or is_protected_path(path):
                        continue
                    try:
                        stat = os.stat(path)
                    except OSError:
                        continue
                    if not os.path.isfile(path):
                        continue
                    total += stat.st_size
                    entries.append((path, os.path.relpath(path, root), False))
                if len(entries) > MAX_ARCHIVE_FILES or total > MAX_ARCHIVE_BYTES:
                    raise ApiError(413, "the selection is too large to archive")
        elif os.path.isfile(real):
            try:
                total += os.stat(real).st_size
            except OSError:
                raise ApiError(400, "the selected file is not readable") from None
            entries.append((real, os.path.relpath(real, root), False))
        else:
            raise ApiError(400, "only regular files and directories can be downloaded")
    if not entries:
        raise ApiError(400, "there is nothing to download")
    return entries, total


def is_image_file(real: str, guessed: str = "") -> bool:
    extension = os.path.splitext(real)[1].lower()
    mime = guessed or mimetypes.guess_type(real)[0] or ""
    return mime.startswith("image/") or extension in IMAGE_EXTENSIONS


def is_video_file(real: str, guessed: str = "") -> bool:
    extension = os.path.splitext(real)[1].lower()
    mime = guessed or mimetypes.guess_type(real)[0] or ""
    return mime.startswith("video/") or extension in VIDEO_EXTENSIONS


def preview_payload(root_raw: str, virtual: str) -> dict:
    _, real, _ = resolve_path(root_raw, virtual)
    if not os.path.isfile(real):
        raise ApiError(400, "not a regular file")
    size = os.path.getsize(real)
    extension = os.path.splitext(real)[1].lower()
    guessed = mimetypes.guess_type(real)[0] or "application/octet-stream"
    is_image = is_image_file(real, guessed)
    if is_image:
        content_type = guessed if guessed.startswith("image/") else IMAGE_MIME_BY_EXTENSION.get(
            extension, "application/octet-stream"
        )
        if size > MAX_IMAGE_PREVIEW_BYTES:
            return {
                "kind": "none",
                "content_type": content_type,
                "size": size,
                "reason": "too_large",
            }
        with open(real, "rb") as handle:
            data = handle.read(MAX_IMAGE_PREVIEW_BYTES + 1)
        if len(data) > MAX_IMAGE_PREVIEW_BYTES:
            return {
                "kind": "none",
                "content_type": content_type,
                "size": size,
                "reason": "too_large",
            }
        return {
            "kind": "image",
            "content_type": content_type,
            "size": size,
            "data": base64.b64encode(data).decode("ascii"),
        }
    with open(real, "rb") as handle:
        raw = handle.read(MAX_TEXT_PREVIEW_BYTES + 1)
    truncated = len(raw) > MAX_TEXT_PREVIEW_BYTES
    raw = raw[:MAX_TEXT_PREVIEW_BYTES]
    if looks_binary(raw):
        return {
            "kind": "none",
            "content_type": guessed,
            "size": size,
            "reason": "binary",
        }
    content_type = guessed if guessed.startswith("text/") else "text/plain"
    return {
        "kind": "text",
        "content_type": content_type,
        "size": size,
        "text": decode_text(raw),
        "truncated": truncated,
    }


def _thumb_cache_path(real: str) -> Path:
    stat = os.stat(real)
    key = f"{real}\x00{stat.st_size}\x00{stat.st_mtime_ns}".encode("utf-8", "replace")
    return THUMB_DIR / (hashlib.sha1(key).hexdigest() + ".jpg")


def _thumb_cleanup(now: Optional[float] = None) -> None:
    """Keep the thumbnail cache bounded. Oldest files go first."""
    current = time.time() if now is None else now
    try:
        children = list(THUMB_DIR.iterdir())
    except OSError:
        return
    entries: list[tuple[float, int, Path]] = []
    for child in children:
        try:
            if not child.is_file():
                continue
            stat = child.stat()
        except OSError:
            continue
        if child.name.startswith(".") and current - stat.st_mtime < 3600:
            # A generation is probably in progress.
            continue
        entries.append((stat.st_mtime, stat.st_size, child))
    entries.sort(key=lambda item: item[0])
    total = sum(size for _, size, _ in entries)
    index = 0
    while index < len(entries):
        mtime, size, path = entries[index]
        over_count = len(entries) - index > THUMB_MAX_FILES
        over_size = total > THUMB_MAX_BYTES
        expired = current - mtime > THUMB_TTL_SECONDS
        if not (over_count or over_size or expired):
            break
        try:
            path.unlink()
            total -= size
        except OSError:
            pass
        index += 1


def _thumb_maybe_cleanup(force: bool = False) -> None:
    global _thumb_last_cleanup
    now = time.time()
    with THUMB_LOCK:
        if not force and now - _thumb_last_cleanup < THUMB_CLEANUP_INTERVAL:
            return
        _thumb_last_cleanup = now
    _thumb_cleanup(now)


def _raw_image_payload(real: str, guessed: str) -> Optional[tuple[bytes, str]]:
    extension = os.path.splitext(real)[1].lower()
    if extension == ".svg":
        content_type = "image/svg+xml"
    elif extension in BROWSER_IMAGE_EXTENSIONS:
        content_type = (
            guessed if guessed.startswith("image/") and guessed != "application/octet-stream"
            else IMAGE_MIME_BY_EXTENSION.get(extension, "application/octet-stream")
        )
    else:
        return None
    try:
        if os.path.getsize(real) > THUMB_RAW_MAX_BYTES:
            return None
        with open(real, "rb") as handle:
            return handle.read(THUMB_RAW_MAX_BYTES + 1), content_type
    except OSError:
        return None


def _thumb_generate(real: str, target: Path, is_video: bool) -> bool:
    tmp = target.with_name(
        f".{target.name}.{os.getpid()}.{threading.get_ident()}.part"
    )
    # One decode thread per thumbnail keeps a scroll through a photo or video
    # folder from competing with interactive work on the rest of the machine.
    args = [FFMPEG, "-hide_banner", "-loglevel", "error", "-nostdin", "-threads", "1", "-y"]
    if is_video:
        args += ["-ss", "1"]
    args += [
        "-i", os.path.realpath(real),
        "-map", "0:v:0",
        "-frames:v", "1",
        "-an", "-sn", "-dn",
        "-vf", THUMB_FILTER,
        "-q:v", "5",
        "-f", "mjpeg", str(tmp),
    ]
    attempts = [args]
    if is_video:
        seek = args.index("-ss")
        attempts.append(args[:seek] + args[seek + 2:])
    try:
        for attempt in attempts:
            try:
                result = subprocess.run(
                    attempt,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    stdin=subprocess.DEVNULL,
                    timeout=15 if is_video else 30,
                    check=False,
                )
            except (OSError, subprocess.TimeoutExpired):
                continue
            try:
                if result.returncode == 0 and tmp.is_file() and tmp.stat().st_size > 0:
                    tmp.replace(target)
                    return True
            except OSError:
                pass
            try:
                tmp.unlink()
            except OSError:
                pass
        return False
    finally:
        try:
            tmp.unlink()
        except OSError:
            pass


def thumbnail_payload(root_raw: str, virtual: str) -> tuple[bytes, str]:
    """Best-effort edge-sized thumbnail for an image or video frame."""
    _, real, _ = resolve_path(root_raw, virtual)
    if not os.path.isfile(real):
        raise ApiError(400, "not a regular file")
    extension = os.path.splitext(real)[1].lower()
    guessed = mimetypes.guess_type(real)[0] or ""
    image = is_image_file(real, guessed)
    video = is_video_file(real, guessed)
    if not image and not video:
        raise ApiError(400, "thumbnails are only available for images and videos")
    if image and (extension == ".svg" or not FFMPEG):
        raw = _raw_image_payload(real, guessed)
        if raw is not None:
            return raw
        raise ApiError(415, "no thumbnail is available for this file")
    if not FFMPEG:
        raise ApiError(415, "video thumbnails need ffmpeg")
    try:
        target = _thumb_cache_path(real)
    except OSError:
        raise ApiError(404, "the file is not readable") from None
    if target.is_file():
        try:
            os.utime(target, None)
            return target.read_bytes(), "image/jpeg"
        except OSError:
            pass
    THUMB_DIR.mkdir(parents=True, exist_ok=True)
    _thumb_maybe_cleanup()
    semaphore = THUMB_VIDEO_SEM if video else THUMB_SEM
    if not semaphore.acquire(timeout=4 if video else 12):
        raw = _raw_image_payload(real, guessed) if image else None
        if raw is not None:
            return raw
        raise ApiError(503, "the thumbnail queue is busy")
    try:
        if _thumb_generate(real, target, video):
            try:
                return target.read_bytes(), "image/jpeg"
            except OSError:
                pass
    finally:
        semaphore.release()
    raw = _raw_image_payload(real, guessed) if image else None
    if raw is not None:
        return raw
    raise ApiError(422, "could not generate a thumbnail")


def parse_range(value: str, size: int) -> tuple[int, int, bool]:
    text = value.strip()
    if not text.lower().startswith("bytes="):
        raise ApiError(416, "invalid range")
    spec = text[6:].split(",", 1)[0].strip()
    if "-" not in spec:
        raise ApiError(416, "invalid range")
    start_text, end_text = spec.split("-", 1)
    if not start_text:
        try:
            length = int(end_text)
        except ValueError:
            raise ApiError(416, "invalid range") from None
        if length <= 0:
            raise ApiError(416, "invalid range")
        start = max(0, size - length)
        end = size - 1
    else:
        try:
            start = int(start_text)
            end = int(end_text) if end_text else size - 1
        except ValueError:
            raise ApiError(416, "invalid range") from None
    if start < 0 or start >= size or end < start:
        raise ApiError(416, "invalid range")
    return start, min(end, size - 1), True


def _hls_sid(real_path: str) -> str:
    try:
        stat = os.stat(real_path)
        key = f"{real_path}|{stat.st_size}|{int(stat.st_mtime)}"
    except OSError:
        key = real_path
    return hashlib.sha1(key.encode("utf-8", "replace")).hexdigest()[:16]


def _probe_duration(real_path: str) -> Optional[float]:
    if not FFPROBE:
        return None
    try:
        result = subprocess.run(
            [
                FFPROBE,
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=nw=1:nk=1",
                real_path,
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            stdin=subprocess.DEVNULL,
            timeout=12,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    for line in result.stdout.decode("utf-8", "replace").splitlines():
        try:
            value = float(line.strip())
        except ValueError:
            continue
        if value > 0:
            return value
    return None


def _ffmpeg_stream_args(input_path: str, start: float) -> list[str]:
    args = [FFMPEG, "-hide_banner", "-loglevel", "error", "-nostdin"]
    if start > 0:
        args += ["-ss", f"{start:.3f}"]
    args += ["-i", input_path]
    args += [
        "-map", "0:v:0", "-map", "0:a:0?",
        "-sn", "-dn",
        "-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency",
        "-pix_fmt", "yuv420p", "-profile:v", "main", "-level", "4.1",
        "-crf", "23", "-maxrate", "8M", "-bufsize", "16M",
        "-g", "24", "-keyint_min", "24", "-sc_threshold", "0",
        "-c:a", "aac", "-b:a", "160k", "-ac", "2", "-ar", "44100",
        "-movflags", "frag_keyframe+empty_moov+default_base_moof+omit_tfhd_offset",
        "-f", "mp4", "pipe:1",
    ]
    return args


def _hls_segment_args(input_path: str, start: float, duration: float, out_path: Path) -> list[str]:
    return [
        FFMPEG, "-hide_banner", "-loglevel", "error", "-nostdin",
        "-ss", f"{start:.3f}", "-i", input_path,
        "-t", f"{duration:.3f}",
        "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn",
        "-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency",
        "-pix_fmt", "yuv420p", "-profile:v", "main", "-level", "4.1",
        "-crf", "23", "-maxrate", "8M", "-bufsize", "16M",
        "-g", "48", "-keyint_min", "48", "-sc_threshold", "0",
        "-c:a", "aac", "-b:a", "160k", "-ac", "2", "-ar", "44100",
        "-output_ts_offset", f"{start:.3f}",
        "-muxdelay", "0", "-muxpreload", "0",
        "-f", "mpegts", str(out_path),
    ]


def _vod_playlist(session: dict) -> str:
    duration = session["duration"]
    segment = session["segment"]
    count = max(1, int(math.ceil(duration / segment)))
    lines = [
        "#EXTM3U",
        "#EXT-X-VERSION:3",
        f"#EXT-X-TARGETDURATION:{int(math.ceil(segment))}",
        "#EXT-X-MEDIA-SEQUENCE:0",
        "#EXT-X-PLAYLIST-TYPE:VOD",
        "#EXT-X-INDEPENDENT-SEGMENTS",
    ]
    for index in range(count):
        start = index * segment
        length = min(segment, duration - start)
        if length <= 0.001:
            break
        lines.append(f"#EXTINF:{length:.3f},")
        lines.append(f"seg{index:05d}.ts")
    lines.append("#EXT-X-ENDLIST")
    return "\n".join(lines) + "\n"


def _drop_hls(sid: str) -> None:
    session = HLS_SESSIONS.pop(sid, None)
    if session:
        shutil.rmtree(session["dir"], ignore_errors=True)


def _hls_cleanup() -> None:
    now = time.time()
    with HLS_LOCK:
        for sid, session in list(HLS_SESSIONS.items()):
            if now - session.get("accessed", now) > HLS_TTL:
                _drop_hls(sid)
        if len(HLS_SESSIONS) > HLS_MAX:
            ordered = sorted(
                HLS_SESSIONS.items(),
                key=lambda item: item[1].get("accessed", 0),
            )
            for sid, _ in ordered[: len(HLS_SESSIONS) - HLS_MAX]:
                _drop_hls(sid)


def _ensure_hls(root_raw: str, virtual: str) -> dict:
    if not FFMPEG:
        raise ApiError(400, "ffmpeg is not available on this machine")
    if not FFPROBE:
        raise ApiError(400, "ffprobe is not available on this machine")
    _, real, _ = resolve_path(root_raw, virtual)
    if not os.path.isfile(real):
        raise ApiError(400, "not a regular file")
    HLS_DIR.mkdir(parents=True, exist_ok=True)
    _hls_cleanup()
    sid = _hls_sid(real)
    now = time.time()
    with HLS_LOCK:
        session = HLS_SESSIONS.get(sid)
        if session is None:
            duration = _probe_duration(real)
            if not duration:
                raise ApiError(400, "could not read the video duration")
            outdir = HLS_DIR / sid
            outdir.mkdir(parents=True, exist_ok=True)
            session = {
                "dir": outdir,
                "path": real,
                "duration": duration,
                "segment": HLS_SEGMENT_SECONDS,
                "created": now,
                "accessed": now,
                "locks": {},
            }
            HLS_SESSIONS[sid] = session
        session["accessed"] = now
    return {
        "sid": sid,
        "playlist": f"hls/{sid}/index.m3u8",
        "duration": session["duration"],
        "segment": session["segment"],
    }


def _segment_index(name: str) -> Optional[int]:
    match = re.fullmatch(r"seg(\d{5})\.ts", name)
    return int(match.group(1)) if match else None


def _generate_segment(session: dict, index: int) -> bool:
    out = session["dir"] / f"seg{index:05d}.ts"
    if out.is_file() and out.stat().st_size > 0:
        return True
    with HLS_LOCK:
        lock = session["locks"].setdefault(index, threading.Lock())
    with lock:
        if out.is_file() and out.stat().st_size > 0:
            return True
        start = index * session["segment"]
        if start >= session["duration"]:
            return False
        length = min(session["segment"], session["duration"] - start)
        tmp = session["dir"] / f".seg{index:05d}.part"
        with HLS_SEGMENT_SEM:
            try:
                proc = subprocess.run(
                    _hls_segment_args(session["path"], start, length, tmp),
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    stdin=subprocess.DEVNULL,
                    timeout=180,
                    check=False,
                )
            except (OSError, subprocess.TimeoutExpired):
                return False
        if proc.returncode != 0 or not tmp.is_file() or tmp.stat().st_size < 200:
            try:
                tmp.unlink()
            except OSError:
                pass
            return False
        try:
            tmp.replace(out)
        except OSError:
            return False
        return True


def ws_accept(key: str) -> str:
    return base64.b64encode(
        hashlib.sha1((key + WS_GUID).encode()).digest()
    ).decode()


def ws_frame(opcode: int, payload: bytes) -> bytes:
    header = bytearray([0x80 | opcode])
    size = len(payload)
    if size < 126:
        header.append(size)
    elif size < 65536:
        header.append(126)
        header += size.to_bytes(2, "big")
    else:
        header.append(127)
        header += size.to_bytes(8, "big")
    return bytes(header) + payload


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def authorized(self) -> bool:
        if not TOKEN:
            self.send_json(401, {"error": "module token is not configured"})
            return False
        supplied = self.headers.get("X-Orqella-Module-Token") or ""
        if hmac.compare_digest(supplied, TOKEN):
            return True
        self.send_json(401, {"error": "unauthorized"})
        return False

    def send_json(self, status: int, body: dict) -> None:
        payload = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(payload)

    def send_bytes(self, status: int, content_type: str, payload: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(payload)

    def websocket_handshake(self, key: str) -> None:
        self.send_response(101)
        self.send_header("Upgrade", "websocket")
        self.send_header("Connection", "Upgrade")
        self.send_header("Sec-WebSocket-Accept", ws_accept(key))
        self.end_headers()
        self.close_connection = True

    def ws_read(self):
        header = self.rfile.read(2)
        if len(header) < 2:
            return None, None
        first, second = header[0], header[1]
        opcode = first & 0x0F
        masked = bool(second & 0x80)
        length = second & 0x7F
        if length == 126:
            length = int.from_bytes(self.rfile.read(2), "big")
        elif length == 127:
            length = int.from_bytes(self.rfile.read(8), "big")
        if length > MAX_WS_FRAME:
            raise ValueError("websocket frame too large")
        mask = self.rfile.read(4) if masked else b""
        data = self.rfile.read(length)
        if masked and len(mask) == 4:
            data = bytes(byte ^ mask[index % 4] for index, byte in enumerate(data))
        return opcode, data

    def handle_stream_ws(self, parsed) -> None:
        key = self.headers.get("Sec-WebSocket-Key")
        if not key:
            return self.send_json(400, {"error": "websocket handshake required"})
        self.websocket_handshake(key)
        query = parse_qs(parsed.query)
        stop = threading.Event()
        write_lock = threading.Lock()
        process = None

        def send(opcode: int, payload: bytes) -> None:
            with write_lock:
                self.wfile.write(ws_frame(opcode, payload))
                self.wfile.flush()

        def fail(message: str) -> None:
            try:
                send(0x1, json.dumps({"error": message}).encode())
                send(0x8, b"")
            except OSError:
                pass
            stop.set()

        def reader() -> None:
            try:
                while not stop.is_set():
                    opcode, data = self.ws_read()
                    if opcode is None or opcode == 0x8:
                        break
                    if opcode == 0x9:
                        send(0xA, data)
            except (OSError, ValueError):
                pass
            finally:
                stop.set()
                if process is not None and process.poll() is None:
                    try:
                        process.kill()
                    except OSError:
                        pass

        if not FFMPEG:
            return fail("ffmpeg is not available on this machine")
        root = (query.get("root") or [""])[0]
        virtual = (query.get("path") or [""])[0]
        try:
            _, real, _ = resolve_path(root, virtual)
        except ApiError as error:
            return fail(error.message)
        if not os.path.isfile(real):
            return fail("not a regular file")
        try:
            start = max(0.0, float((query.get("start") or ["0"])[0] or 0))
        except ValueError:
            start = 0.0
        if not TRANSCODE_SEM.acquire(blocking=False):
            return fail("too many active video streams")
        try:
            process = subprocess.Popen(
                _ffmpeg_stream_args(os.path.realpath(real), start),
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                stdin=subprocess.DEVNULL,
            )
            threading.Thread(target=reader, daemon=True).start()
            assert process.stdout is not None
            sent = 0
            while not stop.is_set():
                chunk = process.stdout.read(64 * 1024)
                if not chunk:
                    break
                send(0x2, chunk)
                sent += len(chunk)
            process.wait()
            if sent == 0 and not stop.is_set():
                fail("ffmpeg produced no video data")
        except (OSError, BrokenPipeError):
            pass
        finally:
            stop.set()
            if process is not None and process.poll() is None:
                try:
                    process.kill()
                except OSError:
                    pass
            TRANSCODE_SEM.release()
            try:
                send(0x8, b"")
            except OSError:
                pass

    def do_HEAD(self) -> None:
        if not self.authorized():
            return
        parsed = urlparse(self.path)
        try:
            if parsed.path == "/download":
                return self.download(parsed, head=True)
            if parsed.path == "/health":
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                return
            return self.send_json(404, {"error": "not found"})
        except ApiError as error:
            self.send_response(error.status)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("X-Orqella-Error", safe_header(error.message))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        except Exception as error:  # noqa: BLE001 - API boundary
            self.send_response(500)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("X-Orqella-Error", safe_header(str(error)))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

    def do_GET(self) -> None:
        if not self.authorized():
            return
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        try:
            if parsed.path == "/ws/stream":
                return self.handle_stream_ws(parsed)
            if parsed.path == "/health":
                return self.send_json(200, {"ok": True})
            if parsed.path == "/api/status":
                return self.send_json(200, status_payload())
            if parsed.path == "/api/roots":
                return self.send_json(200, {"home": HOST_HOME, "roots": standard_roots()})
            if parsed.path == "/api/list":
                root = (query.get("root") or [""])[0]
                virtual = (query.get("path") or ["/"])[0]
                hidden = (query.get("hidden") or ["0"])[0] in ("1", "true", "yes")
                return self.send_json(200, list_directory(root, virtual, hidden))
            if parsed.path == "/api/preview":
                root = (query.get("root") or [""])[0]
                virtual = (query.get("path") or [""])[0]
                return self.send_json(200, preview_payload(root, virtual))
            if parsed.path == "/api/thumb":
                root = (query.get("root") or [""])[0]
                virtual = (query.get("path") or [""])[0]
                data, content_type = thumbnail_payload(root, virtual)
                return self.send_bytes(200, content_type, data)
            if parsed.path == "/api/hls":
                root = (query.get("root") or [""])[0]
                virtual = (query.get("path") or [""])[0]
                return self.send_json(200, _ensure_hls(root, virtual))
            if parsed.path.startswith("/hls/"):
                return self.serve_hls(parsed.path)
            if parsed.path == "/download":
                return self.download(parsed)
            return self.send_json(404, {"error": "not found"})
        except ApiError as error:
            return self.send_json(error.status, {"error": error.message})
        except Exception as error:  # noqa: BLE001 - API boundary
            return self.send_json(500, {"error": str(error)})

    def serve_hls(self, path: str) -> None:
        match = re.fullmatch(r"/hls/([a-f0-9]{16})/(index\.m3u8|seg(\d{5})\.ts)", path)
        if not match:
            return self.send_json(404, {"error": "not found"})
        sid = match.group(1)
        name = match.group(2)
        with HLS_LOCK:
            session = HLS_SESSIONS.get(sid)
            if session:
                session["accessed"] = time.time()
        if not session:
            return self.send_json(404, {"error": "stream session expired"})
        if name == "index.m3u8":
            return self.send_bytes(
                200,
                "application/vnd.apple.mpegurl",
                _vod_playlist(session).encode("utf-8"),
            )
        index = int(match.group(3))
        if not _generate_segment(session, index):
            return self.send_json(404, {"error": "segment not available"})
        try:
            data = (session["dir"] / name).read_bytes()
        except OSError:
            return self.send_json(404, {"error": "segment not available"})
        return self.send_bytes(200, "video/mp2t", data)

    def download(self, parsed, head: bool = False) -> None:
        query = parse_qs(parsed.query)
        root = (query.get("root") or [""])[0]
        paths = query.get("path") or []
        archive = (query.get("archive") or ["0"])[0] in ("1", "true", "yes")
        if archive:
            entries, _ = collect_archive(root, paths)
            filename = (query.get("name") or ["files.zip"])[0]
            if head:
                self.send_response(200)
                self.send_header("Content-Type", "application/zip")
                self.send_header(
                    "Content-Disposition", f'attachment; filename="{safe_header(filename)}"'
                )
                self.send_header("Cache-Control", "private, no-store")
                self.send_header("Connection", "close")
                self.end_headers()
                self.close_connection = True
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/zip")
            self.send_header(
                "Content-Disposition", f'attachment; filename="{safe_header(filename)}"'
            )
            self.send_header("Cache-Control", "private, no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            sink = ZipSink(self.wfile)
            with zipfile.ZipFile(sink, "w", zipfile.ZIP_STORED, allowZip64=True) as archive_file:
                for path, arcname, is_dir in entries:
                    if is_dir:
                        info = zipfile.ZipInfo(arcname.rstrip("/") + "/")
                        info.external_attr = (0o40755 & 0xFFFF) << 16
                        archive_file.writestr(info, b"")
                    else:
                        archive_file.write(path, arcname.replace(os.sep, "/"))
            return
        if len(paths) != 1:
            raise ApiError(400, "select one file, or enable archive mode")
        _, real, _ = resolve_path(root, paths[0])
        if not os.path.isfile(real):
            raise ApiError(400, "not a regular file")
        size = os.path.getsize(real)
        content_type = mimetypes.guess_type(real)[0] or "application/octet-stream"
        start, end, partial = 0, max(0, size - 1), False
        range_header = self.headers.get("Range") or ""
        if range_header:
            try:
                start, end, partial = parse_range(range_header, size)
            except ApiError:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
        length = 0 if size == 0 else end - start + 1
        status = 206 if partial else 200
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        if partial:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        if head:
            return
        if size == 0:
            return
        with open(real, "rb") as file:
            file.seek(start)
            remaining = length
            while remaining > 0:
                chunk = file.read(min(CHUNK, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)


def safe_header(value: str) -> str:
    return "".join(
        character
        for character in value
        if character.isascii() and character.isprintable() and character not in '"\\'
    )[:180] or "download"


class ZipSink:
    def __init__(self, writer):
        self.writer = writer
        self.position = 0

    def write(self, data) -> int:
        if isinstance(data, memoryview):
            data = data.tobytes()
        self.writer.write(data)
        self.position += len(data)
        return len(data)

    def flush(self) -> None:
        self.writer.flush()

    def tell(self) -> int:
        return self.position

    def seekable(self) -> bool:
        return False


def status_payload() -> dict:
    return {
        "ok": True,
        "version": VERSION,
        "platform": PLATFORM,
        "home": HOST_HOME,
        "read_only": True,
        "follow_symlinks": FOLLOW_SYMLINKS,
        "allow_protected": ALLOW_PROTECTED,
        "ffmpeg": bool(FFMPEG),
        "ffprobe": bool(FFPROBE),
        "hls": bool(FFMPEG and FFPROBE),
        "roots": standard_roots(),
    }


def main() -> None:
    port_text = os.environ.get("ORQELLA_MODULE_PORT")
    if not port_text:
        print("ORQELLA_MODULE_PORT is not set", file=sys.stderr)
        raise SystemExit(2)
    if not TOKEN:
        print("ORQELLA_MODULE_TOKEN is not set", file=sys.stderr)
        raise SystemExit(2)
    HLS_DIR.mkdir(parents=True, exist_ok=True)
    if HLS_DIR.is_dir():
        for child in HLS_DIR.iterdir():
            shutil.rmtree(child, ignore_errors=True)
    THUMB_DIR.mkdir(parents=True, exist_ok=True)
    _thumb_maybe_cleanup(force=True)
    server = ThreadingHTTPServer(("127.0.0.1", int(port_text)), Handler)
    server.daemon_threads = True
    print(f"files sidecar listening on 127.0.0.1:{port_text}", file=sys.stderr, flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
