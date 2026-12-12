# demo/ — command-line tools written in rho

Each directory under `demo/` is a verified stdin→stdout tool: the
engineering lives in the standard-library units under `std/`, and the
demo roots give those units a `main`, wire them to stdin/stdout and
carry the showcase fixtures. `pnpm test` compiles and runs every
program here through the real toolchain (`tools/demo.test.mjs`,
`tools/csvjson.test.mjs`, `tools/initool.test.mjs`,
`tools/rholex.test.mjs`), checks their `// expect:` /
`// expect-print:` headers, fuzzes std/json's number law bit-for-bit
against Node over 235 cases, and times the parse microbench.

| Tool | Does | Engine |
| --- | --- | --- |
| `demo/main.rho` | the JSON showcase: canonical round-trip, depth, positioned errors | `std/json.rho` |
| `demo/csvjson/main.rho` | CSV on stdin → one JSON document on stdout | `std/csv.rho` + `std/json.rho` + `demo/shared/jsonout.rho` |
| `demo/initool/main.rho` | INI on stdin → JSON; `wmain.rho` is the JSON→INI writer | `std/ini.rho` + `std/json.rho` |
| `demo/rholex/main.rho` | rho source on stdin → one token per line | `demo/rholex/rholex.rho` |
| `demo/bench-json.rho` | measurement: builds a ~55 KB document, parses + serializes + depths it 10× | `std/json.rho` |
| `demo/bench-build.rho` | build-only baseline for subtracting from the bench | `std/json.rho` |

```sh
rho run demo/main.rho        # the showcase
rho test demo/               # every fixture suite under demo/
rho run demo/csvjson/main.rho < table.csv
rho run demo/bench-json.rho  # prints its timing report
```

## Where the laws live

The parsing and serialization laws are documented where the code is:

- `std/json.rho` — the JSON value tree, the number law (exact i64,
  nearest-f64 otherwise, infinities and negative zero), the canonical
  serializer, structural equality, positioned errors, and the access
  API (`at`, `memberAt`, `findMember`, `asInt`, `asFloat`, ...).
- `std/csv.rho` — the RFC 4180-shaped grammar, its strictness past the
  RFC's silences, and the byte-range plan that keeps fields zero-copy.
- `std/ini.rho` — the line grammar, quoting forms, merge-on-reopen and
  the last-value-wins key law.
- `std/bigint.rho` — the 30-bit-limb exact decimal engine that
  std/json's number parsing and std/fmt's fixed-point formatting
  share.

## Notes on the shape of these programs

- A file that is imported cannot define `main` (E0210), so each tool's
  entry point is a root that imports its engine — the same shape any
  consumer of the units takes.
- rho strings cannot be read back byte by byte, so tools hand `Bytes`
  around and render them through small local helpers
  (`demo/shared/jsonout.rho` is the one shared JSON-output helper).
- Tree walks stay worklist-based: rho frames live on the wasm stack and
  a deep recursion traps; document depth is bounded by memory instead.

## Historical note

The engines under `demo/` predate the standard library: `demo/json.rho`,
`demo/csvjson/csv.rho` and `demo/initool/ini.rho` were the original
hand-rolled parsers, pinned by these fixtures. They were promoted into
`std/` unchanged in law, and the demo roots were rewritten on top of
them — which is itself the test that the units kept their behavior.
