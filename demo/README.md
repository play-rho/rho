# demo/ — the runnable demos, by kind

One `demo/`, subdirectories by kind. Every entry is a runnable
demonstration built from the real toolchain — no hand-written output
anywhere — and every kind has a test or a pinned run proving it:

| Kind | Holds | Verified by |
| --- | --- | --- |
| `demo/tools/` | the verified command-line tools written in rho: stdin→stdout converters over the std units, their in-rho fixture suites, and the shared stdin reader | `tools/demo.test.mjs`, `tools/csvjson.test.mjs`, `tools/initool.test.mjs`, `tools/rholex.test.mjs` |
| `demo/std/` | the std-exercise drivers: one self-contained law demo per std unit with no other demo presence | `tools/demo.test.mjs` |
| `demo/interop/` | running rho from another runtime: a rho library called from JavaScript and TypeScript (`js-caller`), and npm in both directions (`npm-interop`) | `tools/jscaller.test.mjs`, `demo/interop/npm-interop/third-party/test.mjs` |
| `demo/electron/` | the desktop demo: one Electron app embedding the site's browser-safe compiler bundle, programs compiled in the renderer and executed in a Worker | its pinned headless proof: `cd demo/electron && pnpm install && pnpm build && npx electron . --smoke` (exit 0, screenshot refreshed) |

`demo/electron` sits directly under `demo/` rather than in a kind
directory: it is one project whose README says what it is, and its
bundle scripts anchor on the two-level path (`../../node_modules`,
`../../../packages/compiler/dist`).

The other ways to see rho run — the web playground, the live `/bench`
comparison and the examples gallery — are not demos of programs and live
elsewhere (`packages/site`, `examples/`); the repository README indexes
them with one-line proofs and exact commands.

## The tools (`demo/tools/`)

Each tool directory is a verified stdin→stdout tool: the engineering
lives in the standard-library units under `std/`, and the tool roots
give those units a `main`, wire them to stdin/stdout and carry the
showcase fixtures. `pnpm test` compiles and runs every program here
through the real toolchain, judges each `*.test.rho` fixture suite by
its run's exit status (the suite asserts its own expectations in code,
through std/test), fuzzes std/json's number law bit-for-bit
against Node over 235 cases, and times the parse microbench. The JSON
tool's directory (`demo/tools/json/`) also carries its measurement
companions `bench-json.rho` (a ~55 KB parse + depth microbench) and
`bench-build.rho` (the build-only baseline for subtracting build cost
from the bench), timed by `tools/demo.test.mjs`'s measurement section.

Every command below needs the `rho` CLI built from this repository —
`pnpm build` at the root writes `packages/cli/dist/cli.js` — and runs
from this repository's root: invoke it as
`node packages/cli/dist/cli.js …`, or put that file on your `PATH` as
`rho` to spell the commands as they stand. (`@play-rho/cli` is the
package's npm name; it is not published yet, so `npm install` and
`npx rho` do not serve this toolchain — the registry's `rho` package is
an unrelated project.)

| Tool | Does | Engine |
| --- | --- | --- |
| `demo/tools/json/main.rho` | the JSON showcase: canonical round-trip, depth, positioned errors | `std/json.rho` |
| `demo/tools/csvjson/main.rho` | CSV on stdin → one JSON document on stdout | `std/csv.rho` (parser + writer) |
| `demo/tools/initool/main.rho` | INI on stdin → JSON; `wmain.rho` is the INI→INI writer | `std/ini.rho` (parser + both writers) |
| `demo/tools/rholex/main.rho` | rho source on stdin → one token per line | `demo/tools/rholex/rholex.rho`, token lines serialized by `std/json.rho` |
| `demo/tools/json/bench-json.rho` | measurement: builds a ~55 KB document, parses + depths it 10× | `std/json.rho` |
| `demo/tools/json/bench-build.rho` | build-only baseline for subtracting from the bench | `std/json.rho` |

```sh
rho run demo/tools/json/main.rho    # the JSON showcase
rho test demo/tools                 # every fixture suite under demo/tools/
rho run demo/tools/csvjson/main.rho < table.csv
rho run demo/tools/json/bench-json.rho  # prints the document size; time the run itself
```

The three stdin→stdout tools share one reader helper,
`demo/tools/shared/srcin.rho`: `readAllLines()` pulls stdin to end of
input with blank lines preserved (disambiguating `readLine`'s
blank-line-vs-EOF protocol by look-ahead), and `buildSrc` rebuilds a
single byte image from those lines — each line's `intoBytes()`, the
byte-level form the std parsers scan — alongside the per-line strings
and `chars()` snapshots the token printer slices lexemes out of.

## The std-exercise drivers (`demo/std/`)

One directory per unit: `base64`, `checked`, `deque`, `inflate`,
`parse`, `time`, `wav`. Each `demo/std/<unit>/main.rho` is a
self-contained root that prints its unit's headline laws — the exit
status judges (0), and `tools/demo.test.mjs` pins the printed lines in
code (the same law it applies to the JSON showcase), so the units a
visitor could otherwise not see running anywhere have a runnable home.

## The interop demos (`demo/interop/`)

- `demo/interop/js-caller/` — a rho library called from JavaScript:
  build once with `rho build --web --dts`, then `caller.mjs` calls the
  wasm exports; the generated declarations type a TypeScript caller
  (`tsc -p .`), verified by `tools/jscaller.test.mjs`. Its README
  carries the installed-user story.
- `demo/interop/canvas-host/` — the host-binding demo: a rho project
  whose exports draw and filter through the `rho_canvas` host group
  std/canvas wraps, loaded by a TypeScript host (`node host.ts`) that
  pins the whole canvas-filter scenario against the recorded scene in
  `recorded/scene.json` — render, ImageData round trip, box blur,
  `[web.views]` zero-copy results with the `release`/`liveObjects`
  lifetime law — no browser, no live canvas anywhere; the recording's
  generator doubles as its drift guard (`node record.mjs`), verified by
  `tools/canvas-demo.test.mjs`. Its README carries the installed-user
  story.
- `demo/interop/npm-interop/` — npm, both directions and back again: a
  rho library (`rho build --lib`, base32 + Crockford) packaged and
  consumed by a plain Node project through a `file:` install, a rho
  program calling real npm packages (`pluralize`, `leven`) through its
  externs, and a rho project consuming a rho SOURCE npm package through
  `[dependencies] { npm = ... }` — with the missing-install refusal
  pinned by `third-party/test.mjs`, which runs against the committed
  tarball in `third-party/tarballs/`.

## The desktop demo (`demo/electron/`)

A minimal Electron app: an editor with debounced type-checking against
the real std units, Run/Stop with the site's 5 s worker limit,
stdout/stderr streaming into panes, and PPM stdout rendered as a
picture. Four built-in programs ride in its `programs/` directory
(app-local, served beside the app over its `rho-demo://` origin) —
showcase programs in the examples' shapes, kept current with the
language, their results pinned by the smoke. See
`demo/electron/README.md`.

## Where the laws live

The parsing, writing and serialization laws are documented where the
code is:

- `std/json.rho` — the JSON value tree, the number law (exact i64,
  nearest-f64 otherwise, infinities and negative zero), the canonical
  serializer, structural equality, positioned errors, and the access
  API (`at`, `memberAt`, `findMember`, `asInt`, `asFloat`, ...).
- `std/csv.rho` — the RFC 4180-shaped grammar, its strictness past the
  RFC's silences, the byte-range plan that keeps fields zero-copy, and
  the JSON writer `csvjson` prints through.
- `std/ini.rho` — the line grammar, quoting forms, merge-on-reopen and
  the last-value-wins key law, plus the JSON and normalized-INI
  writers `initool` prints through.
- `std/bigint.rho` — the 30-bit-limb exact decimal engine that
  std/json's number parsing and std/fmt's fixed-point formatting
  share.

## Notes on the shape of these programs

- A file that is imported cannot define `main` (E0210), so each tool's
  entry point is a root that imports its engine — the same shape any
  consumer of the units takes.
- Writing goes through the std units' own serializers
  (`json.serialize`, `csv.writeJson`, `ini.writeJson`,
  `ini.writeIni`); the roots convert the serializers' `Bytes` to a
  `string` with `string.from_bytes` and print. No tool carries an
  escaping or writing rule of its own — what the fixtures pin is the
  std units' bytes.
- Tree walks stay worklist-based: rho frames live on the wasm stack and
  a deep recursion traps; document depth is bounded by memory instead.

## Adding a demo

A demo lives in the kind directory that says what it is, in its own
directory with its own README and — unless it must share the
workspace's dependency graph — its own `pnpm-workspace.yaml` (see
`demo/electron/pnpm-workspace.yaml` for why and how). It must not be
added to the root `pnpm-workspace.yaml`'s packages list, so the
workspace build stays what it is today. Prove it works with a pinned
run: the Electron demo's `--smoke` (compile, run, assert the pins,
exit 0) and npm-interop's `third-party/test.mjs` (every run's lines
asserted) are the shapes to copy.

## Historical note

The engines under `demo/tools/` predate the standard library:
`demo/json.rho`, `demo/csvjson/csv.rho` and `demo/initool/ini.rho` were
the original hand-rolled parsers, pinned by these fixtures. They were
promoted into `std/` unchanged in law, and the tool roots were
rewritten on top of them — which is itself the test that the units
kept their behavior.
