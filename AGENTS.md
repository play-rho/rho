# rho — Agent & Session Rules

## Execution Runtime Policy (Standing)

1. **C interpreter (`boot/src/interp*.c`) is correctness-only.** Do not delete it, do not spend effort optimizing its throughput, and do not run heavy workloads (self-hosting builds, `native_ring.sh` / `ring.sh` leg 2, native smokes, or heavy compiler batteries) through `./build/rho run`. Use it only for `--selftest`, small targeted cases, and interpreter-specific pins (exact instruction `// fuel:`, deterministic fake clock/rand).
2. **Default runner: `wasmtime` now, swap cleanly to `native` later.** Route tests, heavy compiler batteries, and self-compiler workloads (`rho-self`, `boot/src/driver.c --target`, `native_ring.sh` / `ring.sh`) through `wasmtime` (`wasmtime 40.0.0` is installed at `/opt/homebrew/bin/wasmtime`, ~30x faster than the C interpreter). Keep the runner interface swappable (e.g. `wasmtime | native | interp`) so test and self-host execution can move to `native` once the native backend stabilizes.
3. **No multi-hour background flights and no sleep-wait loops.** Never launch background commands expected to take >10 minutes, and never run `while kill -0 ...; do sleep ...; done` watchers. Treat any normal build/test command exceeding ~10 minutes as a performance or progress bug to diagnose and fix first.

## Verification & Timeout Discipline

- **Single step** (build, targeted `rho test tests/<area>`, single battery, lint): keep under **60s** to catch infinite loops early.
- **Full regression** (`./build/rho test tests`, `RHO_GATE_TIER=0 ./tools/gate.sh`, `wasmtime` self-compile): allow **5–10 min**; run at milestone boundaries rather than every tiny edit.
- **Release / cross-matrix (`RHO_GATE_TIER=2`, Docker smokes, full rings)**: run explicitly when cutting a release, never as a background blocker during everyday development.
- Prefer `RHO_GATE_ONLY=<legs> ./tools/gate.sh` for fast targeted verification during iteration.

## Repo Conventions

- Default branch is `master`.
- Write all commit messages, code comments, and documentation in English.
- Obey `TODO.md`'s working protocol (2,000-line source/docs size law, docs structural guard `RHO_GATE_ONLY=14 ./tools/gate.sh`, determinism, no skipped tests).
- The repo is **unfrozen** (the 2026-12-01 interpreted ring flight was killed on 2026-12-03). Priority order (refreshed 2026-12-05 after the 2026-12-03 line was fully consumed — `W.runner`/`W.monoclone`/`W.recupdenum` landed, P5 `ckcache` retired on its own measurement, the `C2DBG`/`RHO_CF_DBG` scaffolding left the tree): P8 lever 1 (the RC classes — the store-pair elision and the death-tail fold landed; stage 3 registered: the match scrutinee + the index/slice pair tails) → `W.ulc` cut 3's remainder (the amd64/linux runner lanes) → the P8 whole-tree wall's quiet-host re-take → `G6`'s release cut (the tier-2 ring on the wasmtime fast path).
