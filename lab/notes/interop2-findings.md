# INTEROP2 lane — instance-contract findings (branch lane-interop2, off master e401e1b4)

All five new probes (`interop/instance-reentry-rich`, `interop/trap-then-reuse-usable`,
`interop/two-instances-independent`, `interop/library-empty-imports`,
`interop/memory-config`) are GREEN: `node .probe/claimcheck.mjs` reports
GREEN=335 RED=0 (baseline 330). The headline contract measured below is the
trap-then-reuse one; the lane's only red-worthy candidate turned out to be a
documented, bounded cost, not corruption.

## FINDING: a trap inside an exported call leaves the instance USABLE, not poisoned — at a per-trap cost of one stranded parameter object

**Contract (pinned green by `interop/trap-then-reuse-usable`).** A bounds
failure on a bad argument the host passed (index 999, then 55, into a
3-element `Array[byte]` parameter) behaves exactly as the README's instance
contract states — reusable but never pristine:

1. Each bad call traps with `WebAssembly.RuntimeError` and writes the kind-1
   (index out of bounds) record into the exported trap record.
2. The instance stays USABLE: a DIFFERENT export (`fresh(n) -> string`) makes a
   fresh allocation and answers `alive!!` bit-identically; the trapping export
   itself answers again with a good argument (returns 7); the module's
   allocator, free list and leak counter all keep working; linear memory stays
   inside the same single page across traps and subsequent calls.
3. The cost is bounded and exactly countable: **each trapped call strands
   exactly one object — its parameter copy — because the trap unwinds without
   the RC epilogue.** `__rho_live_objects()` reads 1 after the first trap, 2
   after the second, and stays 2 across subsequent WORKING calls (including
   their released results). The stranded set never grows while the instance
   works; pages never grow.

**Evidence** (scratch measurement, same shape the probe drives):

```text
pick(a,1)            -> 20                     good call answers
pick(a,999)          -> trap, record kind 1    live after trap: 1
pick(a,55)           -> trap, record kind 1    live: 2
fresh(2)             -> "alive!!"              live 3 while held, 2 after rho_abi_free
pick(a,0) fresh buf -> 7                       live: 2 (working calls add nothing)
pages flat at 1 across the whole sequence
```

**What a host must do.** Nothing special to keep calling: clean calls compute
bit-identically after any number of traps. A host that needs a clean slate
(zero live objects, cleared record) instantiates fresh — the README's
"reusable but never pristine" wording is exact, and the trap record's kind
word stays pending until `main`'s prologue clears it, so an in-process host
reads the LAST trap's record even after several clean exported calls.

## Pins that confirmed the docs (no corrections needed)

- **Re-entry through an exported pub fn** (`interop/instance-reentry-rich`):
  the same rich call twice on one instance answers identically, ends
  leak-free each time (parameters released by the module, results by the
  host), pages flat. Matches the README boundary/ownership contract.
- **Two instances, same bytes** (`interop/two-instances-independent`):
  literal-derived constants answer on both, each instance stamps its own
  buffer, an unreleased result shows in ITS instance's leak counter alone,
  and the two `WebAssembly.Memory` objects are distinct. Matches "two
  instances of one module keep independent heaps".
- **Empty-import library build** (`interop/library-empty-imports`): a
  main-less, default-oom build has `WebAssembly.Module.imports() === []`,
  instantiates through `new WebAssembly.Instance(module, {})` with plain
  engine APIs, exports exactly its pub fns + `memory` +
  `__rho_live_objects` + `rho_abi_alloc`/`rho_abi_free`, and the rich
  boundary obeys the leak law on the raw instance. Matches "a library build
  ... instantiates from the empty import object".
- **Memory config** (`interop/memory-config`): the same module built three
  ways reports its limits through the engine's memory object — default
  auto-fits 1 page with no maximum and grows on request;
  `initialPages: 1, maxPages: 3` starts at min, grows 1→2→3 and refuses a
  fourth grow (spec `-1`, V8 throws) without changing the buffer;
  `fixedMemory` refuses every grow. `main()` answers identically on all
  three.

## TS host fix (host.ts), pinned by packages/compiler/test/host-types.test.ts

`instantiateRho`'s parameter widened from `BufferSource` to
`BufferSource | Uint8Array<ArrayBufferLike>`: under TS 5.7+ typed-array
generics, `CompileResult.wasm`'s `Uint8Array` means `Uint8Array<ArrayBufferLike>`,
which the DOM lib's narrowed `BufferSource` (`ArrayBufferView<ArrayBuffer>`)
refused, so the DOCUMENTED flow (`packages/compiler/README.md` passes
`project.result.wasm` straight) failed strict mode and hosts needed a no-op
`new Uint8Array(wasm)` re-wrap. The host side changed because the type
annotation is the package's contract; `emitWasm`'s return type stays. The
one narrowing cast inside (`wasm.buffer as ArrayBuffer`) adds no trust: a
SharedArrayBuffer-backed view makes `WebAssembly.instantiate` throw its own
TypeError before any module runs. The new test compiles a fixture with real
`tsc --strict` (fixture passes `result.wasm` straight, no ceremony) plus a
negative control that must still be refused.
