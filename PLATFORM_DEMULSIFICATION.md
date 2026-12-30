# Platform demulsification — Files

Branch: `platform-demulsification` · PR target: `main`

[Shared tracker](https://github.com/orqella/orqella/blob/platform-demulsification/docs/platform-demulsification/README.md) ·
[Full plan](https://github.com/orqella/orqella/blob/platform-demulsification/docs/platform-demulsification/PLAN.md)

This is the long-running research, prototyping, development, integration and
completion branch for this repository. Status: prepared; awaiting the owner's
implementation `/goal`.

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
