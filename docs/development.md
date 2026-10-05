# Development

Commands, layout, and pipelines for working on rho itself.

## Commands

```bash
make                # build boot (build/rho) — clang, C11, -Wall -Wextra -Werror
make test           # selftest + suites + corpus (the gate, once wired)

./build/rho build <file.rho> -o out.wasm [--set name=value] [-g] [--emit-wat] [--export f] [--no-entry] [--initial-memory P] [--import-memory [--import-module M]]
./build/rho run   <file.rho> [--set name=value] [--no-warn (W.D7a)]
./build/rho check <file.rho> [--set name=value] [--dump-ast] [--dump-tokens (H0.1)] [--dump-types (H0.1)]
./build/rho fmt   <file.rho>                     # B8.1
./build/rho test  <path>… [filter]
```

`build` writes the wasm binary directly (boot's own serializer); with
`--emit-wat` it also writes the WAT text form beside the output. `run` and `test` execute the produced module **in boot's own
in-process wasm interpreter** — no external runtime on any default
path. Executable outputs go through a temp file + rename. Unknown
flags and malformed invocations refuse with exit 2 — nothing is
silently swallowed.

## Layout

The restarted `master` carries documentation first; each directory
below arrives with the wave that builds it.

| path            | what                                                          |
| --------------- | ------------------------------------------------------------- |
| `boot/`         | the C seed compiler (reference compiler)                      |
| `boot/include/` | headers: rho.h (shared), ast.h, …                             |
| `boot/src/`     | compilation units, split under the 2000-line law              |
| `spec/`         | the language law (`syntax`, `types`, `modules`, `formatting`) |
| `std/`          | standard packages (reserved directory)                        |
| `tests/`        | suites + runners                                              |
| `tools/`        | gate.sh and helpers (planned: B9.3)                           |
| `corpus/`       | behavioral corpus (programs + goldens; B9.x)                  |
| `libs/`         | the self-hosted compiler (rho source; Phase H)                |

## Testing law

- Every commit carries its tests, and they pass (`make test` = the
  full gate, `tools/gate.sh`: rebuild + selftest, the suites, the
  determinism canary, the fmt fixpoint, wasm-validate over every
  emitted binary, a wasmtime run of the corpus, the conformance
  map). The fmt contract both printers mirror is
  `spec/formatting.md`; leg 2e is what keeps them identical.
- Corpus goldens are **regenerated from the seed**, never
  hand-written; the runner judges stdout byte-exact + exit code.
- Diagnostic fixtures carry `// expect:` substrings; the harness
  checks both the failure and the message.
- Every runner is time-capped; no unbounded waits.
- The gate keeps two **external legs** once B9.3 wires it:
  `wasm-validate` over every emitted binary and a `wasmtime` run
  of the corpus — the in-process interpreter is lenient by design,
  and these legs are what catches illegal wasm. Both tools are
  required development dependencies.
- Determinism: rebuilding the same input twice must produce
  byte-identical output — the gate pins it.
- Truncation fuzz (gate leg 12, `tools/fuzzleg.sh`): corpus
  fixtures truncated at a ladder of byte offsets must stay defined
  through `rho run` (exit 0/1/101, never a raw wasm trap or a
  signal) and through the self-hosted parser (`driver.dump_ast`
  returns for every input) — the sweep that caught defect 23,
  made permanent.

## Reference project

The previous implementation (`~/Developer/ningh-o/monorepo/rho`) is
reference only: its specs and corpus programs may be consulted and
adapted (test data), but **no implementation code is ever copied**.
