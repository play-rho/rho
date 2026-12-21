# Function-size budgets for tier-up: the per-engine answers

Todo item 20's Codegen row names "per-engine function-size budgets for
tier-up" and this lane was scoped measurement-first: probe whether a wasm
function's SIZE changes when (or whether) the engine tiers it up, decide
from the numbers whether an emitter-side lever is justified, and land the
record either way. The record landed:
`lab/results/tierbudget.json` (harness `lab/tierbudget.mjs`). No emitter
change rides this lane — the verdict at the bottom is "no lever
warranted", and the record is the deliverable.

One law up front, because the lane's name invites the misreading: this is
a TIER-UP PERFORMANCE question about machine-code quality, not a
module-bytes question. Emitted byte counts appear here only as the
controlled size axis and as engine-side codegen facts; nothing is
optimized for size, and no number in the record is a byte-count cost.

## The probe

One hot element-wise i32 kernel (fill, a len-bound add pass over 8192
elements, an i64 checksum), compiled at four controlled emitted body
sizes — 379 B, 1073 B, 9720 B, 101441 B of wasm wire body (the sizes are
read back out of the compiled module's code section, not asserted from
the pad counts). Size is added by pad statements behind `if p == k` with
p = 0 at every call site: the statements are in the body the engine
compiles and absent from every executed path. The validity law is the
checksum: the kernel is pure, so every run of a program at a given rep
count prints `passes x 1714278521`, and the record's legs hold that
identical per-pass value across all four pads, every flag configuration,
and BOTH engines (V8 in-process at 10k and 6k passes; wasmtime at 20k,
100k and 400k) — any size- or engine-dependent behavior difference would
have broken it.

Three V8 legs and one wasmtime leg:

- **series** — the batch loop timed from INSIDE the process through
  std/clock (700 batches x 25 passes), per size, plus per-size ceiling
  calibrations: `--liftoff-only` (never leaves Liftoff) and `--no-liftoff`
  (TurboFan from instantiation), and `--no-wasm-dynamic-tiering` on two
  sizes. The knee analysis reads the batch where the series settles to its
  trailing-half steady (a robust median-window test and a strict
  every-batch test), against the ceilings.
- **budget** — the same series on the tiny kernel at ONE pass per batch
  (400 batches) under `--wasm-tiering-budget` /4, default, and x4, so the
  budget's effect on the trigger position is visible inside one run.
- **trace** — `--trace-wasm-compilation-times`: which tier compiled each
  function, how long it took, and how much native code it produced; one
  `--wasm-sync-tier-up` run separates a fired trigger from a background
  compile that never landed, and one `--no-liftoff` run shows the eager
  whole-module compile's native code size.
- **wasmtime** — whole-process spawn walls of the clock-free program
  under the repo's own embedding (`rho run --wasmtime`, which spawns
  `wasmtime run` on the compiled module) and under a direct
  `wasmtime run -O opt-level=0` of the same compiled bytes, at 20k,
  100k and 400k passes, against a zero-rep base spawn per size that
  subtracts the engine's compile + startup. `--profile=guest` was tried
  first as direct tier evidence and writes nothing in the installed
  wasmtime 40.0.0 build, so the walls are the evidence.

Every leg interleaves its configs round-robin, min of 10 rounds with 3
re-check rounds whose min must stay within 1.5x the batch min
(`churn_ok` — true for every leg's every config in the committed run;
the wasmtime 400k-pass leg has no guard rounds by construction and says
so). Each leg stamps its own loadavg window in the record; the machine
runs many lanes concurrently and only within-record comparisons are
claims.

## V8: the trigger is size-independent; the tail is not

**(1) What fires the tier-up.** The budget sweep moves the trigger
exactly the way the flag's documentation says (the default 13,000,000 is
"a rough approximation of bytes executed"): on the tiny kernel at one
pass per batch, the tier-up knee sits at batch 0 under budget 3.25M,
batch 5 (all 10 rounds 3-37) at the default 13M, and batch 16 (all 10
rounds 14-82) at 52M. The trigger burns an executed-bytes budget, and
the pad changes none of the executed bytes — the trigger position is a
property of the LOOP, not of the function's dead size.

**(2) What size actually moves: the compile tail.** Tier-up TurboFan
compile times, from the trace leg (two default runs each, sync and eager
variants alongside):

| kernel body | Liftoff compile (= instantiate cost) | tier-up TurboFan compile | eager whole-module TurboFan (native code) |
| --- | --- | --- | --- |
| 379 B | 0.01 ms | 0.29-0.31 ms (776 B native) | 0.21-0.30 ms (904 B native) |
| 1073 B | 0.04 ms | 0.47-0.50 ms (1436 B) | 0.46-0.97 ms (4088 B) |
| 9720 B | 3.05 ms | 9.18-9.20 ms (9588 B) | 9.30-12.91 ms (22084 B) |
| 101441 B | 272 ms | 816-828 ms (93200 B) | 811-853 ms (105700 B) |

The sync-tier-up runs put TurboFan events at the same milliseconds as
the default runs' — the trigger fires for every size; nothing refuses to
tier. What grows with size is how long the fast code takes to exist:
0.3 ms at 0.4 KB, ~9 ms at 9.7 KB, ~820 ms at 101 KB. And Liftoff
itself (the cost every `rho run` of the module pays at instantiate,
hot kernel or not) scales the same way: 0.01 → 3 → 272 ms.

**(3) The knee.** The series leg sees exactly that sum — trigger (a few
passes at 25-pass batches: inside the first two batches) plus compile
tail:

- tiny, kb1: knee at batch 0 (tiered from the first settled window — the
  trigger and the sub-millisecond compile both land inside batch 0).
- kb10: robust knee median batch 4 (rounds 0-11); the strict
  every-batch-fast criterion, which a single load spike delays, puts the
  guaranteed-fast point at batches 10-45 — i.e. the trigger fires inside
  the first batch or two and the ~9 ms compile completes within the
  first ~15 batches (~10 ms of hot execution).
- kb100: knee median batch 538; 8 of 10 rounds put it at 486-637 (the
  other two rounds' windows degenerated under load spikes, and the
  strict per-batch criterion puts those at 68 and 6). The `kneeTimeUs`
  median — the summed excess every pre-knee batch paid over the steady
  batch — is 1.18 s: half a second of Liftoff-slow hot execution plus
  the ~0.8 s background compile before the fast tier exists. Within any
  sub-second hot window, a 101 KB kernel NEVER runs TurboFan code;
  a <= 10 KB kernel is tiered within ~10-15 ms.

Before the knee, kb100's leading batches sit at 1251 us — the
`--liftoff-only` calibration's steady is 1147 us: the slow tier really
is Liftoff, and the liftoff-only ceiling is a faithful proxy (the same
agreement holds on every size, within ~15%).

**(4) Steady states, against the ceilings** (per-batch microseconds, min
of 10 interleaved rounds):

| config | default | liftoff-only | no-liftoff (eager TF) | no-dyn-tiering |
| --- | --- | --- | --- | --- |
| tiny (380 B) | 269 | 619 | 95 | 281 |
| kb1 (1074 B) | 258 | 637 | 96 | — |
| kb10 (9721 B) | 266 | 675 | 97 | 265 |
| kb100 (101442 B) | 297 | 1147 | 106 | — |

After the knee, every size converges to the same tiered state — the
default steady is 2.3-3.9x faster than the Liftoff ceiling, and there is
no size where the engine stays on Liftoff forever (the 700-batch series
covers ~17500 hot passes). The tiered state itself is uniformly ~2.7x
SLOWER than the eager whole-module compile, and `--no-wasm-dynamic-tiering`
lands on the tiered state, not the eager one — so the gap is about HOW
the TurboFan compile happens, not about dynamic tiering's bookkeeping.
The trace names the mechanism: the eager compile produces 2.3-2.8x more
native code for the same kernel (4088 vs 1436 B at 1 KB, 22084 vs 9588 B
at 9.7 KB) — compiling the whole module together inlines the module's
small access builtins into the loop, while the per-function tier-up
compile leaves them as calls. That is an engine fact, uniform across
sizes, and not something a rho emitter can or should chase.

**The budget statement this lane was asked for, in one line:** V8 has no
size cliff in the trigger — a function tiers up after executing roughly
the same budget of machine code whatever its dead size — but between the
trigger and the fast code there is a TurboFan compile whose cost scales
superlinearly with the emitted body, plus a Liftoff instantiate cost on
the same curve. The practical numbers: a hot kernel up to ~10 KB of
emitted body is on TurboFan within ~25 ms of becoming hot and costs
~3 ms at instantiate; at ~100 KB the fast tier arrives only after
~1.2 s of slow execution and ~0.3 s of instantiate, so sub-second hot
loops spend their whole life on Liftoff.

## wasmtime: never tiers in-run

Per-pass costs from the spawn walls (zero-rep base subtracted;
microseconds per kernel pass):

| size | engine | 20k passes | 100k passes | 400k passes |
| --- | --- | --- | --- | --- |
| kb1 | `rho run --wasmtime` | 10.45 | 10.38 | — |
| kb1 | `-O opt-level=0` | 10.37 | 10.46 | — |
| kb10 | `rho run --wasmtime` | 10.60 | 10.59 | — |
| kb10 | `-O opt-level=0` | 11.70 | 11.76 | — |
| kb100 | `rho run --wasmtime` | 11.83 | 11.23 | 11.23 |
| kb100 | `-O opt-level=0` | 12.32 | 12.32 | 12.40 |

Flat across a 20x span of hot-loop length, at both engine
configurations, on every size. The default embedding (`wasmtime run`,
wasmtime 40.0.0) never produces code better than the unoptimized
reference — it runs consistently at-or-slightly-under the opt-level=0
line (Liftoff's baseline codegen, marginally better than Cranelift's
opt-0 on this loop) — and a 400k-pass run (~4.5 s of pure hot looping)
shows no improvement over a 20k-pass run. In the paths this repo
actually uses, wasmtime's engine executes unoptimized code for the
whole process life: the vec.md claim ("wasmtime's Liftoff never
optimizes") holds for the embedding, and now has walls pinned to it
rather than an assumption.

## The corpus reality

The compile-only survey puts real rho sources on the same axis: 8151
functions over 190 compiled files (examples, lab kernels, the std units,
the std test programs with their `../` imports rerouted through the std
scope; 48 files need a route this plain sweep does not provide and are
counted as not compiled). Distribution: median 307 B, p90 1616 B, p99
7032 B, max 82626 B. Above 16 KB sit 25 functions; above 64 KB, exactly
2. The tail is std/tests mains — geom_api 82.6 KB, iter_api 82.3 KB,
text_api 56.9 KB — plus one example main at 24.6 KB
(`examples/49-case-map.rho`, the same 24.6 KB that `case_api` compiles
to). Every shipped std unit's largest function stays below the test
mains' tail; the lab kernels' hot functions sit well under it too.

So the regime where V8's tier-up costs live (>= ~30-50 KB) is occupied
only by cold test mains: their size bill is the instantiate-time Liftoff
compile (tenths of a second at 50-100 KB), not deferred tier-up of a hot
loop, because their functions run their loops once or a handful of
times.

## The vec tie-in

The auto-vectorizer is the emitter pass that most changes a hot
function's emitted size, so the record measures its own delta: the
scalar element-wise loop body compiles to 1132 B, the pass's 4-wide
output to 1206 B (+74 B, module 5039 -> 5123 B). The pass operates six
orders of magnitude below the size regime where the engines' tier
behavior changes, and its 5.7-10x kernel win
(`lab/results/vec-autovec.json`) is untouched by any tier effect on
either engine.

## Verdict: no emitter lever is warranted

- There is no size-based tier-up CLIFF on V8 in the trigger; there is a
  compile-tail slope, and its knee (~10 KB: fine at ~25 ms; ~100 KB:
  ~1.2 s deferred) sits far above anything the emitter produces for hot
  code — the corpus's own hot functions carry a ~3x margin under the
  regime, and nothing the emitter could split would buy a measurable
  second at realistic kernel sizes.
- wasmtime never leaves unoptimized code in-run at any length tested, so
  there is nothing on that engine for a size budget to buy.
- The guidance the evidence DOES support is documentation, not code, and
  it is this note: keep a hot kernel's emitted body at or under ~10 KB
  of wasm wire bytes (comfortable margin below the compile-tail
  explosion; the auto-vectorizer, the unroller and the hoist all operate
  in that regime today), and expect one-off instantiate costs — not
  tier-up deferrals — from the std tests' large mains.

The record (`lab/results/tierbudget.json`) carries every series, every
compile event, every spawn wall and the per-leg load stamps; the
harness re-runs as `node lab/tierbudget.mjs` (per-leg `--legs=` selection
supported, `--smoke` for the shape check).
