# js-caller — a rho library called from JavaScript

`demo/interop/js-caller` is the interop demo: a small multi-file rho project whose
exports a JavaScript caller loads and calls with real values, written the way
an installed user writes it.

The rho side is three files. `src/main.rho` is the entry: its `pub fn`s are
the wasm exports — the scalar/string cells (`distance`, `areaReport`, `pad`)
and the composite value-mapping cells (`scale` takes and returns a `Vec2`
struct, `hueCode` an enum, `ratio` an `Option[string]` — a heap payload, so
the option stays on the boxed layout an export carries; an all-scalar
`Option[i32]` would be an inline enum, a group of scalar words the host ABI
does not move, and exports refuse it — `safeHalf` a `Result[f64, string]`) — and its `main` runs the report a `rho run` shows.
`src/geom.rho` and `src/format.rho` are the units it imports by relative path
(`geom.hypot`, `format.fixed`) — and the formatting rules come from the
toolchain's std: the entry imports `"std/fmt"`, the units import `"std/fmt"`
and `"std/math"`, the same first-class std imports every host registers.

## The installed story

```sh
rho build -o build/app.wasm --web --dts
node caller.mjs
```

with `rho` the workspace-built CLI — `pnpm build` at the repository
root writes `packages/cli/dist/cli.js`; run the two commands through
`node packages/cli/dist/cli.js build …`, or put that file on your
`PATH` as `rho` (`@play-rho/cli`, the package's npm name, is not
published yet).

`rho build` compiles the project (the manifest is the `rho.toml` beside this
README) into `build/app.wasm`; `--web` writes the ES-module glue
(`build/app.js`) that instantiates the module once at `loadApp()` and exposes
one validated method per export — called bare it reads `build/app.wasm` from
beside itself, so no code here names the module file — and `--dts` writes the
glue's TypeScript declarations (`build/app.d.ts`) — the module's real
surface, read from the binary's `rho_abi` section. Every generated name
carries the module's own name as its prefix (the output's basename, `app`):
`AppRhoModule`, `AppRhoError`, `AppLoadOptions`, the `loadApp` entry,
composites like `AppVec2` — so a second module's glue imports alongside with
no collisions:

```js
import { loadApp, AppRhoError } from "./build/app.js";

const app = await loadApp(); // or: loadApp(bytes) when the module lives elsewhere
app.distance(0, 0, 3, 4); // 5 — JS numbers in, f64 out
app.areaReport(2.5, 4); // "19.6350" — a rho string crosses as a JS string
app.pad("rho", 8); // "     rho"
app.scale({ dx: 3, dy: 4 }, 2); // { dx: 6, dy: 8 } — a struct, field by field
app.hueCode("Plain"); // 0 — a payload-less variant is its name string
app.hueCode({ tag: "Named", f0: "cerulean" }); // 8 — a payload variant, tagged
app.ratio(8); // 12 — Option[string] is string | null (ratio(0) reads null)
app.safeHalf(9); // 4.5 — Result[f64, string] resolves the Ok arm
// safeHalf(-4) throws AppRhoError with payload "negative input" — the Err arm.
app.liveObjects(); // the module's leak counter, 0 after clean calls
```

The declarations are what types the caller: `caller.mjs` carries
`// @ts-check`, `tsc -p .` (this directory's tsconfig) resolves
`./build/app.js` to `build/app.d.ts`, and a mis-typed call — `app.pad("x",
2)` assigned to a `number` — is a compile error naming the types. The
composite values are named types in the same file: `AppVec2` an interface,
`AppHue` a discriminated union, `Option` as `T | null`, and the Err arm an
`AppRhoError<string>` in a `@throws` doc. The whole boundary mapping
(numbers/`bigint` — an i64 parameter also takes a safe integer `number` —
`boolean`, strings, byte buffers, structs, enums, Option,
Result, view mode, char mapping) is the `rho build --web` glue documented in
the repository README's interop section.

## How this repository verifies it

Here the demo verifies against this checkout's own toolchain —
`@play-rho/cli`, the package an installed user's `npm install` would
fetch, is not on the registry yet. `node build.mjs` runs the exact
command above, resolving the CLI through the package graph — the
`@play-rho/cli` this directory declares as its dependency — and falling back
to `packages/cli/dist/cli.js` where no install sits beside the demo;
the same substitution `tools/publish.test.mjs` proves at pack level (the
packed CLI, installed into an isolated prefix, serves the same std and runs
the same build). `pnpm test` then runs `tools/jscaller.test.mjs`, which:

- builds with `node demo/interop/js-caller/build.mjs` and expects the three
  artifacts (`build/app.wasm`, `build/app.js`, `build/app.d.ts`), the
  declarations spelling the struct interface, the enum union and the
  `AppRhoError` class;
- runs `node demo/interop/js-caller/caller.mjs` and pins its output lines, including
  `liveObjects() = 0`;
- type-checks `caller.mjs` against the generated declarations (`tsc -p .`),
  positively and against a deliberately mis-typed call;
- runs the entry under `rho run` and judges it by its exit status, the
  report lines pinned in the test's code;
- formatter-checks every `.rho` source here.
