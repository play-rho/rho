# demo/ — the host-harness integrations

One `demo/`, three subdirectories. Every entry runs rho from inside
another host or a real runtime harness — the integrations that do not
fit the examples tree — and every entry names the test that proves it:

| Entry | Purpose | Run | Pinned by |
| --- | --- | --- | --- |
| `demo/interop/js-caller/` | a rho library called from JavaScript and TypeScript: `rho build --web --dts`, the generated glue, the declarations typing a `@ts-check` caller | `node build.mjs && node caller.mjs` (in the directory) | `tools/jscaller.test.mjs` |
| `demo/interop/canvas-host/` | the host-binding demo: a rho project whose exports draw and filter through the `rho_canvas` host group, loaded by a TypeScript host against the recorded scene — no browser | `node host.ts` (build once with `node build.mjs`) | `tools/canvas-demo.test.mjs` |
| `demo/interop/npm-interop/` | npm in both directions and back again: a rho library packaged with `rho build --lib` and consumed from Node, a rho program calling npm packages through externs, and a rho project consuming a rho source npm package | `third-party/test.mjs` runs the offline leg; the `b32` and `words` consumers run their README commands | `tools/demo.test.mjs` (the offline leg); `b32`/`words` are documented manual proofs |
| `demo/electron/` | the desktop demo: an Electron app embedding the site's browser-safe compiler bundle, programs compiled in the renderer and executed in a Worker with live stdout/stderr and a rendered PPM | `pnpm install && pnpm build && npx electron .` (in the directory) | `pnpm test:electron` (its `--smoke`); the fast suite pins the window's programs and probes in `tools/demo.test.mjs` |

The offline `third-party` leg installs the committed tarball under the
consumer's `node_modules` and runs the real CLI against it — nothing
fetches. The `b32` and `words` consumers install from an npm registry
or a `file:` path, so their proofs stay in their README commands.

`demo/electron` sits directly under `demo/` rather than in an `interop/`
directory: it is one standalone package (its `pnpm-workspace.yaml` keeps
the ~120 MB Electron download out of the workspace graph) whose README
says what it is.

The other places rho programs live are not host integrations: the
showcased programs are `examples/*.rho` with the multi-file ones under
`examples/projects/` (the CSV and rho-source tokenizer tools live there:
`examples/projects/csvjson`, `examples/projects/rholex`), the sized
programs are `showcase/`, and the web playground and the live `/bench`
comparison are site pages (`packages/site`). The repository README
indexes them with one-line proofs and exact commands.

## Notes on the shape of these programs

- A file that is imported cannot define `main` (E0200), so each entry
  point is a root that imports its engine — the same shape any consumer
  of a unit takes.
- Writing goes through the std units' own serializers; the hosts print
  what a unit's `Bytes` answer with `string.fromBytes`. No demo carries
  an escaping or writing rule of its own.
- Tree walks stay worklist-based: rho frames live on the wasm stack and
  a deep recursion traps; document depth is bounded by memory instead.

## Adding a demo

A demo lives here only when it needs a real host or runtime harness —
an Electron runtime, an npm install, a TypeScript host providing host
functions, a generated glue a `tsc` type-checks. Anything a std suite,
an example or an examples/projects project can pin belongs there, not
here. A new demo lands in its own directory with its own README and a
pinned run: the Electron smoke (compile, run, assert the pins, exit 0)
and npm-interop's `third-party/test.mjs` (every run's lines asserted)
are the shapes to copy.
