# js-caller — a rho library called from JavaScript

`demo/js-caller` is the interop demo: a small multi-file rho project whose
exports a JavaScript caller loads and calls with real values, written the way
an installed user writes it.

The rho side is three files. `src/main.rho` is the entry: its three `pub fn`s
are the wasm exports (`distance`, `areaReport`, `pad`), and its `main` runs
the report a `rho run` shows. `src/geom.rho` and `src/format.rho` are the
units it imports by relative path (`geom::hypot`, `format::fixed`) — and the
formatting rules come from the toolchain's std: the entry imports
`"std/fmt"`, the units import `"std/fmt"` and `"std/math"`, the same
first-class std imports every host registers.

## The installed story

```sh
npm install @play-rho/cli            # puts rho on your PATH (or: npm i -g)
rho build -o build/app.wasm --web --dts
node caller.mjs
```

`rho build` compiles the project (the manifest is the `rho.toml` beside this
README) into `build/app.wasm`; `--web` writes the ES-module glue
(`build/app.js`) that instantiates the module once at `load()` and exposes
one validated method per export, and `--dts` writes the glue's TypeScript
declarations (`build/app.d.ts`) — the module's real surface, read from the
binary's `rho_abi` section:

```js
import { readFile } from "node:fs/promises";
import { load } from "./build/app.js";

const app = await load(await readFile("./build/app.wasm"));
app.distance(0, 0, 3, 4); // 5 — JS numbers in, f64 out
app.areaReport(2.5, 4); // "19.6350" — a rho string crosses as a JS string
app.pad("rho", 8); // "     rho"
app.liveObjects(); // the module's leak counter, 0 after clean calls
```

The declarations are what types the caller: `caller.mjs` carries
`// @ts-check`, `tsc -p .` (this directory's tsconfig) resolves
`./build/app.js` to `build/app.d.ts`, and a mis-typed call — `app.pad("x",
2)` assigned to a `number` — is a compile error naming the types. The whole
boundary mapping (numbers/`bigint`/`boolean`, strings, byte buffers, view
mode, char mapping) is the `rho build --web` glue documented in the
repository README's interop section.

## How this repository verifies it

The `rho` on a fresh machine comes from the registry; here the demo verifies
against this checkout's own toolchain. `node build.mjs` runs the exact
command above with `packages/cli/dist/cli.js` in the `rho` role — the same
substitution `tools/publish.test.mjs` proves at pack level (the packed CLI,
installed into an isolated prefix, serves the same std and runs the same
build). `pnpm test` then runs `tools/jscaller.test.mjs`, which:

- builds with `node demo/js-caller/build.mjs` and expects the three
  artifacts (`build/app.wasm`, `build/app.js`, `build/app.d.ts`);
- runs `node demo/js-caller/caller.mjs` and pins its output lines, including
  `liveObjects() = 0`;
- type-checks `caller.mjs` against the generated declarations (`tsc -p .`),
  positively and against a deliberately mis-typed call;
- runs the entry under `rho run` and honors its `// expect:` /
  `// expect-print:` headers;
- formatter-checks every `.rho` source here.
