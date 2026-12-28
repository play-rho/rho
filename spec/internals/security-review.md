# The boundary security review

The formal review the release-gates readiness record asks for: what the host
trusts when it loads and runs a rho module, what happens when the module
lies about each of those things, and which refusals are pinned. Written
2026-12 against `master`; every probe below ran through the real pipeline
(`instantiateRho`, the two WASI shims, a generated `--web` glue) with
hand-built hostile wasm bytes, and every fix and every accepted risk is
pinned or reasoned in a test that runs in the default suite.

Re-verified 2026-12-19 against the slice-view surface (field-path views,
the scoped freeze, builtin `Slice ==`, the `Bytes` ordering helper, the
lazy iterator's closure pipelines, the method-sugar replay gate): see
"Re-verification against the slice-view surface" below — one new fixed
hole (F7), one new accepted risk (the depth record's shape dependence),
and fresh probe evidence for every claim the new surface touches.

## Scope

The boundary is where rho meets its host. On one side: module bytes from a
producer the host does not have to trust — `instantiateRho`'s public
contract, the site's interop worker (bytes a reader pastes), the generated
glue's `load()` (a `.wasm` file shipped beside it). On the other side: the
host code those bytes can drive — the ABI version walk, the WASI
`fd_write`/`fd_read`/`proc_exit`/`rho.oom` shims (compiler text mode, CLI
byte mode, the glue's generated copies), the generated wrappers that cross
values both ways, and the CLI's run path that reads a module's trap record
back. Out of scope: the compiler's own attack surface (source → wasm; the
seeded fuzz owns that), the website's framework code (the worker time limit
is documented in `packages/site/src/assets/runner.ts` and is containment by
termination, not by validation), and any external engine's internals
(wasmtime, V8 — the trust floor the review builds on, not a thing rho
audits).

## Method

Hand-built hostile modules, not mutated source: a minimal wasm encoder (the
shape `packages/cli/test/cli.test.mjs`'s `buildFdWriteModule` already uses)
assembles modules whose import tables, data segments, export names, section
headers and `rho_abi` payloads say whatever the probe wants. Each probe
drives the real API and records the outcome — a pinned refusal, a clean
trap, a contained exception, or a hole (host crash, unbounded host
resource, a silent misread). Where an existing harness already covered a
surface — the boundary fuzz (`tools/boundary-fuzz.test.mjs`, argument
validation on every glue kind, composite shapes included), the reliability
contracts (`tools/reliability.test.mjs`, trap records, OOM aborts, the
ABI-mismatch refusal, instance reuse after traps), the CLI's
argument-validation laws (`packages/cli/test/web.test.mjs`) — the review
read the harness first and probed only past its edges.

## Findings, per surface

Each surface: what the host assumes, what a violating module meets, and
whether that was pinned before this review.

### 1. Module bytes → instantiation (`instantiateRho`)

The host assumes the bytes are a wasm module and, when they carry a
`rho_abi` custom section, that its headers are honest. The load order is
fixed: the ABI version check (`RhoAbiMismatch` when the section names a
version the host does not implement), the SIMD feature pre-check
(`RhoSimdUnsupported`), then the engine's own validation and instantiation —
the engine is the wall that turns malformed code into `CompileError` and
hostile imports into the missing-import `TypeError` naming the
`(module, field)` pair.

- **F1 — the version walk trusted section headers.** `readRhoAbiVersion`
  walked custom sections trusting the claimed name length and section size.
  Probe: a ~20-byte module whose custom section claims a `2^27`-byte name.
  Measured outcome before the fix: the walk built the string the claim
  described and died of V8 heap exhaustion — a **fatal, uncatchable host
  crash at ~4 GiB** from a few bytes of module. This was reachable from
  every `instantiateRho` load, the site's interop worker included. **Fixed**
  (in `packages/compiler/src/host.ts`, `readRhoAbiVersion`): the walk now applies the same
  bounds discipline as the full reader in `abi.ts` — a claimed length or
  size that leaves the module ends the walk with "no section", which hands
  the module to the engine's own validation. Probe after the fix: bounded
  (0.1 ms, no allocation). Pinned in `tools/reliability.test.mjs`
  ("reliability: the ABI version walk on hostile bytes").
- **F2 — a size the old walk read as a negative number rewound the cursor.**
  Probe: a section size LEB (`ff ff ff ff 0f`) the old `|=`-into-int32
  accumulation turned negative. Bounded in practice (the rewound position
  walks forward off the module), but the same unvalidated-header class as
  F1. **Fixed** by the same change: sizes accumulate exactly (`+`/`**`, no
  int32 wrap), and a body that would leave the module — or sit before the
  cursor — refuses.
- **A truncated `rho_abi` section names no version.** Probe: the section's
  name is whole, the version bytes cut by the module's end. Before the fix
  the walk read past the module's end and could report an invented version
  (a `RhoAbiMismatch` for a module whose only crime is truncation — a clean
  refusal, but one that lies in its message). After the fix: "no section",
  and the engine answers for the bytes. Pinned alongside F1.
- **Lying metadata counts are inert.** Probe: a `rho_abi` payload whose
  export count claims 1000 entries the payload does not hold, and one
  claiming `0xffffffe`. Outcome: `readRhoAbi` (the full reader) returns
  undefined — it was already bounds-checked and never throws — and glue
  generation therefore refuses to produce a wrapper set for the module;
  `instantiateRho` loads the module, because metadata is not code: the
  engine validated the code and the host read only the version word. No
  fix needed; the reader's contract ("the reader never throws") is what
  contained this.

### 2. Host functions the module calls (the WASI shims)

The shims assume the module's iovec arguments describe real memory: the
table, each span, and the result pointer. A compiled module always does —
the compiler's own emission builds them — so every caller before this
review was compiler-own. `instantiateRho`'s public contract has no such
producer guarantee, and the shims took the numbers raw.

- **F3 — `fd_read` trusted the span lengths; a bare host `RangeError`
  escaped into the module call.** Probe: a hand-built module calls
  `fd_read(0, iovs, 1, nread)` with one iovec claiming `len 0xfffffff0`
  against a 64 KiB memory. Outcome before the fix: the shim's fill wrote
  past the buffer and the typed-array `RangeError` propagated out of the
  export — neither a trap record nor an errno, breaking the engine's
  trap-containment story for hand-built bytes. **Fixed**
  (in `packages/compiler/src/host.ts`'s text shim and `packages/cli/src/wasi.ts`'s byte-mode shim):
  before any byte moves, the table, the result pointer and every span are
  checked against linear memory; a lie is refused with the shim's own
  `EBADF` (8), the same answer a bad descriptor gets. The check is a full
  pre-pass — every span is validated before the first pull — so a lie in a
  later table entry cannot cost the honest earlier spans their input or
  their bytes in memory; a fill-time-only check (each span validated as the
  fill reaches it) would fall short of that guarantee in a multi-iovec
  table, which is why the validation is a full pre-pass. Pinned in
  `tools/reliability.test.mjs` ("reliability: the boundary shim's iovec
  law") for both shims — the CLI's byte-mode shim is asserted to refuse the
  same lies the same way.
- **F4 — `fd_write` amplified module memory into host strings.** Probe: one
  call with 8000 in-memory iovecs, each claiming `len 0xfffffff0`, against a
  64 KiB memory. Outcome before the fix: **524,288,000 characters (~500 MiB)
  of host string decoded and concatenated from 64 KiB of module** — an
  8000x amplification in one call, scaling to V8-heap death on a module
  with more memory. After the fix the same probe decodes 0 characters: the
  first span that leaves the memory is refused with `EBADF` before any
  decode. Pinned with the iovec law.
- **The residual amplification is accepted** (see risks below): after the
  fix every decoded byte is backed by an in-memory iovec, but a module may
  still point many iovecs at the same bytes, so one call's host work is
  bounded by `(memory/8) × memory` in the worst case.
- **`proc_exit` never returns; `rho.oom` is opt-in.** Probe: a hand-built
  module importing `rho.oom` and exporting a function that calls it. With
  `oomHook: true` the call ends in exactly a `RhoOOM`; without the hook the
  module fails instantiation with the engine's missing-import `TypeError`
  naming `rho.oom`. Both pinned behaviors held; no change.
- **Import-name collisions keep the built-ins.** The documented
  `HostImports` precedence (a caller's `imports` cannot shadow
  `wasi_snapshot_preview1`; `rho.oom` binds only when asked; a rho-level
  `extern` re-declaring a WASI name shares the shim) is by design and
  unchanged.

### 3. The generated glue (`rho build --web`, `rho build --lib`)

The glue is a pair: wrappers generated from one module's `rho_abi` section,
baking its layout in — lengths at +12, data at +20, struct field offsets
recorded per the section's own law, never recomputed. The host-side
contract (`spec/versions.md`, "The ABI format version") says the pair is
refused loudly when the versions disagree.

- **F5 — the glue carried no runtime version guard.** The version appeared
  only in comments; `load()` instantiated whatever bytes it was handed.
  Probe: build a glue for module A, then load (a) a module whose
  `rho_abi` version claims 9, (b) a module compiled from different source.
  Outcomes before the fix: (a) loaded silently and computed — while
  `instantiateRho` refuses the same bytes with `RhoAbiMismatch`; (b) loaded
  and failed mid-call with an engine `TypeError` far from the cause. The
  spec's "caught at instantiation, not in production" was true only for
  hosts that route through `instantiateRho`. **Fixed**
  (in `packages/cli/src/glue.ts`'s generator): every generated `load()` now walks the
  source bytes' section headers — the same bounded walk F1 gave the
  compiler's host — and refuses with a generated `RhoAbiMismatch` class
  (named, with `moduleVersion`/`hostVersion`) unless the module carries a
  `rho_abi` section naming the glue's own version. A section-less module is
  refused too: the glue has no layout contract with it. Pinned in
  `packages/cli/test/web.test.mjs` ("web glue: the module-glue pair law"):
  own pair loads, foreign version refused naming both, section-less
  refused, and the hostile-header walk of the glue's own guard stays
  bounded.
- **Same-version foreign modules still load.** Accepted (risks below): the
  version counter is the pair law's granularity, and within one version the
  layout is fixed by the emitter; a "v3" module that lies about its layout
  violates the ABI law itself and is outside what metadata can catch.

### 4. Execution containment

- **Traps are records, and records are readable.** The reliability suite
  pins all four checked trap classes (out-of-bounds, division fault,
  stack-budget overflow, OOM abort) to escape as exactly a
  `WebAssembly.RuntimeError` with the record's kind word filled, the
  stranded-object law per class, and instance reuse with bit-identical
  results after any trap. The stack-budget check (default 512 KiB, per-export
  reset) and the memory-cap OOM abort are pinned there; this review found
  no way past them from hostile bytes.
- **F6 — the CLI's trap-record read had a bounds corner.** `readTrapRecord`
  reported "no record" for a missing memory export but would throw a
  `RangeError` on a memory too small to hold the record (a hand-built
  module can export zero pages). Probe: instantiate such a module, trap it,
  apply the read. Outcome: `RangeError` from the trap handler, replacing
  the trap's own report. Not reachable from `rho run` as this review found
  it (it then ran only modules it had just compiled, which always carry
  ≥ 1 page); `rho run` now also takes prebuilt modules — `rho run
  app.wasm` — gated on the module's `rho_abi` section, a version check
  rather than a trust boundary, so the bounded read below is the
  load-bearing defense: the sibling `resultErrWhat` already bounds its
  reads, and the function now does too. **Fixed**
  (in `packages/cli/src/cli.ts`, `readTrapRecord`): a memory smaller than the record
  reports no record, and the original trap propagates as itself.
- **A `start` section executes at instantiation.** Probe: a hand-built
  module with a trapping start function. Outcome: `RuntimeError` out of
  `instantiateRho` itself — contained, and no new capability (any export
  call runs module code anyway; the rho compiler never emits a start
  section). Documented here; no change.

## Fixes

| # | File | What |
| --- | --- | --- |
| F1/F2 | `packages/compiler/src/host.ts` (`readRhoAbiVersion`) | `readRhoAbiVersion` bounds-checks every header read: claimed name lengths and section sizes must fit the module and move forward; truncated or hostile headers report "no section" instead of building what the bytes describe. |
| F3/F4 | `packages/compiler/src/host.ts` (the text shim) | The text shim's `fd_write`/`fd_read` check the iovec table, the result pointer and every span against linear memory before any byte moves; lies get `EBADF`. |
| F3/F4 | `packages/cli/src/wasi.ts` (the byte-mode shim) | The byte-mode shim applies the same iovec law, mirrored comment for comment. |
| F5 | `packages/cli/src/glue.ts` (the glue generator) | Every generated `load()` walks the source's section headers (bounded, the F1 discipline) and refuses a module whose `rho_abi` version is not the glue's own — or that carries no section — with a named `RhoAbiMismatch`. |
| F6 | `packages/cli/src/cli.ts` (`readTrapRecord`) | `readTrapRecord` reports "no record" when the memory is too small to hold one, matching `resultErrWhat`'s existing bounds discipline. |
| F7 | `packages/compiler/src/checker.ts` (`checkBuiltinOptionSome` / `checkBuiltinResultCtor`) | The bare `Some(x)` / `Ok(x)` / `Err(x)` constructors run the value-struct/slice placement law on the payload they infer — the same refusal the spelled `Option[...]` / `Result[...]` type sites run — closing the inferred-ctor bypass the slice-view re-verification found (see F7 below). |

Pins: `tools/reliability.test.mjs` ("the boundary shim's iovec law" — both
shims, honest control calls included; "the ABI version walk on hostile
bytes"), `packages/cli/test/web.test.mjs` ("the module-glue pair law").
The pre-existing mechanical contracts — the boundary fuzz, the ABI-mismatch
refusal, the trap-record and OOM pins, `web.test.mjs`'s argument laws — all
stay green with the fixes in place, as does `tools/claimcheck.mjs`
(GREEN=578, RED=0 at the time of the review).

## Re-verification against the slice-view surface (2026-12-19)

The surface changed materially after the first review: field-path slice views
(`img.data[a..b]`,
a borrowed owner read through any depth of heap-struct hops), the scoped
freeze that guards the path while a view lives, builtin `Slice[T] ==`,
the `Bytes` ordering helper (`rho_bytes_cmp_borrow`), the lazy iterator's
closure-heavy pipelines, and the method-sugar receiver replay gate. The
review's standing claims that touch the new surface — bounds checking on
views and field paths, RC/borrow soundness under views, the shim
span-validation story, the leak law, the depth limits, the extern/ABI
gate — were re-verified by running hostile programs through the real
compiler and the real runtime (the house law: no claim without
execution). Every probe below ran; the outcomes are the record.

**Bounds on views and field paths — holds, with fresh records.** Creation
and element access on field-path views trap with the kind-1 record at
every extreme: a reversed range names the start (`img.data[3..1]` →
index 3, length 4); `i32.MIN` as start, `i32.MAX` as end, and both at
once report the true signed value with no wrap (index -2147483648);
element access past a field-path view's window names the WINDOW's length,
not the owner's (`v[2]` over `img.data[1..3]` → length 2), and the write
path traps identically; `Slice[byte]` views over `Bytes` obey the same
law. All compares are signed; nothing clamps. The bounds-elision law
interacts correctly with field-path views: the counting-loop proof and
the condition-spelled interval analysis both accept a field-path view's
len word and delete the in-loop check group when provable (IR shape:
exactly one `__rho_trap` remains — the creation check — with the
unchecked read surviving), and the kept-check twin (the post-step second
read) still traps with record (index 4, length 4). Pinned:
`slices.test.ts` "the security review's hostile probes" (the record
twins), `tools/claimcheck.mjs` `bounds/slice-fieldpath-poststep-traps`
and `opt/slicebounds-fieldpath-irshape` (the elision's firing shape and
its live trap, field-path legs).

**RC/borrow soundness under views — the freeze holds; one bypass found
and fixed (F7).** The freeze-defeat probes all refuse: a view escaping
via a closure capture (capturing the view variable itself —
"cannot capture a 'Slice[i32]' value in a closure" — as well as reading
the root in a closure body, which was already pinned); via a return
(a slice is never a function or closure return type — the signature law
refuses before any body runs); via a struct field, tuple, enum payload
(spelled types), `Array`/`Map`/`Set` element, `Weak[T]` inner, `dyn` box,
or a call result's field path (each names E0221's own voice); a second
root view over the same path while one is live, sibling fields
simultaneously legal. The conservative refusals hold too: an element
write through the path outside the viewed window refuses (the freeze is
path-based, not window-based). The defined behaviors hold with zero live
objects: mutation between per-iteration views is legal and each
iteration's view sees a consistent window (`push` between one iteration's
dead view and the next's fresh view; the scoped freeze ends at the
iteration's scope); a pre-view alias keeps the region live, its `push`
reallocates nothing the view sees (accesses re-read the data pointer;
the window's start/len stay fixed) — the documented mutable-collection
aliasing law, now pinned for field paths. The method-sugar replay gate
keeps its anchor: mut-call receivers over a frozen path refuse through
the replay (`img.resize(3, 3)` under a live view — the existing pin),
and the slices suite stays green with the replay gate's current gating.

- **F7 — the inferred enum-construction path bypassed the payload law.**
  The spelled-type sites refuse a slice in an `Option`/`Result` payload
  (E0221), but the bare constructors inferred the payload without running
  the placement check: `let o = Some(img.data[0..2]);` compiled. The
  boxed payload then kept only the view's OWNER word — the payload slot
  is one reference-sized word, the view is three — so the extracted view
  carried start 0, len 0: `v.len()` answered 0 and every checked element
  read trapped kind-1 (contained: the bounds check held, no memory
  outside the region was touched, and the freeze still engaged at view
  creation so the path could not be rewritten under the box). A
  compile-time law bypass with a silent miscompile behind it, not a
  memory-safety hole — but the same inference path is exactly how a
  future payload-slot change would bite. **Fixed** by running
  `refuseValueStructPlacement` on the payload both constructors settle
  on; `Some(view)` / `Ok(view)` / `Err(view)` now refuse with the
  spelled form's exact voice, legal payloads (tuples, strings, structs,
  arrays) still compile. Pinned in `slices.test.ts` ("the security
  review's hostile probes" describe, the inferred-ctor refusals).
  The generic-user-enum shape needs no fix: inferring a generic enum's
  type arguments from a slice argument refuses outright (E0225).

**Depth limits — containment holds; the record contract is
shape-dependent (accepted risk 7, since resolved by the stack budget).**
At this review's date the kind-4 call-depth record
still fired exactly at the limit for the benchmark shape (i32-only
frames: depth 5000 → record index 5000, length 5001). But frames heavier
than that shape exhaust the engine's native call stack FIRST: a
non-tail recursion taking a `Slice[i32]` parameter dies at V8's
"Maximum call stack size exceeded" around depth ~4000 (rho's 5000 never
reached); a function with ~300 locals dies the same way (the class
predates slices); and a lazy-iterator fluent chain of ~5000 `.map` wraps
— each wrap one nested closure frame per element — dies the same way,
stranding the whole chain's heap objects (measured: 10002 live objects
at death, growing by the chain size per repeated host call, bounded only
by the engine's memory ceiling). In every measured case the wasm trap
record reads kind 0: no record, no depth reached, no per-class
stranded-object accounting — the error is the engine's RangeError, not
the module's record. What still holds: the exception is contained in the
engine (no memory unsafety, no host crash), and every `pub fn` export
and `main` resets `g_frame_depth` at entry, so instance reuse after such
a death is safe (a re-run of a deterministic crasher crashes again,
bit-identically). Accepted because the rho limit cannot fire before the
engine's own stack floor for arbitrary frame weights — the floor is the
engine's, the same trust level as accepted risk 4 — and choosing a lower
limit trades a universal contract for a measured-on-one-engine guess.
What would reopen it: a documented per-function frame-weight budget, an
engine-agnostic stack guard, or a rho-level diagnostic for the
chain-depth shape.

**The shim story is unchanged, confirmed by execution.** The new runtime
helpers add no host-reachable surface: `rho_bytes_cmp_borrow` is a
module-internal function (runtime index 56, "pure buffer reads, calls
nothing" — it reads two Bytes headers' lengths and data pointers inside
linear memory), and the slice-eq walk is inline IR — a length gate
(unequal lengths answer false without touching an element; measured 0 ms
on a 3-vs-1 compare) then a cursor walk whose every element read goes
through the view's own bounds-checked read, not the unchecked hatch. The
module import section still names exactly the review's list
(`rho.oom` hook-mode only, `wasi_snapshot_preview1.fd_write`/`fd_read`/
`proc_exit`, plus declared externs). Re-run green with the new surface —
every test in each suite passes:
`tools/reliability.test.mjs` (the iovec law on both shims, the
hostile-header ABI walk, the four record classes on their benchmark
shapes), `tools/boundary-fuzz.test.mjs`, `packages/cli/test/web.test.mjs`
(the glue pair law, the bounded hostile-header walk, the
generated shims' span law).

**The leak law holds across the new surface.** Zero live objects after:
field-path views and per-iteration views; mutation between iterations;
the alias-while-viewed shape; slice `==` (gate and full walk; overlapping
windows of one root via the re-slice idiom); `Bytes` ordering (prefix
tie, first-byte difference, empty operands — the ordering suite borrows
both operands and pins zero live); eager and lazy iterator pipelines
including string-element chains; the fixed compiler suite's
compound-assign-through-view legs. The extern/ABI gate holds: a slice is
refused at `pub fn` parameters/returns and `extern` signatures (the
existing pin), and generic functions instantiated with a slice element
refuse at the return-type law.



## The closures-out surface (2026-12-23)

The fn-value kind (rho_abi 1.4) is a new boundary surface, so this review
extends over it before the piece lands: the callable a host receives for
an `fn`-typed extern parameter, the module-side registration table that
keeps its environment alive, the `rho_invoke` dispatch export, the
`rho_js_release` door, and the callable's own invocation path (the glue's
`__mkFn` machinery: validate, pack into the module's invoke area, enter,
decode, release). One real hole was found and fixed; the rest of the
surface held, with pins named below.

**F8 — the callable validated-as-it-stored, and never released what it
stored.** The first `__mkFn` draft interleaved argument validation with
argument storing and freed nothing: a callable declared `(string, i32)`
invoked with a valid string and a malformed integer allocated the string,
then raised — stranding the allocation the refusal should never have
made (the boundary's rejected-call law is "leaves nothing live") — and a
VALID invocation's rich arguments were never released at all, so every
callback firing with a string or buffer argument leaked one object per
call (visible in `__rho_live_objects`, permanent for the instance's
life). **Fixed** (in `packages/cli/src/glue.ts`, `__mkFn`): the callable
now runs a two-pass invocation — pass one validates every argument
(scalars and rich shapes alike) allocating nothing, pass two stores and
enters `rho_invoke`, and the invoke's rich inputs release immediately
after the call (they are transient inputs the closure borrows for the
turn, the same law the export path's check-then-store ordering holds).
The scalar range checks were audited against the export vocabulary while
re-writing the pass — the first draft missed the i32 range bounds
(`Number.isSafeInteger` alone accepts 2^31, which the wasm write would
silently wrap); the boundary fuzzer's new fn leg caught it on seed 6
before this review ran. Pinned by `tools/boundary-fuzz.test.mjs`'s
fn-value leg (250 seeds: a malformed invocation raises TypeError naming
`the callback` and the argument position with the export vocabulary's
exact phrases, never a wasm trap, the live count unchanged; a valid
invocation balances; canonical calls still answer exactly after the
garbage) and by `packages/cli/test/web-closures.test.mjs` (release
counting, idempotence, and the leak-free recorded-host shape).

**The registration table is module-private state, and its growth is
bounded by the module's own memory.** The table lives in the boundary
region below the heap start — unreachable from the host except through
the two specification exports — and grows through `rho_raw_alloc`
doubling, never shrunk: a host that registers millions of callables
grows the module's heap toward its own memory cap, and the growth is
visible (`__rho_live_objects` counts every retained registration). Not a
hole: the host asked for the callables. The release door answers the
table's remaining count and is idempotent — a double release or a
release of a never-registered environment is a no-op answering the same
count, so a hostile or buggy host cannot drop a row it does not hold
(pinned: web-closures "release answers the table's remaining entries
and is idempotent").

**`rho_invoke` with forged words is the raw-export trust class.** The
dispatch export takes `(slot, env)` and `call_indirect`s through the
module's own table; a host that calls it directly with arbitrary words
meets the engine's table-index/signature containment for a bad slot and
the wasm bounds checks for a bad pointer — the same containment every
internal export already answers for, and the same accepted trust model
(a host that bypasses the generated wrappers and calls raw exports with
forged arguments has stepped outside the contract the glue is; risks 4
and 6). The glue never exposes slot/env as properties — the callable
object carries `release()` and nothing else, so the only route to a raw
call is reading the module's exports directly.

**The re-entrancy bound is named and enforced.** Host callbacks that
re-enter (`cb` firing `run`, which fires `cb` again) save the entry
context per depth on the boundary region's save stack and trap past the
64-slot bound with the kind-4 record naming depth against the bound —
the engine's bare stack is never the wall (the same record a budget
overflow answers). The nested-entry law's pin drives five million
non-tail recursion levels after nested entries and requires rho's kind-4
record, not an engine stack exhaustion (`web-closures`, "the budget
still bites after them"); the module answers normally after the trap.

**The leak law holds across the fn kind.** Zero live objects after: the
recorded-host acceptance shape (a callable fired across host turns, its
boxed capture alive between firings, released at the end); release
idempotence; two registrations of independent closures released
independently; the typed convenience layer's callable with a rich
extern call beside it; every fuzz seed's refusal and every canonical
invocation. A host that never releases leaks its registrations by
design — the leak is the retained closure, counted by
`__rho_live_objects`, named in spec/abi.md chapter 5's crossing law, and
this review records it as the intended shape rather than a hole: the
module cannot know when the host is done with a callable, so the
release is the host's explicit word.



## The handle surface (2026-12-23)

The handle kind (rho_abi 1.5) is a new boundary surface, so this review
extends over it before the piece lands: the generated live class (its
construction, accessors, method delegates and the release roads), the
live-handle registry the walk's accept half reads, the
`FinalizationRegistry` fallback, the `rho_release` door, and the handle
parameter's accept path. One real hole was found and fixed; the rest of
the surface held, with pins named below.

**F9 — a methodless handle face shipped no release door.** The
`rho_release` presence check keyed on the method exports' `handleSelf`
flags alone, so a `#[export(handle)]` struct carrying no `pub` methods
still built the class — `new`/`fromValue` handed out live instances —
but exported no door: the glue bound `RELEASE` to `undefined`, every
`dispose()` crashed on it, and the finalizer's deliberate
never-throw-into-the-event-loop catch swallowed the failure, so each
construction leaked its object permanently and silently
(`packages/compiler/src/wasm/emit/module.ts`: the boundary scan now also
reads the structs' `exportHandle`, so the door rides the face itself,
not its methods). Fixed and pinned (`packages/compiler/test/handles.test.ts`,
"rho_release exports beside the face; a value-face module carries
neither").

**The use-after-dispose guard is the class's own flag, checked first on
every member** — each method, each accessor, each setter, a second
dispose — and the flag flips BEFORE the release call, with the
finalizer's token unregistered before `rho_release` runs and the raw
pointer zeroed after it: the two release roads (explicit dispose, GC
finalizer) cannot interleave into a double release on the module's heap
(dispose is synchronous; the registry cannot fire between unregister and
release). A use after dispose therefore never reaches the module — the
refusal is a `TypeError` naming the member and the law. Pinned:
web-handles ("a use after dispose refuses by name; a double dispose
refuses too", "[Symbol.dispose] releases", the accessor refusal after
the well-known release), and the boundary fuzzer's handle leg (a
disposed receiver's every method refuses by name, 30% of the seed's
method shapes, the live count staying at the released baseline).

**The pointer never crosses the class boundary as data.** `#ptr` is a
JavaScript private field — no property read extracts it — and every
route back into the module goes through a member that checked the flag.
`__rhoWrap(ptr)` exists for the walk's result decode (a handle RESULT
hands the host one strong reference, wrapped once, never freed by the
receiver — the crossing law's host-side spelling); it is glue-internal,
never declared in the `.d.ts` (the doors-not-API law the closures surface
already records), and a user calling it — or `rho_release` — with forged
words is the raw-export trust class: the engine's bounds checks first,
the module's heap laws behind them, exactly the accepted model of risks
4 and 6, with `rho_release` now beside `rho_abi_free` as the release
spelling a forged pointer meets.

**The parameter accept is the type check, and it refuses before anything
moves.** A handle crossing back as a parameter requires an instance of
the exact class (`instanceof` against the generated class — a plain
object with the right fields is not a handle) and a live one; the
refusal names the method, the parameter and the law, nothing is
allocated, and the module never sees the call. In 0.1 the face's
positions are the receiver and the exported signatures' own mentions,
so the fuzz's hostile-argument batteries cover the surface through the
receiver; the leg's corruption probe holds the canonical answers exact
after every seed's garbage, and dispose reclaims the handle whole
(live count 0 after every seed).

**The leak law holds across the handle kind.** Zero live objects after:
the construct-call-dispose round trip; the `[Symbol.dispose]` release;
`fromValue`'s instance releasing like any handle; the disposed
refusals; every fuzz seed. An instance the host keeps forever holds
exactly the strong reference it asked for, counted by
`__rho_live_objects` — the fn kind's recorded shape, intended, not a
hole. An undisposed instance the host drops is the registry's fallback
release, pinned under `--expose-gc` (web-handles, "an undisposed
instance the host drops is the finalizer's release"); the fallback's
failures are swallowed by design — a GC callback must never throw into
the host's event loop — and the count is what catches a swallowed
release, the same way it catches a host that never releases.

## Re-probe under Chrome (2026-12-23)

Risk 6's gap — the browser paths were reviewed by reading, never probed
where users run them — is closed by a standing leg,
`tools/security-corpus-chrome.mjs` (riding `pnpm test:browser`,
which skips cleanly with a named reason when no Chrome or Chromium is
found). The leg is the boundary fuzz's recorded corpus, not a new corpus:
it regenerates `tools/boundary-fuzz.test.mjs`'s own seeded workloads (the
same PRNG, the same audited garbage and valid pools, the same per-seed
call shapes) over the opening slice of each battery, ships the calls to
the page as JSON, and runs the IDENTICAL calls against the IDENTICAL
glue in both engines. The glue is the production artifact — both modules
build through the real CLI (`rho build --web`), and the page imports the
generated ES module as a blob with its `@play-rho/runtime` import
rewritten to the bundled runtime, the delivery a bundler gives a real
consumer. The decode/tag functions are literally the same source in both
engines (the page runner embeds their `.toString()`), so the two sides
cannot drift.

What was probed: the flat boundary kinds (i32, i64, f32, f64, byte, bool,
char, string, Bytes, `Array[byte]`, the six typed scalar-array kinds, the
six-kind mix) with seeded garbage at every position, all-garbage tuples,
truncated calls, shadowed lengths and detached buffers; the composite
boundary (struct, nested struct, enum, `Option`, `Result` with the
module-named error class, tuple, `Array[string]`, `Array[Point]`, the
table-backed Map/Set with lying `size` properties) with the fuzz's
hostile shape builders; and the extern wrappers' host-return validation
(poisoned results on fresh instances, honest recovery and rich-result
round trips on a pristine one). What answered, at the leg's first green
run: 3440 calls — 2088 refusals and 1352 valid calls — with Chrome
matching Node call for call: every refusal is exactly a TypeError naming
the export and the first malformed parameter with the identical message
byte for byte (never a `WebAssembly.RuntimeError`, in either engine),
every rejected call leaves the same live-object count (zero), and every
valid call returns the bit-exact result (floats compared as IEEE-754 bit
patterns, i64 as integers) with zero live objects on both sides. The
Node leg additionally audits the fuzz's own law over the whole corpus
(a hostile call that Node accepted would fail the run before Chrome is
asked anything), so the leg cannot pass against a drifted corpus. The
engine was headless Chrome through the DevTools driver the site tests
use (`RHO_BROWSER` names an alternative), on the 12-core development
machine at 1-minute load 57 — under load, like the suite's other legs.

What the closure means for this record: the review's standing claims
about the glue's argument validation and the wrappers' result law now
hold against a second engine's event loop, not only Node's V8, and the
re-probe is re-runnable — any boundary kind, glue flavor or shim added
later lands in the fuzz's pools and rides this leg the way it rides the
fuzz.

## Re-verification against the throws-and-results surface (2026-12-23)

The boundary gained kinds after the re-probe above recorded its numbers:
the composite kinds' tuples and heap-element collections (the tuple as the fixed-length
array, `Array[string]`, an array over an exported struct, and the two table
doors Map/Set cross through — the record grammar's composite kinds, spec/abi.md
chapter 2), the `throws` externs (`extern "ns"
throws fn …;` — the auto `Result[T, JsError]` wrapper, E0245–E0247 the
double-wrap, optional-dispatch and unit-return families) and the
`[web.results]` value mode (a glue flavor: the named export's Result answers
`{ ok, value } | { ok, error }` on the Err tag instead of throwing), plus
landings that touch the boundary's neighborhood without adding a kind.
This review's standing law is the law this section closes for them: the boundary fuzz
extended to the kinds, the validation laws pinned (nothing crosses before
every argument is checked; the refusal names the path), the soak and leak
oracles green over them, and the recorded corpus re-probed under Chrome.

**The kinds that already carried their rows.** The collection kinds
landed with the fuzz's composite battery (the tuple's wrong arities and
wrong elements named at `t.0`/`t.1`, the element arrays' out-of-law
elements named at their index, the two table doors with wrong classes,
wrong keys named at `#N.key` before the value, and the lying `size`
properties), and the 2026-12-23 re-probe's numbers already counted them —
the review's verdict is confirmation, both engines, nothing to add.

**The throws extern — the catch law pinned, the exception's crossing facts
recorded.** The generated import wrapper catches the host's exception and
answers the extern's auto `Result[T, JsError]`: the module never sees the
throw, and the Err arm carries exactly two facts — the constructor name and
the message text (`TypeError|bad input: boom`; a non-Error throw rides
`typeof`/`String` — `number|42`, `object|[object Object]`), so the thrown
object itself (its stack, its own properties) never crosses into rho. The
Ok arm is the host's plain answer, validated through the result descriptor
BEFORE anything is built: a wrong-shaped return raises the same TypeError
naming the import and the Ok arm (`dom.parse: parameter 'result (Ok)' must
be an i32 (integer in [-2147483648, 2147483647])`) the unmarked wrappers
raise, and the raising call takes the trap unwind — the decoded parameter
the call already allocated stays stranded on that instance (the
fresh-instance law; the instance is discarded). A caller mistake on the
export's own parameter keeps the argument law (TypeError, zero live). The
fuzz gained the throws battery: full-message pins for the Error catch, the
non-Error catch, the Ok arm and the poisoned Ok arm, then 200 seeds over
the audited Ok-arm garbage pool (the rich-result garbage with its two
valid-i32 entries removed — the audit in code), 600 calls green. The
corpus gained the same rows and rides them through Chrome byte for byte.

**The value mode — the argument law unchanged, both arms values.** The
manifest's `[web.results]` row moves the Err ANSWER to the value channel,
never the validation: every argument is still checked before anything
crosses (`checkedDiv("one", 2)` raises the same TypeError the default mode
raises, at the same parameter, leaving zero live objects), and the arms
answer `{ ok: true, value }` / `{ ok: false, error }` with both releasing
the result object first — zero live on either arm, the Err riding the same
RhoError carrier (`error.payload` the converted Err value) so the arm's
shape does not depend on the mode. The fuzz gained the value-mode battery
(a project build — the manifest is project-shaped): both arms
mirror-checked per seed, hostile arguments full-message-pinned, truncated
calls naming the missing position, 200 seeds / 464 calls green; the
corpus gained the same rows.

**The export Result's hostile-module doors — probed with hand-built bytes.**
The export wrapper's two doors were read-but-not-probed until this
extension: the span law (the pointer the module handed back must hold the
whole object the shape's size names — refused with
`rho boundary read refused: checkedDiv: the returned Result object at 65530
names the span [65530, 65554) past the linear memory's 65536 bytes`) and
the tag law (the +8 word's high half carries exactly 0 or 1 — any other
word refuses with an Error naming the export, never the RhoError carrier a
business Err rides: `rho Result: variant tag 2 is outside the declared set
(0 Ok, 1 Err) — refused at export 'checkedDiv'`; tags 7 and 0xffff refuse
the same way). Both probed with hand-built modules — the version prologue
the pair law reads, one export of the real signature returning a constant
pointer into a data segment — under BOTH modes: the default and the value
mode refuse the same lies the same way. The honest-shape control holds: a
tag-0 object answers the Ok arm's slot, the door only refuses lies. Pinned
in `packages/cli/test/web-results.test.mjs` ("the export Result's
hostile-module doors (the security review's probes)").

**The neighborhood landings add no boundary surface.** #[real_time]'s
allocation proof (E0244) and the f64/i64 reduction families (the pass
widenings) are compile-time laws and optimization families — no value
kind, no shim, no glue flavor; the emitted module's boundary surface does
not change. Unwinding traps change what runs between the trap
and the host — the landing pads replay defers and drops — and the instance
entries still write the record, fire the hook, and restore the frame
budget, so the boundary's contract (the trap record, the stranded-object
law, instance reuse) is unchanged, and `abort` stays the default with
byte-identical bytes. The rho_abi record grammar's section layer is a
section reader — no runtime surface, no new kind.

**The CSP and Subresource Integrity clause has not fired.** It rides the
shims — the record grammar's thunks and the component adapters, not landed
when this section was written — and no
landing since the first review added a script-loading path: the throws
wrapper is a try/catch inside the generated glue, the value mode a branch
in the export wrapper, and the glue's delivery (the bundler's module
import) is unchanged. The clause's story lands with the landing that needs
it, per this review's own standing law — the "what would reopen it" list below already
names the trigger.

**The corpus re-probe's new numbers.** The leg now runs 3,569 calls — 2,128
refusals and 1,441 valid calls — with Chrome matching Node call for call:
every refusal exactly a TypeError naming the export and the first malformed
parameter with the identical message byte for byte (the throws battery's
poisoned Ok arms and the value mode's caller mistakes included), every
valid call bit-exact (the catch rows' fact strings and both value-mode arms
included, the Err carrier's name and payload compared structurally), every
rejected or clean call leaving zero live objects on both sides, and the
fresh-instance poisons' stranded counts identical in both engines. The
Node leg audits the fuzz's own law over the extended corpus first, so the
leg still cannot pass against a drifted corpus.

Pins: `tools/boundary-fuzz.test.mjs` (the throws battery and the
value-mode battery — the full-message laws, the audited Ok-arm pool, the
fresh-instance unwind), `packages/cli/test/web-results.test.mjs` ("the
export Result's hostile-module doors"), `tools/security-corpus-chrome.mjs`
(the extended corpus riding `pnpm test:browser`). The pre-existing
mechanical contracts stay green with the extensions in place:
`packages/cli/test/web-externs.test.mjs` (the catch law's Node pins, the
E0245 refusal) and `packages/cli/test/web-results.test.mjs`'s original
battery (the strict manifest configuration, the throw law on unnamed
exports).

## The async surface (2026-12-24)

The async surface landed the asynchronous kinds on the boundary: the async
extern (the declared import grows a trailing `i32` ticket and answers
nothing; the module exports one `rho_async_resolve$<ordinal>` per extern,
the section's async-imports record naming the `(module, field, ordinal)`
rows), the future kind (an async fn's heap frame, its state word, parent
cell and buffered answer), and the exported async fn's Promise face (the
`rho_async_watch$<ordinal>` plumbing export, the per-ordinal
`rho_async_done$<ordinal>` imports, the async-exports record). The
standing boundary law closes for them here: the boundary fuzz extended to the
kinds, the delivery laws pinned, the soak and leak oracles green, and —
this surface being plain imports and exports, no glue flavor and no
engine feature — the browser re-probe law has nothing new to answer: the
face runs identically wherever the baseline runs, and the corpus legs
already cover the module bytes.

**The fuzz extension.** `tools/fuzz.mjs` gained the `async` lane: the
generator's alphabet is the completion form, the two-await chain, the `?`
ride whose Err arm completes the fn (the `From[JsError]` bridge spelled),
the await-carrying `for` loop, and the never-awaited future; the runner
is the recorded pump — the host stubs capture (ordinal, args, ticket) on
the RAW protocol (no wrap, the ticket is the last wasm argument), main
runs, every ticket resolves FIFO with `args[0] * 2 + 1`, and the drain
turns land the delivered machines before the leak check reads. The
mirror SIMULATES the registry's FIFO (a resumed machine pushes its next
await's ticket behind the queued ones), so the expected stdout is exact;
two full rounds pin the determinism and the balance. 500 dedicated seeds
plus the mixed-mode share green — no miscompile, no leak, no formatter
regression, no hang.

**The delivery laws pinned, the trust walls named.** A resolve's claim
is the registry's slot word: out of range, stale or doubled reads 0 and
the export no-ops (the pin rides the suite's registry-laws block) — the
module trusts no ticket the host names beyond the one word the registry
handed out. The resolve's delivered words build the Err arm from two raw
pointers; the module's own reads are the program's, and a null pair is
the null-safe shape the recorded hosts pass (the same raw-word trust
class risks 4 and 6 accepted, now for the resolve exports' words and the
watch export's frame-and-ticket pair — the wasm-side machine writes
through a frame pointer the HOST hands it, the same law `rho_release`
lives under: the boundary's raw plumbing trusts the host's pointer, and
the generated glue is the only supported caller). The done import's
facts face the other way — the module hands the host `(ordinal, ticket,
ok, answer)` and the glue's pending map keys the settle; a lying
module's ordinal names nothing and the glue no-ops (the map's miss law),
and a hostile ticket cannot settle another Promise's slot (the ticket
the glue generated is its own key). The Promise-face set (scalars,
string, unit — E0252 names it) keeps every answer one boundary word: no
composite crosses the done call, no shape the host's Promise cannot
carry natively.

**The registry's own laws pinned under concurrency.** Two live tickets
at once — the shape the timeout race created — exposed and fixed the
registry's lazy-init inversion (every push re-reserved the block,
stranding earlier tickets' closures; the fix is the missing eqz, the
commit names the shape). The lane's two-ticket programs now run under
the balance checker, the leak check and the pump's FIFO mirror on every
seed.

## The component face's adapters (2026-12-24)

The component model face is a new boundary surface, so this
review extends over it before the piece lands: the canonical wire the
component's exports speak once embedded (parameters flattened by the
canonical ABI's rules, results one flat word or one pointer to a layout
area), the validation law every crossing runs before the body reads a
word, the buffer lifecycle the adapters own (`cabi_realloc` allocates,
the `cabi_post_return_*` walk frees deepest-buffer-first), and the
allocator itself. The harness is new —
`tools/component-face-fuzz.test.mjs`, because the JS glue's harness
drives wrappers that do not exist here — and the law it pins is the
boundary's own: a malformed crossing traps INSIDE the module with the
kind-13 boundary record, a canonical crossing answers exactly, and the
live-object count returns to zero after every call's post-return.

**No hole found.** The seeded fuzz (400 seeds against every checked
shape — the narrow scalar's range, bool, char's unicode-scalar law, the
string pair's span, the variant's discriminant and payload pair, the
option's arm selector — plus targeted canonical crossings between the
seeds) found no crossing where malformed wire words reached the body, no
trap outside the module, and no refused call that left anything live.
The check ordering is the exported path's own check-then-construct law:
every discriminant, range and span check runs before the adapter
allocates anything for that parameter, so a malformed third parameter
cannot strand the buffers the first two built (the walker bails at the
first bad word; nothing has been built yet).

**The post-return is the engine's contract, and forgery is the accepted
raw-export trust class.** The engine's canonical lift calls
`cabi_post_return_<name>` exactly once per call with the area pointer
the exported thunk itself returned — the walk's reads and frees ride
addresses the adapter wrote, never host words. A host that calls the
post-return directly with forged words has stepped outside the contract
(the review's risks 4 and 6, the same class as `rho_invoke` with forged
slot/env words): the containment pin is that the outcome stays inside
the wasm sandbox — the engine's bounds checks turn an out-of-range area
into a wasm trap, and an in-range forged area can only corrupt module
memory, which the host already owns wholesale. The fuzz pins this on its
OWN instance, deliberately: a mid-heap forged word can name the free
list's own cells, and the corruption a forgery causes is exactly the
outside-the-contract damage this class accepts — the sandbox held is
the pin, not module sanity after it.

**`cabi_realloc` answers the canonical allocator's law, and its `align`
argument rides the signature, not the math.** The seeded allocator probe
(fresh, grow, free under 200 seeded sizes) holds: size 0 frees and
answers the non-null stub (the canonical ABI's own convention — a host
that dereferences the stub meets the engine's bounds checks), fresh
blocks zero-fill at 8 bytes alignment (the raw allocator's own classing,
which covers every canonical alignment the component types carry — both
top out at 8), a grow copies `min(old, new)` rounded bytes and frees the
old block, and the raw blocks carry no rho live objects. A host calling
the allocator directly with a lying `oldSize` makes the copy read past
the old block but inside linear memory — memory the host can already
read in full through the exported memory, so no capability is granted;
with forged words it is the raw-export trust class again. Accepted, same
reasons as risks 4 and 6.

**The empty crossing is a real crossing.** A zero-length string or list
lowers as `(ptr, 0)` — the span check's zero-length law admits any
in-bounds pointer, the adapter allocates nothing, and the post-return
frees nothing it did not allocate (the walk reads the sizes back from
the layout words the write stored, so a zero count frees zero bytes).
Pinned by the fuzz's empty-pair seeds and the compiler suite's
empty-string round-trip.

The CLI walls ride the same review: `rho build --component` refuses an
import-carrying module naming the import (the WASI import face is the
backlog's own item — a component this item builds cannot be driven to
call host code by import), and an export outside the carried set omits
with the kind named, the core module keeping the export under its rho
name where no world ever spells it. Pins:
`tools/component-face-fuzz.test.mjs`,
`packages/compiler/test/component.test.ts`,
`packages/cli/test/component.test.mjs`. What would reopen this section:
a new carried kind (the map/set pair-list lifting is the named next
piece), the WASI import face, or a change to the canonical ABI's
flatten/area rules this adapter mirrors.

## The extern-handle surface (2026-12-24)

The extern-handle kind (rho_abi 1.7, wire code 23) is a new boundary
surface, so this review extends over it before the piece lands: the
`extern "ns" type/class` declarations' opaque host-object records (the
`[RC header][namespace][id]` pointer), the generated import doors'
materialization (`__externHandleOut`) and resolution (`__externHandleIn`),
the `rho.js_release` import the drop walk fires, and the typed externs
layer's host table (the externs-from generator's test host). One real gap was found and
fixed; the rest of the surface held, with pins named below.

**F10 — a materialization refusal did not name the door.** The generated
import door's extern-handle result wrapper answered a non-reference-shaped
binding return with a bare `TypeError` carrying only the expected-value
phrase — no door name — while every other result kind's refusal names the
import (`rho_extern_dom.Panel.label: the result must be a string…`). A
consumer reading a refusal could not tell WHICH door answered off-law.
Fixed: the wrapper checks the reference-shaped law itself and raises
naming the door first (`packages/cli/src/glue.ts`, the extern-handle
result arm), and the fuzz's message law now pins the full spelling
(`rho_extern_dom.Panel.twin: the result must be a Panel host object (an
opaque dom handle)`) on every seed.

**The materialization check precedes the crossing.** A binding's answer
that is not reference-shaped raises before the wrapper allocates the
`[RC][ns][id]` record or touches the host table — nothing materializes,
the raising call takes the module call's unwind on a fresh instance (the
stranded-count law holds, and the stranded count is zero here because the
refusal fires before the first allocation). Anything reference-shaped IS
a legal answer — the object's face is the host's own, the module names no
fields — so the objects/arrays/functions pool is the valid pool, pinned
as accepting (the identity law: the door crossing a handle BACK hands the
binding the same object twin answered, recorded in the fuzz's canonical
pin). Pinned: `tools/boundary-fuzz.test.mjs` ("seeds 1..200: a
non-reference-shaped twin answer raises TypeError naming the door" — the
constructor law, the no-wasm-trap law, the full message, the recovery
leak law; "pins the identity law and the valid pool before the fuzz").

**The host table's id space is the instance's own monotonic counter.** A
stale id can never alias a fresh row; `rho.js_release` with an unknown id
answers the table's size unchanged (the release is idempotent, the same
law the closure registrations' `rho_js_release` export keeps), and a
module handing back an id the host never issued raises a named
`Error` (the unknown-handle refusal in `__externHandleIn`). The count the
release answers is the pin: the leak law reads the module's own
`__rho_live_objects` after every drive and the host table's entries
mirror the module-side references exactly (one per materialization, one
per drop). The table's falsifiable failure mode is a leak or a premature
drop — both show in the two counters the batteries read.

**The opaque handle is a capability, and the checker holds the door.**
`.clone()` over an extern handle type, an export-side `pub`/`#[export]`
mark on the declaration, an empty or `wasi_snapshot_preview1` namespace,
and the Json/Show synthesis over a member whose tree the host holds are
refused at the declaration (E0304, the capability law) — the host object
is reachable only through the declared member doors, each one import the
host binding implements. The generated doors validate their own
signatures (every other kind's argument law rides the same wrappers the
existing batteries hammer); the extern-handle parameter crossing back
resolves the id word at +16 through the table, so a module-side value the
host never issued cannot name an object.

**The leak law holds across the extern-handle kind.** Zero live objects
after: the construct-twin-adopt-drive round trip (both handles die at
scope end, two releases fire, the table empties), every fuzz seed's
recovery call, the externs-from generator's recorded round trip (the
generated declarations' test host's drive ends leak-free, the host table holding no live
entries). Pinned: `packages/cli/test/externs-from.test.mjs` ("the
generated declarations compile and the members round-trip against the
typed test host, leak-free") and the fuzz leg's recovery law ("seeds
1..200: ... the recovery leaves nothing live", pinned per seed).

**The corpus rides the kind.** The security corpus grows 3,569 → 3,609
calls: per seed, the twin door's seeded poison (the fresh-instance
refusal, byte for byte) and the honest recovery drive —
`tools/security-corpus-chrome.mjs` answers all 3,609 identically in
Node and headless Chrome (2,148 refusals matched byte for byte; the
Chrome leg ships the same `rho_extern_dom` binding through the
production glue, so the page exercises the materialization path exactly
as Node does).

What would reopen it: a new boundary surface (a new shim, a new glue
flavor, a new value kind), an ABI version bump, an engine-level change to
how imports, traps or memory growth behave, or a change to the
extern-handle record's layout (the id word's +16 offset or the namespace
rank's +12).

## The worker-export surface (2026-12-24)

The `#[export(worker)]` mark (rho_abi 1.7, the long-export law) is a new
boundary surface, so this review extends over it before the slice
lands: the worker script the runtime spawns (a fixed Blob-URL module
worker), the postMessage protocol's two directions (the init boot and
the call/result pairs), the worker instance's import table, and the
main-thread error revival. No new hole was found; the review names the
surface's trust facts and their pins.

**The worker script is fixed source, and its one import rides the
glue's own identity.** The Blob the runtime builds carries a constant
string (`workerSource()`): no page data is interpolated into the
script, so a caller cannot shape the worker's code — the script's only
freedom is the boot message, whose `url` field the GLUE fills with its
own `import.meta.url` (the glue calls the spawn lazily at the first
worker-marked export call, with its own URL; a page cannot redirect the
worker at another module without replacing the glue itself, which is
the ordinary trusted-module decision every rho embed already makes). A
cross-origin glue URL runs under the module script's own CORS rules —
the same reach the page's own `import` of that glue already had.

**Nothing host-supplied crosses into the worker: the worker instance
binds no host function.** The compile-time law (E0250) refuses a
worker-marked export beside a REQUIRED extern, because the worker
instance's import table carries only the WASI shims (whose writes
discard — the main thread owns the output channel, the W0205 warning
names the discarded print) and the built-in groups' defaults; an
`optional` extern's slot stays null and its worker-side call traps
naming the extern. The consequence the review cares about: a worker
instance is capability-poor by construction — no page object, no
storage, no network, no host function the module did not statically
declare and the defaults did not bind. The optional-extern shape is
pinned (`packages/cli/test/web-worker.test.mjs`, "E0250 accepts an
optional extern: the worker leaves its slot null").

**The protocol crosses plain data in both directions, by value.** The
init boot posts the compiled `WebAssembly.Module` (structured-cloneable
per the spec; cloning compiles nothing and runs nothing) and two
strings. Every call posts the argument list AFTER the main-side
wrapper's full validation (nothing crosses on a wrong call — the
validation law's pin "the wrapper answers a Promise and validates
before anything crosses"); a function or proxy argument cannot reach
the postMessage at all, the boundary's TypeError refusing it at the
parameter. The result posts the module's return value — a boundary kind
by the section's own grammar, so a hostile module cannot post a crafted
callback across. An error posts the fact triple `{name, message, at}`
(string-typed, checked at post), and the main side revives it as
`RhoError` or a bare named `Error` — never the engine's object, never a
revived function; a hostile worker's posted facts can only choose the
words a consumer reads, the same exposure the boundary already extends
to every record's kind words — a module chooses its own record's words
today, and the carry renders them; this surface adds no authority the
module's own messages do not already have.

**The worker instance is memory-isolated, and a shared-memory module
refuses the spawn by name.** The worker's load instantiates its own
linear memory and heap; the main instance's memory, view registry and
trap records are never posted (a `[web.views]` entry naming a
worker-marked export refuses the build at compile time — a view wraps
the main instance's memory, whose regions cross no postMessage; pinned
in `web-worker.test.mjs`'s declaration rows leg). A threads build
declares a shared `rho.memory` import, and the runner refuses the spawn
naming the build before any worker exists (pinned:
`web-worker.test.mjs`'s threads-refusal leg) — the threads pool hosts
run shared-memory modules under their own supervision, not through this
runner.

**The resource shape is one worker per glue, and termination is the
host's word.** The glue spawns its worker lazily at the first
worker-marked call and reuses it for every such call afterwards — a
hostile caller cannot fan out workers through the glue, the spawn is
one Blob URL and one worker per loaded glue, and the in-worker
bindings run the full wrapper machinery with the worker flag set so a
worker-side call never delegates again (no regress: one worker per
glue). `terminate()` rejects every pending call with the named error,
stops the worker and revokes the Blob URL; the leak law's shape holds
(the worker instance's heap dies with the worker — the main instance's
`liveObjects()` never counts worker-side objects, and the browser
contract's worker leg asserts the main instance's live count at zero
after the answered call and the rejected trap).

Pins: `packages/cli/test/web-worker.test.mjs` (the body-seam protocol
legs, the E0250 module law, the W0205 discarded-output warning, the
Promise rows, the view refusal, the threads refusal, the Node-side
embedding refusal) and `tools/browser-contract.test.mjs`'s worker leg
(the real-Chrome spawn: a worker-marked call answers by value, a trap
rejects with the same named RhoError carrying the record's kind words,
and the page stays clean of problems).

## The dynamic surface (2026-12-24)

The `dynamic` kind (rho_abi 1.9, wire code 24, taken from the record
grammar's reserved range) is a new boundary surface: any JavaScript
value held opaque behind the `[RC header][namespace][id]` record the
extern handles ride, driven through synthesized `dynamic.*` doors in the
`rho_extern_js` namespace — the runtime's own bridge, never a user
binding (the binding loop wires the doors to the generated
`DYNAMIC_BRIDGE`, and the declarations' host-interface filter keeps the
namespace out of the `.d.ts` host group). This review extends over the
doors the surface ships — `get`, `has`, `index`, `set.<V>`,
`call.<tok>`, the leaf conversion `as.<T>`, and the walk/json trio —
the materialization (`__dynamicOut`), the object table it shares with
the extern handles, and the export-result ownership crossing. The gaps
found all carry their named resolution below.

**F11 — the leaf-conversion door: the first cut's corruption named and
cured by the clean re-derivation.** The first cut of the surface carried
a conversion door (riding the throws law: the bridge catches the host's
mismatch and builds the Err arm through the composite walk's
`checkV`/`buildV`). The boundary fuzz's 200-seed battery reproduced
order- and shape-dependent corruption — an out-of-bounds access in the
allocator under the Err-arm build, stranded live objects, an id word
zeroed while the row lived — that the narrower suites never reached.
The dirty tree that carried the door also carried unrecorded changes to
the checker's record synthesis and the cast lowering beyond the door
itself; the budget expired before the interaction could be isolated, so
the whole dirty work was removed (the cure commit names the files that
returned byte-identical), the door stayed cut, and the fuzz battery's
law stood as the opaque-carry law.

The re-derivation from this record holds. The leaf conversion landed as
the fallible cast (`d as? T`, one `dynamic.as.<T>` door per boundary
leaf — the scalars, string, Bytes), built only from machinery the
shipped surface already hammers: the section row spells the auto
`Result[T, JsError]` composite and the throws cell; the bridge's arm
applies the throws wrapper's own discipline verbatim — `checkV`
validates the host value as the leaf BEFORE anything allocates (reading
law 1), the catch builds the Err arm's two facts (constructor name,
message text) through the same walk's `buildV`, and the module owns the
whole tree from the return. Under the same battery extended to the
conversion — 200 seeds cycling the garbage pool through both arms in
per-seed-varied order, plus fresh-instance legs, plus loop and churn
drives in the recorded-host suite — the re-derived door answers 900+
door calls with the leaf law's arm per shape, identity intact on the Ok
arm, the boundary's own phrase on the Err arm, and zero live objects
after every call. The two corruptions the re-derivation's hunt did find
were the instrumentation's own (a stale glue answering `undefined`
where the door's pointer belongs — the kind-6 record the rich-result
zero check correctly raised), named here because the hunt for them is
part of the record. The door's law: a conversion allocates nothing
before the check runs; a mismatch builds two strings and nothing else.
Also found under the same drive and fixed beside it: the set door's
scalar value never bound its slot word (`t0[t1] = t2` with no `t2`) —
a set of a number crashed with a ReferenceError; the scalar decode
binds its slot like every rich decode now (the fuzz battery's set legs
pin numbers, bools and i64s beside the strings that were already
pinned).

**F12 — an export returning a dynamic leaked the caller-owned shell.**
The export wrapper's dynamic-result arm resolved the id word and handed
back the JS value, but never released the module-side shell the module
transferred with the return — three pass-through calls left three live
objects (the web suite's leak pins caught it on the first run). Fixed:
the arm drops the shell with one `rho_abi_free` — the drop walk's
handle branch fires `rho.js_release` with the id word, so the table
row's count falls and the block frees in the same call
(`packages/cli/src/glue.ts`, the dynamic result arm). The table's
one-count-per-materialization mirror holds again: the suite's legs end
at zero live objects across get chains, method calls, index reads, sets
and pass-throughs.

**The materialization accepts any value; the identity law holds.**
`__dynamicOut` wraps primitives included — the one law separating a
dynamic from an extern handle (a number, a string, even `undefined`
crosses; a handle would refuse them). The wrap takes the row the object
already holds when one exists, else a fresh row on the instance's own
monotonic id space — the aliasing law is the extern handles' (a stale id
never aliases a fresh row; an unknown id raises the same named refusal
through `__externHandleIn`). The fuzz battery pins both: every value in
its garbage pool (numbers, bigints, symbols, objects, functions, null,
undefined, `-0`, `NaN`) rides load → get → bounce → release with
`Object.is` identity and zero live objects after, across 200 seeds.

**The doors' rho values cross out as keepable copies.** A rich rho value
the module sends through the dynamic doors — a set's value, a call's
argument — crosses as a JS value the host KEEPS: Bytes and the typed
scalar arrays answer fresh copies (the codec's `"copy"` mode), the
composites ride `readObj`'s element-by-element copy, a string is its own
immutable value. The law is the export results' own: a value the host
stores outlives the call, so module memory never backs it — a borrow in
that position reads freed, reused bytes as data (a `[7, 8, 9]` array
stored through a borrow view answered `[0, 4124, 0]` after later calls
re-tenanted its block, silently). The plain import wrappers keep their
own documented borrow — the host reads the parameter for the call only —
and a callback's Bytes result reads as a copy for the same keepable
reason: the wrapper frees the result block the moment the answer
crosses, so a returned view would hang over freed memory. Every
iteration-law kind crosses in a face JS's own protocols iterate (typed
arrays, arrays, strings, Maps, Sets). Pinned:
`packages/cli/test/web-dynamic.test.mjs`'s keepable legs (the stored
values survive a 200-round churn, the export results iterate beside
them), `tools/boundary-fuzz.test.mjs`'s push leg (200 seeds: stored
copies intact across interleaved free-and-reuse, zero live after), the
codec suite's copy-mode pin (a held copy reads its own bytes after its
block's free and reuse), and `packages/cli/test/web-closures.test.mjs`'s
Bytes-answer leg.

**The checker holds the door; the composites stay out.** The bare name
`dynamic` resolves with no declaration; the surface is method-shaped
(get/has/index/set/call), `.clone()` refuses with the capability law
(E0304), a property read names `get` (E0230's voice), a set value
outside the boundary set refuses with the boundary voice (E0237), a
composite position (`Option[dynamic]`, a nested edge) refuses with the
member law (E0241 — the walk trio reads composites by shape records and
a dynamic is a table row), the walk's loop forms refuse with their own
cures (the streaming walk is the element-alone binding), and the cast
off a dynamic follows the door set — the fallible spelling to a
boundary leaf is the `as.<T>` door, every other spelling refuses with
the surface voice naming the leaf set (E0237). A module that never writes `dynamic`
compiles byte-identical to the shape before the kind existed — no
doors, no capability, no release import (pinned in the compiler suite's
byte-identity leg).

**The doors are the runtime's own surface.** A user binding cannot
answer a `rho_extern_js` door: the binding loop claims the namespace
before user imports bind, the bridge implements each door over the
section's own row (parameters decode through the table and the codec,
exactly like any import), and the declarations name no `rho_extern_js`
host group. The doors' parameter laws ride the same wrappers the
existing batteries hammer; the bridge's own refusal (a `call` naming no
method on the host value) raises a named `TypeError` before the module
resumes.

**The leak law holds across the dynamic kind.** Zero live objects
after: the nested get chain, the method call, the index read, the set
round-trip, every pass-through (parameter in, result out — F12's fix),
every fuzz seed's poison drive and recovery call, every push seed's
stored-copy checks, every cast seed's Ok and Err trees. Pinned:
`packages/cli/test/web-dynamic.test.mjs` (twelve legs, each ending at
the zero pin), `tools/boundary-fuzz.test.mjs`'s dynamic battery (the
canonical pin before and after, the materialization leg, the 200-seed
leg per seed, the walk and JSON-form edges, the keepable-copy push
leg, the leaf-conversion leg), and
`packages/compiler/test/dynamic.test.ts` (the checker's laws, the
section's rows, the byte identity).

**The iteration doors' return rode this review's rules.** `for` over a
dynamic re-entered the boundary as the streaming walk: the checker
mints `dynamic.iter`/`dynamic.next`/`dynamic.doneOf` beside the shared
`get` door (the door set stays the surface's law — nothing else
exists), the bridge's `dynamicIteratorOf`/`dynamicNextOf` carry the
protocol's laws (the iterable bound once at loop entry, each step a
fresh `{value, done}` wrapper released under the reinit law, `done`
through the host's ToBoolean, a non-object step refusing by name), and
the lower's read-ahead walk holds exactly one element and one wrapper
live past the loop body's own lifetimes. The fuzz battery's
opaque-carry law extends to the walk: an array and a string cross in
order with identity intact and zero live after; a non-iterable and a
broken iterator refuse on fresh instances with the walk's own legs
ending at the zero pin. `Show`'s JSON form rides the same bridge
through the `json()` door — the printer and the door spell one text,
the declined values take the bounded `(<typeof>)` form, and a cyclic
structure raises the stringify TypeError uncaptured (the host's own
law). The leaf conversion's return rode this review whole when it landed:
F11's paragraph names the first cut's corruption and the clean
re-derivation that cured it, and the cast law (the leaf door, the
surface voice beside it) is pinned.

What would reopen it: a new boundary surface (a new shim, a new glue
flavor, a new value kind), an ABI version bump, an engine-level change
to how imports, traps or memory growth behave, a change to the
`[RC][ns][id]` shell's layout, a change to the drop walk's handle
branch, or the door decode laws' mode pair (the keepable-value law the
doors' value crossings and the callback results read as copies under).

## The auto-core loader path (2026-12-24)

The shared library flavor adds a loader path with no caller-supplied
core: a load whose `options.core` is omitted acquires the default core —
the runtime package's `createCore()` instantiating the `core.wasm` asset
that package's own build produced. The review question is what the new
path adds to the trust base, and the answer is: no new authority.

**The acquired core is toolchain bytes, not caller input.** The glue's
auto-acquire passes exactly two things from the call — the already
defaults-bound `write`/`read` sinks (`options.write ?? noop`,
`options.read ?? null`), the same values the module's own WASI shims
bind — and nothing else. The bytes come from the runtime package's
shipped asset; no field of the caller's options object reaches the
core's import object. `createCore(options)` itself takes `bytes`,
`write`, `read`, `imports` and `memory`, and every one of them binds
under the laws the compiler host's loader keeps: the caller's `imports`
merge UNDER the built WASI shims per namespace with a named pair taking
the caller's (the escape hatch every rho loader grants its own host),
`memory` is refused outright for a core that defines its own memory (a
knob that silently did nothing would be a typo wearing a name), and a
bytes build that is not a provider build is refused by name on the
surface check (memory, `g_heap_ptr`, the identity export) before any
loader sees it.

**The version gate is the same gate.** The auto-acquired core rides the
identical validation path an explicit `options.core` takes — the
identity export, the packed version pair against the module's section
(the major equal, the minor at least), the exact `rho.core` field set,
the grow, the heap aim. The shipped bytes answer the toolchain's own
pair, so the check cannot fire on the default path — which is the point:
the check exists for the override, and the override keeps it whole. A
foreign core with a wrong major/minor is refused naming both sides
exactly as before (pinned through the shared loader).

**The asset read adds the sibling-file law, nothing more.** Node reads
`core.wasm` from beside the built runtime module through
`process.getBuiltinModule` (no top-level `node:` import for a bundler to
stub); the browser fetches the same sibling URL. Both are the same
trust position every generated library glue has always kept for its own
`.wasm` — a same-origin or same-directory asset — and a failed read
refuses with a named error before anything instantiates, never a
partial load. The bytes are read and compiled once per realm and the
compiled module is shared; a second `createCore` call answers a fresh
instance over the same module object, so one asset cannot be swapped
mid-session by a second read.

**The dependency declaration is npm's ordinary graph.** The shared
package skeleton declaring `@play-rho/runtime` makes the loader's
bare-specifier import resolve in a fresh consumer's install; the
installed package is subject to exactly the supply-chain trust any
npm dependency carries, and the version pairs the loader reads (the
dynamic core pair from the artifact set's abi.json, the runtime's own
declared pair) are what the load-time gates check — a runtime package
whose pairs do not meet the module's refuses at the loader rather than
corrupting a shared heap.

**The composition law is unchanged, and it is the security law too.**
The bump heap raises and never rewinds, the static windows are
build-checked disjoint, and the acquired-per-library default cannot
alias another library's heap (each load without a core instantiates its
own core instance; only a caller who hands the SAME core to several
loaders shares one heap, and that caller owns the composition decision
exactly as an explicit-`options.core` host always has).

What would reopen it: the core provider gaining a start section or any
executing-on-instantiate behavior, the auto-acquire growing past
`{ write, read }` (anything else the caller could inject into the core
re-enters this review), the asset read gaining a resolution step beyond
the sibling URL, or the threads-built core's shared-memory import
landing (the `memory` option's binding path is spelled but unexercised
until a core that imports its memory exists).

## Accepted risks


Each with the reason accepting it is the right call.

1. **In-bounds iovec amplification.** After F3/F4 every decoded or copied
   byte is backed by a checked iovec, but a module may alias: many iovecs
   pointing at the same span give one call host work up to
   `(memory/8) × memory`. Acceptable because the same shape is inherent to
   WASI's contract — the module asked the host to process that many bytes,
   exactly as a `write` loop asks repeatedly — and the host-side sink is
   the embedding's own `write` callback, which can meter. The CLI's byte
   shim additionally writes per span, never one host allocation for the
   whole call. Capping output would break the byte-exact contract for
   honest heavy writers.
2. **Same-version foreign modules through a glue.** The pair law refuses
   cross-version and section-less pairs; a module claiming v3 while
   disagreeing with v3's layout would load and misread only its own memory
   (the glue writes module memory, never host memory). Acceptable because
   such a module violates the ABI version law itself — the counter is the
   contract, and `spec/versions.md` binds producers to it; a hostile
   producer attacking its own consumers with a self-inconsistent artifact
   is out of reach for metadata validation of any design.
3. **Recorded struct offsets are trusted, never recomputed.** The section's
   own law ("offsets recorded, never recomputed") means a lying offset
   sends a glue read/write outside the object — into module memory, where
   the engine's typed-array semantics throw `RangeError` before any host
   memory is touched. Acceptable for the same reason as risk 2, with the
   added bound that the failure mode is a contained exception in module
   memory, not a host-visible corruption.
4. **`memory.grow` has no host-imposed ceiling.** Probe: a hand-built
   module with a no-maximum memory grows 3750 MiB in one call; the engine
   grants it (virtual reservation, RSS untouched until the module touches
   pages). Acceptable because the engine's 4 GiB wasm ceiling and the OS
   are the containment boundary for any wasm host, and rho's own modules
   already carry the stronger contract: the allocator's budget logic and
   the pinned OOM abort (trap mode) or `RhoOOM` (hook mode) fire when the
   module's own growth policy runs out, and `--max-pages`/`--fixed-memory`
   pin the section-level cap at build time. A host wanting a tighter cap
   passes `maxPages` at build or rejects the module's memory section before
   instantiation.
5. **A `start` section runs at instantiation.** Contained (its trap is
   `instantiateRho`'s exception); the compiler never emits one; any host
   that instantiates untrusted wasm accepts code execution by definition —
   the boundary's job is to keep it inside the engine, which the traps and
   records above pin.
6. **(Closed by the corpus leg.)** The browser legs were reviewed by
   reading, not probed under Chrome. The site's interop worker and runner
   route through the same `instantiateRho` and shim code this review
   fixed, and the worker's time-limit termination is containment by
   restart. The Chrome-backed contract tests
   (`tools/browser-contract.test.mjs`, the site's page test) were not
   re-run for the original review — they are the pre-existing slow legs
   and their surface (the same APIs, a different event loop) gained
   nothing the review changed without pinning in-process first. The gap
   is closed by `tools/security-corpus-chrome.mjs`, which
   re-probes the boundary under Chrome the way the review probed it in
   process — see "Re-probe under Chrome" below.
7. **(Resolved by the stack budget.)** The call-depth record was
   shape-dependent; heavy frames died at the
   engine's stack first. The kind-4 record fired at the limit for the
   benchmark frame (i32-only); frames heavier than it — a `Slice`
   parameter's slot expansion (native death from ~4000 non-tail frames),
   a few hundred locals (the pre-existing member of this class), a ~5000
   -wrap lazy-iterator chain (one nested closure frame per element per
   link) — exhaust the engine's native call stack before the rho counter
   reaches the limit, so the module answers with the engine's
   RangeError, a kind-0 record, and the in-flight heap objects stranded
   without the per-class accounting (measured 10002 live objects for one
   5000-chain death, accumulating per repeated host call up to the
   engine's memory ceiling). Containment and reuse hold (see the
   re-verification section). Accepted because the floor is the engine's —
   the same trust level as risk 4 — and no rho-side limit can be both
   universal and honest about frame weights it does not model.

## Where this leaves the record

The release-gates readiness row for this review points here. The review is
done for the host/CLI/glue boundary as scoped above: every probed hole is
either fixed with a pin or listed as accepted with its reason, and the
mechanical contracts the row already named green stay green. The
2026-12-19 re-verification extended the same standard over the slice-view
surface: F7 is fixed and pinned, the depth-record shape dependence is
accepted as risk 7 with its measurements, and the bounds/freeze/leak/shim
claims carry fresh probe evidence. The 2026-12-23 re-probe extended the
same standard to where users actually run the boundary: risk 6's Chrome
gap is closed by the corpus leg, and the browser paths now answer the
same refusals Node answers, re-run on every browser leg. The second
2026-12-23 re-verification (the section above) extended the same standard
over the throws-and-results surface — the first landings under this review's
standing law: the fuzz's throws and value-mode batteries, the corpus's
rows riding the Chrome leg, and the export Result's two hostile-module
doors pinned — with no hole found and no new accepted risk. What would

same refusals Node answers, re-run on every browser leg. The same day's
re-verification extended it again over the closures-out surface (the fn
value kind, rho_abi 1.4): F8 is fixed and pinned, the raw-export trust
class is accepted for `rho_invoke` with the same reasons as risks 4 and
6, and the registration/leak claims carry fresh probe evidence. The same
day's review extended it once more over the handle surface (the handle
kind, rho_abi 1.5): F9 is fixed and pinned, the raw-export trust class
is accepted for `__rhoWrap` and `rho_release` with the same reasons as
risks 4 and 6, and the guard/leak claims carry fresh probe evidence. The
2026-12-24 review extended it over the async surface (the async extern's
ticket and resolve exports, the future kind, the exported async fn's
watch/done Promise face, the section's async-imports and async-exports
records): the fuzz gained the async lane under its pump oracle, the
delivery laws carry their pins, the raw-export trust class covers the
resolve exports' words and the watch export's frame-and-ticket pair with
the same reasons as risks 4 and 6, and the registry's lazy-init
inversion is fixed and pinned. What would
reopen it: a new boundary

2026-12-24 section above extended it over the component face's adapters:
no hole found, the raw-export trust class accepted for the
post-return and the allocator with the same reasons as risks 4 and 6,
and the wire's check/leak/containment claims carry the new fuzz's
evidence. What would reopen it: a new boundary
surface (a new shim, a new glue flavor, a new value kind), an ABI version
bump, an engine-level change to how imports, traps or memory growth
behave, or a change to the payload-slot sizing for value structs. (The
depth-limit redesign this review named as a reopener — per-function frame
budgets, an engine-agnostic stack guard — has since landed as the
stack-budget check; risk 7's shape dependence is gone with it. The value
mode IS a new glue flavor and the throws extern a new wrapper shape, and
the section above is their re-run — the reopener list and the review
sections agree: each boundary surface names its review extension in its
own section, and no landing since the first review has fired the shims'
CSP/SRI clause.)
