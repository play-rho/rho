# The memory model

The runtime's memory law: the object header, the allocator, and the drop
walk. The language-facing consequences (what a `Weak[T]` sees, when a `Drop`
hook runs, what the leak report counts) live in the reference sections —
`spec/reference/types.md` for the value shapes and
`spec/reference/modules.md` for the drop hook and the leak report; the RC
pass that inserts and verifies the counts is a pipeline stage
(`spec/internals/pipeline.md`).

## The header and the counts

Heap objects carry an 8-byte header (`strong_rc: u32`, `weak_rc: u32`), so
`Weak[T]` needs no layout of its own. Reference counting (Perceus/ARC style)
is inserted by a dedicated IR pass and verified by a balance checker before
a module is emitted — the counts are proven, not trusted. Freeing a value
walks its dying children iteratively: the runtime queues them on a drop
stack grown from the heap, so dropping depth is bounded by linear memory,
not by the embedder's call stack — a `Cons` chain millions of levels deep
drops without a trap.

## The allocator

Freed memory is recycled, not abandoned: a block whose strong and weak
counts both reach zero goes back to a size-class free list — one LIFO list
per class, exact-class pops with no splitting — and the next allocation of
the same class takes it back with its payload zeroed. The class ladder is
fine-grained below 256 B (8-byte steps 16..56, 16-byte steps 64..128, then
160/192/224 — strings hit every 8-aligned size, and coarse steps there
would round up to ~49% waste at each class top) and powers of two from
256 B to 32 MiB above. The bump pointer therefore stops growing once the
churn reaches steady state: a program's peak memory tracks its live set
rather than its cumulative allocations, and reuses the same blocks in the
same order on every run. Large requests beyond the class table, and
buffers whose size the runtime cannot recover — like a scalar-array
element buffer below the minimum class — are the documented exceptions:
they are abandoned, never misclassified.

**The string object's layout.** Header, then the UTF-8 bytes: strong_rc,
weak_rc, type tag, byte length at +12, capacity at +16, the side-index slot
at +20, the bytes at +24. The capacity word carries the ASCII flag in bit
31 — set exactly when every byte is below 0x80, which makes the character
index equal the byte index. The side-index slot is the constant-time
character access's own word: 0 means "not built"; otherwise it addresses a
raw buffer whose word 0 is the scalar count and whose words 1..n are each
scalar's byte offset (strictly increasing), `align8(4 · (n+1))` bytes — 4
bytes per scalar, built once. An ASCII string never builds one; a
non-ASCII literal's is built when the module does (pool bytes the emitter
patches the slot to); a heap non-ASCII string builds it at most once, on
its first indexed read (`charAt`, `charIndexAt`); a concatenation answers
an unbuilt slot (the fresh block's zeroed slot, or the in-place growth's
freed-and-cleared one — the appended bytes change every offset after the
seam). The index is the immutable bytes' pure function, so the slot write
is a benign memoization a retain shares; the disposal walk releases the
buffer when the string dies, and a literal's index lives in the immortal
pool needing no release. This is what keeps `charAt` O(1): indexing a
10k-scalar string 10k times reads in linear time (the A/B record against
the walk-from-zero shape lives in `lab/results/strchar.json`).

**One growth law for strings and bytes.** A growing collection's fresh
capacity lands on the class ladder; it never doubles past it. An owned
string's `+=` growth (and the scalar-append family beside it) fills the
size class the enlarged request lands in — the fresh capacity is
`classSize(class(24 + total)) - 24`, so the allocation request names the
class boundary exactly and every growth step reserves one class, fully
used, instead of a doubled capacity straddling into the next class for a
block up to twice the bytes the string needs. Bytes and arrays double with
class-exact power-of-two requests (the cap itself, or cap × stride, is a
class size at every step), and below 256 B the fine band's doubling stands
(its straddle is at most 7 bytes) — so the observable law is one: every
growth step lands on a class boundary. A class-filled capacity recovers
through the drop walk's `align8(24 + cap)` to exactly its own class, and
growth stays amortized: one realloc per class crossing, the doubling
chain's own O(total) copy bound. The A/B record against the restored
doubling law lives in `lab/results/strgrow.json`.

Allocating past the linear memory limit imports nothing non-standard: the
growth refusal compiles to a trap that carries the kind-2 failure record,
so the module stays a plain WASI command (the abort law — every runtime
allocation happens before the state changes it enables, and the abort ends
the call — is `spec/reference/modules.md`'s, under Runtime failures).

## The trap law: a trapped instance stays safe, and its leak is counted

A trap writes its record and stops the call — no `Drop`, no `defer`, no
unwinding (under `abort`, today's default; the `unwind` build mode is the
next section) — and the objects the stack's locals owned stay counted.
Three laws make that safe to build on.

**Memory safety, stated and pinned.** Every runtime operation traps BEFORE
it mutates a memory structure: an allocation's grow path advances the bump
pointer only after `memory.grow` answers, a `push` installs its new buffer
(cap and data words) only after the reallocation succeeded, a hash table's
rehash allocates the fresh slot and control arrays before the old table's
header moves, the disposal/trace/collector stacks and the alloc-log table
reserve before their state cells update, and every checked access compares
before it stores. After any trap the free lists and every RC header are
valid, so the instance is safe to call again — what may be half-changed is
the program's LOGICAL state (an interrupted sort's permutation, a loop's
progress), never the heap.

**The record names the failure class, and the library kinds name theirs.**
The record's kind word is the ABI's vocabulary (`spec/abi.md`, the trap
record's table): kinds 1-13 are the compiler's own checked operations, and
kinds 14-17 are the LIBRARY kinds — the closed set the std trap entry
(`std/trap`'s `raise`) takes (14 the library invariant failed, 15 the
unsupported shape, 16 the buffer changed under a callback, 17 the dense
index out of range). The library kinds spend all three operand words on
their own, so their trap site rides the record's message-pointer word with
the message-length word staying 0 — a message is not part of the record;
the rendered operands and the panic hook speak, and the site resolves to
file:line:col the way every other kind's offset word does. The entry is
for a caller's program bug of the class an index form already is; input a
caller can validate is a typed error and never takes this door.

**The leak is an upper bound the host can read.** Every export entry —
`main` and every `pub fn` export, the same instance-entry set that resets
the stack budget and the trace count — records the live-object count into
a fixed memory word (`TRAP_ENTRY_LIVE`, the layout table in `ir.ts`) in
its prologue. After a trap the specification export `__rho_trap_leaked()`
answers the difference: the trapped call's surviving allocations, the
objects its locals still owned when the frames were abandoned. The host
side answers `trapState() -> { kind, leaked }` (kind 0 = nothing pending;
`leaked` is reported only alongside a nonzero kind), and `memory.stats()`
reads the same record. An export entry that calls another
exported fn as ordinary code restarts the window at the inner entry —
exact for every host-initiated call, and it never overstates the leak.
Because every kernel traps before it mutates, the leaked blocks are
counted and addressable, and the exit-time check (`__rho_live_objects`
=== 0) reads only what genuinely survived.

**The guidance, written.** Logical invariants may be broken: the user's
data may be half-changed, so a STATEFUL kernel is re-instantiated after a
trap and a STATELESS one may continue — the trap stops the call, never
the instance, and every later export call runs to completion correctly.
The record stays pending across those clean calls (write-on-trap; only
`main`'s re-entry clears it), so a host reads the `trapState()` pair right
after the trap it responded to. Resources held only by locals — files,
locks, host handles — leak under the default `abort` mode: there is no
drop walk on the trap path, so the count includes whatever those
wrappers owned (the `unwind` build's pads run the drops — the section
below).

## Unwinding traps: the `panic = "unwind"` build's pads

The default panic mode is `abort` — the section above, byte-identical to
the plain emitter (pinned). An unwind build is an explicit opt-in
(`[build] panic = "unwind"`, the compiler API's `EmitOptions.panic`),
legal because the default follows the build's browser floors and a
measured target engine below the landscape floor (the floor-measuring
machine's wasmtime 40) refuses the exception-handling proposal's bytes,
while the pinned CI runtime (wasmtime v52.0.1) already validates them —
the measurements and the recheck law live in
`lab/results/exception-handling.json`, the engine rows in
`docs/engine-matrix.md`. An unwind build records the
`exception-handling` tier in its `rho_abi` section, so every host probes
before instantiate and refuses by name.

**The unwinding.** A trap — and a `std/process` exit — unwinds through
the exception-handling proposal's `try_table`: every function whose body
carries cleanup (registered defers or RC frame slots) wraps its body in a
`try_table` whose clauses route the trap tag to the record-writing
landing; there is no user-visible catch anywhere. The only pads that
TERMINATE the unwinding are the export boundaries (`main` and every root
`pub fn` export — the instance-entry set) and the plumbing exports' own
(`rho_drop` and the other host doors, whose bodies are fixed runtime
wraps). Each intermediate function's landing pad runs the cleanup and
rethrows the same exception outward (`throw_ref` consumes the exnref it
caught), so the unwinding visits the functions innermost call first and
each function's pad covers only its own frames.

**A pad's content, per function, in order.** First the guarded defer
replays — one per registration, reverse registration order (innermost
first), each guarded by its registration's pad-flag local (one extra i32,
set 1 at the `defer`, cleared before every natural replay): at any trap
point exactly the not-yet-run registrations execute, so a block whose
defers already replayed at its natural end skips in the pad. Then the
frame-end drop walk — every completed frame, innermost first, each
frame's slots in reverse initialization order, the exact shape the
natural scope-end walks use. The replay-before-drops order is the
ownership law: the defers' captured operands are still owned in the pads
(each replay consumes its captures and zeroes the slots), and the walk is
replay-safe because the slot discipline zeroes as it goes — a slot the
body already released reads 0 and `rho_drop(0)` does no memory work; a
slot still owned is released exactly once. The observed order for a trap
below nested scopes is therefore: the innermost function's defers, then
its drops; then each enclosing function's defers, then its drops.

**The boundary.** The trap landing writes the record from the caught
payload (five words then the kind word, the record contract), fires the
panic hook under the abort body's guards, restores the instance state,
and executes `unreachable` — the host sees today's trap, record and all.
The restore is the budget law: the stack counter returns to the
PRE-ENTRY value the entry's own prologue saved (`ENTRY_SAVED_STACK`,
layout.ts — not 0), because frames above the boundary may keep running
(a host shim recovers a re-entrant export's trap and its caller
finishes), and a survivor's exit discharge must subtract from a counter
that still holds its charge. Under unwind the boundary's pad has already
released the trapped call's objects, so `__rho_trap_leaked()` reads 0
after an unwound trap — the abort section's leak law is an `abort`-mode
law; the record's kind stays the trapping operation's own.

**The exit handoff.** `std/process`'s exit never calls its host import at
the source call site under unwind: the host shim's throw is a host-side
exception no `try_table` can catch, and calling it there would abandon
every frame without cleanup. The handoff itself is the exit intrinsic —
`core/raw`'s `rawExit`, whose extern lowers to the fixed
`rho_process.process.procExitHost` import every embedder binds;
`std/process`'s `exit` is the user surface spelled over it, and any rho
wrapper a source spells around the call keeps the same law. The unwind
build recognizes the exit landing by the intrinsic mark — the compiler
pins the extern's wasm field and marks the declaration — never by the
name a source spelling would derive. The call site throws the module's
exit tag (the status word is the tag's parameter); the unwinding runs
every pad down to the export boundary, and the boundary's exit landing
runs the same restore and hands the status to the same host import — the
host's `RhoExit` surfaces after the pads, exactly as the exit pin states.
Exit is not a trap: the record stays clean and the instance stays usable.

**Verification and parity.** The pads are composed after RC insert from
facts the lowering and rc-insert recorded on the IR (`fn.padDefers`,
`fn.unwindFrames` — the `unwind` pass, composed by `buildUnwindPads`), and
the pass moves nothing: trap parity (a trapping instruction never moves
across another) extends to the pads because the pad's instructions are
the lowering's own replay sequence and rc-insert's own recorded drops,
never re-ordered. The pad defers are balance-verified as a second body
over a maybe-seeded state (at a trap point every slot is owned or already
zero); the drop walk is verified structurally — every pad drop names a
heap slot some completed frame homed, and no slot drops twice in one pad.
A violation refuses the build with E9001. The inliner refuses callees
that carry pads (their flag stores would be remapped away from the pad's
indices); the function stays out of line. The plumbing doors' wrappers
carry a typed catch for the trap tag — a trap inside a door's own work
terminates there with an honest record — and no hook fire and no restore
(they are not instance entries). A trap inside a function pad's own work
escapes to the next enclosing handler; nothing runs it twice. The
boundary is the last handler, so its landing's own work runs guarded:
a trap tag raised by the pad's replays or drops — or by the hook's
fire — writes the inner payload's record (the kind word stays the
trapping operation's own, the abort build's natural-replay answer) and
restores the entry state before the ordinary trap, an exit tag raised
by a deferred `std/process` exit hands its status to the same host
import, and the hook never fires twice.

**The happy path and the abort build.** A function without cleanup emits
no wrapper and no pad — its bytes are the abort build's; a
cleanup-carrying function's body bytes are unchanged, only wrapped. The
pad cost is recorded, not chased: `lab/results/unwind-pads.json` states
the deltas once. `wasm-opt` composes: Binaryen 125 with
`--all-features -O2` preserves the real landing shape (a `throw` →
handler ending in `unreachable`) behavior-identically, so no composition
wall exists to refuse; the composition check rides the CLI's wasm-opt
suite (`packages/cli/test/wasmopt.test.mjs`), whose semantics guard
holds an optimized unwind build to the plain build's exact audit.

## Escape promotion: non-escaping constructors never allocate

A heap struct whose every use stays inside its function does not need to be
a heap object at all, and the compiler proves it: the escape-promotion pass
(a pipeline stage, `spec/internals/pipeline.md`) qualifies a constructor
binding whose every write is the constructor's own pairing and whose every
other mention is a field access, then dissolves the object into plain frame
slots — the fields become ordinary locals and the allocation, the header
and the container's `rho_drop` never exist. A scalar field rides an
untracked slot; a heap-typed field (a string, an array, a nested struct)
rides an owned slot with exactly the discipline any user local has — reads
dup, overwrites release the old value, and the scope-end, `break` and
`continue` walks release it exactly where the object's own disposal walk
releases its fields. The rewrite obeys a positional mirror: every
value-carrying mention of the binding is replaced at the same instruction
position by the matching slot mention, so the balance verifier's frame
homing treats the slots as the binding it replaced (the case that matters
is the inliner's early-return carrier, whose allocation sits inside the
synthesized block while the binding's declaration sits before it).

The qualification widens to five shapes past the first landing's narrow
form (the recorded measurement, `lab/results/widenings.json`; the
compiler suite's `escape.test.ts` holds every firing pin and every
kept-refusal pin byte for byte):

- **Boxed enums.** A boxed `allocEnum` binding dissolves into a tag slot
  plus one payload slot per (offset, heapness, width) word — the key the
  `loadPayload` instructions themselves carry, the inline-group layout
  record (spec/abi.md chapter 2) names the family of. A variant with fewer payloads
  than the widest one leaves real frame slots its construction never
  writes; each such heap slot is seeded with a null word at the slot's
  homing position, so the guarded payload reads balance on every path
  and `rho_drop`'s null-safety makes a dropped seed exact. `enumTag`
  mirrors to the tag slot, `loadPayload` to the word's own slot.
- **The mut receiver through a borrowed field read.** A mut-method call
  whose receiver step reads the binding into a borrow temp feeding one
  borrowed `loadField` mirrors to a read of the field slot — the callee
  mutates the very object the slot names, and rc-insert's ordinary
  local discipline carries the call's borrow.
- **The whole-value re-bind** (`let q = p` / `q = p`, an inlined call's
  parameter binding spelled the same way): a plain struct is a mutable
  reference type, so the re-bind is a SHARE — and two frame-slot homes
  cannot share. The copy site therefore rewrites to per-field slot
  copies (rc-insert duping or moving each heap field exactly as the
  object's field would have moved) only while the share law's
  field-write fact holds: neither endpoint ever writes a field anywhere
  in the function, and copy and share then answer every read
  identically. A field write through either endpoint — directly, or
  through one of its read temps — refuses the move into the heap path,
  whose handle dup IS the share the law spells, so a write through one
  name stays visible through the other at every opt level (the
  former unconditional dissolution hid it: a literal-born local printed
  its own stale field where `--opt none` printed the shared write). The
  loop carrier's entry hand-off keeps its own soundness shape: the
  chain's source dies at the head — only the carrier's home lives on —
  so no two live names ever alias across it, and the churn promotion
  rides it unchanged.
- **The branch-select merge** (`let p = if … { A } else { B }`): each
  arm's allocation writes a bare-declared carrier, the binding reads it
  after the `if`; the slots home at the carrier's own bare declare (the
  positional mirror's frame law), the arms' allocations expand into
  slot stores and the post-if binding deletes. The match-select chain
  (nested arms, the final arm `unreachable`) is the same shape.
- **The dying-container move**: a field read whose value feeds an
  owning consume — a call argument, a `concatN` piece, a `return`, a
  `storeField` source, another constructor's field source — mirrors to
  a slot read, and rc-insert's last-use move or dup carries the
  transfer: a surviving container honestly copies, a dying one moves,
  both balanced.

The refusals are the soundness fence, and each keeps today's heap path
unchanged: the container itself escaping (a return of the binding, the
binding as a call argument or a store into another object's field, a
closure capture), a whole-struct copy into a target that does not
itself qualify, a whole-value re-bind whose endpoints take a field
write (the reference share the heap handle carries), a whole-value move
of a promoted ENUM (the inactive
variants' unwritten slots have no copy to give), the container consumed
whole where a reference to the dissolved object would have to exist, a
user `Drop` hook on the struct or a direct field (the hook fires at the
object's count-zero moment and reads the dying fields, which per-slot
drops cannot do — and sibling hooks would fire in the opposite order),
a weak field, and a group-typed (value struct, fixed array, inline
enum) or V128 field. Tuples already ride the zero-heap group shapes. A
refused constructor compiles byte-identically to the no-pass shape;
nothing observable about a promoted one changes — `__rho_live_objects`
never counts the object (it never existed), the allocation counters
never see a site, and `weak` timing is untouched because no reference
to the object ever escapes the frame.

## The threads build's shared region

A threads build (`[build].features = ["threads"]`) reserves one more
region between the static data and the bump heap: the **shared region**,
a fixed-size, zero-initialized, immortal block whose first address
the atomic operations' `atomic_region_base()` answers. THE THREADS DESIGN
LAW puts it there: rho heap objects — strings, structs, closures — are
single-threaded forever (their RC headers are plain words no second thread
may touch), so the only bytes that ever cross threads are the RAW scalars
a program places in this region through the atomic operations (the bare
builtins, `std/atomic`'s typed wrappers, and the patterns built on them —
the handoff, the generation counter, the barrier).
Nothing the allocator hands out can overlap it and nothing frees it, so
an address taken once stays valid for the module's whole life on every
instance sharing the memory. The default size is 4096 bytes — an address
space the deterministic proofs and std/parallel's coordination cells fit
in with room to spare — and `shared-region-bytes` in `[build]` (the
compiler API's `EmitOptions.sharedRegionBytes`) spells a larger one: an
8-aligned integer of at least 16 bytes (16 keeps std/parallel's
coordination block addressable), reserved as static data, so the initial
memory auto-fits over it and a region the memory limits cannot hold
refuses through the ordinary layout error naming the page count. The key
without the `threads` feature refuses too — a region exists only where a
shared memory does. A threads build without the key is byte-identical to
the unspelled shape.

## Static closures: the immortal closure pool

A non-capturing closure is the one heap shape whose object carries no
per-instance state: the header is inert (a fn value cannot be compared,
hashed, shown, serialized or held weakly — the checker refuses every identity
read, so no law ever looks at the count), the capture layout is the shared
empty one, and the only live word is the funcref-table slot of the hoisted
body. `static-closures = true` in `[build]` folds every such creation to an
address in a static pool below the heap start — the string-literal pool's
law exactly: a block with the `IMMORTAL_RC` strong word, one per distinct
(capture-layout tag, hoisted-body slot) pair, laid out in the deterministic
kept-function order. The creation compiles to one `i32.const`: no
allocation, no free-list traffic, and the reference-count twins range-check
a pointer below the heap base out before touching a header, so a static
value's dup and release do no memory work at all. The value IS the
function's identity — same type, same body, one block — which is
unobservable because there is no `==`, hash or show over fn values to read
it through. The dispatch is untouched (the slot word at +12 stays what the
indirect call loads); capturing closures and trait-object boxes keep
today's heap objects (their captures and vtable payloads are real state),
so an on-build program with no non-capturing site emits byte-identically to
the plain shape, and the off build always does. The pool rides the threads
tier's layout (the reservation sits after the shared region, before the
bump heap) and composes with every instrument: the allocation counters and
the alloc-log see nothing, because there is nothing to see.

## The cycle collector and the whole-heap reset

The **cycle collector** is the opt-in safety net for the shapes RC cannot reach.
`cycle-collector = true` in `[build]` links every heap object into a registry (an
eight-byte trailer per object, riding the allocator's size-class slack) and
exports `rho_gc_collect() -> i32`, which runs Bacon–Rajan trial deletion over the
whole heap in five passes — stale-entry unlink and buffered-count snapshot,
internal-reference subtraction, root restoration for everything externally
referenced, a garbage flood that counts each island's nodes, edges and connected
components, and a once-only disposal pass. It answers the number of cycles freed
(one independent ring per connected garbage island), it is full-heap and
O(live + dead-since-last-collect), and it is idle-time work: legal whenever the
program is not mid-call. A value the host holds across the call — a view, an
unfreed rich result — carries a strong count no heap object owns, reads as an
external reference, and survives. A `Drop` hook that runs during the disposal
may allocate (its objects sit the pass out) but must not resurrect garbage, the
standard finalizer law. RC still frees everything acyclic deterministically; the
collector never runs by itself. The default (`false`) emits no trailer, no
registry and no export — byte-identical to the plain shape.

The **whole-heap reset** is the per-request tool for request-shaped workloads.
`heap-reset = true` in `[build]` exports `rho_abi_reset() -> i32`, which drops
every object in the registry — each `Drop` hook running exactly once, in
registry order — then rewinds the allocator wholesale: the bump pointer back to
the heap start, every free-list head emptied, the live counter and the registry
zeroed, so a server handles each request in a fresh module state without
re-instantiating. It answers the number of objects dropped. LEGAL ONLY WHILE THE
HOST HOLDS NO VIEW: a reset drops objects the program cannot see anymore,
including one the host holds a view over — the generated web glue refuses
`reset()` while any view it handed out is live; a raw host upholds the law
itself. The default (`false`) exports nothing — byte-identical to the plain
shape. Either flag's build composes with `alloc-log` (the collector's disposal
and the reset both retire the leak-report entries, so the table keeps counting
exactly what `__rho_live_objects` counts).
