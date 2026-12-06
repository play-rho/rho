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
- The repo is **unfrozen** (the 2026-12-01 interpreted ring flight was killed on 2026-12-03). Priority order (refreshed 2026-12-06 after cut 6 slice 1 landed — P8 lever 1's stage 3 landed in session 217 and the P8 seat list is exhausted per phase-perf.md's own row; `W.ulc` cut 3's amd64/linux runner lanes landed in sessions 217–220): `W.ulc` cut 6 slice 2 (the amd64 + arm64 ELF twins of the mailbox/timer kernels — the road gate refuses the anchors today — plus the fly's docker exec legs) → cut 6 slice 3 (the wasm/interp backstop rows, the spec §9 symbol rows riding cut 7's close, the catalog's formal close) → the P8 whole-tree wall's quiet-host re-take → `G6`'s release cut (the tier-2 ring on the wasmtime fast path).
