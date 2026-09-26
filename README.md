# rho

A small, hand-forged systems language. One binary toolchain,
reference-counted memory, **zero undefined behavior**, deterministic
compilation.

The core promise: every violation is a defined panic, every corner of
the language is specified. `boot` — the seed compiler written in C —
compiles rho to **wasm32-wasi** (the only 0.1.0 backend) and runs it
in its own in-process interpreter. Later the compiler is rewritten in
rho itself (self-hosting), the package manager `rho-pkg` lands, the
standard library grows, and native backends join as std-library
components.

**Status: pre-0.1.0 rebuild in progress.** The plan — and the phased
roadmap that binds every implementation decision — lives in
[TODO.md](TODO.md). The language law lives in `spec/`.

## Layout

| path      | what                                          |
| --------- | --------------------------------------------- |
| `boot/`   | the C seed compiler (reference compiler)      |
| `spec/`   | the language law: syntax, types, modules, spec |
| `corpus/` | behavioral golden corpus (stdout + exit)      |
| `std/`    | standard packages (`std` is reserved)         |
| `libs/`   | the self-hosted compiler (written in rho)     |
| `tests/`  | suites (lang/modsys/eq/params/…) + runners    |
| `tools/`  | gate, embed helpers                           |

## License

MIT — see [LICENSE](LICENSE).
