# Discord Time App

Hammer Overlay turns time phrases into Discord timestamps. The shared React overlay
in `src` runs in a Rust Tauri host in `src-tauri`. The Node sidecar in `api` handles
temporal parsing with routing code in `shared` and a hosted fallback in `convex`.
Both desktop jobs run the offline test suite. Windows also builds the application,
runs Rust and updater checks, and owns the optional live provider evaluations.
Linux tests the actual desktop UI and runtime under WebKitGTK.

Changes to defaults, date interpretation, routing or fallback behavior require temporal
checks. The release workflow and installed Windows smoke evidence are separate.

For eligible PRs, CI sends this base file and changed paths to Luna. Windows owns the
live steps and can only skip when both it and those steps are unnecessary. Linux keeps
the offline suite if Windows skips. Rerun the workflow or use `ci:full` on a new run
to restore all checks.
