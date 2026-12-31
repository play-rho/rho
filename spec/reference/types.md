# Types

The language's types: the primitives and their conversion law, the SIMD
vector, the composite and collection types, and the data-layout shapes
(`value struct`, fixed arrays, slices, inline enums) — each rule with its
examples and its diagnostic codes. Every `###` heading in this section is
covered by one runnable index program under `tests/syntax/` (compiled, run
and leak-checked by `tools/syntax-index.test.mjs`), and everything below is
compiled and run by the test suite. The section's rules name their
diagnostic families inline — E0226 (type inference), E0220 (value
placements), E0221 (fixed-array indexing), E0222 (slice laws), E0217 (the
mutability law), E0223 (inline enums); the registry — one row per code, the
single source of truth — is `spec/internals/diagnostics.md`.

### Primitive types

- Integers: `i32`, `i64`. Integer literals take `_` separators and a type suffix
  (`42i64`, `200byte`), and are checked against the signed ranges — `i32` holds
  `-2147483648..2147483647`, `i64` holds
  `-9223372036854775808..9223372036854775807`, `byte` holds `0..255` — and a literal
  outside its type's range is an error naming that range. There is no wrap window:
  `2147483648` is not `-2147483648`, it is an error. Unary minus folds into the
  integer literal it prefixes before the range check, so each minimum spells
  directly: `-2147483648` and `-9223372036854775808i64` compile to the values their
  types could not otherwise reach. A suffix also attaches to a hex literal: a whole-word
  suffix (`0xFFbyte`, `0xFFf64`) ends the hex digit run, while a run that merely begins
  like one (`0xffbeef`) stays hex.
- `byte`: unsigned 8-bit. Every arithmetic result on byte operands is masked to the low
  8 bits — `200 + 100` is `44`, `0 - 1` is `255` — and `>>` shifts
  zeros in from the left. A shift is the one escape: its left side lifts to the count's
  width (a bare literal count keeps its own `i32`), so `200byte << 1` is the unmasked
  `400`. The masking is the byte law only while BOTH operands are
  byte: the widening below lifts a byte operand into an `i32`/`i64` expression, whose
  arithmetic runs at the wider width unmasked.
- Floats: `f32`, `f64`. A literal's value is the IEEE round-to-nearest (ties to
  even) of its digits at its type's precision — an `f32` literal answers `f32`'s
  rounding of the digits, not the `f64` one. The rounding never lands on a
  value the spelling denies: a literal that rounds to infinity, or a non-zero
  literal that rounds to zero, is a compile error (E0209) naming the two
  nearest representable neighbors, with `inf` and `0.0` spelled explicitly —
  `1e999` and `1e-400` refuse, `1e308` and `1e-308` compile. Arithmetic keeps
  the same per-operation law: every operation computes at its type's precision
  and rounds once, so an `f32` chain rounds after each operation and never
  computes in `f64` to round once at the end (`1.1f32 + 2.2f32` is the f32
  ties-to-even sum, not the f64 sum rounded once). The compile-time evaluation
  of a constant initializer answers exactly what the runtime evaluation of the
  same expression answers, bit for bit: an initializer whose evaluation
  produces a NaN or an infinity inlines that value at its uses, and the
  optimizer's constant folder never folds an operation through a NaN or
  infinity operand — the operation stays for the hardware — so a folded
  program and its unfolded run answer the same bits. Each float value carries the method surface the wasm
  instructions spell — one WebAssembly instruction per call: `sqrt()` (correctly
  rounded; a negative input gives NaN), `abs()`, `floor()`, `ceil()`, `trunc()`,
  `nearest()` (rounds ties to even — not `Math.round`), and the two-argument `min(y)`,
  `max(y)` and `copysign(y)`. `min` and `max` follow the wasm law: if either side is
  NaN the result is NaN (the left side's payload wins), and zeros order by sign
  (`0.0.min(-0.0)` is `-0.0`, `0.0.max(-0.0)` is `0.0`). Bit reinterps move values
  between the float and integer worlds without touching a bit: `x.toBits()` returns
  `i64` (from `f64`) or `i32` (from `f32`), and `f64.fromBits(b)` / `f32.fromBits(b)`
  build a float from those bits — `i64`'s minimum and every NaN payload round-trip
  exactly.
- Other primitives: `bool`, `char` (a Unicode scalar), `string` (immutable UTF-8), `unit`,
  and `V128` (below).

One conversion happens without a spell: the lossless widening. A `byte` value widens
to `i32` or `i64`, an `i32` value to `i64`, an `f32` value to `f64`, wherever it
flows into the wider slot — either operand of `+ - * / %` or of a comparison
(`< <= > >= == !=`), a shift's left side, an argument, a `let` or assignment value, a
return, a field initializer — and the element position of every collection: a `byte`
(or `u16`, `i8`, `i16`) value pushes into an `Array[i32]`, writes through an index,
fills an `Array.new(count, fill)`, and rides a `Map`/`Set` element slot at the wider
width; `u32` and `i32` widen into `i64` the same way. The inserted widening cannot change the value, only its
width; narrowing goes the other way and stays explicit with `as` (see the cast table in
the statements section). A generic type parameter joins through the same lattice: the
arguments pin `T` to the WIDEST candidate any argument carries (a `byte` beside an
`Array[i32]` parameter widens to `i32` and `T` is `i32`), and an argument whose type
is carried structurally — an `Array[T]` element, a closure's return — never converts
after the fact, so an `Array[byte]` beside an `i32` still refuses. The other boundaries: integers and floats never mix implicitly, and neither
do `char` and int; `&`, `|`, `^` stay exact (one type on both sides — the mismatch
error says to cast); a compound assignment widens only its value into the place (`b += i`
with `b: byte` stays a byte add, masked); and an overload resolved only through
widening loses to any exact-match member — two members both reachable only by
widening are an ambiguity, not a pick. Where an explicit `as T` repeats what the
widening already does at that spot, `rho lint` reports W0004 with a fix that deletes
the cast. An unsuffixed integer literal keeps its context law: it takes its type
from its suffix or from the type around it (`let x: i64 = 7` is an i64 seven), and
where no type surrounds it, it stays `i32`.

### SIMD vectors: the lane-typed families

The language's vector surface is the six lane-typed primitives — `F32x4`,
`I32x4`, `F64x2`, `I64x2`, `I16x8`, `I8x16` — builtin like `f32`: sixteen raw
bytes in a wasm `v128` local with the lane family in the TYPE, so the family
rides every value through locals, parameters and returns, and a cross-family
mix is the ordinary type error naming both families, never a silent bit
reinterpret. `F32x4.splat(x)` broadcasts one scalar into all four lanes (no
vector literals, no patterns — a splat is the only scalar-to-vector
constructor). The operations ride the values as methods and operators —
`a * b + c` (the float families carry `+ - * /`, the wide integer families
`+ - *` and the lane-blind `& | ^` with the shifts `<< >>`), the lane read
`a.lane(0)` and its `a.withLane(1, x)` twin (the lane index a compile-time
integer literal inside the family's lane count — the wasm instruction carries
it as an immediate — so a runtime lane is a compile error, not a loop), the
compare masks (`a.lt(b)` answering the family's lane mask — the mask carries
the family's own type, its lanes all-ones or all-zero, so it is a legal
operand anywhere a family value is, including another operator's operand: with
the postfix-precedence law of the statements reference,
`y / F64x2.splat(2.0).ne(b)` reads `y / (F64x2.splat(2.0).ne(b))`, never
`(y / F64x2.splat(2.0)).ne(b)`), the associated
conversions, narrows and dot (`I32x4.truncSatF64x2SZero(fv)`,
`I16x8.narrowI32x4U(lo, hi)`, `I32x4.dotI16x8S(a, b)`), and the collection
windows below. Per-lane arithmetic follows the scalar IEEE/wrapping laws lane
for lane (`min`/`max` keep the scalar NaN-and-signed-zero law per lane; the
wide integer families' bit ops are the lane-blind 128-bit
`v128.and`/`or`/`xor`). `std/simd/typed` documents the surface and carries its
free-function wrappers.

Beneath it sits the raw tier: the untyped `V128`, whose methods carry the wasm
mnemonic per operation (`a.f32x4Add(b)` versus `a.i32x4Add(b)`) because a
`V128` itself carries no lane type, exactly like the wasm instructions
underneath — and carries no builtin operators for the same reason, so a
program may define its own over raw vectors (`impl Add for V128`, the
operator-overloading section's record; std's raw surface takes none, since no
single family answers what `+` on an untyped vector should mean). Its importable wrappers (`f32x4Splat`, `f32x4ExtractLane`, the
whole instruction inventory) live in `std/simd/raw` — the escape hatch for
tuned kernels, the compiler's own probes and the instruction-coverage tests,
not the recommended spelling of anything. The bitcast bridges
(`v.asF32x4()` and a family value's `bits()` back) move values between the two
tiers with no instruction.

Window loads and stores move whole vectors between memory and locals:
`Array[f32].loadF32x4(i)` / `Array[i32].loadI32x4(i)` index ELEMENTS (one 4-element
window per access), the `Bytes` twins index BYTES (one 16-byte window), and each
store is the same law in reverse. The slice views ride the same windows:
a `Slice[f32]`/`Slice[i32]` element view indexes 4-element windows, a `Slice[byte]`
view indexes 16-byte windows (and carries both lane families — its elements are
bytes), each checked against the view's own length with the same record. Checked windows trap exactly like element access
when the whole window does not fit (`i + 4 <= len`, `b + 16 <= lenBytes` — same trap
kind, the failing index and the length in the record), and the ordinary range
analysis elides the check where a loop proves the whole window in range (sliding
`while p < n - 4` shapes; a stride-4 block loop keeps its checks by the analysis's
wrap-safety law, which is what the `*Unchecked` escape-hatch spellings — the
element-access hatch's own law — are for).

Beside the scalar element families, the group-element windows admit the
two-scalar inline groups: an `Array` or slice view over a value struct
whose flat members are exactly two of the family's own element scalar
carries that family's window methods with the element's packed bytes as
the lane words in member order — `F64x2`/`I64x2` over two 8-byte members
(one element per window at stride 16, `i + 1 <= len`), `F32x4`/`I32x4`
over two 4-byte members (two interleaved elements per window at stride 8,
`i + 2 <= len`), the narrow families none — so a load answers the element
whole and a store writes it whole; the complex rows' value structs in
`std/complex` are the published carriers. Every other group shape — mixed
members, a third member, `#[repr(packed)]`, a heap struct — refuses under
the same E0231, and the scalar element families' voices are unchanged.

A vector value — family-typed or raw — is a pure value type, like `f64`: never
boxed, never holding or riding a reference, invisible to the reference counter.
Field layout admits the 16-byte slot, so a vector rides the value placements:
struct fields (value and heap) and tuple elements carry one whole 16-byte member
at its natural alignment, `[T; N]` elements and `Array[T]`/slice elements ride
the inline-group family as the one-member group (one 16-byte slot per element at
stride 16, loaded and stored with `v128.load`/`v128.store`), inline-enum payload
slots admit one under the homogeneous-slot qualification law (a slot position
any variant fills with a vector every variant reaching it fills with a vector;
mixed spellings keep the boxed layout) so a `match` pattern binds the payload,
and closure captures carry one in both the value-copy and boxed-cell forms. The
refusals are the placements whose slot is a reference-sized word or a packed
span — `Map`/`Set` members and `#[repr(packed)]` struct fields — plus every
carrier that would box or point at one (`Weak[T]`, a `dyn` box). The host
boundary refuses a vector in both directions: no `extern` parameter or result,
no `pub fn` export signature (a member of an exported type included — the lane
fields cross as scalars instead), no print and no string interpolation (the
lane read `a.lane(0)` is how a lane reaches text). Hot loops stay
allocation-free: locals, rho function parameters and returns, and the operand
stack between them carry the value, and every operation still lowers to ONE
wasm SIMD instruction (the `0xFD` opcode space) over v128 locals with no
runtime call anywhere. A host that cannot run the fixed-width SIMD
proposal fails before instantiate: `simdSupported()` (the compiler's host
helper) validates a tiny probe module containing a v128 operation, and
`instantiateRho` refuses a module the engine cannot validate with a named
`RhoSimdUnsupported` error instead of the engine's bare compile failure.

Determinism: per-lane IEEE operations are exact — each lane computes what its scalar
twin computes. Reassociation is the one law that does NOT carry over: a sum
reassociated across lanes or over a loop (`(a+b)+(c+d)` versus `((a+b)+c)+d`)
rounds differently from the scalar left-to-right order, so a reassociated SIMD
reduction is not bit-identical to its scalar twin; code that needs the exact scalar
order keeps the scalar loop, and everything else is deterministic run for run.

The compiler also vectorizes ordinary scalar loops on its own — the third way
to width, and the one most loops should take. A counting loop whose bound is a
collection's length (`while i < a.len()`, `n` read once before the loop, a
slice view's own length word included) and whose body is pure element-wise
computation rewrites into a windowed main loop over 4-element (or 2-, or
16-byte) windows plus the original loop as the scalar tail: the element-wise
map over `Array[f32]`/`Array[f64]`/`Array[i32]`/`Array[i64]`, `Bytes` and
`Array[byte]`, slice windows, the wrapping integer and lane-blind bitwise ops,
the lane-exact float chains, and the exact-order reductions (`total += a[i]`
and its `-=`, `*=`, min/max spellings — the lanes chained onto the accumulator
in the scalar order, so every accumulation is bit-identical to the scalar
loop). The guarantees the rewrite keeps: a widening that would trap earlier,
change overflow behavior, drop an element's ownership or reorder observable
effects refuses; integer division and remainder stay scalar (no per-lane trap
parity); a build without the `simd` feature compiles byte for byte the scalar
shape. The recording follows the bytes, not the source's spelling: a default
build whose loop the rewrite widens carries v128 bytes, so its `rho_abi`
section records the `simd` tier even though the source named no SIMD type.
A loop that stayed scalar is never a mystery: `rho build
--vectorize-report` (or the `[build] vectorize-report` key) prints one line per
candidate loop — the vectorized ones with their window width and lane family,
the refused ones with the reason. The report is diagnostic only; the compiled
bytes are identical with and without it.

The std library rides the same law at the routine level. The hot routines —
`audio/dsp`'s FIR `convolve`, `audio/audio`'s `resample`, `graphics/image`'s
BT.601 converts — carry an accelerated arm beside their scalar twin under
`#[cfg(simd)]` / `#[cfg(not(simd))]`, and a pair lands only when the accelerated
arm agrees with its scalar twin bit for bit on EVERY input, no shape asterisk:
the FIR walks the scalar loop's own ascending-tap order over a zero-padded
signal, the resampler carries each frame's position-truncation-fraction-blend
chain lane for lane through the scalar loop's own operations, and the integer
converts wrap identically in any association. A walk whose SIMD shape would
reassociate or scatter — a dependency chain one sample deep (the one-pole
envelope, the biquad), a gather no window load spans (the FFT's two arrays) —
stays scalar: the library refuses it, because a lane split of a chain is a
different function. Each pair's pin holds both arms to the same naive in-code
reference, and the capability matrix reads a unit that carries an accelerated
arm as needing `simd` at the source level — the build's feature list picks the
arm, and a build without it runs the bit-identical scalar twin.

### Composite types

- `struct Name { field: T }`, with mutable and nested fields, including generic
  `struct Name[T]`. A `value struct` (below) is the same declaration with one
  leading modifier: the struct stores inline instead of on the heap. A struct
  literal may end with the struct update `..base`:
  `P { x: 7, ..base }` — the base expression must have the SAME struct type
  (nominal identity, not a conversion), the listed inits evaluate first in written
  order and override, and every unlisted field copies field-wise from the base,
  which is read, never consumed (a heap field copies the way `base.field` reads
  do). `P { ..base }` with no listed fields is the plain field-wise copy. The
  base may be any expression, a call included: an API hands its knob defaults
  over as a function result for the literal to override, so one immutable
  literal (`Spec { prec: 3, ..spec() }`) names exactly the knobs it departs from.
  Inside a struct literal (and a struct update's listed fields), a field may be
  written PUNNED: a bare identifier `field` means `field: field`, the field name
  bound to the in-scope value of the same name — `Vec3 { x, y, z }` spells what
  `Vec3 { x: x, y: y, z: z }` spells, and the two forms mix freely in one
  literal. The scope law: a pun needs the name to resolve as a binding in scope
  (a local, a parameter, a first-class function) — the pun IS the longhand copy,
  so the field's ordinary type check applies to that binding, and a bare
  identifier that is neither a field of the struct nor a binding in scope is one
  pointed diagnostic (`'z' is not a field of struct 'P' and there is no binding
  'z' to pun`), never a cascade. Struct patterns keep their own shorthand (a
  bare field binds a NEW local), so the two bare-identifier forms never meet.
  Canonical form: punned and longhand are both accepted input and the formatter
  preserves the written form — a punned field prints punned, and longhand
  `x: x` does NOT normalize to `x` (matching rustfmt; the pun is sugar whose
  lowering is byte-for-byte the longhand's, so neither spelling outranks the
  other on the page).
- `enum Name { Variant(T, U), Empty }`: a variant carries zero, one or several payloads.
  Enums can be generic (`enum Tree[T]`) and recursive. An enum lives on one of two
  layouts: an enum whose every payload is a non-heap type and whose widest variant
  fits beside a tag word is stored INLINE (a group of plain locals — see "Inline
  enums: the two-layout law" below), and an enum carrying any heap payload stays
  on the boxed layout (an RC-managed pointer).
- Tuples `(T1, T2, ...)`: anonymous fixed-size products with at least two elements.
  The type is written `(i32, string)` in every type position — parameters, returns,
  `let` annotations, struct fields, enum payloads, generic arguments (`Array[(i32, i32)]`).
  Elements are positional (`t.0`, `t.1`, `t.1.0` chains included); the index
  must be an integer literal, and an out-of-bounds or non-numeric index is a compile
  error. Tuples are immutable — no field assignment, even on a `let mut` tuple; a new
  tuple replaces the old one whole. There are no single-element tuples: `(x)` is just
  `x`, and `(x,)` is a syntax error. Underneath, a tuple is an anonymous struct: same
  heap layout, same reference counting, same drop dispatch.
- Traits: `trait Name { fn method(self) -> T; }` and `impl Name for Type { ... }`. Method
  calls are resolved at compile time (and a call the receiver's surface cannot answer
  resolves over the imported units' free functions — the sugar law in the modules section's Imports),;
  impls are written for concrete types or over the bare
  parameters of a generic type (`impl Draw for Wrap[T]`), and an impl carries exactly
  the trait's requirements — a method the trait does not declare is refused at the
  impl (E0234) and belongs in an inherent one. Every call site devirtualizes:
  each instantiation calls its concrete impl directly. For erased dispatch a concrete
  value can be boxed behind a `dyn Trait` trait object — see the generics section's Dynamic
dispatch.
  The predefined operator traits (the
  generics section) ride the same machinery: `impl Add for Vec2
  { ... }` needs no trait declaration of the language user. A trait's name is not a type:
  it is written after `impl`, in a bound or after `dyn`. Where a type is expected
  (`fn area(s: Shape)`), the checker reports it and names both spellings, `dyn Shape`
  and `[T: Shape]`.
  A trait method carries no `pub` modifier and shares the trait's visibility: `pub`
  belongs on the trait declaration and makes the trait and its methods part of that
  trait's public surface, a trait impl's method implements the requirement and takes
  no modifier, and only an inherent impl's methods spell `pub` for exported access
  (an `ext` block's methods keep theirs). The built-in operator traits (`Eq`, `Cmp`,
  `Add` and their kin) are public traits whose methods are public through the trait.
  `pub` on a trait method or a trait impl's method is refused by the parser's pointed
  diagnostic (E0100), which names the fix — delete `pub` here, or spell `pub` on the
  trait declaration if the trait is meant to be public — and the language server
  offers the quick fix deleting the modifier.
- Trait bounds: a generic function declares what it needs from its type parameters with
  `fn draw[T: Shape](x: T)` (several traits with `T: Draw + Hashable`), and a generic
  struct or enum bounds its own parameters the same way (`struct Box[T: Draw]`). At each
  instantiation the concrete type argument must have an `impl` of every bounded trait —
  the predefined operator traits counting the compiler's own builtin half as that impl
  for the primitive types, exactly where the trait's operator is defined (the generics
  section's satisfaction law) —
  re-checked at every call site, so recursion and generic-calling-generic re-check the
  bound per instantiation. Inside the body, a method call on a parameter declared with a
  bare type parameter must be provided by one of that parameter's bounds, and it dispatches
  statically to the impl of the concrete type the parameter was instantiated with. A
  bound may name an imported trait qualified, like every imported type: `T: json.ToJson`.
- Synthesized impls: the compiler writes impls the way it writes the Show printer —
  the synthesis lives in the compiler, never in a source-level expansion (the
  generics section's operator-traits law). The json tree contracts live beside
  the `Json` type in std/json as ordinary traits: `trait ToJson { fn toJson(self) -> Json; }`,
  and `trait FromJson` whose one method is a conversion like `From`'s — the impl header
  names the type and `fn fromJson(v: Json) -> Result[T, JErr]` takes no `self`. A
  `.toJson()` call, a `T: json.ToJson` / `T: json.FromJson` bound, or
  `json.parseAs[T](text)` materializes the compiler-provided impl for the concrete type
  the first time the program needs it, one function per type, never-needed costing
  nothing; a user `impl` (either trait, written over any declared type) always wins,
  and a generic type's impl is synthesized per instantiation. The shape is a law, not
  a choice: a struct's field names are the keys written in key order, `Option` is
  nullable, a payload-less enum variant is the string of its name, a payload variant is
  a `{"tag": Name, "values": [...]}` object, tuples and arrays are arrays, and
  serialize∘decode∘serialize is a fixed point; a member with no tree form (a `Map`/`Set`
  — a table's member order is its history, not a document law — a `Weak`, a function
  value, a fixed array) leaves the type without impls and refuses at the call site.
- Inherent impls: `impl Name { ... }`, including generic `impl Name[T] { ... }`.
- Weak references: `Weak[T]`, created with `Weak.new(v)` and turned into an `Option[T]`
  with `w.upgrade()`.
- Function types `(A, B) -> R` and `() -> R`, and closures (the statements section). A bare function
  name used as a value is a reference to that function.

### Built-in generic and collection types

- `Option[T]` (`Some(T)` or `None`) and `Result[T, E]` (`Ok(T)` or `Err(E)`), with
  `?` to return the failure to the caller. On a `Result` operand `?` unwraps any
  payload — primitives and aggregates (`string`, `Array`, structs, `Map`) alike —
  exactly once per path: the success binding owns the payload, the error return
  drops the rest. On an `Option[T]` operand in a function returning `Option[R]`
  the same operator rides same-kind: `Some(v)` unwraps to `v`, `None` returns
  `None` — the Result lowering's early-return shape with no `From` involvement,
  and `R` independent of `T` (a missing search answers the caller's own None).
  When the operand's error type differs from the enclosing function's, `?` converts
  through the project's `From` impls: `impl From[E] for F { fn from(e: E) -> F { ... } }`
  — the source type on the trait name, one `from` method taking `e: E` (no `self`)
  and returning `F`, one conversion per pair — lifts the operand's error into the
  function's before the early return, once per crossing, at the boundary the impl
  was written for. The impl's method registers, checks and lowers like any other
  function — its body may use `?` itself, and closures inside it capture as
  usual; the lowering inserts exactly one `from` call on the error path, so a
  heap payload moves through the bridge with the ordinary reference-counting
  discipline. Without a `From[E] for F` impl in scope the `?` diagnostic names
  both types and the header that would bridge them (`no From[E] for F`). The
  Option↔Result conversions (`?` on `Option[T]` in a `Result`-returning function
  and the reverse) are not part of this law: the refusal names both kinds — the
  operand's and the function's return — and states that `?` does not convert
  between them. Both carry a
  builtin method surface beside the `match`/`?` vocabulary, resolved like the
  collection methods:
  - `isSome`/`isNone` (Option) and `isOk`/`isErr` (Result) answer `bool` from the
    variant tag; the receiver keeps its value.
  - `unwrap()` (Option) answers the Some payload or ends the run: on `None` it
    fills the kind-8 trap record — the fixed pool message "unwrap on None" and
    the call site as the reported position, no value interpolation — the
    assertion family's trapping law, not `unwrapOr`'s defaulting one, because a
    heap payload has nothing honest to default to. Method form only, and Result
    has no `unwrap` (`unwrapOr`/`mapErr`/`isErr` are its vocabulary).
  - `unwrapOr(fallback)` answers the payload on the carrying variant and the
    fallback on the other. The fallback is checked against the payload's type, and
    the receiver keeps its value — `m.get(k)` bound once can be asked twice.
  - `okOr(err)` (Option only) answers `Ok(v)` on the carrying variant and `Err(err)`
    on `None` — the Option-to-Result bridge, so `?` in a Result-returning function
    carries an absence out as a failure. The argument is an ordinary value (always
    evaluated, like `unwrapOr`'s fallback) and its own type is the answer's error
    type; Result has no `okOr` (its error payload is already there — `mapErr`
    re-renders it).
  - `map(f)` applies a one-parameter function to the payload and rebuilds the enum
    around the answer (`Option[R]`, `Result[R, E]`); `mapErr(f)` (Result only)
    re-renders the error payload and keeps the ok value; `andThen(f)` chains a
    function whose return is itself the same builtin enum, propagating the absent
    arm's payload unchanged (`Err(e)` stays `Err(e)`). The function is a closure or
    a first-class fn; `unwrapOrDefault` has no place here — rho has no `Default`
    law a heap payload could default to. Every method lowers through the ordinary
    call/alloc machinery (`?`'s own shape): heap payloads ride the reference
    counter, and a temporary receiver dies the way it would after `?`.
- The **error context**, `error.Context[E]` (std/error): an ordinary library
  type — `struct Context[E] { msg: string, inner: E }` — that names WHERE an
  error passed through. `err.context("reading config")` wraps the error side
  of any `Result` in a fresh Context carrying the site's message and the
  original error as `inner` (an `Ok` flows through untouched); `Show` prints
  newest-message-first — `"reading config: Missing"` — so a chain of wraps
  reads as the path the error took, and the method spelling rides the same
  unit-method sugar any imported unit's free function does: `r.context(msg)`
  is `error.context(r, msg)`, no compiler involvement. `?` composes with the
  wrap through the ordinary `From` surface above: a same-typed Context
  propagates untouched (`stage().context("staging")?` inside a function
  returning `Result[T, Context[E]]`), and a Context-wrapped error lifts into
  the caller's own Context-typed error the way any error does — one
  `impl From[Context[E]] for Context[F]` written the ordinary way. Because
  the type is a library struct, `context` is always in scope only when
  `std/error` is imported; nothing about the wrap is built into the
  language, and the inner error stays matched-able through the Context's
  field at any depth.
- `Array[T]`: a growable sequence (`push`, `pop`, `get`, `set`, `len`;
  `getUnchecked`/`setUnchecked` are the same two accesses with the bounds check
  removed — out of range they are undefined within the sandbox). The additions:
  `insert(at, v)` slides a value into the index (elements shift up, `at == len`
  appends, an index outside 0..len traps with the element-access bounds record);
  `removeAt(at)` removes and returns the element at `at` (the tail slides down; an
  index outside 0..len-1 traps with the same record — an empty array included,
  pop's own empty law generalized to the index spelled); `contains(v)` and
  `indexOf(v)` walk the array under the builtin element equality (`indexOf`
  answers -1 when absent); `first()`/`last()` answer the end elements as
  `Option[T]` (None for an empty array); `clear()` drops every element and keeps
  the capacity; `truncate(n)` keeps the first n, with n clamped into 0..len (the
  std clamp law — it never traps and never grows). Two arrays compare equal with
  `==` under the element law the statements section's operators spell.
- `Map[K, V]`: a hash table (FNV-1a over open addressing). `get` returns `Option[V]`;
  `getOr(key, fallback)` answers the value when `key` is present and `fallback` when it
  is not — the hand-rolled `m.get(k).unwrapOr(fb)` shape in one call, with the fallback
  an ordinary argument: always evaluated, on a hit included (rho has no lazy arguments).
  `getOrInit(key, build)` is the lazy twin: `build` is a `fn() -> V` called only on a
  miss, its value stored under `key` and answered; on a hit the stored value comes back
  and `build` never runs. `set(key, value)` stores `value` under `key` — an existing
  key's entry is overwritten IN PLACE: the entry keeps its slot, its key and its
  position, and only the value word moves. `has`, `remove` and `len` are the other
  operations, and `remove` returns whether
  the key was present. `keys()` returns an `Array[K]` and `values()` an `Array[V]`, each a
  snapshot of the live entries; `for (k, v) in map` iterates the live table (the statements
section) —
  the fail-fast rule: a `set` of a NEW key, an `add` of a new element or a removal of a
  present key
  on the same table while a loop iterates it is a
  kind-11 trap ("map changed during iteration") naming the loop; an overwrite of an
  existing key changes no slot the walk visits, so it iterates without a trap. Keys are restricted to `string`, `i32`, `i64`, `byte`,
  `char`, `bool` and `Bytes`. A `Bytes` key hashes and compares by content, like a string
  kind-9 trap ("map changed during iteration") naming the loop. Keys are KEY types:
  `string`, `i32`, `i64`, `byte`, `char`, `bool` and `Bytes` — plus any tuple, struct
  (`value struct` included) or enum whose every member is a key type, `Option` and
  `Result` included. A composite key hashes and compares through a member walk the
  compiler synthesizes for the type (strings and `Bytes` by content), and an insert
  stores a deep copy, so mutating the caller's object afterwards leaves the entry
  reachable only under its old content; iteration yields the stored copies. That
  walk and the structural `Eq` the compiler synthesizes for the same type spell
  the same member sequence, so a composite key's `==` (synthesized, or no impl
  at all) and its table probe agree by construction — a value that can key a
  table is a value `==` can compare, under one law. A type
  with a user `impl Eq` is not a key — its equality and the table's field-walk hash
  could disagree, and E0219 says so with the reason — and neither are floats (a
  float's bit pattern is not its value), `dyn`, closures, `Array`/`Map`/`Set`,
  `weak`, `Slice`, `V128` or a shape that reaches itself through its members. A
  `value struct` key rides the table boxed member-wise (the `keys()` snapshot cannot
  hold a group, so such a table iterates through `for` rather than `keys()`). A
  `Bytes` key hashes and compares by content, like a string
  key; `Bytes` are mutable, so pushing to a key already in a table leaves the entry
  reachable only under its old content.
- `Set[T]`: the same hash table under the same key restriction, with `add`, `has`,
  `remove` and `len`. A `for` loop iterates its live elements under the same
  fail-fast rule as a map loop.
- `Bytes`: a growable byte buffer (`push`, `get`, `set`, `len`; `getUnchecked`/
  `setUnchecked`, the same law as `Array`'s). A `for` loop yields its
  bytes; `set` (and the `b[i] = v` sugar) overwrites one byte in place, storing the
  value's low eight bits — the same store `push` writes with. Two buffers compare
  equal with `==` exactly when their lengths match and every byte pair matches —
  bytewise, the hash tables' own key comparator.
- **Typed scalar loads and stores over byte storage.** `Bytes`, `Array[byte]`
  and a `Slice[byte]` view answer `loadI8`/`loadU8`/`loadI16`/`loadU16`/
  `loadI32`/`loadU32`/`loadI64`/`loadF32`/`loadF64` and the `store` twins at a
  BYTE offset — the numeric stack's byte-stored dtypes (int8, uint8, int16,
  uint16, the 8-bit floats, the 4-bit formats) read and write their cells
  through these instead of byte-shift assembly. The offset is a byte offset on
  every carrier (on a `Slice[byte]` it names the first byte INSIDE the view;
  the view's own length is the bound), the bytes are little-endian by the wasm
  memory law, and every access lowers to exactly ONE wasm load or store
  instruction — a buffer's data starts 8-aligned, so a typed array over a
  whole buffer is aligned, and any byte offset is legal: the wasm memarg
  alignment is a hint, never a promise, so the same one instruction serves the
  offsets 0, 1, 3 and 7 alike. The whole width must fit the byte length
  (`off + width <= len`); a width ending exactly at the last byte succeeds and
  one crossing it traps with the index-out-of-bounds record naming the offset
  and the length. The narrow forms widen exactly as their names say
  (`loadI8` sign-extends, `loadU8` zero-extends into `byte`); each has an
  `*Unchecked` twin — the same one instruction with no check — and the stores
  demand a mutable receiver. The carriers refuse everywhere else: a word-wide
  array's element slots are its element's own (`Array[i32]` has no `loadI32`),
  and an element view answers only its own element's windows. No packed
  `Array[i8]`, `Array[i16]` or `Array[u16]` joins the language — the narrow
  scalar arrays keep their word-wide layout (four bytes per element slot), and
  the numeric stack does not use them for storage: it stores those dtypes as
  bytes. No 8-bit float scalar type joins either (`f8e4m3` and friends are
  library marker types, not types of the language).

### The deep copy: `x.clone()`

The compiler suite's clone-synthesis pins and the `tests/examples` clone
suite hold the laws below. The companion Eq and Cmp synthesis rides the
statements section's operator law and the generics section's operator traits.

Assignment is the retain: `let y = x` binds the same object and raises its
count, so a composite value has no way to answer an independent copy on its
own. `x.clone()` is the deep copy — the explicit question — and the answer
shares no heap object with `x`: a write to one never reaches the other.

`Clone` is a compiler-provided trait (`fn clone(self) -> Self`, no
declaration to write, a user `trait Clone` refused as a duplicate), and an
`impl Clone for T { fn clone(self) -> T { ... } }` needs no trait of its
own. With no user impl, the compiler synthesizes the deep copy on demand,
exactly as it synthesizes a Show printer or a structural `Eq` walk: the copy
exists only where the program asks for one (a `.clone()` site or a
`T: Clone` bound), one synthesis per type, and a module that never clones a
type pays nothing. A user impl declared anywhere in the module wins — over
the synthesized walk AND over a member refusal: the impl defines what
copying the type means, and may share whatever it likes.

The member law, the shapes the walk accepts:
- every primitive copies (scalars flat; a string's pointer moves with its
  retain — immutable, so sharing IS a deep copy; the alloc log shows the
  retention: a string never allocates twice);
- `Array[T]`, `Map[K, V]`, `Set[T]` and `Bytes` copy when their contents do:
  a fresh container presized to the original's length, the elements (a
  map's keys and values both) cloned member-wise into it, a `Bytes` buffer
  rebuilt byte by byte;
- a heap struct, enum (the boxed layout) or tuple rebuilds member-wise in
  declaration order, every composite member dispatching through its own
  `clone` (user first, synthesized on demand — the nested-printer law), so
  self-referential shapes (`struct Node { next: Option[Node] }`) resolve by
  name;
- a `value struct`, a fixed array `[T; N]` and an inline enum are groups of
  non-heap members — their member-wise copy already shares nothing, so they
  copy flat and never refuse a member.

The shapes that never clone, each with the law's own wording at the call
site: closures and function values (the value IS its environment, and
assignment already shares it), `Weak[T]` (a borrow count, not a value —
`upgrade()` to the strong `Option` and clone that), `Slice[T]` (a borrowed
view over a region it does not own — clone the owning collection), a trait
object (`dyn Trait` is `Clone` only when its trait declares `Clone` as a
supertrait, and the supertrait form is not in the language yet — clone the
concrete value before the cast), and a fixed-array receiver (the inline
group's member-wise copy is what every assignment and binding already
makes; `toArray()` is the explicit copy to a heap `Array[T]`).

A field (or enum payload) whose type refuses the walk refuses the owner's
`.clone()` naming the member and the two ways out: write a user `impl Clone`
for the owner (taking over the copy), or change the member's type. The
builtin collections refuse with the element wording (their names name no
declaration, so the impl route is the element type's alone). The editor
surfaces ride the same truth the compare walks publish: the checker's
`cloneDefaults` set answers the `clone` dot-completion and hover for the
types a copy was materialized for.

### Collection literals and constructor sugar

- An array literal `[a, b, ...]` builds an `Array[T]`. The element type comes from the
  context when one is written — a `let` annotation, a parameter, a return position — and
  otherwise from the first element; every remaining element must have that same type
  (there is no heterogeneous fallback, and a mismatching element is reported against
  its own position). An empty `[]` with no expectation rides the same default
  `Array.new()` has (`Array[i32]`), so the two spellings stay interchangeable.
- A map literal `{k: v, ...}` builds a `Map[K, V]` — the key type follows the same
  rule (context first, first key otherwise, key types only — the same law `Map`'s annotation has), the value type
  likewise. Entries insert in written order through the same operation `m.set(k, v)`
  performs, so a repeated key leaves the last write in the map. The empty `{}` is the
  empty map: under an expectation it takes that `Map[K, V]`, without one it rides
  `Map.new()`'s default (`Map[i32, i32]`).
- A set literal `{a, b, ...}` builds a `Set[T]` — element type by the array rule —
  inserting through the same operation `s.add(v)` performs, so duplicates dedup the way
  repeated adds would. A one-element set keeps a trailing comma, `{ x, }`: without it
  the braces read as a block with a tail. The empty set has no literal — write
  `Set.new()`.
- Literals are expression forms everywhere an expression is allowed (arguments,
  returns, right-hand sides, `if` conditions — a leading `[` cannot start any other
  expression, so it is never ambiguous). A `{` that leads a STATEMENT keeps its block
  meaning: statements, labels and a tail — a map or set literal rides through a `let`,
  an argument or a return. A match arm body's braces stay a block for the same reason
  (an empty arm `None => {}` is the long-standing "do nothing").
- Lowering is exactly the builtin sequence: `[a, b]` is `Array.new()` plus one `push`
  per element in written order, `{k: v}` is `Map.new()` plus one `set` per entry,
  `{a, b}` is `Set.new()` plus one `add` per element — same runtime calls, same
  reference-counting discipline, same traps, so the two spellings are interchangeable
  (the compiled insert logic is byte-identical; see the `lit/*` probes).
- Constructor sugar: `Array.new()`, `Map.new()`, `Set.new()`, `Bytes.new()` and
  `Weak.new(v)` are static-call spellings on the builtin type names — the only
  spellings the collections have. `Weak.new(v)`'s bare twin (`weak_new()`) is a runtime
  primitive that resolves only inside the standard library's own files
  (spec/internals/primitives.md), so the sugar IS the user surface. The element/key/value types
  come from the context's expected type (`let m: Map[string, i32] = Map.new();`), with
  the same `i32` defaults the constructors fall back to — or the site pins them with
  an explicit type-argument list (`Map.new[string, i32]()`, `Array.new[T](n)`;
  `Bytes` takes no type arguments), which is the zero-sample spelling when no
  expected type exists. The sugar applies only when the
  receiver names no local variable: a binding shadowing a type name keeps its meaning.
- `Bytes.new(n)` preallocates: a fresh buffer with length 0 whose data area is sized
  for `n` bytes, so the next `n` appends never reallocate (the growth still doubles
  the capacity, which now starts at `n`). Counts below the plain form's 8-byte
  starter — including zero and negatives, the checker pins `i32` not sign — clamp to
  that same starter, so the growth and free-list behavior stay exactly the plain
  form's. The capacity itself is not observable from rho code; it shows in peak
  memory (see the `bytes/new-cap-page-claim` probe).
- The collection constructors carry the same one-argument form, one law for the
  family. `Array.new(n)` is a fresh, EMPTY array — rho has no default value for a
  generic `T` to fill it with — whose buffer is sized for `n` appends before the next
  growth: the `Bytes.new(n)` law at the plain form's 4-slot starter. `Map.new(n)` and
  `Set.new(n)` pass a capacity HINT, not a length: the table pre-sizes to the
  next power of two at or above `n` slots (never below the plain form's 8-slot
  starter), so building a known-size table skips the doubling chain while the
  growth law, the entry placement and the behavior with fewer or more elements
  stay the plain form's own — wherever the plain form's chain
  reaches the same table, the walk order is the plain form's. A
  larger-than-the-chain hint can place entries in different slots:
  hash-table order remains deliberately unspecified, and value identity always
  holds. Counts below the
  starter — including zero and negatives — clamp to it exactly as `Bytes.new(n)`
  clamps. Capacity is never observable from rho code; it shows in peak memory and
  time (see the `array/new-cap-page-claim` and `map/new-cap-hint-identity` probes).
- The fill constructors give the family its two-argument forms, one sharing
  law. `Array.new(count, fill)` is a length-`count` array whose every slot
  holds `fill` — the value evaluates ONCE (in written order, after the
  count), so `fill`'s type must be value-semantic or immutable: scalars,
  `byte`, `char`, `bool`, `string`, tuples and enums (`Array.new(n,
  None)` is fine — the slots share the one enum object, and neither
  a string, an enum nor a tuple exposes a way to mutate it in place). A
  mutable reference type — struct, `Array`, `Map`, `Set`, `Bytes`, `dyn` —
  refuses with the fix named: `'Point' is a mutable reference type: every
  slot would alias one object; build the elements with Array.new(n, fn(i) =>
  …)`. That tabulate form is the second overload: `Array.new(count, fn(i) =>
  …)` calls the function once per index `0..count` — a light closure (which
  infers `i: i32` and the element type from the context's expected array), a
  typed closure, or a first-class fn value — so each slot is a fresh value
  and no slot aliases another. `Bytes.new(count, fill)` is the same law at a
  byte: a length-`count` buffer painted with `fill` in one bulk fill. A
  count here is a LENGTH, not the one-argument forms' capacity hint:
  `count < 0` traps with the kind-10 record (the count as computed, the call
  site as the reported position), `count == 0` is empty, and the lowering
  allocates exactly the buffer the count names — the fill form is one
  allocation, no per-element growth (the `array/new-fill-law`,
  `array/new-tabulate-distinct`, `bytes/new-fill-law` and
  `array/new-negative-count-record` probes hold all of it). Signature help
  names the first parameter `capacity` in the one-argument forms and `count`
  in the two-argument forms.

### Indexing sugar

Element access has an indexing spelling: `a[i]` reads and `a[i] = v` writes, compound
forms included (`a[i] += 1` reads, computes and writes back). Each spelling lowers to
the exact builtin the equivalent `.get(i)` / `.set(i, v)` call carries, bounds-checked
the same way, with the whole `a[i]` expression — not the call — as the reported trap
site. The explicit opt-out from that check is the `getUnchecked(i)` /
`setUnchecked(i, v)` pair on `Array[T]` and `Bytes`: the same shapes with no check
emitted, so an out-of-range access there is undefined within the sandbox — it may
read garbage, corrupt the heap, or trap.
Reads work on `Array[T]` (yielding the element) and on `Bytes` (yielding a `byte` —
the same value `.get(i)` and `.getUnchecked(i)` answer); writes on both — a `Bytes` write stores the value's low eight bits, so a
compound form wraps at the byte edge exactly as `push` does. Like `set`, an index write
needs no `mut` on the binding holding the collection: the array or buffer object itself
is what mutates. Maps, sets and strings take no index: the diagnostics name their
accessors instead (`m.get(k)` / `m.set(k, v)`, `s.has(v)`, and for strings `for..in`,
`s.charAt(i)` for one character or `s.byteAt(i)` for one byte), and indexing any other
type is rejected outright.

A field write through an index path compiles. `items[0].n = 5` over a
`let mut items: Array[Item]` is a real assignment: the index expression
over a mutable, place-addressable base — a
`let mut` Array-of-struct binding, a field chain over one (`grid.rows[i]`
with the root `let mut`), or another index (`outer[0][0].v`) — yields a
PLACE, and the write mutates the shared element object itself: load the
array place as a borrowed read, bounds-check the index (the ordinary get
site's kind-1 record, the indexing expression as the reported trap site),
read the slot's pointer, and store through it. No copy-out/copy-in: an alias
taken before the write reads it, and every step on the chain performs zero
RC operations (the mut-self borrowed-receiver law extended over index steps;
the whole heap field overwrite `items[0].inner = Inner { ... }` releases the
element's old field reference exactly once). The compound forms (`items[0].n
+= 1`) and a value-struct field of the element (`items[0].cells[1] = 22`,
the fixed-array member write at the element's own inline words) ride the same
place. The write's mutability law is the field law's: the chain must reach a
`let mut` binding, and the voice names it (`cannot assign to field of
immutable variable 'items'; change its declaration to 'let mut items'`).
Genuinely value-shaped chains stay refused with the cause named (E0208, the
assignment family): a call result (`make()[0].n = 5`), a literal, and every
element read that comes back by value — a slice view's element, a scalar or
string element, a Map lookup. Mut-*method* calls through an index step stay
refused (E0217's receiver law: the borrowed-receiver surface does not
traverse collections).

The one element read this place law does not underwrite is the struct-array
lever's own: over an `Array[S]` whose plain-struct elements ride the inline
strided storage (no per-element heap object, the lever's twin-home law), the
index read `a[i]` hands out a FRESH boxed twin — a new heap object holding
the element's member words copied out, its heap-field handles dup'd — and a
field or place write through a binding that holds the twin (`let mut p =
a[0]; p.x = 5;`) mutates the copy alone. Elsewhere a plain struct is a
reference type (`let y = p; y.f = v` mutates p's object), so the spelling
reads as an element write; the checker refuses it at the write rather than
let the mutation die unseen (E0218, the unboxed twin write family), naming
the read the twin came from and the two ways out: the round-trip place
(`a[0].x = 5` — the paragraph above's own shape, which lowers as one
get-box, the field write, and the set-decompose), or the explicit copy when
a scratch value is what you meant (`let mut p = a[0].clone();`). The
compound forms and the `.get(i)` spelling are the same read and refuse the
same way; a write past a re-binding is judged by the new value (another
index read is another twin, anything else is no twin); a descent through the
twin's heap-typed fields reaches shared pointees (`o.inner.v = 9` — the
handle word the twin copied names the same object the element's slot does)
and stays legal, as does every write through a boxed-array read (the slot's
shared element object) and every member write on a value-struct array's
group copy (the value law's own).

Two more shapes hold the same twin and refuse the same way. The `for`
loop's element bind runs this read once per iteration — the loop variable
owns a fresh boxed twin each round, the same allocation the spelled read
makes — so `for mut v in a { v.x = 9; }` writes the round's twin and the
element never sees it; the refusal names the bind and its two ways out:
the loop's index bind with the in-loop indexed place (`for mut i, v in a`
then `a[i].x = 9` — the place paragraph above already underwrites), or a
clone mutated as the scratch it is (`let mut c = v.clone();`). And a
mut-method call whose receiver resolves to the twin — plainly (`p.bump()`),
or through a chain of the twin's own inline words (`p.g.bump()` over a
value-struct field, whose group-ABI write-back routes through the twin's
own words) — hands the callee the twin's object, so its mutations die with
it; the refusal names the call and its ways out: the in-place writes the
round-trip place spells, or an explicit copy mutated and stored back
(`let mut c = a[0].clone(); c.bump(); a[0] = c;`). A descent through a
heap-typed field keeps the receiver honest too (`o.inner.grow()` writes
the shared pointee) — the same walk judges the call that judges the write,
and an unjudgeable chain stays silent. One sibling shape is NOT a twin:
`pop` moves the last element's words into a fresh box and retires the slot
(beyond the new length, unreachable), so the popped binding is the value's
only home — `let mut p = a.pop(); p.x = 5;` is the ordinary owned-object
write, visible through the binding and its aliases, and the checker never
fires there. And one sibling shape the bind law deliberately stays silent
on: a `for` over a SLICE view of such an array boxes a fresh twin per step
too, but the in-place fix the refusal would name has no spelling there —
the view's element read comes back by value and is no place (E0208 owns
that refusal) — so the slice bind stays unmarked rather than fire a
refusal whose fix the program cannot write.

A user type joins the surface with the `Index` trait, a compiler-provided
declaration (a user `trait Index` is rejected as a duplicate) the impl needs no
trait of its own:

```rho
impl Index for Grid {
  type Item = i32;
  fn get(self, i: i32) -> i32 { ... }
  fn set(mut self, i: i32, v: i32) { ... }
}
```

`grid[i]` dispatches to the impl's `get` and `grid[i] = v` to its `set` — the read
and the write lower exactly as the written `grid.get(i)` / `grid.set(i, v)` calls do,
the compound forms reading, computing and writing back. The element is the trait's
associated type, so the read answers exactly the type the impl binds (`type Item =
i32;`); a generic template (`impl Index for Grid[T]`, binding `type Item = T;`) covers
every instantiation of the type, and a body bounded by the trait (`fn first[T: Index](m:
T) -> T.Item { m[0] }`) reads through the bound, the same static dispatch every bound
method call takes. The write is a mut call — a `let mut` root required, the one
mutability law every write through a binding obeys — and the read needs none, exactly
as the built-ins read. The trait's associated member keeps `dyn Index` out of the
language: dispatch stays compile-time.

`t[i]` is the trapping read. `get` answers `Item` — never an `Option` — so an index
with no honest element traps with its located record, exactly as the built-ins read;
an impl that binds `Item` to an `Option[...]` refuses. The non-trapping read is an
ordinary method the type's author writes — `tryGet(i) -> Option[Item]`,
`getOr(i, fallback)` — never an index form. The types whose `t[i]` already answers
keep the compiler's own surface: an `impl Index` for `Array[T]`, `Bytes`, the fixed
arrays, the slice views, `Map`/`Set` (the lookup stays a lookup answering `Option`)
or `string` refuses.

A bracket may hold a comma-separated list of index expressions: `a[i, j]` reads and
`a[i, j] = v` writes, the compound forms included (`a[i, j] += 1`). One component
that is not a range keeps the single-index meaning exactly; a bracket holding one
range value is the slice view's own form. Two or more components lower to a call of
the receiver's `get` (a read) or `set` (a write) with the components as the call's
arguments in written order — no index array and no tuple is built, whatever the
arity. An `impl Index for T` may declare further `get` and `set` overloads beside
the trait's required single-index pair; a list resolves against the impl's
overloads by the ordinary overload rules — an exact match beats a member reachable
only by widening, and two members reachable only by widening are the ambiguity.
A list no overload takes is refused at the call, naming the candidate signatures
(E0225, the calls-and-overloads family; the fix names the two ways out: give the
arguments types one member takes, or declare the missing overload in the impl).
The required single-index `get` keeps its law untouched: it answers `Item`, never
an `Option`, and traps out of range. A further overload answers the type it
declares and states its own failure law in its documentation, under one refusal
that holds for every index form: no overload's answer is a `Result` or an `Option`
— the impl is refused naming the trait, the overload and the trap law (E0238), and
a read that may fail is an ordinary method. The list form dispatches at compile
time like the single one, and `dyn Index` stays out of the language.

Iterating a hash table visits its entries in slot order, i.e. hash-table order: that
order is unspecified and may change between releases — `keys()`/`values()` and a
`for` loop walk the same order. A `set` on a key the table
already holds updates that entry in place — the entry keeps its slot, so its position
in this order survives value-only updates — and releases the replaced value exactly
once; a key or value taken out beforehand (a `get`'s `Some`, a snapshot-array
element) holds its own reference
and is untouched.

Loops the range analysis proves — counting loops, `for` loops over ranges and
collections, and zip conjunctions (`i < a.len() && i < b.len()`) — run with bounds
checks elided and addresses strength-reduced; fill loops whose integer recurrence
the compiler recognizes (`s = s*a + c` over wrapping `i32` constants) run with the
serial chain broken into groups advanced by the ring constants — every result
bit-identical to the reference, and a shape the analysis cannot prove keeps its
checks.

### Value types: `value struct`

The compiler suite's value-struct pins and the claimcheck probe
`valuestruct/copy-and-scope-law` hold the laws below.

A `value struct Name { ... }` is a user struct stored inline — no heap
allocation, no RC header, no drop-stack entry.
The grammar is one leading modifier on the struct declaration — `value`
before `struct` (a contextual keyword: `value` stays an ordinary identifier
in every other position), fields and methods spelled exactly as in a plain struct — so
there is no new declaration form to learn. The eligibility law: every field's
type must itself be non-heap — `i32`, `i64`, `f32`, `f64`, `bool`, `byte`,
`char`, another value struct — checked at the declaration and again at every
generic instantiation (a `value struct Wrap[T]` instantiated at a heap `T` is
refused at that instantiation, naming the field). A value struct cannot
contain itself, directly or through other value structs — an inline group
needs a finite layout — and a field-less value struct is allowed (it is the
zero-width group, with the plain struct's no-fields warning). `V128` stays
refused inside struct fields until field layout admits 16-byte fields;
that extension is registered, not assumed.

Lowering is exactly the one thing the design named: the struct literal emits
no allocation — the fields land in consecutive wasm locals (one per scalar
member), and every copy (assignment, argument, method receiver) is those
scalars' plain copies. The member order — field-declaration order,
depth-first, nested value structs flattened where the field sits — is one
order the whole pipeline shares: the group's wasm locals, the byte offsets
when a group is embedded inside a heap object, and the parameter ABI. The RC
pass has nothing to balance (the group is non-heap, so every slot follows the
scalar path), the disposal walk never sees one, and the leak check counts
nothing new: a value struct cannot leak because it is never born on the heap.
Deterministic destruction is trivially scope-end — there is nothing to
destroy.

Allowed placements: locals (including deferred initialization and `let mut`
re-assignment), `let mut` member writes (`p.x = v`, and the compound `p.x += 1`,
plus whole-field writes `p.a = q` — the same surface heap structs have),
inline fields of containing objects (a heap struct's value-struct field
embeds the members at the field's offset; `o.a.x = v` stores through the
object pointer at the member's absolute offset), tuple elements (a tuple is
a heap struct, so a value-struct element is inline words inside it), rho
function parameters (the ABI is the flattened members — each field becomes
one wasm parameter in the member order above; instantiations are
monomorphic, so the expansion stays local to the signature), method
receivers (`self` copies field-wise), function, method and closure returns
(the multi-value return ABI: the callee's `return`
pushes one wasm value per member in the member order above — member 0
lands at the operand stack's bottom — and the caller's call collects the
answers into the destination group's consecutive locals, popping top-down,
with ZERO RC operations on both sides; pinned by the compiler suite's IR
scan and the `vsret/return-zero-rc-law` probe), `Array` and fixed-array
elements (one packed group per slot, no header, no RC word per element —
written type and inferred literal alike), enum payloads (a qualifying enum
carries the struct's members
beside the tag, a boxed one embeds them member-wise in the payload slot's
span — the slot model is group-aware), closure captures and method values
(the capture-span law: the env object's capture span
packs the member words under the struct-field alignment rule, the creation
stores them member-wise, every read copies them back out; a `let mut`
capture boxes into a shared cell whose field is the group, and every party
reads and writes it member-wise). The same ABI
carries fixed arrays, opens the operator traits for value structs (`impl
Add for Vec2` makes `a + b` read as math — a trait method returning `Self`
is an ordinary group return), and rides `call_indirect` for closures and
method values unchanged. A heap struct returning through the same ABI is
untouched: its result list stays one `i32`, its `return` one
`local.get` — the wasm type section pins both shapes. Refused, each with a
pointed E0220 diagnostic naming the carrier and the workaround:
`dyn Trait` boxing (a dyn box stores one reference), `Map`/`Set` value
sides (slots are reference-sized words — a `value struct` still keys a
table and rides a `Set` as an element: the key law boxes the group
member-wise), `Weak[T]` (a weak reference needs
a heap object to point at), and the `pub fn` export / `extern` boundary
unless the build states `[abi] canonical = "flat"` (the flat wire carries
the group as its own member expansion — the fields in member order, the
wasm multi-value ABI; the pointer wire keeps the refusal, its wording
naming the flat cure). E0220 is the
family's allocated code. Slices keep their own refusal set (E0222 — a view
cannot ride a slot it would outlive; a slice never captures, never keys a
table, and returns only over a parameter — the parameter law the slices
section below states). Out of scope
for 0.1.x, each named follow-up rather than a commitment: slice returns
over an owner other than a parameter, and `V128` fields (awaiting field
layout's 16-byte admission).
Inline enums are their own section below; their element, capture and
flat-boundary lifts are the section's own law.

### Fixed-size arrays: `[T; N]`

The compiler suite's fixed-arrays pins and the claimcheck probes
`fixarr/inline-copy-and-index-law` and `fixarr/runtime-index-and-show` —
with the compiler suite's runtime-index pins beside them — hold the laws
below.

`[T; N]` is an inline, unboxed sequence of exactly `N` elements — the value
struct's law over `N` same-typed members: the type system interns every
`[T; N]` as an anonymous value struct with
positional fields `0..N-1` (two occurrences of the same spelling share one
interned def, and `typesEqual` stays nominal), and the ONE shared member
order — the group's wasm locals, the byte offsets when the array is a field
of a containing object, and the parameter ABI — carries all of it. Grammar:
`[T; N]` is legal in every type position (annotations, parameters, fields,
generic arguments) — the `[` that leads an expression stays the array
literal, so the two never collide — with `N` a plain positive integer
literal or a constant expression over one (a `const` item, a `const`
parameter of the enclosing declaration, arithmetic over those — `[f64;
SIZE * 2]`, `[f64; N]` under a const parameter; the const-generic
arguments chapter holds the fold, and the projection `[f32; T.CAP]` keeps
its own associated-const reading); the checker folds the expression and
refuses `N = 0` and a heap-typed `T` (the eligibility law's twin: `i32`, `i64`,
`f32`, `f64`, `bool`, `byte`, `char`, a value struct, or another fixed
array, checked at every resolution site including each generic
instantiation). Layout: `N` consecutive locals as a binding; nested arrays
flatten depth-first (`[[i32; 2]; 3]` is six i32 members, element 0's two
first); as a field, the members embed at the packed offsets the shared
alignment rule computes. Value law: pure copy semantics, whole and
element-wise — the move law does not apply, because it exists for shared
aggregates and a fixed array shares nothing. Two same-typed fixed arrays
compare equal with `==` member-wise (the builtin structural law the
statements section's operators spell — since the elements are always scalars or
groups, the expansion is straight-line compares, no loop).

The checker's central rule: indexing is `a[i]` with `i` judged at compile
time when it is a literal and bounds-checked at run time when it is not, on
reads and writes alike. A literal outside `0..N` is a TYPE error — family
E0221, the message naming the length and the valid range — a literal the
compiler can already judge never reaches a runtime trap. A non-literal
index unifies to `i32` and carries the same family's check at the point of
use: the length is static, so the check is one compare against `N` and an
out-of-range value traps (the index-out-of-bounds `__rho_trap` record
naming the index and the length). The lowering picks the shape the receiver
can carry: a group binding of at most 16 elements (the dispatch budget,
`FIX_INDEX_SWITCH_MAX`) dispatches member-wise through an IR switch over
the index, the fallback arm the trap, zero allocation; a receiver the
compiler addresses through a heap object's field path (a fixed-array field
of a heap struct, at any depth, at any length) reads and writes through the
`rho_fix_getg`/`rho_fix_setg` helper family — object, offset, index,
length, stride — with the compare-and-trap inside the helper; the stride is
an explicit argument because a `.field` step below the index narrows the
addressed slot while the stride stays the element's own fact, and a literal
step above a runtime one folds into a flat index exactly (the outer stride
is the inner length times the inner stride). A longer local group (more
than the dispatch budget, no heap root) refuses the runtime index with a
pointed message — a group of wasm locals has no address and no compact
dispatch past the budget — naming the moves: iterate with `for v in arr`,
move the data under a heap object, or copy to a heap array with
`arr.toArray()`. Writes take the same shapes, compound assignment included:
the read-modify-write happens inside the chosen dispatch case or through
the helper pair, the value side evaluated once before either. A fixed-array literal is the array literal spelling under a
`[T; N]` expectation: the element count must equal `N` exactly (the count
is part of the type), and the element types unify the way array literals'
do; without the expectation the same spelling stays the heap `Array[T]`
literal. The repeat spelling `[v; N]` (`[0.0; 16]` is a `[f64; 16]`) builds
the same inline group from ONE value expression evaluated once — `N` copies
of `v`, under the sharing rule the `Array.new(count, fill)` constructor
carries: a value-semantic `v` is the everyday case, a mutable reference
type refuses with the same aliasing diagnostic naming the constructor as
the fix, and a heap-typed `v` (a string, an enum) refuses with the
non-heap element law, since a fixed array has no heap object to share. The
count is a plain positive integer literal or the same constant expression
the `[T; N]` type syntax takes (a `const` parameter folds per
instantiation — `[0.0; M * 2]` under `M = 3` builds six), zero refused —
and under a `[T; N]` expectation the counts
must agree; without one, `v`'s own type decides the element type, and an
expectation naming a heap `Array[T]` fails the later unify honestly.
`arr.toArray()` is the one copying escape hatch to a heap
`Array[T]` — one allocation, then one `push` per element in order (the
heap array literal's own shape, so RC-insert's borrowed-call rewrite
recognizes it unchanged); the source keeps its elements. Whole-array
assignment is `N` element copies (independent copies, like value structs);
compound assignment follows the element's own scalar rule, and a
whole-group element (`[[i32; 2]; 2]`'s row) has no arithmetic of its own —
refused with the pointed message, because no impl can be written on the
`[T; N]` spelling.

Iteration is `for v in arr` (and `for i, v in arr`): the iterable evaluates
once and the loop lowers as ONE real body indexing by a cursor — no
lowering-time unrolling; the unroll pass's budget may still unroll a body
it qualifies, and the fixed-array read shapes (a member-dispatch switch, a
bounds-check helper call) are not flat bodies, so a loop that reads its
elements stays one body (`[f64; 4096]` sums in one loop body where the
unrolled lowering expanded 4,096 copies). A short array — up to the
dispatch budget — rides the group temp with zero allocations; a longer
array snapshots its elements once into a heap buffer (one allocation,
released at the loop's end by the RC pass) and reads each element through
the helper family's borrowed twin, so the snapshot's count never moves
under the loop. `break`, `continue` and labeled jumps ride the real loop's
machinery exactly as a `while`'s do. Destructuring the loop variable is
refused (a fixed array yields elements, not tuple fields). Allowed
placements mirror the value-struct list: locals (deferred init included),
`let mut` element and member writes through the index (`a[i] = v`,
`pts[0].x = v` — the place laws walk value-struct and fixed-array chains to
the binding's own members or the containing object's inline words),
inline fields of containing objects (a heap struct's fixed-array field
embeds its members; exactly one object allocates), parameters (the ABI
is the flattened element members, depth-first in element order), and —
over the multi-value return ABI again — function, method and
closure returns: one flattened wasm result per element, the value-struct
return law with `N` same-typed members, zero RC ops on the move. Refused,
each with a pointed E0220 diagnostic naming the carrier and the workaround:
closure captures, `dyn Trait` boxing (the printed
`[T; N]` spelling reaches no impl header, so a composite carrying one is
the refusable route), `Map`/`Set` values (collection slots are
reference-sized words — the message names `toArray()` or a plain struct;
an `Array` element, a `Set` element and a table key ride the inline-array
law and the key walk's member-wise boxing), enum payloads, `Weak[T]`,
and the `pub fn` export / `extern` boundary.

Show is synthesized for a fixed array the way it is for a value struct: the
printer appends `[`, the element printers joined by `, `, then `]` —
`println([1, 2, 3])` prints `[1, 2, 3]`, a struct holding a fixed array
prints that field through the same printer, nested arrays and value-struct
elements print their own forms inside it, and the recursion terminates
because the eligibility law already refuses a heap-typed element (the
printer cannot chase what cannot be stored). A `.show()` call rides the
synthesized impl like any method call; the shape is a law, not a choice.
Lowering keeps the value-struct group shapes (`groupInit` for the literal,
`groupGet`/`groupSet` for element and member traffic, the emitter's slot
expansion) and adds the runtime-index shapes: the IR switch's member
dispatch, the `rho_fix_getg`/`rho_fix_setg` helper family beside the group
family, and the long loop's one-snapshot buffer. Zero heap allocations stay
pinned by an IR scan for the short-array shapes (the probe's workload
compiles to no `allocStruct`/`allocEnum`/`rho_alloc` at all); the long
loop's snapshot is the one named exception, one allocation per loop. Out of
scope for 0.1.x: the refused placements above stay refused for the whole
0.1.x line, as do heap-typed elements (the disposal walk's per-element loop
is the named prerequisite) and `[T; 0]`.

### Slices

The compiler suite's slice pins, the claimcheck probe
`slices/view-no-alloc-outlives`, the compiler suite's field-path pins and
the `slice/*` claimcheck probes hold the laws below; example `slices` runs
the surface end to end.

A slice is a borrowing view over an `Array[T]` or `Bytes` region:
`xs[start..end]` yields a `Slice[T]` (a slice of `Bytes` is `Slice[byte]`) at
no per-element cost and no allocation. The representation is three `i32`
words — (owner, start, len) — built exactly like the other two inline group
shapes: an anonymous VALUE struct with the marker (`slice: { elem }`,
`Slice[T]` interned by its printed spelling), so every group mechanism is
the value struct's own — one local per word, the parameter ABI flattening to
three `i32`s, plain member copies for assignment and argument passing, and
the emitter's slot expansion. A slice is never a heap object: `isHeap` is
false, the RC pass sees nothing, and the leak counter counts nothing new.

The surface is the minimum the representation supports: creation, `len()`
(the view's own word — a group read, no call), element access `s[i]` /
`s[i] = v`, re-slicing `s[a..b]`, `for v in s` (and `for i, v in s`), and
the `getUnchecked`/`setUnchecked` spellings with the meaning they carry on
`Array` and `Bytes` (they skip the slice's own check and nothing else).
Equality is builtin:
`==` / `!=` on `Slice[T]` compares the two WINDOWS structurally — a length
gate (unequal lengths answer false without touching an element), then the
element walk through each view's own bounds check — under the same
element law the `Array[T]`/`Bytes` comparisons spell (an element without
`==` refuses with that family's voice; a user impl on the slice type
itself stays refused, the view's surface is the compiler's own). Slices
expose no further fields, take no user impls, and have no literal:
`Slice[i32] { ... }`, `Slice.new()` and `impl Slice[i32]` are refused
(E0222) — the view's spellings are the compiler's own.

The source law: `xs` must name a BINDING of `Array[T]`, `Bytes` or
`Slice[T]` — or a FIELD PATH rooted at one (`img.data[a..b]`,
`self.rows[i..j]`, any depth of heap-struct hops; the field-path law
below). A view holds no reference of its own, so the owner must be a
named binding — or a named binding's field chain — whose scope the view
lives inside. A call result (`make().data[a..b]`), an index result or a
literal has no such owner and is refused (E0222), the message naming the
owning-snapshot workaround (`let xs = f();` takes an owning reference and
the view moves THAT binding); a binding captured by an enclosing closure
or boxed (`let mut` shared with a closure) is refused the same way, for
the same reason. The bounds evaluate first, in written order
(`xs[xs.len() - 2..xs.len()]` reads `xs` before the move), then the
source's words are taken.

Safety is move-based — not a borrow checker. Slicing an `Array`/`Bytes`
binding moves it: `let s = xs[a..b];` silences `xs` against every
mutating or moving use — `xs.push`, `xs.set`, element writes,
reassignment and a second root view through `xs` are compile errors (the
moved-binding machinery reused, with the message naming the slice law and
the re-slice spelling as the way back) — while the binding keeps holding
its owned reference: rc-insert still sees an ordinary owned slot and
drops it exactly once at scope end, so the reference count cannot reach
zero while `s` lives and the balance checker needs zero changes. The
silence is scoped: the scope that created the view ends with an un-move —
the pending restore is the scope's parting act — so after the block `xs`
is an ordinary mutable binding again (writes, `push`, reassignment and a
fresh root view are all legal), while a use inside the view's scope still
refuses with the moved-into-a-view voice. A view bound further out — an
assignment into a `let mut t` whose scope is shallower than the creating
block's — holds the silence to the shallowest live view's scope, because
the chain's outlives law permits bindings shallower than the intermediate
views and the shallowest one's scope is the honest reset point; a
caller-side freeze (a function returning a view over its parameter) lifts
the same way, at the statement's scope. The observing reads stay legal:
`xs.len()`, `xs[i]`, `xs.get(i)` read the
header or one element through the binding's own slot — they extend
nothing, move nothing, and neither the leak check nor the balance checker
changes (a read inside a closure body still refuses: the closure object
may outlive the view's scope). Re-slicing a slice moves nothing — the
view is three scalar words, freely copied. The move law's iteration half
is the loop rule: a fresh view of a binding declared outside the loop
body is refused (the next iteration would take a second root view of a
moved binding), and the kernel idiom is the named workaround — one root
slice before the loop, slice-of-slice per row, which the outlives law
makes legal for an outer slice.

The field-path law: `root.f1...fn[a..b]` roots the view at the OWNER
OBJECT. The view's owner word is a borrowed read of the field's reference
(the same borrowed chain a mut call's receiver walks — no dup, no
retain), so the region's lifetime is the field slot's, and the path
FREEZES while a view over it is live: the root binding cannot be
reassigned, the viewed chain cannot be rewritten (`img.data = other`), an
element cannot be written through it, a mutating call cannot run through
it (`img.data.push(x)` — growth could reallocate the viewed buffer), and
its owning reference cannot leave the field (`let xs = img.data;`,
`f(img.data)`) — each could release or replace the region under the
view. Reads observe in place (`img.data.len()`, `img.data[i]`, sibling
slots stay writable), exactly like the binding view's reads. The freeze
is SCOPED: it ends when the view's scope ends, so a loop body can take a
fresh per-iteration view of an outer root
(`for row in 0..img.h { let v = img.data[row * img.w..row * img.w + img.w]; }`)
with no loop rule of its own — the binding loop rule exists because a
second iteration would take a second root view of an already-moved
binding (one binding, one root view), whatever the silence's span; the
field-path freeze has no such second view to fear. One field
path yields one root view (a second live view over the SAME path refuses;
re-slice the view instead); sibling fields can hold views at the same
time. The outlives law rides the shared machinery, with the field-path view's
owner scope being its CREATING scope (the freeze's honest life — never
shallower than the root's, which name visibility guarantees), so binding
the view further out — `let t: Slice[i32];` outside a block, `t =
img.data[a..b];` inside it — refuses: the freeze would end at the block's
pop while `t` kept the view, and rewriting `img.data` afterwards would
release the region under it. Re-slices and copies inherit the creating
scope through `sliceOwnerScope`, so the law holds through the chain.

The outlives law is one scope comparison: the source's owner scope must
contain the slice's. Every view records the ROOT owner's scope index (a
re-slice or copy inherits it through `sliceOwnerScope`), so the law holds
through the whole view chain, not one hop. A `let` never refuses (its
binding lives in the statement's own scope, and the source's owner scope
contains it by name visibility); call arguments never refuse (the callee's
frame dies inside the statement); parameters never refuse (the caller's
owner outlives the call by construction). The refusal fires at the one
binding shape that can break it — a view assigned into a binding whose
scope is SHALLOWER than the owner's: `let t: Slice[i32];` outside a block
and `t = xs[a..b];` inside it would dangle after `xs`'s drop (E0222,
the message naming the law). Per-iteration re-slices of an outer slice
binding are legal — the root scope contains the loop body by construction.

The bounds law adopts the SIMD window's: creation traps with the kind-1
record (index = start, length = the source's length, the site's offset —
the same record the element check and the window check fill) unless
`0 <= start <= end <= len`, all four compares signed so every boundary is
exact. It does NOT clamp: a view with silently moved bounds would view a
different region than spelled (the clamping `slice` in `std/sort` keeps
its law — it copies). An empty range (`start == end`) is legal and yields
the empty slice (`len()` answers 0). Element access `s[i]` / `s[i] = v`
performs the slice's own check (`0 <= i < s.len`, same kind-1 record) and
then reads or writes through the existing `*_unchecked` runtime helpers
over `(owner, start + i)` — no new runtime functions and no new IR shapes:
the check is the `if`-plus-trap shape the assert builtins already lower
to, and the calls carry `borrowRecv` with the view's owner word as the
receiver (a non-heap scalar temp — the helper's borrowed twin skips the
receiver drop, so the view's words and the owner's reference count are
untouched; a heap element's read dups into the fresh owning reference the
read yields, exactly like `a[i]`). A byte view rides the bytes helpers,
whose header shape (len at +12, data pointer at +20, byte-indexed payload)
both carriers share — `Slice[byte]` views an `Array[byte]` or a `Bytes`
buffer identically. Writes need no `mut` (as with `a[i] = v`), and a
slice views LIVE memory: growth is transparent (accesses re-read the data
pointer each time — the view's own window is fixed at creation), and
mutation through another alias made before the slice is visible — the
documented mutable-collection aliasing law.

Refusals, family E0222: a slice return whose view
roots at anything but one of the returning function's PARAMETERS — the
parameter law (module functions, inherent methods and overloads
return a view over a parameter, the caller's argument owning the region;
closures, fn values, trait requirements and impls keep the outright
refusal, and a temporary owner argument refuses at the call site, whose
region would die inside the call); as a closure capture or method-value
receiver (the env object may outlive the owner's scope); a `dyn Trait`
box; an `Array`/`Map`/`Set` element (a key is refused by the key law instead,
E0219, naming the view's own reason); a fixed-array element (the array is an
inline value that copies by assignment — a return, a capture or a struct
embedding would carry the view past the owner's scope; the packed-struct
views refuse the same carrier, beside the heap-`Array` and tuple element
positions); an enum payload
(Option/Result included); a `Weak[T]` inner; a struct or tuple field (a
field lives as long as its containing object, which no one scope
protects); `Slice[T]` itself as a slice element (an `Array[Slice[T]]` is
already refused, so the type has no creator); the `pub fn` export /
`extern` boundary; literal construction; and the source-law, loop-rule and
outlives refusals above. The value-struct call sites speak for slices:
`refuseValueStructPlacement` dispatches a slice to the E0222 family, so
every carrier the two families share refuses once, in the view's own
voice. `Slice[T]` is spellable in annotation positions (parameters,
locals, deferred bindings) and inside generic bodies (`fn first[T](s:
Slice[T]) -> T` instantiates per use like any composite). Lowering adds
one optional IR field — `loadLocal borrow` for the owner word — and no
new shapes or runtime functions.

The range analysis keys on slice receivers too — a view's len word is a
value-struct
member no alias can reach, so the counting-loop proof accepts it as a
bound and DELETES the inline check group for bare-counter, pre-step sites
(`for v in s` included), and the interval analysis runs on the same
terms: a condition-spelled `while i < s.len()` treats the len word as a
condition snapshot whose re-derivation the body walk protects (a view's
words can only change by a rebind, and every other instruction — calls
included, since a callee receives copies — is length-neutral for it), so
sites whose index interval stays inside `[0, len)` lose their check
groups under the same deletion fixpoint, and a loop whose every tracked
receiver is a view keeps the view's own body law (a heap law beside a
slice bound stays strict: a foreign call could reach the array). The
same counting law reaches the passes beyond the collection keying.
The pre-sizing pass accepts a slice view's length as the bound: a
fresh-array push loop whose condition reads the view's own len word (a
`while i < s.len()` condition snapshot, or its hoisted `let n = s.len()`
form) pre-allocates exactly that capacity, refusing on any write to the
view or its root between the hoisted read and the loop. The bulk fill
and copy recognitions key on slice windows too: a fill loop whose bound
is the view's own length and whose value traces to a producer outside
the loop becomes ONE `memory.fill` through the view's owner word, and a
copy loop over two windows becomes ONE `memory.copy` — the same
proofs as the collections (the counting law's deleted check groups, or
the explicit `*Unchecked` names), with the loop-invariant view words
materialized where the rewrite's splice needs them; a rebind of the
view inside the loop keeps the scalar spelling. The SIMD windows are on
the surface: a `Slice[f32]`/`Slice[i32]` element view's
`loadF32x4(i)`/`loadI32x4(i)` index 4-element windows and a byte view's
index 16-byte windows, checked against the view's own length with the
element check's record, riding the same unchecked helpers over the
view's owner word (no new runtime functions) — a byte view carries both
lane families (its elements are bytes), an element view wants its own
(E0231 names the family), a two-scalar group view carries its own
family's windows whole or as the interleaved pair (the SIMD section's
group-element law), stores refuse through a `let` view (E0217)
and through a view whose root is moved (E0208), and the pinned bytes
match the array twin's. The scope-end un-move above is the reset: the
root is usable again after the view's scope, and still refused inside it.
Outside a proven loop every slice access keeps its check, and the
explicit `*Unchecked` hatch is unchanged.

### Inline enums: the two-layout law

The compiler suite's `inline-enums.test.ts` pins, the claimcheck `enum/`
probes and `docs/status.md`'s `## enum` section hold the laws below.

An enum whose every payload is a non-heap type and whose widest variant's
flattened payload fits a tag word plus TWO payload words is represented
INLINE: the value is a group of plain wasm locals — member 0 is the variant
index (the plain tag word; a boxed enum's tag packs a type id, but a group
never lives on the heap, so it carries none), the payload words follow at
the alignment rule — copied by value, never allocated, never counted by the
RC pass, never seen by the disposal walk. The eligibility law is checked at
the declaration and re-stamped at every generic instantiation after all
units' types are known: every payload must answer `isHeap` false — scalars,
value structs and tuples, fixed arrays, other INLINE enums — `V128`
excepted (it stays out of every embedding), and the widest variant's flat
word count must be two or fewer. A payload-less enum qualifies trivially.
ONE heap payload anywhere — a `string`, a `Bytes`, a heap struct, a boxed
enum — keeps the whole enum on the boxed layout, byte-for-byte the boxed
encoding (pinned: a fully boxed program's module is byte-identical under
the inline pass).

The member layout is one order the whole pipeline shares, exactly the value
struct's law: the group's wasm locals, the byte offsets when the enum
embeds inside a heap object, and the parameter/return ABI. Payload slots
are variant-independent — slot s begins after the widest per-slot span of
slots 0..s-1 — and each slot's declared WORD is the widest member any
variant puts at that position (an `Ok(i64)` beside an `Err(pair)` declares
its first payload word `i64`), so an i64 payload stays bit-exact next to a
narrower variant whose word reinterprets at the copy sites. The width-cast
law is bit-preserving on every route: same-class pairs reinterpre
(f32/i32, f64/i64) or wrap and zero-extend (i64/i32), and a cross-class
word — an i32 member under an f64-declared slot, an f32 under an i64, an
f32 under an f64 — rides the bit route through the declared slot's own
class (extend and reinterpret; no float convert sits anywhere on the path,
so a NaN's bits survive the round trip exactly).

Placements: locals (deferred initialization and `let mut` re-assignment
included), parameters and returns (the multi-value ABI carries an inline
enum as its tag plus payload words — a `find` answering `Option[i32]`
allocates nothing over 100 000 calls, the acceptance pin), heap-struct
fields (the enum's members embed at the field's offset; a field read or
write carries exactly the RC traffic a scalar field has — none), `Array`
and fixed-array elements (one packed group per slot, no header, no RC word
per element — an `Array[Option[i32]]` of 100 000 entries allocates one
object, the array's own shell; the element read answers a copy), closure
captures and method values (the env object's capture span packs the member
words under the struct-field alignment law — a `let mut` capture boxes
into a shared cell whose field is the group, and every party reads and
writes it member-wise), and `Set` elements (the key law boxes the group
member-wise like any table key).
`match`, `if let`/`while let`, the `?` operator, the method surface
(`isSome`/`isNone`/`isOk`/`isErr`/`unwrap`/`unwrapOr`/`map`/`mapErr`/
`andThen` — Result keeps its no-`unwrap` law on both layouts) and the
`Show` printer follow BOTH layouts with identical answers; the std map and
string lookups gained flat inline flavors (`rho_map_get_o` and friends)
so a `Map[K, Option[V]]` read allocates nothing when `V` is a value type.

Refused, each naming the carrier and the boxing alternative in a pointed
E0223 diagnostic (the inline family's code): a `Map` value side (the slots
are reference-sized words — the message spells the `Map[i32, BoxedOpt]`
-over-`struct BoxedOpt { v: ... }` alternative; a `Set` element rides the
key law's member-wise boxing instead). A `dyn Trait` box rides the lawful
side of both layouts: the box-at-the-cast lever spells the enum's group
into the carrier's capture span member-wise (the closure-capture law
above), the vtable thunk reads it back member-wise, and the box's disposal
releases a guarded handle word under the captured group's own tag — the
box itself is the identity the vtable carrier needs. The one refusal the
box keeps is at the vtable's materialization: a trait requirement taking
`mut self` (the borrowed dispatch would have no place to write the
mutation back to — a group crosses the call ABI by value — so the
requirement's writes would be silently lost; take the requirement by
`self`, or hold the enum in a heap struct and box that). The `pub fn`
export and `extern`
boundaries refuse an inline enum unless the build states
`[abi] canonical = "flat"` — the flat wire carries the group as its own
member expansion (the variant tag plus the payload words, the wasm
multi-value ABI; the kind-13 door validates the variant tag before the
body runs) — hold the value in a plain struct to cross on the pointer
wire, or spell the enum with a heap payload so it stays boxed. A boxed
enum's payload slots admit non-heap groups member-wise (the
value-struct-payload law), so `Option[P]` over a value-struct `P` embeds
without a refusal. Still outside the flat wire's group crossing: a group
whose own members reach another group (a value-struct payload, a nested
inline enum — the record's edge has no embed spelling yet), and the
element-walking collections over group elements (`Array[Option[i32]]`
stays off the boundary; the array rides the packed element layout the
record does not spell yet).

### Packed structs: `#[repr(packed)]`, their zero-copy views, and the 16-bit float storage types

The compiler suite's `packed-structs.test.ts` and `halffloats.test.ts` pins
and the boundary leg's 1,000-entry acceptance hold the laws below. The two
zero-copy extras — the byte-total constants and the views — share the
packed struct's record; the float storage types share its two-byte member
law.

`#[repr(packed)] struct Vertex { x: f32, y: f32, u: u16, v: u16 }` is a
value type whose layout is the compiler's promise, not the platform's
default: `size = 12`, `align = 1` — the fields in declaration order, no
padding, little-endian (the wasm memory law; `std/bits` holds the byte-order
tools). The packed law implies the value law (the value rides the same flat
scalar locals a `value struct` uses; only the MEMORY placement packs), so a
packed struct is stored, copied, captured, embedded and returned exactly
like the value struct chapter spells — with the field offsets byte-packed
instead of word-aligned. The eligibility law tightens the value struct's:
a field is a scalar, a fixed array over packed-legal elements, or another
`#[repr(packed)]` struct — never a heap type (an RC-managed value has no
byte width), never a plain value struct (the word-slot group has no byte
offsets to embed — mark it packed), never an inline enum, never the struct
itself. E0220 names each refusal, the family's own code.

Three compile-time constants read the layout — `sizeOf(T)`,
`alignOf(T)` and `offsetOf(T, "field")` — each folding to one `i32` at the
call (the constant pool carries packed tables): a packed struct answers its
packed byte total and 1; `offsetOf(Vertex, "u")` is 8 in the section's
example above, the packed offsets running from 0 with no header and no padding. A
heap struct answers its object size (the 12-byte header included) and its
recorded absolute offsets; a primitive its byte width. A refused shape — a
type argument that is not a type name, an arity off the law, a field name
that is not a string literal — is E0214, the layout family's own code.

`Array[Vertex]` stores its elements INLINE and tightly: the stride is the
packed size, no header, no RC word per element — the GPU-upload path. The
backing buffer crosses to the host as ONE typed-array view with no
serialization: the `array-packed` boundary kind (chapter 5's table; the
section's edge spells the stride), whose host face is a `Uint8Array` of
`len * size` bytes equal to the field-by-field encoding — 1,000 vertices
hand the host one 12,000-byte view. The kind crosses OUT of a module only
(export results and extern parameters), a direction the checker refuses
naming the cure, because the receiving side has no builder door for the
packed-element shape.

`Vertex.view(bytes, byteOffset)` is the zero-copy view: a two-word value
(owner, byte offset) whose FIELD ACCESS reads and writes the packed fields
at the compile-time offsets — the protocol header, the video frame block —
bounds-checked at creation (`offset + size <= bytes.len()`, the
index-out-of-bounds trap record naming the window). The field surface is
the element struct's own: reads and writes (compound included) lower to
the packed loads and stores; `==` refuses (E0231, the view is not a value),
returning or capturing one refuses (E0222, the view's life is the
`Bytes`'s), and creation moves the `Bytes` binding under the same
move-and-silence law the slices chapter spells (the observing reads stay
legal; the freeze ends at the view's scope).

`f16` and `bf16` are storage-only scalar types (IEEE binary16 and
bfloat16): `sizeOf` 2, `alignOf` 2, riding the i32 lane as the bit pattern.
No arithmetic, no literals, no ordering, no formatting, no casts, no
hashing — storage and conversion only, each refusal naming the conversion
cure. The conversion surface is one law for both widths and for the vector
path: `toF32()` is exact (every 16-bit value is a binary32 value); the
static `fromF32(x)` rounds to nearest with ties to even, answers an
infinity of the argument's sign on overflow, reaches zero through the
subnormals on underflow, and answers the canonical quiet NaN of the target
width for a NaN input (sign kept, no payload); `toBits()` / `fromBits(b)`
move the 16-bit pattern as an i32 word without conversion. Every one of
the 65,536 f16 patterns round-trips through `toF32` and `fromF32` to
itself, the NaNs excepted, and the vector path agrees bit for bit: the
`i16x8` load, store and shuffle act on `Array[f16]` (and
`Array[bf16]`) directly — the element slot is 2 bytes, eight lanes
contiguous — because the standard SIMD proposal has no `f16x8`; the
conversion is software, scalar or four lanes at a time through
`i16x8`/`i32x4`, one inline expansion shared by both paths. An
`Array[f16]`/`Array[bf16]` carries its own runtime tag (11 — the
half-packed array) so the disposal walk recycles the buffer at cap * 2;
a packed struct's `f16`/`bf16` field is a two-byte member at its packed
offset, read and written through the packed 16-bit forms. Bit fields are
out of scope here. A packed struct crosses to JavaScript field by field
like any struct; the views are rho's own.

### Mutating methods: `mut self`

A mut method is a method whose receiver binding is mutable, spelled
`fn bump(mut self)` — `mut` before the binding it relaxes, the one reading
of `mut` the grammar already has (`let mut`, the
statements section). A method's receiver IS a
binding: every parameter, `self` included, is declared immutable by
`checkFnBody` (`checker.ts`), and `mut self` declares that one binding
mutable. The alternatives argue
themselves off. `self: mut` or a `mut Counter` type would invent
type-level mutability, which rho does not have: mutability is a binding
property (`checkAssignStmt` reads the binding's `mutable` flag, never a
type). `self: T` already means an ordinary parameter — only a bare `self`
gets the parser's `isSelf` flag (`parseParamList`, `parser.ts`), so
`fn grow(self: Counter)` is refused with `must take 'self' as its
first parameter`. `mut fn bump(self)` would mark the function rather than
the receiver — a concept rho has no other use for, and two trait-requirement
spellings where they need one. The call site adds no spelling:
`c.bump()` either way — mutability belongs to the method's declaration,
not the call. The formatter and the doc/LSP
signature printers carry the modifier in their declaration spellings
(`format.ts`, `doc.ts`'s `fnSignature`, the LSP's `formatFnSignature` — the
resolved hover prints `mut self: <Type>`).

The receiver law. Every ordinary (immutable) method receiver is an owned copy: the call
evaluates the receiver into a fresh argument temp (`lowerCall`'s method
branch, `lower.ts`), the RC pass turns that read into a retain, and the
callee owns the argument and drops it at frame end (`processFn` and
`collectFrameEndDrops`, `rc.ts`). A mut method keeps the ABI and changes
the contract: the callee receives a BORROWED view — no retain at the site,
no drop in the callee, the caller's binding keeping its ownership before
and after the call. This is the same borrowed-receiver law the runtime's
`_b` variants already implement for builtins (`BORROW_RECEIVER` and the
`borrowRecv` IR flag) — picked there by rc-insert's scan-proved elision
(`findBorrowTarget`), here unconditional, decided by the method's
declaration the way `extern` calls already decide `borrowArgs` at lowering
time. The borrow is recorded nowhere: the header's counts are untouched —
the callee's view is protected by the caller's live reference, which
cannot end while the callee runs (the same by-construction outlives
argument the slices design makes).

The place law: the receiver of a mut call must be a mutable place — a
`let mut` binding or a chain of steps over one, where a step is a field
read (`p.inner.grow()`), a heap-array index read (`arr[0].bump()`), or an
element read through the array's own `get` (`items.get(i).bump()`), and
the steps compose (`grid.rows[r].cells.get(c).bump()`). The checker
resolves the whole chain to its root binding and the step path — the one
heap slot the place names — and the lowerer borrows that slot, walks the
steps as borrowed reads, and hands the callee the pointer; writes land in
the caller's allocation because the steps read in place, never own. The
refusals keep the law honest: a receiver whose chain has no root binding
(`make().grow()` — the fresh value's only reference dies at statement
end, so the mutation would be silently lost; the fix names the binding:
`let mut it = ...; it.grow();`), a step through a slice view's element
read (`s[i].grow()` — a view hands out fresh references into a region the
view's owner freezes; bind the element first), a step into a moved value,
and an immutable root. Aliasing and the move law: a mut call moves
nothing — the receiver binding stays fully usable, as immutable calls
leave it — and mutations through the receiver are visible through every
alias, the documented aliasing law user structs already follow (a plain
`let` takes a second owning reference; a write through the `let mut`
alias is visible through the immutable one). Two places over one slot —
`a[0].bump()` and `b[0].value()` with `let b = a;` — observe each other's
writes, and a chain re-resolves at every call, so a write to a sibling
between two calls through the same chain changes nothing.

The body law. Inside a mut method, `self` is a mutable, non-moveable
binding: field reads and writes work, a mut call on `self` or on a field
of `self` reborrows, and every other mention of `self` is a READ — the
borrowed slot is never consumed, so passing `self` to an immutable method
or returning `self` dups, handing the other party its own owning reference
(`return self` returns a fresh owner — the receiver object gains one more
alias). Capturing `self` in a closure is refused (struct captures move —
the statements section). A method value of a mut method (`let m = c.bump;`)
is allowed over exactly the same place law as a call: the receiver's root
must be a `let mut` binding, and the value's environment captures the
binding's shared cell — the ordinary `let mut` capture — so every later
call through the value reads the cell as a borrowed view and the mutation
lands where the binding still points. Every other root refuses with the
lost-write diagnosis, and a group receiver (below) refuses: its members
have no cell to capture.

The group receivers. A value struct's `mut self` rides the group ABI: the
members come in as flat wasm locals, the body mutates them, and the final
members return as extra results the caller writes back through the place
it called on — `p.scale(4)` on a `let mut p` multiplies the binding's own
members; a field chain over a heap object reads and writes the members at
their absolute offsets. An inline enum is the same group (a tag word plus
the payload words), so its `mut self` works the same way — and an inline
enum's body may reassign the whole `self`.

The whole-variant replace. An enum's mut method may assign `self` a new
variant of the same enum: `self = Lamp.Lit(7);` inside `fn turn(mut self)`.
On the boxed layout the assignment constructs the new payload values
first, releases the old variant's heap-carrying payloads, then writes the
new payload words and the packed tag into the borrowed slot in place —
the caller's binding switches variants, and the old payloads' drops ride
the ordinary field-release order. The assignment must be a constructor
form spelled in the method's own body: a computed value (`self =
other;` with `other` a variable) refuses on the boxed layout, because the
borrowed pointer must never move. On the inline layout the assignment is
the group store, and the writeback returns the new tag and payload words
through the place like any group receiver's.

RC discipline. What the balance checker must see: the receiver enters the
callee as a borrowed slot and leaves as it entered — zero drops in the
callee, zero retains at the site; the object's one drop stays at the
caller's scope end. The change is one rule in
`rc.ts`: `processFn` initializes borrowed parameters to their own slot
state instead of `"owned"`, `collectFrameEndDrops` skips them, and the
verifier treats a borrowed slot alive at exit as balanced (both its
diagnoses key on owned slots). A consuming use of a borrowed slot would
trip the `E9000`
internal tripwire; the body law's refusals are what keep it unreachable,
and the tripwire remains the compiler-bug backstop. Nothing else
moves: reads ride the existing load/dup pair, field writes ride
`storeField`/`dropField`, and the leak check (`__rho_live_objects`) counts
nothing new — a mut call performs two fewer RC operations than the
immutable form (no retain, no drop), the same accounting the `_b` variants
already bank.

Lowering. `let mut c = Counter { n: 0 }; c.bump();` compiles to the
literal's `allocStruct` (unchanged), `c` in one i32 local holding the
struct pointer, and `call $Counter__bump(c)` — the pointer as the first
wasm argument, no `rho_dup`, and nothing returned: the callee cannot
consume or drop the receiver, so the caller's allocation stays live
before, during and after the call.

Dispatch through a bound. A trait requirement may spell the mutating
receiver (`fn stamp(mut self);`), and a generic body's `x.stamp()` over
`T: Stamp` dispatches statically through the bound — the impl hands the
borrowed place back, so the caller's binding moves. The receiver
mutability is part of the requirement's contract and the impl must
agree: an impl declaring a plain `self` where the requirement spells
`mut self` refuses (the dispatcher would hand an owned copy whose
mutation is lost), and the mirror refuses too.

Dispatch through dyn. A mut requirement keeps the trait-object form
object-safe: the vtable entry's thunk receives the box as a borrowed
view (`borrowedRecv`, the payload read borrowed), dispatches the impl
call with the borrowed receiver, and never touches the box's counts —
`let mut d: dyn Writer = l; d.write("b");` mutates the box the binding
`l` still owns, visible through every alias. A plain (immutable)
requirement keeps the consumed-box thunk; the two entry shapes never
mix, because the requirement's own spelling picks the thunk's ABI.

The read-only user call. Inside a mut body, a call whose argument is the
borrowed receiver itself — `self.report()` with `fn report(self) -> i32`
on the same type — costs a dup-plus-drop pair under the plain owned
parameter ABI: the callee's owned parameter retained at the site and
released at the callee's frame
end. The borrow-sandwich pass proves the callee read-only (its
receiver parameter is heap-typed, never borrowed already, every mention
of it in the body a borrow-shaped read, no store of the parameter
anywhere) and rewrites every direct call site to the borrowed ABI: the
parameter enters `borrowedRecv`, the site's dup deletes, the frame-end
drop deletes — `self.report()` costs zero RC operations, the same
accounting a builtin's `_b` variant banks. The proof is all-or-nothing
per callee and per module: every site must convert (a site whose window
holds a call, a re-slice or a conversion refuses the callee), and a body
reachable through the function-reference table keeps its owned ABI — an
indirect entry (`call_indirect`) hands the callee an owned reference no
static index can rewrite, so deleting the callee's release would strand
the caller's retain. The trap-parity and RC-balance verifiers judge the
rewrite like every other one in the pass.
Inside, `self.n = self.n + 1` is the ordinary field path — `i32.load` at
the field's `layoutStructFields` offset, `i32.add`, `i32.store` — the same
pair any `let mut` field write lowers to; the frame emits no `rho_drop`
for the parameter. The checker records the mut-ness on the resolved call
(the `methodCalls` map), and the lowerer marks the call `borrowRecv: true`
with the receiver argument read as a borrowed load. No new IR shapes
beyond extending that flag to user calls, no new runtime functions, no
signature change: `self` stays params[0], one i32 handle.

Refusals, family E0217 (allocated to the one-mutability-law family —
E0220 is the value-struct refusal set, E0221 the fixed-array indexing
family, E0222 the slice laws family and E0210 the top-level-constant
family; and a fixed array of value structs as a receiver is likewise
outside, the same wording: the borrowed-receiver convention rides the
pointer ABI and an inline group of scalars has no pointer):
a mut call whose receiver is not a mutable
place (the message names the law and the `let mut` fix); under the one
mutability law (the next section) the same refusal covers every write
through a binding — the builtin mutators and index writes take this voice
with the method named; a receiver path
through a non-field step (the message names the aliasing workaround,
`let mut it = arr.get(0); it.bump();` — the write lands in the object the
array still references); `mut self` in a trait impl (trait requirements
cannot spell receiver mutability, and the dyn path's
by-value payload forwarding has no borrowed slot); `mut self` on an
operator-trait method (the operator laws pin by-value `self`); a mut
method on an enum (no payload-write surface — no payload store exists in
the IR — until payload mutation is its own design); a mut method on a
value struct (the
borrowed-pointer convention has no representation for an inline group of
scalars; field-wise in/out expansion is the named follow-up); a method
value of a mut method; a closure capture of `self` in a mut body; and a
mut call on a bare type parameter (a bound cannot require it — the
static-dispatch law needs the bound to provide the method). Each
diagnostic names its carrier and the workaround, in the diagnostics
registry's message style (`spec/internals/diagnostics.md`),
one per site with no cascades — a refused declaration is not registered,
so a call site cannot reach the signature the checker refused.

Out of scope for 0.1.x, named follow-ups: trait
requirements and `dyn Trait` dispatch with mut receivers; mut methods
reachable through trait bounds (generic static dispatch); mut methods on
value structs; borrowed element reads (index-step receiver paths); a
general borrow surface over user types (mut self is the ONE borrowed slot
this design adds — no `&`-style immutable borrows are designed); and the
method-value form of mut methods. The statements section's
method-value law carries the same exception.

The implementation, as spelled: the IR spelling of the borrowed parameter
is a flag on `IrLocal`
(`borrowedRecv`, on the receiver parameter only) and the slot state the
verifier sees is `"borrowed"`; rc-insert's borrow-elision scan does not
cover the immutable calls a mut body makes on its own receiver (`self.report()`
still retains and drops — correct, and the `findBorrowTarget`-style rewrite
for user calls is the named follow-up); the doc and LSP signature spellings
carry the modifier (`rho doc` lists `mut self`, the LSP's resolved branch
prints `mut self: <Type>`, the written-declaration mirror prints `mut self`);
and the formatter's wrap behavior reuses `paramText`, so a wrapped parameter
list prints `mut self,` as the first line, modifier included.

### The one mutability law

The `mut self` receiver law above is one case of this one law.

Mutability is a property of the BINDING, and every write through a binding
requires a mutable root. The write surface: a field write (`p.x = v`),
a builtin mutator call (`push`, `pop`, `set`, `setUnchecked`, `insert`,
`removeAt`, `clear`, `truncate` on an `Array`; `push`, `set`,
`setUnchecked` on `Bytes`; `set`, `remove` on a `Map`; `add`, `remove` on
a `Set`; `setUnchecked` and the SIMD window stores (`storeF32x4`/
`storeI32x4` and their `*Unchecked` twins) on a `Slice` — the same window
stores the `Array` and `Bytes` surfaces already carry), an index write
(`a[i] = v` and its compound forms, over an `Array`, `Bytes`, a fixed
array or a slice), and a `mut self` call (`c.bump()`). Each refuses with
E0217 when the receiver's root binding is a `let`, in the mut-self voice
with the method named: `receiver of a mut call must be a mutable place:
'xs' is immutable, and 'push' writes through the caller's object — change
its declaration to 'let mut xs'`. A write through a fresh temporary the
value would die in (`Array.new().push(v)`) refuses the same way with the
bind-first fix. Field writes through a `let` root are the assignment
law's refusal; the builtin mutators and index writes take the same voice,
so "immutable by default" is true for collections exactly as it is true
for structs.

Readers stay free on `let`: `get`, `getUnchecked`, `len`, `has`, `keys()`,
`values()`, `getOr`, `contains`, `indexOf`, `first`/`last`, `chars()`, the
SIMD window loads, the snapshot and slice reads — iteration included, because `for (k, v) in m`
snapshots the table at loop entry, so iterating a `let` map is a read, not
a write.

A parameter is a binding like any other, and so is a `for` element
binding: a body that writes through one declares it mutable — `fn fill(mut
xs: Array[T])` on a declaration, `fn(mut m: Map[K, V]) -> unit` as a
closure parameter, `for mut r in rows` in a loop header (the optional
index binding of the `for i, v in items` form stays an immutable counter
either way). The caller owes nothing: a `let` binding may be handed to a
`mut` parameter, because arrays are references — the callee's write is
visible to the caller, which is exactly what the parameter's own `mut`
spells. A receiver through an index step (`grid[i].push(v)`) takes its
root binding's mutability — a builtin mutator takes the receiver by value
and writes through the shared object, so the write is real wherever the
object lives (the borrowed `mut self` receiver cannot ride an index step;
that refusal above is unchanged). Each refusal names its binding and its
fix — `let mut x` for a declaration, `mut xs: T` on the header, `for mut
x` in the loop header — and `rho lint --fix` rewrites
the declaration line.
