# The numeric surface — the design record

*Design decision record — accepted for 0.1.0. This page states the decisions,
not a survey: every name, law, number and refusal class the numeric group
publishes is decided here, once, before any dependent item is implemented.
Each dependent work item names the section of this record that holds the law
it implements and agrees with it. The chapters the decisions
land in are `spec/reference/` (the language surface: index lists, ranges,
operators, iteration) and the owning packages' references; nothing in this
record marks a planned surface as existing — every claim here becomes a
specification only through the tests that compile and run it.*

## The decision table

One row per decision and its law. The section column anchors the law's full
statement.

| Decision | The law, in one sentence | Section |
| --- | --- | --- |
| Index form traps out of range | A bracket index form that reads out of range traps with a record naming the rank, the axis and the offending index; the typed path is a function | [1](#1-the-index-law) |
| Range law | One range spelling `..` (and `..=` inclusive) names one inline value `Range`; every edge behavior (unset endpoints, step zero, negative step, endpoint overflow, inclusive-with-step, `len()`, precedence) is stated as a testable rule | [2](#2-the-range-law) |
| Operator law | Operators answer `Self`, are infallible after validation, and trap on a shape mismatch broadcasting cannot resolve; `Rhs` serves the scalar operand; a comparison answers a mask only through the functions `eq`/`lt`/`le`/`gt`/`ge` | [3](#3-the-operator-law) |
| Alias, overlap, callback, zero-stride laws | Writes through any handle over a buffer are visible through every handle over it; same-buffer operands are legal only in the same-index elementwise form; a callback cannot invalidate a validated window; a bulk write through a zero stride is refused | [4](#4-aliasing-overlap-callbacks-and-zero-strides) |
| Buffer law and its two copies | A handle's buffer is owned by its handles and by nothing else; it is never resized, moved or freed; `from`/`fromBytes` copy once in and `toBytes` copies once out | [5](#5-the-buffer-law-and-its-two-copies) |
| Equality law | `==` on handles compares rank, shape and every cell by the element's own `==`; offsets, strides and pins take no part; `<` is refused; `sameBuffer` and `allClose` are named functions | [6](#6-equality-and-the-named-predicates) |
| View and copy names | A view name returns a view and a copy name copies; nothing copies behind a view name; every published name is assigned in section 7 | [7](#7-views-and-copies-by-name) |
| Borrowing accessors | `asSlice()`, `rowSlice(i)` and `windowSlice(start, len)` answer a `Slice[T]`, allocate nothing, and are offered over a heap buffer only | [8](#8-the-borrowing-accessors-and-the-pin-door) |
| Storage type and handle fields | The storage type `NdStorage[T]` has exactly two cases — an owning heap buffer `NdBuffer[T]` and a non-owning shared span `NdSpan`; the handle's fields are fixed and no field is documented surface | [9](#9-the-storage-type-and-the-handle) |
| Dtype table | Every row's storage, compute type, lane family, accumulator width and wrap/saturate law is fixed, with the tags, the unsigned rows' `Scalar` entries and the mask row's byte cells | [10](#10-the-dtype-table) |
| Protocol traits | `Cell`, `Numeric`, `Integer`, `Real` and `Dtype` carry the member sets fixed in section 11; the names are disjoint among the traits and beside every operator trait's and builtin's method name; the tag dispatch folds to one arm per instantiation | [11](#11-the-protocol-traits-and-their-names) |
| Iterator trait | The trait is `Iterator` in `std/iter` with `type Item` and `fn next(mut self) -> Option[Self.Item]`; `for` accepts any value whose type implements it | [12](#12-the-iterator-trait) |
| Erased handle | `AnyArray` is one buffer with a shape and a dtype tag; the tag encoding and each tag's byte width are the table in section 10; `as[T]()` converts by a checked tag and copies nothing on a match | [13](#13-the-erased-handle) |
| Error matrix | One row per failure class and one column per layer — the operator or index form, the kernel's checked form, the dense array's function — every cell names its answer | [14](#14-the-error-matrix) |
| Error enums | `NdError`, `KerErr`, `LinErr` and `TensorErr` carry every failure class the surface can raise at publication; adding a variant later breaks an exhaustive match, so the list is complete now | [15](#15-the-error-enums) |
| Rounding and accumulation | The 16-bit floats keep their standing law; the 8-bit floats follow the OCP FP8 specification per format; the 4-bit blocks carry their scale and rounding law; every mixed-precision kernel accumulates and then stores once | [16](#16-rounding-and-accumulation) |
| View life, the pin door, `Weak` | A zero-copy view is valid until the next call into the module; `pin` answers the long-lived host view over a heap buffer in a build that cannot detach it; `Weak` is never part of the storage model | [17](#17-the-host-boundary-view-life-and-the-pin-door) |
| Performance classes and floors | The classes are `Accelerated` and `Scalar` with a stated reason; the floors are the numbers of section 18; the two promise floors are marked and hold the cut | [18](#18-performance-classes-and-floors) |
| Reduction order | Every float reduction runs one blocked fixed-order algorithm — block 8192, the lane schedule of section 19 — so the answer depends on the length and the values alone | [19](#19-the-reduction-order) |
| Threads thresholds | A range-parallel arm engages above the cell counts of section 20 and runs serial below; the thresholds are re-measured per engine and a change lands as a record amendment | [20](#20-the-threads-arms-thresholds) |
| Linear algebra contracts | The Hermitian law for the complex rows; the rank and singularity tolerance with its default; the percentile interpolation law and its named alternatives; the random constructors' distributions | [21](#21-the-linear-algebra-contracts) |
| Tensor container format | The unit `@rho-libs/tensors`, the magic, the version policy, the CRC-32 and its coverage, the shared tag encoding, the low-nibble-first order, the quantization record's fields, the outside cross-check, and no compressed payload in 0.1.0 | [22](#22-the-tensor-container-format) |
| Not promised | The refusal-by-absence lists of the dense array, the linear algebra unit and the tensor container | [23](#23-what-is-not-promised) |
| Shared memory | The arena, its lifetime and reuse law, the operations over shared addresses, the overlap law over intersecting spans, and the host's access rules — validated by the committed probe (`lab/sharedbuf-probe/`) | [24](#24-shared-memory) |

## The decisions

The four laws stand as written here, and no dependent item re-opens them:

1. **An index form traps out of range.** The typed path is a function.
2. **An operator traps on a shape mismatch broadcasting cannot resolve.**
   The typed path is the function family answering `Result`.
3. **A comparison answers a mask only through a function** — `eq`, `lt`,
   `le`, `gt` and `ge`, answering `NdArray[bool]`; the operators `<`, `<=`,
   `>`, `>=`, `==` and `!=` keep the language's law for every type.
4. The optimizer's move onto the structured-SSA substrate is **blocking**,
   and the optimizer moved whole — the structured-SSA substrate is the
   optimizer's only pipeline (the optimizer record's Decision 6
   amendment; the legacy passes are deleted). The class is the release
   rule's own: an architecture defect whose deferral costs more later is
   blocking now.

## 1 The index law

A bracket may hold a comma-separated list of index expressions. One
component that is not a range keeps the single-index meaning exactly, and a
bracket holding one range value follows section 2. Two or more components
lower to a call of the receiver's `get` or `set` (a write, the compound
forms included) with the components as the call's arguments in written
order — no index array and no tuple is built, whatever the arity. An `impl
Index for T` may declare further `get` and `set` overloads beside the
trait's required single-index pair; a list resolves by the ordinary overload
rules (an exact match beats a member reachable only by widening; two
members reachable only by widening are the ambiguity); a list no overload
takes is refused at the call, naming the candidate signatures. No overload
of an index form answers `Result` or `Option` — the impl is refused naming
the trait, the overload and the trap law of section 14; a read that may
fail is an ordinary method. Dispatch stays compile-time; `dyn Index` stays
out of the language.

**The trap.** Every index form traps out of range. The dense array's
out-of-range read or write raises the ABI's dense-index kind (section 14)
at the whole bracket expression, which is the reported trap site; the
record's operands name the offending index, that axis's length, and the
axis and the rank packed in one word (the axis in its low half, the rank in
its high half, both lossless below 65,536), so the rendered report names
the rank, the axis, the index and the length. Negative components are each
impl's law: the dense array reads a negative component from the far end
(`-1` is the last cell along its axis, `-n-1` traps), and the builtin
arrays, buffers and slices keep trapping on a negative index as they do
today.

**The typed path.** The typed index path is a function: `tryGet` answers
`Option[T]` over the handle's element type and `getOr(i, fallback)` answers
the element — both per axis count by the ordinary overload rules, neither
allocating an index array. Every other
shape-dependent operation of the dense array answers a typed `NdError`
(section 15); the bracket's refusal classes are the trap's.

**Arity.** For a handle whose rank is compile-time, the overload set names
every arity and a list of an arity the rank does not take is refused at
compile time. A list with fewer components than the rank answers a view of
the remaining axes (`a[0]` over a rank-2 handle answers its row 0 as a
view) — the row case and the view law of section 7 are the same decision.
For the erased handle, whose rank is a runtime value, a list whose arity
disagrees with the runtime rank raises the unsupported-shape trap (section
14) at the bracket, with the arity and the rank as the record's operands.

**Testable form.** A pin proves the list form builds no index array and no
tuple at any arity and that a compound form reads once and writes once; a
test holds each out-of-range record's operands (index, axis length,
axis-and-rank word) and the rendered rank/axis/index/length; a test holds
the dense array's negative-from-the-far-end law and the builtin
negative-trap law beside it; a test holds the fewer-components-than-rank
view and the erased handle's runtime-arity trap.

## 2 The range law

One spelling, `..` (end exclusive) and `..=` (end inclusive), names one
value. `Range` is an inline value struct of four `i32` words — `start`,
`end`, `step` and `flags` — `sizeOf(Range) == 16`, no allocation, riding
every value placement a `value struct` rides. The open forms `..b`, `a..`,
`..` and `..=b` are range values whose unset endpoint is encoded in
`flags`: bit 0 says the start is set, bit 1 says the end is set; an unset
endpoint's word is ignored and reads as 0. A range literal whose endpoints
are both written carries both bits. The step is 1 as written; `r.step(n)`
answers the same range with step `n`, and `r.rev()` the reversed range.

**The edge laws.**

- **Unset endpoints.** In a bracket over a sized collection, an unset
  endpoint resolves to `0` (start) or the collection's length (end) before
  any walk. Outside a sized context, a range with an unset endpoint has no
  iteration and no length: the literal spellings (`for x in a..`,
  `(a..).len()`) are refused at compile time naming the law, and a computed
  range whose flag says an endpoint is unset raises the invariant trap at
  the iteration or the `len()` call.
- **Step zero.** A step of zero is refused: a literal `step(0)` at compile
  time naming the law, a computed zero by the invariant trap at the walk.
  The same two voices refuse a step of `i32`'s minimum, whose negation
  would overflow the reversed walk.
- **Negative step.** A range with step `s < 0` visits exactly the indices
  its positive twin `step(-s)` visits, in descending order: the first index
  is the positive walk's last, each next one `|s|` smaller, down to the
  positive walk's first. Unset endpoints resolve in the sized context
  first, then the walk runs. `r.rev()` is `r.step(-1)` on a step-1 range
  and the reversal of whatever step the range carries otherwise; applying
  `rev()` twice answers the original walk.
- **Endpoint overflow.** An endpoint beyond the indexed dimension is the
  index law's trap (section 1) in a bracket, naming the endpoint and the
  length. The iterator computes the next value only when the range's
  comparison says the walk continues, so no in-range iteration ever
  computes past the end or overflows: `for i in 0..=2147483647` iterates to
  the last value and stops.
- **Inclusive with a step.** An inclusive range with step `s` visits
  `start + k·s` for every `k` with `start + k·s <= end`; the end itself is
  visited exactly when `s` divides `end - start` (`(0..=6).step(2)` visits
  0, 2, 4, 6; `(0..=5).step(2)` visits 0, 2, 4).
- **`len()`.** `len()` answers the visit count: for a set exclusive span
  `max(0, ceil((end - start) / step))`, for an inclusive span
  `max(0, floor((end - start) / step) + 1)`, and a reversed or negatively
  stepped range answers its positive twin's count. An unset endpoint takes
  the unset-endpoint law above.
- **Precedence.** `..` and `..=` bind looser than every operator in the
  statements reference's table, tighter than assignment: each endpoint is
  parsed at the loosest operator level, so `0..n - 1` is `0..(n - 1)` and
  `a == b..c == d` parses as `(a == b)..(c == d)` (a type error at the
  check, never a different grouping).
- **Slice position.** `xs[a..b]` over an array, a buffer or a slice keeps
  the borrowing-slice meaning and gains the open ends as the sugar for `0`
  and the collection's length; `..=` is refused there — a slice's end is
  exclusive. A stepped or inclusive range as a slice of a builtin array,
  fixed array, buffer or slice refuses, naming the collection method or the
  dense-array bracket that serves; on a type with `impl Index`, a bracket
  component that is a range value resolves through the overloads of
  section 1 and answers what the overload declares (for the dense array, a
  view — stepped, reversed and inclusive included, each O(1) in cells).
- **`for`.** `for x in r` accepts a range value as its iterable; a range
  pattern keeps its meaning. A computed range with an unset endpoint takes
  the unset-endpoint law.

**Testable form.** A pin proves `sizeOf(Range) == 16` and that a range
value allocates nothing; programs under the syntax index run every edge law
above with its refusal or its answer; a pin shows an open-ended slice of an
array allocates nothing and a range component through an `impl Index`
allocates nothing beyond what the overload itself allocates.

## 3 The operator law

Each predefined binary operator trait gains an associated type `Rhs`,
bound to `Self` by an impl that does not name it; coherence is keyed by
trait, implementing type head and `Rhs` binding, so two impls of one trait
for one type are legal when their `Rhs` bindings differ and refuse when
they coincide. A scalar-Rhs impl spells the binding in the trait's
type-argument list (`impl[T: Dtype] Mul[f64] for NdArray[T]`); the
unlisted form binds `Rhs` to `Self`. The left operand's law stays: an
operator trait is never implemented for a primitive, and `dyn` stays out of
the operator traits.

**Operators on the dense array.** The array–array and array–scalar `+ - *
/ %`, unary `-` and the compound forms are infallible after validation and
trap on a shape mismatch broadcasting cannot resolve. **Broadcasting** is
the law every operand pair obeys: two shapes broadcast when, aligned from
the trailing axis, each axis pair is equal or one of the two is 1, the
shorter shape's missing leading axes act as 1, and a zero-sized axis
broadcasts only with 1 or 0; the result's axis is the larger of the pair,
and a rank-0 handle broadcasts with everything. The scalar operand rides
`Rhs`: the scalar's type is the row's **compute type** (section 10) — the
plain rows' own element, `i32` for the narrow integer rows, `f32` for the
16-bit and 8-bit float rows, the complex value struct for the complex rows
— and the operator computes in the compute type and stores by the row's
store law. Every operator validates every operand shape and computes the
broadcast plan before its first write, so a trapping expression never
leaves a half-written result; the trap record names both shapes and the
operator's site (section 14). The compound form writes through the left
operand (a `let mut` root, the one mutability law) and requires the
resolved impl to answer the left operand's type. A result allocates its
cells and its handle, and nothing else.

**The typed path.** The function family beside the operators — `add`,
`sub`, `mul`, `div`, `rem`, each with its scalar overload and its `*Into`
twin writing a preallocated output — answers `Result[NdArray[T], NdError]`
and is the path a caller can validate ahead of the call. Nothing copies
behind an `*Into` name.

**Comparisons.** `Eq` and `Cmp` keep their law — both operands one type,
`bool` and `i32` answers — so `==` on handles is the equality law of
section 6 and `<` refuses on handles. A comparison answers a mask only
through a function: the dense array's masks are the unit-level functions
`eq`, `lt`, `le`, `gt` and `ge`, each answering `NdArray[bool]`, each with
the scalar overload beside the array one, each computing in the compute
type and comparing there. They are free functions of the dense array's unit
because the type already carries `Eq`'s `eq` — a mask function of the same
name on the type would collide with the trait method the `==` law rides.

**Testable form.** Programs compile and run the array–scalar and
array–array operators through two `Rhs` bindings, the compound forms
through each, and the refusal of two impls with the same `Rhs`; a pin shows
an operator chain allocates exactly one result per binary operator and
nothing per element; tests hold the broadcasting table (equal axes, 1
against n, missing leading axes, zero-sized axes, rank 0) and the
validate-before-write law (a planted trap after a partial write is a
failure); tests hold the mask functions' answers and the `==`/`<` split.

## 4 Aliasing, overlap, callbacks, and zero strides

**The alias law: write-through.** A write through any handle over a buffer
is visible through every other handle over it. Copy-on-write is not
offered. Aliasing is never absent — two handles, or a handle and a slice,
may name one buffer — and neither the library nor the compiler assumes
otherwise.

**The overlap law.** Two operands of one operation that hold the same
buffer are legal when the operation is the same-index elementwise form
(defined cell by cell). For every other form — different strides, a
reduction into an operand, a transposed view serving an output — the
library copies the read side first, and the copy is observed by the
operation's allocation count. Operands over different heap buffers never
overlap: a heap buffer belongs to one storage object. Shared spans of one
arena are the exception, under the intersecting-spans law of section 24.

**The callback law.** No library path resizes, moves or frees the buffer of
a live handle (the buffer law), so a closure an operation runs cannot
invalidate the operation's windows. An operation that runs a caller's
closure validates its windows before its loop and, after every return from
the closure and before the next unchecked access, re-reads the buffer's
data address and length anyway — the kernel's own defense, one comparison —
and a mismatch raises the buffer-changed trap (section 14) naming the
operation by its site. A named kernel runs no caller code between
validating its windows and walking them unchecked.

**The zero-stride law.** A view with a zero stride (a broadcast view) is
readable, and its single cell is writable through one element assignment.
An operation that would write many cells through a zero stride — an
elementwise write, a reduction into it, a slice assignment, a compound
form — answers `NdError.ZeroStrideWrite` in its function form and raises
the invariant trap in its operator form, because its result would depend on
the order of the writes; a constant `fill` is the one bulk write allowed,
since every repeated cell receives the same value.

**The compiler's facts.** No pass assumes that two parameters, two handles
or a handle and a slice name different storage; there is no `noalias`. A
pass may use exactly these facts, computed once over the structured-SSA
substrate behind one query interface every pass reads: the **callee
summary** — this function writes nothing through this parameter, proved
from its body and the bodies it calls, an unknown callback counting as a
write; the **call-free region** — no call and no store through a
possibly-aliasing reference intervenes between two loads; and the
**contiguity fact** — this access walks contiguous cells — as the third
fact of the same kind on the same interface. For 0.1.0 the bounds passes
need no view-shaped reasoning: the kernels walk borrowing slice windows the
range analysis already proves, and any residue a view-shaped loop leaves is
a census gap under the performance system's mapping, never a new
shape-matching recognizer.

**Testable form.** Write-through tests pin the alias law, including
in-place reversal, broadcast stride zero and negative-stride corners; the
overlap law is tested (same-buffer elementwise exact; same-buffer other
forms copy, observed by allocation count; different buffers never copy);
the zero-stride law is tested (a read and a one-element write through a
broadcast view are defined; every bulk write through one answers
`ZeroStrideWrite` in its function form and the invariant trap in its
operator form; a constant fill is allowed); the callback law is tested by a
planted mismatch that raises the buffer-changed trap; mutation tests with a
planted wrong fact prove no pass miscompiles.

## 5 The buffer law and its two copies

**Ownership.** A handle's buffer is owned by the handles over it and by
nothing else. The library allocates it, never resizes or moves it, and no
door hands the buffer object outside: construction from an array or a byte
buffer copies once (`from`, `fromBytes`) and so does export (`toBytes`),
so no alias outside the handles can grow, free or move it. A handle indexes
through the buffer object. Those two copies are the price of the laws that
make borrowing windows and pinned host views valid for as long as their
root lives, with nothing to check.

**Identity.** The owning buffer carries a serial: the allocator's
allocation count read once at construction (`std`'s memory-statistics
counter, monotone within a run, never repeated by a later allocation).
`sameBuffer` compares serials; two shared spans compare base, offset and
length. The serial exists for identity only — it is not a handle, not a
capability, and no surface reads it besides `sameBuffer`.

**Bytes in and out.** `fromBytes` and `toBytes` copy once each: a buffer's
bytes cross between a handle and the rest of rho by one copy, and cross the
host boundary without one only as a view. A buffer is still bytes at every
host boundary and in every file, whatever its dtype. For a byte-stored row
`from` takes the element type's word-wide array and packs it, and `toArray`
unpacks.

**`Weak`.** `Weak` is never part of the storage model. A handle keeps its
buffer alive by its own strong reference, and that is the whole ownership
story: a view needs no weak link for liveness and no origin link for
safety, and none is offered (a `base`/origin link is on the not-promised
list). Where the library keeps a memo keyed by a buffer's identity, the
key is guarded by a `Weak` so that a dead buffer's identity cannot be
mistaken for a live one, and the guard is tested by the upgrade-after-drop
law.

**Threading.** A heap object never crosses a thread: a handle, its buffer
and every alias of it live in one thread's heap and no other thread can
reach them. Cross-thread numeric data is the shared arena's, under section
24.

**Testable form.** The buffer law is pinned by address: across the whole
operation matrix no operation changes the data address or the length of a
live handle's buffer, and `from`, `fromBytes` and `toBytes` each copy
exactly once (allocation count); a `Weak`-guarded memo drops its entry
when the buffer dies while the handle it was keyed from stays valid;
handles survive as struct fields, container elements, closure captures and
return values across modules with no RC leak, double-free or dangling
buffer in the allocation and balance checks.

## 6 Equality and the named predicates

`==` on handles is a hand-written `impl Eq` bounded by the cell protocol:
equal rank and shape first, then every cell equal by the element's own
`==` (a NaN never equals, itself included — the IEEE law). Offsets and
strides take no part, and no private field of the handle or its storage
does — a pinned and an unpinned handle over equal cells are equal. The
comparison walks the cells and is documented as O(cells). No ordering is
written for a handle, so `<` refuses as it does for every unordered type.

Two named functions sit beside the operator: `sameBuffer(a, b)` answers
whether the two handles read and write the same buffer — equal serials
over the owning case, equal base, offset and length over the shared case —
and never walks cells; `allClose(a, b, rtol, atol)` answers whether the
broadcast pair's every cell pair satisfies `|x - y| <= atol + rtol·|y|`,
with the defaults `rtol = 1e-5` and `atol = 1e-8` (defaults are surface:
changing one later changes answers), NaN handling by the IEEE law — a NaN
pair answers false, there is no equal-NaN parameter.

**Testable form.** Equal cells with different offsets and strides are
equal; a NaN-bearing handle equals nothing, itself included; a pinned and
an unpinned handle over equal cells are equal; `<` on handles is refused;
`sameBuffer` is true for two views of one buffer with different shapes and
false for two equal buffers from separate constructions; `allClose`'s
defaults and NaN law are pinned.

## 7 Views and copies by name

A view name returns a view and a copy name copies; nothing copies behind a
view name. The published names, each one law:

| Name | Answers | Law |
| --- | --- | --- |
| `row(i)` | view | one row as a rank-(rank−1) view sharing the buffer; a bad `i` answers the typed error |
| `col(j)` | view | one column as a view with stride `shape[0]` on its one axis; a bad `j` answers the typed error |
| `transpose()` | view | all axes reversed, O(1), never copies |
| `permuteAxes(axes)` | view | the axes permuted as given (a permutation of `0..rank`); anything else answers the typed error |
| `swapAxes(i, j)` | view | two axes exchanged; a bad axis answers the typed error |
| `broadcastTo(shape)` | view | zero strides where the shape stretches; a shape the broadcasting law of section 3 cannot resolve answers the typed error |
| `squeeze()` | view | all size-1 axes removed, O(1) |
| `expandDims(axis)` | view | one size-1 axis inserted; a bad axis answers the typed error |
| `window(start, size)` | view | the sub-shape at `start`; an out-of-range start or size answers the typed error |
| `reshape(shape)` | view | a view when the handle is contiguous, otherwise the typed error `NotContiguous` naming `reshapeCopy`; the new shape's cell count must equal the old's |
| `reshapeCopy(shape)` | copy | a fresh contiguous array of the new shape, cells copied in row-major order, from any input view |
| `ravel()` | view | the whole handle as a rank-1 view; non-contiguous answers `NotContiguous` naming `flatten` |
| `flatten()` | copy | a fresh contiguous rank-1 array, always copies |
| `copy()` | copy | an independent array of the same shape (the clone law's named form) |
| `flip(axis)` | view | that axis's stride negated; a bad axis answers the typed error |
| `roll(shift, axis)` | copy | cells shifted with wraparound; always copies |
| `tile(reps)` | copy | the whole array repeated per axis; always copies |
| `repeat(n)` | copy | each element repeated `n` times; always copies |
| `concat(list, axis)` | copy | a fresh array along an existing axis; the other dims must match or the typed error |
| `stack(list, axis)` | copy | a fresh array with one new axis; the shapes must match exactly or the typed error |
| `split(at, axis)` | view | the views between the cuts, sharing the buffer |
| `arraySplit(at, axis)` | view | as `split`, with unequal parts of near-equal size |
| `astype(row)` | copy | a fresh array of the target row through the conversion kernels; always copies |
| `toArray()` / `toBytes()` | copy | the cells as the element array / as bytes, one copy each |

View creation is O(1) in cells: no cell buffer is allocated or copied, and
the allocation law of section 9 bounds what a view allocates. The bracket
forms of sections 1 and 2 answer views and follow the same law.

**Testable form.** The allocation pin of section 9 runs over this table's
view names; a test holds that every copy name allocates fresh cells and
every view name shares the buffer (write through the view, read through
the root, and back); the typed errors of the failing names are pinned
one per name.

## 8 The borrowing accessors and the pin door

Beside the owning views the handle answers borrowing windows under the
slice scope law: `asSlice()` (the whole contiguous buffer), `rowSlice(i)`
(one contiguous row) and `windowSlice(start, len)` answer a `Slice[T]` and
allocate nothing — the door for a loop that hands rows to kernels.
`asSlice` and `rowSlice` require contiguity and answer
`NdError.NotContiguous` otherwise, never a silent copy. They are airtight
because of the buffer law: the window's root binding keeps the buffer
alive, and nothing outside the handles can change the buffer's address or
length while the window lives. They are offered over a heap buffer only;
over a shared handle each answers the typed error, because workers may
write the span under section 24's law and the threads arms are its door.
The slice scope law's one-root-view rule applies as it does today: one
accessor call on a binding in a straight-line scope, and a loop body is a
scope per iteration.

**The pin door.** `pin()` answers the host's long-lived view over the
handle's buffer, for a host that must hold the bytes across calls; the
host owns the handle until the paired `release(view)`. Nothing can resize,
move or free that buffer (the buffer law), so the view is valid for as
long as the host holds the handle, in a module whose linear memory cannot
detach it. The build that cannot detach is named by the cfg law: the `cfg`
vocabulary extends to the build's memory flags, and the door's two arms
are written `#[cfg(fixed-memory)]` and `#[cfg(not(fixed-memory))]` — the
shared-memory build is the other detached-proof build (its growth hands
out a new buffer object and leaves every existing view live at its
length). In a plain growing-memory build `pin()` answers
`NdError.NotPinnable`, naming the build flag; over a shared handle it
answers the same error naming the shared-span law, because the host
reaches a shared span directly (section 24). `pin()` copies nothing.

**Testable form.** Each accessor allocates nothing (allocation pin) and
hands a kernel the right cells; a window taken before an operation is
valid after it; a loop calling one accessor per iteration compiles and
runs; a second call on one binding in one straight-line scope is refused
under the slice law; over a shared handle each answers the typed error.
`pin()` is tested: a pinned view stays valid across calls and across
allocation churn, `pin()` copies nothing, and in a detaching build and
over a shared handle it answers `NotPinnable`.

## 9 The storage type and the handle

**The storage type.** `NdStorage[T]` is the library storage type with
exactly two cases, both published surface from the start:

- `NdStorage.Owning(buf: NdBuffer[T])` — the owning heap buffer. A
  `NdBuffer[T]` is a reference-counted object carrying the cells (a cell
  array of `T`'s store type), the allocation serial of section 5, and
  nothing else.
- `NdStorage.Shared(span: NdSpan)` — the non-owning span of the shared
  memory. A `NdSpan` carries the arena, the span's base address and byte
  length, and the hand-out count it was handed at (section 24).

The owning case lands first; the shared case arrives as an
implementation, not as a surface change. Both cases
are 0.1.0's surface. The byte-stored rows hold their cells as bytes in
either case.

**The handle.** `NdArray[T: Cell]` — the handle of `@rho-libs/ndarray`'s
`array.rho` unit — is a struct with exactly these fields:

```
struct NdArray[T: Cell] {
  storage:       NdStorage[T],
  offset:        i32,          // in elements, from the buffer's first cell
  rank:          i32,
  shapeInline:   [i32; 8],
  stridesInline: [i32; 8],     // in elements; zero means broadcast
}
```

No field of the handle is documented surface: the buffer is reached
through methods, the mutability is the binding's (`let` reads, `let mut`
writes), and a read-only parameter is `v: NdArray[T]` where a writable one
is `mut v: NdArray[T]`.

**The inline-metadata rank is 8.** Shape and strides are inline in the
handle for rank 8 and below — the two `[i32; 8]` fields and the rank — so
a view costs one allocation, the handle, and nothing else, at any rank up
to 8. **The rank cap is surface-wide**: a construction whose rank exceeds
8 answers `BadShape` naming the rank and the cap, and the container's
reader refuses a record of rank above 8 the same way — no rank-9 buffer
exists to view or to store, so the storage slot carries no metadata case
at all. No metadata object is ever
allocated by view creation: the pin is "exactly one object — the handle —
at every view creation of rank 8 and below, and no cell buffer at any
rank". Uniqueness of a buffer's owner is not statically knowable in a
reference-counted language and is not required.

**Clone.** `x.clone()` on a handle answers an independent copy of the same
shape — the viewed cells materialized in row-major order, a fresh buffer
(never "the buffer"): the language's clone law, unchanged, written as one
user `impl Clone` bounded by the cell protocol.

**Testable form.** The storage type's two cases compile and the shared
case refuses with the typed error outside a threads build; the allocation
pin proves slice, row, column, transpose, reverse, broadcast, squeeze and
window view creation copies zero cells and allocates exactly one object up
to rank 8 and no metadata at any rank; parent and view share one buffer;
dropping the parent leaves the view readable and leak-free; dropping every
view frees the buffer; a construction of rank 9 answers `BadShape` naming
the rank and the cap, and the container's reader refuses a rank-9 record
the same way.

## 10 The dtype table

Storage is bytes for what the machine does not compute in; every row but
the mask row is a `Dtype` impl naming its storage, its compute type and
its lane family. The tags are the single encoding the erased handle, the
protocol's const and the tensor container share; a tag's byte count is the
width of one stored cell.

| Tag | Row | Parameter | Storage | Store type (`Cell.Store`) | Cell bytes | Compute | Lanes | Accumulator |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | `f64` | `f64` | own cells | `f64` | 8 | `f64` | `F64x2` | `f64` |
| 1 | `f32` | `f32` | own cells | `f32` | 4 | `f32` | `F32x4` | `f32` |
| 2 | `f16` | `f16` | packed cells | `f16` | 2 | `f32` | `F32x4` (window forms convert) | `f32` |
| 3 | `bf16` | `bf16` | packed cells | `bf16` | 2 | `f32` | `F32x4` (window forms convert) | `f32` |
| 4 | `f8e4m3` | marker `f8e4m3` | bytes | `byte` | 1 | `f32` | `F32x4` (decode/encode kernels) | `f32` |
| 5 | `f8e5m2` | marker `f8e5m2` | bytes | `byte` | 1 | `f32` | `F32x4` (decode/encode kernels) | `f32` |
| 6 | `i64` | `i64` | own cells | `i64` | 8 | `i64` | `I64x2` | `i64` (wraps) |
| 7 | `i32` | `i32` | own cells | `i32` | 4 | `i32` | `I32x4` | `i64` |
| 8 | `i16` | `i16` | bytes | `byte` | 2 | `i32` | `I16x8` widened to `I32x4` | `i64` (reductions), `i32` (dot) |
| 9 | `i8` | `i8` | bytes | `byte` | 1 | `i32` | `I8x16` widened to `I32x4` | `i32` (dot), `i64` (reductions) |
| 10 | `u64` | `u64` | own cells | `u64` | 8 | `u64` | rides `I64x2` | `u64` (wraps) |
| 11 | `u32` | `u32` | own cells | `u32` | 4 | `u32` | rides `I32x4` with the unsigned lane operations | `i64` |
| 12 | `u16` | `u16` | bytes | `byte` | 2 | `i32` | `I16x8` widened to `I32x4` | `i64` (reductions), `i32` (dot) |
| 13 | `byte` | `byte` | own cells | `byte` | 1 | `i32` | `I8x16` widened to `I32x4` | `i32` (dot), `i64` (reductions) |
| 14 | `complex128` | `complex128` | interleaved value struct | `complex128` | 16 | `complex128` | one element per `F64x2` | `complex128` |
| 15 | `complex64` | `complex64` | interleaved value struct | `complex64` | 8 | `complex64` | two elements per `F32x4` | `complex64` |
| 16 | `bool` (the mask row) | `bool` | bytes | `byte` | 1 | — (no compute type; a `Cell` row, not a `Dtype` row) | `I8x16` windows of the bytes | — |

**Row laws.**

- **The unsigned compute rows.** `u32` rides `I32x4` with the unsigned
  lane operations for ordering and min/max (implemented per row beside the
  protocol, through the folded tag dispatch of section 11); division and
  remainder are named `Scalar` rows in the contract table — wasm has no
  lane division. `u64` rides `I64x2`, where wasm has no multiply, min/max
  or comparison: add, subtract and the loads are lane operations, and
  multiply, the min/max pair and the comparisons are named `Scalar` rows
  in the contract table, each an emulated lane sequence where measurement
  prefers one — judged by floor, never by kind.
- **The narrow integer rows.** `i8`, `byte`, `i16` and `u16` store bytes
  (typed scalar loads and stores at a byte offset, little-endian), compute
  in `i32`, and widen through the `I8x16`/`I16x8` windows. The dtype
  parameter is the scalar type and its store type is the byte. The narrow
  scalars themselves are complete as scalars and are not `Numeric` types —
  their compute type is `i32` — and no packed `Array[i8]`, `Array[i16]` or
  `Array[u16]` joins the language: the numeric stack stores those rows as
  bytes, and the word-wide arrays keep their layout unused by it.
- **The stored-only float rows.** `f16` and `bf16` keep their standing
  storage-only scalar types as packed cells and compute in `f32`;
  `f8e4m3` and `f8e5m2` are library marker types with no scalar type —
  phantom-typed parameters whose store type is the byte, decoded and
  encoded by the conversion kernels of the conversions unit. No 8-bit
  float scalar type joins the language.
- **The complex rows.** `complex64` and `complex128` are value structs of
  two floats in `std/complex` — storage the interleaved struct — with an
  explicit lane mapping of two elements per `F32x4` and one per `F64x2`;
  the lane methods are written through the lane shuffle operations, so the
  rows carry window forms like every other (the window width in elements
  is 2 and 1). The complex multiply and multiply-accumulate are dedicated
  kernels with the four-product form, bit-identical in the scalar and lane
  arms.
- **The mask row.** `bool` is a `Cell` row and not a `Dtype` row: a mask
  has no compute type. A mask is `NdArray[bool]`; its cells are bytes (0
  or 1), one per cell, and the kernels that produce it (the comparisons of
  section 3) and consume it (selection and counting) run over `I8x16`
  windows of those bytes. The scalar `load` answers the byte's
  non-zero-ness and the scalar `store` writes 1 for true and 0 for false.
  `Array[bool]` keeps its word-wide layout and the numeric stack does not
  use it for storage; a mask crosses the host boundary and a file as its
  bytes, and the container's reader treats any nonzero byte as true. The
  mask row carries tag 16 in the same encoding — a file may hold a mask
  tensor, and the numeric operations refuse over it by the missing
  compute-type bound, named.
- **Wrap and saturate.** Elementwise integer arithmetic wraps by the
  language's law; saturation is a named kernel, never the operator. The
  store window truncates to the cell width (the wrapping narrow) for the
  integer rows and applies the row's float rounding law for the float
  rows; the saturating narrowing is the kernels' named
  widening-and-narrowing family.
- **Accumulators.** The column above is the law per row, with the bound
  each width is exact for carried in the operation's contract row and
  tested at its edge: an `i8`/`byte`/`i16`/`u16` dot product accumulates
  in `i32` (exact while the running bound holds; the tests pin the
  overflow edges of the wider reduction chains: a `u16` sum overflows an
  `i32` chain at 32,769 elements of 65,535 and an `i16` chain at 65,539
  elements of 32,767 — both reductions therefore accumulate in `i64`);
  every integer sum and every `u32`/`i32` reduction accumulates in `i64`;
  `i64`/`u64` wrap by the language's law; every float accumulates in its
  own width unless the operation names a wider one (a wider arm is a
  separately named kernel, never a silent promotion). The narrow rows'
  dot width is the operation's contract, not a second accumulator: `Acc`
  serves the reductions on the compute type, and a dot kernel's narrower
  `i32` chain is its own declared contract row — no generic dot reads
  `Acc` and expects the table's dot column.
- **The host boundary.** A buffer is bytes at every host boundary. The
  unsigned rows cross as bytes — `Array[u32]` and `Array[u64]` have no
  host kind and gain none; a host reinterprets the bytes with the
  typed-array class the row names.
- **The 4-bit formats are not dense rows.** The 4-bit formats carry no tag
  and no dense-array row: `@rho-libs/kernels` owns them as packed weight
  blocks — `PackedI4` and `PackedU4`, value structs carrying the packed
  bytes, the element count, the block size and the per-block scales and
  zero points — with quantize, dequantize, unpack, pack and the int4 GEMM
  as their only operations. A quantized 4-bit tensor rides the container
  as a byte payload with the quantization record naming the block scheme
  (section 22).

**The group-element window law.** The window moves of section 11 lower
through the element itself when the element is an inline group: an
`Array`/`Slice` over an inline (unboxed, unpacked) value struct whose flat
member list is exactly two of a lane family's own element scalar admits
that family's window load/store methods beside the scalar element
families — the element's packed bytes are the window's lane words in
member order, so a load answers the element whole and a store writes it
whole, no field walk. The four wide-word families admit carriers
(`F64x2`/`I64x2` over two 8-byte members, `F32x4`/`I32x4` over two 4-byte
members); the narrow families admit none. The shape table, the checked
bound in the carrier's own element units:

| Carriers | Lane family | Element stride | One window covers | Checked bound |
| --- | --- | --- | --- | --- |
| two `f64` or two `i64` members | `F64x2` / `I64x2` | 16 bytes | one element, whole | `i + 1 <= len` |
| two `f32` or two `i32` members | `F32x4` / `I32x4` | 8 bytes | two elements, interleaved | `i + 2 <= len` |

The lowering emits the `rho_simd_load_<lanes>_<suffix>` and
`rho_simd_store_<lanes>_<suffix>` helpers, the suffix spelling the group
layout the name carries (`gdd`/`gjj` the two-8-byte-word carriers, `gff`/
`gii` the two-4-byte-word ones); each site expands in place — the bounds
check at the carrier's own width, the whole-window move behind it — and
no runtime body ships. The bounds, hoisting, strength-reduction, facts
and RC passes read the window's width from the suffix, the same table the
scalar families' helpers key; the `*Unchecked` spellings skip the check
and nothing else, and the ordinary range analysis elides the check where
a loop proves the whole window in range — the scalar families' exact
element law, carried over. What stays refused is every element shape the
admission rule misses — a mixed-member, a three-member, a packed and a
heap struct — under the window methods' own E0231 voice: a scalar
mismatch keeps the carrier message alone, a group-typed receiver names
the group law it missed; the scalar element families, the half-storage
carriers and the byte view keep their own laws unchanged (the diagnostics
registry's traits-and-methods family holds the code; the compiler suite's
group-element pins hold the voices). The complex rows are the published
carriers — `complex128` rides an `F64x2` window whole, `complex64` an
`F32x4` window as a pair, the integer twins identically under their own
two-member structs — and the protocol's
`loadVec`/`storeVec`/`loadWindow`/`storeWindow` members compile through
this law at those rows, so a generic body bounded by the protocol
inherits the windows. An elementwise walk over a carrier moves the same
bytes its copy moves, so the complex rows' elementwise kernels classify
memory-bound by floor 2's memory-bound half, the copy of the same bytes
their baseline, as the vector families' elementwise rows are.

**Testable form.** A pin per row holds the cell byte width and the total
occupied bytes (a byte-stored row of n elements occupies n times its width
in bytes within the allocator's rounding; a mask of n cells, n bytes); a
generic user function over `[T: Dtype]` compiles and runs for every
compute row and the structural functions for the mask row; the mask row's
cells are pinned at one byte each and its kernels agree with the scalar
reference; the complex rows instantiate the generic window forms through
their mapping; the group-element window pins hold the admitted carriers'
answers, the carrier-width bounds and the refusals; the accumulator edges
above are pinned at their overflow boundaries; the tags are pinned by the
golden round trip of section 22.

## 11 The protocol traits and their names

The five protocol traits live in `@rho-libs/kernels`' `protocol.rho` unit
beside their impls for the primitives; the marker types and the 4-bit
block types live in the same package's `markers.rho`. The orphan rule
holds unchanged: a user type's `impl Cell for T` is written in the user's
own module, and every member takes no receiver, called through the type
parameter (`T.zero()`, `T.load(buffer, i)`) — not callable on a concrete
type, and a static path through a projection (`T.C.fromBits(...)`) stays
refused.

**`Cell`** — the cell protocol, one impl per storable row, `bool`
included, with `Eq` as a supertrait:

```
trait Cell: Eq {
  type Store;
  const WIDTH: i32;   // the cell width in bytes
  const TAG: i32;     // the row's tag, section 10's encoding
  fn load(buf: Array[Self.Store], i: i32) -> Self;
  fn store(buf: Array[Self.Store], i: i32, v: Self);
}
```

A user type becomes a dense-array element type by its own `impl Cell for
T`, which gives it the structural surface and no numeric one. The tag
dispatch is a compiler law: an associated const of a bounded parameter
reads in expression position (`T.TAG`), and a match whose scrutinee folds
to a literal selects one arm at check/lowering time — one arm survives per
instantiation, and the IR pin shows no branch on the tag remains in a
monomorphized kernel. The kernel that selects its cell code by `T`'s tag
therefore carries no per-element dispatch after monomorphization.

**`Numeric`** — the arithmetic protocol, a supertrait union of `Add`,
`Sub`, `Mul`, `Div` and `Neg`, one impl per compute type (`f64`, `f32`,
`i32`, `i64`, `u32`, `u64`, `complex64`, `complex128`). A generic body
bounded by `Numeric` writes `+ - * /` and unary `-` directly on `Self`
through the supertraits; the lane arithmetic is the `Vec` family's own
operators on projection-typed values (each family carries the wasm
operations it has — the float families `+ - * /`, the wide integer
families `+ - *`, the lane-blind bitwise — and a generic body using an
operation a row's family lacks is refused at that instantiation, the
checker's per-instantiation law). The members:

```
trait Numeric: Add, Sub, Mul, Div, Neg {
  type Acc;                          // the accumulator, per the dtype table
  fn widen(x: Self) -> Self.Acc;
  fn truncate(x: Self.Acc) -> Self;
  type Real;                         // the component type
  fn fromReal(x: Self.Real) -> Self;
  type Vec;                          // the lane family
  const LANES: i32;                  // the window width in elements
  fn zero() -> Self;
  fn one() -> Self;
  fn splat(x: Self) -> Self.Vec;
  fn loadVec(a: Array[Self], i: i32) -> Self.Vec;
  fn storeVec(a: Array[Self], i: i32, v: Self.Vec);
  fn sumVec(v: Self.Vec) -> Self;    // the horizontal sum, section 19's order
}
```

The associated type and the trait that share the spelling — `type Real`
beside the trait `Real` — do so deliberately: a projection is always
receiver-dot-qualified (`T.Real`) and the trait only in bounds and impl
heads, so no position reads one as the other; both names are publication-
frozen. On a plain row `loadVec`/`storeVec` and the window forms of
`Dtype` compute the same bytes, and a pin holds the coincidence bit for
bit.

**`Real`** — `Numeric` with `Cmp` as a further supertrait, implemented by
the real compute types only (`f64`, `f32`, `i32`, `i64`, `u32`, `u64`);
the complex types implement `Numeric` and nothing ordered:

```
trait Real: Numeric, Cmp {
  fn minimum(a: Self, b: Self) -> Self;   // the NaN law: float rows propagate NaN, integer rows order
  fn maximum(a: Self, b: Self) -> Self;
  fn absolute(x: Self) -> Self;
  fn toF64(x: Self) -> f64;
  fn fromF64(x: f64) -> Self;             // integer rows: the cast law (truncate, saturate, NaN to 0); f32: round to nearest, ties to even
}
```

No protocol member is named `abs`, `min`, `max` or `sqrt` — those stay the
primitives' own; the ordering role's member is `absolute`, and the
primitives' builtin `abs` remains the concrete spelling beside it. The
conversions pair with the cast table: `toF64` is exact from `f32` and from
the integers within range, and `fromF64` narrows by each row's stated law.

**`Integer`** — `Real` with `Rem` and the bitwise and shift traits
(`BitAnd`, `BitOr`, `BitXor`, `Shl`, `Shr`) as further supertraits,
implemented by the four integer compute types only (`i32`, `i64`, `u32`,
`u64`); the narrow scalars are not `Numeric` types and implement none of
the protocol:

```
trait Integer: Real, Rem, BitAnd, BitOr, BitXor, Shl, Shr {
  fn divChecked(a: Self, b: Self) -> Result[Self, DivErr];
  fn remChecked(a: Self, b: Self) -> Result[Self, DivErr];
  fn addSaturating(a: Self, b: Self) -> Self;   // default bodies clamping through the row's cast-law bounds
  fn subSaturating(a: Self, b: Self) -> Self;
  fn mulSaturating(a: Self, b: Self) -> Self;
  fn saturatingFromF64(x: f64) -> Self;
}
```

`DivErr` is the protocol's own error enum with the single member `DivZero`
at publication (the zero divisor; members append). The checked and
saturating families are written against the trait, never per width;
`std/checked`'s trait family carries the receiver spellings
(`saturatingAdd(self, other)` on the widths it impls) and the protocol's
defaults keep the generic receiverless face under the operation-first
names — disjoint member names per the name law below.

**`Dtype`** — the storage-and-compute protocol, `Cell` with the compute
type and the window forms, one impl per row of the table:

```
trait Dtype: Cell {
  type Compute: Numeric;
  fn loadWindow(w: Slice[Self.Store], i: i32) -> Self.Compute.Vec;   // LANES cells, widened per the row
  fn storeWindow(w: Slice[Self.Store], i: i32, v: Self.Compute.Vec); // narrowed by the row's store law
}
```

The window members lower per the row's carrier: the plain rows ride the
scalar element families' windows, and the complex rows' `Store` is the
inline group itself, so their `loadVec`/`storeVec`/`loadWindow`/
`storeWindow` members compile through the group-element window law of
section 10 — a generic body bounded by the protocol inherits the group
windows at those rows, and the protocol carries no per-row window kernel
beside the law.

**The name law.** The member names are disjoint among the user traits one
type implements — the checker's refusal of two user traits declaring one
method for one type holds unchanged, and every compute type carries `Cell`,
`Numeric` and `Dtype` impls (and `Real`/`Integer` where its row qualifies),
so the test runs across the whole protocol — and beside no operator trait's
or builtin's method name. The check, name by name, against the tree:

- The operator traits' thirteen method names — `add`, `sub`, `mul`, `div`,
  `rem`, `neg`, `bitand`, `bitor`, `bxor`, `shl`, `shr`, `eq`, `cmp` —
  match none of: `load`, `store`, `zero`, `one`, `widen`, `truncate`,
  `fromReal`, `splat`, `loadVec`, `storeVec`, `sumVec`, `loadWindow`,
  `storeWindow`, `minimum`, `maximum`, `absolute`, `toF64`, `fromF64`,
  `divChecked`, `remChecked`, `addSaturating`, `subSaturating`,
  `mulSaturating`, `saturatingFromF64`, `next`.
- The builtin method table (the reference's typed surface: the integer
  `checked_*`/`rotl`/`rotr`/`clz`/`ctz`/`popcount`/`byteswap` family, the
  float `sqrt`/`abs`/`floor`/`ceil`/`trunc`/`nearest`/`min`/`max`/
  `copysign`/`isNaN`/`isInfinite`/`isFinite`/`isNormal`/`toBits` family,
  the string, collection, `Option`/`Result`, `Weak` and `Show` families)
  matches none of them either: `truncate` is not `trunc`; `divChecked`/
  `remChecked` are the reversed shape of the `checked_div`/`checked_rem`
  the integers already own; `addSaturating`/`subSaturating`/
  `mulSaturating` keep the protocol's defaults clear of std/checked's
  receiver members `saturatingAdd`/`saturatingSub`/`saturatingMul` — the
  checked unit's traits own those names for the widths they impl, and the
  disjointness law is per type, so nothing collides (the generic
  receiverless face is the protocol's; the receiver spelling is checked's);
  `toF64` beside decimal's
  `Decimal.toF64` is a different type's member; `zero` beside std/time's
  free function and `load`/`store` beside `std/atomic`'s cell wrappers are
  likewise free functions and other types' members, not protocol
  competitors.
- `splat` is the lane families' own constructor, spelled on the family
  type (`F32x4.splat`); the protocol member is that operation's generic
  face, reached only through the type parameter, and the families keep
  their own spelling beside it — the pin per compute type holds both.
- The const names `WIDTH`, `TAG`, `LANES` collide with no builtin
  surface, and the associated types `Store`, `Acc`, `Real`, `Vec` and
  `Compute` collide with no existing declaration; `Item` already rides
  the compiler's `Index` trait and `std/iter`'s `View`, which is
  coexistence, not collision — associated types live in their trait's
  namespace, so the dense array's `Index.Item` answers the cell and
  `Iterator.Item` answers the yield, each resolved through its own trait
  bound and never ambiguous at a use.
- The trait names `Cell`, `Numeric`, `Integer`, `Real`, `Dtype` and
  `Iterator` are free: the tree's `Cell` structs are another package's
  private NFA cell and a collection package's `Cell[V]` — qualified names
  in other packages, never a trait the protocol's types implement; no
  `Numeric`, `Integer`, `Real` (as a trait), `Dtype` or `Iterator`
  declaration exists anywhere in the tree's sources, specs or tests.

The names are never renamed after publication. Every member a later
release adds lands as a default method body, and every default body is
instantiation-checked against all published impls by the generic test set
— a default that names a member an impl may lack is forbidden. There is no
specialization: per-dtype impls plus monomorphization are the
specialization, integer versus float, lane family and accumulator width
are decided by which impl was instantiated, and the coherence law is
unchanged. **Bounds never specialize**: at most one impl of one trait for
one generic type head, whatever its bounds — a bounded and an unbounded
impl of one trait for the same head overlap and refuse, as two bounded
ones do — and two inherent blocks on one type whose bounds differ may not
declare the same method name (the second refuses; blocks do not
overload). A bound an impl block adds resolves its members only where the
instance's type argument carries it; the refusal names the missing bound
and the block, and takes the diagnostics block's next free family code at
its landing (the library trap entry's closed-set refusal landed first and
took `E0317`; the missing-bound refusal takes the block's next free code
then, `E0237` as of this amendment).

**Testable form.** One generic source implements the arithmetic,
reductions and GEMM for every compute row; the IR review shows no
per-element indirect or trait dispatch and no boxing; generic and concrete
spellings produce byte-identical results; the tag-dispatch pin shows one
arm per instantiation and no tag branch in a monomorphized kernel; the
compiler-suite pins hold the language facts (a user trait implemented for
a primitive and used through a bound; the operator traits as supertraits
with the operators admitted in the bounded body; an associated type bound
to a lane family; operators on projection-typed values; the E0231 refusal;
a pin per compute type that no protocol member collides with an operator
trait method or a builtin method; a receiverless member called through a
bounded parameter); a diagnostic for a missing bound names the trait and
the candidate types; every row instantiates the generic test set.

## 12 The iterator trait

The trait is **`Iterator`**, declared in `std/iter`:

```
trait Iterator {
  type Item;
  fn next(mut self) -> Option[Self.Item];
}
```

`for` accepts any value whose type implements it: `for row in a.rows() { ... }`
lowers to the `while let` form, the loop's scope owning the iterator as a
`mut` binding and `next` taking `mut self`, so every call advances that
binding — a reference-struct iterator writes its fields through the
reference, a value-struct iterator's `mut self` writes the binding back.
The yielded value is bound fresh per iteration, and an iterator yielding
its own reference type is refused by the ordinary slice and scope laws,
never relaxed for `for`. `break`, `continue` and loop labels keep their
law. The builtin sequences keep their specialized lowering — no builtin
becomes an iterator implementation — and the zip form keeps its sequence
law and is not extended to iterators. A trait carrying associated
members — types or consts — or receiverless members refuses `dyn`, as
every associated-member trait already does: dispatch stays compile-time.
The xml reader's and the
audio blocks' existing `next` methods are the shape's precedents; a type
adopting the trait declares `next` in the impl (a trait impl's member
beside an inherent method of the same name is the trait's, and the
inherent method neither satisfies the trait nor collides with it).

The dense array's iteration surface is the iterator types `iter()` (the
flat element walk in row-major order), `rows()` (the row views in order),
`axisIter(axis)` (the views along one axis) and `windows(size)` (the
sliding windows of the given shape, stepping one cell per axis) — each
allocates nothing but its iterator value, each is driven by `for`, and a
bad axis or an oversized window answers the typed error.

**Testable form.** A hand-written iterator type (value struct and
reference struct) yields every value once in order under `for`; the
refusal of `for` over a type without the trait names it; the IR pin shows
one `next` call per iteration and no allocation the `while let` spelling
would not make; every iterator type of the dense array iterates the right
windows in order.

## 13 The erased handle

`AnyArray` is the erased handle: one buffer with a shape and a dtype tag
and no type parameter, for data whose dtype is known at run time — a
file's header, a host's message. It is built from bytes, a shape and the
tag (`fromBytes(bytes, shape, tag)` — one copy; its buffer is owned like
any handle's, with its own serial); `dtype()` answers the tag (the `i32`
value of section 10's table; the file and the wire encode each tag as one
byte); `as[T]()` answers `Result[NdArray[T], NdError]` after checking the
tag and copies nothing when it matches, and answers `TagMismatch` naming
the found and expected tags otherwise. Shape, strides, views and the
bytes in and out are available without knowing the dtype; the numeric
operations are reached through `as[T]` or refused. The bracket's runtime
arity law is section 1's. `as[T]()` is a method whose name is the cast
word: after a dot, `as` reads as an ordinary member name (the contextual
keyword law, like `ext` at item position), and the cast expression `expr
as Type` is unchanged. The handle implies no file format of its own — the
container is the only file surface, and the tags are defined once, here.

**Testable form.** The erased handle converts by its checked tag, copies
nothing on a match (allocation pin) and refuses a wrong tag naming both
tags; a mask-tagged handle reads and writes bytes and refuses the numeric
operations by name; a rank-arity disagreement at runtime raises the
unsupported-shape trap with the arity and the rank.

## 14 The error matrix

One row per failure class whose answer differs by layer, one column per
layer: the language's operator or index form; the kernel's checked form;
the dense array's function. Every cell names its answer; "trap" names the
ABI kind in parentheses. The enums' remaining variants — the shape-list,
count and capacity refusals (`RankMismatch`, `BadShape`, `SizeMismatch`,
`RaggedLiteral`, `BufferTooSmall`, `NegativeDim`, `ArenaFull`) and the
length refusals (`UnsupportedLength`) — are typed wherever they can arise
and carry no layer split, so they take no row; section 15 is the complete
list.

| Failure class | Operator / index form | Kernel checked form | Dense array function |
| --- | --- | --- | --- |
| Integer division or remainder by zero | traps (the language's law: the division fault) | `KerErr.DivZero(cell)` by pre-scan, the divisor pass before any write | `NdError.DivZero(cell)` by pre-scan; the float widths never answer it — their division is IEEE |
| Index out of range | traps (the dense-index kind, section 1's operands) | not a kernel concern — kernels take slices, never indices | `tryGet`/`getOr` (typed); every other function typed |
| Shape or broadcasting mismatch | traps (unsupported shape: the first offending axis and both lengths, validated before the first write) | `KerErr.ShapeMismatch` / `KerErr.LengthMismatch(want, got)` | `NdError.ShapeMismatch(axis, want, got)` |
| Domain failure — the NaN law, an empty axis, overflow | the language's law (IEEE NaN and infinity, integer wrap) | typed where the operation names it (`KerErr.EmptyAxis`, `KerErr.BadBlock`) | typed (`NdError.EmptyAxis`, `NdError.BadQuantile`, `NdError.BadAxis`) |
| Buffer changed under a callback | the invariant layer: the buffer-changed trap in every layer, named by its site | the buffer-changed trap (the kernel's re-validation) | the buffer-changed trap |
| Non-contiguous view name | — | — | `NdError.NotContiguous`, naming the copy twin; never a silent copy |
| Bulk write through a zero stride | traps (invariant failed: the axis and the requested cell count) | not reachable — kernels take slices | `NdError.ZeroStrideWrite` |
| Unbuildable pin | — | — | `NdError.NotPinnable`, naming the build flag or the shared-span law |
| Stale shared span | traps (invariant failed: the handle's and the arena's hand-out counts) | `KerErr.SpanStale` (the arena's own surface) | `NdError.SpanStale` (typed doors) |
| Checked division's zero divisor | — | — | `Result[_, DivErr.DivZero]` (the `Integer` family's own type) |
| Erased-handle tag or arity | traps (unsupported shape: the arity and the rank) | — | `NdError.TagMismatch(found, expected)` |

The rule the matrix encodes: a caller's program bug of the class an index
form already is traps with a located record; input a caller can validate
answers a typed error; and the same failure class answers the same shape
at every layer, so a caller never guesses twice.

**Testable form.** Each row has a test per nonempty cell: the trap kinds
and operands are pinned by reading the record after the trap; the typed
answers are pinned by matching the variant; the divisor pre-scan is pinned
by the unchanged output after the refusal; the buffer-changed trap is
pinned by a planted callback.

## 15 The error enums

Every failure class the surface can raise has its variant at publication —
adding a variant later breaks an exhaustive match, so the list is complete
now. Variants name the failure, not the place; payloads carry the numbers
a caller needs to recover.

**`NdError`** — the dense array's error, one enum for the array family:

`DivZero(i32)` — the first zero divisor's cell in flat row-major order,
`-1` for a scalar divisor · `RankMismatch(i32, i32)` — a shape, axes or
index list carries the wrong length (want, got) · `BadShape(i32, i32)` — a
dimension breaks the law (the position, the offending value) ·
`OutOfBounds(i32, i32, i32)` — a view or accessor index overshoots (the
axis, the index, the length) · `SizeMismatch(i32, i32)` — a cell count and
a data length disagree (want, got) · `ShapeMismatch(i32, i32, i32)` —
broadcasting cannot resolve (the first offending axis, the two lengths) ·
`NotContiguous` — a view-only name was asked to walk non-contiguous cells ·
`ZeroStrideWrite(i32)` — a bulk write through a broadcast view refused,
naming the axis whose stride is zero ·
`RaggedLiteral` — a nested literal's rows differ in length ·
`TagMismatch(i32, i32)` — `as[T]` on a different row (found, expected) ·
`EmptyAxis` — a reduction or statistic over an empty axis · `BadAxis(i32)`
— an axis argument outside `-rank..rank-1` · `BadQuantile(f64)` — a
quantile outside `0.0..=1.0` · `NotPinnable` — `pin` in a build that can
detach its view, or over a shared handle · `SpanStale` — an access through
a handle whose span the arena handed out again · `ArenaFull` — the arena
had no room for a construction · `UnsupportedLength(i32)` — an FFT length
the plan cannot serve.

**`KerErr`** — the kernels' error, one enum across the package's units:

`LengthMismatch(i32, i32)` — two inputs asked to agree disagree (want,
got) · `BufferTooSmall(i32, i32)` — an output lacks room (need, have) ·
`DivZero(i32)` — the first zero divisor's cell, `-1` for a scalar form ·
`NegativeDim(i32)` — a dimension is negative · `ShapeMismatch(i32, i32,
i32)` — shapes, strides or flags disagree (the axis, the two lengths) ·
`EmptyAxis` — an empty reduction axis · `BadBlock(i32)` — a quantization
block size breaks its law · `ArenaFull` — the arena is full or exhausted ·
`SpanStale` — a span handed out again under a live handle.

**`LinErr`** — the linear algebra unit's own error:

`ShapeMismatch(i32, i32, i32)` — operands' shapes disagree (the axis, the
two lengths) · `Singular` — a factorization met a zero pivot ·
`NotPositiveDefinite` — a Cholesky path met a non-positive pivot ·
`RankDeficient(i32)` — the reported rank is short (the rank found) ·
`NotFinite` — a NaN or infinite input refused where the routine answers a
typed refusal instead of a NaN result.

**`TensorErr`** — the container's error, one variant per failing field,
each naming that field the untrusted-input law requires:

`Truncated` — the file ends inside the header, a record or a payload ·
`BadMagic` — the eight magic bytes disagree · `HigherMajor(i32, i32)` — a
higher major version (found, supported) · `UnknownTag(i32)` — a dtype or
scale tag this reader does not know · `BadTensorCount(i32)` — the record
count disagrees with the file's remainder · `BadShapeDim(i32)` — a
dimension is zero, or its product overflows the element count ·
`BadElementCount(i32, i32)` — the shape's product and the record's element
count disagree · `BadOffset(i64)` — a payload offset or length overflows
or leaves the file · `BadRecordLength(i64)` — a record's own length
disagrees with its fields · `ChecksumMismatch` — the CRC-32 does not
reproduce · `DuplicateName(string)` — a second tensor of one name, at the
write and at the read · `ZeroStrideWrite(i32)` — a broadcast view's write
refused, naming the axis whose stride is zero · `NotSingle(i32)` —
`readTensor` on a file holding more than one tensor (the count found).

The trap kinds are the ABI's, numbered after the existing thirteen:
**14** invariant failed, **15** unsupported shape, **16** buffer changed
under a callback, **17** dense index out of range. The new kinds record
their site in the message-pointer word (the message-length word stays
zero) and own all three operand words: 15 carries (axis, lenA, lenB) and
names both shapes whole; 17 carries (index, axisLength, axis with rank in
its high half); 16 carries (expectedLength, foundLength, 0); 14's operands
are the use's pair (the hand-out counts for a stale span, the axis and the
requested cell count for a zero-stride write). `docs/errors.md` carries
each new raise site's page by its standing generation law.

**Testable form.** An exhaustive match over each enum compiles against
exactly the variants above; every variant has the test that raises it;
the trap kinds and operands are pinned through the record after the trap.

## 16 Rounding and accumulation

**The 16-bit floats** keep their standing law, restated once: `toF32()` is
exact; the static `fromF32(x)` rounds to nearest with ties to even, answers
an infinity of the argument's sign on overflow, reaches zero through the
subnormals on underflow, and answers the canonical quiet NaN of the target
width for a NaN input (sign kept, no payload); every one of the 65,536
`f16` patterns round-trips through `toF32` and `fromF32` to itself, the
NaNs excepted; the lane path agrees bit for bit with the scalar path.

**The 8-bit floats** follow the OCP FP8 specification, per format, and the
decode is exact in both:

- `f8e4m3` — exponent bias 7; round to nearest, ties to even; no
  infinities: the pattern `S.1111.111` is the only NaN (quiet, sign kept,
  no payload); a value that overflows the maximum finite 448 in a
  conversion answers the canonical NaN; underflow reaches zero through the
  subnormals. The quantize kernels' saturating variant is their named
  contract — a quantized weight is clamped to ±448, never a NaN.
- `f8e5m2` — exponent bias 15; round to nearest, ties to even; IEEE-
  shaped: subnormals down to 2^-16, signed infinities, NaNs; overflow
  answers an infinity of the sign; underflow reaches zero through the
  subnormals.

The scalar spellings are the conversions unit's `decodeF8e4m3(byte) ->
f32`, `encodeF8e4m3(f32) -> byte`, `decodeF8e5m2`, `encodeF8e5m2`; the
lane arms convert a stored lane group to `F32x4` and back, bit-identical
to the scalar spellings applied element by element (the all-pattern
acceptance holds for every format and both arms). The scalar decode of
every stored pattern and the encode of every `f32` are pinned by the
committed all-pattern tables; no fused relaxed-SIMD instruction is used —
determinism is the law.

**The 4-bit blocks.** Per-block scales; the default block is 64 elements
(the block size a record field, a multiple of 2 up to the element count,
the tail block holding the remainder). Symmetric signed: the block scale
is `amax / 7`, the code is the round-to-nearest-ties-to-even of `-x /
scale` clamped to `-7..7`, zero point absent. Unsigned: the block scale is
`amax / 15`, the code rounds `x / scale` clamped to `0..15`. Asymmetric
signed: the block carries a zero point; `scale = (max - min) / 15`, the
zero point rounds `(-min) / scale` clamped to `0..15`, the code rounds
`(x - min) / scale` plus the zero point clamped to `0..15`, and
dequantization is `(code - zeroPoint) · scale`. The int8 and uint8
families follow the same law at their widths (127 and 255). Every law
above is pinned by the quantize/dequantize round trip to the stated
tolerance and by the golden files of the container.

**Mixed precision: accumulate-then-store.** Each mixed-precision kernel
accumulates in its declared accumulator — `i32` for int8 and int16
storage, `f32` for the 16-bit and 8-bit float storage — converts once per
output tile at the end (never per product), and at the store applies the
stored format's law: the row's float rounding for the float storages
(overflow per the format's law above), the saturating cast for the
integer storages. A value beyond the stored format's range answers the
format's overflow law (an infinity or the canonical NaN for the float
storages, the clamp for the integer storages), never a silent wrapped
value. The input format is stored back — a mixed-precision kernel never
promotes its storage.

**The math functions.** The scalar names and contracts are `std/math`'s
own; the lane arm lives in the unit **`std/mathsimd`** — one function per
scalar function per float lane family (`expF32x4`, `expF64x2`, and so on)
— each the scalar algorithm's operations in the scalar's order, so the two
arms are bit-identical; the contract per function (domain, special
values, the maximum error against the correctly rounded reference, and the
committed reference tables) is the unit's own. `@rho-libs/kernels` calls
`std/math`'s functions and declares the std dependency; no kernel carries
a private copy of a math function.

**The FFT's contracts.** The FFT lives in the dense array's package — the
`fft.rho` unit beside it — and its functions `fft`, `ifft`, `rfft` and
`irfft` run over the complex rows' handles (the float rows for the real
forms); the audio library's private FFT is replaced by this one. Forward
and inverse, complex and real, mixed radix over the primes 2, 3 and 5: a
length whose only prime factors are 2, 3 and 5 is supported, and any other
length answers `NdError.UnsupportedLength` naming the length, never a
trap. The plan and the twiddle factors are built once per length and
reused. **The plan cache's law under the threads build is one plan per
worker**: each worker builds its own plan on first use, keyed by length,
direction and real-or-complex, never shared through a flag hand-off — the
answers are bit-identical at every worker count either way, because the
plan is a pure function of the length. One algorithm serves the scalar and
SIMD builds bit-identically; the answer is exact against the committed
reference table of the chosen algorithm, and within **1e-12** relative for
`f64`/`complex128` and **1e-5** for `f32`/`complex64` against the
arbitrary-precision reference; the real FFT's inverse round trip holds the
same bound.

**Testable form.** The all-pattern round trips (both 16-bit formats,
both 8-bit formats, every arm) answer the same bits; the quantize laws are
pinned at their edges (amax, zero, the clamp bounds, the tail block); each
mixed-precision kernel's accumulate-then-store rule is pinned tile by
tile; the math arms are bit-identical over the reference tables and seeded
sweeps; every error bound is tested against its committed tables; every
length the FFT made supported is tested and an unsupported one answers the
typed refusal; the plan cache is tested with two workers (one plan per
worker by the record's law, identical answers, no leak); the SIMD and
scalar builds answer the same bits.

## 17 The host boundary: view life and the pin door

**The view-life law** is the boundary's standing law, restated here once:
a zero-copy view is valid until a call that may grow memory and is owned
by the host until the glue's `release(view)` — read by the host as "until
the next call into the module". The events that end an ordinary view's
validity are named, because linear memory growing is only one: a buffer's
block also moves when an alias grows it, and a freed block is reused by
the next allocation of its class — so a module built with `fixed-memory`
has removed one class only, and no view is durable for its sake. A host
that must hold a buffer across calls takes the pin door of section 8. A
view never crosses as a detached handle: a buffer crosses as bytes or as
the typed array its storage type already names, copied by default and
zero-copy under the views opt-in under this law; an imported array or
buffer is copied by `from`/`fromBytes` or read through a view for the
call's duration; a host view is a view — the host reads and writes the
cells through it and can never grow, free or move the buffer. The shared
region's view keeps its own law (section 24): the shared memory's growth
hands out a new buffer object and leaves every existing view live at its
length.

**Testable form.** An ordinary view is not used past a call into the
module; a block freed and taken back by the next allocation is observed
from the host; a view over a plain memory is detached by a growth and a
view over the shared memory is not; `pin` answers per section 8.

## 18 Performance classes and floors

Every exported operation declares its class — **`Accelerated`** (an
internal accelerated implementation beside its scalar twin) or
**`Scalar`** with the stated reason — its floor, and its bit/trap/NaN
rules, in the contract table the performance system generates. A floor is
judged by the ratio of the arm to its baseline measured in the same
process and the same rounds, never by an absolute wall. The floors, as
numbers, each with its baseline; the first two are the **promise floors**
and hold the cut:

| # | Floor | Number | Baseline | Promise |
| --- | --- | --- | --- | --- |
| 1 | Scalar parity | at most **1.10x** | the JS TypedArray loop of the same work — a `features=[]` scalar kernel on large inputs, and a high-level dense-array call (an elementwise operation, a reduction, `matmul`) against the loop that does the whole call's work | **holds the cut** |
| 2 | Acceleration gain | at least **2.5x** on the f32-class faces, at least **2.2x** on the f64 rows (the bar is a number per compute-width family, resolved per row below); a memory-bound elementwise kernel instead within **1.5x** of the memory copy of the same bytes | the kernel's own SIMD-off twin; the memory copy | **holds the cut** |
| 3 | Compute-heavy band | within **1.5x** | the Rust-wasm reference on V8 — GEMM, convolution, the quantized and mixed-precision GEMM, the FFT, the factorizations and solves; every other path is judged against JS TypedArray and its plain-loop twin only, and the record says so per row | no |
| 4 | Small-array bound, in time | within the family multiple below | the same operation's plain in-driver loop at the smallest harness size, measured in the same rounds | no |
| 5 | Mixed-precision fraction | int8 **<= 0.50x**, int16 **<= 0.60x**, f16/bf16 **<= 0.75x**, f8 **<= 0.60x** of the same-shape `f32` kernel's time | the same-shape `f32` kernel | no |
| 6 | Storage-conversion fraction | within **2.0x** of the memory copy of the larger byte side; the lane arms within **1.5x** | the memory copy of the same bytes | no |

The small-array time multiples, per family, at the smallest harness
size. The elementwise-class families at **3.0x**: `elementwise`
**3.0x**, `elementwise-allocating` **3.0x**, `reduction` **3.0x**,
`closure-map` **3.0x**, `bytes` **3.0x**, `complex` **3.0x**,
`mask` **3.0x**, `broadcast` **3.0x**, `quant` **3.0x**, `sort`
**3.0x**, `conversion` **3.0x**, `dense` **3.0x**. The matmul-class
families at **2.0x**: `matmul` **2.0x**, `gemm` **2.0x**,
`convolution` **2.0x**, `fft` **2.0x**, `linalg` **2.0x**,
`mixed` **2.0x**, `dense-matmul` **2.0x**. The keys are the census
rows' own `family` values (`conversion` is the storage-conversion
family, `fft` the FFT family); a family the list does not name takes
the elementwise multiple. The harness resolves a row's bar from this
declared list and the contract stores the resolved bar beside every
reading; the drift pin holds the harness's map to this list in both
directions — a census family with no declared number here is a red
pin, and so is a declared name or number the harness does not resolve.

The memory-bound baseline is the memory copy of the same bytes, and
the row declares what its same bytes are: a row whose one pass moves a
declared multiple of the size's bytes each way (the RGB plane pair's
`copyAt: 3` — n pixels read, 3n bytes written) joins the copy measured
at that width, in the same take under the same protocols; a row
recorded before such a declaration keeps the same-size join its take
rode.

The acceleration bar is likewise a number per compute-width family,
resolved from the row's dtype. The width law sets the shape: standard
WebAssembly SIMD is 128 bits wide, so a vector instruction carries two
`f64` lanes or four `f32` lanes. The f32-class faces — `f32` itself,
and the mixed-precision rows whose compute lanes are `f32` over their
narrow storage — keep **2.5x**: the minimum the matmul perf gate
declares, well inside the four-lane ceiling the width law gives those
faces. The f64 family takes **2.2x**, and the derivation is the
physical one: two lanes per vector instruction cap the lane arithmetic
at **2.0x** — no f64 walk can buy its speedup from lane width beyond
that — and the honest widened walks measure a recurring band of
amortization headroom above the base, the per-vector bounds checks and
loop overhead that halve per cell when the walk engages its lanes: the
engaged f64 faces on honest twins read **2.04x**–**2.22x**
(`convolveF64` 2.0419 on V8 and 2.1697 on wasmtime, the FFT 2.2229 on
wasmtime at 65536 points), the band +0.04..+0.22 over the width base.
The bar is that band's ceiling at one decimal — **2.2x** — the number
that holds every engaged f64 walk whose shape does not drag below the
base and still files a walk at its scalar twin (~1.0x) as the refusal
the class names. A face below the bar still misses and states its
number: the convolution rows' two faces sit right at the line (the
band's own lower edge), and the FFT's V8 faces read under the base
itself (1.85x, 1.73x) — the butterfly's dependency chain and horizontal
reductions leave lanes partially idle, a shape property of the
algorithm, not a compiler refusal and not a lowering's cure. The
harness resolves a row's acceleration bar from this declared map
(`f64` **2.2x**, every other dtype the f32-class **2.5x**) and the
contract stores the resolved bar beside every reading; the drift pin
holds the harness's map to this declaration in both directions, the
same law the small-array multiples ride. The 2.5x promise bar on the
f32-class faces and the memory-bound 1.5x copy multiple are unchanged.

The parity baseline's spelling is a JS TypedArray **loop of the same
work**, and a family whose work is a comparison sort takes that phrase
literally: the sort row's JS arm is a hand-written merge sort over the
same TypedArray, the same recursive structure the row's rho plain twin
spells. The host's native `Float64Array.prototype.sort` is a library
call, not a loop, and its adaptive strategy answers an O(n) best case
on a constant or ordered fill — a baseline no honest O(n log n)
comparison sort can meet, one that measures the library's strategy
rather than the work. A comparison-sort row judged against the native
sort is a category error the baseline's own law refuses; the census
row's note states what its fill measures.

The small-array allocation law is exact and holds the surface: a
result allocates its cells and its handle, and no metadata object up
to rank 8. An operation that meets neither half of floor 2 is not
advertised as accelerated. A kernel without its number does not ship.

**The gap rule.** Every compiler gap the census files lands under the
operations and the contract rows it affects, and a gap holds the cut
exactly when one of those rows is a promise row — a `features=[]` parity
row or an accelerated operation's gain row — and that row misses its floor
because of the gap. The mapping lives in the census record, is generated
from the measurements (a promise row that misses and has no gap filed
against it is itself a finding), and is drift-checked like every generated
table.

**The `Scalar` review rule.** A classification is not a licence to be
slow. Every `Scalar` classification carries its measured reason — the
serial-sequence measurement that preferred the scalar arm, named per row —
and its scalar arm is a production implementation held to the parity
promise like any other (unrolled and blocked loops, hoisted checks, no
hidden allocation). The census re-tests every classification; a row whose
reason no longer holds converts to `Accelerated` or states why not, and a
`Scalar` row missing the parity floor is a finding against the package,
never an excuse.

**Testable form.** The contract table covers every exported operation
with no unmeasured row: a row whose arms are landed is measured. A
measured row the design holds to no ratio floor — the section-20
range-parallel arms, whose law is the wired thresholds and the bit-for-bit
equality answer instead of floors 1 and 2 — carries the **`no-promise`**
verdict, its readings riding its sizes block; `unmeasured` is reserved
for a row whose arms have not landed, and the gate names one every run
(it never skips a row). The two promise floors are met and the gate fails
on a planted breach; each other floor is met or stated as a miss with its
measured number in the owning package's README comparison; the review
rule's re-test runs in the census and its verdict is a record.

## 19 The reduction order

Every float reduction — sum, product, dot, the norms, mean, std, var,
trace's diagonal sum — runs one blocked fixed-order algorithm: the range
is cut into **blocks of 8192 cells**; each block is accumulated by a fixed
lane schedule; the block results are combined in index order. The lane
schedule: one lane-family accumulator whose lane `j` accumulates the
block's cells with flat position congruent to `j` modulo the lane count,
windows added left to right; the block closes by summing the accumulator's
lanes in the pairwise order `(l0 + l1) + (l2 + l3)` for four lanes and
`l0 + l1` for two — the protocol's `sumVec` is exactly this closing. The
scalar arm keeps one accumulator per lane position and applies the same
closing order, so the scalar and SIMD answers are bit-identical by
construction; the complex rows close per component — for `complex64`'s
two-elements-per-window mapping the real component is `l0 + l2` and the
imaginary `l1 + l3`, for `complex128` the one element per window needs no
closing. The same algorithm
serves the threads arms, so an answer depends on the length and the values
alone — never on the build, the engine or the worker count — and it is
more accurate than a left-to-right walk (the error grows with the
logarithm of the length). The left-to-right order stays available as the
separately named `sumSequential` and `dotSequential`. Integer reductions
wrap associatively, so every schedule agrees bit for bit; they keep the
same block structure for the worker-count independence. `argmin` and
`argmax` scan the same blocks and resolve ties toward the lower flat
index at every combine; a NaN is the minimum and the maximum at once —
the first NaN's flat index answers both on a row that holds one. The
running prefixes (`cumsum`, `cumprod`) are the left-to-right walk by
definition, in the accumulator law's width.

**Testable form.** The reduction-order pin holds: the scalar, the SIMD and
the two-worker answers of every float reduction are bit-identical at every
worker count, and the sequential spellings answer the left-to-right order;
the tie and NaN laws of `argmin`/`argmax` are pinned.

## 20 The threads arms' thresholds

A range-parallel arm splits a fixed range per worker and runs over a
shared buffer without copying; the off build keeps the serial arm, and so
does every call below the arm's threshold. The thresholds, in cells, as
the measured record names them — each arm carries a measured threshold
recorded under the performance system per engine, and a change lands as a
record amendment with its measured record:

- elementwise arm: **131072 cells** (the record's per-call crossing on
  the record machine);
- reduction arm: **98304 cells**;
- matmul arms: **2304 output cells** (the record's crossing names the
  row size the ladder measures — row 48 at the square shapes);
- FFT: **16384 points**.

The measured record behind the policy is `lab/results/threads-arms.json`
(`lab/threads-arms/` is its harness): per arm, the serial / pooled /
copying ladder per engine, the crossing named where the ladder carries
one (the record names the ladder's shape whatever it answers), and the
copy-free / copying / serial comparison at the record shapes.

Their answers follow the blocked fixed order of section 19, so they equal
the serial answers bit for bit at every worker count. A range-parallel
split gives one output range to exactly one worker, whatever its inputs.
Below the threshold the parallel arm is never slower than the serial one.
The thresholds exist because the copying alternative erases the second
core: the shared-memory probe measured the copying pool at two workers
**4.90x slower** than serial on a memory-bound saxpy while the shared
zero-copy path ran **0.84x** of serial, and on the compute-bound shape
the pool's two passes amortize to break-even (0.93x, the leg's churn
guard named it unstable that take) against the shared path's **0.76x**
(`lab/results/sharedbuf-probe.json`) — the shared
path is the only one that keeps the second core, and an arm without a
measured threshold would fall back to copying exactly where copying
loses.

**Testable form.** A two-worker GEMM, a two-worker elementwise map and a
two-worker float reduction over a shared buffer equal the serial answers
bit for bit at every worker count tested; each arm's threshold is
measured and recorded, and a consumer's copying path is removed once the
copy-free arm beats it on both engines and all shapes above the threshold.

## 21 The linear algebra contracts

One unit beside the dense array — `linalg.rho` in the dense array's
package — over the float rows (`f64`, `f32`) and the complex rows, in two
phases of one blocking surface, every signature fixed here before the
first lands. Phase one: `lu` (partial pivoting, the permutation as a pivot
array), `cholesky` (lower and upper), `qr` (Householder, the compact form
and the separated factors), `solve` (a general system), the triangular
solves `solveLower` and `solveUpper`, `choSolve`, `qrSolve`, `lstSq` (the
rank reported), `inv`, `det`, and the positive-definite test
`isPositiveDefinite` through Cholesky. Phase two, built on the first:
`rank`, `cond` (the 1-norm condition number estimated by Hager's norm
estimator as Higham refines it — the LAPACK `GECON` recipe of tamed power
iteration over triangular solve pairs; its error bound and iteration
count are the routine's contract row), `matrixPower` for an integer
power, and pivoted QR that reveals
the rank. Each factorization answers an object reused for many right-hand
sides; the `*Into` forms factor a buffer in place under the alias laws;
each answers `Result` with `LinErr`.

**The Hermitian law.** Every symmetric, positive-definite or adjoint
notion is the Hermitian one for the complex rows: the positive-definite
test and Cholesky read Hermitian positive definite (`L` lower with `A = L
· Lᴴ`), a "symmetric" operation takes the conjugate transpose, `dot` and
the norms conjugate on the left, and QR is of the matrix as written. The
real rows are the same laws with the conjugate as the identity.

**Tolerances as stated numbers.** A rank decision — `rank`, pivoted QR's
rank, `lstSq`'s reported rank, `Singular` against `RankDeficient` —
compares a pivot against the relative tolerance **`tol = ||A||∞ · ε ·
max(m, n)`**, the product's multiple being **1** (ε = 2^-53 for `f64`,
2^-24 for `f32`; the complex rows use the same real product over the
modulus norm). Every routine takes an optional tolerance argument whose
default is that number and which replaces it whole when given, so a
result changes only when a caller asks. `det` underflows to zero and
overflows to an infinity by the IEEE law. Changing a default later changes
an answer, so the defaults are surface.

**Accuracy.** Each routine states its backward error in the form
`c · ε · max(m, n) · ||A||∞` with the multiple `c` named in the routine's
contract row (the solver residuals' reference tests hold the relative
residual `||Ax - b|| / (||A||·||x|| + ||b||)` within **`100 · ε ·
max(m, n)`**); the routines are tested against systems with known
solutions and against an arbitrary-precision reference. The IEEE law
holds: a NaN or infinite input yields a NaN or infinite result or a typed
refusal, never a silent finite wrong answer. Blocked algorithms on the
GEMM — LU and Cholesky blocked right-looking, QR blocked — with the small
panels through the unblocked forms; a blocked routine is shown faster
than its own unblocked form on large matrices, the threshold recorded.

**Percentile interpolation** (the dense array's statistics, stated here
because it is a contract): through the sort; the default is **linear** —
the position `q·(n-1)` on the sorted axis, the answer interpolated between
the floor and ceiling neighbors; the named alternatives beside it are
`lower`, `higher`, `nearest` and `midpoint`; a quantile outside
`0.0..=1.0` answers `BadQuantile`; an empty axis answers `EmptyAxis`;
integer input answers the float row unless the method is exact; `median`
is `percentile(0.5)`. `var` and `std` are the population forms (divide by
n); the named twins `varSample` and `stdSample` divide by `n - 1` and
answer `EmptyAxis` on a one-element axis.

**Random constructors.** `rand`, `randn` and `randInt` take std/random's
`Rng` so a seed reproduces a buffer: `rand` draws `Rng.nextF64`'s uniform
in `[0, 1)` per cell; `randn` draws `Rng.nextGauss`'s standard normal
(Marsaglia's polar method, the pair's first value, the second dropped —
the consumption a pure function of the seed); `randInt(lo, hi)` draws
`Rng.nextIntIn`'s uniform integers over `[lo, hi)`. One draw per cell, in
row-major order: a buffer's values depend on the seed and the shape alone.

**Testable form.** Every routine has reference tests (exact small systems;
random systems within the stated residual bound), the typed-refusal tests
(singular, indefinite, rank-deficient, shape mismatch), pivoting-growth
and ill-conditioned cases, both float widths and the complex rows; the
in-place forms pass the alias and overlap tests; results are bit-identical
on both engines and in both builds; the random constructors reproduce a
buffer from a seed; the thresholds, tolerances and bounds are in the
owning package's README.

## 22 The tensor container format

One unit — **`@rho-libs/tensors`**, the module `tensors/tensors` — owning
one container format and nothing else: it reads and writes, and every
numeric package that persists a buffer or a weight goes through it. A
file holds the logical tensors, in row-major order; a record carries a
shape and no strides.

**Layout** (little-endian by the wasm memory law):

| Field | Width | Law |
| --- | --- | --- |
| magic | 8 bytes | the bytes `R H O T N S R 00` |
| version | 2 + 2 bytes | major, then minor, each `u16`; 0.1.0 writes 1.0 |
| checksum | 4 bytes | the CRC-32 (the reflected 0xEDB88320 form, init and final xor `0xFFFFFFFF`) of everything after this field: the header's remaining bytes, every record, and every payload |
| tensor count | 4 bytes | `u32` |
| records | — | one self-describing record per tensor: a kind byte, a `u64` byte length, then the record's bytes |

A tensor record (kind 1) carries: the dtype tag (one byte, section 10's
encoding — the same tags defined once), the rank (one byte), the name
(a `u8`-prefixed UTF-8 string; `writeTensor` writes the empty name and
`readTensor` refuses a file holding more than one tensor, naming the
count), the element count (`u32`), the shape (`rank` × `u32`,
row-major dims), the payload's offset and length (`u64` each), and, for a
quantized tensor, the quantization record: the scheme (`u8`: 0 none,
1 per-tensor, 2 per-channel, 3 packed-int4-signed, 4 packed-int4-unsigned),
the axis (`i32`, per-channel), the block size (`u32`, the 4-bit formats),
the scale dtype tag and the zero-point dtype tag (`u8` each, 255 absent),
their payload offsets and lengths (`u64` each), their count (`u32`), and
the rounding law's name as the fixed enumeration (`u8`: 0 = half to even,
the only member at publication; members append). Each payload begins at an
8-aligned offset (zero padding before it). The 4-bit payloads pack **low
nibble first**: element `2i` is byte `i`'s low nibble, element `2i + 1`
its high nibble, an odd count pads the last byte's high nibble with zero,
and the element count says how many are real. The payload bytes are the
cells in row-major order, whatever the dtype.

**The doors** — `writeTensor`/`readTensor` for one array and
`writeSet`/`readSet` for a named collection, each over `Bytes` or over an
open file of `std/fs`. A set keeps its written order and reads back in it;
an empty set is legal; a second tensor of a name already in the set
answers the typed error naming the name, at the write and at the read.
Writing a contiguous handle copies its cells once; writing a
non-contiguous view walks it in row-major order and writes what it reads —
the same one pass, no intermediate buffer — so a reversed view is stored
reversed and reads back as a contiguous array of the same cells. A view
with a zero stride is not written: `writeTensor` answers the typed error
naming the stride, and `a.copy()` is the caller's way to materialize it.
A zero-sized tensor is written with a payload of length zero and reads
back with its shape; a rank-0 tensor is written with a one-element
payload. A reader always answers a contiguous handle; an array round-trips
through `AnyArray` when its dtype is known only at run time and through
`as[T]` when it is; quantized weights round-trip as their packed blocks
with their scales.

**Untrusted input.** A reader treats every byte as hostile: a truncated
file, a wrong magic, an unknown version, an unknown dtype tag, a length or
offset that overflows or leaves the file, a shape whose product disagrees
with the element count, a record whose rank exceeds the handle's cap of 8
(section 9's law, refused the same way), and a checksum mismatch each
answer the typed error naming the field, before any allocation sized by
the file's own numbers; a reader never traps on a file.

**Golden bytes.** Every dtype row's and every quantization scheme's
encoding is pinned by committed golden files, written once by the
implementation and never regenerated by the suite (each with its recorded
hash, verified by the suite, never recomputed into the file). **The
outside cross-check**: the plain rows are pinned against NumPy `.npy`
version 1.0 little-endian files — committed under the tests, generated by
the pinned script `lab/tensors-npy-gen.py` (its `--verify` mode proves
every committed file reproduces byte for byte), hashes recorded — for the rows NumPy
shares (the floats including `f16`, the signed and unsigned integers,
`bool`, and the two complex rows); the pin is byte equality: the
container's payload for the same logical tensor equals the `.npy` file's
data segment byte for byte, so the format is not only self-consistent.
The rows NumPy does not carry (`bf16`, the 8-bit floats, the
quantization schemes) are pinned by their golden round trips.

**Versions.** The version is a major and a minor number. A reader refuses
a higher major with the typed error naming both numbers. A higher minor is
read: a minor version may only append new record kinds after the known
ones (each self-describing with its length, skipped whole) — it may not
change, reorder, renumber or extend any existing record's fields, tags or
meanings — and a new dtype tag is a minor addition whose tensor a reader
of this version refuses with the typed error naming the tag. A writer
never writes a major above its own.

**A compressed payload is not a 0.1.0 record kind**: it is on the
not-promised list, and a later minor may add it as a new record kind that
this version's reader skips by length.

**Testable form.** Every dtype row round-trips bit for bit; every
quantization scheme round-trips its blocks and its scales; the golden
files exist and their hashes verify; the external cross-check reads the
committed `.npy` files and equals the in-tree cells byte for byte; every
untrusted-input case answers its typed error naming the field with no
allocation sized by an unchecked length; a set round-trips its names and
order, a duplicate name answers at the write and the read; a
non-contiguous view is written in one pass (allocation pin: no
intermediate buffer); a broadcast view is refused naming the stride; a
zero-sized and a rank-0 tensor round-trip; a higher-minor file with an
unknown record kind reads (skipped by length) and a higher major is
refused naming both numbers; the checksum's coverage is pinned (a flipped
byte in a header field and one in a payload are each refused); the doors
over `Bytes` and over a file agree.

## 23 What is not promised

Refused by absence — no function exists — and listed in the owning
package's README so no "NumPy-like" reading expects them:

- **The dense array**: einsum, tensordot and contractions beyond
  `dot`/`matmul`/`outer`; sparse and banded matrices; masked arrays,
  structured dtypes and object arrays; a `base`/origin link on a handle;
  char arithmetic; sort over the unordered (complex) rows.
- **The linear algebra unit**: sparse and banded matrices; symmetric
  eigenvalue and singular-value decompositions; generalized problems;
  iterative refinement beyond one step. This unit is where a later
  release extends.
- **The tensor container**: interoperability with any outside format —
  safetensors, ONNX, GGUF, NumPy's `.npy`/`.npz` — is refused by absence:
  the unit reads and writes its own container and nothing else, and the
  external cross-check is a one-way test of the plain rows' encodings
  against committed files, not a reader. The quantized schemes' layouts
  are this record's own. A compressed payload is not a 0.1.0 record kind.
- **The FFT**: lengths with a prime factor outside 2, 3 and 5 answer the
  typed refusal; Bluestein's algorithm is not in 0.1.0.

## 24 Shared memory

*This section is validated by the committed probe (`lab/sharedbuf-probe/`,
its record `lab/results/sharedbuf-probe.json`): one shared buffer, two
workers running one saxpy kernel over it with no copy anywhere, the host
reading the result through its view — on the threads build, from a rho
main instance and from a JS embedder (`Float32Array` over the
`SharedArrayBuffer` at the exported pointers, all 524,288 cells
verified), all three legs — serial, copying pool, zero-copy shared —
printing one bit-identical checksum. The probe ran on Node's in-process
engine; wasmtime refuses shared memories — its engine-matrix row's
documented ceiling — so the verdict names no wasmtime claim. The probe
needed no compiler, std or host-glue change; where the surface it needs
does not exist yet, the gap is named below as this section's law.*

**The gap and the arena.** The threads build today reserves a flat,
immortal, zeroed shared region whose addresses are the program's own
discipline: typed plain loads exist for the integer widths only (no
`f32`/`f64`), no 16-byte lane window reaches a raw address (today's
windows ride a heap `Bytes` handle that can never cross a thread), no law
gives bulk data a lifetime, and no published door hands the host a view
of a span. The shared arena is the published discipline that fills the
gap: `SharedArena` in `@rho-libs/kernels`' `shared.rho` unit allocates
bulk buffers inside the shared memory, from the region the threads build
reserves, sized at build time by the build's shared-region key. **The
lifetime law is frame-reset**: the arena serves one frame; `reset()` — the
owning thread's call, refused for a worker — reclaims every span at once;
there is no per-span free. A full arena answers `KerErr.ArenaFull`. **The
reuse law**: the arena counts its hand-outs in a generation counter that
increases by one per hand-out, never reuses a value, and refuses every
further hand-out if it would wrap; a span handed out again after a reset
carries the new generation. A handle carries the count it was handed at
(in its `NdSpan`), and an access through a handle whose count is stale
answers the arena's typed refusal — `NdError.SpanStale` at the typed
doors (views, bulk calls, bytes in and out), the invariant trap at the
trapping doors (bracket reads and writes) — never a dangling access. A
window, a borrowing accessor and a host view cut over a span end with the
span's generation: a host drops its view when it returns a span, and a
view over a reused span reads the new occupant's bytes because the view
is memory, not a lease.

**The operations.** The shared span's read and write mechanism is the
typed scalar loads and stores over raw addresses for every width,
including `f32` and `f64` — the same family the byte-stored rows' typed
scalar loads and stores own (section 10), widened to every width and to
any byte offset, each lowering to one plain wasm load or store at the
address. Beside them, the **16-byte lane window over a raw address** is
its own new form (load and store, checked and unchecked), because no
existing window reaches a raw address; the arena hands out 16-aligned
spans so a window at a span start is aligned, and the aligned hint is
taken exactly there. **The ordering law**, stated as the protocol the
probe proved: plain accesses to disjoint ranges need no atomic; a worker
publishes results by the publish-then-flag shape — the data stores, THEN
the sequentially consistent flag store, THEN the notify — and the notify
is load-bearing: **a store alone never wakes a parked waiter** (the
probe's first draft stored the fill flag without its notify, and the
in-process host leg parked both workers forever while the
separate-process runs passed on scheduling luck). The soundness argument
for the plain accesses is the data-race-free guarantee: every
cross-worker ordering a kernel relies on is carried by a sequentially
consistent flag pair, so the plain stores and loads between two flags are
ordered by the flags' total order and no plain access races. The engines
that run the shared memory are the engine matrix's threads yes rows —
Node's in-process engine and the Chromium and Firefox families — while
wasmtime refuses shared memories (its row's documented ceiling, at
instantiate), so a host on the refused side takes the atomics-only
fallback, whose cost the copying path measures; an engine that validates
the shared memory but carries different plain-access behavior needs the
same fallback. The range-parallel arms take a span's base and length as
raw words and run
over these operations; the arena's span is the only sanctioned source of
such a base, and no other raw-address surface joins.

**The handle's shared case.** `NdStorage.Shared(span)` is implemented: a
handle over a shared buffer is constructed (`fromShared(span, shape)` —
typed `SizeMismatch` when the span's byte length disagrees with the
shape's cell count times the cell width), read and written like any
other, and its lifetime is the arena's law. `as[T]`-style structural
operations work over it; `pin` and the borrowing accessors refuse over a
shared handle with the typed error, because workers may write the span
and the threads arms are its door.

**The overlap law over intersecting spans.** Two spans of one arena are
different buffers whose ranges may intersect — a shape today's surface
never exercises, which is why the law is stated before the surface
exists. For intersecting spans the overlap law of section 4 reads "the
same buffer" as "intersecting address ranges". Visibility across workers
is the ordering law's: a plain write through one handle is visible to a
plain read through the other after a sequentially consistent flag pair
between them, and within one worker it is visible in program order. A
kernel whose input and output spans intersect copies the read side first
by its stated contract, observed by allocation count — the serialization
the law demands — and a range-parallel split gives one output range to
exactly one worker, whatever its inputs.

**The host's door.** The shared span's host view is its own named door —
`spanView(span)` — the arena's export whose glue hands the host a
typed-array view over the span's bytes at the span's base (the probe
proved the mechanism by exporting pointer getters by hand; this door is
its published form). `pin` stays refused over a shared handle (the
storage law): the host reaches a shared span directly, through this door.
Its life is the shared region's own: the shared memory's growth hands out
a new buffer object and leaves every existing view live at its length,
and the view ends by the reuse law when the span is handed out again.
**The host's access rules** are stated, not implied: the host writes a
span only while no worker runs on it, and reads what a worker published
only after the publish-then-flag hand-off (the flag's notify included);
any other host access while workers run is a data race, and the
documentation names it as one.

**The measured record.** The probe's ratios carry the design's why: on
the memory-bound shape (saxpy, one iteration) the serial arm is the
baseline, the copying pool at two workers ran **4.90x slower** than
serial, and the shared zero-copy path ran **0.84x** of serial — 0.17x of
the pool; on the compute-bound shape (32 iterations) the pool's two
passes amortize to break-even (0.93x, the leg's churn guard named it
unstable that take) and the shared path ran 0.76x. The copying pool erases the second core
for any kernel that is not compute-heavy; the shared path is the only one
that keeps it, which is why the threads arms of section 20 run over
shared buffers and why their thresholds exist. The ratios are
load-notted and machine-relative, recorded in
`lab/results/sharedbuf-probe.json`; the three legs' one bit-identical
checksum pins the answer-independence law.

**Testable form.** The arena's lifetime tests and the leak checks pass; a
worker that outlives its buffer is refused by the arena's law, never by a
dangling access; a full arena answers the typed refusal; two handles over
intersecting spans follow the overlap law (a write through one is read
through the other in range after the flag; an elementwise kernel over
intersecting input and output spans copies first, observed by allocation
count); the range-parallel split assigns one output range to exactly one
worker; the ordering law has its test (a waiter parked on a flag wakes on
the notify, never on the store alone; the published span's values are
exactly the writer's); the two host rules each have a test (a host write
made between worker runs is seen by the next run; a host read after the
flag sees the published span); a span handed out again under a stale
handle answers the typed refusal and the trapping doors raise the
invariant trap; `pin` and the borrowing accessors refuse over a shared
handle with the typed error, and `spanView` answers the host view whose
bytes the embedder reads directly (the probe's 524,288-cell verification
is the shape of the test); the typed loads and stores for every width and
the raw-address lane windows exist and are pinned (one instruction each);
the suite's threads legs run in CI and are green on the engines the
engine matrix's threads rows answer (Node and the browser families).
