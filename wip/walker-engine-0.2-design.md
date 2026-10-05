# The 0.2 walker-engine design sketch (parked; not 0.1.x law)

Context: the child build's peak is 1.85 GiB against the ~2 GiB
i32 ceiling (defect 74's near-miss). The bulk is never-reclaimed
enum payload memory: 0.1.0 enums ride BORROWS — the ctor absorbs
a +1 per payload slot that no death path ever drops. The honest
fix is the filed walker-engine debt (kernel_install walker
traffic), a 0.2 language change on the self-hosted side only.

What exists already (verified 2026-10-05):
- The block-header law carries a walker_id slot ([rc][wrc]
  [walker_id][size]) and release() dispatches walkers[id](p) via
  call_indirect when managed fields exist (kernel.c ~304-340).
- WalkStamp rides the IR (IrOp.WalkStamp(b, idx)); the table id
  = 1 + nwalk + slice-elem registry index (irgen).
- k.walk.%s fns are emitted per struct with managed fields
  (emit.c:2444).

The 0.2 change, in layers:
1. Ownership: enum ctors RETAIN payload slots for real (the +1
   becomes honest) — the checker/lowering already emit Retain on
   ctor args; the death path must RELEASE them.
2. Death: an enum-typed block's walker releases each payload slot
   per the VARIANT's live layout (the tag selects the shape — the
   walker needs the enum's variant table, not just field offsets;
   this is the new machinery: per-enum walkers, id-space shared
   with struct walkers).
3. Cycle law: release walkers must be iterative (the eq/hash
   walker pattern — an explicit stack), because deep structures
   die recursively and the call stack is capped.
4. Differential care: behavior changes only in memory footprint
   (reclamation is unobservable — addresses unobservable, Eq is
   structural), so the corpus floor stays valid; the CANARY bytes
   change (new kernel traffic) and refresh per the gate 2f law.
5. Payoff estimate: the child's live set is AST+IR+emission
   buffers; the borrowed-payload garbage dominates at lower/emit
   time. Post-walker the peak should drop well under 1 GiB —
   headroom for the 4 GiB wasm32 ceiling and faster interp legs
   (less memory traffic).

Sequencing: lands as 0.2.0's first self-side language change,
behind the ring going green (H2.2) — don't start it before the
ring pins the current behavior.
