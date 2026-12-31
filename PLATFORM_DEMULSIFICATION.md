# Platform demulsification — Files

Branch: `platform-demulsification` · PR target: `main`

[Shared tracker](https://github.com/orqella/orqella/blob/platform-demulsification/docs/platform-demulsification/README.md) ·
[Full plan](https://github.com/orqella/orqella/blob/platform-demulsification/docs/platform-demulsification/PLAN.md)

This is the long-running research, prototyping, development, integration and
completion branch for this repository. Status: implementation in progress.

## Responsibilities

- P1/P2: serve as a real independent module/navigation continuity fixture.
- M2/M5: retain browsing location, selection, scroll and supported preview
  state across reconnect; implement versioned checkpoint/restore hooks once
  the shared contract is settled.
- M3: verify downloads, host actions and exact-machine destination handling
  with the independent Surface Host.

Files remains read-only. The presentation prototype's text editor is a
stand-in for draft-bearing modules, not a request to add file writing here.
Keep restoration metadata scoped to the verified principal, hub, installation
and view; do not replay private paths on another target.

## Completion evidence

Test launcher closure, route interruptions, renderer loss, target changes and
unsupported older hosts. Coordinate with Core/Kit/Focus and preserve the
module's existing path-validation and read-only contracts.

## Device-local location recovery

`files.view` now checkpoints the exact root/folder, hidden-file preference,
preview reference and uncertain download state. Recovery reads the same folder
or retains its failure for Retry; it never falls back to a different root.
Reopening the preview is explicit so media/transcoding does not restart during
recovery. Download intent is checkpointed before the request, never replayed.
“I've checked Downloads” acknowledges uncertainty without starting a transfer.

Validation passed: 13 backend tests, 13 JS unit tests, 3 Chromium UI journeys,
module validation and the production bundle build. A packaged-Kit/real-daemon
journey verifies exact folder/preview restoration after an interrupted download,
with one download request total across reload. Core's Surface Host now correctly
uses full-session context rather than the restricted standalone-icon marker.

Selection and virtual-list/grid position are now checkpointed with the view
mode. Restoration waits for the virtual list, filters selection against the
verified directory contents, and clears it when changing roots/folders.
Consecutive reloads retain selection/scroll without opening a preview or
starting a transfer. Missing selected files are not replaced with namesakes.

Follow-up validation: production bundle and module check passed; 13 backend
and 13 JS unit tests passed. Four UI journeys passed, including selection,
scroll and cross-root clearing; the separate real-daemon recovery/no-replay
journey also passed. Native ownership, durable scoped renewal and
physical-device acceptance remain open.
