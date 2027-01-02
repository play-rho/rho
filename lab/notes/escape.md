# Escape promotion: the stack-allocation half of the Allocation-and-RC row

The prototype note (`lab/notes/escape-analysis.md`) carried two halves:
the borrow-sandwich pass (`rcborrow.ts`) and a design for stack
allocation named as shadow-stack hooks in the emitter. The
stack-allocation half rides a different, strictly narrower route: **scalar
replacement** — the escape analysis qualifies non-escaping struct and
boxed-enum locals and the rewrite dissolves the constructor into plain frame
slots, so there is no shadow stack pointer, no memory-map band, no
boxed-layout duality, no emitter change at all. The design's goal (no
`rho_alloc`, no header, no RC traffic on the container, field access at fixed
identity) is met with the fields as ordinary locals — for a boxed enum, a tag
slot plus per-variant payload slots; the shadow-stack design stays the
widening path for the shapes scalar replacement cannot express (structs whose
address a future feature might need).

## The pass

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

## The positional mirror

The inliner rewrites an inlined callee's
`return structValue` into a store into a carrier whose allocation sits
INSIDE the synthesized `blockScope` while the carrier's own declaration sits
before it. Slots declared at the allocation get homed by rc-insert in the
block's frame and dropped at its end — before the
outer reads the carrier served — the failure the balance verifier names
(`slot '$esc.name' is duplicated after being consumed`,
`struct-update.rho`'s shape). The law is the **positional mirror**:
every value-carrying mention of the binding (pairing writes AND bare
deferred declarations) is replaced at the exact same instruction position by
the matching slot mention, so rc-insert homes the slots in exactly the frame
the binding lived in and every drop lands where the object's own `rho_drop`
would have. A refused candidate leaves no trace: the slot locals are appended
only for survivors (the weak byte-identity pin stays byte-exact, which is
what catches an orphan-local slip).

## The multi-write carrier

The read-temp model cannot assume a temp is written once: the lowerer reuses
an if-expression's result slot across arms (`loadLocal 6 <- armValue` down
the nested match arms — the pattern the tex driver's `contrib` function
exercises heavily). Vetting that indexes each temp to the LAST
candidate that claimed it lets an arm constructor survive into the rewrite
with its carrier write deleted around it —
the self-check throws (`surviving mention of read temp 6 ... (return)`).
The law: a temp may be
claimed by several candidates, a bad mention refuses every claimant, and a
temp with more than one write refuses all of them — reading a binding into
a multi-write carrier is a whole-value move the slot shape cannot express
(the same widening-path shape as `let q = p`). Pinned by the match-select
refusal in escape.test.ts.

## The scaling shape

A per-candidate body walk (mention collection, read-temp vetting, the
self-check) is fine for kernels and catastrophic for the inlined
many-construction caller the compile-speed leg
compiles: 2000 six-line functions inline into one `main` carrying ~4000
constructor pairings, and a per-candidate walk compiles it 19x slower than
the indexed shape (0.57 s -> 10.8 s). The pass indexes candidates by local index
(`mentionedLocals` enumerates each instruction's mentioned locals once, the
walks look them up in candidate maps) and measures linear: 39/53/100 ms at
1000/2000/4000 functions, and the committed record's `compile_speed` block
answers x0.983 of the era twin's whole-compile on that shape — parity, under
load-70+ (the era runs interleave, so the ratio is same-load). The same
shape is the compiler suite's compile-scaling cadence pins, which stay
green (the load-red rounds they suffered in one chain run were proven
machine noise by the same A/B: the era twin's own compile of the fixture
swings 4.9-13.6 s under the identical load).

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
  modules. Final-ratio headlines (TEN concurrent jobs riding the machine, loadavg 73-84 through the
  run, legs interleaved per round so both sides sample the same window;
  churn guards green everywhere): churn-2m x0.029 V8 / x0.147 wasmtime
  (24.3 ms -> 0.62 ms — the loop's 2M allocs and 2M drops fall to the
  print's one concat), vec3-2m x0.060 / x0.246, named-500k x0.150 / x0.582
  (the field's per-iteration release honestly remaining: drops 500000 ->
  500000 while allocs go 500001 -> 1), refusal controls x1.0/x1.022/x1.002
  on V8 and x0.94-1.094 on wasmtime over byte-identical modules (spawn
  noise under load), compile_speed x0.983.
- The widening's re-take: `lab/results/escape-stack-enum.json` (era
  compilers, the widening's parent 4ccd41a0d base vs the widen99 landing
  2883099fc, both built at detached worktrees, the same
  `lab/escape-stack.mjs` harness with the enum kernel measured and an
  escaping-enum twin as the third refusal control). The enum-churn kernel:
  V8 6.569 -> 1.369 ms (x0.208, churn guards green), wasmtime
  32.312 -> 16.003 ms (x0.495), allocs 500,001 -> 1 and dups 750,000 ->
  250,000 with the string payload's per-iteration release honestly
  remaining (drops 1,500,000 -> 1,000,000), module bytes 5542 -> 5468.
  The three refusal controls (the escaping-enum twin, the array-stored
  struct, the no-struct control) compile byte-identically across the eras
  with identical counters; compile speed x0.947. The widening's landing
  record `lab/results/widenings.json` carried the wall first
  (`escape-boxedenum`, x0.195 on the same-shape kernel) without the
  counters leg — the re-take adds it.
- The headline: the standing struct-churn shape — the borrow-sandwich
  prototype's honest +9.3% regression, whose mechanism analysis named the
  remaining alloc/drop cycle as the cost — loses that cycle entirely.

## The widening path

1. **Boxed enums** (`allocEnum`) — LANDED. The candidate kind widens beside
   the structs: a boxed-enum binding whose every write is the `allocEnum`
   pairing and whose every other mention is a dispatch base (`enumTag`, or a
   `loadPayload` directly on the local or on a proven write-once read temp)
   promotes to a tag slot plus one payload slot per (offset, heapness,
   width) word — the key the `loadPayload` instructions themselves carry, so
   two variants laying different words at one offset are two slots. The
   partial-variant law seeds every heap payload slot a construction does
   not write with a null word at the homing position (`rho_drop` is
   null-safe, so a dropped seed is exact; the wider variants' guarded reads
   balance on every path). The branch-select merge admits enum arms (the
   carrier's bare declare homes the slots and seeds the heap words; the
   arms' allocations expand as slot stores; the post-if binding deletes);
   `enumTag` reads the tag slot and the match's dispatch never sees a
   packed type word. Refused like a struct twin: an escaping enum (a call
   argument, an array store, a return), a weak or group-typed or V128
   payload, a layout disagreement with the def, and the whole-value enum
   move (`let t = s;` — the inactive variants' unwritten slots cannot copy).
   Pinned in `packages/compiler/test/escape.test.ts`'s widening describes.
   The enum-churn kernel (500k allocs / 1.5M drops per run) measured at
   x0.208 V8 / x0.495 wasmtime with the alloc counter falling 500,001 -> 1
   and the string payload's per-iteration release honestly remaining
   (drops 1,500,000 -> 1,000,000) — `lab/results/escape-stack-enum.json`
   (the escape-stack harness's re-take: the enum kernel measured, an
   escaping-enum refusal control byte-identical across the eras, the
   counters leg) beside the landing's own record
   `lab/results/widenings.json` (`escape-boxedenum`, x0.195).
2. **Borrowed field reads as mut receivers** (`s.inner.bump()`) — LANDED.
   The mut-method receiver read (a plain borrow `loadLocal` feeding one
   borrowed `loadField` whose value feeds one `borrowRecv` call) mirrors to
   a read of the field slot; the callee mutates the very object the slot
   names. Pinned in `packages/compiler/test/escape.test.ts`;
   `lab/results/widenings.json` carries the wall (`escape-fieldrecv`,
   x0.421).
3. **Whole-value moves between promoted locals** (`let q = p`) — LANDED,
   then FACT-GATED by the share law (2027-01-02, lane-unboxfix). The move
   target joins as a candidate and the copy site spells per-slot
   plain loads (`loadLocal` is rc-insert's copy discipline: it dups a
   surviving slot, moves a last-use one — a `declareLocal`-init or
   `storeLocal` spelling is an unconditional move and broke the balance
   when a source survived its first copy). Struct candidates only; the
   endpoints' refusals cascade to a fixpoint. Pinned;
   `lab/results/widenings.json` (`escape-wholemove`, x0.029).
   The fact gate: a plain struct is a mutable reference type, so the
   re-bind is a SHARE, and the widening's unconditional dissolution (a
   value copy at the re-bind) broke the reference law whenever a field
   write touched either endpoint — `let b = Box { v: 1 }; let mut c =
   b; c.v = 99;` printed `b.v: 1` at `--opt size/speed` against 99 at
   `--opt none` (the divergence the differential wave covwave6 caught;
   a call birth kept 99 everywhere, so the literal-constructor path was
   the culprit). The cure is the field-write census: a function-wide
   storeField-through-base walk whose dirtiness propagates backwards
   through every loadLocal naming chain; a move dissolves only while
   NEITHER endpoint is dirty (copy and share are then indistinguishable
   through every read — the wholemove kernel and every escape-stack
   kernel re-measured byte-identical, the prize shape x0.986 of base,
   and the fast suite's by-value-call pins stayed green), and a dirty
   endpoint refuses the move into the heap path, whose handle dup IS
   the share. The loop-carrier hand-off chain keeps its unconditional
   registration: its source dies at the head, so no two live names ever
   alias across it. The four law pins red-proof on the pre-cure pass.
4. **Branch-select merges** — LANDED. The carrier's bare declare homes the
   slots (and seeds an enum carrier's heap words null); the arms'
   allocations expand as slot stores; the post-if binding deletes. Pinned;
   `lab/results/widenings.json` (`escape-merge`, x0.058) beside the dying
   container's field read riding the slot read into the consuming call
   (`escape-dyingmove`).
5. The shadow-stack design (the prototype note's) remains the route for
   anything that needs a real ADDRESS to exist — none of today's shapes do.
