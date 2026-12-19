# json — the JSON showcase

`demo/tools/json/` is the std/json unit's showcase and fixture home.
`main.rho` is the showcase root: it builds a demo document from one
string literal taken to bytes with `intoBytes`, parses it, prints the
canonical serialization (through `string::from_bytes`), re-parses and
compares (the round-trip law), walks a 600-deep document, and shows a
positioned parse error. `json.test.rho` is the in-rho fixture suite:
every fixture is checked both ways (parse → serialize → re-parse must
be structurally equal, serialize a fixed point), with number fixtures
additionally compared against rho's own correctly-rounded float
literals. The bench pair measures the engine: `bench-json.rho` builds
a ~55 KB document and parses + serializes + depths it 10×, and
`bench-build.rho` is the build-only baseline a caller subtracts from
the full run.

## Run it

```sh
rho run demo/tools/json/main.rho         # the showcase
rho test demo/tools                      # the fixtures (json.test.rho included)
rho run demo/tools/json/bench-json.rho   # the parse microbench
rho run demo/tools/json/bench-build.rho  # the build-only baseline
```

## How this repository verifies it

`rho test demo/tools/json` runs `json.test.rho`: the suite asserts
its expectations in code, and its verdict is its run's exit status.
`tools/demo.test.mjs` compiles `main.rho` and `json.test.rho` as
multi-file projects over the real std sources, checks zero live heap
objects after `main()`, and runs both under `rho run --wasmtime`. It
fuzzes std/json's number law bit-for-bit against Node's
`JSON.parse`/`Number` over ~235 generated and hand-picked cases, and
times the bench pair (compile time, wasm size, node and wasmtime walls,
reported, not asserted hard).

## Where the laws live

- `std/json.rho` — the value tree, the number law (exact i64,
  nearest-f64 otherwise, infinities and negative zero), the canonical
  serializer, structural equality, positioned errors, and the access
  API.
- `std/bigint.rho` — the 30-bit-limb exact decimal engine the number
  parsing shares.

## Notes on the shape

A file that is imported cannot define `main` (E0210), so the entry is
a root that imports the engine — the same shape any consumer of the
unit takes. The showcase document is one string literal (the `\"`
spelling keeps every byte of the JSON text visible) taken to bytes
with `intoBytes`; the fixture suite's documents stay byte scripts so
each case's exact byte sequence — control characters, multibyte
UTF-8 spelled byte by byte — stays visible. The engines under this directory
predate the standard library: `demo/json.rho` was the original
hand-rolled parser, pinned by these fixtures, later promoted into
`std/json.rho` unchanged in law — the fixtures running against the
promoted unit are themselves the test that the promotion kept the
behavior.
