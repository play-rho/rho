# Development

Commands, layout, and pipelines for working on rho itself. The
language law is in `spec/`; the roadmap is **split** — the binding
index is `TODO.md` (protocol + phase map + open rows), each phase's
rows live in `docs/roadmap/`, the session log in `docs/status-log/`;
the release scope is `docs/production-plan.md`.

## Build

```bash
make                # build/rho — the C seed compiler (clang, C11, -Wall -Wextra -Werror)
make test           # the full gate (tools/gate.sh) — this IS the test command
make selftest       # boot's own white-box rows only
```

`make` links `build/rho`, writes the `build/rho-self` shim (a shell
wrapper that drives the self-hosted compiler through boot's
interpreter — the language has no argv, so the wrapper IS the CLI),
and `build/rho-pkg` as a symlink to `build/rho` (`rho pkg …` ==
`rho-pkg …`).

## The two compilers

| | what | how it is graded |
| --- | --- | --- |
| **boot** (`boot/`, C) | the trust root; implements the frozen 0.1.0 language exactly; retired from language growth | `rho --selftest` (2,096 rows) + the suites |
| **self** (`libs/compiler/`, rho) | the live compiler — all language evolution happens here | the **differential floor**: same program → same stdout + exit, plus the self-host ring (mirror → child → grandchild byte-identical) |

`build/rho-self <verb> …` runs the same verbs through the
self-hosted compiler, which is how the floor's self-side legs
(2b/2d/2e/2f/2g) and the cross-compiler parity legs (10/11/13) work.
**The runner law (W.runner, 2026-12-03)**: one body owns every
invocation — `tools/selfcli_run.sh`; the `build/rho-self` shim
delegates to it and boot's native lane shells the same law.
`RHO_SELF_RUNNER` picks the road, default `wasmtime`: the cached
`build/selfcli.wasm` under wasmtime, each invocation writing its
own request file named by the `RHO_SELFCLI_REQ` env row (the
reader falls back to the shared `build/selfcli.txt` when the row
is empty or absent), so concurrent callers share no state and take
no lock. `native` rides the parked
`build/ring/zz_selfcli.darwin-arm64`; `interp` keeps the
historical channel. **One tree, one writer — enforced, not asked**
(2026-10-15, now scoped to the interp road and any direct writer):
`build/selfcli.txt` is shared global state, so its writers hold
`build/selfcli.lock` across their whole window
(`tools/selfcli_lock.sh`): concurrent interp calls serialize
instead of corrupting each other; a stale holder self-heals; a
stuck one fails LOUD after `RHO_SELFCLI_WAIT` seconds (default
600) with exit 75. `tools/selfcli_collision_test.sh` (its build
rows pinned to the interp road) and
`tools/selfcli_runner_test.sh` (the runner switch + env channel +
no-lock laws) are the standing proofs. The request channel's CRLF
law — a writer ending its lines `\r\n` must parse byte-identically
to the LF form (`split_lines`' per-line `\r` strip) — rides its own
standing proof, `tools/selfcli_crlf_test.sh` (session 104: the
strip had zero coverage, and a stray one-byte edit that
dead-conditioned it left the whole suite green).

**The test-runner knob (W.runner cut 4)**: `rho test` executes
under `RHO_TEST_RUNNER`, `wasmtime` the default — the compiled
case module runs as one external wasmtime invocation judged by
the same laws (stdout/exit goldens; a defined panic is exit 101
with the text on stderr) — and `interp` is the explicit fallback
that restores the embedded interpreter. The interpreter-specific
pins route back to the interp lane per case, by law: a `// fuel:`
pin (instruction-exact budgets wasmtime cannot count), RHO_FUEL
in the environment (the operator's interp lever), `//
concurrent:` cases (the fresh-instance protocol) and the heap
probe, a module importing the deterministic-shim externs
(clock_time_get / random_get / the argv+environ readers — the
interpreter's faked answers are what suite goldens pin), a
source whose string literals read host-absolute paths or name the
host-guard rows (`stack overflow` / `out of memory` — the guard
is the interpreter's own recursion law; wasmtime's engine answers
its own trap instead), and a block-form fixture (`test "…" { … }` —
its fuel verdicts are the interpreter's metered semantics; the
selftest's spin row pinned this law red: the same fixture on the
wasmtime road answered the wall cap where the fuel verdict was
pinned). The knob validates at the verb's head (an
unknown value refuses by name, exit 2); a missing wasmtime binary
refuses per case with the same guidance. The suite's output shape
is byte-stable across the knob. `tools/testrunner_knob_test.sh`
(5 rows, riding gate leg tw) is the standing proof; the first
full flight found the two host-pin classes the scans own (the
stack-overflow fixture answered wasmtime's trap; process_test saw
the real argv) and both healed into the scan family in the same
landing. The self-compiler channel's own face law: `-o` refuses at
the face on every road (the request channel has no `-o` row — the
artifact derives beside the source, and the user seat's `-o` is
boot's driver's own; the flag silently minting two garbage path
rows was the red the runner battery's rows 9–10 pin).

## Verbs

**The CLI contract (F5, W.0.4.0f)**: `--help`/`--version` answer on
every face (`rho`, `rho-pkg`, `rho pkg`, `rho-self`); `run --`
pins the interpreted program's argv; `fmt -w`/`--check` are the
in-place and CI seats; `-O` is the pinned wasm-opt stage;
`--target` is the ONE dispatch — the native targets delegate to
the self compiler's lane (`rho-self` stays the internal channel).

```bash
./build/rho build <file.rho> -o out.wasm [--set name=value] [-g] [--emit-wat]
                 [--export f]… [--no-entry] [--initial-memory P]
                 [--import-memory] [--import-module M] [-O]
                 [--target=T]   # T: wasm32/wasi | wasm32/wasi-threads
                                #    | linux/amd64 | linux/arm64 | darwin/arm64
./build/rho run   <file.rho> [--set name=value] [--no-warn] [-- arg…]
./build/rho check <file.rho> [--set name=value] [--dump-ast] [--dump-tokens] [--dump-types]
./build/rho fmt   <file.rho> [-w | --check | -o out.rho]
./build/rho test  <path>… [filter] [--timing]
./build/rho pkg   init|add|install|lock|vendor|build      # also: build/rho-pkg
./build/rho --selftest | --help | --version
```

`build` writes the wasm binary directly (boot's own serializer);
`--emit-wat` also writes the WAT text beside the output. `run` and
`test` execute the module **in boot's own in-process wasm
interpreter** — no external runtime on any default path.
Executable outputs go through a temp file + rename. Unknown flags
and malformed invocations refuse with exit 2 — nothing is silently
swallowed. Diagnostics are **errors only**; the two advisory lints
(`+=`, bare variant names) ride `--no-warn` and never refuse.

`fmt` is byte-stable by law (`spec/formatting.md`); the tree is
fmt-clean and gate leg 4 proves the fixpoint.

## Layout

| path | what |
| --- | --- |
| `spec/` | the language law: `syntax.md`, `type-system.md`, `module-system.md`, `formatting.md`, `spec.md` |
| `docs/` | this file, `ecosystem.md` (pkg / LSP / plugins / native), `production-plan.md`, `freeze-audit.md`, `roadmap/` (one file per phase), `status-log.md` + `status-log/` (the session log, cut into date-spanned eras) |
| `boot/` | the C seed compiler (trust root) — `src/` units, `include/` headers, plus the embedded prelude and the sha256 the std port reuses |
| `libs/compiler/` | the self-hosted compiler — `lex`, `parse`, `check`, `ir`, `fmt`, `test`, `driver`, `backends/{wasm,native}`, `battery_*.rho` (the self-side white-box suites) |
| `std/` | 12 standard packages: collections, io, json, utf8, wasm, time, rand, encoding, hash, fs, process, wasi |
| `tests/` | suites by law-area (`corpus/`, `lang/`, `diag/`, `eq/`, `ir/`, `print/`, `modsys/`, `multiline/`, `params/`, `robust/`, `std/`, `strops/`, `self/`) + `tests/canary/` (the two pinned seeds) + `tests/self/` |
| `tools/` | `gate.sh` (tiered; see the gate section below) plus the leg scripts it invokes (`fuzzleg.sh` as leg 12, `io_crossrt.sh`/`fs_crossrt.sh` as 6b/6c, `native_smoke.sh` as the tier-2 ns, `bench_gate.sh` as b0, `fmt_behavior.sh` as fb (+ `fmt_behavior_test.sh` as its instrument battery), `fmt_compare.sh` as the D2 census) and the standalone verification runners (`superdiff.sh`, `diffself.sh`, `ring.sh`, `release.sh`) + `portmap.py` / `conformance.py` |
| `parity/` | differential manifests (boot vs self host surfaces) |
| `packages/` | `prettier-plugin-rho` (embeds one compiler generation as `rho.wasm`) |
| `testdata/` | release-time fixtures |
| `wip/` | design sketches — not part of any build |

**File-size law**: no source file exceeds 2,000 lines. The law is
**currently violated** — worst `ir/lower.rho` (13.1k),
`check/lib.rho` (9.3k), `driver/lib.rho` (5.5k),
`boot/src/check_stmt.c` (5.3k), and the
native package's split-era siblings (`iselh.rho` 4.4k,
`amd64_isel.rho` 4.1k, `rt_arm64.rho` 3.8k, `arm64_isel.rho` 3.8k,
`rt_amd64.rho` 3.2k) — the repayment is staged: the first
pure-move cuts landed 2026-10-14 (`regfile.rho`, `emit.rho`,
`mn.rho`), **the whole mapped `lib.rho` seam ladder LANDED
2026-10-23 (session 86)**: `fnv.rho` before it, then `rt_arm64`,
`rt_amd64` (+`emit_io_open_amd64`), `iselh` (the gating cut — the
shared selector state, both ISAs' emit helpers, the pm twins,
`row_w`/`is_row`; 126 private fns went `pub` at the cut), the
entry stubs + `pair_tail_ok` join, and the isel bodies
(`amd64_isel.rho`/`arm64_isel.rho`) — `lib.rho` is the facade at
942 lines, every cut a pure move proven by the byte pins + both
canaries + the batteries — and **`battery_native.rho` (9.8k) LEFT
the violator list 2026-10-31 (session 104)**: the 32 module-level
builders moved verbatim to `battery_native_lib.rho` (one
visibility edit, `fn`→`pub fn`, the iselh precedent) and the 151
rows split into six files (≤1,755 lines each) importing the
builders per-symbol by bare stem; the original's MID-FILE use
blocks were the split's own find — the use-list hoists WHOLE into
every file (an unused binding is harmless where a missing one is
a refusal; the first flight died at `isel_module_rt_amd64`
exactly there). THE SPLIT LAW
gained its seventh at the battery split's own gate flight: a
helpers library for a battery never sits in the battery_
namespace — the gate's suite glob is a contract, and a lib with
no test rows redded leg 2b the first full run (renamed
nbat_builders.rho). The remaining >2k native siblings need
REAL refactoring (the one-fn isel bodies, the rt dispatchers), not
moves — that is the staged-modernization wave's own work, as is
the lower/check split (the `ck`/`lw` state threads everywhere; no
pure seams remain there). New surface lands in new files.
THE SPLIT LAWS (three from the first stage, three more from the
ladder): (1) sibling files import by bare stem, `pub use` in
`lib.rho` re-exports per-symbol (the braced form binds but does
NOT re-export); (2) a module file must never share its stem with
a facade-exported TYPE on case-insensitive filesystems
(`asm.rho` vs `pub struct Asm`) — NOR, exact-case, with ANY
exported symbol (`isel_amd64.rho` shadowed the pub fn
`isel_amd64` on battery_native's item-level import: the resolver
stats the file first, interior files are package-private from
outside, and the whole battery module refused — pinned by
`tests/diag/collide_*`); (3) the first stage's mapped seams;
(4) siblings may import siblings (spec §4) but NEVER their own
facade — helper layers move BEFORE the bodies that call them;
(5) the leaf test for a candidate band is a comment-AND-string-
stripped scan: refusal-message strings ("isel_amd64: not a gpr")
read as calls in a naive grep and fake a dependency edge;
(6) `rho fmt` prints to stdout — the fixpoint check compares
stdout, never mtime.

**Docs size law** (the `D1` split, 2026-10-11): `TODO.md` was a
9,107-line monolith and is now an index; the same 2,000-line law binds
the docs, cut at real seams (phase boundary, session-date boundary).
After any roadmap edit, check the map's links and the docs sizes by
hand (or with the guard row `D3`, once it lands).

## The dev-efficiency ledger (2026-10-14, session 49's review)

The measured taxes and the standing decisions, so the next review
does not re-derive them:

- **fmt is superlinear in file size** (CLOSED 2026-11-05,
  session 124: the root was line_of — fmt.c rescanned the whole
  source from its start on EVERY span lookup, O(text) per node
  over O(nodes) spans). The fix: the newline-offset index built
  once per text (the owner-pointer guard rebuilding on a text
  change — the fmt verb walks many files per process),
  binary-searched per lookup. par.rho (the 321.7k worst) went
  0.94s → 0.03s (31x), the fixpoint byte-identical over every
  tracked .rho (`fmt -o` drifted nothing). The 2026-10-14
  numbers (17.0k → 12.6s) had already fallen ~200x to the
  interpreter's perf arcs; the residual tail named at the
  2026-11-04 re-measure was this seat whole.
- **The kernel-surface inventory gap (the k.strequal class)**: a
  wasm kernel fn with no native-lane test row is a SILENTLY
  missing native rt fn — linux refused string equality at the
  isel gate because no native test had ever exercised it. The
  law: every kernel family the lower can emit needs (a) its
  native rt seats on all lanes it may reach, (b) a battery row
  pinning the bytes, and (c) at least one E2E source test per
  lane that can exec. The wasm KIds list vs the native rt table
  is the checklist (audited clean at session 56: the weak family
  — wretain/weak_get/wrelease, native73 + the battery byte row —
  and the eq/hash engines close the last named rows; the fnv_i32/
  i64/f32/f64 arms fold inline, only fnv_bool/fnv_str ride rt
  calls; the law stands guard for every future family).
- **The smoke's leg 3 wall time** (~20-30 min): every native test
  × 2 arches through the interpreted self compiler (~8-10s per
  build). Inherent to the pre-native self-hosted lane; the
  repayment arrives with N1.x itself (a native rho-self compiles
  in ~ms). Do NOT "optimize" the smoke by caching artifacts —
  the fresh interpret per probe is the differential's honesty.
- **The "idiomatic rewrite vs port" question** (asked again this
  session): the self compiler mirrors boot's structure ON
  PURPOSE — the byte-parity pins (legs 10/11/13: tokens, AST,
  types) force it, and they are what makes the differential
  floor cheap and trustworthy while the language moves. The
  staged plan stands: modernize AFTER 0.3.0, folded into the
  file-size repayment (first cuts landed 2026-10-14), dropping
  parity pins only when a row's law is covered by behavior tests
  instead.

## The gate — `make test` (`tools/gate.sh`, tiered)

The gate is tiered (W.R20): `RHO_GATE_TIER` ∈ {0, 1, 2}, default
**0** — the everyday gate, budgeted under ten minutes. Tiers are
cumulative; a leg above the tier prints `SKIP (tier N)` with its
reason and passes. `RHO_GATE_ONLY="id,…"` runs exactly those legs
(the iteration affordance — never a CI answer), and
`RHO_GATE_LIST=1` prints the plan. `docs/targets.md` §2–§5 owns
which target's rows run in which tier.

| leg | tier | what it holds |
| --- | --- | --- |
| 1 | 0 | rebuild from C sources + `rho --selftest` (refuses while a native ring flight is live) |
| 2 | 0 | `rho test tests` (the suites) |
| 2b | 0 | the self-side white-box blocks (`battery_*.rho`) |
| 2i–2q | 0 | the sandbox E2E legs — the self module (built **once**, shared) compiles the native fixtures through wasmtime; the exec oracles ride tier 1, the docker twins tier 2 |
| 2e | 0 | the self `fmt` over the whole tree — **batched**: one interpreter process per 45-file chunk, four lanes (the fixpoint law whole inside `driver.fmt_file`) |
| 4 | 0 | the fmt fixpoint |
| 2jc / 2kl / 2h | 0 | the CLI golden rows / the LSP seats / the editor plugins |
| 7 / 9 / 9c / 14 / fb | 0 | the static guards: conformance map, port map, seat law, docs structure; fmt behavior + authored-surface preservation, including the instrument's positive/negative battery (14s measured) |
| b0 | 0 | the budget benches (n-body + json against `tools/bench_gate_baseline.txt`) |
| 2c / 2r | 1 | `wasm-validate` over self-built / every boot-built module |
| 2d / 2f / 2g | 1 | the self re-host, the self determinism canary, the symbol policy |
| 3 / 8 | 1 | the boot determinism canary / dump determinism |
| 5 / 6 | 1 | `wasm-validate` over every emitted binary / the wasmtime corpus |
| 6b / 6c | 1 | `std.io` / `std.fs` across both runtimes |
| 9b / 10 / 11 / 12 / 13 | 1 | the ABI records law; self lexer / parser / checker dump parity; truncation fuzz |
| 17 | 1 | the lldb debug seat |
| 2mx / ns | 2 | the native cross-matrix (the dylib + dlnx smokes); the ELF demo smoke (measured >900s under load — release class) |
| 15 / 15b / 16 | 2 | the ring family over the parked child |

Every leg is time-capped; no unbounded waits. **Not gate legs, but
run as release verification**: `tools/superdiff.sh` (the cross-
compiler corpus column), `tools/ring.sh` (the self-host ring) and
`tools/native_smoke.sh`. **The fast self road**:
`tools/self_mirror.sh <file.rho> [--run]` builds one source
through the SELF compiler without the selfcli channel — boot
compiles a one-off driver, wasmtime runs it (seconds, no lock, no
interpreter fuel/pool budgets), and the strict engine checks the
compiler's own emitted bytes along the way (the frozen-literal
width defect was visible ONLY on this road). Flags:
`--native` (darwin-arm64, `--run` execs the binary on the host),
`--in-place` (build where the source lives — module resolution
is importer-dir relative), `--big` (the wasmtime flags below).

### The mirror road's three memory laws (session 57's hunt)

The child-scale mirror build (the self compiler building ITSELF)
refuses on the wasm road today; the hunt isolated three laws,
all measured on the mac host under `wasmtime run`:

- **The lazy-JIT law**: wasmtime compiles each wasm fn on FIRST
  CALL — a run's peak RSS is the cranelift working set of the
  CALLED fns, not the whole module. A hello-scale mirror build
  peaks ~205 MiB while an early-exit run of the same 1.9 MB
  driver peaks 36 MiB. At the default opt-level the child-scale
  build's JIT alone passes 2 GiB; `--big` rides
  `-O opt-level=0 -O regalloc-algorithm=single-pass` (peak
  2.24 → 1.48 GiB, death 60s → 173s) plus
  `-W max-wasm-stack=1GiB` (the check walk's ~1600-frame
  recursion traps "call stack exhausted" at opt-level=0's
  fatter frames otherwise — the interpreted road's pool raise
  has a wasmtime twin).
- **The 2 GiB signed-heap ceiling — FIXED (the unsigned heap
  law, session 57)**: the rt's grow math was i32-SIGNED (`need
  > end`, `need - end`, shr 16); past 2^31 `need` flipped
  negative, the grow was SKIPPED, and the handed-out block wrote
  one-past-the-end — an OOB trap, not the spec's defined "out of
  memory" panic (proved by a held-blocks probe faulting at
  exactly `linear memory of size`; the child-scale self build
  died there on BOTH roads). THE FIX (boot kernel.c's build_alloc
  + the kernel_core.rho twin, byte-law-identical): every
  ADDRESS-ORDER compare is now UNSIGNED (the grow condition, the
  page-count shift, the reuse zero-loop), plus an entry guard —
  a single block at or past 0x7FFF0000 refuses cleanly (the
  i32 header words cannot describe it; the heap may span
  [0, 4 GiB), a block may not cross 2^31). Proofs:
  `tools/heap_law.sh` (a 2.1 GiB total heap runs clean on both
  roads — RAM-gated, fuel-budgeted on the interp lane) and
  corpus 095 (the single-block ceiling's clean panic, cheap on
  every road). The pool-boundary tests were already unsigned
  (defect 78's lesson); only the allocator's three sites
  predated the discipline.
- **The high-water law**: wasm memory never shrinks, so the rt
  heap's high-water is CUMULATIVE allocation minus reuse — the
  child build passes 2 GiB of churn while its LIVE set (the
  interpreted road's RSS) sits at ~0.6 GiB peak and falls
  between phases. The unsigned law raises the ceiling to the
  wasm32 max (4 GiB); churn past that needed the registered
  allocator cut — **LANDED (the class ladder, session 58)**: the
  free-list size classes climb geometrically to 2 MiB (35
  classes; the B6 table stopped at 2048, so every block past
  2 KiB was over-class — its death leaked, every growth rung
  bumped fresh). Same-class growth ladders (Vec doublings,
  builder buffers) now recycle each other's deaths; blocks past
  2 MiB stay over-class (few, huge, fine). Proof:
  `tools/class_ladder.sh` — 4 GiB of one-class churn under
  wasmtime on a flat heap (red on a scratch 15-class build: the
  defined OOM refusal at the wasm32 ceiling); integrity rides
  corpus 096 and the kernel_battery state-table pin.

## Testing law

- **Every commit carries its tests, and they pass.** A red test
  blocks the commit; no skipped or known-failure markers, ever.
- Corpus goldens are **regenerated from the seed**, never
  hand-written; the runner judges stdout byte-exact + exit code.
- Diagnostic fixtures carry `// expect:` substrings; the harness
  checks both the failure and the message.
- **Determinism**: the same input twice must produce byte-identical
  output — two pinned canaries (`tests/canary/seed.wasm` for boot,
  `seed.self.wasm` for the self compiler) plus leg 2f.
- **External legs are required development dependencies**:
  `wasm-validate` over every emitted binary, and a `wasmtime` run of
  the corpus (6b/6c are cross-runtime for std.io/std.fs). The
  in-process interpreter is lenient by design — it has let invalid
  modules through more than once (defects 93/101/102 were all
  caught by `wasm-validate`, not by it).
- **Fuzzing is twin-differential where it can be**: a semantic
  pair where one side defeats the syntactic matcher (e.g. `len(s)`
  vs `len(s) + 0`, so one build eliminates a check and the other
  keeps it) — stdout + exit must agree. Six such rows ride the
  checker (`tools/fuzzleg.sh` covers parser truncation).
- **Property suites** (`tests/std/props*.rho`) run deterministic-LCG
  random families — they are what found defect 99 (a use-after-free
  in the self lowering) and defect 100 (json decimal misrounding).
- New features are written **probe-matrix-first**: the behavior
  matrix runs on both compilers before any pin is written, and the
  pins come from the observed matrix.

## Reference project

The previous implementation (`~/Developer/ningh-o/monorepo/rho`) is
reference only: its specs and corpus programs may be consulted and
adapted (test data), but **no implementation code is ever copied**.

## The dev-efficiency ledger, session 51's additions (2026-10-15)

The session's review findings, extending the ledger above (F1–F8 as
registered in the status log; each landed fix carries its own roadmap entry):

- **F8 — the untested surface is where the P0s hide**: multi-ref structs
  segfaulted on amd64 / refused on arm64 for the WHOLE row arc because no
  battery row pinned Ref memory forms. The kernel-surface law above
  generalizes: EVERY IR op the lower can emit needs a byte pin, not just
  kernel families. The ref-width row is the template.
- **F6 — the two isels must agree on register-file law**: the arm64 isel
  excluded callee-saved regs from allocation, the amd64 one did not, and no
  test could see the difference until an rt fn's unsaved park met a
  high-pressure fn. Cross-isel LAW parity (not just byte parity) needs its
  own review row whenever one isel gains a rule.
- **F7 — the gate's own coverage can rot**: the fmt legs' globs missed
  every two-star backend sibling from the split era (fixed; the gate now
  covers `libs/compiler/*/*/*.rho`). Lesson: when a directory gets deeper,
  grep the gate's file lists for the old depth.
- **F3 (measured now)**: one `rho-self` invocation costs ~10s wall for a
  small file (the interpreted self compiler compiling itself first). The
  smoke's ~76 sequential builds ≈ the whole ~25 min wall. A batch-request
  mode for zz_selfcli (one process, many requests) would cut it ~4× without
  touching boot — registered as the candidate, deliberately NOT taken while
  the differential's honesty depends on fresh interprets (see the ledger
  above); revisit when the smoke exceeds ~40 min.
- **The selfcli.txt collision law re-hit** (again): never run rho-self
  while another rho-self consumer (the smoke, a parity leg) is live. The
  request file is one global; concurrent writers corrupt each other silently.
  **RESOLVED 2026-10-15**: the law went structural — the wrapper and
  ring.sh's grandchild ride `tools/selfcli_lock.sh` (an atomic mkdir with
  pid-liveness stale healing and a bounded loud timeout); the old rule
  retires to "expect serialization, not corruption". Proof:
  `tools/selfcli_collision_test.sh` (3 rows).
- **battery fuel law**: battery rows build WHOLE source files through the
  interpreter — the 8i row builds native7 (2KB image) fine, but keep new
  E2E rows companioned with a minimal pin when they grow (native55→57
  precedent; native58/59 are small enough as-is).

## The dev-efficiency ledger, session 52's additions (2026-10-15)

Extending the same ledger (F-numbers continue):

- **F9 — an rt fn without an exec row is untested by definition**: the eq
  engine's draft carried TWELVE defects, the first of which (a leftover
  bisect bail) made `k.eq` return "always equal" — the very first exec
  caught it. 900 lines of hand-asm had zero behavioral coverage and zero
  byte pins. The landing protocol for every new rt family: (1) the minimal
  exec probe runs BEFORE the family joins the dispatcher, (2) the battery
  byte row lands in the same commit.
- **F10 — a law re-derived per lane drifts (the parity-drift class)**: the
  walker field classification lived in three places — boot's C
  (`ty_is_rc` guard), the self wasm gen, the self native synth — and both
  self lanes released enum-field tag words as refs while boot skipped
  them. No differential caught it because the canary's OUTPUT doesn't
  observe a leak, and wasm masked the crash (low addresses mapped). The
  fix hoisted the law into ONE place (Layout.walk_acts_for in lay.rho);
  both walker synths replay the act list. LESSON: when a rule is
  re-derived per consumer, hoist it into the shared layer the consumers
  already read (Layouts), never fix one lane's copy.
- **F11 — a flag-safety law must be grepped across sibling lanes the same
  cut**: the xor-sets-ZF disease (the zeroing xor between a flag-setter
  and its setcc) was caught and fixed on the FLOAT lane (ucomiss) in an
  earlier session; the INTEGER lane carried the identical defect standing
  — every materialized int compare was wrong on native amd64 since the
  isel's birth. When a correctness law lands on one lane, audit the
  sibling lanes for the same idiom before closing the cut.
- **F12 — hand-asm needs the disassembler in the loop**: this session's
  debug arc (12 defects) alternated exec-crash → docker objdump → byte
  decode by hand. The expensive mistakes were all ENCODING-level (REX
  bits naming the wrong register, the 2B-vs-29 sub operand-seat swap,
  modrm mod bits). Two registered mitigations: (a) a `--dump-rt` verb
  printing each rt fn's bytes with per-instruction annotations (the mn_
  layer knows the forms it emits), so a review reads the disassembly
  without docker; (b) the mn_ layer should own add/sub operand ORDER
  (`mn_sub_rr(dst, src)` choosing 29/2B itself) so a call site cannot
  swap the seats.

- **F13 — key the width on the lane's own claim, not the arriving operand**: three
  sibling defects in one arc — the f32 field stores keyed their width on the VALUE's
  lane (an f64 const wrote 8 bytes into the 4-byte field), the arm64 f32 loads always
  rode the D form (correct only when 8-aligned, by the low-half luck), and the enum
  payload's wide lane trusted an imm12-scaled form the layout could misalign. At a
  memory boundary the IR TYPE is the authority; the operand's register class is an
  accident of how it got there. The twin audit law: when the shape lands on one isel,
  grep the sibling isel for the same idiom the same cut (the both-spilled store law
  was arm64-first-caught and existed verbatim on amd64).
- **F14 — a layout-dependent fault is still a fault (the gdb law)**: the stamp-seat
  segfault passed under gdb and faulted when run direct, flipped by an stdout
  redirection changing the stack layout. "It works in the debugger" is not a signal
  either way — reproduce BOTH layouts before declaring victory, and catch the faulting
  PC (docker + apk gdb on the alpine image) instead of bisecting source sections.

- **F15 — never hand-compute an encoding constant; derive it and verify it the same step**:
  the arm64 EOR base was wrong twice (0xCB.. is SUB, and the first "fix" was another wrong
  decimal). Every raw-constant emission gets `python3 -c 'print(0x...)'` (or the equivalent)
  AT THE WRITE, and the battery row pins the word — the disassembler's decode ('ror #61') is
  the tell that a constant is fiction.
- **F16 — a BL is a control-flow edge, not a call**: on arm64 the BL writes x30 and any fn
  that BLs without parking x30 returns into its own middle. The audit rule for every rt fn
  with a call: park at entry, restore at EVERY ret. The same class on amd64 is invisible
  (call pushes the address) — ported code must re-audit the ABI, not just the bytes.
- **F17 — a green E2E row is not a proof; design the probe that observes the corrupted
  band**: the amd64 eq grow re-based sp to the bare newbase (the correct value computed in
  rdi, then a stale rax stored — a dead-register bug), and native60's w90 growth row passed
  BOTH sides anyway: `w1==w1` is all-equal so TRUE regardless of the walk, and `w1==w2` ran
  inside the already-grown 4096-byte region where no second grow fires. The corruption was
  invisible to the exact rows written to pin it, and the session-52 explanation ("the layout
  absorbed the window") was a hypothesis, not a finding — the disassembler caught the real
  defect in one look (F12 again). The law: when a boundary/growth discipline lands, the exec
  probe must (a) cross the boundary in its FIRST run over fresh state, and (b) place the
  distinguishing mismatch in the band the corruption clobbers — here m0, whose worklist
  entry sits at the region head where the mis-rebased pushes land. Red rc 99 pre-fix, green
  42 post-fix; native64.rho is the permanent row.

## The file-size repayment's seam map, session 125 (2026-11-05)

Three seams landed this window (driver/native + driver/synth +
check/wr5, all pure moves; the module-order law in session 125's
log entry). The map for the NEXT cuts, by the files' own section
markers:

- **lower.rho (15,103)** — five real seams: the head (ty maps,
  entries, scopes, statements; ~2,500), the expression family
  (expressions + closures + struct refs + the S1.3/aggregate
  conversions + enum fields + dispatch/hash/eq; ~5,000), the
  string/slice/format family (~2,240), the index/enum/match/
  tuple/array family (~4,120), and calls (~1,060). The closures
  block (3,134..4,449) is the sharpest single seam — a coherent
  subsystem with a narrow entry surface.
- **check/lib.rho (7,004, post-wr5)** — the instantiate family
  (1,651..2,171), the ty engines (call_ty/intrinsic_ty/method_ty/
  field_ty, 3,158..5,254) and the module/check tail (9,146+).
- **par.rho (7,655)** — the flatten/plan family vs the fork
  protocol vs the shared rewrite tail; the newest file, coupling
  freshest — cut last.

THE MODULE-ORDER LAW (the arc's own find, applies to every cut
above): a package-internal split is byte-INERT when the glue
`use` lines load the new module before its callers (the driver
splits proved it, the embedded-compiler wasm sha unmoved), and
byte-VISIBLE when the moved family rides the module stream past
its siblings (the wr5 family's emission seats relocated — lawful,
same total bytes, the canary naming it before landing). The
embedded-compiler wasm build (make
packages/prettier-plugin-rho/rho.wasm) is the standing witness
for every future cut; seed.wasm/seed.self.wasm never move on a
compiler-source split (they compile other programs).

## Session 126 (2026-11-05, later) — the map resolved: five cuts landed, the law completed, the ceiling measured

The seam map above resolved this session. FIVE pure-move cuts
landed (each its own commit, batteries green on every one):
lower→lower_tymap (the Ty→IrTy maps), par→par_types+par_mint+
par_skip (7,656→4,517), synth→synth_walk+synth_pool (3,950→
1,503+1,976+919), irser→irser_codec (2,921→1,067+1,926), and
passes→passes_base+passes_fold+passes_tail (2,318→274+437+477+
1,285). The embedded-compiler canary walked 5fb28d07 → 4e53832d
(par, byte-visible) → UNMOVED through synth → 04c0c5a4 (irser)
→ 4ce91ae6 (passes).

**THE MODULE-ORDER LAW, COMPLETED** (three measured experiments —
a glue move inside check/lib.rho, a cut with glue at the seam,
and a filename rename that did NOT move the seats): the loader is
a **pre-order DFS — a module's fns emit as ONE CONTIGUOUS BLOCK
the moment its load STARTS, BEFORE its own use lines process**.
Consequences: (1) only a HEAD cut of a file can be byte-inert
(the family sits ahead of the remainder's fns; the tymap and
synth cuts proved it twice — synth's tail glue loads the two new
modules in the original family order, sha unmoved); (2) a
mid-file cut is ALWAYS a lawful byte-visible relocation — the
family's block can never interleave back inside the remainder's
block (the wr5 split's 423k move, finally explained); (3) the new
module's use block must be MINIMAL — only seats already loaded at
its discovery point (the battery split's hoist-the-whole-use-list
trick would pull siblings early and relocate them); (4) filename
sort order is IRRELEVANT to emission (the lzz rename proved it).

**THE NO-CYCLE CEILING** (rho refuses use cycles — named by the
loader at the first attempt): a family can move only if it never
calls back into the remainder. The Tarjan sweep over every big
file: **lower.rho's largest SCC is 62 fns / 8,577 lines and 221
of its 230 fns are reachable from low_expr** — the statement/
expression/closure/match/call families are ONE mutually-recursive
web; **check/lib.rho's largest SCC is 20 fns / 4,646 lines** —
the same shape. The seam map's remaining lower/check seams are
DEAD for pure moves (only newline_offsets and model_bin_sub are
below the knot); repaying them needs the staged-modernization
wave (real refactoring — phase-separating the ck/lw threads),
not cuts. By contrast **par.rho, synth.rho, irser.rho,
passes.rho, lay.rho are DAGs** (largest SCC ≤ 5) — pure-move
splittable, and now split. **THE TABLE LAW** (the passes cut's
find): a dispatch table that references every pass fn can only
live in the module that loads LAST — it rides the tail beside
the passes it names.

What remains over the 2,000 law: lower.rho 14,848 + check/lib.rho
7,004 + par.rho 4,517 (the 3,437-line build_native_os_par entry
fn is each file's wall — giant FNs, not module layout; the
refactoring wave's own work), the native package's isel/rt
siblings (one-fn isel bodies — the same wave), and boot's
check_stmt.c. New surface lands in new files. The driver facade
left the list the same night (driver_dump.rho took the dump
renderers whole, 2,685 → 1,225 + 1,710, canary 95ab6f66 — the
facade-re-export belt: a moved pub seat an outside module
reaches QUALIFIED needs its own pub use line, battery_front's
driver.kind_name named the first flight's miss).

**lay.rho left the list the same night** (the last DAG file):
lay_ser.rho took the ELay record + its ser family (2,010 →
1,830 + 206; every ir-package file under the law; canary walked
to a0aeef64 — the facade-order experiment on that cut measured
the discovery rule twice more: head glue inside a file pulls the
new module AFTER that file's fns, a facade line before the
file's first reference pulls it before the earlier siblings —
neither slots inside a file's block, the contiguous-block law's
corollary). The window's close-out witnesses, all green: the
full battery set 485/485 across 22 files, the suites 478/478,
the seed canary byte-identical with its digest pinned (the
splits move the compiler's OWN bytes, never a compiled child's),
tier B over the whole compiler tree, the plugin byte-identity
tests (prettier + vite), and wasm-validate over the canary.

**The native package's split-era siblings followed the same
night** (three more cuts, the ledger's "needs REAL refactoring"
claim half-retired): rt_arm64 → num/flt/os/pt/mac + the
dispatchers (4,963 → 209 beside 1,571 + 556 + 671 + 987 +
1,506), rt_amd64 → num/flt/os/pt + the facade dispatcher (3,735
→ 151 beside 1,152 + 1,188 + 649 + 1,028 — first flight built
green), iselh → f32/row/sel + the base helpers (4,464 → 457
beside 1,635 + 282 + 2,322), and driver/lib → driver_dump
(2,685 → 1,225 + 1,710). THE CLUSTER TEST, the cuts' own tool:
before cutting a family out, measure the cluster [the table +
its callees] — rt_arm64's dispatcher+seed+mac_seed+class-table
cluster is 2,246 lines, so the five-way separates the two seeds
along their one edge and parks the shared flag at the OS leaf
(the only acyclic home). THE REMAINING WALLS, all one shape —
GIANT FNs or SCCs, not module layout: lower.rho 14,846 (the
62-fn knot), check/lib.rho 7,004 (the 20-fn knot), par.rho
4,517 (the 3,437-line entry fn), amd64_isel 4,958 (isel_one at
4,754 lines), arm64_isel 4,775 (its twin), iselh_sel 2,322 (the
selector/resolver/arm64-helper SCC — three flight boundaries
each cycled through mutual edges the fn names hid).  All six are
the staged-modernization wave's own register.

**THE REGISTER'S RE-MEASURE (session 127, 2026-11-06): the
"every other source file under the law" claim above was FALSE.**
Seven rho files and two boot C files sat over the 2,000 line the
night it was written: ckcache 2,905, check/wr5 2,822 (the split
window's own product, landed over), wasm/run 2,703,
zz_native_demo 2,624 (the smoke leg's ELF driver), parse/pexpr
2,374, wasm/irgen_base 2,129, battery_native 2,067 (batteries
ride the law — session 104's split is the precedent), and on the
boot side interp.c 2,689 + emit.c 2,138 beside the named
check_stmt.c 5,427 (checktest.c 3,218 is a test driver, named
here for the record). The convention the register actually kept:
over-limit files are tolerated ONLY mid-arc — the staged
repayment's own working state; these nine were UNREGISTERED
overage, the repayment's own backlog, pure-move candidates
pending each file's DAG check (the no-cycle ceiling law).

**The backlog's first cut landed the same night** (session 127):
the wasm irgen knot — gen_one/gen_body/gen_inst + the call
family and their body helpers (irgen_base's lines 757–2129,
verbatim) — rides its own module **irgen_gen.rho** (1,415 ln),
every edge pointing down into irgen_base's Gen state and emit
family; nothing left in irgen_base calls back up (the DAG
check), and NO GLUE sits in irgen_base at all — irgen.rho's use
block loads the knot module directly, its lines placed AHEAD of
`use irgen_base;` so the knot's emission block lands ahead of
the base family's (the module-order law: a use line's position
is the load point). irgen_base.rho 2,129 → 756, back at its
0c0712d charter (the base layer + emit family). Witnesses:
embedded-compiler wasm ab8975a4 → 5e6eba9f, SAME TOTAL BYTES
(4,651,715 — the lawful same-total relocation class, wr5's);
seed AND seed.self canaries byte-identical; battery_irgen 7/7,
battery_wasm 15/15, battery_wasm_v2 12/12, battery_selfrun
29/29; all three touched files at fmt fixpoint.

**The second cut** (same night): the parse head-carve —
**pexpr_model.rho** (787) takes the AST model (NodeKind/Node/
GParam/Param/Field/VariantDef/ParsedFile), the P cursor
plumbing, and the type/generics/params grammar verbatim;
pexpr.rho 2,374 → 1,617 (the statement/expression/pattern
families). ZERO back edges (the DAG check), the facade loads it
ahead of pexpr with the deps pre-loaded from the facade's own
use block — the tymap head-cut recipe, and it held: the
embedded canary BYTE-IDENTICAL (5e6eba9f — no relocation at
all), typarity 183/183, battery_front 54/54 + battery_stmt
50/50 + battery_selfrun_opt 10/10.

**Cuts three through six** (same night, same window): run_host
(run.rho 2,703 → 1,867 + 874 — the executor state + primitives
+ the WASI host family; THE TYPE-EDGE LAW: Exe embeds
Vec[FileEnt], so state rides WITH host or the loader refuses
the type cycle); ckcache_replay (ckcache.rho 2,905 → 1,790 +
1,146 — the record rows, the C-3.1 undo journal, stamp_rows,
the ginst keys, rec_replay; THE FACADE-BELT LIMIT: pub use is
legal only in a package facade, so moved pub seats re-point at
their one outside importer); the fmt tier-B blind spot closed
one level up (top-level libs/compiler/*.rho matched no glob —
ckcache and nbat_builders had drifted the parasm way; glob
grown, files formatted, canary byte-identical through the
reformat); and wr5's own second and third cuts (wr5_oin 659 +
wr5_cw 725; wr5.rho 2,822 → 1,478 UNDER the law; THE SYMS LAW:
a check sibling imports shared types from the defining module
(syms.Ck), never the facade — the facade loads the siblings,
the sibling's facade import is the cycle the loader names).
Every cut: same-total relocation (the wr5 class) or inert, the
seed and seed.self canaries byte-identical throughout, its
batteries green, fmt fixpoint on every touched file.

**Cuts seven and eight closed the backlog whole** (same
window): zz_native_demo_bodies (the demo driver's 26 body
builders out; the smoke's contract is the driver's OUTPUT and
108,217 lines compared byte-identical) and battery_native_v7
(the five N1.d2 debug rows, session 104's band convention,
36/36 + 5/5). THE BACKLOG'S CLOSE-OUT MEASURE: the rho tree now
carries exactly the six REGISTERED walls over the 2,000 law —
lower 14,846, check/lib 7,004, amd64_isel 4,996, arm64_isel
4,824, par 4,517, iselh_sel 2,321 (all giant-fn/SCC shape, the
staged-modernization wave's own register) — every other rho
file under the law. The boot side keeps check_stmt.c 5,427
(registered), checktest.c 3,218 (test driver), interp.c 2,689
and emit.c 2,138 — C-side cuts for a later window.

**The par wall fell the same window** (ea39156 + d8539d0 +
688edc9 + 81a8fc2): the 3,409-line pyramid entry is now a
family — par.rho 276 (the load/check shell, UNDER the law
whole) + par_body 281 (the ckr gate) + par_workers 1,024 (the
w1/warm/wave workers with the iprobe probes and par_items) +
par_link 778 (the isel/link arch tail) + par_main 3,141 (the
build main phase, STAGED — the registered remainder). THE
CONTINUATION METHOD: a nested Result-match pyramid unwraps as
one-shot continuation fns (the Ok-arm's body rides its own fn
verbatim; the shell closes the cascade itself — THE MATCH-CLOSE
LAW: a match's closing brace takes no comma, arms do), each
pull following the compiler's own refusals until the family
settles (the cycle law arbitrated every home). THE GRAPH LAW:
modsys.load's Ok payload is Graph, not Module. THE MEASURED
CTX FINDING: the isel walks shared seven values and plain
params won; par_link's tail shares TWENTY-FOUR and the head
PRODUCES forward-flowing state — par_main's remainder needs a
build-state struct + out-rows (the AllocOutArm pattern), the
registered method for the next window. Every cut witnessed:
battery_inc 9/9 + battery_irser 9/9 and the par road's
darwin-arm64 artifact BYTE-IDENTICAL through the whole chain.

**THE PARKED CUT, registered with its lead (session 127's close
of the par arc)**: the rwmac extraction (the `rwplan.len() > 0
&& mac == 1` rewrite lane, 492 ln) and the serial-lane twin
were flown to token-identical fidelity — both bodies verified
token-for-token against the pre-cut block — and the mac road's
artifact still BROKE (the isel refusing call args as non-
register values). Param-level sharing audited exhaustively:
every value the block reads is a param, every fill is a mut
param, no rebind escapes. THE LAW-LEAD, already narrowed by the probe: a
nine-line /tmp repro DISPROVED the simple element-copy
hypothesis (a plain-bound Vec param's element mutations DO
propagate — first=11, second=12, both roads share) — the
break's cause is still open; the next window hunts it with the
real failing input's isel dump before the cut re-flies.
par_main rides staged at 2,612 (the flatten/link/workers/
body/shell family all under the law); the two parked cuts take
it under when the law lands.

**THE VERDICT, CORRECTED THE SAME NIGHT (37be22f)**: there was
no compiler law. The breakage was the hunt's own corrupted
bisect state — an imperfect inline-restore left par_main
damaged between tests, and the damaged tree produced the
refusal. Re-flown from a fresh generation, BOTH cuts land
clean (par_rwmac 734 + par_serial 424, par_main 1,989) and the
family stands at EIGHT files all under the 2,000 law (276/
281/1,024/778/818/734/424/1,989), the mac road's artifact
byte-identical with both applied. THE BISECT-STATE LAW, the
real lesson: an extraction hunt that edits the tree between
its bisect legs measures its own damage — each leg must fly
from a clean regeneration, never from a hand-restore. The
nine-line probe keeps its negative result (plain-bound Vec
params share element mutations on both roads).The
nine-line probe keeps its negative result (plain-bound Vec
params share element mutations on both roads).

**THE REBIND LAW (7ef373d, found at the gate's own farseat
leg)**: a mut param shares WRITES (field and element) but
NEVER REBINDS — `pstrs = rpool.strs` inside an extracted fn
dies there; the rebinding phase answers an out-row or a return
value, the call site re-binds. THE FALSE-NEGATIVE LAW beside
it: a witness fixture that does not exercise the changed path
proves nothing (native1 carries rwplan=0 — the mac lane's
rebind path never ran — while the gate's native96 leg caught
the break in one flight).

**THE WAVE'S REGISTERED DECISION, RESOLVED BY MEASUREMENT
(session 127, the isel twins' walk cut)**: the ctx struct is
RETIRED — the "dozen top-level locals" fear does not survive
contact. The emission walk reads exactly a/f/sel/base/ivs/tgt/lp
(amd64) plus mac/any_call/lr_at/fp_off/fsz (the arm64 twin's
frame locals, threaded as plain params); the biggest arm (Cmp,
575 ln) touches a/f/sel/b/ins alone. rho's struct-by-reference
law makes plain params the context — every Asm/Sel mutation
inside an extracted fn is caller-visible with zero copying, and
the arms' internal `return Result.Err` sites thread through a
fn boundary UNCHANGED (a return inside the arm now exits the
arm fn; the call site propagates — no error-out-param, no
rewrapping). THE BARE-USE LAW, the cut's own find: `use mod;`
binds the module name for QUALIFIED calls only — a bare call
needs the per-seat line `use mod.fn;` (the parse facade's
shape). THE MUT-CALL LAW: a mut param takes `mut` at the call
site too. Both twins' emission walks now ride their own modules
(isel_emit_amd64 / isel_emit_arm64, staged over the law — the
per-arm grind is registered next, Cmp/CallFn/Call first by
size) and both DRIVER files sit under it whole: amd64_isel
4,996 → 1,849, arm64_isel 4,824 → 1,886 — the walls the wave
registered at 4,958/4,775 are repaid by the alloc + walk
extractions alone.

**The per-arm grind finished the repayment the same hour**
(b36d02c): isel_arms_amd64 (1,655 — Cmp/Call/CallFn) and
isel_arms_arm64 (1,281 — Cmp/Call/CallFn) take the walks'
biggest arms, each arm its own fn with the plain-params law
(the arm64 CallFn carries the whole frame context —
tgt/lp/mac/any_call/lr_at/fp_off/fsz beside sel/base/ivs and
the walk's bi/ii). THE LIFTED-BLOCK LAW, the grind's own find:
a trailing scoped block inside a match arm needs its ';' once
a fn's own return follows it (the parser names the two spots);
everything else rides verbatim, fmt-normalized at the boundary.
THE ISEL WALL FAMILY REPAID WHOLE — six files, every one under
the law (1,849/1,829/1,655 amd64; 1,886/1,933/1,281 arm64),
witnesses green on the final tree: native 36/36 + v7 5/5 +
macho 30/30 (the machine-code pins), both canaries
byte-identical. The wave's register then carried four walls:
lower 14,846, check/lib 7,004, par 4,517, iselh_sel 2,321.

**THE A64 CUT closed the iselh_sel wall** (2026-11-06): the
arm64 codegen helper family — every fn that emits arm64 without
touching selector state (the cond/fcond/fswap maps, regcode/
vcode, the MOVZ/MOVN/MOVK ladder, the LEA pair, the spill/
dspill/dflt frame families, the FMOV/FCMP/FBIN seats and their
flt wrappers, the slice-7b banner) — moved VERBATIM to
`iselh_a64.rho` (476 lines); iselh_sel stands at 1,880 UNDER
the law, the four importers' use rows re-pointed per-symbol.
THE STALE-HEADER FIND: the file's own header claimed "one
2,211-line SCC by three cycled flight boundaries" — the
stripped-scan of the file's own graph finds 58 fns and ZERO
intra-file cycles; the claim named the PRE-cut iselh.rho web,
and the wall was never a knot at all — a pure move was always
lawful.

**The same window took the C twin and both rho giants down a
size** (2026-11-06, the third repayment hour): boot's
check_stmt.c 5,427 → 1,142 + check_call.c 1,596 + check_pat.c
827 + check_wr5.c 1,886 (the C linker allows across TUs what
rho's no-cycle law forbids — sixteen seats promoted through
check_i.h's new split block, GuardPair lifted with them, both
canaries byte-identical); check/lib.rho 7,004 → 5,711 with
decls/audit/build/spawnsee.rho out at pure seams (the
mid-facade pub-use belt BETWEEN check_graph and ty_validate is
the carve's own find — a naive band cut steals it); and
lower.rho 14,846 → 12,490 with ir/lowhelp.rho 301 (the shared
row/layout predicate library — the bottom of the helper DAG),
ir/lowpat.rho 966 (the pattern walk + binder machinery, the
OrJoin struct riding with its family), ir/lowrow.rho 1,227
(the Eq/Hash row engine: the row comparators with their cmp
plans, the fnv folds). THE CLOSURE LAW, the lower carve's own
tool finding: a moveable family is only moveable as a CLOSED
set — every intra-lower callee of a moved fn must move too or
the new file's `use lower.X` row plus lower's `use newfile.Y`
row is a use cycle the loader refuses; the cut set grew from
34 hand-picked fns to 48 by that closure before it flew. A
SECOND lower carve the same evening, per the design row's own
pick (keep carving toward the entry seam): lowfmt.rho (the
native-fmt leaf family — nfmt_*, nb_*, the tuple show park,
the string/cat literals; NBld lifted to lowhelp where both
knot and leaves import it one-directionally — a SHARED type
sits at the layer below both), lowcap.rho (the W.0.2.3h
capability family whole — the scan, the reads/stores, the
closure width analysis; CapScan riding with it), lowwalk.rho
(the aggregate/enum row-walker family), and vec1/buf_lane/
row_base_of joining lowhelp — lower.rho 12,490 → 10,754. THE THIRD carve closed the named
remainder the same evening: lowidx.rho (elem_width_of with the
oob/bounds/addr/lane-cast family), lowloop.rho (loop_skeleton
and the whole carry machinery), lowstatic.rho (fn_value_ref,
the static/prelude resolution leaves, collect_assigned) —
lower.rho 10,754 → 10,084, ~43 moveable leaf fns left beside
the knot for future windows. THE FOURTH carve took the largest
of them the same evening: lowintr.rho (v128_subop, the
size_of/align_of answers), lowgen.rho (low_generic_target
with the tvar predicates and the GTgt struct, ext_key,
elay_for, bare_ctor_enum, cval_of, enum_row_store), lowret.rho
(the aggregate-return ret-row family), lowpeek.rho (the
match-peek release pair) — lower.rho 10,084 → 9,484, the
remaining ~24 moveable leaves the small scattered tail.
THE FIFTH carve (the next window) took that whole tail in two
cuts at pure seams, bodies VERBATIM per the closure law: cut 1,
the THEMATIC JOINS — seventeen leaves into the families they
served all along (ret_val_seat home to lowret beside the seats
it routes; pop_dead_scope to lower_state's scope stack;
impl_method_for with its ImplM struct to lowgen's resolution
family; array_elem_lanes to lowidx beside elem_width_of;
collect_cat_pieces to lowfmt's cat family; low_discard_val and
stamp_slice_walker to lowwalk, whose whole callee set was
already local; the zero_row pair and enum_eq_operand_owns to
lowrow; the six kind predicates and tiny constructors
(is_weak_ty, is_unsigned, st_name, is_row_val, ls_empty,
empty_names) to lowhelp; row_lanes_simple to lower_tymap beside
ir_ty) — lower.rho 9,484 → 9,164 with the knot untouched, and
the carve's own seven use rows retired with it (the fn/enum
names whose only callers moved; the 29 rows already dead at
HEAD stay registered below). Cut 2 lands the tail's two
homeless families beside it: lowop.rho (compound_op, is_cmp_op,
cmp_kind, narrow_shift_count — the operator mapping leaves) and
lowmetric.rho (newline_offsets, line_at, inst_count_of — the
source/IR metrics, the facade's three pub-use rows re-pointed)
— after which the moveable register stands EMPTY and lower.rho
is the knot plus its entry fns alone. THE MILESTONE THIS
CLOSES, measured on both knots the same evening: check/lib.rho
25 fns = its 20-fn SCC (4,555 body lines) + exactly the five
module-entry fns (check_all/check_module/check_src/check_src_set/
check_impl_decl, every one calling into the knot through
fn_check — zero moveable leaves, the file-layout treatment
exhausted there all along), lower.rho 68 fns = its 62-fn SCC +
the six entries — the design row's carve-toward-the-entry-seam
pick is COMPLETE whole; what remains of the modernization wave
is the registered decision itself (closure-parameter threading
vs the module-system change, decided docs-first — option (3)
an architecture decision for the 0.4.0 register at the
earliest), with both knots' blast radii now measured in hand.
THE REGISTER now: the two standing walls are lower.rho's 62-fn
SCC (8,577 body lines — the expr/stmt/loop lowering knot,
221 of 230 fns reachable from low_expr) and check/lib.rho's
20-fn SCC (5,983 span — expr_ty ↔ the typer arms ↔
stmt/block/fn_check); both are unbreakable by ANY file layout
under the no-use-cycle law (each closes through the walk's
own arms), and their repayment is the staged-modernization
wave's own register — closure-parameter threading or a
module-system change, decided docs-first. Boot's over-2k
list: checktest.c 3,218 (the test driver) alone.

**THE EMIT-FIELD SENTINEL LAW** (2026-11-06, the gate's own
catch on the carve above): the full gate went RED at leg 2b —
battery_irgen 0/7 and battery_macho 0/30, crashed children,
signal 10/11 varying — while every per-carve witness battery
(front/stmt/irser/inc/ckcache/native) ran green. The bisect
(each leg a clean worktree regeneration) pinned it to the check
carve; a standalone probe (the battery's blocks as plain fns)
reproduced it single-process under lldb: `emit_expr` reading
`L->offs[fi]` with fi = **UINT32_MAX — field_index's not-found
sentinel, UNGUARDED at emit.c's ND_FIELD site** — a wild read
16GiB past the layout table that only bit at -O2 (-O0 clean,
the classic UB signature). THREE LAYERS, all real: (1) the
unguarded sentinel — fixed with the name-fallback + loud
refusal (field names are unique within a struct; a checker
Field* from a different-but-equal decl node resolves by name,
a genuinely absent field refuses instead of reading wild);
(2) the carve's minimal-use-block computation dropped
`use modsys.Module;` from audit.rho — the name appears only
through CkGi's field types, never as text, so the identifier
intersection missed it, and the checker never needed it (types
flow through signatures) while the EMIT-side lookup did;
(3) THE ORDER-SENSITIVE AMBIGUITY HAZARD, registered open:
`ck_lookup_type_emit`'s last rung scans the graph's modules IN
LOAD ORDER and returns the FIRST hit — with two `Module` types
in one graph (modsys and std.wasm) the winner flips with any
module-order change, which is exactly what the carve's new
files did. The rungs above (the module's own view) answer
whenever the name is imported; the fallback exists for
signature-flow types with no by-name import. The fix
flown and KEPT: stamps-first at every decl-sensitive site (the
RESOLUTION LAW above); the ambiguity-REFUSAL itself was tried
and REVERTED the same hour — 'Module' is ambiguous ~180 times
per battery run through kind-only consumers (ty_is_rc answers
the same for every candidate), and refusing broke them (wasm
traps from managed values read as non-rc). The standing law:
stamps-first where decl identity matters, first-hit for
kind-only predicates, the sentinel guard turning any future
flip into a loud refusal instead of a segfault.

**THE WAVE'S DECISION ROW** (2026-11-06 evening, the carve
milestone reached the same day — both knots measured at
walk-plus-entries, the decision's own precondition): option
(1) vs option (3), the blast radii now exact. **(1) CLOSURE-
PARAMETER THREADING, measured**: the check knot's break costs
the 20-fn SCC's signatures (every mutually recursive fn gains
the body-walk capability parameter) plus 178 call sites
(check/lib.rho's own 108, the lower family's oracle calls 71
across four files — lower.rho 68, lowfmt/lowgen/lowrow one
each — beside fn_check's 6, all inside lib.rho); a one-window
mechanical cut, semantics-neutral by the byte law (the canary
must answer byte-identical), zero language change, landable on
the 0.3.x line. The lower knot (62 fns, self-contained in
lower.rho, hundreds of internal sites) is the SECOND such cut
— threadable the same way, but two-to-three windows of work.
**(3) DECLARE-THEN-EMIT MODULE CYCLES**: zero threading cost
at every split site forever, but the loader's pre-order-DFS
emission law becomes a two-phase form (declare-then-emit) on
BOTH loaders (modsys + boot's C twin), an architecture change
the register places at the 0.4.0 window AT THE EARLIEST — and
every future file split tree-wide inherits its gift. **THE
ROW'S OWN PICK, docs-first**: (1) for the CHECK knot first —
the smallest measured blast radius, the only option legal
before 0.4.0, and the threading machinery (the capability
type, the threading discipline, the byte-law witness set) is
REUSABLE for the lower knot's own cut; (3) stays REGISTERED
for the 0.4.0 window as the standing architecture gift, taken
if the register's window wants it — the two are not exclusive
(threading now does not waste the later cycle gift: the split
seams (1) creates remain the seams (3) would have made). The
check cut's entry seam is named: expr_ty + the typer arms move
BEHIND the parameter, fn_check's family stays the entry's own
side, and the capability's type lives in the layer below both
(the lower_state precedent — a shared type sits at the layer
below its every consumer). **THE CHECK KNOT BROKEN** (2026-11-06 night, the threading and
the split both landed the same evening — the decision row's stage
1 and stage 3 flown whole): stage 1 threaded the 20-fn SCC on
WalkStmt/WalkExpr capability params (the wlk name — the file's
own 'w' is the want-unwrap idiom), the twelve cross-seam seats
calling through the traits, the three public fns wrapped on the
Walk real (the 71 oracle calls and the five entries never saw
the capability); stage 3 split at the seams — check/walk.rho
(the two traits, the layer below both sides), check/exprty.rho
(the 15-fn expression side, 3,756 lines — THE NEW STANDING WALL,
the A-knot, same SCC, the next threading target), check/stmtty.rho
(the 5-fn statement side, 976 lines, UNDER the law), and
check/lib.rho itself 5,744 -> 1,189 lines — THE FIRST KNOT UNDER
THE 2,000-LINE LAW, the file-size debt's register now exactly one
wall: lower.rho's 62-fn knot (9,008) beside exprty's 15-fn A-knot
(3,756). Byte-law proof whole at every stage: both canaries
byte-identical, typarity 183/183, the suite 484/484, the
six-battery round green, fmt fixpoint on every touched file.

**THE EXPRTY A-KNOT'S OWN MAP** (measured the same night, the
next threading target's input): the 15-fn file holds a 9-fn SCC
— expr_ty_g (1,178 body lines), method_ty (793), intrinsic_ty
(613), call_ty (406), variant_ctor_ty (171), field_ty (95),
match_ty (71), printf_anchor_ok (48), else_arm_ty (6) — with a
natural second seam at the CALL FAMILY {call_ty, method_ty,
intrinsic_ty, variant_ctor_ty, printf_anchor_ok ≈ 2,031 lines}
against the CORE {expr_ty_g, match_ty, else_arm_ty, field_ty ≈
1,350}: the cross edges are expr_ty_g → {call_ty, method_ty,
variant_ctor_ty} and the family's uniform → expr_ty_g — a
WalkCall/WalkCore capability pair threads it exactly as the
knot's first break did; the 140-line instantiate family and the
mint pair ride out as closure-clean leaves the moment the
sibling-import row heals.

**THE SIBLING-IMPORT ROW SOLVED TO ITS ROOTS** (the same
night, instrumented — the loader was NEVER broken): the trace
showed every sibling use row resolving PUB on the first try;
the failures lived in the CLONE RE-CHKK's name resolution.
check2.c's instantiate_with re-checks a generic's clone at the
instantiation site with c->alt_home = home — and the alt_home
rung in ck_resolve_path covers the home's OWN fns but NOT the
home's IMPORTS: a clone body calling a sibling the home
imported refuses at every instantiating module that lacks the
row (the check knot's split made this visible overnight —
pre-split the home WAS the monolith). Boot-side fix flown: the
imports half added to the rung, miss-only, the exprty carve
building green twice (the carve + the committed tree, canary
byte-identical); SELF's twin flown in call_candidates and
REVERTED — the candidates set is pick-shaping (a rung there
changes green picks, and the naive (home,name) dedup collapsed
legitimate overloads); the self shape wants the same miss-only
discipline in resolve_path. THE FLAKY MYSTERY that grounded the
flight (held honestly): the minimal red fixture
(whomod/aux+gen + a one-call test, red on unfixed boot by
construction) ran GREEN once on the fixed binary then RED on
the same binary — an order-dependent second path (boot's
candidates lane?) or a cache effect the trace did not cover;
per the no-flaky-tests law the fix does not land unproven.
THE WALL BESIDE IT, hit through the fixed resolver on self:
the carve's clone re-check reaches the REGISTERED RUNG-(3)
ALIASING ('Vec[Ty]' vs 'Vec[T]' — the name-keyed substitution,
the S1.3-scale rework) — the inst-family carve is BLOCKED on
rung (3) exactly as the design row predicts; the carve, the
fixture, and both fixes stay parked with this map.

**THE ROW'S RE-FLIGHT, the final two data points** (the same
night, one instrument round more): (1) THE FLAKE WAS NEVER A
FLAKE — the fixed binary ran the red fixture 10/10 green with
the fallback rung firing exactly once per run; the earlier
red-after-green was a cp-restore landing in the same filesystem
second as the prior build, make's timestamp compare seeing
nothing to do — a STALE BINARY, not nondeterminism (the lesson
rides the flight instruments: force `touch` or verify the
binary after a same-second restore). (2) THE SELF TWIN'S TRUE
SHAPE = PICK-LEVEL FALLBACK: self's call lane resolves through
call_candidates (a SET, not a path) — an additive alt_home rung
there (span-guarded, never collapsing true overloads) flies the
fixture green but breaks the tree's own build through the
SAME-NAMED TWINS the split era left in the check family
(ty_gparamize twice: the rung's second candidate makes the
legal pick ambiguous); and resolve_path-level rungs do not feed
the call lane at all. The self fix wants the pick loop itself:
cur_mod's candidates first, the alt_home set consulted only
when the first pick answers zero — boot's ck_resolve_path shape
one layer up. The boot half (miss-only, deterministic, the
whole standing corpus agreeing: boot build, canary, typarity
183/183, suite 485/485 WITH the fixture row) stays parked with
it for the parity law — the row lands whole or not at all.

**THE LOADER'S SIBLING-IMPORT ROW, registered the same night**
(the exprty tail carve's flight, reverted clean): two finds.
(1) THE NAME→FILE PROBE — `use check.GInst;` (a STRUCT import)
resolves by probing check/GInst.rho, and on a case-insensitive
filesystem a new sibling file (ginst.rho) SHADOW-CAPTURES the
probe: ckcache_replay's struct import read the wrong file and
refused "package-private". Sibling filenames that case-fold
onto imported names are a live hazard class. (2) THE
SIBLING-IMPORT FAILURE — `use inst_family.X` from exprty (a
sibling module of the same package) refused "unknown function"
for every moved seat while the SAME row from check/lib.rho (the
facade) resolved clean — the check package's whole history is
facade-mediated (only lib imports siblings), so the first
sibling-to-sibling fn import hit an unexercised loader path
(exprty→walk works, but walk holds traits and the inst family
holds generic fns — the discriminating axis is unmeasured).
Both reverted green; the carve re-flies after the loader read.
**THE LAST OVER-2K FILE — CHECKTEST_WR5 CARVED (session 131,
evening)**: the repo's final overage, boot's white-box W.R5 test
driver, cut at its family seam — the while-guard family (the
check-free seats with their fuzz twins and RNG statics, 895
lines VERBATIM) moves to checktest_wr5w.c (909); checktest_wr5.c
2,385 -> 1,491. The shared harness lifts to checktest_i.h
(sh/write_file lose static, definitions stay in the wr5 TU —
interp_i.h's own cross-TU pattern), and ONE shared fuzz RNG
(wr5fs_next) rides the same header: if_guard_fuzz and the moved
while_signed_guard_fuzz draw from the same global state in the
same roster order, so the fuzz sequences are preserved exactly
(selftest 2285/0 — the roster runs the seats through the same
table). **THE 2,000-LINE LAW NOW HOLDS REPO-WIDE** — boot's C
included (largest: emit.c 1,986); the file-size register is
empty at every level.

**THE LOWER KNOT'S THIRD, FOURTH AND FINAL CUTS + THE REGISTER
CLOSES (session 131, night)**: three more cuts by the same
method, every landing byte-proven against the pin. CUT 3, the
call/intrinsic seam: twelve fns, 2,244 lines, landing in TWO
files — lowcall.rho (low_call, low_method, low_fn_value_call,
low_pack_variadic — 1,703) and lowintr.rho (the intrinsic family
whole: low_intrinsic, low_intrinsic_v128, atomic/shared,
scalar_hash, weak_get, the thread pair — lowintr 187 -> 860);
lower.rho 6,018 -> 3,789. The closure grew twice at the flight's
own finding (the "private leaves" each carry their OWN low_expr
back-edges — all twelve thread; the thread pair's only callers
are low_intrinsic — the closure law's move), and LowExprCore
gained its third seat (low_variant_ctor_w, 5 edges). The
sub-split's own law: the family whole measured 2,332 — over the
2,000 law — so the intrinsic half rides its own one-directional
import; the glue lesson: a file's self-qualified use rows must
not copy into the file itself (the loader refuses the cycle).
CUT 4, the value seam: nine fns, 1,328 lines into lowval.rho
(the field/struct lanes, the operator lanes with low_impl_lt,
the closure pair); lower.rho 3,789 -> 2,473. The capability's
fourth seat (pop_scope_effects_w — the closure pair's scope
exit); the RECEIVER-NAME law (the closure pair calls through
its own state copy lw2 — the seats thread whatever receiver the
body holds). CUT 5, the statement seam: thirteen fns, 972 lines
into lowstmt.rho (low_stmt, the block/if/loop/while/let/assign
lanes, the arm pair, the scope machinery, low_block_value);
lower.rho 2,473 -> **1,514 — the 62-fn knot FULLY BROKEN** (the
seam measured perfect: the family's only in-file cross-edge was
low_expr x15). The TAIL-SHAPE LAW, the final cut's finds: the
match-arm comma tail, the bare tail expression, the single-arg
seat call — four tail classes threaded. THE CALLTY SUB-SPLIT:
the A-knot's family file landed at 2,255 — its variant/intrinsic
half (832 lines) rides into check/varty.rho (callty 1,429,
varty 868). **THE REGISTER CLOSES: no source file in the tree
exceeds the 2,000-line law**, and the staged-modernization
wave's architecture decision is ANSWERED BY CONSTRUCTION —
option (1), closure-parameter threading. **THE DEAD-ROW SWEEP +
THE ALT_HOME LIVENESS LAW**: the splits' debris — use rows whose
only users moved — swept under the law the sweep itself found: a
home file's rows stay LIVE after a carve whenever any carved
family still names the row (clone re-checks resolve through the
home's imports — the rung cuts both ways); lower.rho measured
ZERO removable rows (all 150 naively-dead rows live for some
family), exprty retired 20. **THE SHADOW-HOME HAZARD, measured
and REGISTERED** (not pinned — the current behavior is a
refusal): a site-declared type shadowing the home's imported
type SPLITS a clone's resolution (body names resolve site-first,
the return annotation keeps the home's stamp — the mixed pair
refuses); registered for the module-system's own window.

**THE LOWER KNOT'S SECOND CUT — THE INDEX/ROW SEAM (session
131, the same evening)**: the map's index/enum/match/tuple/array
family lands in ir/lowixe.rho — low_index, low_index_store,
low_idx_slot (moved WITH the family: its only callers are the two
index lanes), the array lanes (lit/rep/ix/ix_store/eq), the tuple
lanes (lit/ix/eq), the enum/buf/impl eq lanes, and low_match: 15
fns, 1,436 lines VERBATIM (the pub marker and the threading
aside); lower.rho 7,436 -> 6,018. The capability grew its second
seat: the family's non-low_expr cross-edge was ONE call to
low_block_value — LowExprCore now carries low_block_value_w
alongside low_expr_w, and the unit real (LowCore) implements both
by direct delegation (the fmt family rides the wider bound
unchanged — a capability may carry seats its holders never call,
WalkStmt's own shape). The match-head call shape (a callee result
matched inline, `match low_idx_slot(..) {`) is the cut's own
rewrite note: the statement-tail rewrite law misses it; the two
sites thread wc before the match brace. Witnesses: canary
BYTE-IDENTICAL to the pin, suite 493/493, typarity 188/188,
battery_stmt 50/50, battery_front 54/54, selftest 2285/0, fmt
fixpoint.

**THE LOWER KNOT'S FIRST CUT — THE FMT SEAM (session 131,
later)**: the A-knot's method applied to the last wall, at its
measured-perfect seam: the fmt expression family (low_concat,
low_slice_lit, fmt_hole, nfmt_hole, nfmt_hole_b, low_fmt_call,
low_fmt_call_native — 7 fns, 1,610 lines) has exactly ONE callee
in the rest of the knot: low_expr, through 23 UNIFORM single-line
back-edges (every one `low_expr(mut lw, X, Y)`), with 4
single-line call sites inbound — the A-knot's shape with a
simpler real: low_expr carries no generics, so the capability's
real is a UNIT adapter (LowCore { } implementing LowExprCore by
calling low_expr directly — the facade Walk's own pattern,
nothing to monomorphize). THE SEAT: LowExprCore lands in
lower_state.rho (the layer below every lowering file; a trait
decl breaks no call laws) carrying the one seat low_expr_w; the
seven fns take [WC: LowExprCore](.., wc: WC) (the comma law's
single-bound shape), the 23 back-edges ride wc.low_expr_w, the
six intra-family calls pass wc, the four core sites pass
LowCore { }. THE MOVE: the family lands in ir/lowfmte.rho
(1,678 lines) with a use block COMPUTED from the bodies (58
rows, the A-knot split's own method), importing neither lower
nor the facade — lower.rho 9,026 -> 7,436, the first cut into
the 62-fn knot, both states byte-proven (the threaded tree:
canary byte-identical + suite 493/493 + typarity 188/188 before
the move; the moved tree: the same set again). The knot's
remaining seams are the map's own: the index/enum/match/tuple/
array family (~4,100) and the stmt side (946, 22 edges out /
10 in) — the same method, later windows.

**THE A-KNOT SPLIT LANDED (session 131, the threading's payoff)**:
the call family — call_ty, variant_ctor_ty, intrinsic_ty,
method_ty, printf_anchor_ok, 2,191 body lines VERBATIM — now
lives in check/callty.rho (2,255 lines with its own use block,
exactly the 52 names the bodies reference, computed not
hand-picked); exprty 3,752 -> 1,621 — **THE A-KNOT IS UNDER THE
2,000-LINE LAW**, and the file-size debt's register now holds
exactly ONE wall: lower.rho's 62-fn knot (9,026). The family
imports neither exprty nor the facade — the module-law cycle the
threading broke; the core's three call rows repoint (call_ty,
variant_ctor_ty, method_ty). THE SPLIT'S OWN FIND, THE GRAFT'S
CLOSURE LADDER: with the family re-homed, the facade's clone
re-checks run with alt_home=callty — a module that neither
declares nor imports ExprCore (the adapter is the CORE's name;
the family only receives it as a type) — so the method-lane
graft's owner lookup missed at every ladder rung (the site, the
clone home, the prelude) and the raw member bound again
('callee was not emitted'). The graft now walks the consumer's
USE CLOSURE as its last rung — defect 56's own law, the walk the
self twin's lookup_type_closure has always ridden; the self
twin needs no change (its gnames already ride the closure).
Witnesses: the canary BYTE-IDENTICAL to the pin through the
move (pure move proven — no pin refresh), suite 493/493,
typarity 188/188, battery_stmt 50/50, battery_front 54/54,
selftest 2285/0, fmt fixpoint on both files.

**THE A-KNOT THREADING FLOWN (session 131, 2026-11-07)**: the
parked threading landed whole, and the three registered laws
healed on the way — each with its own out-of-tree pin. THE SHAPE:
`WalkCore` (walk.rho, beside the two standing traits) carries the
four seats the family actually closes through, MEASURED not
assumed — expr_ty_w (the expr back-edge x51), instantiate_w +
instantiate_method_g_w + mint_generic_show_w (the inst bridge —
the parked design's block_ty_w/fn_check_w pass-throughs measured
EMPTY: every one of the family's 67 `wlk` uses is a pure
pass-through to expr_ty_g or the bridge, zero direct stmt-seat
calls, so the minimal trait is the lawful one). The real:
`ExprCore[W: WalkStmt] { wlk: W }` in exprty — the adapter
carrying the caller's wlk (no facade cycle); the five family fns
take `[WC: WalkCore](.., wc: WC)`, the 51 back-edges ride
`wc.expr_ty_w`, the five core call sites pass
`ExprCore { wlk: wlk }`. THE THREE LAWS, healed: (1) THE COMMA
LAW held as registered (single capability, single bound — the
parse shape). (2) THE LOOKUP_TYPE ALT_HOME-IMPORTS RUNG, the type
half — ck_lookup_type consulted the home's DECLS only, so the
facade's clone re-check refused "bound 'WalkCore' is not a trait"
at all five core sites; both twins (boot ck_lookup_type + the
self lookup_type) now walk the home's IMPORTS after its decls —
pinned by tests/modsys/altty (RED pre-fix: 'Pair2' is not a
struct type). (3) THE GPARAM-RECEIVER DISPATCH — root-caused to
TWO stacked defects, not one: (a) THE NESTED TEMPLATE LAW — a
targ that is an App CARRYING the caller's free variable
(ExprCore[W]) counted as bound, so pick_overload eagerly cloned
the callee INSIDE the still-generic caller; the clone (gparams
stripped, "the clone is concrete") then met the method lane's
generic_ctx guard and refused "cannot infer the type
argument(s)". The fn lane's own template law ("inside another
generic's template body a tvar target passes through") now has
its NESTED half on BOTH lanes (pick_overload + the method lane,
boot; the free-fn and method gates, self) via ty_has_tvar/
ty_has_var — pinned by tests/lang/nested_tpl_law_test (RED
pre-fix, the registered refusal verbatim). (b) THE METHOD-LANE
GRAFT — with (a) healed, the facade's family clones still bound
their seat calls to the RAW impl members ("emit: callee
'ExprCore.expr_ty_w' was not emitted"): the impl-bodies pass
grafts owner gparams onto members in the impl's HOME module, but
the facade (pre-order DFS, the package root) re-checks its Walk
tie clones BEFORE exprty's pass runs — pick_overload's §25 graft
(free-fn lane, the "consumer's impl body can check before that
pass pins the node" law) now has its METHOD-LANE twin: graft the
owner's declared gparams + the receiver stamp over fresh tvars,
idempotent with the later pass; the self twin needs none (its
method lane already rides the OWNER's decl for generic-ness, the
§25 law's own shape). WITNESSES: the canary BYTE-IDENTICAL to
the pin through the whole change (the split proof: laws-only
tree == pin, full tree == laws-only — the threading is
byte-neutral, no pin refresh), determinism twice, suite 493/493
(both new fixtures in), typarity 188/188 (both fixtures riding
the parity sweep), battery_stmt 50/50, battery_front 54/54,
selftest 2285/0, fmt fixpoint over every touched file.

**THE A-KNOT THREADING, MEASURED AND PARKED (session
130's second half)**: the call-family seam (call_ty,
variant_ctor_ty, intrinsic_ty, method_ty — the four fns, the
uniform expr_ty_g back-edge x48 + printf_anchor_ok x1 + one
block_ty_w seat) was threaded whole and REVERTED CLEAN — three
checker laws measured on the way, all registered for the next
window: (1) THE COMMA LAW — rho's generics comma is the BOUND
separator (`gparam := ident [':' bound (',' bound)*]`), so two
BOUNDED params cannot be written side by side; the single-
capability redesign ([WC: WalkCore] carrying block_ty_w and
fn_check_w as pass-through seats) is the shape that parses. (2)
THE LOOKUP_TYPE ALT_HOME-IMPORTS RUNG — a clone re-check's
TRAIT BOUNDS resolve from cur_mod (the facade at the tie) and
the alt_home rung answered DECLS only; the home's imports must
answer (the carve law's type half — ck_lookup_type + the self
twin; written and reverted with the threading, rides the same
window). (3) THE GPARAM-RECEIVER DISPATCH — a capability-typed
param's method call once resolved to the CONCRETE impl
(ExprCore.expr_ty_w with uninferable owner args) instead of the
trait seat through the bound — the bare-App-vs-TY_VAR duality
class again; the fix belongs to the bounds-dispatch lane. The
instrument lives at /tmp/thread_exprty_v2.py (leftmost-call
rewrite, string-aware parens, wlk-stripping); the threading's
adapter: ExprCore[W] carrying the caller's wlk (no facade
cycle). Canary byte-identical after the revert (proven).
**THE CARVE RE-FLOWN AND LANDED (session 130)**: the inst family
(160 lines, bodies verbatim) now lives in check/inst_family.rho;
exprty 3,888 -> 3,752. The re-flight's own find: THE ALT_HOME
IMPORTS RUNG — a clone re-check (the facade's Walk tie
instantiating expr_ty_g[Walk]) once resolved body names through
the home's DECLS only, so the moved family's names (imported by
exprty's own use block) refused 'unknown function' AT THE
FACADE; both twins now consult the home's imports in the
alt_home rung (boot ck_resolve_path + the self call_candidates
twin). Canary BYTE-IDENTICAL both sides of the move (proven
with the rung present on both).
**THE ROW'S OWN ROOTS, session 130 (2026-11-07), both roads
measured**: the discriminator was never the loader — sibling
item imports (plain AND generic fns) resolve in both compilers.
The live defects the flight brushed against: (a) a GENERIC fn
through a module binding (`use a;` + `a.f(x)`) never reached the
inference machinery — the raw signature checked args against
tvars and refused "expected 'T'" in BOTH compilers (boot's
module-qualified call arm + the self twin); LANDED the same
night — the generic rides `pick_overload`/the candidate loop,
the self lowerer replays through `low_generic_target`, and the
self inference lanes' blind `pt_is_var` rebind (which once
accepted `same_t(1, "s")` with T both i32 and string) now unifies
through `unify_into` (boot's ck_unify law). (b) THE SELF-BUILT
CANARY REGRESSION, found while witnessing (a): the check split's
facade `use stmtty.stmt_check;` made `call_candidates`
double-collect the decl (alt_home + imports) — "ambiguous call
to 'stmt_check'" — and behind it a second layer (an associated
ctor's want law). Both pre-existing at the session-129 tree
(proven by stash); the loader probe row (1) — LANDED ON BOOT the
same night: every name-derived module probe (the use
segment walk, the module/facade block, pub use's walk,
find_pkg_dir, the vendor probe) answers by the BYTE-EXACT
directory entry (readdir + d_name compare); the user-typed
entry path and the reserved std/ layout stay stat-based.
Tests: tests/diag/casefold_shadow_test (the shadow-capture
refusal reproduced RED pre-fix, verbatim: "is package-private")
+ casefold_miss (the refusal side). The SELF loader's twin is
the row's remaining open half — it needs a directory-listing
io seat (std.fs's read_dir rides the wasm extern; the
compiler's native builds cannot link it), so the shadow
fixture lives outside the typarity sweep's directories under
the std-exclusion law's own pattern.

**THE CHECK CUT REGISTERED** (the
pick's own execution, one window, atomic per the closure law):
(0) the capability type lands first at the layer below (a
check_state-shaped module: the struct of the two fn-typed
seats — the body-walk and the instantiate/fn_check bridge —
plus whatever context they carry); (1) the 20-fn SCC's
signatures gain the parameter, threaded verbatim through the
mutual recursion, the ~6 DYNAMIC call seats (the closure
bodies, the become arms, instantiate_with's fn_check bridge)
calling through the capability where the static calls stood;
(2) the 178 external call sites gain the argument (check/
lib.rho's 108 ride the local capability; the lower family's 71
oracle calls thread the capability the entries hand them);
(3) the split itself follows ONLY after the threaded tree
proves byte-identical (the canary, typarity 162/162, the whole
battery sweep) — the split is then a pure file move under the
closure law. The witnesses per step: the standing set + the
byte law twice over (before/after the split).

**THE MODERNIZATION WAVE'S DESIGN ROW** (2026-11-06, from
the repayment window's own measurements — the input map for
breaking the two standing walls): both knots are the SAME
defect shape — a mutually recursive walk (lower's low_expr ↔
low_stmt ↔ the loop/arm/field family; check's expr_ty ↔ the
typer arms ↔ stmt/block/fn_check) that rho's module system
cannot split because a USE CYCLE refuses in BOTH directions,
and each knot closes through the walk's own arms (expr_ty
calls INTO the stmt side at closure bodies and become arms;
instantiate_with calls fn_check; the stmt side calls expr_ty
everywhere). THE THREE BREAK OPTIONS, measured against
today's facts: (1) CLOSURE-PARAMETER THREADING — expr_ty
gains a body-walk capability parameter; blast radius = every
expr_ty caller INCLUDING lower.rho (the oracle calls, 14,846
lines of them) — the largest surface, zero language change;
(2) STATE-CARRIED CAPABILITY — the Ck/Lower struct carries a
closure field wired at entry; PROVEN IMPOSSIBLE as a pure
file layout (the wiring itself is the reverse edge: the entry
fn lives in the knot's own file), only viable if the ENTRY
moves to a third module that both knot-halves import — which
needs the entry's own dependencies out of the knot first
(check_module's fn_check edge is exactly such a dependency,
and it stayed for that reason in the carve); (3) THE
MODULE-SYSTEM CHANGE — allow use cycles (the C linker's own
model: boot's check_expr/check_stmt split works BECAUSE C TUs
may mutually recurse), decided docs-first against the loader's
pre-order-DFS emission law (a cycle has no emission order —
the module-order law of session 126 would need a two-phase
form: declare-then-emit, an architecture decision for the
0.4.0 register at the earliest). THE REGISTERED PICK: option
(2)-shaped — keep carving toward the entry seam until the
knot's files shrink to the walk alone, THEN decide (1) vs (3)
with the smaller blast radius in hand. The carve's own law
(the CLOSURE LAW) bounds each step.

**Boot's over-2k list emptied the same window** (2026-11-06,
evening): checktest.c 3,218 → 849 + checktest_wr5.c 2,385 —
the file-fixture white-box family (the W.R5 guard passes with
their fuzz twins, the frame-slot and cmp-steps rows,
pattern-shadow, the shared sh/write_file/next harness) cut at
a pure seam; the fifteen roster seats lost static and ride
selftest.h's split block — the check_suite table in
checktest.c still names every row. Every source file on both
sides now stands under the 2,000 law except the two measured
SCC walls (lower.rho, check/lib.rho).

**The boot C side followed the same hour** (session 127):
interp.c 2,689 → 1,379 + interp_host.c 624 + interp_load.c 692 —
the WASI host family through the NEW interp_i.h seam (the C
mirror of run_host.rho: the executor state VStack/Frame/Exe
rides the header, trap/cap_append/call_import are the whole
cross-TU contract, cap_on/g_trace_host go extern, call_import
alone loses static) and the loader family whole (Rd readers,
op_from_code, rd_instrs, wasm_load, resolve_targets). emit.c
2,138 → 1,937 + emit_row.c 214 — the layout family (slots_of/
ty_field_align/row_store_op/emit_row_store) through emit_i.h's
EXISTING seam, zero cross-edges, POOL_BASE's define promoted to
the header (shared by both TUs). The C selftest 2285/0, battery_
front 54/54 + battery_stmt 50/50 through the rebuilt
interpreter, both canaries byte-identical. The boot side's
remaining overage: check_stmt.c 5,427 (registered) and
checktest.c 3,218 (test driver).

**The wave's first three cuts flew the same night** (the method
proven on both twins): isel_precheck_amd64 (499 ln) and
isel_intervals_amd64 (435) out of isel_one_amd64, then the arm64
twins' pair (493 + 434) out of isel_one_mac_arm64 — every cut a
PURE EXTRACTION (reads f + known/base, answers base/ivs; the
emitted-machine-code pins whole on both ISAs, battery_native
41/41 + battery_macho 30/30 per cut). isel_one_amd64 4,754 ->
4,041; isel_one_mac_arm64 -> 3,678; then cuts four and five the same
night — isel_alloc_amd64 (the whole allocation phase, ~390 ln,
answering the selector) and isel_alloc_arm64 (the twin, with the
OUT-ROW RE-BIND method's first use: the twin's emission continues
the active-set sweep, so AllocOutArm carries sel/slot_needs/
lacand/lanext/laact and the call site re-binds each field to the
same bare name — the emission body untouched, zero token edits).
isel_one_amd64 4,754 -> 3,426; isel_one_mac_arm64 -> 3,498. The
prologue/params boundary has its own law (cut four's first
attempt): those sections EMIT through the assembler — they are
the emission's head, never the allocation's tail. THE WAVE'S
NEXT DECISION, registered: the remaining seams (the allocation phase, the
emission walk) share a dozen top-level locals the emission
references bare — extracting them needs a CONTEXT STRUCT (base/
ivs/sel/slot_needs/known/has_div bundled, the emission's
references rewritten s/sel\./ctx.sel\./) — a design decision to
make deliberately (the same disease the ledger names for
lower/check's ck/lw threads), not a late-night cut.

## Session 132 (2026-11-07, evening) — THE RUNG-(3) IDENTITY LAW, LANDED WHOLE (both roads)

The modernization wave's keystone correctness row closed in one
evening, four commits: **the variable-identity law — a callee's
tvars enter every unify dance under FRESH names** ('#T<n>'/
'#O<n>'; '#' never appears in a source identifier, so a fresh
key is disjoint from every caller tvar by construction). The
name-keyed substitution model regains variable identity with
ck_subst_ty and ck_unify/ty_gsub left byte-frozen.

**Boot's mechanism** (check2.c/check_call.c/check_expr.c/
check_stmt.c): a per-check counter (`Ck.tvar_seq`), three tables
per seam (ren: declared→fresh; subs: the binding table keyed
fresh, identity entry = open; back: fresh→declared — the
read-out wash), and THE PROJECTION LAW: a seam's fresh table
never crosses the seam — targs read out declared-keyed (open
positions are the declared tvar, the pre-identity
representation), bounds verify from the targs projection, the
enum payload checks substitute through the declared-keyed
rebuild (the first cut's find: the payload checks read the
outer subs and stopped substituting — six standing fixtures
red, the suite's own family the catch), and the arg's checking
want rides the declared-rendered twin so a fresh spelling can
never reach a diagnostic (the belt-and-braces split: unify key
fresh, render want declared).

**Self's mechanism** (tyutil/callty/exprty/varty/syms):
STATELESS — the binding vectors (names/tys) are POSITIONAL, so
the fresh keys live only inside the dance and every read-out
stays the declared lists unchanged. tyutil gains
ty_gparamize_fresh/fresh_tvars/ty_wash_fresh. The §25
template-ctx rebind's DOUBLE-WRAP fell at its root (the owner's
vars bind BEFORE the Self graft — the graft embeds the want's
caller-side vars, and a later name-keyed bind over the owner's
same-named gparams re-bound them: Vec.default() at want
Vec[weak[T]] read Vec[weak[weak[T]]]). The literal lanes GAINED
the unify discipline (their compares were exact-only — weaker
than boot's ck_unify; the refusal wordings stay byte-pinned).
unify_into gained the Weak/Shared/Atomic recursion arms —
boot's law mirrored, the ONE-CUT law honored: the arm and the
identity landed together (the arm alone regressed the push
through the pre-bound conflict; under fresh keys the conflict
cannot exist).

**THE ACCEPTANCE** (the design row's own): both proven failure
modes are GONE — the deref-hang's program (the push wall) and
the occurs-false-refusal's program (the want-driven default's
T := weak[T'] binding) check green on both roads with NO
deref/occurs patch at all; a fresh key cannot appear inside its
own binding, and the caller's T is never the callee's key. The
entry-deref discipline stays UNNECESSARY (registered for the
day a real program demands it).

**W.weak shape (a) rode the law in the same evening**:
std.collections.get_weak (the zero-value weak accessor, the
miss answering weak.none) lands on BOTH roads — free-generic by
the grammar's own law (a Vec method's receiver carries the
owner's bare [T]; the Vec[weak[T]] receiver binds only through
the free lane). Fixture tests/std/weak_accessor_test (bump
pinned at the measured 66272) + the floor row.

**The unblocks this carries, for the next windows**: the
sibling-import row's parked tail (the clone re-check that
reached the rung-(3) aliasing — blocked exactly as the design
row predicted — now has the identity law under it; the row
still lands whole or not at all per the parity law), the
shadow-home hazard's mixed pair (the return-annotation side
keeps the home's stamp — an identity-adjacent seam, re-measure
before flying), and every future carve's clone re-check.

Witnesses: suite 498/498, selftest 2285/0, typarity 188/188
byte-parity, battery_front 54/54 + battery_stmt 50/50, BOTH
canaries byte-identical through the whole arc (no re-pin ever —
the fresh spellings never reach any output; the self-built
canary even held through the std change — the emitter prunes
the unused accessor).

## Session 132 (2026-11-07, later) — THE SIBLING-IMPORT ROW CLOSES — the module-binding rung, both roads

The parked row's remaining half fell in one flight (the rung-(3)
unblock made the re-flight trivial): the ITEM-import rung had
landed (a clone body's unqualified call through `use a.f;`); the
MODULE-binding twin was owed — a clone body's QUALIFIED call
(`aux.aux_id(v)` through the home's `use whomod.aux;`) refused
'unknown name aux' at every instantiating site, both roads.
THE RUNG (miss-only, both roads): the qualified path's HEAD
resolves through the ALT_HOME's imports when the site's own
bindings miss — ck_resolve_path's qualified walk (boot) and
resolve_path's one-hop lane (self) — the same law as the
unqualified rungs: a clone resolves exactly as the home's own
body did; the site's own bindings answer first.

THE FORM AUDIT that came with it (the first drafts were wrong,
the spec corrected them): `use whomod.gen;` binds the MODULE
(module-system §2's module-first rule) — the unqualified
`gen_id(7)` at the site REFUSES on both roads identically
(the earlier "boot over-accepts" was a cascade-misread — boot's
first line said 'unknown function' all along), and the refusal
now has its pin: tests/diag/mod_import_unqualified_test (with
tests/diag/wrefmod — the ambdup pattern, a module dir under
tests/diag; the typarity sweep's refusal law keeps it out of
tests/modsys). Fixtures: tests/modsys/whomod (both forms —
gen_q the qualified module call, gen_u the unqualified item
call) + whomod_test green BOTH roads + the floor row.

THE PARITY FIND beside it, honest: the parked map's "flake" was
already explained (the stale-binary lesson, fa29bab); the
rung-(3) wall it named is gone (the identity law); the row's
fixture family now pins all four corners (module/item ×
qualified/unqualified). The inst-family carve the row once
blocked on has long since landed.

Witnesses: suite 500/500, selftest 2285/0, canary byte-identical,
typarity 188/188, battery_front 54/54 + battery_stmt 50/50, the
self road green on every new fixture.

## Session 132 (2026-11-07, night) — THE COVERAGE PASS over the identity law's lanes: FOUR latent defects found and healed (the edge battery)

The user-directed coverage pass over tonight's lanes (positive/
negative/edge) probed the seams at their limits and found four
PRE-EXISTING defects, all in the generic-instantiation family,
all now healed with the edge battery pinning them (tests/lang/
generic_identity_edges_test, both roads, + the floor row):

(1) BOOT'S CLONE MISSED THE TUPLE SEAT — clone_subst had no
ND_TUPLE case: a generic returning `(t, 7)` died "internal:
clone of node kind 40". (2) BOOT'S CLONE MISSED THE TUPLE
PATTERN and DROPPED THE LET'S PATTERN — ND_PAT_TUPLE absent and
ND_LET never cloned u.let_.pat: a destructuring `let (a, b) =`
inside a generic body lost its binders ("unknown name 'b'").
(3) SELF'S ty_gparamize MISSED THE TUPLE ARM — a gparam inside
(T, i32) stayed the raw nullary App and the template's ret
compare refused render-identically ('(T, i32)' does not match
'(T, i32)'); the identity law's ty_gparamize_fresh had copied
the gap and both gained the arm together. (4) SELF'S satisfies
WAS IMPL-ONLY — boot's ck_satisfies law (scalars/strings
satisfy Show and the operator traits NATIVELY; Eq's DEFAULT is
the satisfaction — §10/§15) and bounds_ok's TRANSITIVE §8 arm
(the caller's own generic parameter carries the bound) were
both missing: a bounded generic called with a default-Eq
aggregate refused "'Inner' does not satisfy 'Eq'" on self while
boot answered green — the parity hole the battery's row (3)
pinned shut. Registered beside it: Hash's default twin
(default_hash_ok) does not exist on self yet — the arm's shape
rides when it lands.

Witnesses: suite 501/501, selftest 2285/0, canary byte-identical,
battery_front 54/54, battery_stmt 50/50, the self road green on
every battery row.

## Session 132 (2026-11-07, night cont.) — WeakVec lands + THE PEEKED-OPTION OWNERSHIP ROW (the read-arm's remaining law, measured on both roads)

W.weak shape (b)'s first half: std.collections.WeakVec[T] — the
weak-view container owning the compaction law (compact/len/view/
each over a Vec[weak[T]] storage). The landing's own find, run
to ground through a nine-probe bisection: **THE PEEKED-OPTION
OWNERSHIP DEFECT** — k.weak_get retains nothing (the kernel's own
law: "the consumer's keep owns it"), so an Option[Obs] produced
by .get() claims an owned +1 its value never carried, and every
type-trusting lane over-releases one rc. THE MEASURED MAP (m10's
four-form battery, both roads identical): the INLINE
match-with-BINDER is the one balanced consumer; the inline
wildcard let / named let / wildcard match each over-release one
rc per call; ANY fn-RETURN of a peeked Option over-releases even
for binding callers. Values survive by allocator luck (no churn
between the release and the read) — the premature-reclaim class,
trigger-narrow but real, BOTH roads sharing the semantics (a
spec-level ownership question, not a compiler divergence — the
earlier "main is clean" readings were an illusion: main's temps
die after the prints). THE SEATING LAW the container landed with:
view(i) answers VIEWS (wrc-sound at every boundary); the consumer
peeks inline and binds. The two fix directions registered in the
phase row: (a) retain-at-peek + the temp-walk completion (the
uniform law, S1.3-class) or (b) origin-tracking (the peek flag on
the sem). Fixture: tests/std/weakvec_test (the whole-program rc
ledger pinned: exactly one death, survivors intact, both roads)
+ the floor row.

Witnesses: suite 502/502, canary byte-identical, battery_front
54/54, battery_stmt 50/50.

## Session 133 (2026-11-08, early) — THE SHADOW-HOME LAW LANDS: a clone's free names resolve through the home's scope first, both roads

The hazard session 131 measured and registered ("a site-declared
type shadowing the home's imported type SPLITS a clone's
resolution — body names resolve site-first, the return annotation
keeps the home's stamp") re-measured after the rung-(3) identity
law — and the re-measure found the hazard's DANGEROUS half: the
mixed-type pair refused loudly (as registered), but VALUE shadows
were a SILENT MISCOMPILE — a generic's body `seven() + 1` at a
home importing a sibling `seven` answered **101** at a site
declaring its own `seven` (100): the clone's body called the
SITE's fn through the site-first order the carve-law rungs
landed. The law that closes it, the sibling-import row's own
principle made whole: **a clone resolves exactly as the home's
own body did — the HOME's scope answers FIRST** (its decls, its
imports), the site's own bindings only on the home's miss (which
a green home body never produces for source names).

THE SEATS, both compilers, miss-order flipped to home-first with
the alt_home guard (`alt_home != from`): boot's `ck_lookup_type`
(home block extracted to `ck_home_type`, consulted first),
`ck_resolve_path`'s unqualified value arm (extracted to
`ck_home_value` — which also GAINS the home's consts arm and the
overload-set marker the miss-only form lacked) and the qualified
head (the home's module binding answers before the site's); self's
`lookup_type`, `resolve_path`'s unqualified arm (the home-first
value block seats the VALUE-form rung self never had — fn-as-value
in a clone body refused 'unknown name' before), and the qualified
head; self's `call_candidates` becomes HOME-EXCLUSIVE — when the
home's scope yields any candidate the site's fns and item-imports
never join the set (the prelude rides both, the home's own
ladder's tail). The extension law: the home's CONSTS answer too
(a clone body reading a home-private const refused 'unknown name
LIMIT' on BOTH roads before — the carve law's completed family),
and the home's overload sets bind their marker so a clone's call
resolves among the HOME's arms only.

THE FIXTURE pins every form green on BOTH roads
(tests/modsys/shadow_test + the shadow/ tree: a REAL sibling at
the home's base-1 (shadow/shaux) and a FAKE at the site's base
(tests/modsys/shaux) sharing the name, plus the site's own local
shadows of every free name): the type pair (mkpt builds the
HOME's Pt — x: i32, observed through the home's getx), the value
shadow (call_seven = 8, not 101), the qualified head
(call_qualified rides the home's shaux binding = 73, not 903),
the home-private const (42) and fn-as-value (11), and the
overload set (133 = the home's 43+40+50 — the site's 777 arm
never joins; the call must use concrete-typed args: an opaque
tvar cannot dispatch an overload set, the language's own law —
the fixture's first draft rode `pickone(v)` and both roads
refused it at the home's own template check, t=T). The site's
own semantics stand untouched (100 900 999 777 — the law moves
nothing the site itself wrote).

THE FIND, registered for its own row (docs-first, the
payload-stamp gap): the CONSUMER-side direct field read `p.x`
on a value whose type crossed a signature is STAMP-CORRECT on
boot (the Ty carries the decl) but NAME-RESOLVED on self (the
self Ty carries no decl — lookup_type_closure's own law) — a
site-declared same-named type STEALS the read: `own=true`
printed where the home's Pt has `x: i32 = 7`. PRE-EXISTING at
HEAD (proven on the non-generic twin with the tree stashed:
`getx=7 own=true` — no clone, no generics involved), invisible
until a fixture shadowed the name. The fixture's payload rows
observe values through the home's own fns (getx takes the
home's Pt); the gap itself — self's Ty gaining a decl seat, or
the payload consumer threading the declaring home — is the
registered design question, NOT rushed here.

Witnesses: suite 505/505 (shadow_test entered), diag 231/231,
modsys 11/11, lang 145/145, selftest 2285/0, typarity 190/190
byte-parity (the fixture entered the sweep), battery_front
54/54 + stmt 50/50 + ckcache 17/17 + inc 11/11, BOTH canaries
byte-identical (the resolution order moves no emission — the
double-proof: boot's checker change and self's syms.rho change
both held the pins), the vtag re-keyed
(13806003981018151831 -> 1577125168145737452 — the ownership
law's landing had left it stale; the re-key covers this window's
compiler source edits), and the self floor row green
(tests/self/floor.txt).

## Session 133 (2026-11-08, cont.) — W.weak CLOSES whole; the W phase file cut at the soft boundary; the companion family's edge battery

THE ROW CLOSES: every acceptance arm landed and witnessed (the
cycle fixture frees through the weak back-edge — weak_cycle_test
bump=65760 against the strong twin's leak pin; the spec-law rows
byte-identical through every cut; no elision regression anywhere
in the arc). THE RC FOLLOW-ON answered by construction: wrc bumps
ride their OWN ops (k.wretain/wrelease), disjoint from the rc
pairs the window law elides; the ownership law's retain-on-Some
lives inside the kernel, below the IR scan (an opaque breaker);
the weak fixtures ride every standing battery_ir/native flight —
the non-regression is continuous, not a histogram. THE EDGE
BATTERY (tests/std/weak_edges_test, both roads + the floor row):
the empty containers' zero forms (compact/view/remove/len on
WeakVec and WeakMap), double-compact idempotence, the null view
as a stored element (seats, drops as dead, never counts),
WeakMap's replace-with-a-different-target (the replace-release
path — exactly one death in the ledger, the survivor riding in
as a weak param), and the freed key's re-seat after remove. THE
DOCS CUT (D2's law at the soft boundary): phase-w-production.md
1413 -> 506 — the W.weak row's remaining landed records appended
VERBATIM to the weak-cut archive (393 lines now), and the
var-nested wall's map + the rung-(3) design row (resolved by
session 132's pick (A)) moved VERBATIM to a new dated archive
(2026-11-06--11-08-rung3-records.md, 781 lines), one pointer per
block in the row; both moves proven against the pre-cut file's
ranges; leg 14's guard green standalone.

Witnesses: suite 506/506 (the edge battery entered), the fixture
green on BOTH roads, floor row added, leg 14 bad=0.

## Session 133 (2026-11-08, cont.) — the emitter's concurrency family carves out: emit.c 1,986 -> 1,444 at the file-size law's approach

The tree's largest boot source sat 14 lines under the 2,000 cap;
the next emit-touching landing would breach it. THE CARVE:
boot/src/emit_conc.c (562 lines) takes the W.R11 intrinsics
table (the size/align consults, simd, the 0xFE atomic family,
thread_spawn/thread_join, emit_intrinsic) and the W.0.2.3h
method twins (emit_atomic, emit_shared) VERBATIM — one
architectural seam (the concurrent surface + the intrinsics that
share its size consults), the file-split era's pure-move law.
The cross-file seats de-static and declare in emit_i.h
(emit_intrinsic, emit_atomic, emit_shared, emit_atomic_rmw_or64,
emit_thread_spawn, emit_thread_join — the last retiring the ad-hoc
extern at emit_stmt.c's rmw site); emit_call keeps the
spawn/join/eprintf DISPATCH, calling into the family through the
header. Witnesses: BOTH canaries byte-identical, the spawn
threads artifact BYTE-IDENTICAL pre/post carve (the stash A/B —
the pure-move proof on the exact carved surface), selftest
2285/0, suite 506/506, battery_wasm 15/15 + wasm_v2 12/12 (the
h4 concurrent rows) + native 36/36, the threads suite 3/3.

## Session 134 (2026-11-08) — W.paystamp LANDED WHOLE: the payload-stamp law on Ty.App, both roads

The arc in one law: a signature's named types carry their
DECLARING home across every module boundary, and the
decl-sensitive consumers (the field read, the layout) consult
that home before the consumer's own scope — boot's own
resolution law (check.c's stamp, emit.c's consult order), which
self never had. The seat: App(string, []Ty, string) — the third
seat the declaring module's PATH, '' unstamped (ty sits beneath
parse; a Node/Module seat would invert the layering the model's
own header states). The writer rides the syms build (it runs in
every road — the cache-skip module still stamps, the replay
agrees with the live check, the lowering's re-walk sees them);
the reader is stamped_ts (the home's own rungs, never alt_home)
consulted FIRST in the check field-read lane and the lowering's
layout_for. The name-preserving rebuilders thread the stamp
(ty_gsub's bare-App no-op always returned t — that path was
never broken).

THE AUDIT'S MEASURES (what did NOT need the law): the METHOD
lane refuses loudly on both roads (boot's "ambiguous method
call" + the operator-trait home law — the steal class cannot
form silently); the STRUCT and ENUM PATTERN lanes name-resolve
IDENTICALLY on both roads (the site's same-named type binds the
pattern's fields on BOOT too — a shared design law, patterns
name types at the consumer like literals; registered as the
row's design note); the enum gray zone (same variant names,
different payload widths — both print b 41) agrees. The
registered design note: any future stamp-first pattern law is
its own row, not this one's scope.

THE ENGINEERING NOTE for future mechanical waves: the compiler's
own arity errors drive the whole fix (a paren-matching fixer
over the flagged occurrences only — never an unflagged line),
but the zz_selfcli check graph does NOT cover the standalone
test drivers (the battery files construct Ty.App 14 times) — a
whole-tree syntactic sweep (top-level comma count) is the
complement; and the wave's own gap found the batteries red on
their first flight (0/54, 0/17 — the compile refused before any
block ran).

Witnesses: suite 507/507, selftest 2285/0, typarity 190/190,
BOTH canaries byte-identical through every cut, the batteries
whole at gate fuel, inc 11/11 over the re-keyed tag
7067084216767067028, the floor re-host green on both new rows.

**THE ENTRY CUT closed iselh_sel's regrowth** (2026-11-21): the
D2 native waves grew the selector web back over the 2,000-line
law (2,014). The file's one self-contained seam — the
entry-stub family: the ELF entry stubs (amd64/arm64), the mac
entry stub trio (plain / env / env+threads+dl), the runtime
window establishers (the callee-saved base law's prologue), and
pair_tail_ok (the Buf2 two-vreg law's own predicate; it rides
with the stubs because the mac env stub consults it) — moved
VERBATIM to `iselh_entry.rho` (301 lines); iselh_sel stands at
1,731 UNDER the law. Everything in the moved family emits bytes
through the mnemonic layer and touches no selector state — the
same law the A64 cut rode (the earlier pm_* seam was rejected:
iselh_sel's own vmove twins call pm_emit_mov_amd64/pm_mov_arm64,
so that move would have formed a use cycle). lib.rho's facade
rows and the three pair_tail_ok importers re-pointed per-symbol;
iselh_sel's use block pruned of the 19 mn_* rows only the stubs
read. Witnesses: the seed self canary BYTE-IDENTICAL through the
carve, the whole-tree self wasm rebuild green, battery_macho
32/32 (the entry-stub surface), fmt fixpoint + at-fixpoint on
all seven touched files.

**THE RING-SAFE READ LAW** (2026-11-25, session 191): a tool that
only READS libs/std/boot rides mid-flight legally — the ring law
bans edits and rebuilds, never scans. panic_cov's scan set (d) is
the precedent: the self compiler's own trap minters joined the
catalog check while the ring flew, with zero vintage movement.
The corollary the session also proved: a 60-second per-command
cap does NOT cap a verification CAMPAIGN — the suite splits
cleanly along its own directory seams (lang 201 + diag 304 +
std 49 + corpus 46 + modsys 20 + the small dirs + threads, each
chunk under the cap), and only the sandbox monster legs (2j-2q's
fixtures under a resident ring) genuinely exceed it — their
standing green carries on the same vintage, the post-park full
tier-0 stays the acceptance.
