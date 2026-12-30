<p align="center">
  <a href="https://orqella.io">
    <img src="logo.png" alt="Orqella" width="96">
  </a>
</p>

<h1 align="center">Files</h1>

<p align="center">
  <a href="https://orqella.io">Website</a> ·
  <a href="https://github.com/orqella/orqella#install">Quick start</a> ·
  <a href="https://github.com/orqella/orqella#modules">Modules</a> ·
  <a href="https://github.com/orqella/orqella#desktop-client">Desktop client</a> ·
  <a href="https://orqella.io/docs/">Documentation</a>
</p>

A read-only file browser and downloader for Orqella.

Files lists the selected machine's filesystem, lets you switch roots, search
the current folder, and download a file, a folder, or a multi-file selection.
Folders and multi-selections are streamed as a zip. The module never writes,
renames, or deletes files.

## Switching machines

On hosts supporting module instances, choose a machine beside the root
folder selector to browse it in the same window. Install and authorize Files
on each machine first. Each copy restores its own folder and preferences;
switching never sends the current path, search or selection to the next one.
Files does not request permission to list machines or read remote files.

In Orqella Mobile choose **Add to Home Screen → Choose machines** to use one
icon for several reviewed installations. Choose **Manage** there to change
the set and approve the updated icon. The serving hub must be reachable.
Single-machine icons stay single-machine. Downloads and the native folder
picker are available in the full dashboard.

## Device-local recovery

On a recovery-capable host, Files checkpoints the current folder, hidden-file
preference and preview reference on this device. Reload returns to that exact
folder; an unavailable location offers Retry. **Reopen saved preview** resumes
the preview explicitly. Interrupted downloads remain marked unconfirmed until
you check Downloads; restoration never repeats a transfer.

## Requirements

- Orqella with the `downloads` host permission and `download.prepare` (the
  module declares it; the daemon must implement it). This landed after 0.9.5;
  a daemon that does not know `downloads` rejects the module at install time.
- Python 3.9+ on the machine running the module. The sidecar is standard
  library only.
- **ffmpeg and ffprobe on `PATH`** for transcoded HLS/MSE playback. Without
  them, the viewer falls back to direct playback for browser-compatible files.
  All video playback is transcoded to H.264/AAC; MKV, x265, AVI, AC3, DTS, and
  similar inputs play through the pipeline. If the service PATH does not
  include them, set **Settings → Modules → Files → ffmpeg binary** and
  **ffprobe binary** to absolute paths.
- The `backend` permission and the unsandboxed-sidecar acknowledgement. A file
  browser needs to read the user's real home and mounted volumes; the sidecar
  runs as the logged-in user, like the other first-party modules.

## Install

Open **Settings → General → Install module** and select **Files**. The curated
index pins the exact signed release commit.

For local development:

```bash
orqella module dev ./files
```

A direct git install verifies the publisher signature. Trust the Orqella
publisher first:

```bash
orqella module trust 7e96fd727aee79537a879ce702242d9e09b995509a2c5dbbf45d24fd9f46687d --label Orqella
orqella module install https://github.com/orqella/files
```

Open Settings → Modules → Files and grant `backend`, `downloads`, `storage`,
`fs.pick`, and `node.metrics`. `backend` and `downloads` are sensitive and start
pending.

## Use

- **Root** switches between Home, standard user folders, mounted volumes, and
  any folder added with **Options → Choose folder**. The root selector sits in
  the file-browser toolbar beside **Actions** and **Options**; **Refresh** is at
  the end of the same bar.
- **Options → Show hidden files** shows dotfiles. Protected paths (Orqella
  config/data, `.ssh`, `.gnupg`, Keychains, and similar credential stores) stay
  hidden unless `allow_protected` is enabled in the module settings.
- List and grid views show best-effort thumbnails for images and videos. Rows
  keep their file icon until a thumbnail arrives, and only entries near the
  viewport are requested, so a large folder does not block the browser.
  Thumbnail work starts after the first listing paints; video frames are
  extracted one at a time. Videos and formats the browser cannot decode need
  `ffmpeg`; without it, web-safe images are shown directly and other formats
  keep their icon. Thumbnails are cached in `data/thumbs/` with a bounded size
  and age, and the page drops its thumbnail URLs when you leave the folder.
- Folders are capped at 5,000 entries. The sidecar stops reading a folder once
  the cap is reached instead of stat-ing every file, so opening directories
  with tens of thousands of samples, screenshots, or media files stays
  responsive and shows the truncation notice.
- If a folder or root cannot be listed, Files keeps the last successful
  directory on screen and shows a retry/dismiss notice. A saved location that
  no longer works falls back to the root on startup.
- **Download** on a single file saves it with native browser progress.
  A folder or multi-selection downloads as a zip when archive downloads are
  enabled. In the Orqella mobile apps the prepared URL goes to the native
  downloader: Android saves under `Downloads/Orqella` with a system progress
  notification, and iOS opens the system share sheet so the file can be saved
  to Files or opened in another app.
- Tapping a file on mobile or double-clicking it on desktop opens the viewer:
  images display, video and audio stream with controls, and text shows inline.
  When an image is open, **←/→** on a keyboard or a horizontal swipe on a touch
  screen moves to the previous/next image in the folder, wrapping at the ends.
  The viewer shows previous/next buttons and an image position count when the
  folder contains more than one image.
  Markdown files render CommonMark/GFM — headings, lists, tables, task
  lists, quotes, code blocks, and safe links — with `react-markdown` and
  `remark-gfm`. Code text files are syntax-highlighted with
  `highlight.js`’s common bundle (about 35 languages); Markdown code fences
  use the same highlighter. Files with unknown extensions or MIME types are
  probed as text; only files whose bytes look binary show the “no inline
  preview” message.
  Use the viewer's **Download** button, or long-press / right-click the file
  and choose **Download**. The same menu has **Copy path**, which copies the
  absolute path; a multi-file selection copies one path per line.
- Video is transcoded with **ffmpeg** and streamed without buffering the whole
  file:
  - **Safari / iOS:** a VOD HLS playlist with on-demand 4-second segments,
    served through the daemon’s `media.capability` route. Native playback gives
    real duration, scrubbing, and instant start.
  - **Chrome / Firefox / Edge:** fragmented MP4 over the module WebSocket,
    fed into Media Source Extensions.
  - **Desktop app:** WebKitGTK rejects MediaSource blob URLs in the desktop
    gateway's opaque sandboxed module frame, so the viewer skips MSE and
    streams the original file directly with range requests.
  - **No ffmpeg:** the original file is streamed directly when the browser can
    play it. Otherwise the viewer shows a clear error with Download.
- The module does not pre-transcode whole videos. HLS segments are generated
  on demand and cached under `data/hls/` with a bounded three-hour LRU. The
  MSE path streams as it transcodes.
- Audio and images use the same-origin media route directly; text uses the
  sidecar preview endpoint.
- On an isolated module origin (the Link browser client) images and text fall
  back to in-page previews. Video uses the WebSocket/MSE path; remote machines
  work when both the hub and peer have the node-scoped media capability.
- In the viewer, the fullscreen control uses the desktop shell’s native
  window fullscreen, or the native video player on mobile.
- Double-clicking a folder opens it.

Root choices and the last path are stored per machine through the module
`storage` API. They are not written into the module config.

## Build the UI

`ui/app.js` is a committed esbuild bundle. To rebuild it:

```bash
cd files
npm install
npm run build
```

The source is `ui/src/main.jsx`; the UI uses
[chonky2](https://www.npmjs.com/package/chonky2) (MIT) and React 19.

## Test

```bash
python3 -m unittest discover -s tests -v
orqella module check .
```

## Architecture

- `backend/server.py` is a loopback-only, module-token-authenticated HTTP
  server. It exposes `/api/roots`, `/api/list`, `/api/thumb`, and `/download`.
  It follows `ORQELLA_HOST_HOME` because a sidecar's `HOME` is its module data
  directory. `/api/thumb` generates a 256 px JPEG with ffmpeg and keeps a
  bounded recent-file cache under `data/thumbs/`; every path goes through
  `resolve_path`. Listings stop at the 5,000-entry cap before stat-ing the rest
  of a directory, and the protected-path check avoids a `realpath` per entry.
- `ui/src/main.jsx` renders chonky2 and calls `/api/list` through
  `backend.request`. Downloads go through `download.prepare`; the daemon
  streams the sidecar response and the shell starts the save. Thumbnails go
  through the daemon's same-origin `media.capability` route so the page never
  handles the sidecar token.
- Roots are an application boundary, not a privilege boundary. Every path is
  resolved with `realpath` and checked against the root, and symlinks are
  disabled by default.

## Limitations

- Large downloads are limited by the viewing client. The desktop app and a
  desktop browser stream normally; the Link browser client buffers app and API
  responses, so very large downloads should use a native client.
- Saving files in the iOS and Android apps requires a shell with the native
  download bridge. Current apps save through the platform downloader; older
  shells keep the dashboard intact and show a clear message instead of
  navigating to the file.
- The module is read-only by design. Uploads, rename, and delete are future
  work and need their own permission and sidecar policy.

## License

MIT.
