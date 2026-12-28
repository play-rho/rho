# Typed explicit vectors: family values over the generic, the decision and the slices

The typed-vectors roadmap bullet leaves one choice open: the user-facing vector
layer is "a compiler-provided `Vec[T, N]` over the supported lane families
**or** typed family values (`F32x4`, `I32x4`, `F64x2`, `I16x8`, ...)". This
note settles it: **typed family values** — six builtin primitive types,
`F32x4`, `I32x4`, `F64x2`, `I64x2`, `I16x8`, `I8x16`, replacing `V128` as the
surface users meet, with `V128` kept only by the raw mnemonic module slice 3
demotes. The reasoning is not taste: the checker's whole SIMD vocabulary is
already keyed by family and the lowering already spells the family in every
operator, so the family-typed design is a re-keying of existing tables while
the generic design builds a new compiler-provided generic type kind, a new
monomorphization rule, and a new refusal law for the shapes the product
cannot lower. Records: this note; every probe below ran through the real
pipeline (the built `packages/cli/dist/cli.js`, §8 names the scratch).

## 1. What the raw surface forces on callers today

**The unit.** `packages/std/src/simd.rho` carries exactly 170 `pub fn`
wrappers (`grep -c '^pub fn'`), every one `#[cfg(simd)]` (simd.rho:110 et
seq.), every one a one-line delegation to a method on the `V128` value
(`f32x4Add(a, b)` is `a.f32x4Add(b)`, simd.rho:170-172). The split: 6 splats
(simd.rho:102-164), 1 `v128BitSelect` (simd.rho:1157), 8 Array window
load/store pairs (simd.rho:1161-1233), 12 Bytes window load/store pairs
(simd.rho:1234-1345), and 143 family-named lane operations. The lane
extract/replace methods, the extended loads (`load8x8S` and five twins) and
the Unchecked window spellings are methods on the values/collections, "wrapped
only in documentation" (simd.rho:25-31, 1349-1353).

**The one-type consequence.** A `V128` is one primitive (`isV128` —
`type.name === "v128"`, types.ts:520-521) carrying no lane type. The checker
knows the family of every OPERATION — the method table records `lanes:
SimdLanes` per name (surfaces.ts:233-260, the map at :240) — but knows
nothing about the family of any VALUE: the method path dispatches on
`recvType.name === "v128"` and takes the family from the method NAME
(methods.ts:1067-1071), and every argument unifies against the one
`this.ctx.v128` (the select block's unifications at methods.ts:1104-1106;
the bin/shift/replace blocks share the shape through :1183). So the mixing
the checker cannot stop is exactly the mixing the typed-vector design
names. The probe (below) runs it:
`simd.i32x4Splat(1065353216)` fed to `simd.f32x4Add` compiles clean and
answers `2.0` per lane — the integer bits reinterpreted as f32 1.0 and added
as floats — and a genuine f32 vector fed to `i32x4DotI16x8S` answers
`264257536` with no diagnostic. Every accelerated arm's correctness rests on
the author repeating the family in every name, and a one-name slip is a
silent bit-reinterpret, not an error.

**The call-site burden.** Because every operation repeats its family in its
name, a hot kernel re-states `f32x4` (or `i64x2`, ...) on splat, load,
every arithmetic step and store. The smallest honest shape — 8-lane f32 axpy
— reads (`/tmp/vecprobe/axpy.rho`, compiles and runs, values correct):

```rho
let scaled  = simd.f32x4Mul(simd.f32x4Splat(alpha), vb);
simd.storeF32x4Unchecked(out, 0, simd.f32x4Add(va, scaled));
```

Ten family-name occurrences in eight statements for sixteen lanes of work.
The real arms carry it far worse: the `#[cfg(simd)]` census over
`packages/rho-libs` counts **193 raw call sites across 10 files** —
`graphics/image/yuv/mod.rho` alone makes 53 `simd.*` calls, `audio.rho` 14;
the typed-vector design names the arms (`audio/dsp.convolve` — the padded
block walk at dsp.rho:302-363 spells `f64x2Splat`/`f64x2Add`/`f64x2Mul` plus
`loadF64x2Unchecked`/`storeF64x2Unchecked` on every line —
`audio.resample`, the image colour converts, the nn mixer/conv kernels).

**What the burden costs at runtime: nothing.** The build report for the mix
probe answers the question "is the wrapper layer load-bearing": importing
std/simd and using six wrappers compiles to `unit .../simd.rho: 0 bodies,
0 bytes` — every used wrapper inlined into `main` (435 bytes total), the
other 164 tree-shaken by name. This matches the unit's own law ("one-liners
the inliner folds away", simd.rho:14). The wrapper layer is pure source
noise: migrating it changes spelling only, never performance — which is what
makes the migration slices cheap and reversible.

## 2. What the machinery already provides

The pipeline below the checker is family-complete and would not change by
one byte under either design:

- **Type grammar.** `SimdLanes` names the six families (types.ts:793),
  `simdLaneCount` their lane immediates' bounds (types.ts:796-807). The wasm
  valtype `v128` exists in the encoder (encoder.ts:60-72), in locals, and as
  `WasmVal` (types.ts:9).
- **IR.** The v128 binop carries the family in the operator name
  (`f32x4_add`, `i32x4_and`; ir.ts:600-610) — `simdBinOpEnc` maps it to the
  sub-opcode (ops.ts:475-553, dispatch at :555); `simdUnOpEnc` (:586),
  `simdLaneOpEnc` (:593), `simdSplatEnc` (:619) cover the rest. The dedicated
  kinds — `simdSplat`, `simdExtractLane` (with the `ext` signedness of the
  narrow reads), `simdReplaceLane`, `simdBitSelect`, `simdShuffle` — all
  carry `lanes: SimdLanes` or the lane literal (ir.ts:614-645).
- **Emission.** `fe-instr.ts` lowers every kind in place: the v128 binop at
  fe-instr.ts:614-618, the unops at :701-709, splat at :755-813 — where a
  splat of a constant argument folds to one `v128.const` literal
  (:757-772) — extract/replace at :815-845, bitselect at :846-863, shuffle
  at :864-875. The 0xFD space's constants sit in ops.ts:260-355.
- **Windows.** The load/store shapes (`loadV`/`storeV`/`loadVext`,
  plan.ts:46-66) are wired for five families over arrays (stride 4/8, the
  i16x8 window over the half-slot `Array[f16]`/`Array[bf16]`) and all six
  over Bytes, checked/borrowed/unchecked quartets exactly like element access
  (plan.ts:153-186), with the bounds-checked expansion and range-analysis
  hooks in fe-access.ts:347-416.
- **The vectorizer emits exactly this IR** — "`rho_simd_load_*`/`rho_simd_store_*` calls the emitter expands in
  place and `wasm: "v128"` lane binops" (lab/notes/vec.md §2) — so the typed
  layer and the auto-vectorizer meet at the same instructions.

## 3. What the checker knew about V128 before the typed layer (the grep)

*Pre-decision record: the typed layer has landed — the six lane-typed
primitives, the per-family operators, the conversions and bitcast bridges,
the family-typed windows and the widened 16-byte layout — so the raw
surface's state below is the one the choice was made against.*

Lane types before the typed layer: **no**. One primitive, no lane tag on
the type, family taken from method names (§1). What the checker enforced
then was the **placement law**: V128 is a pure value that never lives on
the heap or behind a pointer, and every carrier that would box one refuses
loudly (E0214) — struct fields (items.ts:2282-2288, the value-struct field
law at :2249-2288 with the explicit note that the design "keeps V128 out
of struct fields until field layout admits 16-byte fields", items.ts:2250),
Array elements and array literals (items.ts:1331, probed: `Array[V128]`
refuses), tuple elements (items.ts:1100), fixed arrays (items.ts:1193),
closure captures (env.ts:651-653), the host boundary (extern params/returns
and exports — signatures.ts:506-507, 552-553, 648-649), `as` casts
(expressions.ts:941-945), JSON trees (json.ts:282). Operators refused then
(probed: `a + b` on two V128s is E0200 "requires numeric operands").
types.ts's layout helpers already answered the width question the refusals
deferred — both slot-size functions return 16 with "never reached: V128 is
refused inside heap objects" (types.ts:1086, 1110). Spec side: the V128
chapter is types.md:79-115; the memory internals name the V128 field refusal
in the pass-through law (internals/memory.md:307).

## 4. The two candidates

### (a) `Vec[T, N]` — a compiler-provided generic over lane families

```rho
let a: Vec[f32, 4] = aArr.loadVec(0);          // window load, N pins the width
let b = Vec[f32, 4].splat(2.0);                // const args never infer — the list is mandatory
let c = a * b + 1.0.splatTo[f32, 4]();         // operators via compiler-provided impls
let x = c.lane(0);                             // compile-time lane literal
yArr.storeVec(0, c);
```

Under the hood this cannot be a value struct: a `value struct` rides one
wasm local per scalar member (items.ts:1697), so `{a: f32, b: f32, c: f32,
d: f32}` is four f32 locals, not one v128 — the whole codegen point would be
lost. `Vec[T, N]` must be a NEW compiler-provided builtin type kind: the
first builtin value generic (`Array[T]` and friends are all heap types),
whose every supported instantiation (`Vec[f32,4]`, `Vec[i32,4]`,
`Vec[f64,2]`, `Vec[i64,2]`, `Vec[i16,8]`, `Vec[i8,16]`) maps to prim-v128
plus a lane tag.

What it needs that (b) does not:

- **Inference valves.** "A const argument is never inferred" (the const
  generics law, generics.md:159-160): every constructor and every
  expectation-less local must spell the list. `Vec.splat(2.0)` cannot
  decide N; the ergonomics carry brackets through every line.
- **A supported-shape refusal law.** The (T, N) product users can spell is
  far wider than the six shapes wasm lowers: `Vec[f32,2]`, `Vec[i64,4]`,
  `Vec[bool,4]`, `Vec[f16,8]`, `Vec[T,N]` at a parameter... each needs the
  named "unsupported vector shape" error the acceptance line demands. Six
  of the plausible spellings work; the rest are new diagnostic surface.
- **A monomorphization rule for op selection.** The generics law's own
  machinery would carry the arithmetic: "One compiled body per argument
  tuple ... the mangled key spelling each const parameter's value in
  parameter order" (spec/reference/generics.md:166-170), "Each instantiation
  is a separate monomorphic copy, type-checked when first needed"
  (generics.md:117). But rho bodies have no type-directed dispatch — a
  generic `impl Add for Vec[T, N]` body cannot say "lower as `f32x4_add`
  when T is f32". Either the monomorphizer learns to select concrete SIMD
  operators by (T, N) at instantiation time (a new rule in the exact layer
  the generics laws guard), or std ships ~six impls per operator trait by
  hand (`impl Add for Vec[f32, 4]`, `impl Add for Vec[i32, 4]`, ... across
  Add/Sub/Mul/Div/BitAnd/BitOr/BitXor/Shl/Shr/Neg) — compiler-provided
  source impls over a builtin type, whose coherence the duplicate-impl law
  must then police against user re-impls.
- **The binary-interface law's cost.** "A const-generic item is a generic
  item, and generics do not cross a binary interface. An instantiation
  reaches the consumer only through the list the package records"
  (generics.md:206-209; the packaging law at :275-277). Generic vector
  kernels (`fn axpy[T, const N](...)`) stay source-package items; a binary
  kernels package (the @rho-libs/kernels shape) exports only recorded concrete
  instantiations, one row per (T, N).
- **A twin-spelling hazard.** `[f32; 4]` already exists (the fixed array,
  builtins.md:1062) as a four-slot inline group. `Vec[f32, 4]` would be a
  second "four f32s" with a different representation (one v128 local, not
  four f32 slots), distinguishable only by the brackets.

### (b) Typed family values — six builtin primitives

```rho
let a: F32x4 = aArr.loadF32x4(0);      // the window returns the family
let b = F32x4.splat(2.0);              // the type name IS the whole list
let c = a * b + F32x4.splat(1.0);      // builtin operators, per-lane IEEE law
let d = I32x4.truncSatF32x4S(c);       // conversions are associated, direction in the name
let x = c.lane(0);                     // compile-time lane literal, law unchanged
yArr.storeF32x4(0, c);
```

`F32x4`, `I32x4`, `F64x2`, `I64x2`, `I16x8`, `I8x16` become primitives whose
operators are builtin — exactly the scalars' own arrangement, and the law
that requires it already exists: "Primitive types keep their built-in
operators: an operator-trait impl targeting a primitive is rejected"
(generics.md:78-80). No impl machinery, no monomorphization rule, no
supported-shape law (an unsupported shape has no name to spell), no
inference valve (the type carries the family), no boundary restriction (a
concrete primitive crosses every package signature the way `f32` does —
the extern/export refusal to the JS host stays, signatures.ts:506-553).
Under the hood each is the existing prim-v128 value plus a lane tag the
checker tracks; every method is today's method minus the family prefix it
no longer needs (`a.add(b)`, `a.lt(b)`, `a.lane(0)` on an `F32x4`), the
splat is an associated function (`F32x4.splat(x)`), and the lowering is
byte-identical (the checker's recorded `simdOp`/`simdLanes` pair just
arrives from the receiver's type instead of the method's name).

## 5. The comparison

Both designs: refuse family mixing as a type error; keep vectors pure
values with no heap allocation; keep the window load/store methods on
Array/Bytes with today's bounds laws and Unchecked twins; lower to the
existing v128 IR with no runtime call in a hot loop; keep the
determinism/bit-identity surface (the reassociation note, the exact-order
integer laws) untouched; keep `V128` for the raw mnemonic module.

| criterion | (a) `Vec[T, N]` | (b) family values | verdict |
| --- | --- | --- | --- |
| type-checking power (family mix = type error) | yes — distinct instantiations | yes — distinct primitives | tie |
| pure value, no allocation | yes | yes | tie |
| lowering/IR/emitter change | none (same recorded op+lanes) | none | tie |
| checker implementation size | new builtin generic type kind + supported-shape refusal law + compiler-provided operator impls (six per trait) OR a type-directed op-selection rule in the monomorphizer | re-key `SIMD_V128_METHODS` (surfaces.ts:240) into six per-type tables; widen the splat table (surfaces.ts:335); wire the family binops into the operator path the way scalar primitives' are; IR, emitter, scan.ts untouched | **(b), decisively** |
| invalid spellings to diagnose | `Vec[f32,2]`, `Vec[i64,4]`, `Vec[bool,8]`, ... — a new E-code family over the (T,N) product | none: an unsupported shape has no name | **(b), decisively** |
| constructor spelling | const args never infer (generics.md:159-160): `Vec[f32,4].splat(2.0)` — brackets on every construction | `F32x4.splat(2.0)` — the name is the list | **(b)** |
| operators (`a * b + c`) | compiler-provided impls over a builtin generic, or a new monomorphization rule; user re-impl coherence to police | builtin on primitives, protected by the existing rejection law (generics.md:78-80); semantics = the lane law, like `i32 +` | **(b)** |
| compares | methods either way — the mask is not rho's `bool`, so `==` cannot carry the mask law | same; mask methods (`a.lt(b)`), family-typed masks make `bitselect`'s operands all-one-family, which today's `(V128, V128, V128)` cannot say | **(b) slightly** — typed masks close a real silent-mix hole |
| binary-interface reach | generic kernels are source-package items forever; exports ride the recorded instantiation list (generics.md:206-209) | concrete primitives cross every package signature like `f32`; the kernels package exports normally | **(b)** |
| Array/Bytes conversions | `a.loadVec(0)` with N from the parameter/expectation — or another bracket | `a.loadF32x4(0)` — today's names, the family in the return type | tie; (b) keeps existing spellings |
| `[T; N]` interaction | two spellings for "four f32s" with different reprs | `F32x4` vs `[f32; 4]` are visibly unrelated kinds | **(b)** |
| lane literals / extract-replace | compile-time literal law either way (methods.ts:1140-1160; the E0215 precedent at builtins.md:1062 if `[i]` indexing is later adopted) | same | tie |
| completion/LSP | completions list every (T,N) method generically | completions after `F32x4.` show that family's ~25 methods, not 169 flat names | **(b) slightly** |
| migration of the 170 wrappers + 193 arm sites | textual either way (§1: wrappers carry zero runtime weight) | textual; method names mostly lose their prefix | tie |
| V128 in structs/arrays/payloads (the layout slice) | shared work — the refusal is on the value kind, not the spelling; layout must admit a 16-byte slot (items.ts:2250; types.ts:1086/1110 already answer 16) | same shared work | tie — and explicitly NOT a reason to prefer either |

Three decisive criteria, all pointing the same way: **implementation size**
((b) is a table re-keying; (a) adds a type kind, a monomorphization rule and
an impl-machinery question in the generics layer), **the invalid-shape and
inference-valve burden** ((a) spends new diagnostics and mandatory bracket
lists on shapes the product cannot lower; (b) refuses by nonexistence),
and **boundary reach for the kernels packages** ((b)'s concrete types cross
binary interfaces; (a)'s generic helpers never do).

## 6. The decision and the supporting questions

**Family values.** Six builtin primitives — `F32x4`, `I32x4`, `F64x2`,
`I64x2`, `I16x8`, `I8x16` — the exact `SimdLanes` set (types.ts:793),
replacing `V128` as the presented surface. `V128` survives as the raw
module's assembler value (slice 3's `std/simd/raw` keeps it, its
instruction coverage and its tests), with six free bitcast bridges during
migration (`v.asF32x4()`, and `bits.v128()` back — no instruction, pure
typing) so mid-migration arms can compose the two surfaces.

Supporting questions the choice implies, each decided:

- **Lane literals.** The compile-time-literal law is unchanged — the wasm
  instruction carries the lane as an immediate (ir.ts:627-630) and the
  checker already refuses a runtime lane (methods.ts:1140-1160, E0206).
  Spellings: `v.lane(i)` / `v.withLane(i, x)` (today's extract/replace
  re-keyed). `v[i]` indexing with the fixed-array's own literal law
  (builtins.md:1062, E0215) is a possible later sweetener riding the index
  path — deferred, not decided here.
- **Splat.** `F32x4.splat(x)` / `I16x8.splat(x: i32)` as associated
  functions (the narrow splats keep taking i32 and the low-bits law,
  simd.rho:152-164). The scalar-receiver splat methods (`x.f32x4Splat()`)
  demote with the raw surface. A constant-argument splat keeps the
  `v128.const` fold (fe-instr.ts:757-772) — typed constants become real
  vector constants for free.
- **Operators.** Builtin per family, joining the scalars: `+ - * /` and
  `min/max` laws per lane, Neg, and the integer families' BitAnd/BitOr/
  BitXor/Shl/Shr (shift count i32, modulo the lane width — today's law).
  The compare **masks stay methods** (`a.lt(b)` answering the family's
  mask type), because rho's `==` answers `bool` and the mask is not one;
  an all-lanes `==` bool on vectors is a distinct semantic (its lowering is
  mask + all-true, a shape the IR does not carry yet) and is **deferred**
  with its own pin if a use asks. `bitselect` becomes a per-family method
  (`a.select(b, mask)` — all three one family), closing the cross-family
  mask hole §4 notes.
- **Shuffle/bitspell exposure.** Keep exactly today's exposure: `I8x16.
  shuffle(other, ...16 literals)` (methods.ts:1109-1124) and the swizzle
  wrapper. No higher-level permute vocabulary in this design — nothing in
  the accelerated arms asks for one yet.
- **Conversions.** The conversion set is today's, re-keyed and family-named
  — the direction rides the name because wasm's ops are directional:
  `F32x4.convertI32x4S(iv)`, `I32x4.truncSatF32x4S(fv)`, `F64x2.
  promoteLowF32x4(fv)`, `I16x8.extendLowI8x16S(bv)`, the narrow pair taking
  two sources, as associated functions (source family is the argument's
  type, and a wrong-family argument is now the ordinary type error). No
  `as` casts — the V128 cast refusal's reasoning (expressions.ts:941-945)
  extends to the families: lanes move through named conversions.
- **Arrays/Bytes.** Window load/store methods keep their names and laws.
  The Array spellings are family-typed windows (`a.loadF32x4(i)` returns
  `F32x4`); the Bytes spellings keep the same shape because the
  REINTERPRET is the operation's meaning — `b.loadI16x8(i)` reads raw bytes
  as eight i16 lanes (simd.rho:1321-1322), and the family in the name is
  the reinterpret's target, not a repetition. The extended loads stay
  methods on Bytes returning `I16x8`/`I32x4`/`I64x2`. Fixed-array
  conversions (`F32x4.toArray() -> [f32; 4]`) are deferred — no accelerated
  arm needs them while windows exist.
- **No `F16x8`.** The half-float families stay bits-over-`I16x8` (the
  `Array[f16]` window rides the i16x8 shape, plan.ts:153-156); no new
  family, matching wasm.
- **Order.** Typed vectors land **before** the raw-surface demotion. The
  dependency is direct: slice 3's acceptance — "stop presenting them as the
  normal SIMD API" and "re-express the accelerated arms on the typed layer"
  — needs the typed layer to exist, and the arms rewrite is what proves the
  two-arm bit-identity pins across the move. The vectorizer slices (1 and
  the remarks slice) are untouched by this choice; the typed layer and the
  vectorizer meet only at the IR, which neither changes.

## 7. The migration path (each slice green and reversible)

The typed-vector bullet itself breaks into four sub-slices (numbered here;
the typed-vectors plan's own slice list — vectorizer, remarks, typed
vectors, raw demotion — stays as written, with typed vectors third and
demotion fourth):

1. **The six types and the method re-key.** The checker gains the family
   primitives and per-type method tables (the mechanical re-key of
   surfaces.ts:240's map; splats as associated functions; the E0214
   placement law's messages re-worded per family name); the lowering takes
   `simdOp`/`simdLanes` from the receiver type. std/simd gains a typed
   submodule whose functions mirror the wrappers' laws over the new types;
   the raw wrappers stay untouched. Tests: type-error pins for every
   cross-family call shape the probe rides (§8's first bullet, each now a
   named compile error); per-family compile pins asserting the emitted
   module carries the same 0xFD bodies as today's raw spelling (byte-shape
   pins in the wasmparity style); leak-free run pins — a typed kernel's
   checksum equals the raw twin's bit for bit, `__rho_live_objects() == 0`
   (a vector allocates nothing).
2. **Operators.** The builtin operator wiring per family plus the operator
   pins: `a * b + c` compiles to the same three 0xFD instructions the
   method spelling emits; the compare-mask methods stay off the operator
   set (pin: `a == b` on `F32x4` refuses, naming the mask law); shifts take
   the i32 count with the modulo law; the `v128.const` fold survives the
   operator spelling.
3. **Conversions, bridges, windows.** The conversion set re-keyed as
   associated functions; the six `V128` bitcast bridges; the Bytes
   reinterpret loads typed. Tests: round-trip pins (convert → convert-back
   is the identity where the wasm ops promise it), the narrow
   saturating/low-bits laws, the extended loads' sign/zero laws against
   byte values, the window bounds/trap-parity pins unchanged from today's.
4. **The layout widening (shared work, gated on this design either way —
   and the only sub-slice the spelling choice does not shape).**
   Field layout admits the 16-byte slot — struct fields, group-array
   elements at stride 16 (the groups.ts family), inline-enum payloads,
   closure-capture words — lifting the E0214 placements items.ts:2250
   deferred, the host boundary refusal staying (signatures.ts:506-553).
   Tests: layout pins (offset/stride assertions in the dts/abi shape), a
   struct-of-vectors kernel compiling allocation-free, the ABI walk
   refusing the families at extern/export exactly as V128 refuses today,
   and the duplicate-pin of every §1 refusal that REMAINS (captures box a
   16-byte word once the env layout carries it — the refusal list shrinks,
   it does not vanish).

Reversibility: every slice is additive over the raw surface (which keeps
compiling through all four); the only cross-surface edits are the arm
re-expressions, which belong to slice 3 and keep their bit-identical
two-arm pins there.

## 8. The measured basis (probes through the real pipeline)

All probes compiled+ran with the built CLI (`node packages/cli/dist/cli.js`,
this worktree at master, `/tmp/vecprobe/`):

- **Family mixing compiles today and silently reinterprets**
  (`mix.rho`): `i32x4Splat(1065353216)` (the bits of f32 1.0) →
  `i32x4Add` answers `2130706432` (the integer law's own answer), the SAME
  vector through `f32x4Add` answers `2.0` per lane, `i32x4TruncSatF32x4S`
  back reads `2` — proof the arithmetic ran in floats — and a genuine f32
  vector fed to `i32x4DotI16x8S` answers `264257536` without a diagnostic.
  The typed layer's pins turn these rides into named type errors (the
  trunc-sat stays a legal associated conversion).
- **The placement refusals, verbatim** (`struct.rho`, `array.rho`):
  `field 'origin' of struct 'Ray' cannot hold V128: the SIMD vector is a
  pure value type ...` (E0214) and `Array[V128] elements cannot hold V128`
  (E0214) — the messages the widening sub-slice (§7.4) re-words per family.
- **Operators refuse today** (`ops.rho`): `a + b` on two V128s is E0200
  "operator '+' requires numeric operands" — slice 2's operator wiring
  replaces this refusal with the per-family lane laws.
- **The wrapper burden is source-only** (`mix.rho` build report): the
  simd unit contributes `0 bodies, 0 bytes`; the six used wrappers inline
  into `main` (435 bytes), the other 164 tree-shaken by name; imports
  stay `fd_write, proc_exit` only. The 8-lane axpy probe (`axpy.rho`)
  compiles and answers correctly on the raw surface — ten family-name
  occurrences for sixteen lanes. Migration is textual; no performance
  claim moves.

## 9. The rejected alternative's merits, preserved

`Vec[T, N]` is not a bad design — it is the right design for a language
whose vector surface did not already exist: one generic spelling, the dims
law's own parameter-chain ergonomics (`Mat[R, C]`, generics.md:181-190)
reading beautifully for kernel authors, and one method list instead of six.
Its costs here are all relative to what already exists: the family-keyed
tables, the family-spelled IR operators, and the family-named 170-wrapper
census mean the generic spelling buys uniformity the code underneath does
not have and cannot gain without a type-directed monomorphization rule.
The choice is also one-directional in (b)'s favor: if generic vector
kernels ever earn their keep, `Vec[T, N]` can be added later as a sugar
layer whose supported (T, N) set maps onto the family primitives — the
reverse migration (family values as derived sugar over a generic) has no
clean path, because the primitive operators and the boundary law would
rest on machinery built for the generic first. Nothing in this decision
forecloses the kernels package: its exported signatures are
concrete either way.
