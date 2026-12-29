# The optional offline wasm-opt pass: build-side tooling, and honestly not a speed win here

The Codegen row's lever — the roadmap's stage-3 list frames it as
"optional `wasm-opt` post-processing when installed locally — never
required, never in the browser compiler" — is build-side tooling:
`rho build --wasm-opt[=1|2|3]` and the `[build] wasm-opt = true` manifest
key (the selected profile layers it, `rho package` honors it; run and test
are dev loops and build plain). The implementation
(`packages/cli/src/wasmopt.ts`) resolves the binary — `RHO_WASM_OPT` names
an explicit path first, then `$PATH`, then the Homebrew locations — and
invokes it with a fixed invocation: `--all-features` (every feature tier
rho can emit must parse), `--debuginfo` (the `name` section is metadata the
compiler emitted and the pass has no business dropping; the module's own
`rho_abi` section survives as any custom section does), and the level flag.
The one version-aware element: on binaryen >= 131 the CLI appends
`--disable-compact-imports` right after `--all-features` — from v132 the
writer re-encodes the import section into the compact-imports proposal's
format under `--all-features` (WebAssembly/binaryen#8926) and no engine on
the matrix implements it, so the emission is pinned off and the artifact
stays in the standard encoding (the release-gates doc carries the law).

## The laws the flag carries

- **Speed ladder only.** `1`, `2`, `3` map to wasm-opt's `-O1`/`-O2`/`-O3`;
  the bare spelling is `-O2` (bare `wasm-opt` does no work — "no passes
  specified" — so the CLI's default must name a real level). The size-shrink
  levels (`-Os`/`-Oz`) are refused by the validator, with the refusal saying
  why: this lever is a run-performance lever, never a byte-size lever, and
  no result of it is framed in module bytes.
- **Refuse or skip, never silently.** The flag-given spelling with no binary
  resolvable refuses with a named message (the user asked for the pass); the
  manifest spelling skips cleanly with a stderr note (the project builds
  unoptimized and says so) — the skip-and-say-so shape `RHO_BROWSER` keeps.
  A set-but-unusable `RHO_WASM_OPT` refuses in both shapes: an operator who
  pointed the variable somewhere is owed the error.
- **A failed pass ships nothing.** The pass runs between emission and every
  consumer — the artifact, the `--web` glue, the declarations, the archive
  module — but only its success reaches any of them. A nonzero exit carries
  wasm-opt's own report as the named cause; an exit-0 run whose output fails
  `WebAssembly.validate` is refused the same way; an exit-0 run that wrote
  nothing is refused. In every failure shape the build stops with nothing
  written, so a broken module can never pass through silently as the
  artifact.

## The semantics guard

A processed module must behave identically, pinned in
`packages/cli/test/wasmopt.test.mjs`: a kernel program built plain and
through the pass runs byte-equal stdout on both, `main()`'s value equal, the
leak counter at zero on both (and the deliberate two-node Drop cycle leaker
reports the SAME live count plain and optimized — the allocation log and the
fixed-address state the host reads survive the pass), instantiation under
BOTH engines (Node's `WebAssembly` via `instantiateRho`, and `wasmtime run`
with stdout byte-equal across engines), `[build]` and profile layering legs,
`--lib` and `rho package` legs (the archive's module is the optimized one),
and the refusal fakes (a real executable through `RHO_WASM_OPT` that exits
nonzero, writes garbage, or writes nothing — each refused, nothing written).
The absence-only legs trade places with the end-to-end legs exactly once,
on the machine that has neither a PATH nor a Homebrew binary.

## The measurement, and the honest answer

`lab/wasmopt-ab.mjs` (record: `lab/results/wasmopt.json`) times the lab's
four standard kernels at SMALL sizes — one compiler, three flavors of the
SAME module (plain emission, and the same bytes through the pass's exact
invocation at `-O2`/`-O3`), interleaved rounds with the churn guard, every
run's checksum held to the JavaScript replica and every in-process run
leak-free, on V8 in-process, on `new WebAssembly.Module()` (the engine's
pre-instantiation cost), and on whole-process `wasmtime run` spawns.

The reading at load ~8 (the machine was busy with ten concurrent jobs; the within-record
ratios are the claims):

- **V8 kernel-only: parity to slightly worse.** mandel 0.94x, fir 1.00x,
  luma 1.11x, fnv 1.03x at `-O2` (o3 within a percent of o2 everywhere).
  One kernel reads 6% faster (mandel), one reads 11% slower (luma); the
  rest sit at parity. Nothing here clears the noise band in either
  direction.
- **wasmtime whole-spawn: parity, spawn-dominated.** 0.92x–1.13x across the
  four kernels; each spawn carries wasmtime startup, so kernel-only effects
  are diluted and these are the conservative bound.
- **Instantiation: parity** (the absolute walls are microseconds).

The honest verdict: **through rho's own pipeline, wasm-opt does not help
run speed on these shapes.** That is the expected answer, and it is the
useful one: rho's emission already carries the targeted passes (budgeted
inlining, bounds elision, strength reduction, coalescing) that produce code
close to what Binaryen's general-purpose optimizer converges to; the
pass's known wins elsewhere are size-driven, and size is not this lever's
goal — the record carries no module byte counts, deliberately. The lever
stays what the roadmap scoped it as: an OPTIONAL offline tool for hosts
that want Binaryen's passes over a rho artifact, plumbed end to end,
semantics-guarded, and measured honestly as not-a-speed-win here. A
quiet-machine re-take of `lab/results/wasmopt.json` is owed before quoting
any absolute wall (the ledger row names the retake command); the parity
verdict is stable under the load the record names.
