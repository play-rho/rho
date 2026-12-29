# RC leak: unswitch's shared body rows defeat rc-insert's sibling homing

Landed by the reassignment-leak cure's work lane (2026-12-30). The finding: a rho program whose loop body
declares a heap local and reassigns a loop-carried one
(`let mut out = Array.new(n, 0.0); ...; z = out;` inside a `while` with a
provable trip >= 2) leaks exactly one array per loop pass at the default
(speed) level — `__rho_live_objects()` at exit reads `reps` for
`reps >= 2`, and reads `0` for `reps == 1`. Clean at `--opt none` and
`--opt size`. The call-result reassignment control
(`z = match pick(n) { a => a }`) never leaked.

PROBE ARTIFACT WORTH RECORDING: the earlier "leaks at --opt none" readings
(the repro2 probe's `optNone` line, and the kernels-driver shape's) were an
option-spelling artifact, not a second leak face. `ProjectOptions` spells
the optimization level at its TOP level (`opt?: "none" | "size" | "speed"`,
project.ts); the probe passed `{ opt: "none" }` inside `build` — an
`EmitOptions` object that carries no `opt` field — so the option was
silently dropped and the "optNone" build compiled at the default speed
level. Re-measured on this lane with the option at its true top-level
spelling (`compiler.compile(src, { opt: "none" })`), the standalone plain
shape AND the kernels-driver shape are both CLEAN at true opt none (live=0
pre-cure), leaky only at speed/default and the features-off build (which
compiles at speed with the SIMD surface off — a real `EmitOptions` field).
One leak face exists, the optimizer-path face this note diagnoses; the
cure clears every spelling of both shapes (the driver shape's exactness
line `ck=68736253952` unchanged, live=0 at default, true-opt-none, the
dropped spelling, features-off, and both combined). The lab harness's
`compileDriver` passes `build` through as `ProjectOptions.build`, so any
lab A/B that wants a level must spell `opt` beside `build`, not inside it.

## The pipeline bisect

Pass-prefix bisect over the resolved speed pipeline
(`runPassPipeline` with `selection.only`, rc-insert + rc-verify forced into
every subset, live objects read after `main()` returned, reps = 50):

- prefixes 0..10 (tailrec through oir-lcgunroll): live = 0
- prefix 11 (adding **unswitch**): live = 50
- every later prefix: live = 50

No single pass leaks alone; unswitch is the trigger, and the leak
materializes when rc-insert walks the shape unswitch built.

## The mechanism (two halves)

1. **unswitch clones the body keeping the body's `declareLocal` rows**
   (pre-cure `buildReplacement`): both specialized copies contain
   `declareLocal local:43` for the same row — the body's `out` binding.
   The module comment's own contract says "the duplicated bodies are
   ordinary code to rc-insert", but ordinary (lowerer-produced) MIR never
   declares one row in two sibling scopes: the lowerer allocates a fresh
   row per scope. The trip law is the reps asymmetry's answer: it refuses
   `bound - start < 2`, so reps == 1 never unswitches and never builds the
   poisoned shape (that is the whole reps=1-clean / reps=2-leaky signal).

2. **rc-insert's homing is tracked in a function-global `homed` set while
   the frame slot lists are per-frame.** The RC walk takes the guard `if`'s
   arms one at a time (the then arm first, from a cloned state). The then
   arm's walk homes row 43 into the then-copy's loop frame
   (`setHome` adds it to the frame's slot list and to `homed`). When the
   else arm's walk reaches its own `declareLocal local:43`,
   `homeHas(43)` is already true — homed by the SIBLING arm's walk — so
   `setHome` is skipped and row 43 never joins the else-copy's loop frame.
   `collectFrameEndDrops` at that loop's body end iterates only the frame's
   own slot list: row 43 is absent, so the per-iteration `drop local:43`
   (the body-end release `whileBody` appends) is never emitted for the
   second copy. Every iteration of the else copy allocates `out`, dup's it
   into `z`'s carrier, and keeps the stale reference in the never-dropped
   row: the reference count of pass k's array never reaches zero once pass
   k+1 overwrites the carrier. Live at exit = every pass's array = reps.
   (The then copy got its drop and balances; the exit drop of the carrier
   releases the final array's carrier reference but not the stale row's.)

The static balance verifier cannot see this: the drop that is owed is a
DYNAMIC non-release (a drop that never executes), not a missing drop
instruction against a dup — the module's static dup/drop accounting still
balances.

## Why the cure went into unswitch.ts

The defect's deep home is rc.ts (excluded this lane — a sibling lane owns
uncommitted WIP there), but the shape that exposes it violates the
producer's own stated contract. The cure restores lowerer-shape law from
the producer side: each specialized copy now mints its own rows for every
heap row its body declares (`declaredHeapRows` + `mintRowCopies` +
`deepCloneInstr`'s fresh-row remap in unswitch.ts). A body that declares no
heap row — every shape in the differential corpus — builds with no map and
stays byte-identical. Semantics are exact because a body-declared row's
value never escapes the iteration: the loop-carried state rides the rows
declared BEFORE the loop, which the remap never touches.

The exactness line on the cured shape is unchanged
(`ck=8592031744` for the pin kernel), and the unswitch pin
(`packages/compiler/test/unswitch-heap-rows.test.ts`) reds 5/9 without the
cure and greens 9/9 with it.

## The deep fix for rc.ts (the lane that owns the file)

The global `homed` set is wrong for any producer of sibling-scope shapes,
current or future. Homing should be a property of the LIVE frame stack: a
slot is homed iff some frame on the current stack lists it; when its home
frame has popped, the slot may be re-homed into the current frame. The
`homeFrameOf` scan already reads the stack; the set is the only stale-side
state. Exact patch (against rc.ts as of 5396c635f):

```ts
  private homeHas(index: number): boolean {
    // Home tracking is derived from frames: a slot is "homed" once it has
    // been added to a frame's slot list — and its home is the frame that
    // still holds it. A slot whose home frame has POPPED (a sibling arm's
    // walk homed it first; the frame-end drops of that arm already ran) is
    // homed no longer: the next walk that initializes the slot — the
    // sibling's own copy of the declare — homes it into ITS frame, so the
    // sibling's frame-end drops release its per-iteration value. Without
    // this, a slot homed in one arm's frame is invisible to the other
    // arm's frame-end collection and every iteration of the second copy
    // leaks its object (lab/notes/rc-unswitch-sibling-homing.md).
    return this.frames.some((f) => f.slots.includes(index));
  }
```

deleting the `homed` set (its only read is `homeHas`; its write in
`setHome`; its reset in the per-function init), i.e.:

- remove `private homed = new Set<number>();` (~line 939),
- remove `this.homed.add(index);` in `setHome` (~line 966),
- remove `this.homed = new Set();` in the per-function reset (~line 1430),
- replace `homeHas`'s body as above.

No other code reads `homed`. `dropAllFrames` and `dropFramesUpTo` walk
`framesWithSlots` (the live stack) and are already correct under the
change; `homeFrameOf` already answers -1 for popped homes and the last-use
guard treats that as refusal. The behavior change beyond the leak cure: a
slot homed in a popped frame and RE-initialized later (stored again after
the sibling region) now re-homes into the current frame instead of living
with no frame-end drop at all — that is the same leak class, cured by the
same edit.

With the unswitch-side cure in place the rc.ts edit is not required for
the pinned shapes; it closes the class for the next cloning pass that
keeps sibling rows shared. The unswitch pins hold the observable law
either way.
