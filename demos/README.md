# demos/ — every way to see rho run

Each entry below is a runnable demonstration of the toolchain, ordered from
"open a URL" to "run a command". Every one goes through the real compiler —
no hand-written output anywhere.

| Demo | Path | What it proves | Run it |
| --- | --- | --- | --- |
| Web playground | [packages/site](../packages/site) (the `/playground` route) | the full browser story: the same compiler compiled for the web, the language server's analysis behind the editor, programs executed in a Worker with a 5 s stop limit | deployed: [play-rho.github.io/rho/playground](https://play-rho.github.io/rho/playground/) — from a checkout: `pnpm build && pnpm --filter @play-rho/site preview`, then open `http://127.0.0.1:4173/playground/` |
| Live benchmark | [packages/site](../packages/site) (the `/bench` route) | the kernel suite (mandel, fir, luma, fnv — rho vs Rust vs JavaScript) compiled and timed live in your browser, next to the recorded lab numbers | same preview command as above, then open `http://127.0.0.1:4173/bench/`; the committed lab record comes from `pnpm bench` |
| Examples gallery | [examples/](../examples/) (the `/examples` route on the site) | the language's features as showcased programs, every one compiled and run by `tools/examples.test.mjs` with its `// expect:` / `// expect-print:` pins | `rho run examples/01-fibonacci.rho` — or the gallery page: `pnpm build && pnpm --filter @play-rho/site preview`, then `http://127.0.0.1:4173/examples/` |
| Desktop app | [demos/electron/](electron/) | rho running as a native desktop program: one Electron window embedding the site's browser-safe compiler bundle, programs compiled in the renderer and executed in a Worker with stdout/stderr streaming into panes, a PPM stdout rendered as a picture, Run/Stop with the same 5 s limit | `cd demos/electron && pnpm install && pnpm build && npx electron .` — pinned headless proof: `npx electron . --smoke` (exit 0, screenshot refreshed) |
| npm interop | [demos/npm-interop/](npm-interop/) | npm, both directions and back again: a rho library (`rho build --lib`, base32 + Crockford) packaged and consumed by a plain Node project through a `file:` install, a rho program calling real npm packages (`pluralize`, `leven`) through its externs and the generated glue, and a rho project consuming a rho SOURCE npm package through `[dependencies] { npm = ... }` — with the missing-install refusal pinned | `cd demos/npm-interop/b32 && node build.mjs && cd ../b32-consumer && npm install && node main.mjs`; same shape under `words/`; `node demos/npm-interop/third-party/test.mjs` runs the third leg — every run's lines are asserted |

## The two faces of "demo" in this repository

- `demo/` (singular) — command-line **tools written in rho**, verified by the
  test suite; see [demo/README.md](../demo/README.md).
- `demos/` (this directory) — **demonstrations of the toolchain itself**,
  where the point is the pipeline (compiler + runner + host), not any one
  program.

## Adding a demo

A demo lives in its own directory with its own README, its own `package.json`
and — unless it must share the workspace's dependency graph — its own
`pnpm-workspace.yaml` (see `demos/electron/pnpm-workspace.yaml` for why and
how). It must not be added to `pnpm-workspace.yaml`'s packages list, so the
workspace build stays what it is today. Prove it works with a pinned run:
the Electron demo's `--smoke` (compile, run, assert the `// expect:` pins,
exit 0) is the shape to copy.
