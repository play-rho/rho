# The boundary security review

The formal review the release-gates readiness record asks for: what the host
trusts when it loads and runs a rho module, what happens when the module
lies about each of those things, and which refusals are pinned. Written
2026-12 against `master`; every probe below ran through the real pipeline
(`instantiateRho`, the two WASI shims, a generated `--web` glue) with
hand-built hostile wasm bytes, and every fix and every accepted risk is
pinned or reasoned in a test that runs in the default suite.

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
  (`packages/compiler/src/host.ts:444`): the walk now applies the same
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
  (`packages/compiler/src/host.ts:309`, `packages/cli/src/wasi.ts:158`):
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
  (`packages/cli/src/glue.ts:1499`): every generated `load()` now walks the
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
  call-depth overflow, OOM abort) to escape as exactly a
  `WebAssembly.RuntimeError` with the record's kind word filled, the
  stranded-object law per class, and instance reuse with bit-identical
  results after any trap. The call-depth limit (default 5000, per-export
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
  (`packages/cli/src/cli.ts:1251`): a memory smaller than the record
  reports no record, and the original trap propagates as itself.
- **A `start` section executes at instantiation.** Probe: a hand-built
  module with a trapping start function. Outcome: `RuntimeError` out of
  `instantiateRho` itself — contained, and no new capability (any export
  call runs module code anyway; the rho compiler never emits a start
  section). Documented here; no change.

## Fixes

| # | File | What |
| --- | --- | --- |
| F1/F2 | `packages/compiler/src/host.ts:444` | `readRhoAbiVersion` bounds-checks every header read: claimed name lengths and section sizes must fit the module and move forward; truncated or hostile headers report "no section" instead of building what the bytes describe. |
| F3/F4 | `packages/compiler/src/host.ts:278` | The text shim's `fd_write`/`fd_read` check the iovec table, the result pointer and every span against linear memory before any byte moves; lies get `EBADF`. |
| F3/F4 | `packages/cli/src/wasi.ts:124` | The byte-mode shim applies the same iovec law, mirrored comment for comment. |
| F5 | `packages/cli/src/glue.ts:1499` | Every generated `load()` walks the source's section headers (bounded, the F1 discipline) and refuses a module whose `rho_abi` version is not the glue's own — or that carries no section — with a named `RhoAbiMismatch`. |
| F6 | `packages/cli/src/cli.ts:1251` | `readTrapRecord` reports "no record" when the memory is too small to hold one, matching `resultErrWhat`'s existing bounds discipline. |

Pins: `tools/reliability.test.mjs` ("the boundary shim's iovec law" — both
shims, honest control calls included; "the ABI version walk on hostile
bytes"), `packages/cli/test/web.test.mjs` ("the module-glue pair law").
The pre-existing mechanical contracts — the boundary fuzz, the ABI-mismatch
refusal, the trap-record and OOM pins, `web.test.mjs`'s argument laws — all
stay green with the fixes in place, as does `tools/claimcheck.mjs`
(GREEN=578, RED=0 at the time of the review).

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
6. **The browser legs were reviewed by reading, not probed under Chrome.**
   The site's interop worker and runner route through the same
   `instantiateRho` and shim code this review fixed, and the worker's
   time-limit termination is containment by restart. The Chrome-backed
   contract tests (`tools/browser-contract.test.mjs`, the site's page test)
   were not re-run for this review — they are the pre-existing slow legs
   and their surface (the same APIs, a different event loop) gained nothing
   this review changed without pinning in-process first.

## Where this leaves the record

The release-gates readiness row for this review points here. The review is
done for the host/CLI/glue boundary as scoped above: every probed hole is
either fixed with a pin or listed as accepted with its reason, and the
mechanical contracts the row already named green stay green. What would
reopen it: a new boundary surface (a new shim, a new glue flavor, a new
value kind), an ABI version bump, or an engine-level change to how imports,
traps or memory growth behave.
