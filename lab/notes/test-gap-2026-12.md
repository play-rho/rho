# Test-gap audit — 2026-12

Scope: where positive/negative/edge coverage is thin or missing across the
language surface (`packages/compiler`), the runtime/std surface
(`packages/runtime`, `packages/std`), and the toolchain surface
(`packages/cli`, `lsp`, `resolver`), ranked by real risk. Method: map the
existing infrastructure first, then census by script, then verify every
suspected gap with a live repro through the built dist CLI
(`packages/cli/dist/cli.js`, rho 0.1.0 at merge eef886b9d). All repro
sources live under `/tmp/tg/` (scratch; regeneration commands inline below).

**P0 count: 0.** Two near-P0s were chased to ground and both ended at
deliberate, pinned design decisions or loud (not silent) failures — see
G1/G2. The report back lists them anyway because their *pins* are missing.

---

## What the corpus already pins (do not re-research)

- **Diagnostic codes.** `packages/compiler/test/diagnostics-codes.test.ts`
  ("every row's reproducer compiles and raises exactly its code", line 201)
  compiles one repro per allocated code and pins the exact code, message
  text and block law (`diagnostics-law.test.ts`). E0012, E0101, E0252,
  E0306, E0902 are reserved next-slots, correctly repro-less.
  [corrected 2026-12-27: E0252 is since allocated (async-mark-law); the
  E02 range's next slot is E0253 — the rest of this list still reads.]
  An
  independent grep of every allocated code across `tests/`, `examples/`,
  `tools/`, `packages/*/test` found all of them named outside the registry
  too (E0240/E0241 in `packages/cli/test/link.test.mjs`, E0247 in
  `handles.test.ts`, the rest in `checker.test.ts`, `gaps-negative.test.ts`,
  `extern.test.ts` and friends).
- **Std function surface.** A census script cross-referencing all 377
  `pub fn`s of the 41 `packages/std/src/*.rho` modules against every
  `.rho`/test file in `tests/`, `examples/`, `showcase`, `tools/`,
  `packages/std/tests`, `packages/cli/test`, `packages/lsp/test` shows
  every function named in a compiled-and-run corpus file. The 22 raw
  misses of the first pass all dissolved on verification:
  - atomic `subI32`/`andI32`/…/`casI64` — the raw forms are the lowering
    targets of the `Atomic` handle methods, exercised under
    `#[cfg(threads)]` in `packages/std/tests/atomic_api.rho` (the rmw old
    -value answers in both widths, the i8/i16 narrow load/store at lines
    64–71, run by `tools/threads.test.mjs`).
  - `memory.liveBytes/highWater/pages/classCount` — pinned by
    `tools/std-tests-mem.test.mjs` (exact class arithmetic, the
    out-of-ladder and negative `classCount` edges at lines 66–73).
  - `io.bufReader/limitReader/multiWriter/discard/bytesCursor` — pinned by
    `tools/claims/std-io.mjs` and `tools/std-tests-io.test.mjs:774-789`.
  - `log.newHostLogger` — pinned end-to-end through the ABI:
    `tools/claims/std-extras.mjs` `log/host-sink-through-abi` (gated lines
    reach the host's `rho_log` collector, gated-out lines never do).
  - `time.dayAndWall` — `tools/claims/std-units.mjs:1464` (negative floor
    included). `future.withTimeout` — `packages/std/tests/future_api.rho`
    and `examples/async-timeout.rho`.
  Hostile-input error paths have their own files (`std-malformed`,
  `codec_hostile`, `color_hostile`, `xml_hostile`, `inflate_dynerr`).
- **Depth axis.** Parser depth limit 700 pinned per shape
  (`nesting-limits.test.ts`: parens, binary folds, blocks, type nesting,
  tuple patterns, destructuring lets); recursive generic instantiation
  dies at E0221's depth 64 and is pinned with the exact runaway name
  (`checker.test.ts:1648-1685`, `const-generics.test.ts:759`); runaway
  recursion traps with the stack budget's record before the engine's stack
  (`traps.test.ts:385-446`); tail recursion is a loop (`tailcall.test.ts`).
- **Fixed arrays.** `[T; 0]` refused with the pointed diagnostic and
  pinned (`fixed-arrays.test.ts:695`). Empty enum refused, empty struct
  warned, empty program clean (`nesting-limits.test.ts:95`).
- **Closures in loops.** Fresh cell per iteration, captures by value,
  move-into-loop refusals — `closure.test.ts:109/199/418/483/902`.
- **CLI.** Usage refusals exit 2 (nonexistent path, unknown flag with the
  accepted list), OS errors named (permission denied, `build -o` a
  directory), `--` terminator, duplicate value flags never last-wins,
  entry-point law, Result-main Err verdicts, wasmtime-missing cure —
  `cli-negative.test.mjs`, `cli-edges.test.mjs`, `exit-codes.test.mjs`.
  Reporter schemas (junit/json/sarif) pinned against fixtures
  (`reporters.test.mjs`, `fixtures/reporters/`); lint exit codes pinned
  (`lint.test.mjs`); TOML grammar and the unknown-table refusal verified
  live (below). Resolver's authoring grammar and route resolution: 44
  pins in `packages/resolver/test/resolver.test.mjs`. LSP degrade law:
  `degrade.test.ts`.
- Live probes that came back **clean** (behavior matches spec, exit codes
  correct): `rho run` a directory → exit 2 with the manifest cure;
  non-UTF-8 source → E0009 pointed diagnostic, exit 1; a `.toml` fed as
  source → E0100; malformed `rho.toml` → `expected '=' after key` exit 1;
  `name = 42` → the unknown-table refusal naming every legal table; `rho
  build` huge-N repeat spelling → the pinned engine-voice design (below).

---

## Ranked gaps

### G1 — P1 — the heap Array-literal width boundary is unpinned (the twin spelling of a pinned case)

**Gap.** The lowering allocates fresh IR temps per literal element
(`lower/literals.ts` `lowerArrayLit`: one `lit.recv` + one `lit.elem`
temp per push; the fixed-array path stacks one member per element into
`groupInit`). The only declared-locals gate in the compiler is
`INLINE_LOCALS_CEILING` (`inline.ts:147-175`), which guards *inliner
splices only* — nothing counts a user function's final declared-local
total. The suite pins exactly one spelling of the resulting ceiling:
`feature-edges-audit.test.ts:329` ("huge N: the compiler imposes no
budget, the engine's own limit answers") pins `[f64; 100000] = [1.0;
100000]` — compile ok, instantiate rejected `/local count too large/`,
with the comment "The pin is the boundary AS IT IS: no rho diagnostic
names a size." The un-annotated heap literal `[0, 1, 2, ...]` crosses the
same ceiling at a *different* width (its push-per-element temps cost ~2
slots per element) and has **no pin**: `collection-literal-edges.test.ts`
maxes out at 0–3 elements and `tools/fuzz.mjs` draws literal widths from
`r.int(1, 4)` (line 924).

**Evidence** (all through `packages/cli/dist/cli.js`):
- `let a = [<24000 i32s>]; a[0] + a[23999]` — compiles in ~1.7 s, runs,
  prints `40` (repro: `python3 -c "…" > arr24000.rho", then `rho run`).
- The same shape at **24900, 30000, 40000, 100000** elements — `rho check`
  says `ok`, then `rho run` dies as a raw Node uncaught exception:
  `[CompileError: WebAssembly.instantiate(): Compiling function #24:"main"
  failed: local count too large @+5488]`, exit 1, no rho diagnostic, no
  span. Boundary: 24000 ok / 24900 broken.
- This is the *documented* engine-voice design for the repeat spelling —
  the gap is only that the second spelling's boundary is held by nothing.
  A lowering refactor that adds one temp per element silently moves the
  heap-literal boundary from ~24.5k to ~16k and nothing reds.

**Closing test.** A sibling `it` beside the pinned huge-N case in
`packages/compiler/test/feature-edges-audit.test.ts` (or a new case in
`collection-literal-edges.test.ts`): generate `let a = [0, 1, …]` at
20000 — compile, run, assert the exact sum and `liveObjects == 0` — and
at 30000 — assert `compiled.ok === true` and
`instantiateRho` rejects with `/local count too large/`, i.e. the exact
assertion shape the pinned `[f64; 100000]` case already uses. **S** (the
harness and the law exist; only the second spelling is missing).

### G2 — P1 — `rho build` on an over-ceiling program exits 0 and writes an unloadable artifact

**Gap.** The pinned design accepts the engine's voice *at instantiate*.
`rho build` never instantiates, so that voice is never heard on the build
path: an over-ceiling program builds green and ships a module no engine
can load. No CLI test mentions `local count`; no spec law promises
build-time validation (`spec/reference/modules.md` checked — `rho build`'s
contract is the artifact set, not instantiability). Whether this is the
wanted design is an owner call; today it is *unpinned* behavior, so a
future change (or a regression) in it is invisible.

**Evidence:**
- `rho build arr30000.rho -o arr30.wasm` → `build exit=0`, wrote 1,881,146
  bytes. `rho build huge_array.rho` (100k elements) → exit 0, 6,314,969
  bytes.
- `wasmtime huge.wasm` → `Error: failed to compile:
  wasm[0]::function[22]::main`; V8 refuses the same file at instantiate.
- The repeat spelling too: `[i32; 30000] = [0; 30000]` builds exit 0; its
  run dies with the raw engine error (boundary 12000 ok / 30000 broken —
  narrower than the pinned `[f64; 100000]` shape's framing suggests, worth
  knowing when reading that pin).

**Closing test.** A leg in `packages/cli/test/cli-negative.test.mjs`:
build the huge-N source from `feature-edges-audit.test.ts`, then assert
what the owner decides — preferably exit 1 with a named refusal
(instantiate-on-build for commands), or at minimum pin today's behavior
explicitly (exit 0 + the artifact) with a comment pointing at the pinned
engine-voice decision, so the stance is written down either way. **M**
(the validate-at-build fix) / **S** (the honest pin of current behavior).

### G3 — P1 — `rho run` of a module that fails engine validation dies with a raw Node stack, unpinned

**Gap.** Every CLI refusal is a named `error:` line — except one class. A
*wasm-valid, rho_abi-valid* module whose functions fail engine validation
(the >50k-locals shape) escapes as an uncaught
`CompileError: WebAssembly.instantiate(): …`, exit 1, with the
`node:internal/modules/run_main` stack in the user's face. The not-a-
module case right next to it is clean: `run-wasm.test.mjs:183` pins
`error: '…bare.wasm' is not a rho module / no rho_abi section` — but that
refusal happens in `readRhoAbi`, *before* instantiate, so the instantiate
path's raw throw is never exercised. The same escape fires for a module
compiled fresh from source (G1's repro). `RhoExit`/`RhoOOM`/`RhoRefused`
are mapped; engine validation errors are not.

**Evidence:**
- `rho run huge.wasm` (the G1 artifact) → exit 1, stderr begins
  `node:internal/modules/run_main:111 triggerUncaughtException ^ [CompileError:
  WebAssembly.instantiate(): Compiling function #22:"main" failed: local
  count too large @+4675]`.
- `rho run arr30000.rho` (source path) → same raw stack.
- Corpus grep: no test file names `local count`; `run-wasm.test.mjs` has
  no validation-failure case (its refusals all fire before instantiate).

**Closing test.** After the CLI wraps instantiate's `CompileError` into
its refusal voice (name the file and the engine's cause, exit 1 — the
same shape `:183` already pins): a case in `packages/cli/test/run-wasm.test.mjs`
that builds a validation-failing module once (compile the huge-N source
via the API) and asserts `status === 1`, `stderr` starts with `error:`,
and `node:internal` appears nowhere; a mirror case in
`cli-negative.test.mjs` for the source path. **S–M** (the wrapper is a
small try/catch in the run glue; the tests are S).

### G4 — P2 — the fuzzer's width axis is 1..4

**Gap.** `tools/fuzz.mjs` generates array literals with
`r.int(1, 4)` elements (line 924) and small struct shapes. The exact
mechanism behind G1 (per-element temp allocation in the literal
lowerings) is therefore never fuzzed at any interesting width; mutation
and stress multiply existing shapes but do not widen them.

**Closing test.** In `tools/fuzz.mjs`'s literal generator: widen the
ordinary draw (1..400, value-mirroring intact) and add a stress-mode draw
(1..30000) that only pins compile success and the engine-voice boundary
— not values. The fuzz leg then walks the lowering's temp behavior on
every run. **S**.

### G5 — P2 — defer replay at a plain `break EXPR` out of a loop body is unpinned

**Gap.** `defer.test.ts` pins the replay law for *labeled* breaks
(`:249` "a labeled break replays every left block's actions, innermost
first", `:297` the for-loop per-iteration case) and refuses `defer break;`
at the grammar (`:82`). The unlabeled spelling — a `defer` registered in
a `loop`/`while` body, left by plain `break EXPR` — runs nowhere in the
corpus; only the labeled path exercises the replay machinery for loops.

**Evidence.** Live probe (repro inline; behavior is **correct**, only the
test is missing):
```
fn f() -> i32 {
  let mut log = 0;
  let x = loop { defer log = 9; break 5; };
  log * 10 + x
}
fn main() -> i32 { let r = f(); println(r); r }
```
`rho run` prints `95` — the defer ran, the break value escaped, ordering
right. Corpus grep: no plain-break-with-value replay case in
`defer.test.ts`, `tests/examples/defer.test.rho`, or
`tests/language/`.

**Closing test.** One `it` in `packages/compiler/test/defer.test.ts`:
run the program above through the run harness, assert output `95` and
`liveObjects == 0`; add the `while`-body twin if cheap. **S**.

### G6 — P2 — the diagnostic renderer has no long-line clip

**Gap.** Diagnostics quote the source line under the caret. There is a
`MAX_DIAGNOSTICS` truncation law (`span.ts:172-180`, pinned) but no
per-line cap: one diagnostic whose span sits on a machine-generated line
echoes the entire line.

**Evidence.** A 18,000-entry untyped map literal
(`let m = {k0: 0, k1: 1, …}` — every key an undefined variable) produced
79.9 KB of stderr: each E0205 re-quoted the full ~100 KB line, caret and
all. No renderer code clips (`grep truncat|clip|MAX_LINE` in
`packages/cli/src/report.ts` and `span.ts` finds only the diagnostics
count law). The registry's census pins spans on small repros only, so a
renderer regression toward multi-megabyte stderr would red nothing.

**Closing test.** First decide the law (clip the quoted line at ~200
chars with an ellipsis, keeping the caret math honest — the usual fix),
then a case in `packages/cli/test/report.test.mjs`: a diagnostic on a
100 KB line, assert the quoted-line length is bounded. Without the law
change, an honest pin of the unclipped shape (bounded assertion skipped,
named) still beats silence. **S** for the pin / **M** with the clip.

---

## Near-P0s that resolved to "already decided" (for the record)

- **Wide fixed-array literals produce engine-voice refusals with no rho
  diagnostic.** Deliberate and pinned: `feature-edges-audit.test.ts:329`
  states "the compiler imposes no budget, the engine's own limit answers…
  The pin is the boundary AS IT IS: no rho diagnostic names a size." Not
  a gap; G1–G3 cover its unpinned flanks (the heap-literal spelling, the
  build path, the raw-stack escape).
- **`rho build` shipping an unloadable artifact with exit 0.** Not a spec
  contradiction (no law promises build validation) and arguably the same
  accepted design — but untested and undocumented, hence G2 rather than a
  bug report.
- **Std "untested function" candidates.** The census's 22 raw misses all
  dissolved into existing pins (list in the covered section). No std
  module function lacks a compiled-and-run test.

## Regenerating the repros

All repro sources were generated inline; nothing was written to the main
checkout. To rebuild them:

```
mkdir -p /tmp/tg/width && cd /tmp/tg/width
python3 - <<'EOF'
for n in (24000, 24900, 30000, 40000):
    elems = ', '.join(str(i % 97) for i in range(n))
    open(f'arr{n}.rho', 'w').write(
        'fn main() -> i32 {\n  let a = [' + elems + '];\n'
        f'  a[0] + a[{n-1}]\n}}\n')
for n in (12000, 30000, 100000):
    open(f'rep{n}.rho', 'w').write(
        f'fn main() -> i32 {{\n  let a: [i32; {n}] = [0; {n}];\n'
        f'  a[0] + a[{n-1}]\n}}\n')
EOF
node packages/cli/dist/cli.js run /tmp/tg/width/arr24000.rho   # prints 40
node packages/cli/dist/cli.js run /tmp/tg/width/arr24900.rho   # raw CompileError
node packages/cli/dist/cli.js build /tmp/tg/width/arr30000.rho -o /tmp/tg/width/arr30.wasm  # exit 0
node packages/cli/dist/cli.js run /tmp/tg/width/arr30.wasm     # raw CompileError
wasmtime /tmp/tg/width/arr30.wasm                              # failed to compile
```
