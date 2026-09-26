# Development

Commands, layout, and pipelines for working on rho itself.

## Commands

```bash
make                # build boot (build/rho) — clang, C11, -Wall -Wextra -Werror
make test           # selftest + suites + corpus (the gate, once wired)

./build/rho build <file.rho> -o out.wasm [--set name=value] [-g] [--emit-wat]
./build/rho run   <file.rho> [--set name=value]
./build/rho check <file.rho> [--set name=value]
./build/rho fmt   <file.rho>
./build/rho test  <path>… [filter]
./build/rho dump-ast <file.rho>
```

`build` writes the wasm binary directly (boot's own serializer); with
`--emit-wat` it also writes the WAT text form beside the output.
`run` and `test` execute the produced module **in boot's own
in-process wasm interpreter** — no external runtime on any default
path. Executable outputs go through a temp file + rename.

## Layout

| path             | what                                              |
| ---------------- | ------------------------------------------------- |
| `boot/`          | the C seed compiler (reference compiler)          |
| `boot/include/`  | headers: rho.h (shared), ast.h, …                 |
| `boot/src/`      | compilation units, split under the 2000-line law  |
| `spec/`          | the language law                                  |
| `corpus/`        | behavioral corpus (programs + goldens)            |
| `std/`           | standard packages (reserved directory)            |
| `libs/`          | the self-hosted compiler (rho source)             |
| `tests/`         | suites + runners                                  |
| `tools/`         | gate.sh and helpers                               |

## Testing law

- Every commit carries its tests, and they pass (`make test`).
- Corpus goldens are **regenerated from the seed**, never
  hand-written; the runner judges stdout byte-exact + exit code.
- Diagnostic fixtures carry `// expect:` substrings; the harness
  checks both the failure and the message.
- Every runner is time-capped; no unbounded waits.
- Determinism: rebuilding the same input twice must produce
  byte-identical output — the gate pins it.

## Reference project

The previous implementation (`~/Developer/ningh-o/monorepo/rho`) is
reference only: its specs and corpus programs may be consulted and
adapted (test data), but **no implementation code is ever copied**.
