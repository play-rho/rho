/**
 * The compiler-side surface of the rich boundary (abi.ts): strings and byte
 * buffers cross as heap object POINTERS with the length in the object
 * header at +12 — the one offset every boundary shape shares (a string
 * keeps its bytes inline at +20; a Bytes/Array[byte] object keeps len at
 * +12 and an indirect data pointer at +20, which the reader follows). The
 * host-facing surface is one allocator, exported under a fixed name:
 *
 *   rho_abi_alloc(len: i32, kind: i32) -> ptr
 *
 * `kind` is the `rho_abi` section's own value-kind code (1 string, 2 Bytes,
 * 3 Array[byte]): code 1 yields the string-shaped object every rho string
 * uses (payload inline at +20, strong RC 1, len/cap = len); code 2 yields a
 * fresh Bytes object (24 bytes, len/cap in bytes, an indirect data buffer at
 * +20 sized `max(len, 8)` and zeroed by the allocator, byte-packed the way
 * every Bytes object is); code 3 yields a fresh Array[byte] object under the
 * generic array law — 24 bytes, len/cap in ELEMENTS, an indirect data buffer
 * at +20 sized `4 * max(len, 4)` (4-byte word slots, element i at data+4*i,
 * zeroed by the allocator) — so the module receives a READY object of the
 * kind its signature names, with no adapter standing between the host and
 * the export, for parameters or for results, and every rich value is one
 * i32: the pointer. The host writes the payload after allocating: at ptr+20
 * for a string, byte-packed through the data pointer at +20 for a Bytes
 * kind, scattered at the 4-byte element stride for an Array[byte] kind. The
 * release side is the runtime's own `rho_drop`, exported under the boundary
 * name `rho_abi_free(ptr)` (wasm exports one function under many names).
 *
 * Ownership law (mirrors the IR's RC discipline, see ir.ts):
 *
 * - A PARAMETER object is the host's allocation but the module's from the
 *   call on: it enters with strong RC 1 like any heap object, and the
 *   callee's ordinary RC machinery releases it — no host-side free exists
 *   for a parameter.
 * - A RESULT object leaves the call with its strong RC handed to the host —
 *   nothing on the module side releases it. The host copies what it needs
 *   and calls `rho_abi_free(ptr)` exactly once; the release rides the
 *   ordinary disposal walk, so an immortal (static-pool) string result
 *   frees as a no-op and a `Bytes` result releases its indirect buffer with
 *   the object. A host that never frees leaks (the leak shows in
 *   `__rho_live_objects`); a host that frees twice corrupts the heap the
 *   same way a double `drop` in rho would.
 *
 * The same law read BACKWARDS governs an `extern` whose signature carries
 * rich values (the import side of this boundary): a rich PARAMETER of an
 * extern is an object the CALLING rho code owns — the module passes the
 * pointer as the argument (still one i32, length in the header at +12) and
 * keeps ownership: the host BORROWS the bytes for the duration of the call
 * only and must not retain the pointer past it, and the caller's ordinary
 * RC machinery releases the object as usual — no wrapper, no alloc, no
 * release on the extern path at all. A rich RESULT of an extern is a
 * pointer the HOST allocated first by calling the module's exported
 * `rho_abi_alloc` (which is why a module whose reachable externs carry rich
 * values exports the same alloc/free pair a rich-exporting module does —
 * scalar-only modules still carry neither): the returned object enters the
 * module owned at strong RC 1, and the caller's ordinary RC machinery
 * releases it like anything else. The module TRUSTS the length field the
 * allocator wrote — the same law its own strings live by — and does NOT
 * UTF-8-validate a host-produced string result on this path (mirroring the
 * export side, where the JAVASCRIPT glue validates; a host that hands
 * garbage bytes gets garbage text, U+FFFD-per-invalid-sequence when it
 * comes back out through a validating glue). Zero is the failure report: no
 * heap object can live at 0 (the low memory is the runtime's static data),
 * so a host that could not allocate — or, under the generated glue, chose
 * to return null — returns 0, the call site's zero-check fills the trap
 * record with kind 6 (TRAP_KIND_EXTERN, ir.ts) naming the call site's
 * source offset, and the call traps. No new object-model state, no
 * reserved pointer: 0 is simply unreachable for a real allocation.
 *
 * Allocation failure reports through the build's ordinary OOM mechanism
 * (the kind-2 trap record plus `unreachable`, or the imported `rho.oom` hook
 * in hook builds) — never silently. The length field is authoritative from
 * allocation: the module reads ptr+12 and trusts it, the same law its own
 * strings live by. An unknown kind byte falls into the buffer path with a
 * garbage tag — only a module/host that disagree about the ABI can produce
 * one, and the section's version check refuses that pair before it loads.
 *
 * Zero Node-only dependencies for browser compatibility.
 */
/**
 * Emit `rho_abi_alloc_obj(size: i32, tag: i32) -> i32`: allocate a heap
 * object of exactly `size` bytes under the runtime type tag `tag`, with
 * strong RC 1 and the payload zeroed — the ordinary `rho_alloc` with the
 * arguments handed through, exported under its boundary name for the
 * composite boundary kinds (version 5). A struct/enum/Option/Result value
 * crosses as ONE i32 (the object pointer, the same law the buffer kinds
 * live by), and this is how a parameter object comes into being: the host
 * allocates the shell the section's shape record sizes, writes the fields
 * or variant slots at the offsets the record names (a heap-typed field is
 * itself an object allocated first through `rho_abi_alloc` or a recursive
 * `rho_abi_alloc_obj`), and hands the pointer over — the module owns the
 * object from the call on and its ordinary RC machinery releases the whole
 * tree. A result leaves the call host-owned; the host reads the shape out
 * and releases the root with `rho_abi_free` once — the runtime's disposal
 * walk releases the nested objects through the type tag. Only a module
 * whose exports carry a composite kind exports this (the buffer-only kinds
 * keep the plain `rho_abi_alloc`/`rho_abi_free` pair alone); the drop side
 * is always the included `rho_drop` under its boundary name.
 */
export declare function emitRhoAbiAllocObjBody(indexOf: (name: string) => number): Uint8Array;
/**
 * Emit `rho_abi_alloc(len: i32, kind: i32) -> i32`: allocate a heap object
 * of the requested boundary kind holding `len` payload units, with strong
 * RC 1 and the length/capacity fields filled — the authoritative length
 * from here on — and return the object pointer. Kind 1 yields the
 * string-shaped object every rho string uses (so a `string` parameter or
 * result needs no conversion anywhere); kind 2 yields a fresh `Bytes`
 * object whose indirect data buffer is `max(len, 8)` zeroed bytes (the
 * shape `bytes_new` starts from), byte-packed the way every Bytes object
 * is; kind 3 yields a fresh `Array[byte]` object of the byte-packed array's
 * own shape — `max(len, 4)` element slots of one byte each (`rho_array_new1`
 * starts at four bytes), the length and capacity fields in elements, the
 * payload behind the data pointer at +20 with element i at data + i, the
 * same packing the module's own byte arrays use. `rho_drop` recycles every
 * shape without a special case: the sizes match what the module's own
 * allocations of the same kinds use.
 */
export declare function emitRhoAbiAllocBody(indexOf: (name: string) => number): Uint8Array;
//# sourceMappingURL=abiwrappers.d.ts.map