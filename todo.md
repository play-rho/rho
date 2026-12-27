# rho — what remains

Numbers are never reused.

**This file is an implementation reference, nothing else.** It is the list
of work not yet done, written so an implementer can land each item whole.
It keeps no record of what is done: an item leaves this file in the commit
that meets its acceptance, and nothing here says "landed", "stands" or
"in flight". The law lives in the
standard documents only — `spec/` for the language, the ABI, the style and
the versions; `docs/` for the gates, the status and the errors; `lab/results/`
for the measurements — and those are the files this project maintains. A
landing writes its law into the spec and its numbers into a record, then
deletes its item; it never summarizes itself here. Nothing outside this file
may cite a todo item: no "item 52" in a spec chapter, a lab note, a source
comment or a test name — a document that needs the law states the law, and
points at the spec section that holds it.

Working rules for every item:

- One item per landed whole, `pnpm build && pnpm test` green, `master` merged
  first: an item too large for one commit names its slices in its own text,
  each slice green, reversible and merged in order, and the item leaves when
  the last slice lands.
- Each item lands whole: rule → diagnostics → std/examples migration → tests →
  docs. The syntax index turns red when a change skips the docs.
- Each item is written as **Why** (the observation that makes it a problem),
  **Change** (the rule to implement) and **Acceptance** (the test that proves
  it) — the present tense describes the tree before the item, never after.
- A feature is called working only when a test compiles and runs it; a
  performance lever lands with its A/B record under `lab/results/`; a refusal
  lands with its diagnostic, its fix and its page in `docs/errors.md`.
- The landing commit deletes the item, writes the law into `spec/` (and the
  site's spec port), the measurement into `lab/results/`, and the decision —
  if the item settled one — into `spec/charter.md` or the reference chapter it
  belongs to, and removes every "item NN" pointer the work touched.
- An item in flight names its lane in the Order section; the lane's merge
  deletes the item, it does not annotate it.
- **Every command is memory-bounded.** No agent or lane starts a fuzz,
  test, build, benchmark, profiler or measurement command without a hard
  resident-memory ceiling over its whole process tree: the default is
  2 GiB per process and 4 GiB per command tree, and any heavier run names
  its bounded budget in advance and runs alone. `nice` only lowers
  scheduling priority, and Node's `--max-old-space-size` bounds only the
  JavaScript heap; neither bounds native V8 or WebAssembly compiler
  allocations. A breach kills the whole process group, is recorded as a
  finding with its command and seed, and is never auto-respawned. Launch
  every heavy command through `tools/memwatch.py run … -- <command>`,
  which enforces these ceilings, and keep `tools/memwatch.py watch`
  running as the safety net for commands already started without it.

## Language

### 174. Bracket index lists resolve to the `Index` impl's overloads

**Release class.** Blocking.

**Why.** An index expression takes one operand today: a comma inside the
brackets is a syntax error whose message names explicit type arguments as
the only reading, an `impl Index` may declare exactly the trait's two
methods, and every index form answers the associated `Item`. A dense array
of runtime rank therefore has no spelling for `a[i, j]`, its accessor takes
an index array per call (an allocation per access), and nothing spells a
mask or a range as an index. The numeric surface teaches this law in its
first hour, and an index law changed after publication is a breaking
redesign.

**Change.**

- A bracket may hold a comma-separated list of index expressions. One
  component that is not a range keeps today's meaning exactly, and a
  bracket holding one range value follows item 175. Two or more components
  lower to a call of the receiver's `get` (a read) or `set` (a write, the
  compound forms included) with the components as the call's arguments in
  written order — no index array and no tuple is built, whatever the arity.
- An `impl Index for T` may declare further `get` and `set` overloads
  beside the trait's required single-index pair. A list resolves against
  the impl's overloads by the ordinary overload rules (an exact match beats
  a member reachable only by widening; two members reachable only by
  widening are the ambiguity). A list no overload takes is refused at the
  call, the candidate signatures named.
- The required single-index `get` keeps its law untouched: it answers
  `Item`, never an `Option`, and traps out of range. A further overload
  answers the type it declares and states its own failure law in its
  documentation, under one refusal that holds for every index form: no
  overload's answer is a `Result` or an `Option` (the impl is refused
  naming the trait, the overload and the trap law of item 177), and a read
  that may fail is an ordinary method.
- The list form dispatches at compile time like the single one, and `dyn
  Index` stays out of the language.
- The formatter, the tree-sitter grammar, the editor syntaxes, the LSP's
  hover and completion, the syntax index, the types reference, its site
  port and `docs/errors.md` change in the same landing.

**Acceptance.** Index programs under `tests/syntax/` compile, format
idempotently and run: a two- and a three-component read and write through
an `impl Index`, a compound form, a list whose components are of different
types, the refusal naming the candidates with its fix and its
`docs/errors.md` page, and the single-index behavior unchanged beside them.
An IR/allocation pin shows the list form builds no index array and no tuple
at any arity and that a compound form reads once and writes once; the
formatter round-trips every new form without losing a comment, the
tree-sitter grammar parses each, and the LSP's hover, completion and
fix-its for them are exercised through the installed editor; the full
suite is green.

### 175. Range values and open-ended slices

**Release class.** Blocking.

**Why.** `a..b` and `a..=b` are spellings of `for` iterables and patterns
only; a slice spells both bounds (`xs[start..end]`), and the open forms
(`xs[..end]`, `xs[start..]`, `xs[..]`) are pointed syntax errors. A dense
array cannot offer a row range, a stepped range or a reversed range through
a bracket without a value to hand to its `get`, and a second range spelling
(`a[1:3]`) beside `xs[1..3]` would live in the language forever.

**Change.**

- A range becomes a value: `a..b` (end exclusive) and `a..=b` (end
  inclusive) are ordinary expressions of one inline value type carrying a
  start, an end and a step; the open forms `..b`, `a..`, `..` and `..=b`
  leave an endpoint unset. The step is 1 as written; `r.step(n)` answers
  the same range with step `n` (a negative step walks from the far end) and
  `r.rev()` the reversed range.
- The edge laws are settled in the design record (item 172) and written
  into the statements reference: how an unset endpoint is encoded; the
  precedence of `..` among the operators; what `len()` answers for a
  stepped range; a zero step (refused — a literal step at compile time, a
  computed one by the invariant trap); a negative step with an unset
  endpoint; an endpoint that overflows the index type (checked by the
  index law); an inclusive range with a step (whether the end is included
  when the step does not divide the span); a reversed range's `len()`.
- `for x in r` accepts a range value as its iterable; a range pattern keeps
  its meaning.
- `xs[a..b]` over an array, a buffer or a slice keeps today's
  borrowing-slice meaning and gains the open ends as the sugar for `0` and
  the collection's length; `..=` is refused there as today (a slice's end
  is exclusive).
- On a type with `impl Index`, a bracket component that is a range value
  resolves through item 174's overloads: the overload for a range answers
  what it declares (for the dense array, a view) and states its own failure
  law. A stepped or inclusive range as a slice of an array or a buffer
  refuses, naming the collection method that serves.

**Acceptance.** Range programs under `tests/syntax/` compile, format
idempotently and run: a range value bound and passed, each open form as a
slice of an array and of a buffer, a stepped and a reversed range, a range
component of an index list answering a view through an `impl Index`, `for`
over a range value, and every edge law of the record with its refusal or
its answer; the results agree on both engines. An IR/allocation pin shows
a range value is an inline value (no allocation), an open-ended slice of an
array allocates nothing, and a range component through an `impl Index`
allocates nothing beyond what the overload itself allocates; the syntax
index, the formatter round-trip (no comment lost), the tree-sitter grammar,
the LSP's hover and completion for a range value, the statements reference,
its site port and `docs/errors.md` are green and updated in the same
landing.

### 176. Operator traits take a right-hand type

**Release class.** Blocking.

**Why.** Every predefined binary operator trait spells its method with the
right operand at `Self`, and coherence keys an impl by trait and
implementing type. `a * 2.0` on an array of `f64` has no impl to write: the
scalar operand is not the array's type, and a second impl of `Mul` for the
same type is the overlap the checker refuses. Every array–scalar expression
spells a method today, and the first release's numeric surface is where
users learn whether `*` works.

**Change.**

- Each predefined binary operator trait (`Add`, `Sub`, `Mul`, `Div`, `Rem`,
  `BitAnd`, `BitOr`, `BitXor`, `Shl`, `Shr`) gains an associated type
  `Rhs`, bound to `Self` by an impl that does not name it, so every existing
  impl and every existing `T: Add` bound is unchanged.
- Coherence is keyed by trait, implementing type and `Rhs`: two impls of one
  trait for one type are legal when their `Rhs` bindings differ and refuse
  when they coincide.
- `a op b` resolves by the left operand's type and the right operand's
  type; a compound assignment `x op= y` requires the resolved impl to
  answer the type of `x`. `Eq` and `Cmp` keep their law (both operands the
  same type, `bool` and `i32` answers), so a comparison that answers a mask
  is an ordinary function.
- The left operand's law stays: an operator trait is never implemented for
  a primitive, so `2.0 * a` has no spelling, and `dyn` stays out of the
  operator traits.
- An operator trait impl for a generic type may need a bound the type's
  declaration does not carry — the dense array's operators exist for its
  `Dtype` rows only — so it takes the bound on the block (item 185):
  `impl[T: Dtype] Mul for NdArray[T]`.

**Acceptance.** Operator programs under `tests/syntax/` compile and run: an
array–scalar and an array–array `*` through two `Rhs` bindings of one
type, the compound form through each, the coherence refusal of two impls
with the same `Rhs` and its `docs/errors.md` page, and every existing
operator impl and bounded generic unchanged. An IR/allocation pin shows an
array–scalar operator chain allocates exactly the temporaries its spelled
intermediates (one per binary operator) and nothing per element; the
generics reference, its site port and `docs/errors.md` carry the law; the
formatter round-trips the `Rhs` spelling and the LSP's hover names the
resolved impl; the suite is green.

### 177. A trap entry for libraries

**Release class.** Blocking.

**Why.** A trap is the language's one unrecoverable failure, and every
index form, division by zero and out-of-range window raises it with a
located record. The only door that stages a record with a kind and operands
is `core/raw`'s `trap`, which std units import and no library is meant to.
A library that must trap — an operator on a shape mismatch broadcasting
cannot resolve, an index list whose arity is not the array's rank, a buffer
changed under a callback — has no sanctioned spelling, and an invariant
checked through an out-of-range access on purpose reports the wrong record.

**Change.**

- One public entry in std raises a trap with a located record. It takes a
  kind from a small closed set the std names (an invariant failed, an
  unsupported shape, a buffer changed under a callback) and up to three
  integer operand words the record carries; the call site is the trap site.
  A message is not part of the record: the trap hook and the rendered
  operands speak.
- The kinds join the ABI's trap chapter with their numbers; the panic hook
  sees them like every trap; under the `unwind` build the pads run as for
  any trap.
- `docs/errors.md` gains the page: what a library uses the entry for (a
  caller's program bug of the class an index form already is) and what it
  never uses it for (input a caller can validate — that is a typed error).

**Acceptance.** A library raises the entry and the run ends with a record
naming the kind, the operands and the call site; the panic hook receives it
like every trap; under the `unwind` build the pads run; the
`docs/errors.md` page exists and the diagnostics registry carries the
entry's kinds; the ABI chapter, the internals memory reference and the
site's port name them; a claimcheck probe passes.

### 178. Typed scalar loads and stores over byte storage

**Release class.** Blocking.

**Why.** The narrow integer types are complete as scalars, but an array of
them is word-wide (`Array[i8]` holds a four-byte word per element), and
the 16-bit float storage types are the only non-byte cells the language
packs. The numeric stack's stored dtypes — int8, uint8, int16, uint16, the
8-bit floats, the 4-bit formats — are to live as bytes (item 168): a byte
buffer is already compact, already carries the 16-byte lane windows,
already crosses to the host as a `Uint8Array` the host reinterprets with
any typed-array class, and nothing computes narrower than the machine word
anyway, which is how the hardware computes too. What byte storage lacks is
the scalar path: a typed read of an `i32` or an `f32` at a byte offset is
assembled from byte reads and shifts by `std/bits`' bit-level readers —
several instructions where one serves — so a scalar kernel over stored
dtypes would lose to a JS TypedArray loop before it started. One zero-copy
law is also unwritten: a host view's life against the memory's growth.

**Change.**

- `Bytes`, `Array[byte]` and `Slice[byte]` gain typed scalar loads and
  stores at a byte offset — `loadI8`, `loadU8`, `loadI16`, `loadU16`,
  `loadI32`, `loadU32`, `loadI64`, `loadF32`, `loadF64` and their `store`
  twins — little-endian by the wasm memory law. Each is bounds-checked
  against the byte length (the whole width must fit; the index-out-of-bounds
  record names the offset and the length) and has an `*Unchecked` twin;
  each lowers to one wasm load or store instruction, sign- or zero-extending
  as its name says.
- Alignment becomes a stated law of two parts. A buffer's data starts
  8-aligned, so a typed array over a whole buffer and a lane load over a
  window at a multiple of the lane width are aligned. Every scalar load and
  store of this item accepts any byte offset — a `Slice[byte]` begins where
  the slice begins — and lowers to the same one instruction; the offsets 1,
  3 and 7 are pinned.
- The lane windows over byte storage are unchanged (the `I8x16` and `I16x8`
  windows, `loadBytesF32x4`/`loadBytesI32x4`, the wider families by
  bitcast); their `*Unchecked` twins are verified to exist for every width
  a stored dtype uses.
- No packed `Array[i8]`, `Array[i16]` or `Array[u16]` and no 8-bit float
  scalar type joins the language: the numeric stack stores those dtypes as
  bytes. The word-wide arrays keep their layout, and their documentation
  says the numeric stack does not use them for storage.
- The host boundary gains no kind: byte storage crosses as it does today (a
  `Uint8Array` by copy, a zero-copy view under `[web.views]`) and a host
  reinterprets it with the class the dtype names. `Array[u32]` and
  `Array[u64]` have no host kind today and gain none: their rows cross as
  bytes, as every row can (item 167).
- **The view's life is the boundary's standing law**, not a numeric one.
  The reference and the hosts documentation restate what the ABI reference
  already states for `[web.views]`: a zero-copy view is valid until a call
  that may grow memory and is owned by the host until the glue's
  `release(view)` — read by the host as "until the next call into the
  module". The documentation names every event that ends an ordinary
  view's validity, because linear memory growing is only one: a buffer's
  block also moves when an alias grows it, and a freed block is reused by
  the next allocation of its class (`spec/internals/memory.md`), so a
  module built with `fixed-memory` has removed one class only and no view
  is durable for its sake. A host that must hold a buffer across calls
  takes the numeric handle's pin door (item 167).

**Acceptance.** IR pins show one instruction per load and store and the
checked form's check shape; the alignment pins hold (a typed array over a
whole buffer is aligned; a load at each of the offsets 0, 1, 3 and 7
answers the same value); a load whose width ends exactly at the buffer's
last byte succeeds and one whose width crosses it traps with the record
naming the offset and the length; the byte order is pinned (a stored `i32`
reads back the same through `loadI32`, through a `Bytes` window beginning
one byte before it, and after a round trip through the host); a sub-range
of a buffer loads and stores independently of the bytes around it; a
scalar kernel over byte-stored `i32` and `f32` data times with the same
kernel over `Array[i32]`/`Array[f32]` within the calibrated noise, with
the record under `lab/results/`; the view-life tests pass (an ordinary
view is not used past a call into the module, as the boundary law states;
a block freed and taken back by the next allocation is observed from the
host; a view over a plain memory is detached by a growth and a view over a
shared memory is not); the builtins reference, the hosts and ABI
documentation, the syntax index and the site's port change in the same
landing; the suite and the claimcheck probes are green.

### 180. A type parameter named through a projection, and a phantom parameter

**Release class.** Blocking.

**Why.** A generic struct's type parameter must appear in a field type so
inference has a sample, and the check reads each field type for the
parameter itself: `data: Array[T.Store]` — the parameter named only through
an associated-type projection — is refused as though `T` were absent
(E0225), although that field's type already resolves per instantiation
whenever another field names the parameter. The handle whose buffer type is
a projection of its dtype parameter is the shape the numeric stack's
storage/compute separation needs (item 168): the int8 row's parameter is a
real scalar type whose storage is the byte, and the 8-bit floats' parameter
is a marker type with no scalar type at all. The workaround — a field that
exists only to name the parameter — is a word of storage per handle and a
member the surface never meant to show.

**Change.**

- The appearance check counts a type parameter named anywhere inside a
  field type, through an associated-type projection included; the field
  type is resolved at each instantiation as it already is when another
  field names the parameter.
- A struct may declare a phantom parameter, named in no field type: its
  instantiations are spelled by the explicit type-argument list or an
  annotation, exactly as a generic function's unused parameter is today,
  and the inference law for present parameters is unchanged.
- A static path through a projection (`T.C.fromBits(...)`) stays refused:
  the conversion is a trait method.

**Acceptance.** A generic struct whose only typed field is an array of its
parameter's associated type compiles, instantiates at two impls and runs; a
struct with a phantom parameter instantiates by the explicit list and by an
annotation and refuses inference from a value; the absent-parameter refusal
still fires for a parameter the declaration neither names in a field nor
declares phantom; the generics reference and its site port carry the law;
the suite is green.

### 181. Shared numeric buffers: bulk data resident in the shared memory

**Release class.** Blocking — the shared buffer is a published surface (the
arena, the handle's shared case and their laws), and a 0.1.0 that offered no
way to put bulk data where workers and the host reach it would freeze
`std/parallel`'s copy-in, copy-out pool as the only threading surface the
numeric stack has. What is not promised here is the copy-free speed of the
range-parallel kernels: that is item 189, included.

**Why.** The threads build shares one memory across the workers and the
host and reserves a shared region for coordination. The threads design law
keeps every heap object single-threaded forever, the region is 4096 bytes
by default, and `std/parallel`'s data-parallel pool therefore copies a
chunk of a heap array into the region, maps it there and copies it back.
Typed plain loads and stores over region addresses exist for `i8`–`i64`
(`std/atomic`'s non-atomic forms); none exist for floats, no 16-byte window
loads from a raw address, and no law gives bulk data a lifetime in the
region. For a numeric kernel the copy in and the copy out are two extra
passes over the data, which erases a second core's gain for every kernel
that is not compute-heavy. After SIMD, several cores are the largest
performance lever wasm has, and the shape of a shared buffer — how it is
named, allocated, handed to a worker and to the host — is surface that
publication freezes.

**Change.** First the validating probe, ahead of the record (Order's gate
1): kept under `lab/`, on today's threads build — one shared buffer, two
workers running one elementwise kernel over it with no copy, and the host
reading the result through its view — so the architecture is proved in the
tree before item 172's design section is accepted, not only reserved on
paper. The probe is throwaway evidence, not this item's surface. Then, after
the record, the design section's mechanism, whole:

- **The shared arena.** Bulk buffers allocated inside the shared memory,
  from a region sized at build time as today, with the lifetime law the
  record chooses (frame-reset, or a thread-safe free) and a typed refusal
  when it is full.
- **Correct operations over shared addresses.** Typed scalar loads and
  stores for every width including `f32`/`f64`, the 16-byte lane windows,
  and the ordering law: plain accesses to disjoint ranges need no atomic;
  publish-then-flag through the sequential-consistent atomics is exact; no
  heap object ever crosses.
- **The handle's shared case.** The storage type item 167 names gains its
  implemented shared case: a handle over a shared buffer is constructed,
  read and written like any other, and its lifetime is the arena's law. Two
  spans of one arena are different buffers whose ranges may intersect: for
  them item 167's overlap law reads "the same buffer" as "intersecting
  address ranges" (a kernel whose input and output spans intersect copies
  the read side first by its stated contract). A range-parallel split gives
  one output range to exactly one worker, whatever its inputs.
- **The host's view.** The host reaches the shared memory through the view
  whose life item 178 names, and the law of concurrent access is stated, not
  implied: the host writes a span only while no worker runs on it, and reads
  what a worker published only after the publish-then-flag hand-off; any
  other host access while workers run is a data race, and the documentation
  names it as one. `pin` is not offered over a shared handle (item 167): the
  host reaches a shared span directly.
- **Arena reuse.** A span returned to the arena and handed out again ends
  every view, window and host view cut over it before: the arena counts
  its handings-out, a handle carries the count it was handed at, and an
  access through a handle whose count is stale answers the arena's typed
  refusal, never a dangling access.

**Acceptance.** The validating probe exists under `lab/` and runs on both
engines. The arena's lifetime tests and the leak checks pass; a worker that
outlives its buffer is refused by the arena's law, never by a dangling
access; a full arena answers the typed refusal. A handle over a shared
buffer is constructed, read and written like a heap handle, and
`as[T]`-style structural operations work over it; two handles over
intersecting spans follow the overlap law (a write through one is read
through the other in range; an elementwise kernel over intersecting input
and output spans copies first, observed by allocation count); a
range-parallel split assigns one output range to exactly one worker. The two
host rules each have a test (a host write made between worker runs is seen
by the next run; a host read after the flag sees the published span); a span
handed out again under a stale handle answers the typed refusal; `pin` and
the borrowing accessors refuse over a shared handle with the typed error;
the typed loads and stores for every width and the lane windows over shared
addresses exist and are pinned (one instruction each); the threads
reference, the atomics reference, the hosts documentation and the site's
port carry the law; the suite's threads legs run in CI and are green.

### 185. A bound on an impl block

**Release class.** Blocking — the dense array's two operation classes (item
171), its operators (item 176) and the mask row (item 168) are written
against it.

**Why.** A bound is written on a type's declaration only. An impl block —
inherent or a trait impl — repeats the declaration's parameter names and
adds nothing: a projection through a parameter the declaration left unbound
is refused with the instruction to bound it on the declaration (E0207), and
no spelling of a bound on the impl parses (probed 2026-12-28: `impl
Widening for Arr[T]` over a struct declared `Arr[T]` cannot name
`T.Compute`). One generic container therefore cannot offer a method to
some of its element types only: `NdArray[bool]` and `NdArray[f32]` cannot
share the structural surface and differ in the numeric one, and an operator
cannot be defined for the numeric rows alone. The spellings that exist are
a second type per capability or a free function beside the type, and both
are surface that publication freezes. The partial inherent impl already
lets a method exist for one fixed argument (`impl List[i32]`); the generic
form of that law is what is missing. Published without it, the dense array
would ship the degraded spelling — a separate mask type, the numeric
operations as free functions, no operators — and reaching the intended
surface later would be a breaking change: the class of deferral the
group's rule refuses.

**Change.**

- An impl block may bound a type parameter the declaration leaves free:
  `impl[T: Dtype] NdArray[T] { ... }`, and a trait impl the same way
  (`impl[T: Dtype] Add for NdArray[T]`). The declaration's own bounds still
  hold; the block's are additional.
- Resolution: a method, an operator or a trait member of such a block is a
  candidate for an instance only where the instance's type argument carries
  the block's bound. A call that lacks it is refused naming the missing
  bound and the block that needs it, beside the candidate types.
- Coherence: at most one impl of one trait for one generic type head,
  whatever its bounds — a bounded impl and an unbounded one of one trait
  for the same head overlap and refuse, as two bounded ones do; the
  existing key (trait, implementing type, `Rhs` after item 176) is
  unchanged.
- Inside the block the parameter carries every bound, the declaration's and
  the block's, for operators, projections and method calls alike.
- Monomorphization stays per instantiation, and a block whose bound no
  instantiation carries is not instantiated.
- The formatter, the tree-sitter grammar, the editor syntaxes, the LSP's
  hover and completion, the generics reference, its site port and
  `docs/errors.md` change in the same landing.

**Acceptance.** Programs under `tests/syntax/` compile, format
idempotently and run: a struct declared without a bound whose bounded impl
blocks supply a method and an operator for the rows that carry the bound;
the refusal of the same method on an instance without the bound, naming it;
two such blocks on one type for two different bounds; the coherence
refusals (a bounded and an unbounded impl of one trait for one head; two
impls whose bounds coincide) with their `docs/errors.md` pages; a bounded
trait impl consumed from generic code bounded by that trait; and every
existing impl and bounded generic unchanged. IR review shows a bounded
block's methods compiled per instantiation with no runtime test of the
bound; the formatter round-trips the spelling without losing a comment;
the tree-sitter grammar and the LSP's hover and fix-its are exercised
through the installed editor; the full suite is green.

### 186. A trait member without a receiver, called through the type parameter

**Release class.** Blocking — the numeric protocol's identities,
conversions and cell access (item 168) are written against it, and so is
every generic function a user writes over a dtype.

**Why.** Every method takes `self` today, a trait member included (E0230),
and a type-qualified call is refused (`Pt.origin()` reads `Pt` as a
struct, not an enum; probed 2026-12-28). A protocol member that needs no
value — an identity (`zero`), a conversion (`widen`), a cell load from a
buffer — therefore has no spelling except a dummy receiver: a value of the
type passed only to be called on. The dense array would carry a witness of
its dtype parameter in every handle, the 8-bit float markers would need an
instance to exist only to be called on, and a user's generic function
could not name an identity at all, because the handle's fields are not
surface.

**Change.**

- A trait member may omit `self` — `trait Numeric { fn zero() -> Self; }`
  — and an impl spells the member the same way.
- Inside generic code the member is called through a type parameter that
  carries the bound: `T.zero()`, `T.load(buffer, i)`. The call resolves at
  compile time to the impl's member exactly as a trait method call on a
  receiver does, and monomorphizes to a direct call with no receiver
  argument. Every trait the bound reaches, a supertrait's included, offers
  its receiverless members through the parameter.
- The member is not callable on a concrete type in 0.1.0 (`i32.zero()`
  stays refused), and a static path through a projection
  (`T.C.fromBits`) stays refused as item 180 says.
- A trait may mix members with and without a receiver; a member with a
  receiver keeps its law untouched.
- The LSP's hover and completion, the formatter, the generics reference,
  its site port and `docs/errors.md` change in the same landing.

**Acceptance.** Programs under `tests/syntax/` compile, format idempotently
and run: a trait with receiverless members implemented for two types and
called from a generic function through a bounded parameter; a member whose
parameters name associated types (`fn load(a: Array[Self.Store], i: i32) ->
Self`); a supertrait's receiverless member reached through a subtrait's
bound; a trait mixing both kinds; the refusals (a receiverless member called
on a concrete type; called through an unbounded parameter; a receiver passed
to a receiverless member; a receiverless call on a member that takes one)
with their `docs/errors.md` pages; every existing trait, impl and bounded
generic unchanged. IR review shows one direct call per instantiation and no
receiver argument; the formatter round-trips the spelling without losing a
comment; the LSP's hover and fix-its are exercised through the installed
editor; the full suite is green.

### 187. `for` accepts a type that yields its values one at a time

**Release class.** Blocking — the dense array's iteration surface (item
171) is written in `for` loops or not at all.

**Why.** A `for` loop iterates the builtin sequences only: a range, an
array, a set, a map, a string, a buffer and the zip form. A type that
yields values one at a time is driven by hand — `let mut it = r.iter();
while let Some(x) = it.next() { ... }` — and the tree holds the shape
already: the xml reader's `next(mut self) -> Option[Tok]`, the binary
decoder's tag loop and the collections' `pop()` drains are `while let`
loops today. The dense array's rows, its strided walks and its windows
(item 171) would join them, and `for row in a.rows()` is the spelling a
numeric surface teaches in its first hour. A loop form is surface that
publication freezes.

**Change.**

- A `for` loop accepts any value whose type implements the iterator trait
  the std names (its name and member set the design record of the owning
  group fixes; the shape is `fn next(mut self) -> Option[Item]` with an
  associated `Item`): `for row in a.rows() { ... }` lowers to the
  `while let` form above, the loop's scope owning the iterator.
- The laws of the existing forms are unchanged — `break`, `continue`, loop
  labels — and the builtin sequences keep their specialized lowering: no
  builtin becomes an iterator implementation in 0.1.0, and the zip form
  (`for a, b in xs, ys`) keeps its sequence law and is not extended to
  iterators in 0.1.0.
- The iterator is a `mut` binding of the loop's scope and `next` takes
  `mut self`, so every call advances that binding: a reference-struct
  iterator writes its fields through the reference, and a value-struct
  iterator's `mut self` writes the binding back — the law a `let mut`
  value binding already keeps for any `mut self` method (probed
  2026-12-28: a value-struct counter's `next(mut self)` advances the
  binding it is called on). The yielded value is bound fresh per
  iteration, and an iterator yielding its own reference type is refused
  by the ordinary slice and scope laws, not relaxed for `for`.
- The LSP, the formatter, the statements reference, its site port and
  `docs/errors.md` change in the same landing.

**Acceptance.** Programs under `tests/syntax/` compile, format idempotently
and run: a hand-written iterator type (a value struct and a reference struct
variant) over which `for` yields every value once in order; `break`,
`continue` and a labelled outer loop over an iterator; an iterator yielding
a value type and one yielding a reference type; the refusal of `for` over a
type without the trait, naming it; every existing `for` form unchanged. IR
review shows the lowered loop makes one `next` call per iteration and no
allocation the `while let` spelling would not; the formatter round-trips the
spelling without losing a comment; the LSP's hover is exercised through the
installed editor; the full suite is green.

## Toolchain, libraries and distribution

### 191. One bigint: the float paths ride the canonical limb engine

**Release class.** Included — a structural debt with pinned behavior; it
holds no gate and its deferral forces no breaking change.

**Why.** The 30-bit little-endian limb representation ("an `Array[i64]`,
limb 0 lowest, every intermediate product inside i64") is implemented three
times. `std/bigint` is the canonical public engine. `std/parse`'s
`parseF64` slow path carries a private mini-engine — eleven private fns —
and calls `bigint.bitLen` and `bigint.divmodBig` in the same float path, so
one algorithm rides both engines. `std/json`'s `bignum.rho` is a whole
private engine (twenty-odd private fns) behind the exact-decimal slow path,
delegating exactly one operation to `bigint`. The drift duplication breeds
is already visible: the limb mask literal is spelled bare in one copy and
type-suffixed in another. `std/fmt` shows the destination shape: it rides
`std/bigint` wholly through four thin private wrappers, its comment states
the design, and tree-shaking means an integer-only program pulls none of
it.

**Change.**

- `parse` and `json` import `std/bigint` for the general operations
  (add, sub, mul, compare, shift, small divmod, from/to digits) and delete
  their private copies, the `fmt` shape: the engine lives in `std/bigint`,
  each consumer keeps only its algorithm-specific helpers — the in-place
  multiply-small-add, the sticky right shift, the round-even ratio are
  float-path machinery no general engine should publish, and stay beside
  their algorithms.
- The design decision this item settles, stated so it can be landed whole:
  if the migration needs a helper `std/bigint` does not publish, the choice
  is promoting it (every `std/bigint` name is permanent API under the 0.x
  law and takes its doc comment and pins) versus keeping it private beside
  its algorithm. A shared private "internals" unit is not an option — every
  unit under `src/` is importable, so it is public the moment it exists.
  Emitted size is not the blocker: the tree-shaker prunes at function
  granularity, so consolidation costs bytes only for code the consumer's
  own path reaches.

**Acceptance.** The four exactness families — `parseF64`'s
correctly-rounded pins, json's number-law pins, fmt's decimal pins and
bigint's own suite — answer green against the shared implementation with
byte-identical outputs, and the drift census shows the limb engine's
general shapes in one home with only the algorithm-specific residue beside
their float paths. A project built before and after the consolidation
emits byte-identical wasm for an integer-only program (nothing new becomes
reachable).

### 192. toml's datetime validator rides `std/time`'s `daysInMonth`

**Release class.** Included — a structural debt with pinned behavior; the
public surface does not move.

**Why.** The month-length rule (4-100-400 leap for February, 30 for
April/June/September/November, 31 otherwise) is implemented twice:
`std/time` publishes `daysInMonth` (February delegated to `isLeapYear`, 0
for a month outside 1..12 — the documented law), and `std/toml`'s
`numbers.rho` carries a private twin for its datetime validator — the leap
rule inlined, the predicate itself duplicated a second time inside the
February arm, and no out-of-range answer (the caller range-checks first, so
the else-arm answers 31 unconditionally). A change to either copy is a
silent divergence waiting for the other.

**Change.** `toml/numbers.rho` imports `std/time` and deletes its private
twin whole; time's 0 answer is the safe superset and the caller's existing
two-digit range check keeps. The import edge is the only structural cost,
and the catalog already carries heavier ones (json's family imports
bigint); tree-shaking bounds the emitted size.

**Acceptance.** toml's datetime validation answers green through the
shared path — the day-past-month-length refusals and the leap-century years
(1900, 2000, 2100) among them — with the toml suite's pins byte-identical,
and the time suite is untouched; a grep census shows one `daysInMonth`
spelling in the tree.

### 193. The checker's generic-argument inference stops materializing the binding keys

**Release class.** Included — a measured allocation cost on the hottest
inference path, with nothing missing.

**Why.** `inferFromArg`'s function-type, tuple and fixed-array arms
(`packages/compiler/src/checker/mono.ts`) guard the "resolve only when the
annotation mentions no type parameter" law by spreading the bindings map
into a fresh array — `[...bindings.keys()].some((name) =>
typeExprMentionsAny(te, [name]))` — and `typeExprMentionsAny` allocates
another one-element array per candidate name. Bindings are small, but the
guard sits on the recursive walk over every call site's argument types,
the checker's hottest inference path, and pays two throwaway allocations
per candidate on every generic annotation the walk descends into.

**Change.** The arms iterate `bindings.keys()` directly, and the mention
test takes a single name (the existing any-of spelling stays for callers
that genuinely hold a list). No behavioral surface: the guard answers the
same predicate.

**Acceptance.** The generic-inference and monomorphization suites are
green unchanged, and the frontend profile legs show the inference walk's
allocation line drop with every diagnostic byte-identical; the wasmparity
sweep pins the emitted bytes.

### 194. The six unvisited libraries carry the surface census header

**Release class.** Included — documentation of a published surface that
already holds its law; no signature moves.

**Why.** The `@rho-libs` modules of audio, csv, graphics, nn and web each
open with a SURFACE CENSUS header stating what lives on the type and what
stays free — the method-surface migration's design record, so the next
surface change amends a census instead of re-deriving it. The sibling
libraries the migration did not visit — `collections`, `binary`,
`crypto`, `decimal`, `ini`, `xml` — carry none. Underneath, their surfaces
are already method-first (no free fn taking its own domain type first
survives in any of the six), so the gap is the missing record, not a
missing migration.

**Change.** One census header per module in the six libraries, in the
audio/csv style, with the builders-and-factories-stay-free note where a
constructor legitimately takes no receiver. Documentation only; no
signature moves and no re-ordering.

**Acceptance.** A tools check asserts every module under
`packages/rho-libs/*/src` opens with the census header (a new module
without one reds the suite), and the six libraries' api suites stay green
unchanged.

### 195. The `cfg(not(...))` twin's refusal is pinned to its message

**Release class.** Included — a test gap with nothing missing; the
behavior already holds.

**Why.** In the compiler's unit-features suite, the negative twin for
`#[cfg(not(project-feature))]` — the build where the feature IS enabled and
the `not` arm compiles out — asserts only that the compile failed. Its
sibling above it (the positive-cfg refusal) pins the exact code and both
message halves. A registry renumber or a message rewrite that made the
twin's refusal unreadable would pass the suite; the errors page's
compiled-reproducer law wants the exact diagnostic.

**Change.** The twin asserts the diagnostic its compiled-out call
produces — the exact code and the message's named halves — in the
sibling's shape.

**Acceptance.** The suite pins the exact diagnostic: perturbing the
message template or the code in a scratch build reds the twin, and the
suite is green on the unperturbed tree.

### 196. The std test pack maps every `@rho-libs` unit to the drivers that pin it

**Release class.** Included — documentation of the existing pinning map;
the edges are already pinned.

**Why.** The `@rho-libs` libraries' hostile batteries and edge classes
live in the std test pack under `packages/std/tests/` — `codec_hostile`
imports binary's codec and io, `xml_hostile` imports xml, and the
collections/decimal/ini/crypto edges ride their `_api` drivers plus the
doc-fence pins — but nothing in the pack's own documentation says which
library's edges ride which driver. A future driver rename could silently
strand a library's edges: the map exists only in the files' import lists.

**Change.** One table in the std pack's README (or the tests tree's own
README) mapping every `@rho-libs` unit to the driver files that pin it,
with the doc-fence pins named where a library's edges ride those too; a
tools check walks the table and refuses a named driver file that no longer
exists.

**Acceptance.** The mapping check passes on the tree and reds when a
driver file is renamed in a scratch copy; the pack's own suites are
unchanged.

### 197. The unswitch and unroll candidate gates join the cadence pins

**Release class.** Included — a measured-cost guard for levers already
linear; performance work holding no gate.

**Why.** The unswitch and unroll rewrites record each producer's position
during discovery (the identity rescans are gone), but the per-candidate
gates they feed are watched by no cadence shape: the scaling suite's
cadence pins are many-functions, big-match, generic-heavy, string-heavy,
wide-struct and instances — none drives deep unswitch chains or a wide
fill/copy candidate field — so a regression that re-walks a whole function
per candidate would land unnoticed.

**Change.** One cadence shape in the scaling suite: one function holding
hundreds of small loops over a wide fill/copy field (the candidate field
the gates walk), scaling without a quadratic blowup beside the existing
shapes.

**Acceptance.** The new shape rides the pinned cadence window on the quiet
clock, and planting a per-candidate full-body walk in a scratch build reds
it; the suite skips on a loaded machine exactly as the other cadence pins
do.

### 198. The examples' display strings read as the forms they showcase

**Release class.** Included — clarity churn in showcase files, pinned
output unchanged.

**Why.** `examples/projects/rholex` builds two display strings with `+`
chains around an interpolated helper — `"invalid digit '" +
visibleRange(...) + "' in binary literal"` and the unknown-escape twin —
where one interpolation spells the same string; `examples/ext-methods`'s
`report` hand-rolls the separator loop (`line += sep; line += show(...)`)
where `text.join(items.map(show), sep)` is the gathers-and-joins shape and
`join`'s in-place pass is the measured one. Both files exist to teach the
surfaces they under-use: rholex is canon for its site's learners, and the
ext block's body could showcase the ext sugar and the join idiom at once.

**Change.** The two rholex literals become single interpolations;
ext-methods' `report` answers `text.join(items.map(show), sep)`. The prose
around them (endianness notes, surrogate spellings, the ext block's
defaulted-parameter lesson) is untouched.

**Acceptance.** `tools/examples.test.mjs` compiles and runs both files
clean and leak-free in formatted form, the pinning `tests/examples` suites
hold every printed line byte-exact, and `rho fmt --check` stays clean.

## 0.1.0 numerical language and libraries

The following are 0.1.0's work, and nothing in the group is postponed to a
later release. Each item names its **release class**, and one rule fixes the
class. *Blocking* is every language capability, every syntax, the
architecture and every published surface of the group with their
correctness, and anything whose deferral would later need a breaking change
to repair; the cut waits for it. *Included* is performance work and nothing
else: planned and tracked here like a blocking item, optimized as far as
measurement allows, compared in the README of the package that owns the work
(item 173) and not holding the cut — an included item still open at the cut
is named in the release notes as 0.1.0's open optimization room and stays in
this file until it closes. Performance is never bought with language
capability, and performance floors are of two kinds. The **promise** is two
floors, and they hold the cut: rho with `features=[]` is no slower than JS
TypedArray on large inputs, and an operation advertised as accelerated beats
its own scalar arm by its declared gain (item 173's first two floors, the
kernels and the high-level dense-array paths alike). They are the promise
because "a static language compiled to wasm, at least as fast as the JS it
replaces" is what the release says, and a release that says it while
measuring otherwise is not an honest one. Every other floor — the Rust-wasm
band, the small-array bound, the mixed-precision and conversion fractions,
the threads gain, the abstraction taxes' cures — does not hold the cut: a
floor unmet at the cut is stated with its measured number in that package's
comparison and stays in this file as optimization room, and a floor not
measured holds the cut, because unverified is not green. Every exported
operation is vector-backed with a declared gain or explicitly scalar with a
stated reason, and the record (item 172) reviews every `Scalar`
classification, since a classification is not a licence to be slow. The
high-level dense array, its storage/compute separation, the generic dtype
layer, the kernel and math libraries and the scalar baseline are judged
together. Two decisions shape the group. The dtypes the machine does not
compute in — the narrow integers, the 16-bit and 8-bit floats, the 4-bit
formats — live as bytes (items 168 and 178). The compiler work is decided by
measurement (item 169) and built on the structured-SSA substrate, which the
optimizer moves onto whole in this release (item 184, blocking — an
architecture defect under the rule above).

### 167. Shared numeric storage and owning views

**Release class.** Blocking.

**Why.** Every ndarray window, row, column, transpose and broadcast copies
cells, and every view-shaped operation is therefore O(cells) plus an
allocation. The stated reason is that a slice cannot be stored in a struct
— true of the borrowing `Slice[T]`, which is three words under a scope law.
An owning handle needs no slice: a struct is a reference-counted object, a
field of array type holds an owning reference, assignment retains and
`clone()` deep-copies, and the cells of a numeric `Array[T]` are already
unboxed. Without the storage and alias model the high-level library cannot
deliver slice/transpose/broadcast ergonomics or the copy-free fast paths
the kernels need.

**Change.** Land the substrate as library types on the existing memory
model — no new heap type and no new ABI record.

- **One handle type.** `NdArray[T]` is a struct holding its buffer through
  a storage reference plus `offset`, `shape` and `strides` in elements. A
  view is another handle sharing the buffer: assignment retains, and
  `x.clone()` answers an independent copy of the same shape (the language's
  clone law, unchanged). There is no separate read-only or writable view
  type: writability is the binding's — `let` reads, `let mut` writes, the
  one mutability law — so a read-only parameter is `v: NdArray[T]` and a
  writable one `mut v: NdArray[T]`. Uniqueness of a buffer's owner is not
  statically knowable in a reference-counted language and is not required.
- **The storage slot.** The buffer is held through a library storage type
  with two cases the design record names from the start — an owning heap
  buffer and a non-owning span of the shared memory (item 181). Both cases
  are 0.1.0's surface (item 181 is blocking); the owning case lands first,
  and the shared case arrives as an implementation, not as a surface change.
  No field of the handle is documented as surface: the buffer is reached
  through methods, since the language's visibility is the item's (`pub`),
  not the field's.
- **Alias law: write-through.** A write through any handle over a buffer is
  visible through every other handle over it — the documented
  mutable-collection aliasing law arrays keep today. Copy-on-write is not
  offered. Aliasing is never absent — two handles, or a handle and a
  slice, may name one buffer — and neither the library nor the compiler
  assumes otherwise (the facts a pass may use are item 169's).
- **The overlap law.** Two operands of one operation that hold the same
  buffer are legal when the operation is the same-index elementwise form
  (defined cell by cell). For every other form — different strides, a
  reduction into an operand, a transposed view serving an output — the
  library copies the read side first. Operands over different heap buffers
  never overlap: a heap buffer belongs to one storage object. Shared spans
  of one arena are the exception, under item 181's law.
- **The callback law.** No library path resizes, moves or frees the buffer
  of a live handle (the buffer law), so a closure an operation runs cannot
  invalidate the operation's windows. An operation that runs a caller's
  closure validates its windows before its loop and, after every return from
  the closure and before the next unchecked access, re-reads the buffer's
  data address and length anyway — the kernel's own defense, one comparison
  — and a mismatch raises the invariant trap (item 177) naming the
  operation. A named kernel runs no caller code between validating its
  windows and walking them unchecked.
- **Buffer law.** A handle's buffer is owned by the handles over it and by
  nothing else. The library allocates it, never resizes or moves it, and no
  door hands the buffer object outside: construction from an array or a byte
  buffer copies once (`from`, `fromBytes`) and so does export (`toBytes`),
  so no alias outside the handles can grow, free or move it. A handle
  indexes through the buffer object. Those copies are the price of the two
  laws below — a borrowing window and a pinned host view are valid for as
  long as their root lives, with nothing to check.
- **The pin door.** `pin` answers a typed-array view over the handle's
  buffer for a host that must hold it across calls; the host owns the handle
  until the paired release. Nothing can resize, move or free that buffer
  (the buffer law), so the view is valid for as long as the host holds the
  handle, in a module whose linear memory cannot detach it — `fixed-memory`,
  or a shared memory (whose growth hands out a new buffer object and leaves
  every existing view live at its length); in another build `pin` answers
  the typed error naming the build flag. `pin` is offered over a heap buffer
  only: the host reaches a shared span directly (item 181), and over a
  shared handle `pin` answers the typed error naming that law. The record
  (item 172) fixes the door's name.
- **Layout.** Row-major canonical order; positive, zero (broadcast) and
  negative (reversal) strides; overflow-checked offset/stride arithmetic; an
  `isContiguous` predicate. View creation is O(1) in cells: no cell buffer
  is allocated or copied. Shape and strides are inline in the handle for
  rank 4 and below — two `[i32; 4]` fields and the rank — so a view costs
  one allocation, the handle, and nothing else; a buffer of a higher rank
  keeps its full shape and stride arrays in the storage slot every view of
  it shares, and a view of it allocates no metadata either.
- **Borrowing accessors.** Beside the owning views the handle answers
  borrowing windows under the slice scope law: `asSlice()` (the whole
  contiguous buffer), `rowSlice(i)` (one contiguous row) and
  `windowSlice(start, len)` answer a `Slice[T]` and allocate nothing — the
  door for a loop that hands rows to kernels. They are airtight because of
  the buffer law: the window's root binding keeps the buffer alive, and
  nothing outside the handles can change the buffer's address or length
  while the window lives. They are offered over a heap buffer only; over a
  shared handle they answer the typed error, because workers may write the
  span under item 181's law and the threads arms (item 189) are its door.
  The scope law's one-root-view rule applies as it does today: one accessor
  call on a binding in a straight-line scope, and a loop body is a scope per
  iteration.
- **A zero-stride output.** A view with a zero stride (a broadcast view) is
  readable and its single cell is writable through one element assignment.
  An operation that would write many cells through a zero stride — an
  elementwise write, a reduction into it, a slice assignment, a compound
  form — answers the typed error in its function form and raises the
  invariant trap in its operator form, because its result would depend on
  the order of the writes; a constant `fill` is the one bulk write allowed,
  since every repeated cell receives the same value.
- **Equality.** `==` on handles is a hand-written impl: equal rank and
  shape, then every cell equal by the element's own `==` (a NaN never
  equals, the IEEE law). Offsets and strides take no part, and no private
  field of the handle or its storage does — a pinned and an unpinned handle
  over equal cells are equal. The comparison walks the cells and is
  documented as O(cells); `sameBuffer` and `allClose` are named functions.
  No ordering is written for a handle, so `<` refuses as it does today.
- **Views and copies by name.** A view name returns a view and a copy name
  copies; nothing copies behind a view name. The current `window`, `row`,
  `col`, `transpose`, `broadcastTo` and `reshape` spellings are unpublished
  and are assigned by the design record (item 172) under that law.
- **Kernels borrow.** A contiguous window hands a borrowing `Slice[T]` to a
  kernel through the field-path slice law; two windows of one buffer in one
  call go through one root slice and a re-slice, as that law spells. A
  byte-stored row hands `Slice[byte]` and the kernel reads it through item
  178's typed loads.
- **Bytes in and out.** `fromBytes` and `toBytes` copy once each, as the
  buffer law says: a buffer's bytes cross between a handle and the rest of
  rho by one copy, and cross the host boundary without one only as a view. A
  buffer is still bytes at every host boundary and in every file, whatever
  its dtype (item 171).
- **Ownership and `Weak`.** A handle keeps its buffer alive by its own
  strong reference, and that is the whole ownership story: a view needs no
  weak link for liveness and no origin link for safety, and none is offered
  in 0.1.0 (a `base` link is a non-goal, item 171's list). `Weak` is never
  part of the storage model. Where the library keeps a memo keyed by a
  buffer's identity, the key is guarded by a `Weak` so that a dead buffer's
  address cannot be mistaken for a live one, and that guard is tested by
  the upgrade-after-drop law.
- **Host boundary.** A view never crosses as a detached handle: a buffer
  crosses as bytes or as the typed array its storage type already names,
  copied by default and zero-copy under `[web.views]` under the view-life
  law of item 178 — an ordinary view ends at the next call into the module,
  and the pin door is the host's long-lived view; an imported array or
  buffer is copied by `from`/`fromBytes` or read through a view for the
  call's duration. A host view is a view: the host reads and writes the
  cells through it and can never grow, free or move the buffer.
- **Threading.** By the threads design law a heap object never crosses a
  thread: a handle, its buffer and every alias of it live in one thread's
  heap and no other thread can reach them. Cross-thread numeric data is
  item 181's shared buffers, under their own law.

**Acceptance.** An IR/allocation pin proves slice, row, column, transpose,
reverse and broadcast view creation copies zero cells and allocates no new
cell buffer, exactly one object up to rank 4 (the handle) and no metadata at
any rank (a rank-5 view's shape and strides live in the storage slot);
parent and view share one buffer; dropping the parent leaves the view
readable and leak-free; dropping every view frees the buffer; handles
survive as struct fields, container elements, closure captures and return
values across modules. Write-through tests pin the alias law, including
in-place reversal, broadcast stride zero and negative-stride corners. The
overlap law is tested (same-buffer elementwise exact; same-buffer other
forms copy, observed by allocation count; different buffers never copy). The
zero-stride law is tested (a read and a one-element write through a
broadcast view are defined; every bulk write through one answers the typed
error in its function form and the invariant trap in its operator form; a
constant fill is allowed). The equality law is tested (equal cells with
different offsets and strides are equal; a NaN-bearing handle equals
nothing, itself included; a pinned and an unpinned handle over equal cells
are equal; `<` on handles is refused). The buffer law is pinned by address:
across the whole operation matrix no operation changes the data address or
the length of a live handle's buffer, and `from`, `fromBytes` and `toBytes`
each copy exactly once (allocation count). The borrowing accessors are
tested (each allocates nothing — an allocation pin — and hands a kernel the
right cells; a window taken before an operation is valid after it; a loop
calling one per iteration compiles and runs; a second call on one binding in
one straight-line scope is refused under the slice law; over a shared handle
each answers the typed error). The callback law is tested (the kernel's
re-validation after a closure's return is exercised by a planted mismatch
and raises the invariant trap). The storage type's two cases compile and the
shared case refuses with the typed error. The pin door is tested: a pinned
view stays valid across calls and across allocation churn; `pin` copies
nothing (allocation count); in a build that can detach the view, and over a
shared handle, `pin` answers the typed error. A `Weak`-guarded memo, where
one exists, drops its entry when the buffer dies while the handle it was
keyed from stays valid. `features=[]` and SIMD builds produce identical
cells; no RC leak, double-free or dangling buffer occurs in the
allocation/balance checks. The design record (item 172) names the one-handle
decision, the buffer law and its two copies, the alias, overlap, callback
and zero-stride laws, the equality law, the `Weak` decision, the view/copy
and borrowing accessor names, the pin door, the inline-metadata rank and the
storage type's two cases.

### 168. The numeric protocol: `Cell`, `Numeric`, `Integer`, `Real` and `Dtype`

**Release class.** Blocking.

**Why.** `kernels` has separate f64/f32/i32 implementations and no i64 or
small-integer kernels; ndarray duplicates four complete dtype faces. Every
new dtype or operator multiplies source, tests and drift risk, and generic
rho code cannot express `mean[T: Float]`. The language already carries
what a protocol needs — a user trait implemented for a primitive and used
through a bound, the predefined operator traits as a primitive's
supertraits with the operators admitted in the bounded body, an associated
type bound to a lane family, operators on projection-typed values inside a
generic body — but no numeric protocol uses any of it. One checker law
shapes the names: two user traits declaring one method for one type refuse
(E0230), and the predefined operator traits' method spellings on a
primitive are the compiler's own.

**Change.**

- **`Numeric`** is a supertrait union of the operator traits — `Add`, `Sub`,
  `Mul`, `Div`, `Neg` — and declares only members no operator and no builtin
  method spells: the identities (`zero`, `one`), the accumulator (`type
  Acc`, `widen`, `truncate`), the component type (`type Real`, `fromReal`)
  and the lane family (`type Vec`, the window width as an associated const,
  and the lane operations — splat, the lane arithmetic, load, store, the
  horizontal sum — named beside no operator trait's method). Every declared
  member takes no receiver and is called through the type parameter (item
  186): `T.zero()`, `T.widen(x)`, `T.splat(x)`. A generic body bounded by
  `Numeric` writes `+ - * /` and unary `-` directly (the operators are
  admitted through the supertraits) and calls the members only for what no
  operator spells. One impl per compute type: `f64`, `f32`, `i32`, `i64`,
  `u32`, `u64` and the complex types (item 183).
- **`Real`** is `Numeric` with `Cmp` as a further supertrait and adds what
  ordering makes sense of: the per-type `minimum` and `maximum` (the NaN
  law stated), `abs` answering `Self`, and the conversions to and from
  `f64`. The real compute types implement `Real`; the complex types
  implement `Numeric` and nothing ordered.
- **`Integer`** is `Real` with `Rem` and the bitwise and shift traits
  (`BitAnd`, `BitOr`, `BitXor`, `Shl`, `Shr`) as further supertraits, and
  declares only what no operator spells: the checked division and remainder
  (`divChecked` and `remChecked`, answering a `Result` for the zero
  divisor), the saturating `saturatingAdd`, `saturatingSub` and
  `saturatingMul` as default bodies in the accumulator, and the saturating
  conversion from `f64`, all without a receiver (item 186). The six integer
  compute types implement it; the checked and saturating families of item
  170 are written against it, never per width.
- **`Cell`** is the cell protocol — one impl per storable row, `bool`
  included, with `Eq` as a supertrait (item 167's equality law compares
  cells by it): `type Store` (the cell type), the cell width and a tag
  naming the row as associated consts, and the element-indexed scalar
  `load`/`store` over the buffer. Its members take no receiver (item 186):
  `T.load(buffer, i)`. A user type becomes a dense-array element type by its
  own `impl Cell for T`.
- **`Dtype`** is the storage-and-compute protocol: `Cell` with `type
  Compute` (a type with `Numeric`) and the window forms that read a window
  of cells into the compute lane type and write it back, without a receiver
  like every protocol member. Storage and compute are the same type for the
  plain dtypes and differ for the stored-only ones.
- **The handle's two classes** rest on item 185: `NdArray[T: Cell]` carries
  the structural surface, and its numeric methods and operators live in
  impl blocks bounded `[T: Dtype]`. No handle carries a value of its
  dtype parameter: the protocol is reached through the type.
- **Method names** are disjoint among the user traits one type implements;
  no protocol member reuses an operator trait's method name or a builtin
  method's (`min`, `max`, `abs`, `sqrt` stay the primitives' own). The
  names are fixed in the design record (item 172) and are never renamed
  after publication. Every member a later release adds lands as a default
  method body, so a user impl written against 0.1.0 keeps compiling.
- **No specialization.** Per-dtype impls plus monomorphization are the
  specialization: integer versus float, lane family and accumulator width
  are decided by which impl was instantiated, never by overlapping impls
  (the coherence law is unchanged).
- **The dtype table.** Storage is bytes for what the machine does not
  compute in; every row but the last is a `Dtype` impl naming its storage,
  its compute type and its lane family, and the last is the one row that
  stores without computing:
  - `f64`, `f32`, `i32`, `i64`, `u32`, `u64` — storage is the compute type;
    lanes `F64x2`, `F32x4`, `I32x4`, `I64x2`. `u32` rides `I32x4` with the
    unsigned lane operations for ordering and min/max, division a named
    `Scalar` row (wasm has no lane division). `u64` rides `I64x2`, where
    wasm has no multiply, min/max or comparison: add, subtract and the loads
    are lane operations and the rest are `Scalar` rows or an emulated lane
    sequence, by measurement (item 170's law).
  - `i8`, `byte` (the unsigned 8-bit dtype; the language has no `u8` type),
    `i16`, `u16` — storage is bytes (`Array[byte]` or `Bytes`, item 178's
    typed loads and stores), compute `i32`, lanes `I8x16`/`I16x8` widened to
    `I32x4`; the dtype parameter is the scalar type and its `Store` is the
    byte.
  - `f16`, `bf16` — storage their existing storage-only scalar types (packed
    cells), compute `f32`.
  - `f8e4m3`, `f8e5m2` — library dtypes with no scalar type: storage bytes,
    compute `f32`, the decode and encode kernels of item 179; the dtype
    parameter is a marker type (item 180's phantom parameter).
  - the 4-bit formats — not dense-array rows: `@rho-libs/kernels` owns them as
    packed weight blocks (`PackedI4`, `PackedU4` — the packed bytes, the
    element count and the per-block scales) with quantize, dequantize,
    unpack and the int4 GEMM as their only operations (item 170).
  - `complex64`, `complex128` — item 183: storage the interleaved value
    struct, an explicit lane mapping of two elements per `F32x4` and one per
    `F64x2`, the lane methods written through the lane shuffle operations,
    so the row has window forms like every other.
  - `bool` is a `Cell` row and not a `Dtype` row: a mask has no compute type.
    A mask is `NdArray[bool]`; its cells are bytes (0 or 1), one per cell,
    through `impl Cell for bool` whose `Store` is the byte, and the kernels
    that produce it (the comparisons) and consume it (selection and
    counting) run over `I8x16` windows of those bytes. `Array[bool]` keeps
    its word-wide layout and the numeric stack does not use it for storage;
    a mask crosses the host boundary as its bytes.
- **Accumulator law**, stated per row, with the bound each width is exact
  for carried in the operation's contract row and tested at its edge:
  `i8`/`byte` dot products accumulate in `i32`; every integer sum, every
  `i16`/`u16` reduction and every `u32`/`i32` reduction accumulates in
  `i64` (`u16` overflows an `i32` chain at 32,769 elements and `i16` at
  65,539); `i64`/`u64` wrap by the language's law; every float accumulates
  in its own width unless the operation names a wider one. Elementwise
  integer arithmetic wraps by the language's law; saturation is a named
  kernel, never the operator.
- **Generic user code** such as a sum and a mean generic over `[T: Dtype]`
  compile and run for every `Dtype` row of the table, and the structural
  functions for the mask row.

**Acceptance.** One generic source implements the arithmetic, reductions and
GEMM for every compute dtype and the integer kernels for the small-integer
rows; IR review shows no per-element indirect or trait dispatch and no
boxing once item 169's cures are in the tree; generic and concrete spellings
produce byte-identical results; integer overflow, division by zero and the
float NaN/−0/rounding contracts have per-type tests; `Integer`'s checked
division and remainder and the saturating operations have edge tests per
width (the extrema, the zero divisor, the mixed-sign product); the mask
row's cells are pinned at one byte each and its kernels agree with the
scalar reference; the complex rows instantiate the generic window forms
through their mapping; a user type's own `impl Cell for T` gives it the
structural surface and no numeric one; no handle carries a value of its
dtype parameter (a layout pin); a new dtype is added by its impls and its
lane mapping without editing any kernel; the existing concrete APIs compile
with unchanged results; a diagnostic for a missing bound names the trait and
the candidate types; every row instantiates the generic test set.
Compiler-suite pins hold the language facts the protocol rests on: a user
trait implemented for a primitive and used through a bound; the predefined
operator traits as a primitive's supertraits with `+ - *` and the ordering
operators admitted in a body bounded by the union alone; an associated type
bound to a lane family; operators on projection-typed values; the refusal of
two user traits declaring one method name for one type; and a pin per
compute type that the protocol's member names collide with no operator trait
method and no builtin method; and a receiverless member called through a
bounded parameter.

### 169. The compiler makes abstraction free: three measured taxes and the census

**Release class.** Included — the three taxes are measured costs, not
missing capability: the generic code compiles and runs, and what this item
cures is its speed. The substrate they are cured on is item 184's, which is
blocking; a gap behind a promise row holds the cut by the mapping below.

**Why.** The numeric stack is generic over dtype and handle, and the
compiler charges three taxes on that today. One reference run (2026-12-27:
one M4 Pro, one-minute load average about 3, V8 only, a 65536-element
`f32` `y[i] = y[i] + a * x[i]` over 200 repetitions, minimum of 11
interleaved rounds; ratios within that run only, not a `lab/results/`
record) measured:

1. an element access through a struct field path inside the loop
   (`y.data[i]`) costs about twelve times the same access through a local
   binding of the array (116.9 ms against 10.0 ms), and a read-only field
   path about five times (39.5 ms against 8.3 ms) — generic or not makes no
   difference;
2. a per-element call through a monomorphized trait method with an array
   argument (`d.load(a, i)`, `d.store(a, i, v)`) costs about ten times
   direct access even with the arrays bound to locals (67.6 ms against 6.7
   ms) — about 2.3 ns per call, the order of a call that did not inline;
3. a loop whose bound is a parameter keeps its per-element bounds checks
   and runs about 1.5 times slower than the same loop bounded by
   `x.len()` (10.0 ms against 6.7 ms; 4.4 ms unchecked), where the elision
   law recognizes only a length-shaped bound.

The same run places the plain array loop with its checks elided below a
hand-written JS `Float32Array` loop (0.85x; 0.56x unchecked) and the
parameter-bounded one above it (1.27x): the scalar baseline is reachable,
and these taxes are what separate a generic library from it. Separately,
no record compares the SIMD-off scalar baseline with JS TypedArray across
the kernel surface, and the loop vectorizer fires only on the direct
length-bounded shapes ("bound is not a length", "body shape" and
"unsupported call" refuse every shape through a handle). The
structured-SSA substrate the cures are built on is item 184's.

**Change.**

- **The reference run becomes a record first.** The three shapes, re-taken
  on both engines under item 173's harness and saved under `lab/results/`
  before any cure lands, are the A/B baseline of every cure; the numbers in
  this item's **Why** are one machine's reading that motivated them.
- **Cure the three taxes on the substrate, each measured — never as one more
  legacy recognizer.** An element access whose receiver is a field path of a
  place lowers to the code the access through a local of that field makes
  (one load, no retain or release, no helper the local spelling would not
  call) — a lowering cure, written once. A monomorphized trait or generic
  method leaf with array arguments inlines with its arguments borrowed — the
  inline and read-only-parameter machinery on item 184's callee summaries,
  not a fifth copy of the summary. A loop bounded by a value the analysis
  cannot tie to a length gains a one-time prelude (`n <= x.len()`) that
  proves every access in range, in place of the per-element check, the
  first-trapping-site law preserved — a range fact on the loop tree. A cure
  that would add a shape recognizer to a legacy pass is refused: the cure
  waits for item 184's analysis it reads, and item 184's slices 1 and 2 are
  the first of its slices to land. Each cure lands with its own A/B record
  under `lab/results/` and the reference run's shape as a pinned test.
- **What a pass may assume.** Aliasing is never absent (item 167): no pass
  assumes that two parameters, two handles or a handle and a slice name
  different storage, and no `noalias` exists. A pass may use two facts only:
  a callee summary — this function writes nothing through this parameter,
  proved from its body and the bodies it calls, an unknown callback counting
  as a write — and a call-free region — no call and no store through a
  possibly-aliasing reference intervenes between two loads. Both are item
  184's slice 2, computed once over the block-argument form with one query
  interface every pass reads, in place of the per-pass name lists
  (`rcborrow.ts`'s four summaries and the bounds pass's per-shape rescans).
  Contiguous versus strided access is a third fact of the same kind.
- **The census before the floors.** The first SIMD-off-versus-JS-TypedArray
  record over the whole kernel and ndarray surface on both engines is the
  first deliverable (item 173's harness); every gap it names in the compiler
  is cured here, and until a gap is cured it is stated with its number in
  the package READMEs' comparisons (item 173).
- **Which gaps hold the cut is a mapping, not a judgement.** The census
  files every gap under the operations and the contract rows it affects, and
  a gap holds the cut exactly when one of those rows is a promise row — a
  `features=[]` parity row or an accelerated operation's gain row (item 173)
  — and that row misses its floor because of the gap. A gap filed only under
  other rows (the Rust-wasm band, the small-array ratio, a compile-time row)
  does not. The mapping lives in the census record, is generated from the
  measurements (a promise row that misses and has no gap filed against it is
  itself a finding), and is drift-checked like every generated table, so
  reclassifying a gap is a change to a record and not a remark.
- **Inlining and cost.** Wrapper → core chains and small shape gates fold
  away; a monomorphic closure in `map`/`zipMap` inlines so a known callback
  has no indirect call in its loop. The budgets that stop either are
  re-measured, and a cost model is added only where a budget's failure is
  itself measured.
- **Bounds-check elimination** proves whole windows for slices, fixed
  arrays, views and strides while preserving the exact first-trapping-site
  law, and alias/stride mutation tests (a planted wrong fact) prove no pass
  miscompiles.
- **The vectorizer's law stays narrow, and explicit kernels carry the
  strided, transposed and small-integer paths.** Its remarks report every
  refusal reason and the reason text is part of the record.
- **Differential tests** over the corpus at `--opt none`, `size` and
  `speed`, SIMD on and off, the pipeline at its default and at `"oir"`:
  every pass preserves trap parity, RC balance, deterministic output and
  exact float/NaN behavior. A per-pass owner/status table is published in
  the internal pipeline reference.

**Acceptance.** The three shapes of the reference run time within the
calibrated noise of their direct spellings on V8 and wasmtime, pinned by
calibrated ratio tests; IR review shows no call, retain or release from a
monomorphized leaf inside the numeric stack's hot loops; the census record
exists (item 173's gate) and carries the gap-to-row mapping; every gap it
names is cured, or at the cut is stated with its number in the package
READMEs' comparisons and still open here — except a gap filed under a
promise row that misses its floor, which holds the cut under item 173; the
wrapper-chain and known-closure shapes show direct inlined operations in IR;
bounds checks are eliminated where whole-window range proofs hold and kept
where they do not; the mutation tests pass; the vectorization remarks name
their reasons; the differential corpus is identical in results across every
configuration; the status table exists; a planted regression in any cure
fails the calibrated gate.

### 170. `@rho-libs/kernels`: the complete numeric kernel surface, scalar-first

**Release class.** Blocking — for the surface: every family, every row,
the typed error law. Its floors follow the group's rule.

**Why.** kernels has real wins in GEMM/conv/FIR and honest scalar twins, but
its API takes owned `Array[T]` for vector kernels, has no i64 and no
small-integer kernels, lacks the unary/math/selection/reduction surface,
and its scalar arm has never been held to the JS TypedArray floor. No
vectorized transcendental function exists anywhere in the tree (`std/math`
is scalar software), and there is no storage-dtype conversion, no
quantization kernel, no mixed-precision kernel and no broadcast-aware
binary kernel. The high-level library cannot be completed by working
around missing primitives in ndarray, and consumers cannot move hot code to
kernels when the primitive is absent.

**Change.** Complete kernels as the shared low-level library over the dtype
protocol (item 168), with borrowed inputs, explicit output buffers and an
internal accelerated implementation for every advertised accelerated
operation:

- **Types and inputs** — every row of the dtype table the operation applies
  to; `Slice[T]` borrowed read-only windows as inputs (a byte-stored row
  hands `Slice[byte]`) and `*Into` outputs that accept local contiguous
  views without copying cells; allocating convenience wrappers as thin
  layers over the `*Into` cores. Every operation states its aliasing and
  overlap law under item 167's laws. A kernel binds its arrays to locals
  before its loops and shapes its loops for the bounds law until item 169's
  cures are in the tree.
- **The inner loop dispatches on a constant.** A kernel generic over `[T:
  Dtype]` selects its cell code by `T`'s const tag (item 168's `Cell`
  member), so after monomorphization every branch on the row is folded and
  no per-element call depends on an inlining budget. A per-element call of a
  protocol member appears inside a kernel's hot loop only where item 169's
  cures inline it, and the IR review of the acceptance names which.
- **Reduction order.** Every float reduction — sum, product, dot, the norms,
  mean — runs one blocked fixed-order algorithm: the range is cut into
  blocks of a fixed size, each block is accumulated by a fixed lane
  schedule, and the block results are combined in index order. The same
  algorithm serves the scalar arm, the SIMD arm and the threads arms (item
  181), so an answer depends on the length and the values alone — never on
  the build, the engine or the worker count — and it is more accurate than a
  left-to-right walk (the error grows with the logarithm of the length). The
  left-to-right order stays available as the separately named
  `sumSequential` and `dotSequential`. The block size and the schedule are
  numbers in the design record.
- **The error law of every kernel.** Shape, length and domain errors answer
  typed `KerErr` variants, never a trap. An integer division or remainder
  with a zero divisor is found by a pre-scan and answers
  `KerErr.DivZero(cell)` — the language's trapping operator is never
  reached. A float division by zero is IEEE. The one trap a kernel raises
  is the invariant trap of item 177, for a buffer changed under a callback.
- **Required operation families** — fill/copy (overlap-safe); scale, axpy,
  add/sub/mul/div/rem and scalar forms; unary abs/neg/sqrt/exp/log/pow/
  floor/ceil/round/min/max/clip and float relu/sigmoid/tanh; elementwise
  min/max and comparisons returning a mask plus select/where; sum/product/
  min/max/count/any/all/argmin/argmax and norms/dot; GEMM for every compute
  dtype with leading dimensions, transpose flags and batched matmul, and
  the int8/int16 dot product; 2-D valid/same convolution (f32 and f64 with
  documented stride/padding) and FIR full convolution (f32/f64); the
  byte-window kernels graphics needs (existing fill/copy/mod-256 add/
  interleave/deinterleave/saturating pack, generalized only where a
  consumer needs it); broadcast-aware binary kernels (contiguous,
  scalar/row/column stride and general strided fallback) so ndarray does
  not reimplement broadcast per cell; the small-integer families — wrapping
  and saturating add/sub/mul, widening and narrowing with saturation, the
  average, the Q15 multiply, signed and unsigned ordering; the
  storage-dtype conversions — the 16-bit and 8-bit floats to and from `f32`
  buffers (item 179), the 4-bit unpack and pack — each a vectorized buffer
  kernel; **the quantization family** — `f32`/`f16` to int8, uint8, the
  8-bit floats and the 4-bit blocks with per-tensor and per-channel scales
  and zero points, symmetric and asymmetric, the rounding law stated, and
  the dequantize kernels back; **mixed-precision GEMM and convolution**
  (16-bit and 8-bit float storage, int8 storage; `f32`/`i32` accumulation;
  the input format stored back) converting each tile once per block. The
  math functions are item 182's: the kernels call `std/math`, never a
  private copy.
- **What stays scalar.** Arbitrary closure `map`/`zipMap` remain scalar
  callbacks unless the compiler inlines the known callee; all common math
  has a named kernel. Every other bulk operation has a lane arm; where no
  instruction serves the operation (the emulated `I64x2` multiply and
  min/max, the `I8x16` multiply through `I16x8` widening) the lane sequence
  measurement prefers is used, and the operations for which no lane sequence
  wins are the contract table's named `Scalar` rows with the reason stated.
- **Scalar performance** — scalar arms are production implementations, not
  a fallback: unrolled/blocked loops, multiple accumulators where the
  arithmetic order permits, register blocking for GEMM, hoisted
  bounds/length checks and no hidden allocation. Under `features=[]` every
  kernel is benchmarked against the equivalent JS TypedArray loop (the
  narrow integers against `Int8Array`/`Uint8Array`/`Int16Array`/`Uint16Array`,
  u32/u64 against `Uint32Array`/`BigUint64Array`); a scalar arm that loses
  materially to it is a bug in the library or the compiler, not an excuse.
- **Contract and records** — every public export declares its class
  (`Accelerated` or `Scalar` with the reason), its floor (item 173's
  numbers), and its bit/trap/NaN rules; a mixed-precision kernel declares
  its floor as a fraction of the same-shape `f32` kernel, a storage
  conversion its floor against the memory copy of the same bytes. The
  `kernelcons` and `nnmig` definitions are unified under item 173's harness
  and re-measured on the final tree; no two records may disagree about the
  same consumer path. A consumer migration keeps an older hand arm only
  until the kernel beats it on both engines and all shapes; then the arm is
  removed. Docs and generated API pages carry the class table and the error
  law.
- **Bytes out.** A kernel's result is a buffer: it leaves as bytes to the
  host, to a file or to another kernel without a conversion step (item 171)
  — one copy where the bytes leave the handle family, none at a host view. A
  quantized weight leaves through the tensor container, which carries its
  scales and zero points (item 190).

**Acceptance.** An API inventory shows every family above implemented for
every applicable dtype row with no placeholder; borrowed slice inputs and
preallocated outputs allocate zero cells; all shape/alias/overflow/
division/NaN/empty/tail corners have typed-error and bit-exact tests,
including the zero-divisor pre-scan and the invariant trap for a buffer
changed under a callback; IR review of every generic kernel's hot loop shows
no test of the row and no per-element protocol call except where its
inlining is shown; the reduction-order pin holds (the scalar, the SIMD and
the two-worker answers of every float reduction are bit-identical at every
worker count, and the sequential spellings answer the left-to-right order);
`features=[]` scalar arms meet the JS TypedArray floors on V8 and wasmtime;
SIMD arms meet their declared gains and beat plain rho loops and the prior
hand-written consumer arms; the math functions called are item 182's (no
private copy exists in the package); the mixed-precision kernels meet their
declared fraction of the `f32` kernel; the conversion kernels meet their
floors; i64 and the small integers are judged by floor — a lane sequence is
used where measurement prefers it, never by kind; closure map is documented
scalar or accelerated by a proven inlining; consumer records agree; a
planted regression in any arm fails the calibrated gates.

### 171. `@rho-libs/ndarray`: the complete dense-array surface on owning views and generic kernels

**Release class.** Blocking — for the surface and its aliasing, copy and
error laws. Its floors follow the group's rule.

**Why.** The current ndarray covers elementwise arithmetic, whole-array
reductions, 2D matmul and copy broadcasts over four duplicated dtype faces.
It has no axis-aware statistics, dtype conversion, masks/select, math
functions, concatenation/stacking, sorting/searching, slicing views or
zero-copy transpose/broadcast, and its small-array/broadcast paths miss the
performance floor: the broadcast walk performs an integer division per cell
per dimension, and `get`/`set` take an index array per call while `shape()`
clones. Publishing that as a dense numeric library would set an unreachable
expectation; withholding it while kernels/audio/nn move ahead leaves the
high-level numeric story unfinished. The 0.1 surface must be a bounded,
complete, well-defined core rather than a bag of samples.

**Change.** Rebuild ndarray as one generic `NdArray[T]` on item 167's
handle and item 168's protocol — one implementation in place of four copied
faces — with the following complete 0.1 surface:

- **Two operation classes on one handle.** `NdArray[T: Cell]` (item 168)
  carries the structural operations — views, reshape, transpose, indexing,
  iteration, copy, concatenation, stacking, and sorting by the element's own
  ordering where the element has one — for every `Cell` row: every row of
  the dtype table and the mask row `bool`; a user type joins by its own
  `impl Cell for T`. The numeric operations (arithmetic, math, reductions,
  linear algebra) and the operators of item 176 live in impl blocks bounded
  `[T: Dtype]` (item 185), so they are refused for the mask row and for a
  user cell type that has no compute type, the missing bound named. Nothing
  in the public surface names a dtype's module: the per-dtype modules
  disappear before publication.
- **Layout and construction** — every row of the dtype table plus a rank-0
  array; arbitrary positive rank and zero-sized dimensions; `from` of an
  array and of a nested array literal, `zeros`/`ones`/`filled`/`arange`/
  `linspace`/`eye`/`identity`/`diag`; the random constructors
  `rand`/`randn`/`randInt` over std/random's `Rng`, the generator passed in
  so a seed reproduces a buffer; `fromBytes` (a byte buffer, a row and a
  shape) and `toBytes`; `shape`/`rank`/`len`/`dim`/`strides`/`isContiguous`;
  `reshape` (a view when contiguous, otherwise a copy spelled as such),
  `ravel`/`flatten`, `toArray`, `copy`, equality and ordering as item 167's
  law states them (a hand-written `==`, `<` refused), display, and `astype`
  to every other row (the conversion kernels). `from`, `fromBytes`,
  `toArray` and `toBytes` copy once each (item 167's buffer law); for a
  byte-stored row `from` takes the element type's word-wide array and packs
  it, and `toArray` unpacks. A nested literal's rank is read from its
  nesting: a literal whose rows differ in length answers the typed error
  before any copy, an empty literal is rank 1 of length 0, and the rank-0
  spelling is the named constructor `scalar`, not a literal.
- **Indexing and iteration** — through items 174 and 175: integer indexing
  with negatives read from the far end, multi-axis ranges with a step and
  negative strides, integer-array gather/scatter, boolean-mask selection,
  slice assignment writing through the handle (the binding must be `mut`),
  and iteration by `for` over the iterator types item 187 admits (`iter`,
  `rows`, `axisIter(axis)`, `windows`) and by item 167's borrowing accessors
  for a loop that hands windows to kernels. An index form traps out of range
  by the index law; every other shape, dtype and domain error is a typed
  `NdError`, and the typed index path is `tryGet`/`getOr`. The accessors
  allocate nothing: fixed-arity `get`/`set` overloads, and no index-array
  accessor in the surface.
- **Elementwise and math** — add/sub/mul/div/rem with scalar forms and
  broadcasting (scalar/row/column fast paths), fused axpy/mulAdd and
  Into/in-place forms, the unary math and the float activations of item 170,
  comparisons returning boolean masks, logical all/any/where/select (a mask
  is `NdArray[bool]`, item 168's `Cell` row: byte cells, selection and
  counting over its bytes); `map`/`zipMap` remain scalar-callback
  conveniences under item 167's callback law, never the named accelerated
  path. Operators follow item 176: array–array and array–scalar `+ - * / %`,
  unary `-` and the compound forms are infallible after validation and trap
  on a shape mismatch broadcasting cannot resolve (the trap record item 177
  names); the typed path is the function family answering `Result`;
  comparisons answering masks are functions. Complex rows carry the
  elementwise family of item 183.
- **Reductions and statistics** — axis-aware sum/product/min/max/mean/std/
  var/argmin/argmax/all/any/count/cumsum/cumprod, median/percentile/
  quantile through the sort (linear interpolation by default, the named
  alternatives beside it; a typed error on an empty axis; a `nan`-prefixed
  twin where NaN propagation differs; integer input answering the float row
  unless the method is exact), with negative-axis normalisation and optional
  keepdims; empty-axis identities and typed errors; NaN/−0 rules documented
  per operation; float reductions follow item 170's blocked fixed order (one
  answer for a length and its values in every build and at every worker
  count) with the sequential spellings beside them; the accumulator law of
  item 168 per row. `dot`, `norm`/`norm1`/`normInf`, `outer`, `trace`.
- **Shape and linear algebra** — concat/stack (axis-aware), `split`/
  `arraySplit` (views between the cuts), tile/repeat, flip/roll, transpose
  with explicit axes, squeeze/expandDims, swap axes, broadcastTo; dense
  `matmul` with 1-D promotion, rank-2 and batched higher ranks, transpose
  views served by a strided kernel without an eager hidden copy (otherwise
  an explicit costed materialization), with the kernels'
  leading-dimension/transposition parameters; the mixed-precision matmul of
  item 170. The factorizations and solvers are item 188's unit, reached from
  the same handles.
- **Sorting and search** — sort/argsort (axis, stable, the order rule),
  searchsorted, unique, `nonzero`/`flatnonzero`, `take`/`put`, with
  explicit scalar/vectorized paths and deterministic tie/NaN ordering.
- **The erased handle.** `AnyArray` is one buffer with a shape and a dtype
  tag and no type parameter — for data whose dtype is known at run time (a
  file's header, a host's message): built from bytes, a shape and the tag
  (one copy; its buffer is owned like any handle's); `as[T]()` answers
  `Result[NdArray[T], NdError]` after checking the tag and copies nothing
  when it matches; `dtype()` answers the tag; shape, strides, views and the
  bytes in and out are available without knowing the dtype. Its name, the
  tag's encoding and the byte width each tag names are the record's, and the
  encoding is the one the tensor container writes (item 190); the handle
  implies no file format of its own.
- **Not promised.** The following are refused by absence (no function
  exists) and the README lists them so no "NumPy-like" reading expects them:
  einsum, tensordot and contractions beyond `dot`/`matmul`/`outer`; sparse
  and banded matrices and the eigenvalue and singular-value decompositions
  (item 188's list); masked arrays, structured dtypes and object arrays; a
  `base`/origin link on a handle; char arithmetic.
- **Performance, memory and allocations** — every bulk path routes through
  kernels or an explicit vectorized arm with a stated class; views copy zero
  cells; contiguous fast paths and broadcast/transpose strided kernels
  remove the per-cell division walk and the current broadcast and
  small-array misses; small-array metadata and allocation overhead are
  bounded and measured (a result allocates its cells and its handle, and no
  metadata object up to rank 4). A byte-stored row of n elements occupies n
  times its width in bytes of cells within the allocator's rounding, and a
  mask of n cells n bytes — a pin per row. High-level calls are benchmarked,
  not just raw kernels, against naive rho loops and JS TypedArray
  equivalents, SIMD on and off.
- **Documentation and tests** — README and generated API pages describe the
  exact 0.1 surface, the copy/view laws, the error matrix, the dtype table,
  the not-promised list and the performance classes; no "NumPy-compatible"
  claim beyond the enumerated surface. Tests cover every dtype row, rank 0/
  zero-sized/tails/negative strides/overlap/alias/callbacks, generic user
  functions, handles as fields/returns/closures, bytes in and out, both
  engines and both feature builds.

**Acceptance.** A complete API inventory and test matrix covers the surface
above for every applicable dtype row with no missing or placeholder entries;
all view/alias/overlap/callback laws pass allocation/IR and mutation tests;
the axis/empty/NaN/overflow/tie rules are pinned against references; generic
tests instantiate user ndarray code for every row; the erased handle
converts by its checked tag, copies nothing on a match and refuses a wrong
tag; `for` iterates every iterator type; the random constructors reproduce a
buffer from a seed; the nested-literal constructor reads its rank; item
170's reduction-order pin holds for every float reduction and axis; the
borrowing accessors hand a loop's kernels the right windows; memory pin
holds per row; performance records show no miss against the declared floors
for elementwise, broadcast, reductions, slicing/transpose, matmul and sort
on both engines and both builds, with views copying zero cells and
small-array overhead within the stated bound; docs agree with measured
classes and the documented scope; no hidden allocation or copy exists on any
Into/view fast path.

### 172. The numeric surface design record

**Release class.** Blocking — nothing else in the group is implemented
before the record is accepted.

**Why.** The numeric group settles decisions that publication freezes: the
index and range laws, the operator law, the alias and callback laws, the
dtype table, the trait and method names, the error matrix and enums, the
rounding and accumulation laws, the floors. Several items implement them;
if each settles its own, two items can disagree and the disagreement ships.
The record is written once, accepted, and every dependent item is reviewed
against it.

**Change.** Write and accept one design record — by the landing law, a
decision section of the reference chapters it belongs to under `spec/` —
deciding, before any dependent item is implemented. The record opens with
its decision table: one row per decision below and its law. Three rows were
the owner's own to approve and one item's class the owner's to set; all four
are decided as of 2026-12-28 (below, **Decided**); the record carries each
in the owner's own words, and the record is not accepted while one of them
is missing.

**Decided by the owner (2026-12-28).** The owner answered "那就批准172" to
the three approvals, and on item 184 first "184 不阻断吧", then — on the
evidence that a half migration is the one state the A/B measured as a cliff,
and that it can be done in one go — "如果能一次到位就更好呀". The laws stand
as this item writes them, and no dependent item re-opens them:

1. **An index form traps out of range.** The typed path is a function.
2. **An operator traps on a shape mismatch broadcasting cannot resolve.**
   The typed path is the function family answering `Result`.
3. **A comparison answers a mask only through a function** — `eq`, `lt`,
   `le`, `gt` and `ge`, answering `NdArray[bool]`; the operators `<`, `<=`,
   `>`, `>=`, `==` and `!=` keep the language's law for every type.
4. Item 184 is *blocking*, the optimizer moving onto the structured-SSA
   substrate whole. The owner first classed it included on 2026-12-28 ("184
   不阻断吧"), then asked whether that leaves nothing behind, then whether
   it can be done in one go ("我感觉还是需要 SSA 吧", "如果能一次
   到位就更好呀") — and it can: the substrate already builds loops, the
   legacy passes it replaces are seven files, and a half migration is the
   one state the step-2 A/B measured as a cliff. The class is the group's
   rule's own: an architecture defect whose deferral costs more later is
   blocking now. The earlier word is recorded here because it was given, and
   superseded by this one.

- **The index law**: bracket lists resolve to `Index` impl overloads; every
  index form traps out of range with a record naming the rank and the
  offending index; the typed path is a function; negative indices are each
  impl's law (the dense array reads them from the far end; arrays and
  buffers keep trapping) — decided, the first approval. The case for it: an
  index out of range is the same class of program bug as an array's
  out-of-range access, which the language has always trapped with a located
  record, so a dense array that answered `Result` from `a[i, j]` would make
  the one bracket mean a fallible read here and a trapping one everywhere
  else; and a `Result`-answering bracket could not carry the `?` form
  without a language change (item 174 refuses the answer type). The case
  against, recorded: a numeric program often reads an index it computed, and
  the trap is unrecoverable. The typed path (`tryGet`/`getOr`, and every
  shape-dependent operation answering a typed error) is the answer to that
  case, and the record names it in the bracket's documentation.
- **The range law**: one spelling, `..`; and every edge law item 175 names
  (the encoding of an unset endpoint, step zero, a negative step with an
  unset endpoint, endpoint overflow, an inclusive range with a step,
  `len()` of a stepped or reversed range, the precedence of `..`).
- **The operator law**: operators answer `Self`, are infallible after
  validation and trap on a shape mismatch broadcasting cannot resolve; `Rhs`
  serves the scalar operand; a comparison answers a mask only through a
  function — decided, the second and the third approvals. The case for the
  shape trap: `a + b` cannot answer a `Result` without a language change —
  the operator traits answer `Self`, `?` cannot ride an operator's result,
  and `a + b` would become `add(a, b)?` in every expression, which is what
  the function family already is; a shape mismatch is the class of bug `x /
  0` already is (trapping, with a located record); and the function family
  answering `Result` exists for input a caller can validate. The case
  against: an unrecoverable trap from an operator in a long computation is
  costly. The answer to it is the trap's record naming both shapes and the
  operator's site, and the rule that an operator validates every operand
  shape before its first write, so a trapping expression never leaves a
  half-written result. The case for the mask rule: `Eq` and `Cmp` answer
  `bool` and `i32` for every type in the language; answering a mask from `a
  < b` for arrays alone would make the operator law per-type, and `if a < b
  { }` would then have no meaning. The comparisons are
  `eq`/`lt`/`le`/`gt`/`ge`, answering `NdArray[bool]`, and the record fixes
  their names.
- **The alias, overlap, callback and zero-stride laws** of item 167, the
  buffer law with its two copies (`from`/`fromBytes` in, `toBytes` out), the
  equality law and the borrowing accessors' names, each as a testable
  statement; the inline-metadata rank; and the compiler's two facts (item
  169).
- **The storage type's two cases** (an owning heap buffer, a non-owning
  shared span) and the handle's fields.
- **The dtype table**: every row's storage, compute type, lane family,
  accumulator width and wrap/saturate laws; the names `byte` for the
  unsigned 8-bit dtype and the marker names of the 8-bit floats and the
  4-bit blocks; the mask row's byte cells; the complex rows' lane mapping;
  the `Scalar` rows of the two unsigned integer compute types; the unsigned
  rows' crossing of the host boundary through bytes.
- **The trait and method names** of `Cell`, `Numeric`, `Integer`, `Real` and
  `Dtype`, disjoint among user traits and beside no operator trait's or
  builtin's method name, the member set each starts with and `Cell`'s const
  tag; the iterator trait's name and member set (item 187); the erased
  handle's name, its dtype tag's encoding and the byte width each tag
  names (item 171).
- **The error matrix**, one row per operation class and one column per
  layer (the language's operator or index form; the kernel's checked form;
  the dense array's function): integer division or remainder by zero
  (traps; `KerErr.DivZero` by pre-scan; `NdError.DivZero`); an index out of
  range (traps; not a kernel concern; `tryGet`/`getOr`, every other
  function typed); a shape or broadcasting mismatch (traps in an operator;
  typed `KerErr`; the function family typed); a domain failure — NaN law,
  an empty axis, overflow (the language's law; typed where the operation
  names it; typed); a buffer changed under a callback (the invariant trap
  in every layer).
- **The error enums** (`NdError`, `KerErr`, and the linear algebra unit's
  own — item 188): every failure class the surface can raise has its variant
  at publication — an unbuildable pin (`pin` in a build that can detach its
  view, or over a shared handle), a zero-stride write's refusal and a stale
  shared span's refusal among them — because adding a variant later breaks
  an exhaustive match.
- **The rounding and accumulation contracts** per row and per kernel:
  the 16-bit floats' existing law; the 8-bit floats' rounding, overflow
  and NaN laws after the OCP FP8 specification, per format; the 4-bit
  blocks' scale and rounding; each mixed-precision kernel's
  accumulate-then-store rule (the accumulate type, the rounding at the
  store, the treatment of values beyond the stored format's range).
- **The view-life law** of item 178 (the boundary's standing law, restated)
  and the pin door of item 167 (its name and the build it needs); the `Weak`
  decision of item 167.
- **The performance classes and the floors** as numbers (item 173), each
  with the baseline it is measured against, the two promise floors marked as
  such and the rule that files a compiler gap of item 169's census under the
  contract rows it affects (a gap holds the cut exactly when a promise row
  misses its floor because of it); every `Scalar` classification reviewed
  with its reason (a classification is not a licence to be slow); the
  reduction order's block size and lane schedule (item 170); the threads
  arms' size thresholds (item 189).
- **The linear algebra contracts** of item 188: the Hermitian law for the
  complex rows, the rank and singularity tolerances with their defaults, the
  percentile interpolation law (item 171), and the random constructors'
  distributions (item 171).
- **The tensor container's format** (item 190): its unit's name, the magic,
  the version policy (what a minor version may add), the checksum's
  algorithm and coverage, the tag encoding shared with the erased handle,
  the 4-bit nibble order, the quantization record's fields, the outside
  implementation the plain rows are cross-checked against, and whether a
  compressed payload is a 0.1.0 record kind.
- **The not-promised lists** of items 171, 188 and 190.
- **The shared-memory design section** item 181 names (the arena's lifetime
  and reuse law, the operations, the overlap law over intersecting spans,
  the host's access rules and view), validated by item 181's probe before
  the record is accepted.

**Acceptance.** The record is accepted by the owner; its shared-memory
section is validated by item 181's probe (built before the record, under
`lab/`, by Order's gate 1); its decision table carries the three approvals
of 2026-12-28 in the owner's own words — the index trap, the shape-mismatch
trap and the mask rule; each dependent item's text names the section of the
record that holds the law it implements and agrees with it; item 173's final
review finds the shipped surface equal to the record.

### 173. Unified numerical performance proof and release gate

**Release class.** Blocking — for the proof (the records, the comparison and
a gate that ran) and for the two promise floors of the group's rule; the
remaining floors of its list do not hold the cut.

**Why.** Current benchmark records use different definitions and disagree
(`kernelcons` versus `nnmig` — the one times bare cores, the other whole
public calls whose hand-written side allocates by a push per cell), the
ndarray record still has five misses, the kernels note once described a
superseded run, and no record compares the SIMD-off rho scalar baseline
with JS TypedArray. Release cannot rest on hand-picked ratios, declared
targets an implementer sets for themselves, or hand-written notes: the
claim "SIMD-off at least as fast as JS TypedArray, SIMD-on genuinely
accelerated" must be a reproducible gate with numbers over the complete
public surface, and a gate that did not run must not read as green.

**Change.** Build one numerical performance system under `lab/`:

- **Baselines** — for every accelerated/scalar kernel and ndarray path,
  compile equivalent workloads in: rho `features=[]` scalar, rho SIMD
  enabled, hand-written JS TypedArray loop (the transcendental functions
  and the FFT against JS `Math.*` and a JS reference implementation), and a
  Rust/C-to-wasm reference for compute-heavy kernels where a like-for-like
  baseline is meaningful. Run both V8 and wasmtime, multiple sizes (small
  8/16/64, medium 128/1000, bulk 2050/4096/64³/128³, nonsquare and tail
  shapes), with calibrated interleaved min-of-rounds timing; absolute walls
  are machine-readable only, never prose guarantees. The host boundary is
  measured too: a large array in and out by copy and by zero-copy view.
- **The floors, as numbers** (the design record may tighten one; it may not
  loosen one without a reviewed record change that says why). The first two
  are the group's promise and hold the cut; each of the others does not hold
  the cut — it is worked to and reported, by the group's rule — while a
  floor not measured holds the cut:
  - the promise of parity: a `features=[]` scalar kernel on large inputs is
  at most 1.10x a JS TypedArray loop of the same work — the parity bar
  `lab/ndarray-ab.mjs` already judges by — and a high-level dense-array
  call (an elementwise operation, a reduction, `matmul`) is at most the
  same 1.10x of the JS TypedArray loop that does the whole call's work,
  so the wrappers above a kernel are judged with it; recorded per engine
  and per architecture;
  - the promise of acceleration: an `Accelerated` compute kernel beats its
  SIMD-off twin by at least 2.5x — the minimum
  `tools/kernelsgemm.test.mjs` already declares — and a memory-bound
  elementwise kernel instead sits within a declared multiple of the time
  of the memory copy of the same bytes (a bandwidth-bound operation cannot
  show a gain, so its floor is the copy's); an operation that meets
  neither is not advertised as accelerated;
  - a compute-heavy kernel — GEMM, convolution, the quantized and
    mixed-precision GEMM, the FFT, the factorizations and solves of item 188
    — is within 1.5x of the Rust-wasm reference on V8, the release gate's
    existing law value (`tools/release-gate.mjs`); every other path
    (elementwise, reduction, structural and high-level dense-array paths) is
    judged against JS TypedArray and its plain-loop twin only, and the
    record says so per row — the Rust band is not claimed where no
    like-for-like reference exists;
  - the small-array overhead is exact in allocations (a result's cells and
    its handle, and no metadata object up to rank 4) and bounded in time as
    a ratio, like every
    other floor: the whole call at the smallest size is within a declared
    multiple of the same operation's plain in-driver loop at that size,
    measured in the same rounds; the multiple is a number per family in
    the design record, and `lab/results/nnmig.json`'s per-call premium in
    nanoseconds is the measurement that motivates it — an absolute time
    belongs to one machine and bounds nothing;
  - a mixed-precision kernel reaches a declared fraction of the same-shape
    `f32` kernel and a storage conversion a declared fraction of the memory
    copy — the fractions are numbers in the design record before the kernel
    ships, and a kernel without its number does not ship.
- **Ratio form** — a floor is judged by the ratio of the arm to its
  baseline measured in the same process and the same rounds, never by an
  absolute wall, so a uniformly slowed machine moves both sides alike.
- **The package READMEs' comparison** — the performance the user is
  promised, as a generated table in the README of the package that owns the
  operations and nowhere else: `@rho-libs/kernels`' README carries the
  kernel families and the storage conversions, `@rho-libs/ndarray`'s the
  dense-array paths, the dense linear algebra (item 188) and the threads
  path, the tensor container's its read and write (item 190), `std`'s the
  math functions, and the FFT's rows in the README of the unit the record
  puts it in — each from the same records, drift-checked like every
  generated table. The root README gains no performance section. Per
  operation family: rho `features=[]` and rho SIMD against JS TypedArray,
  the compute-heavy kernels against the Rust-wasm reference, the threads
  path copy-free against the copying pool and against the serial run (item
  181), per engine. A floor unmet at the cut appears in it as measured,
  beside its floor, and the prose around a table claims nothing the table
  does not show.
- **Single source and gates** — one harness and pipeline produce the
  per-operation contract, the JSON records, the generated notes and the
  release ledger; the contract table marks each row a promise row or not by
  the group's rule, and the census record of item 169 files every compiler
  gap under the rows it affects, so which gap holds the cut is read off the
  table and never argued; `kernelcons` and `nnmig` are replaced by the
  unified consumer section with one definition; stale prose is impossible
  because tables are generated and drift-checked. Every record names its
  baselines' versions — the JS engine, wasmtime, the Rust toolchain and
  crate hash, the flags, the sizes and each baseline's exactness law — so
  two runs compare like with like.
- **CI** gates on the rho-against-rho ratio pins (an accelerated arm
  against its SIMD-off twin, a kernel against its plain-loop twin) under
  the suite's calibration and load laws, with a skip naming its reason. CI
  also runs a calibrated JS-parity fast subset: it gates where a recorded
  per-(engine, architecture) floor exists and records otherwise, and the
  nightly job runs the full matrix.
- **The release gate** runs the JS TypedArray and Rust-wasm comparisons on a
  quiet machine by the walls-retake law, and never skips a row. Its verdict
  is on the measurement: a gate that could not run — an unhealthy machine,
  no quiet window — leaves the ledger's numerical row red, and unverified is
  not green; a promise floor missed is red like a failed gate; another floor
  missed is not red — it is a row stated with its measured number in the
  owning package's README comparison and named as optimization room in this
  file.
- **Order of work** — the census (the first SIMD-off-versus-JS-TypedArray
  record over the kernel and ndarray surface on both engines) is the first
  deliverable and the input to item 169. All of it runs under the
  memory-bounded runner. `features=[]` results are bit-identical to the
  documented exactness law; all benchmark programs are leak-free and
  allocation-pinned.
- **The plant** — one switch forces a named kernel's scalar arm in place of
  its accelerated one (and the reverse); the gate fails on it, and the test
  of the gate is part of the gate.

**Acceptance.** A single command re-takes every record for all kernels,
ndarray paths and consumer migrations on both engines and both builds; the
contract table covers every exported accelerated/scalar operation and no row
is unmeasured; the two promise floors — parity against JS TypedArray for the
kernels and the high-level dense-array paths, and every accelerated
operation's gain over its own scalar arm — are met, and the gate fails on a
planted breach of either; the small-array bound, the Rust-wasm band and the
mixed-precision and storage-conversion fractions are each met or stated as a
miss with its measured number; the compute-heavy kernels carry the Rust-wasm
comparison and every other row its JS-parity verdict; the census and item
169's reference record exist under `lab/results/`; the boundary record
exists (copy and view, in and out); the threads path is recorded copy-free,
through the copying pool and serial (item 181); consumer records contain one
verdict per path (no contradiction); generated notes and doc pages match the
records and the drift guard fails on stale tables; CI's fast subset and the
full release gate fail on a planted scalar/SIMD regression; an unrun release
gate reads red and a missed floor reads with its number; the release ledger
marks the numerical group green only from a fresh record; every package
README's comparison exists, is generated from the records, states every
unmet floor with its measured number, and the root README carries no
performance section; the shipped surface is reviewed against the design
record (item 172).

### 179. Lane conversions for the stored-only float dtypes

**Release class.** Blocking.

**Why.** `f16`/`bf16` convert through software lowered inline — the scalar
path, and a four-lane path the compiler expands for its own purposes — and
the all-pattern round trip is pinned for the scalar spelling; the 8-bit
floats are library dtypes decoded from bytes (item 168) with no conversion
at all yet. A buffer converted lane by lane needs a lane-parallel form in
every case, and its rounding law must be the scalar's bit for bit, or a
stored buffer would change value by the path it took. The cost of these
conversions decides whether half and byte storage is worth its bandwidth
saving.

**Change.**

- In `@rho-libs/kernels`, the lane-parallel conversions for `f16`, `bf16`,
  `f8e4m3` and `f8e5m2`, written on the integer and float lane operations
  (pure rho): a stored lane group to `F32x4` and back, bit-identical to the
  scalar conversions applied element by element. The 8-bit floats' scalar
  decode and encode are written beside them under the record's laws.
- Exposing the compiler's own expansion as a builtin is a measured choice
  and not a requirement: it is done only if the library's lane arm cannot
  meet its floor against the memory copy of the same bytes.

**Acceptance.** Every stored pattern converts to the same `f32` through
both spellings, and every `f32` rounds to the same stored pattern through
both (the all-pattern acceptance the scalar pairs hold, widened to every
new format and to the lane arms); a buffer conversion through the lane arm
is measured against the scalar arm and against the memory copy of the same
bytes, with the record under `lab/results/`; the mixed-precision kernels
call these and no private conversion.

### 182. `std/math`: the lane-arm math library

**Release class.** Blocking.

**Why.** `std/math` is scalar software — `exp`, `ln`, `log2`, `log10`,
`expm1`, `pow`, `sin`, `cos`, `tan`, `atan`, `atan2`, `tanh`, `sinh`,
`cosh` — with no `log1p`, `asin`, `acos`, `cbrt`, `hypot`, `erf` or
`sigmoid`, and no function in the tree has a lane arm. The numeric stack's
softmax, activations, windowing and oscillators are built from these
functions, and a scalar software function per element is an order of
magnitude slower than its lane arm; nowhere else in the stack is a missing
vectorization as visible.

**Change.**

- **One name list.** `std/math`'s scalar names stay (`ln` is the natural
  logarithm) and the missing functions join it — `log1p`, `asin`, `acos`,
  `cbrt`, `hypot`, `erf`, `sigmoid` — so the scalar arm and the lane arm
  share one list.
- **The lane arm.** A unit beside it (its name the record fixes) carries
  one function per scalar function per float lane family — `expF32x4`,
  `expF64x2`, and so on — each the scalar algorithm's operations in the
  scalar's order, so the two arms are bit-identical; no fused relaxed-SIMD
  instruction (determinism is the law).
- **The contract, per function**: the domain, the special values (NaN, the
  signed zeros, the infinities), the maximum error against a correctly
  rounded reference, and the reference tables themselves — generated once
  by an arbitrary-precision evaluator outside the tree, committed under
  the tests, never regenerated by the suite.
- **The dependency.** `@rho-libs/kernels` calls `std/math`'s functions and
  declares the std dependency in its manifest; no kernel carries a private
  copy of a math function.
- **The record.** For each function, the lane arm's time against the scalar
  arm's and against JS `Math.*` per element, on both engines.

**Acceptance.** Every function has both arms, bit-identical over the
reference tables and over seeded random sweeps; every function's error is
within its declared bound; each reference table is committed beside its
generator — the script, the evaluator it names and the table's hash — and
the suite verifies the hash and never regenerates (a planted edit to a
table fails it); the names, signatures, domains and bounds are in the
builtins reference, the stdlib reference and the site's port; the kernels
import nothing private; the records exist; a planted wrong coefficient
fails the reference test; the suite is green.

### 183. Complex arrays and the FFT

**Release class.** Blocking.

**Why.** The dtype table names complex64 and complex128 as compute types
(item 168) and nothing implements them: no kernel family holds a complex
multiply, no FFT is in the numeric stack (the audio library carries a
private one), and a dense array without complex arithmetic and the FFT
leaves signal and image work outside the stack. Complex numbers are also
unordered, so the protocol they join is `Numeric` without `Real`.

**Change.**

- **The types.** `complex64` and `complex128` as value structs of two
  floats in a std unit (its name the record fixes), with `Numeric` (add,
  subtract, multiply, divide and negate through the operator traits),
  `conjugate`, `magnitude`, `argument`, equality through `Eq`, and
  construction from and to polar form; no ordering.
- **The kernels.** Add, subtract, scale, negate and conjugate over arrays
  through the float lanes; the complex multiply and multiply-accumulate as
  dedicated kernels with their formula named (the four-product form,
  bit-identical in the scalar and lane arms); magnitude and phase.
- **The FFT.** Forward and inverse, complex and real, radix-2, radix-3 and
  radix-5 (so the common audio and image frame lengths serve), with a
  stated relative-error bound against a reference, bit-identical between
  the SIMD and scalar builds (one algorithm), an allocation law (the plan
  and the twiddle factors are built once per length and reused), the plan
  cache's law under `#[cfg(threads)]` (a plan is built once per length and
  published through the flag hand-off, or once per worker — the record
  decides; the answers are bit-identical either way), and other lengths by
  Bluestein or a typed refusal — the record decides.
- **The dense array.** `NdArray[complex64]`/`[complex128]` carry the
  structural surface and the elementwise complex family; `fft`/`ifft`/
  `rfft`/`irfft` are library functions over them.
- **One FFT in the tree.** The audio library's FFT is replaced by this one
  or calls it.

**Acceptance.** Reference tests against a committed table (exact for the
chosen algorithm) and a relative-error bound against an arbitrary-precision
reference; SIMD and scalar builds identical; the real FFT's inverse round
trip within bound; every length the record made supported is tested and an
unsupported one answers the typed refusal, never a trap; the plan cache is
tested with two workers (one plan per length under the publish law, or one
per worker by the record's law, with identical answers and no leak);
measured against a JS reference implementation on both engines (record
under `lab/results/`); the audio suite green over the shared FFT; the
types and functions are in the stdlib reference and the site's port.

### 188. Dense linear algebra: factorizations and solvers

**Release class.** Blocking — for the surface and its accuracy bounds, in
both of its phases: the item stays open until the second phase meets its
acceptance, and the cut waits for it. Its floors follow the group's rule.
The phases are a landing order inside one blocking item, not a deferral:
every routine is named now, so nothing added later changes a signature.

**Why.** Item 171 promises `matmul`, `dot` and the norms, and the
commonest linear-algebra work was left off the whole group: solving a
linear system, a least-squares fit, a determinant, an inverse, a
positive-definite factorization. Each is a place where a hand-written
elimination is slower and wrong more often than a library routine, and a
dense numeric library that leaves them to the user is not production
terrain. The pieces exist: a blocked factorization is built from item
170's GEMM and its panel operations.

**Change.** One unit beside the dense array (its name the record fixes),
over the float rows (`f64`, `f32`) and the complex rows (item 183):

- **Factorizations** — LU with partial pivoting (`lu`, the permutation as a
  pivot array), Cholesky (lower and upper), QR by Householder reflections
  (the compact form and the separated factors), pivoted QR that reveals the
  rank.
- **Solvers and functions** — `solve` for a general system, the triangular
  solves, `choSolve`, `qrSolve`, `lstSq` (least squares with the rank
  reported), `inv`, `det`, `rank`, `cond` (the 1-norm estimate),
  `matrixPower` for an integer power, and a positive-definite test through
  Cholesky.
- **Two phases, both blocking.** The first is the solver core: `lu`,
  `cholesky`, `qr`, `solve`, the triangular solves, `choSolve`, `qrSolve`,
  `lstSq`, `inv`, `det` and the positive-definite test. The second is the
  derived functions: `rank`, `cond`, `matrixPower` and pivoted QR — each
  built on the first phase, in the same release. Every routine's signature
  is fixed by the record before the first phase lands, and the record fixes
  the order inside each phase. The item closes when both phases meet this
  acceptance.
- **The complex rows' law.** Every symmetric, positive-definite or adjoint
  notion is the Hermitian one for the complex rows: the positive-definite
  test and Cholesky read Hermitian positive definite (`L` lower with `A = L
  · Lᴴ`), a "symmetric" operation takes the conjugate transpose, `dot` and
  the norms of item 183's conjugate on the left, and QR is of the matrix as
  written. The real rows are the same laws with the conjugate as the
  identity. The record states each routine's law.
- **Tolerances as stated numbers.** A rank decision — `rank`, pivoted QR's
  rank, `lstSq`'s reported rank, `Singular` against `RankDeficient` —
  compares a pivot against a relative tolerance: a stated multiple of the
  matrix's norm, of the round-off unit and of the dimension, with the
  multiple a number in the record; every routine takes an optional tolerance
  argument whose default is that number, so a result changes only when a
  caller asks. `det` underflows to zero and overflows to an infinity by the
  IEEE law. `cond` states its estimator and its error bound. Changing a
  default later changes an answer, so the defaults are surface.
- **Forms** — each answers a `Result` with a typed error (`Singular`,
  `NotPositiveDefinite`, `RankDeficient`, `ShapeMismatch`, beside the
  dense array's); each factorization answers an object reused for many
  right-hand sides; `*Into` forms factor a buffer in place under item
  167's alias laws.
- **Blocked algorithms** on item 170's GEMM — LU and Cholesky blocked
  right-looking, QR blocked — with the small panels through the unblocked
  forms; the complex rows through item 183's kernels.
- **Accuracy as a stated bound** — each routine states its backward error
  (the computed factor or solution solves a nearby system, with the
  relative change in the matrix bounded by a stated multiple of the
  round-off unit and the dimension) and is tested against systems with
  known solutions and against an arbitrary-precision reference. The IEEE
  law is stated: a NaN or infinite input yields a NaN or infinite result
  or a typed refusal, never a silent finite wrong answer.
- **Not promised** (item 171's list carries them): sparse and banded
  matrices, symmetric eigenvalue and singular-value decompositions,
  generalized problems, iterative refinement beyond one step. This unit is
  where a later release extends.

**Acceptance.** Every routine has reference tests (exact small systems;
random systems checked by the residual relative to the norms of the operand
and the solution, within a stated multiple of the round-off unit per
dimension), the typed-refusal tests (singular, indefinite, rank-deficient,
shape mismatch), pivoting-growth and ill-conditioned cases, both float
widths and the complex rows; the in-place forms pass item 167's alias and
overlap tests; results are bit-identical on both engines and in both builds
where the algorithm is deterministic; measured against a JS reference
implementation and the Rust-wasm reference under item 173's compute-heavy
band (a blocked routine is shown faster than its own unblocked form on large
matrices, the threshold recorded), with the records under `lab/results/`;
the owning package's README carries the accuracy bounds, the tolerances and
the comparison rows; the functions are in the stdlib reference and the
site's port.

### 189. Range-parallel kernels over shared buffers

**Release class.** Included — performance work on the mechanism item 181
delivers: the copy-free speed of the bulk operations across workers, with
their size thresholds. Nothing here is surface; the arms are reached by the
same calls as the serial ones.

**Why.** With the shared arena and the handle's shared case in the tree
(item 181), a bulk operation over a shared buffer still runs serial until
its threads arm exists. Each arm removes two passes over the data — the
copy into the region and the copy back — and that is where a second core
pays: for every kernel that is not compute-heavy the copies, not the
arithmetic, were the cost. A small array is slower across workers than in
one, so each arm needs a measured threshold, and an answer must not
depend on how many workers ran.

**Change.**

- **The arms.** The kernels' and the dense array's bulk operations gain
  `#[cfg(threads)]` arms that split a fixed range per worker and run over
  a shared buffer without copying; the off build keeps the serial arm, and
  so does every call below the arm's threshold.
- Each arm carries a measured size threshold below which it runs serial,
  recorded under `lab/results/` per engine.
- Their answers follow item 170's blocked fixed order, so they equal the
  serial answers bit for bit at every worker count.
- A consumer migration keeps its copying-pool path only until the copy-free
  arm beats it on both engines and all shapes above the threshold; then the
  copying path is removed.

**Acceptance.** A two-worker GEMM, a two-worker elementwise map and a
two-worker float reduction over a shared buffer equal the serial answers bit
for bit at every worker count tested; each arm's threshold is measured and
recorded (below it the parallel arm is never slower than the serial one); a
record under `lab/results/` compares the copy-free path with the copying
pool and with the serial run on both engines, and its rows are in
`@rho-libs/ndarray`'s and `@rho-libs/kernels`' README comparisons (item
173); a planted regression in any arm fails the calibrated gate.

### 190. The tensor container: one file format for arrays and quantized weights

**Release class.** Blocking — for the surface and the format: a file format
is the most frozen surface a release has, since files written by 0.1.0 are
read by every later version. Its floors follow the group's rule.

**Why.** The group can quantize (item 170's family, the 4-bit blocks of
item 168) and can move a buffer as bytes (`toBytes`, the erased handle of
item 171), and nothing owns the last step: a quantized model's weights
written to a file and read back. No header, no dtype tag encoding, no
carrier for a scale, a zero point or a block size exists anywhere, and
every consumer would invent its own — the drift item 168's one-protocol
law exists to prevent. The tree has the doors (`std/fs`'s `readFile` and
`writeFile` over `Bytes`) and no format. The owner named this chain —
quantize, export, generate a file — as work the language must serve.

**Change.** One unit (its name the record fixes) owning one container format
and nothing else — it reads and writes, and every numeric package that
persists a buffer or a weight goes through it:

- **The container** — a small fixed header, little-endian by the wasm memory
  law: a magic, a format version, a byte count, a payload checksum, and one
  tensor record per tensor. A tensor record carries the dtype tag (item
  171's encoding — the same tags, defined once), the shape, the element
  count, the payload's offset and length, and, for a quantized tensor, the
  quantization record: the scheme (per-tensor or per-channel), the axis, the
  block size for the 4-bit formats, the scale and zero-point dtype and
  payload, symmetric or asymmetric, and the rounding law's name as a fixed
  enumeration.
- **The layout, fixed by the record**: the bit order and the nibble order of
  the 4-bit formats (low nibble first), the padding before each payload
  (8-byte alignment), the encoding of a scale array, the checksum's
  algorithm and its coverage (the header's fields and every payload), and
  what a reader does with a record it does not recognize (the typed error,
  never a guess).
- **What a file holds is the logical tensor, in row-major order.** A record
  carries a shape and no strides, and the payload is the cells in row-major
  order. Writing a contiguous handle copies its cells once; writing a
  non-contiguous view (strided, transposed, reversed) walks it in row-major
  order and writes what it reads — the same one pass, no intermediate buffer
  — so a reversed view is stored reversed and reads back as a contiguous
  array of the same cells. A view with a zero stride (a broadcast view) is
  not written: its repeated cells would be expanded into a file larger than
  the view's own storage, so `writeTensor` answers the typed error naming
  the stride, and `a.copy()` is the caller's way to materialize it. A
  zero-sized tensor is written with a payload of length zero and reads back
  with its shape; a rank-0 tensor is written with a one-element payload. A
  reader always answers a contiguous handle.
- **The doors** — `writeTensor`/`readTensor` for one array, `writeSet`/
  `readSet` for a named collection (a model's layers), each over `Bytes` or
  over an open file of `std/fs`. A name is a UTF-8 string with a length
  prefix and no other constraint; a set keeps its written order and reads
  back in it, an empty set is legal, and a second tensor of a name already
  in the set answers the typed error naming the name at the write; a reader
  of a set with a duplicate name answers the same error; an array
  round-trips through `AnyArray` (item 171) when its dtype is known only at
  run time, and through `as[T]` when it is. The quantized weights round-trip
  as their packed blocks (`PackedI4`, `PackedU4`) with their scales.
- **Untrusted input** — a reader treats every byte as hostile: a truncated
  file, a wrong magic, an unknown version, an unknown dtype tag, a length or
  offset that overflows or leaves the file, a shape whose product disagrees
  with the element count, and a checksum mismatch each answer the typed
  error naming the field, before any allocation sized by the file's own
  numbers; a reader never traps on a file.
- **Golden bytes** — every dtype row's and every quantization scheme's
  encoding is pinned by committed golden files, written once by the
  implementation and never regenerated by the suite (a hash, as item 182's
  reference tables); an external cross-check pins the plain rows against
  files the record names from an outside implementation, so the format is
  not only self-consistent.
- **Versions.** The version is a major and a minor number. A reader refuses
  a higher major with the typed error naming both numbers; a higher minor is
  read, because a minor version may only add record kinds and fields the
  0.1.0 reader does not need — a record kind or a field it does not know is
  skipped by its length, never interpreted — so a file written by a later
  minor reads in 0.1.0 as far as its 0.1.0 content goes. What a minor
  version may add is the record's version policy.
- **The record decides** (item 172): the unit's name, the magic, the version
  policy, the checksum's algorithm, the tag encoding shared with `AnyArray`,
  and whether a compressed payload is a 0.1.0 record kind or the
  not-promised list.
- **Not promised.** Interoperability with any outside format — safetensors,
  ONNX, GGUF, NumPy's `.npy`/`.npz` — is refused by absence: this unit reads
  and writes its own container and nothing else, and the external
  cross-check is a one-way test of the plain rows' encodings against files
  the record names, not a reader. The quantized schemes' layouts are this
  record's own. A compressed payload is not a 0.1.0 record kind unless the
  record says otherwise. The README lists these so no "reads safetensors"
  reading expects them.

**Acceptance.** Every dtype row round-trips bit for bit (write, read, equal
cells); every quantization scheme round-trips its blocks and its scales, and
a dequantized tensor read back equals the one never written; the golden
files exist for every row and scheme and their hashes are verified, never
regenerated; the external cross-check reads the outside files and equals the
in-tree reader's cells; every untrusted-input case answers its typed error
naming the field, with an allocation pin showing no allocation sized by an
unchecked length; a named collection round-trips its UTF-8 names and their
order, an empty set round-trips, and a duplicate name answers the typed
error at the write and at the read; a non-contiguous view (strided,
transposed, reversed) is written in row-major order in one pass (an
allocation pin: no intermediate buffer) and reads back as the contiguous
array of the same cells; a broadcast view is refused at the write naming the
stride; a zero-sized tensor and a rank-0 tensor round-trip with their
shapes; a file of a higher minor version with an unknown record kind reads
in 0.1.0 (the unknown record skipped by its length) and a higher major is
refused naming both numbers; the checksum's coverage is pinned (a flipped
byte in a header field and one in a payload are each refused); the doors
over `Bytes` and over a file agree; the format's specification is in the
unit's README with a byte-level example; the format version and the tag
encoding are in the record; the suite is green.

### 184. The structured-SSA substrate: the optimizer moves onto it, whole

**Release class.** Blocking — by the group's rule this is an architecture
defect, not optimization room: item 169's cures (callee summaries, call-free
regions, ranges, strides) are the substrate's natural analyses, and written
on the legacy shape-matching IR they are one more recognizer each — the
fifth copy of "this function does not write this parameter" (`rcborrow.ts`
carries four) and another spelling for the bounds proof to match. The
optimizer moves in one release, and the legacy loop passes go with it. The
owner decided this on 2026-12-28 (item 172's Decided block), after first
classing the item included.

**Why.** The optimization record chose structured SSA with block arguments.
Today that substrate is 1,684 lines under `src/oir/` that serve a single
constprop/GVN slot, decline every function with a `while` (51.2% of the
functions bailed in the second GVN round's census), are never stored, and
run nowhere by default; the release path is the legacy shape-matching IR.
The substrate is not short of a loop form — `form.ts` already builds a
`while` with block arguments — it declines loops because the legacy loop
passes match the lowerer's spelling, and a converted loop re-spells the
induction and the condition: the step-2 A/B measured the cliff at up to 30x
on a kernel when a converted function kept the GVN's win and lost every
downstream pass. That cliff is why a half migration is the worst state: two
pipelines, each new feature lowered twice, every pass proved twice. The
legacy passes the move covers are seven files of about 12,350 lines
(`constprop`, `bounds`, `hoist`, `strength`, `unroll`, `lcgunroll`, `vec`);
the compile-time headroom is there (the same A/B reads the substrate at
0.99x of the legacy compile time over nine programs, its worst single
program 1.48x, its best 0.77x); and the latest runtime A/B
(`lab/results/oirgvn-round2b.json`, 2026-12-26) reads 0.69x to 1.18x per
program inside the round-to-round drift — the substrate has no measured win
today because it runs on no loops, which is what this item changes.

**Change.** The optimization record's own order, landed as one item whose
gate is the last slice — no slice flips a default before the whole is
green, so the tree never carries two live loop pipelines:

1. **Loops on the substrate.** `while` legalized without a bail, the loop
   tree and block arguments over every function; no function declines for a
   loop. The two materialization laws the record already names stay (the brk
   exit's carrier slots, the heap rows' entry `declareLocal`).
2. **Effects, alias and range facts, once.** Item 169's two facts and the
   contiguity fact as one analysis over the block-argument form — callee
   summaries (an unknown callback counts as a write), call-free regions,
   alias facts on values, induction variables as header arguments, ranges on
   the loop tree — with one query interface every pass reads. The four
   `rcborrow` summaries and the bounds pass's per-shape rescans are replaced
   by it, not kept beside it.
3. **The seven passes move, each behind the differential harness** and each
   with its own record: constant folding and GVN first (global value
   numbering over the def-use graph), then bounds and range elision, then
   hoisting (effect declarations in place of allow-lists), strength
   reduction, unrolling, and the vectorizer last (legality from dependence
   distance, alias facts and ranges; the legal scalar fallback always
   emitted). A pass's legacy file is deleted in the slice that moves it.
4. **The default flips once**, when the last slice's gate is green; the
   legacy loop passes are gone by then, so there is nothing to keep side by
   side. `--opt none` never changes: the lowering-plus-RC scalar oracle both
   are debugged against.
5. **The cost model** where a budget's failure is measured — the
   vectorizer's profitability and the inlining budgets.
6. **What keeps this item without surface, as pins and not as a claim.** The
   pipeline choice was internal configuration; after the flip there is one
   pipeline and the `optPipeline` field, its override bag entry and its
   `"oir"` value are removed from `CompileOptions` and `ProjectOptions`
   (they were never a CLI flag, a manifest key or an environment variable,
   and a pin refuses each). The architecture changes only by amending the
   optimization record with a new decision section and its evidence (the
   record's no-hidden-rewrite law), which is what makes every later pass a
   non-breaking change.
7. **The per-pass table** is generated from the source, every pass with its
   home, status and owner, and a drift guard fails on a stale table.

**Acceptance.** The differential harness (`tools/oir-parity.mjs`, widened to
the whole corpus at every opt level with SIMD on and off on both engines) is
green for the moved pipeline: stdout bytes, exit codes, trap records,
`__rho_live_objects` at exit and the bit patterns of every float answer
equal the legacy oracle's, recorded under `lab/results/`; no function
declines conversion for a loop (a census pins it); item 169's three shapes
time within the calibrated noise of their direct spellings through the moved
passes, and a promise row that misses its floor files a gap that holds the
cut (item 169's mapping); the compile time of the moved pipeline is within a
stated margin of the legacy oracle's over the corpus (the margin a number in
the optimization record, with the per-program worst named); the seven legacy
pass files are gone and the per-pass table lists every pass on the
substrate; the pins for the removed surface hold; the optimization record
carries its amendment with the gate's last green run cited; a planted
regression in any moved pass fails the differential gate; the full suite is
green.

## Order

The numeric group's dependencies, as gates:

1. **Before the record, three things start at once and nothing else**: item
   173's harness and the census (with item 169's cures of the gaps it
   names); item 172's record itself; and the validating probe item 181 names
   — one shared buffer, two workers running one elementwise kernel over it
   without a copy, and the host reading the result through its view — built
   under `lab/` on today's threads build. The probe is not item 181 and does
   not land its surface: it proves the record's shared-memory section is
   buildable before that section is accepted.
2. **Item 172's record is accepted before any other item is implemented.**
   Its open details are the ones the items name: names, laws, floors,
   non-goals; its shared-memory section is validated by item 181's probe
   (gate 1) before the record is accepted.
3. **Two substrates in parallel**: the language substrate of the protocol
   (180, 185, 186 and 187, then 178, then 168), and the optimizer's — item
   184, its slices 1 and 2 (loops, then the effect, alias and range facts)
   first, because item 169's cures read them and no cure may add a legacy
   recognizer.
4. **The storage model**: 167 with 168, before 170, 171, 179 and 183; 171's
   numeric surface and 176's operators wait on 185.
5. **The libraries**: 182 before 170's math families; 170 before 171's
   numeric surface; 179 with 170's storage conversions; 181 with 170 (its
   mechanism); 183, 188 and 190 after 170 and 171 — 188's second phase after
   its first, 190 after 171's erased handle.
6. **The array's language surface**: 174, 175, 176 and 177 after the
   record, beside 170 and 171 — 171's acceptance runs through them.
7. **Item 184's last slice flips the default** before 173's full matrix is
   taken: the matrix is measured on the final pipeline or it measures
   nothing that ships.
8. **Last**: 173's full matrix on the final tree.
9. **Never on the critical path**: the performance work — 169 and 189 — in
   any order after the record, 189 after 181.

A lane working on an item names itself beside it here; the lane's merge
deletes the item, it does not annotate it.
