# Design note: nullable-pointer `Option[heapT]` (the niche repr)

The memory audit's ranked open lever (`lab/mem/README.md`, "Design note
first" and "The champions"). The measured basis is probe 20
(`lab/mem/probes/20-option-struct-100k.rho`): 100k live `Option[S3]` =
Some pays 16 B wrapper + 24 B pointee + 4 B slot = 44 B/element; the
wrapper is 36% of the element's bytes. This note settles the design the
audit gated the landing on. It was written against the tree at
`4bb285fac`, with every load-bearing claim verified by compile+run
through the real pipeline (the verification probes are listed in the
appendix; all ran under the memory-bounded runner).

**Status: landed.** The stamp, the guards and the declension live in
`types.ts`'s nullable-pointer law and `lower.ts`'s declension walk; the
landing's gate record is `lab/results/option-niche-gate.json` (probe 20
re-measured 105p -> 74p against the -25% gate) and the adversarial
probe net is `packages/compiler/test/option-niche-probes.test.ts`; the
landing's record section is `lab/mem/README.md`'s "Landed:
nullable-pointer `Option[heapT]`", which also names the two refusals
the landing added to this note's list (`Option[weak[T]]` keeps the
boxed wrapper, and every instantiation a runtime helper-built Option
reaches declines).

Headline: **the niche is a semantic split at exactly three emit cases,
not a signature split.** Every wasm position that carries an
`Option[heapT]` today carries one i32 word (the wrapper pointer); under
the niche it carries the same i32 word redefined — 0 = None, the bare
payload pointer = Some. No local, parameter, return, field, element,
slot or capture changes width, and the RC machinery is already
null-safe end to end (`emitNotHeapObject`, `alloc.ts:679-683`, guards
`rho_dup`/`rho_drop`/`rho_drop_child`/`rho_weak_dup`/`rho_weak_drop`),
so the disposal walk needs no correctness change at all. The whole repr
lives in what `allocEnum`, `enumTag` and `loadPayload` emit, plus three
conversion sites (static-pool constants, `weak().upgrade()`, and the
boundary declension).

## 1. The law — which instantiations take the niche

`Option[T]` is an interned two-variant enum built by
`getOrCreateOption` (`types.ts:2080-2106`): variant 0 = `Some(T)`,
variant 1 = `None`, `genericBase = "Option"`. Its representation is
decided by the same machinery every enum rides:

- A **non-heap** payload (scalars, value structs, inline enums) makes
  the whole Option an **inline enum** (`enumQualifiesInline`,
  `types.ts:812-836`; the heap refusal is `types.ts:822`) — a group of
  scalar locals, no object, no RC. `Option[i32]` is inline TODAY:
  verified by the compiled module's helper names (`rho_array_pushgii` /
  `rho_array_getgii` — the group-array family) and by the checker's
  element-eq law accepting it where it refuses boxed enums
  (`int-literals.ts:148-162`; probes eq3/eq4/eq5 in the appendix).
  **There is no niche question for a non-heap payload: the wrapper no
  longer exists.** (The audit's "cannot help `Option[i32]` — 0 is a
  valid payload" framing predates the inline-enum repr; today's reason
  is simpler: nothing allocates.)
- A **heap** payload refuses the inline layout, so `Option[heapT]`
  boxes (`isHeap` at `types.ts:959-982` answers true for a non-inline
  enum; `layoutEnumVariants` stamps `inline` at `types.ts:1787`). This
  is the wrapper the niche deletes.

**The niche law.** A boxed enum def takes the nullable-pointer repr —
a new `def.niche = true` stamp beside the `inline` stamp — iff ALL of:

1. `def.genericBase === "Option"` (the landing's scope; see the
   generalization refusal below);
2. the `Some` variant carries exactly one slot and the `None` variant
   carries zero slots;
3. the slot's type is heap (`isHeap(slotType)`);
4. the slot type's **value domain excludes 0**. Every heap type's
   values are non-null pointers (allocator results, static-pool
   immortals, deferred slots are definite-assignment-gated so 0 is
   never observably read) — the ONE exception is a niche-Option type
   itself, whose `None` is 0. So the check is `!isNicheEnum(slotType)`.

`def.niche` changes **nothing** the type system says: `isHeap` stays
true (the value is a counted pointer-or-null word; every slot-walk law
must keep walking it), `wasmOf` stays `"i32"`
(`types.ts:573-582`), `inline` stays unset, type names, `typeId`s,
diagnostics and the `canEq`/`canCmp` laws are untouched. The stamp is
computed inside `layoutEnumVariants` next to the inline stamp — the
same well-foundedness argument applies (a payload's own def is laid out
before the Option instantiates, `types.ts:1779-1787`'s comment), and
the recursion in rule 4 reads only already-complete defs.

### The nested answer

**`Option[Option[heapT]]` keeps the outer wrapper.** The inner takes
the niche (its payload is heap, null-free), which makes 0 a legal value
of the inner type — `Some(None)` would collide with the outer `None`.
Rule 4 refuses the outer. The outer stays boxed, holds the inner's
word at +12, and its disposal walks that slot through `__rho_drop_child`,
which is null-safe — `Some(None)` (slot word 0) drops as a no-op,
`Some(Some(x))` drops `x`. No walk change is needed for the nested
shape. **A test must pin that `Some(None)` and `None` stay
distinguishable** (the match must select different arms; see section
6).

`Option[Option[i32]]` is not a niche case at all: the inner is an
inline group (non-heap), so the outer's payload is a non-heap group
embedded in the boxed slot (`types.ts:326-328`), too wide for the
inline budget — boxed today, boxed after. `Option[Option[Option[i32]]]`
(probe 14) likewise: the nesting-through-inline question is decided by
`enumQualifiesInline`'s two-word budget, untouched by this landing.

### The refusal list

- **`Option[T]` over a non-heap T** — already inline; no object to
  delete (see above).
- **`Result` — always.** Both variants carry payloads (`Ok(T)`,
  `Err(E)`); there is no nullary variant, so no variant can claim 0 as
  its dedicated representation. `getOrCreateResult`
  (`types.ts:2192-2224`) never satisfies rule 2. Err-over-heap stays
  boxed exactly as today.
- **User generic enums** — the landing scopes the stamp to
  `genericBase === "Option"`. A user `enum E { Leaf(S3), Nil }` shape
  would satisfy the structural rules, but the Option framing gives the
  measured basis and the bounded audit surface; generalizing is future
  work behind its own measured beneficiary (recorded, not proposed —
  the same discipline as the scalar-enum unboxing refusal,
  `lab/mem/README.md` "Refused on the record").
- **Any instantiation that reaches a boundary surface** — see
  section 2's declension.

## 2. ABI split by position

The representation is internal. Per position, what changes and why:

| Position | Today | Under the niche | Why this answer |
|---|---|---|---|
| local | one i32 (wrapper ptr) | one i32 (payload ptr or 0) | `wasmOf(enum)` = "i32" (`types.ts:573-582`); width unchanged. A fresh slot's zero-init law ("a heap local's null is the same zero", `lower/builtins.ts:1595-1596`) now MEANS None — no observable change (reads are definite-assignment-gated). |
| param | one i32 | one i32 | `flattenWasmParams` (`types.ts:1563-1580`) — unchanged list. Callee reads 0 as None. |
| return | `[i32]` | `[i32]` | `flattenWasmResults` (`types.ts:1598-1607`) — unchanged. |
| struct field | 4 B word slot, `heap: true` | same slot, same flag | `layoutStructFields` stamps `heap: isHeap(field.type)` (`types.ts:1642`); `isHeap(niche Option)` stays true so the struct drop arm (`drop.ts:429-447`) keeps walking the slot — null-safe. Struct SIZE unchanged (the slot was already one word). |
| array element | 4 B pointer slots, heap-array tag | identical | `arrayElemTag(elem, isHeapFlag(elem))` (`lower/builtins-collections.ts:65-68`) keys off `isHeap`, unchanged; the `ARRAY_HEAP` disposal arm walks slots null-safe (`drop.ts:263-280`). |
| map key | the enum IS the key box (`keys.ts:90-97`) | identical | the synthesized `__key_hash`/`__key_eq`/`__key_clone` walks (`keys.ts:130-154`) are ordinary checked rho — they lower through the same three ops and stay repr-blind. Hash distribution may shift (it reads the payload pointer where it read the wrapper pointer); equality drives correctness and is structural either way. |
| map value | vheap tag, 4 B slots | identical | `emitDropHashTableSlots` walks live slots (ctrl > 1) through `__rho_drop_child` (`alloc.ts:718-741`) — null-safe. |
| closure capture | one word slot, `heap: true` | identical | `layoutClosureCaptures` (`types.ts:1797-1821`); the closure drop arm walks null-safe (`drop.ts:508-521`). Capture eligibility is repr-blind (no group-refusal applies — verified: a closure capturing `Option[i32]` compiles, appendix probe 7). |
| static pool const | boxed wrapper object (`lower/constpool.ts:288-305`) | the PAYLOAD object only; None = 0 | see below. |
| `weak().upgrade()` result | runtime allocates the wrapper (`objects.ts:226-258`) | niche twin returns the bare pointer/0 | see below. |
| boundary crossing (exports, externs, `#[export]` types, dynamic face) | boxed shape recorded in `rho_abi_types` (`abi.ts:1316-1331`: kind `option`, size/tag/payload offset) | **the niche declines** — the module keeps the instantiation boxed | The crossing law is the boxed record (`dts.ts:18`: "crosses as ONE wasm i32, the heap object pointer"; the host builds the shell via `rho_abi_alloc_obj`, `abiwrappers.ts:151-183`). Converting at the boundary would add marshal code to every rich export's adapter (`exportsurface.ts:5` "a rich export points at its adapter function"); declining keeps the wire law byte-identical at zero code. Precedent: the inline-enum family already refuses boundary/collection/capture placements rather than boxing at the edge (`types.ts:322-324`; `abi.ts:1314`). Probe 20's own shape (no composite exports) still pays. |

**The declension.** After check, before lower: walk the module's
boundary surfaces (the signatures the checker's boundary walks already
classify — `checker/signatures.ts` consults `boundaryAbiValue`; the
same consultation points serve `extern-class`, `dynamic`, `mono`) and
clear `def.niche` on every `genericBase === "Option"` def found in any
crossing signature or exported type. Ordering matters: the const-pool
builder and the weak-upgrade call site read the flag at lower time, so
the declension must run before lowering. Soundness is total per module:
the flag is per-instantiation, and modules never share heap objects, so
two modules may represent `Option[String]` differently without ever
observing each other's bytes.

**What is observable across the CLI/project boundary: nothing that a
host reads today.** The `rho_abi` section's option record keeps its
boxed meaning (size/tag/offset — `abi.ts:1317-1331`); `RHO_ABI_MAJOR`/
`MINOR` (`abi.ts:63-64`) do not move; `.d.ts` text is unchanged
(`dts.ts:18` already documents the crossing as one i32); LSP sees the
same type names and diagnostics. The `typeId` of a niche def is still
minted (the drop table and the ABI type pool name defs, not objects);
only its allocation arm disappears.

**Required invalidation item.** The incremental reuse layer's
fingerprint folds lowering-input semantics only —
`reuseOptionsKey` (`incremental.ts:607-618`) hashes lowering flags,
and the per-function fingerprint hashes AST + resolved types
(`incremental.ts:15-31`) — none of which this landing changes. A
persistent reuse cache carried across the landing's compiler version
could serve stale boxed bytes for a fingerprint that now lowers
differently, and the byte-identity pin (`incremental.ts:11-13`)
compiles both ways in ONE process, so it cannot catch cross-version
staleness. The landing MUST fold the toolchain version into the reuse
invalidation (fold `version.ts`'s `VERSION` into `reuseOptionsKey`, or
add a repr-generation field to `ReuseLowerOptions`) — a checklist item,
not a design question.

## 3. RC interaction

The RC answer is: **no new RC law — null is already a legal slot value
throughout the machinery.**

- **None = 0 needs no dup/drop.** Every RC entry point is null-safe:
  `rho_dup` returns before the count write when `ptr < heapBase`
  (`alloc.ts:686-694`, the guard at `alloc.ts:679-683`);
  `rho_drop` ditto (`drop.ts:122-125`); `rho_drop_child` returns
  before any stack push (`drop.ts:18-21`); `rho_weak_dup`/
  `rho_weak_drop` ditto (`objects.ts:69-77`, `145-151`). A None slot
  costs zero RC work — which is strictly cheaper than today (a None
  allocates a 16 B shell at construction and frees it at the drop).
- **Some IS the pointer.** Construction moves the payload into the
  Option exactly as `allocEnum` moves it into the wrapper today: the
  RC pass's consume/init law for `allocEnum` (`rc.ts:1636-1644`:
  "Allocation consumes every payload value it stores") is unchanged,
  and the emit spells the same move the boxed form spelled after the
  allocation. Copies of the Option dup the pointer (`dup`,
  `fe-instr.ts:441-451` — null-safe helper); moves zero the source
  (`zeroIfHeap`, `fe-instr.ts:417/483`); frame-end drops release it.
  The strong count rides the pointee exactly where it rode before,
  minus the shell.
- **The disposal walk needs no correctness change.** The walk's stack
  push cannot see a null: `__rho_drop_child(0)` returns at
  `drop.ts:18-21` BEFORE `__rho_drop_push` (`drop.ts:42`). Every
  position that holds a nullable word — array slots (`drop.ts:263-280`),
  struct fields (`429-447`), enum payload slots (`474-503`), closure
  captures (`508-521`), hash-table slots (`alloc.ts:718-741`, live-slot
  gate then null-safe children) — loads and calls the child walker,
  which skips 0. The weak-reachability snapshot, the dying marker, the
  `br_table` dispatch and the recycle tail are all untouched.
- **Optional table hygiene.** A niche def's arm in the drop walk's
  `br_table` (`drop.ts:474-503`) and its size-recovery entry in
  `rho_weak_drop` (`objects.ts:170-177`) are dead (no object ever
  carries that tag). The emitter should skip niche defs in both lists —
  a density win, not a correctness need.
- **weak[T].** No interaction with the weak counts themselves: a
  `weak[T]` value stays the same pointer with counts moved
  (`rho_weak_new`, `objects.ts:211-218`), and `Option[weak[T]]` takes
  the niche (weak values are checker-guaranteed non-null; the upgrade's
  None is the Option's own None). The upgrade path changes shape — see
  below.
- **The exit-time walk stack.** The round-three fact
  (`lab/mem/README.md:537-549`) measured 100k dying children costing
  ~400 KB of walk-stack entries. Probe 20's exit walk queues 100k
  wrappers + 100k pointees today; under the niche it queues 100k
  pointees — halved. (The peak the gate reads moves before exit
  either way.)
- **Reentry/reuse guards.** No new allocation or free site class
  exists: the pointee's alloc/free ride the same `rho_alloc`/free-list
  paths the wrapper+pointee pair rode, and None construction now
  allocates nothing. The `mem/reentry-reuse` claims
  (`tools/claimcheck.mjs:1772-1906`) pass unchanged; the differential
  suite re-runs them as-is.

**`weak().upgrade()`.** Today `rho_weak_upgrade(ptr, optTypeId,
optSize)` allocates the None shell and rewrites the tag on Some
(`objects.ts:226-258`; the call site passes `typeId`/`size` at
`lower/builtins.ts:560-566`). The niche twin is strictly simpler:
`if ptr != 0 && *(ptr) > 0 { rho_dup(ptr); return ptr } else { return
0 }`, then `rho_weak_drop(ptr)` — no allocation, no tag arithmetic.
Register it beside the existing body (`runtimedefs.ts`) and let the
call site pick by the def's niche flag. Keeping the old body for boxed
Options (Result-adjacent instantiations, boundary-declined modules)
keeps the change additive.

## 4. Lowering plan — where the niche fires

The design's core claim: **the repr is carried by three IR ops whose
emit consults the operand's static type** — the exact pattern the
inline enum already uses (`enumTag`'s inline consult at
`fe-instr.ts:1205`). Nothing above the IR changes.

Smallest file list:

1. `packages/compiler/src/types.ts` — the `niche?: boolean` stamp on
   `EnumDef`, computed in `layoutEnumVariants` beside the inline stamp
   (`types.ts:1787`); export `isNicheEnum(type: RhoType): boolean`.
   ~35 lines.
2. `packages/compiler/src/wasm/emit/fe-instr.ts` — three cases:
   - `allocEnum` (`fe-instr.ts:382-420`): niche dst + variant 0 →
     `local.set dst` from the payload temp + `zeroIfHeap(payload)`;
     niche dst + variant 1 → `i32.const 0; local.set dst`. No
     `FN_RHO_ALLOC` call.
   - `enumTag` (`fe-instr.ts:1199-1219`): niche local →
     `local.get; i32.eqz` — exactly None's index 1 when null and
     Some's index 0 when not (`getOrCreateOption` declares Some first,
     `types.ts:2098-2101`). Two instructions replace load+shift.
   - `loadPayload` (`fe-instr.ts:1220+`): niche local → the payload IS
     the local — a plain move (`local.get loc; local.set dst`) + the
     same zero/dup plumbing the rc pass already spelled (its heap-flag
     rewrite at `rc.ts:1780-1811` is repr-blind).
   ~50 lines.
3. `packages/compiler/src/lower/constpool.ts` — `emitEnum`
   (`lower/constpool.ts:288-305`): a niche Some folds to the PAYLOAD
   object only (place the payload leaves; no header/tag/variant words —
   the wrapper's 16 B never enter the pool); the mention answers the
   pointee's address. A niche None value answers 0 at the mention site
   (`emitConstMention`, `lower/expressions.ts:942-963` gains the const
   0 case — `constAddr` can never answer 0 today). Verified basis: a
   `Some(S3{...})` const folds to the pool today (probe 2's data
   segment carries the wrapper + pointee); variant-1 spellings do not
   fold in any spelling tried (probe 4/5 built no pool object), but the
   None case must be handled defensively anyway. ~30 lines.
4. `packages/compiler/src/wasm/emit/objects.ts` +
   `packages/compiler/src/wasm/emit/runtimedefs.ts` — the
   `rho_weak_upgrade` niche twin + registration. ~27 lines.
5. `packages/compiler/src/lower/builtins.ts` — the `weak_upgrade` case
   (`lower/builtins.ts:560-566`) picks the helper by the flag. ~6 lines.
6. The declension pass (pipeline, between check and lower) — ~25 lines.
7. `packages/compiler/src/wasm/emit/drop.ts` — the optional dead-arm
   skip (`drop.ts:474-503`). ~10 lines.
8. `packages/compiler/src/incremental.ts` — the version fold into
   `reuseOptionsKey` (section 2's required item). ~2 lines.
9. `packages/compiler/src/version.ts` — the toolchain version bump any
   output-affecting landing carries.

What stays untouched (the audit surface, verified repr-blind):

- **The RC passes** (`rc.ts`) — slot-state driven; `allocEnum`/
  `enumInit`/`enumTag`/`loadPayload` cases (`rc.ts:1636-1708`,
  `1780-1811`) reason about consume/init/dup laws, never about layout.
- **The disposal walk's dispatch and arms** (`drop.ts`) — null-safe as
  built (section 3).
- **The checker** — `eqcmp.ts` (the structural Eq/Cmp synthesis,
  `canEq`), `int-literals.ts` (the element-eq refusals),
  `methods-enum.ts` (the method surface + trap law), `keys.ts`, the
  definite-assignment machinery: all type-level, and the niche adds a
  representation bit, not a type-law bit. Diagnostics are
  byte-identical.
- **`lower/match.ts`** — the tag dispatch (`match.ts:128-129`,
  `638-686`) and the switch path are keyed on variant indices the
  niche `enumTag` preserves exactly.
- **`lower/binary.ts`** — the `?` operator (`binary.ts:1082-1148`) and
  the compare paths spell through the three ops.
- **`lower/builtins.ts`'s enum_method block** (`1459-1668`) —
  isSome/isNone/unwrap/unwrapOr/map/mapErr/andThen/okOr all emit
  `enumTag` + `loadPayload` + `allocEnum`.
- **`coalesce.ts`** — same ops (`coalesce.ts:224`, `312-314`, `351`).
- **The mid passes** — `devirt.ts:190`, `unswitch.ts:280-293`,
  `tailrec.ts:867-963` treat the ops operand-generically (local-index
  bookkeeping); instruction spreads carry no repr state.
- **`abi.ts`, `abiwrappers.ts`, `dts.ts`** — the crossing keeps the
  boxed record and text.

## 5. Exactness traps

- **Option equality.** Direct `==` on `Option[T]` dispatches through
  the compiler-provided structural Eq impl (`ensureEqDefault`,
  `eqcmp.ts:182-231`; the synthesized body matches variant against
  variant then compares payloads, `eqcmp.ts:400-440`) — verified
  empirically: two distinct wrappers over equal-content payloads
  answer `==` true (appendix probe 2, eq2). Under the niche the same
  synthesized source lowers through the niche `enumTag` — None == None
  (0 == 0) true, Some(a) == Some(b) payload-deep, Some(x) == None
  false. The ordering family (`enumCmpTail`, `eqcmp.ts:445`) compares
  tags by declaration order then payloads — Some(0) < None(1) before
  and after, because the niche tag emit answers the same indices.
- **The array-eq cliff is checker-level, unchanged.** The builtin
  collection walk refuses boxed-enum and heap-struct elements outright
  (`firstUnsupportedEqElem`, `int-literals.ts:148-186`: "the builtin
  walk never dereferences"; verified: `Array[Option[S3]] ==` and
  `Array[S3] ==` both refuse E0208, `Array[Option[i32]] ==` compiles
  member-wise through the inline law). `Option[heapT]` stays boxed at
  the type level, so the refusal set is identical before and after.
- **unwrap on None — the trap law unchanged.** The None arm traps with
  `TRAP_KIND_OPTION_NONE`, the fixed-pool message and the call-site
  offset (`lower/builtins.ts:1585-1614`, the law stated at
  `checker/methods-enum.ts:19-22`); the arm becomes the null-test's
  else side. No new trap kind, no message change.
- **`unwrapOr` / `map` / `mapErr` / `andThen` / `okOr` / `isSome` /
  `isNone` / `?` / `??`** — all lower through the three ops; behavior
  pinned by the existing suites, which must stay green untouched.
- **Serde/json.** No compiler-side Option serde path exists:
  std/json's Json shape enum is a user-side enum (`checker/json.ts:72-
  127`), and the dynamic face crosses values through the boundary walk
  the declension covers. Nothing else to settle.
- **Checker diagnostics that must not change** — and don't, because
  the type system is untouched: the E0208 equality refusals (same
  elements refuse before and after), E0210 (const-initializer law),
  E0218 (the inline-array lost-write refusal), E0231 (no `unwrap` on
  Result; SIMD compare wording), the inline-eligibility refusals, match
  exhaustiveness (`checker/coverage.ts`, tag-based), and every
  `typeName` string.
- **`Some(None)` discrimination** — the nested law's test (section 1).
  The outer stays boxed precisely so its `Some(inner-None)` (slot word
  0) differs from its `None` (no object, match reads the outer's tag).
- **Static-pool constants** — a niche Some const materializes the
  pointee only; a None const lowers to 0. The `constAddr` pruning walk
  (`wasm/emit/constpool.ts:57-100`) keeps working (the pointee is
  rooted by the same mention); the immutable-RC header is written only
  for objects that exist.

## 6. The gate

**Basis, re-confirmed on the current tree** (memwatch-bounded
run, exact and load-independent columns): probe 20 = **105 pages**, live 0,
ret 0 — matching `lab/results/memfoot-face-retake-2026-12-31.json`'s
record. (The same run re-read probes 13 and 14 at 46p and 74p — the
current faces the retake records; the audit README's 74p rows for
13/15 predate the scalar-Option inline repr. Probe 20 is unchanged at
105p, exactly as the audit says: the lever is still open.)

**Law bytes.** Per element: 16 B wrapper + 24 B pointee + 4 B slot =
44 B today → 24 B pointee + 4 B slot = **28 B under the niche,
-36% law bytes** (the audit's own number). The harness's law column
(`lab/mem/run.mjs:87`, `lawBytes: 40` — "two objects per element")
moves to 24 ("one object per element") as part of the landing.

**The gate number: probe 20 must re-measure at most 78 pages** — the
audit's predicted band floors at -25% (105 × 0.75 = 78.75), and the
landing is judged by two consecutive clean runs (pages are
load-independent; the harness pins ret 0 and live 0 on every run).
Expected landing 72-76p: the population's law bytes fall 4.4 → 2.8 MB,
which moves it off the 105-113p step (the 4.8-5.0 MB band) toward the
51-74p band — the staircase law's own framing
(`lab/mem/README.md:193-219`): quote law bytes for the per-object win,
size the champion to cross a step, and the champion is already sized
(100k × 44 B sits 1.6 MB above the next step down; -1.6 MB lands it
there). The slot chain (4 B/element, ~12 pages at 100k) and the
documented grow slack ride both faces and do not gate.

**Secondary reads recorded, not gated:** module bytes move a few
hundred bytes down (the Some sites lose their `rho_alloc` calls) —
module bytes are not a quality axis; the exit walk stack halves
(section 3).

**Identity/differential tests** (the `enum-tag-pack-probes.test.ts`
pattern — inline sources through `compile` + `instantiateRho`,
asserting ret, `rcVerify.ok` and `live == 0`): a new
`packages/compiler/test/option-niche-probes.test.ts` covering:

1. **Value readback** — probe 20's own pin (head/tail fields through
   the option) plus a None-heavy twin (all-None population, leak-free).
2. **The position matrix** — the same behavior spelled through a
   local, a param, a return, a struct field, an array element, a map
   value, a map key (`Map[Option[S3], i32]` get/contains across
   None/Some), a closure capture, and a folded Some const: each must
   answer identically to its hand-pinned value, leak-free.
3. **The discrimination net** — `Some(None)` vs `None` select different
   arms; `Some(x) == Some(x-dup)` true; two independent Some's over
   equal-content payloads equal (the structural law, probe eq2's
   shape); `Some(x) != None`; the `<` ordering None/Some unchanged.
4. **The method family** — unwrap (Some and the trap spelled via the
   existing kind-8 pins), unwrapOr, isSome/isNone, map, andThen, `?`
   chains, `??` — over `Option[String]` and `Option[S3]`.
5. **weak** — `weak(x).upgrade()` over a niche Option: Some carries the
   object, None after retire, leak-free through the weak counts
   (the `examples/weak.rho` shape over a heap payload).
6. **The boundary declension** — a module whose exports carry
   `Option[S3]` params/results compiles with the BOXED repr (the
   `rho_abi` option record present; no niche emit): the host-visible
   bytes identical to today's shape.
7. **claimcheck rows** — `mem/opt-niche-struct-100k` (probe 20's shape
   under the leak law) and `mem/opt-niche-nested-somenone` (the
   discrimination case), following the `mem/enum-tag-pack` pattern.
8. The existing Option suites (checker/lower/runtime pins) stay green
   with zero edits — that IS the repr-blindness audit's evidence.

## 7. Risks and refusals — explicit refusal conditions

- **R1 — the declension must be total.** If any composite crossing
  (export signature, extern signature, `#[export]` type, dynamic-face
  conversion, component face) can serve a niche repr directly, a JS
  host reads payload pointers as wrappers — corruption at the ABI.
  Refuse the landing if the declension cannot be expressed as one
  predicate over the boundary walks the checker already computes.
- **R2 — the three-op surface must hold.** If any path forces
  repr-aware changes outside {`allocEnum`, `enumTag`, `loadPayload`}
  emit + constpool + weak-upgrade + declension — above all anything in
  `rc.ts` or inside `drop.ts`'s walk arms — the premise "the RC
  machinery is repr-blind" is false. Stop and re-scope; do not grow
  the repr into the RC passes.
- **R3 — no pointer tagging for nested Options.** `Option[Option[heapT]]`
  stays boxed. Bit-stealing a discriminator into the payload pointer
  would need masking before every dup/drop call and couples the RC
  helpers for a shape with no measured beneficiary. Refused here;
  a future note may revisit it.
- **R4 — the gate is the judge.** Two quiet runs reading 85p+ (> -20%)
  mean the staircase ate the win: revert or re-scope, and record the
  step — do not keep an ABI split that does not pay its audit. (79-84p
  lands with the law column verified at 24 and the step named in the
  audit README row.)
- **R5 — complexity blowup.** The design's point is the bounded
  surface: a file list growing past ~10 files, or production lines
  past ~500, or any checker/diagnostic change at all, is evidence the
  scope crept — refuse and re-cut.
- **R6 — the gc build.** Pointee deaths ride the ordinary walk; if the
  gc registry's class-end marker law needs a niche-specific write,
  that is R2's stop condition showing up on the gc face — refuse that
  shape, keep the landing scoped to the repr.

## 8. Effort

**M.** Production code ~180-260 lines net across 9 files (section 4's
list; the largest single piece is the declension pass plus the three
emit cases), tests ~250-350 lines (one probes file + two claimcheck
rows), plus the probe-20 re-measurement and the audit README row
update. One focused session for the code; the real work is the
surface audit — walking every `enumTag`/`allocEnum`/`loadPayload`
consumer to confirm repr-blindness (the note's section 4 list is that
walk's map; the suites staying green untouched is its evidence). Not S:
the declension and the reuse-invalidation item are load-bearing and
easy to get subtly wrong. Not L: no checker, RC-pass, walk-arm or
boundary-marshal work exists in the design.

## Appendix — verification probes run for this note

All compiled with the built compiler and run under
`python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 --timeout
...`; every probe ended ret as stated, live 0 where the leak law applies.

1. `const SOME: Option[S3] = Some(S3{7,8,9})` matched through a local:
   ret 0 — the static-pool Some path (data segment carries the boxed
   wrapper + pointee; the niche moves the pool entry to the pointee
   alone).
2. `eq1`/`eq2`: direct `==` over a boxed heap struct and over
   `Option[S3]` with two distinct wrappers over equal payloads: ret 0 —
   the Eq law is structural (`eqcmp.ts` synthesis), not identity.
3. `eq3`/`eq4`: `Array[Option[S3]] ==` and `Array[S3] ==` refuse with
   E0208 — the builtin element walk never dereferences
   (`int-literals.ts:148-186`).
4. `eq5`: `Array[Option[i32]] ==` compiles and answers structurally —
   `Option[i32]` rides the inline law.
5. Name-section scan of probe 4's module: `rho_array_pushgii`/
   `rho_array_getgii`/`rho_array_newgii` — scalar Options ride the
   group-array family (inline repr), no heap helpers.
6. `lab/mem/run.mjs --only option`: 13 = 46p, 14 = 74p, 20 = 105p
   (live 0, ret 0) — probe 20's basis confirmed on the current tree;
   13/14 match the retake record.
7. Closure capture of `Option[i32]`: compiles, ret 0 — capture
   eligibility is repr-blind (no group refusal fires).
8. A payload-carrying variant-1 enum const folded through a local:
   ret 0, and the module carries NO data section — variant-1 consts
   build at the mention site (runtime construction), so the niche's
   const-pool change touches only the Some path, with the None case
   handled defensively.
