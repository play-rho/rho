# Escape promotion: the stack-allocation half of item 20's Allocation-and-RC row, landed

The prototype lane's note (`lab/notes/escape-analysis.md`) carried two halves:
the borrow-sandwich pass (landed, `rcborrow.ts`) and a design for stack
allocation named as shadow-stack hooks in the emitter. This lane landed the
stack-allocation half by a different, strictly narrower route: **scalar
replacement** — the escape analysis qualifies non-escaping struct locals and
the rewrite dissolves the constructor into plain frame slots, so there is no
shadow stack pointer, no memory-map band, no boxed-layout duality, no emitter
change at all. The design's goal (no `rho_alloc`, no header, no RC traffic on
the container, field access at fixed identity) is met with the fields as
ordinary locals; the shadow-stack design stays the widening path for the
shapes scalar replacement cannot express (boxed enums, structs whose address
a future feature might need).

## What landed

`packages/compiler/src/escape.ts` — `promoteNonEscapingStructs`, wired in
`index.ts` after the loop rewrites and immediately before `insertRc`. The
qualification law, per heap-struct binding:

1. every write of the local is a constructor pairing (`allocStruct` followed
   adjacently by the binding of its result — a `declareLocal` init or a
   `storeLocal`, covering both the declaration and the loop-carried
   reassignment);
2. every other mention is a field access: a direct `loadField`/`storeField`
   base, or a plain read temp (`loadLocal t <- s`) whose every mention is a
   base role — the lowerer's actual field-access shape;
3. no user `Drop` hook on the struct or on any direct field (the hook fires
   at the object's count-zero moment and reads the dying fields; per-field
   slot drops cannot fire it — and sibling hooks would fire in the opposite
   order: the walk disposes fields in declaration order, frame slots drop in
   reverse initialization order);
4. no weak field (the object walk's `rho_weak_drop` branch has no slot
   analogue);
5. no group-typed (value struct, fixed array, inline enum) or V128 field
   (group words sit at flattened member offsets the slot shape cannot
   reassemble); heap-pointer and scalar fields promote unchanged.

Refused mentions — the soundness fence, each pinned in
`packages/compiler/test/escape.test.ts`: a return, a call argument (arrays,
`Weak.new`, any user call), a `storeField` src (the struct moving into
another object), a closure capture, a whole-struct copy (`let q = p`), a
mut-method receiver (a plain `borrow` loadLocal) or a borrowed field read
through the struct (`s.inner.bump()`), a branch-select merge carrier read.

## The positional mirror (the bug the fast suite caught)

The first working draft had a real soundness hole, caught by the fast suite
(`struct-update.rho` failed the balance verifier with `slot '$esc.name' is
duplicated after being consumed`). The inliner rewrites an inlined callee's
`return structValue` into a store into a carrier whose allocation sits
INSIDE the synthesized `blockScope` while the carrier's own declaration sits
before it. The draft declared the field slots at the allocation, so rc-insert
homed them in the block's frame and dropped them at its end — before the
outer reads the carrier served. The landed law is the **positional mirror**:
every value-carrying mention of the binding (pairing writes AND bare
deferred declarations) is replaced at the exact same instruction position by
the matching slot mention, so rc-insert homes the slots in exactly the frame
the binding lived in and every drop lands where the object's own `rho_drop`
would have. A refused candidate leaves no trace: the slot locals are appended
only for survivors (the weak byte-identity pin stays byte-exact, which is
what caught the orphan-local version of the same mistake during development).

## The multi-write carrier (the tex driver's catch)

The read-temp model assumed a temp is written once, but the lowerer reuses
an if-expression's result slot across arms (`loadLocal 6 <- armValue` down
the nested match arms — the pattern the tex driver's `contrib` function
exercises heavily). The first vetting draft indexed each temp to the LAST
candidate that claimed it, so four of five arm constructors dodged vetting
and one survived into the rewrite with its carrier write deleted around it —
the self-check threw (`surviving mention of read temp 6 ... (return)`) and
the fast suite's std/tex leg caught it. The landed law: a temp may be
claimed by several candidates, a bad mention refuses every claimant, and a
temp with more than one write refuses all of them — reading a binding into
a multi-write carrier is a whole-value move the slot shape cannot express
(the same widening-path shape as `let q = p`). Pinned by the match-select
refusal in escape.test.ts.

## The scaling fix (the compile-speed leg's catch)

The first linear-enough draft walked the function's body once PER candidate
(mention collection, read-temp vetting, the self-check) — fine for kernels,
catastrophic for the inlined many-construction caller the compile-speed leg
compiles: 2000 six-line functions inline into one `main` carrying ~4000
constructor pairings, and the draft compiled it 19x slower than master
(0.57 s -> 10.8 s). The landed pass indexes candidates by local index
(`mentionedLocals` enumerates each instruction's mentioned locals once, the
walks look them up in candidate maps) and measures linear: 39/53/100 ms at
1000/2000/4000 functions, and the committed record's `compile_speed` block
answers x0.983 of master whole-compile on that shape — parity, under
load-70+ (the era runs interleave, so the ratio is same-load). The same
shape is the compiler suite's compile-scaling cadence pins, which stay
green (the load-red rounds they suffered in one chain run were proven
machine noise by the same A/B: master's own compile of the fixture swings
4.9-13.6 s under the identical load).

## The measurement

- The prize probe: `lab/results/escape-prize.json` (counters through the real
  pipeline before any change — one alloc + one drop per iteration on the
  churn shapes; the boxed-enum shape's traffic recorded untouched).
- The A/B: `lab/results/escape-stack.json` (era compilers, master 9de5d4ad
  base built at a detached worktree, `lab/escape-stack.mjs` committed — the
  harness the walls ledger's escape-proto row asked for). Three promoted
  kernels, three refusal controls byte-identical across the compilers, V8
  interleaved min-of-12 with the churn guard, a wasmtime leg, counters from
  separate instrumented builds so instrumentation never rides the timing
  modules. Final-ratio headlines (TEN-lane load, loadavg 73-84 through the
  run, legs interleaved per round so both sides sample the same window;
  churn guards green everywhere): churn-2m x0.029 V8 / x0.147 wasmtime
  (24.3 ms -> 0.62 ms — the loop's 2M allocs and 2M drops fall to the
  print's one concat), vec3-2m x0.060 / x0.246, named-500k x0.150 / x0.582
  (the field's per-iteration release honestly remaining: drops 500000 ->
  500000 while allocs go 500001 -> 1), refusal controls x1.0/x1.022/x1.002
  on V8 and x0.94-1.094 on wasmtime over byte-identical modules (spawn
  noise under load), compile_speed x0.983.
- The headline: the standing struct-churn shape — the borrow-sandwich
  prototype's honest +9.3% regression, whose mechanism analysis named the
  remaining alloc/drop cycle as the cost — loses that cycle entirely.

## The widening path (for a future lane)

1. **Boxed enums** (`allocEnum`): a tag slot plus per-variant payload slots
   re-rides the same law; the extra work is reproducing the packed type word
   `match` dispatch and the disposal walk read (`enumTag` answers from +8)
   from frame slots. The enum-churn kernel (500k allocs / 1.5M drops per
   run) is the standing benchmark.
2. **Borrowed field reads as mut receivers** (`s.inner.bump()`): a borrowed
   `loadLocal` of the field slot is exactly the right semantics; the law
   refuses today for tightness.
3. **Whole-value moves between promoted locals** (`let q = p`): needs
   per-field move pairs at the copy site and a two-state qualifier (both
   candidates promote, the copy rewrites field-wise); soundness analysis is
   the work, not the emitter.
4. **Branch-select merges**: promoting both arms' constructors and rewriting
   the merge read needs the phi-free IR's per-arm slot writes plus a merge
   law; refused today.
5. The shadow-stack design (the prototype note's) remains the route for
   anything that needs a real ADDRESS to exist — none of today's shapes do.
