# AGENTS

## What this is

An Orqella module. `module.toml` is the contract; `ui/` is a static bundle
served in the module iframe; `backend/server.py` is the sidecar. The UI is
plain HTML plus a committed esbuild bundle, not a dev server.

## Rules

- Keep the sidecar standard-library only. Do not add Python dependencies.
  ffmpeg and ffprobe are external binaries invoked with argument lists, never a
  shell.
- Keep `ui/app.js` in sync with `ui/src/main.jsx`. Run `npm run build` after UI
  edits and commit the bundle.
- The module is read-only. Do not add upload, rename, delete, or write routes
  without a separate permission and security review.
- Every filesystem path must go through `resolve_path`. Never join a client
  path without the root check.
- Transcode paths must also go through `resolve_path`; never pass a client
  string directly to ffmpeg.
- Use `ORQELLA_HOST_HOME` for the real user's home; `HOME` is the module data
  directory.
- HLS session directories live under `data/hls/` and are cleaned up by the
  sidecar. Do not serve arbitrary files from that directory.
- Use Orqella theme tokens in `ui/app.css`; do not hard-code a palette.
- Keep the sidecar HTTP API authenticated with `X-Orqella-Module-Token` and
  bound to `127.0.0.1`.

## Validate

```bash
python3 -m unittest discover -s tests -v
orqella module check .
npm run build
```

The UI needs a daemon with `download.prepare`; on an older daemon the browser
works but downloads fail.
