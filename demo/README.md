# demo/ — command-line tools written in rho

Each directory under `demo/` is a verified stdin→stdout tool: the
engineering lives in the standard-library units under `std/`, and the
demo roots give those units a `main`, wire them to stdin/stdout and
carry the showcase fixtures. `pnpm test` compiles and runs every
program here through the real toolchain (`tools/demo.test.mjs`,
`tools/csvjson.test.mjs`, `tools/initool.test.mjs`,
`tools/rholex.test.mjs`), checks their `// expect:` /
`// expect-print:` headers, fuzzes std/json's number law bit-for-bit
against Node over 235 cases, and times the parse microbench. The one
entry that is not a stdin→stdout tool is `demo/js-caller` — the interop
demo, a rho library a JavaScript caller loads and calls through the
`rho build --web --dts` glue, verified by `tools/jscaller.test.mjs`.

Every command below needs only the `rho` command on your `PATH` —
`npm install -g @play-rho/cli` installs it (or prefix any command with
`npx`, e.g. `npx rho run demo/main.rho`) — run from this repository's
root.

| Tool | Does | Engine |
| --- | --- | --- |
| `demo/main.rho` | the JSON showcase: canonical round-trip, depth, positioned errors | `std/json.rho` |
| `demo/csvjson/main.rho` | CSV on stdin → one JSON document on stdout | `std/csv.rho` (parser + writer) |
| `demo/initool/main.rho` | INI on stdin → JSON; `wmain.rho` is the INI→INI writer | `std/ini.rho` (parser + both writers) |
| `demo/rholex/main.rho` | rho source on stdin → one token per line | `demo/rholex/rholex.rho`, token lines serialized by `std/json.rho` |
| `demo/js-caller/` | a rho library called from JavaScript: build once, then `caller.mjs` calls the wasm exports | `rho build --web --dts` glue, on `std/fmt` + `std/math` |
| `demo/bench-json.rho` | measurement: builds a ~55 KB document, parses + serializes + depths it 10× | `std/json.rho` |
| `demo/bench-build.rho` | build-only baseline for subtracting from the bench | `std/json.rho` |
| `demo/base64/main.rho` … `demo/wav/main.rho` | the std-exercise drivers: one self-contained law demo per unit (`base64`, `checked`, `deque`, `inflate`, `parse`, `time`, `wav`) | one `std/<unit>.rho` each |

```sh
rho run demo/main.rho        # the showcase
rho test demo/               # every fixture suite under demo/
rho run demo/csvjson/main.rho < table.csv
rho run demo/bench-json.rho  # prints its timing report
```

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

- The std-exercise drivers are the one entry that is not a stdin→stdout
  tool: each `demo/<unit>/main.rho` is a self-contained root that pins its
  unit's headline laws in `// expect:` / `// expect-print:` headers (the
  same law `tools/demo.test.mjs` applies to `demo/main.rho`), so the units
  a visitor could otherwise not see running anywhere have a runnable home.
- A file that is imported cannot define `main` (E0210), so each tool's
  entry point is a root that imports its engine — the same shape any
  consumer of the units takes.
- Reading goes through the one shared helper, `demo/shared/srcin.rho`:
  `readAllLines()` pulls stdin to end of input with blank lines
  preserved (disambiguating `readLine`'s blank-line-vs-EOF protocol by
  look-ahead), and `buildSrc` rebuilds a single byte image from those
  lines — the byte-level form the std parsers scan — alongside the
  per-line strings and `chars()` snapshots the token printer slices
  lexemes out of. rho strings cannot be read back byte by byte, which
  is why the byte image is rebuilt character by character.
- Writing goes through the std units' own serializers
  (`json::serialize`, `csv::writeJson`, `ini::writeJson`,
  `ini::writeIni`); the roots convert the serializers' `Bytes` to a
  `string` with `string::from_bytes` and print. No tool carries an
  escaping or writing rule of its own — what the fixtures pin is the
  std units' bytes.
- Tree walks stay worklist-based: rho frames live on the wasm stack and
  a deep recursion traps; document depth is bounded by memory instead.

## Historical note

The engines under `demo/` predate the standard library: `demo/json.rho`,
`demo/csvjson/csv.rho` and `demo/initool/ini.rho` were the original
hand-rolled parsers, pinned by these fixtures. They were promoted into
`std/` unchanged in law, and the demo roots were rewritten on top of
them — which is itself the test that the units kept their behavior.
