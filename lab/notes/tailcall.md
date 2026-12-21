# Tail calls to the engine: the `tail-call` tier's codegen (todo 20)

Todo item 20's Codegen row — "`return_call` where the engine has tail
calls (the emitter emits none today)". What the row actually needed turned
out to be narrower than it reads, because the pipeline already carries a
complete LOOP rewrite for the qualifying shapes: the tail-recursion pass
(`tailrec.ts`) turns self tail recursion into one `while` and qualified
mutual components into the hidden `$tco` trampoline (both documented in
`spec/internals/pipeline.md`). What the pass structurally cannot take:

- a tail call into a function that does not close a cycle back (a chain
  link — today one extra frame per link, harmless alone, fatal in a
  cycle);
- a cycle the pass DISQUALIFIED: one non-tail cross edge (a probe call
  under further computation), a captured parameter, a body past the
  25,000-instruction bound — the all-or-nothing law leaves every edge of
  such a component plain, and the run stays depth-bound;
- anything through FUNCTION VALUES (`call` is the pass's only edge;
  dispatches are invisible to it) — trampolines, state machines.

This landing gives those shapes the engine's answer: the `tail-call`
tier moves out of the reserved list into an opt-in codegen tier, and a
build that declares it lets the emitter replace the RC pass's adjacent
`call` + `return` pair with the proposal's `return_call`. The off build
is byte-identical to the pre-tier emitter (proven, below); the recorded
tier follows the per-byte law — a fired site is the mark, like simd's
v128 — so a declared build with no eligible site stays baseline.

Records: this note, `lab/results/tailcall.json` (the probes, the
within-record leg ratios, the off-build era identity, the off wall),
`packages/compiler/test/tailcall.test.ts` (the proofs, in the fast
suite), `spec/internals/pipeline.md` (the tier's section).

## The probe verdicts (taken first, before any emitter code)

Hand-assembled modules (a tiny LEB builder in a scratch script; the
repo's own `features.ts` carries the canonical one-function `return_call`
probe and its bytes were used verbatim as probe #1):

| shape | Node 26.15.0 (V8) | wasmtime 40.0.0 |
| --- | --- | --- |
| the repo's `tail-call` probe bytes (`return_call`, one function to another) | `WebAssembly.validate` = **true** | `wasmtime compile` = **OK** |
| deep mutual ping-pong, 10,000,000 alternating `return_call`s (f0(n)=n==0?42:f1(n-1); f1(n)=f0(n)) | validates, **runs: 42** (~5 ms) | compiles, **runs: 42** (`wasmtime run --invoke run`) |
| the same depth through `return_call_indirect` over a funcref table | validates, **runs: 7** | compiles, **runs: 7** |

Both engines say GO, execution included — the lever is not
feature-gated by either probe target. The tier gate exists for the
BASELINE law, not for these two engines: `return_call` is not a
baseline opcode, and a module built with no feature must instantiate on
any baseline engine, so the emitter only meets the tail form when the
build declares the tier and the glue that meets the recorded name probes
with the tiny module in `features.ts` (whose bytes are themselves the
probe this note's first row used).

## The design laws

**The shape is the RC pass's own output.** After `insertRc`, a lowered
tail call is a `call` immediately followed by the `return` of the call's
result local. The emitter's matcher (FuncEmitter's `tryEmitTailCall`,
hooked in `emitList`) fires exactly on that adjacency: same-list
neighbor, `ret.src === call.dst`, nothing the plan folded away in a way
that cannot compose. It emits the plain path's argument pushes and
ownership clears verbatim, discharges the stack-budget frame, pops the
shadow-stack entry and pushes the tail frame's (naming the CALLEE — the
frame stops being this function the moment the opcode fires), then
`return_call`.

**Adjacency IS the conservative filter.** rc-insert emits nothing
between a call and its return except the frame-end drops it puts in
front of every return — and a live reference at the tail puts exactly
those drops there:

- a heap parameter the tail still owns (the call's copy semantics dup
  it): its release breaks the match — a tail handing on a heap argument
  keeps the plain bytes (verified: the string-parameter cycle's bytes are
  identical across the gate);
- the let-bound fn value of an indirect dispatch: its release breaks the
  match (see the wall);
- a scalar-only frame (the proofs' chains): nothing live, the pair stays
  adjacent, the site fires.

So "the site fired" implies "the function owned nothing but the value it
handed on" — the filter is semantic without any analysis.

**Ownership and the result.** The IR call already transfers its heap
arguments; the IR return already transfers its source out. The tail form
composes both: the result never round-trips through a local (it rides
the operand stack from callee to the original caller), and the plan's
deferred-set composition needs no special case — a deferred call set (result
left on the stack for the skipped push) is already the tail form's stack
discipline. `__rho_live_objects` answers identically: the heap-RESULT
proof chain runs 400,001 tail links and releases the returned object
exactly once.

**Types.** wasm validates `return_call` only against the caller's own
result types, so the callee's flattened result widths (`flattenWasmResults`)
are checked element-wise against this function's; unit-returning tails
fire with no widths to match.

**Accounting.** The stack-budget discharge runs before the opcode (the
callee's prologue charges its own frame), and the debug shadow-stack
pop/push pair keeps the entry count exact through any chain length —
every return path pops exactly the entry pushed for it.

**The scanners know the tier.** `scan.ts`'s two walkers decode
`return_call` (0x12: a call target the helper-inclusion walk must see)
and `return_call_indirect` (0x13: a type index and a table byte) — the
tier's vocabulary, pinned by the same structural checksum as the rest.

## The wall (what this landing refuses, honestly)

Every lowered INDIRECT dispatch holds at least one owned reference alive
at the tail:

- the let-bound fn value (`let next: (i64) -> i64 = b; return next(n - 1)`)
  — its release sits between the dispatch and the return;
- a trait-object dispatch — the let-bound box AND the method receiver's
  own release sit there;
- a heap-argument tail — the parameter's own release sits there.

The plain bytes keep every such site, and a deep fn-value cycle still
traps at the budget with the tier ON (the test pins the trap on both
sides). What does fire under the gate in a fn-value program are the
statically-known `fnref` wrapper bodies — a thunk's `call body; return`
pair is adjacent — which is why the fn-value cycle's bytes DIFFER across
the gate while its depth wall stands. Lifting the wall needs an
rc-insert-level tail law (move the frame-end releases of a marked tail
ahead of the dispatch, provable from the same ownership state rc-insert
already computes) — its own proposal, its own lane. The indirect
machinery otherwise stays out of this landing: no lowered shape reaches
`return_call_indirect` today, so the emitter carries only the direct
form, and the scanner keeps the proposal's opcode decodable.

## The measurement record

`lab/results/tailcall.json` carries:

- the probe rows above;
- three interleaved constant-depth legs over one 50,000,000-iteration
  parity shape, compiled by the same tree: the hand-written `while` (the
  floor — what a programmer writes today), the QUALIFIED cycle (the
  trampoline loop; identical bytes on both sides of the gate, so no era
  A/B exists for it), and the DISQUALIFIED cycle under the tier (the
  shape only this landing can carry at depth) — min-of-8 with a
  calibration kernel per round and a churn re-check;
- the off-build era identity: five program shapes hex-compared against a
  master-era compiler built at a detached worktree — **all byte-identical**
  (the disqualified cycle, the qualified cycle, the fn-value cycle, a
  plain non-cyclic tail, the string-parameter cycle);
- the off wall: a depth-1,000,000 run's trap record (kind 4, the budget
  and the charged bytes), the same honest trap the off build has always
  taken;
- compile-time per run, gate off vs on (the tier costs nothing
  measurable at compile time).

The machine is shared and the record says so (`load_1m`, `quiet: false`):
the only claims are WITHIN-RECORD ratios between interleaved legs of the
same run; a quiet re-take should precede quoting any absolute wall. The
honest reading, in the record itself: the lever's value is AUTOMATIC
constant depth — a disqualified cycle needs no hand rewrite — not raw
speed over the hand-written loop. The measured cost anatomy, for the
record: the coherent run's legs answer trampoline == handloop (1.0x —
the loop rewrite costs nothing over the hand spelling) and tailcall at
~12x the hand loop — the per-link price of a REAL frame boundary through
the budget machinery (prologue check + charge, return-path discharge)
plus this proof shape's disqualifying anchor edge, whose `even(0)` probe
is a full plain call every iteration. A return_call chain is a depth
lever, not a speed lever, and the record never claims otherwise.

## What is deliberately not here

- The indirect tail form at emit (the wall above — its own proposal).
- A `#[cfg(tail-call)]` std surface: nothing in std needs the tier; the
  vocabulary accepts the name in `features`/`requires` lists today.
- Engine-parity coverage for the tier: `tools/wasmparity.mjs` runs the
  corpus on default (baseline) builds, which the tier cannot change; a
  tier-on sweep would need the harness to declare features and lands
  with the first std use.
