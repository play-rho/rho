# The optimization-IR spike: structured SSA with block arguments, driven from the lab

The optimizer's architecture decision record
(`spec/internals/optimization-ir.md`) names the optimizer's substrate:
structured SSA with explicit block arguments, built one MIR function
body at a time, legalized back to the structured MIR the existing
emitter spells. The spike that demonstrates the form is the compiler
test tree's `packages/compiler/test/ssair.ts` — the record's decision 4
puts it there (its only consumer is the test tree until a production
pass migrates; `tools/adr-optimization-ir.test.mjs` pins the surface
and the not-wired law: nothing under `packages/compiler/src` imports
it). The lab holds the driver, the record and this note:

- `lab/ssa-spike/run.mjs` — the driver. It imports the built spike
  (`packages/compiler/dist/test/ssair.js`) and the built compiler, and
  runs the record's evidence end to end on one numeric loop. Every
  check throws on failure; a clean run exits 0.
- `lab/results/ssa-spike.json` — the record: the shape counts, the
  rewrite counts, the loop's verified answer and the micro-costs.

## What the spike proves

1. **Construction.** The real frontend compiles the loop at
   `--opt none`; the conversion turns `main`'s post-RC body into 7
   blocks (`entry -> join -> then/else -> header -> body -> exit`),
   37 values over 39 live instructions. The `while` becomes a header
   block carrying the two loop-carried scalars (the accumulator and the
   counter) as block arguments whose back-edge hand-off is the
   increment's own result — induction variables arrive as ordinary
   single-def values, the shape strength reduction and the vectorizer
   consume. Scalar slot plumbing dissolves into def-use edges (no
   scalar `loadLocal`/`storeLocal` remains); heap traffic materializes
   verbatim (the array's `drop` passes through exactly once, the
   `rho_array_*` calls and their borrowed-receiver marks ride along), so
   the RC discipline of the input is the RC discipline of the output.
2. **Queries.** Cooper-Harvey-Kennedy dominance over reverse postorder:
   the header is the immediate dominator of the body and the exit, the
   entry dominates everything. Use-def enumeration answers for any
   value: the counter's 6 uses are the condition read in the header, the
   two `i * 3` reads, the two `a.get(i)`/`a.set(i)` index reads and the
   increment — every operand use sits in a block the def dominates, and
   every live value has exactly one def.
3. **The declared-law rewrite.** Of the 10 binops the conversion
   carries, the fold table folds the 2 constant-shaped ones (the `2 + 3`
   among them — integers wrap, floats never fold: the NaN/-0 law keeps
   every float instruction, and the trap law keeps every division), and
   the scoped GVN commons 16 duplicated computations — the duplicated
   `i * 3` among them, so 10 binops legalize down to 7, the survivors
   all reading loop-carried values. This is the shape of migration step
   2 (constant propagation/GVN), not yet a production pass.
4. **The round trip.** `legalize` re-materializes the structured MIR —
   block arguments become fresh slots with one store per incoming edge,
   the preserved skeleton spells the same nesting — `verifyRcBalance`
   re-checks it, the production emitter emits it, `WebAssembly.instantiate`
   runs it (through the compiler's WASI shim). The loop's answer is
   exact on every leg: `12416`, exit 0, zero live objects — the
   compile's own module, the no-rewrite legalized module and the
   rewritten module all answer identically. Byte identity is not the
   law; semantic parity plus the RC balance re-check is.
5. **The bail law.** The conversion is all-or-nothing per function: a
   shape the substrate does not model throws `Bail` and the caller keeps
   the original body (pinned by the spike's suite on a string-concat
   function).

## Measured construction cost on the loop

Min/median of 200 in-process samples, hrtime-timed, results consumed
through a sink (no dead-call elimination), recorded in
`results/ssa-spike.json`:

| leg | min | median |
| --- | ---: | ---: |
| `toSsa` (construction) | 27 µs | 41 µs |
| `toSsa` + `legalize` (round trip, no rewrite) | 30 µs | 31 µs |
| `emitWasm` (for scale) | 205 µs | 275 µs |

Machine caveat, recorded with the numbers: parallel agent lanes ran on
the box (1-minute load ~12 on 12 cores), so these are provisional
floors on a loaded machine — and they gate nothing. The claim they
carry is only the order of magnitude: converting one real loop body to
the SSA form costs tens of microseconds, far under the emitter's own
cost for the same function. The suite's structural checks, not these
numbers, are the spike's evidence.

## What this is not

No production pass runs on the form and nothing in the compile tail
touches it — the not-wired law holds in the source and is pinned. The
first production change is migration step 1's wiring through the pass
manager's builder (the manager's extraction is the pass-manager lane's
own record), and the first migrated pass is constant propagation/GVN
(step 2) behind the `legacy`/`oir` pipeline configuration with the
differential gate — output bytes, exit codes, trap records, live-object
counts and float bit patterns compared across the whole corpus, with
`--opt none` kept as the independent scalar oracle throughout. The
substantial-pass acceptance for the item lands with that slice.

## Re-running

```
pnpm build && node lab/ssa-spike/run.mjs          # the driver; writes lab/results/ssa-spike.json
node --test packages/compiler/dist/test/ssair.test.js   # the spike's own suite
node --test tools/adr-optimization-ir.test.mjs    # the record's freshness pin
```
