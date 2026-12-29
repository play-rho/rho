# DAP diagnostics lane: the health read's four reds triaged

The lane triaged the health read taken on f14199cdc — two cli reds and two
lsp reds — against the tree at 743c7fc51. One family is a stale pin, cured
test-side; the other is a real compiler-side debug-face regression, filed
here with the minimal repro and the patch proposal, not cured (the cure
belongs in files the sibling lanes own).

## The verdicts

| test | class | evidence | action |
| --- | --- | --- | --- |
| cli `build.test.mjs` "the vectorized loop's exact line names width, family, shape and guards" | stale pin | the substrate vectorizer retired the stretch-guard discharge; the remark honestly spells three fields now | re-pinned to the new exact line |
| cli `build.test.mjs` "the [build] vectorize-report key drives the report..." | stale pin (same family) | same | re-pinned |
| lsp `debug-dap.test.ts` "a condition that never holds runs to exit without a stop..." | real compiler-side regression (debug face) | the bare-name condition reads a spill row one statement stale, so it never holds; no stop, no body for the later evaluate | filed, not cured (below) |
| lsp `debug-dap.test.ts` "renders every spilled shape..." | real compiler-side regression (debug face) | `big` renders `0i64` while the program provably computes with 7 | filed, not cured (below) |

## 1. The cli vectorize-report pins: stale, re-pinned

The pinned line was
`vec dot @179 vectorized width=4 family="f32x4 f32x4_mul" shape=reduce guards=1`;
the build now prints the same line without the `guards=1` suffix.

This is the documented retirement, not a lost guard. The structured-SSA
substrate vectorizer is the pipeline's one vectorizer step since the flip
(`bfd5b7e2d`), and its range law emits the per-receiver hoisted
`i + step <= len(Y)` conjunct unconditionally — the legacy build chase and
the stretch-guard discharge were optimizations of that law (conjuncts a
proof made unnecessary), and the substrate pass emits the conjunct instead
of carrying those proofs (`packages/compiler/src/oir/vec.ts`'s header, the
range-law paragraph; `spec/internals/optimization-ir.md`, the vectorizer
slice; `packages/compiler/test/vec-guard.test.ts`'s header, which pins the
retirement itself: every wrapper spelling still FIRES and asserts
`guardsDischarged === undefined`, "the discharge field is retired"). The
legacy MIR walk keeps the field for a function the OIR conversion bails on
(`mirvec.ts` still stamps `guardsDischarged`), so the field stays
producible, but the dot shape rides the substrate walk and honestly drops
it.

Correctness stood beside the re-pin: the built program answers `16.0` for
`dot` over 16-element fills, and the compiler-side pins hold trap parity
(the guard still runs whole before the loop) and the two-arm bit-identity
law over the fired shapes. The vectorizer did not stop guarding anything.

Re-pin: the two assertions (and the DOT comment block) now hold
`vec dot @179 vectorized width=4 family="f32x4 f32x4_mul" shape=reduce`,
with the comment naming the retirement and pointing at vec-guard's pins.

## 2. The lsp debug-dap reds: a real debug-face regression, compiler-side

Both reds share one root: **in an instrumented build (`debug = "full"`) the
step sites' spill rows read memory that no longer holds the bindings'
values at the park** — the panel and `evaluate` render values the program
does not carry. The lsp consumes the `rho_debug` section faithfully; there
is no honest lsp-side cure (the decoder cannot know a row it was told to
read is stale), so the tests must not be re-pinned: the pinned faces
(`7i64`, the bare-condition stop) are the correct, pre-flip-verified
faces.

### The bisect

Compiled the same probe program (scalars of every width, a loop, a park at
a late site) at three commits, reading the shadow block at the stop with
the current section reader:

| commit | panel at the park |
| --- | --- |
| `fd398a16` (pre-flip) | `n=42 big=7i64 f=1.5 flag=true c="x" total=0` — exact |
| `bfd5b7e2d` (the flip) | `n=0 big=0i64 f=0 flag=false c="\u0000" total=0` — all zero |
| `b301642b0` (the debug-metadata divergence cure) | `n=42 big=0i64 f=0 flag=true c="\u0000" total=0` — i32 scalars cured, the rest still lie |
| HEAD (`743c7fc51`) | same as `b301642b0` for these shapes |

So the flip regressed the whole face, `b301642b0`'s slot-to-row snapshot
cured the carried-row class (the compiler's own
`debug-rows.test.ts` loop pin covers it: i/total move correctly), and two
classes remain broken at HEAD.

### The two remaining classes

**Class A — a constant whose reads folded loses its row.** The shapes
program (`let big: i64 = 7; let f: f64 = 1.5; let c: char = 'x'; ...`,
park at `println("mark");`) renders `big=0i64`, `f=0`, `c="\u0000"` and
zeroed struct/tuple pointers, while `main` returns 2060 — the exact sum
over the true values — and prints `mark`. The final IR shows the init
consts are GONE (every read folded; the use sites carry rematerialized
consts in other rows, e.g. `const dst=17 value=7` for `big as i32`), so
the row the site's snapshot names for `big` (its init temp's row) is
never written before the park, and the spill stores the empty row into
the shadow slot. `n` (whose init store survives) reads
correctly in the same park — the face is not uniformly stale, it lies per
local, which is worse than an honest degradation.

**Class B — a body-assigned local's spill lags one statement.** The flag
program (`let mut flag = false; ... while n < 3 { flag = n == 1; n += 1; }`,
breakpoint on `n += 1;`) parks with `flag` reading the PREVIOUS
statement's value: at the first `n += 1` boundary of the iteration where
the program's `flag` just became true, the shadow slot still reads 0. The
final IR shows the site-4 snapshot maps `flag` to row 7
(`$t6.assign.flag`), the MIR writes row 7 before the site — and yet the
parked memory reads 0 there, while the pre-flip build read 1 at the same
boundary. The re-homed value (the assignment's result flows through the
carrier row the loop header minted, `oir$arg2`/16) and the site's
snapshot disagree; the exact pass that severs them (the conversion's env
re-keying in `oir/form.ts`, the legalize re-homing, or the emit-side
coalescing) is the owner lanes' to pin down — the evidence here stops at
the honest face.

**The second lsp red's mechanism**, spelled: the breakpoint condition
`flag` (a bare-name predicate) is answered at hit time from the spilled
slot (`breakpointConditionHolds` in `packages/lsp/src/debug/session.ts`
over the runner's memory snapshot). With the class-B lag the predicate
reads false at every hit of the armed site, so the run never stops —
`waitEvent("stopped")` burns its 45 s ceiling (the stub's documented
saturation law), the later `evaluate` of `n` correctly refuses with no
paused frame, and the response carries no body — the failure the health
read named. The conditional-breakpoint engine itself is sound (the
comparison-condition twin, `i >= 2`, is green at HEAD: `i`'s carried row
is the class `b301642b0` cured).

### The minimal repro

```
fn main() -> i32 {
  let n: i32 = 42;
  let big: i64 = 7;
  let f: f64 = 1.5;
  let flag: bool = true;
  let c: char = 'x';
  println("mark");
  n + big as i32 + f as i32 + c as i32
}
```

compiled with `build: { debug: "full" }`, instantiated with a
`rho_debug.step` host that parks at the last statement site and reads the
shadow block per the section: `big`/`f`/`c` read 0 while `main` returns
170. Class B: any body-assigned local read by a bare-name breakpoint
condition at the following statement's site.

### The patch proposal (compiler-side, owner lanes' files)

The law an instrumented build must hold: **every row a step site's
snapshot names holds the binding's current value at the site's park** —
the spill's reads are uses the optimizer must respect. Today nothing
models them, so the passes are free to (a) DCE a definition whose reads
all folded (class A) and (b) re-home a value through a carrier row the
site's snapshot does not follow (class B).

Preferred cure (one law covers both classes): the passes that eliminate
definitions and rematerialize constants must treat the instrumented
build's step sites as reads of their live rows at the site's position.
The seam has two faces and the cure must cover both. Pre-conversion, the
site's live set is the debug metadata's live ranges (the lowering-era
rows the OIR pass layer shares): modeling those as reads keeps the init
consts alive and above their first site, which cures class A (row 3 stays
written, the snapshot still names it, the spill reads 7). Post-conversion,
the spill the emitter spells reads the SNAPSHOT's rows (the same pairs
`oir/form.ts` stamps onto the call and `oir/legalize.ts` threads), so the
rows those pairs name are the reads the later treatments must respect —
a row named by a site's snapshot may not lose its definition, and the
value's re-homing through a carrier row may not leave the snapshot naming
a row whose write sits below the park or nowhere at all (class B). The
release build (no debug instruments) is byte-identical either way — the
gate the off-tier pins already hold.

Fallback cure if the use-modeling is too invasive for the owning lane:
keep the snapshot honest instead of the rows — at emit, drop a site local
whose named row has no live definition at the site, and shrink the
section's live range accordingly, so the panel reads `(not captured)`
rather than a stale lie. Honest but a visible face degradation; the
preferred cure preserves the pre-flip face.

For whoever takes the cure: extending
`packages/compiler/test/debug-rows.test.ts` with the class-A repro above
(the multi-width constants plus the park at the print site) and a class-B
twin (the bare-name condition over a body-assigned local) turns this hole
into a named red inside the compiler suite instead of a downstream suite's
mystery — land the repro pins in the same change as the cure. This lane
deliberately did NOT add them red: the sibling lanes read the compiler
suite's health, and a red that belongs to nobody's current file set would
read as someone else's regression.

## The counts

Baseline (the health read on f14199cdc): cli 1351 tests / 2 fail; lsp 1029
tests / 2 fail. After the lane's changes, measured on this tree:

- cli: 1351 tests, 1350 pass, **0 fail**, 1 skipped (the wasm-opt absence
  shape's named environmental skip — a resolvable wasm-opt cannot stage
  genuine absence; unrelated to this lane's change).
- lsp: 1029 tests, 1027 pass, **2 fail** — exactly the two debug-dap reds
  filed above, nothing else moved. The suite's wall is dominated by the
  never-holding condition's 45 s stub ceiling; the fail line reads the
  same deterministic shapes standalone and in the full run.
