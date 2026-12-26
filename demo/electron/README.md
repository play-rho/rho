# The rho desktop demo (Electron)

A minimal but real Electron app that embeds the rho compiler and RUNS rho
programs natively on the desktop — no HTTP server, no Node APIs in the
renderer, the same browser-safe compiler bundle the website ships
(`@play-rho/compiler`, free of `fs`/`path`/`child_process`).

![the demo window](screenshot.png)

## What the window does

- **Left**: a plain monospace textarea (no editor framework) holding one of
  the four built-in demo programs; every keystroke type-checks the program
  against the real std units, served live from the repository's canonical
  trees, with diagnostics listed above the output panes.
- **Right**: Run and Stop buttons, a status line, and the output panes.
  The program compiles in the renderer and executes in a module Worker;
  stdout and stderr STREAM into their panes per `fd_write` chunk as the
  program writes (the website collects one string at the end — the desktop
  can afford live). Stop terminates the Worker at the 5 s limit, the same
  law the site's runner applies: a wasm call cannot be interrupted, only the
  thread carrying it killed.
- **Picture**: a program whose stdout starts with a PPM (P6) or PGM (P5)
  header renders as a canvas picture beside the panes — the same media
  detection law the playground applies (byte-per-character reconstruction
  included), so `picture-ppm.rho`'s stdout becomes a raster.

The four built-ins, runnable showcase programs whose results the smoke pins
in code (`renderer/app.ts`'s `DEMOS` — program comments carry prose only):

| Demo | What it exercises | Pinned result |
| --- | --- | --- |
| `fibonacci` | recursion, `if` as an expression | `main() -> 55` |
| `word frequency` | traits, `Map`, sorted ranking | `#1 the × 4`, `#2 fox × 2`, `#3 quick × 1` |
| `simd lanes` | four f32 lanes in one v128, the lane-typed families | `main() -> 90` (disabled with a note when the engine lacks v128) |
| `picture ppm` | binary stdout as Latin-1 chars, std/image | `main() -> 203`, an 8×8 PPM rendered to the pane |

## Run it

From a checkout of the repository, with the workspace built once (`pnpm build`
at the repo root — the demo bundles the compiler from its built output):

```sh
cd demo/electron
pnpm install         # standalone: see pnpm-workspace.yaml for why
pnpm build           # esbuild: vendor/compiler.js + renderer bundles
npx electron .       # the window, interactive
```

The pinned headless proof — compiles and runs every built-in and every
new-surface probe through the same path the Run button uses, asserts each
demo's pinned result and stdout lines (from `DEMOS` in the renderer's code),
checks 0 leaked objects, requires each probe's exit status 0 and compares its
stdout BYTE FOR BYTE against the CLI answer captured beside it, screenshots
the window, and exits 0 only when everything pinned:

```sh
npx electron . --smoke
```

The same proof as a repeatable leg, from the repository root:

```sh
pnpm test:electron
```

`demo/electron/test/smoke.mjs` (the file that script runs) launches a REAL
Electron — the binary from this package's own `electron` devDependency, or
the one `RHO_ELECTRON` names — rebuilds the three bundles, runs
`electron . --smoke` with a throwaway user-data dir, and holds the run to
its verdict: exit 0, the `ALL PINS OK` line, an `ok` verdict per demo and
probe, the picture canvas's center pixel present and not transparent black
(the in-app harness reads it back through `getImageData`), and a non-empty
screenshot. The environment skip law is the browser legs': no Electron
binary (the leg tries Electron's own `install.js` restore from the local
download cache first), or an Electron that cannot launch here (no smoke
output at all — the harness prints `smoke:` lines whenever the window came
up, so silence means the window never existed), and the leg says so by name
and exits 0. A harness-reported pin failure is never a skip. The child is
killed on every path; nothing is left running.

The probes are the new-surface half of that proof: each `probes/<name>.rho`
exercises one piece of the current language (Bytes equality and the `<`
ordering, field-path slice views with the builtin region `==`, iter.lazy's
fused terminals, method sugar over a generic call's result), and each
`probes/<name>.rho.stdout` holds the byte-exact stdout `rho run` printed for
the same source — refresh a reference by running the CLI on the probe file
with stdout redirected.

## How it is put together

```
src/main.mjs            Electron main: the rho-demo:// protocol (a privileged
                        standard scheme served straight from this directory —
                        no server; one synthetic route serves the canonical
                        library trees read live from the repo), one window,
                        the --smoke driver
src/compiler-entry.ts   the compiler surface the demo uses; esbuild bundles it
                        to vendor/compiler.js (types hand-declared in
                        vendor/compiler.d.ts against the compiler's own)
renderer/app.ts         the window: demo picker, editor, panes, picture
                        detection (pg-media.ts's image law ported), the
                        smoke harness
renderer/run-worker.ts  the run Worker: instantiateRho + live fd_write
                        streaming + the checked-trap decoder the playground
                        core carries
renderer/index.html, renderer/app.css     the shell the bundles load into
programs/*.rho          the built-in programs (showcase programs; the smoke pins
                        their results in code)
probes/*.rho            the new-surface probes, run and byte-compared by the smoke
probes/*.stdout         each probe's byte-exact CLI answer, captured from `rho run`
```

The std layer is not a copy. At first request the main process reads the
repository's own trees live — `packages/std/src` for the toolchain's units
(the std tree's own `tests/` drivers excluded) and `packages/rho-libs/` for
the @rho-libs packages — and serves them as one
`rho-demo://app/std-layer.json` document
over the same origin, each source keyed by the display path the compiler's
candidate law spells (`std/<stem>.rho`, a directory unit's
`std/<dir>/mod.rho`, an @rho-libs unit's `<pkg>/<module>/...`). The
window's resolver answers imports from that layer — a file probe with the
file's source, a directory-entry probe (`x/mod.rho`) with the whole module
tree, the same law the disk hosts spell — so every import of every program
and probe resolves against the units as they stand on disk right now.
There is no vendored subset to refresh and no copy to go stale; the demo
runs from a checkout by design (the compiler bundle is built from the
workspace's `dist`), and the canonical trees are its one library source.

The renderer and the worker share ONE compiler file (`vendor/compiler.js`,
imported by both), mirroring how the site's pages share `assets/compiler.js`.
The page runs under `rho-demo://app/...`, a custom standard scheme with
`supportFetchAPI` — the same-origin trick that lets a module Worker import
the bundle (which `file://` forbids) without any HTTP server. The CSP allows
only same-origin content plus `'wasm-unsafe-eval'`.

## Dependencies

`electron` and `esbuild` as devDependencies — nothing else. The package is
deliberately NOT a member of the repository's pnpm workspace (its
`pnpm-workspace.yaml` stops pnpm from walking up to the repo root), so the
~120 MB Electron download never lands in the toolchain's graph, and the
workspace build/test gates are untouched by this directory.

The workspace compiler is bundled from `packages/compiler/dist` — built once
by `pnpm build` at the repo root, the same prerequisite every tool here has.
