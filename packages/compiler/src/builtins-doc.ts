/**
 * The language's builtin surface as data: the types the checker resolves
 * without a declaration, the builtin functions, and the method surfaces of
 * the builtin types — one table each for string, Array, Bytes, Map, Set and
 * the numeric receivers, spelled with the receiver's own parameter names.
 *
 * This module is the single source of truth for that surface. It is pure
 * data with zero imports (Node-free, browser-safe), so every consumer can
 * import it cheaply:
 *
 * - the LSP re-exports the tables and reads the method surfaces and the
 *   constructor-sugar forms for completion and hover
 *   (`packages/lsp/src/analysis.ts`);
 * - the playground's editor bundle pulls the same data through the LSP's
 *   analysis module;
 * - `rho doc --builtins` and the website's API reference page render from
 *   `RHO_BUILTIN_METHODS` and `RHO_BUILTIN_FUNCTIONS` — never from a hand
 *   copy — so documentation and editor agree by construction.
 *
 * The tables must stay in step with the checker's builtin lists (the method
 * sets, the static-call forms and the `Type.new()` sugar arities of
 * `packages/compiler/src/checker.ts` — the float math/class ops, the checked
 * arithmetic ops, the collection/string methods it resolves, and the
 * constructor sugar and statics it lowers). The lsp tests pin the
 * completeness of both directions.
 */

/** A primitive or builtin type the checker resolves without a declaration. */
export interface BuiltinTypeInfo {
  name: string;
  category: "primitive" | "builtin";
  detail: string;
  documentation: string;
}

export const RHO_BUILTIN_TYPES: readonly BuiltinTypeInfo[] = [
  {
    name: "i32",
    category: "primitive",
    detail: "primitive type",
    documentation: "32-bit signed integer primitive type.",
  },
  {
    name: "i64",
    category: "primitive",
    detail: "primitive type",
    documentation: "64-bit signed integer primitive type.",
  },
  {
    name: "f32",
    category: "primitive",
    detail: "primitive type",
    documentation: "32-bit IEEE 754 floating-point primitive type.",
  },
  {
    name: "f64",
    category: "primitive",
    detail: "primitive type",
    documentation: "64-bit IEEE 754 floating-point primitive type.",
  },
  {
    name: "bool",
    category: "primitive",
    detail: "primitive type",
    documentation: "Boolean primitive type (`true` or `false`).",
  },
  {
    name: "byte",
    category: "primitive",
    detail: "primitive type",
    documentation: "8-bit unsigned byte primitive type.",
  },
  {
    name: "char",
    category: "primitive",
    detail: "primitive type",
    documentation: "Unicode scalar value primitive type.",
  },
  {
    name: "string",
    category: "primitive",
    detail: "primitive type",
    documentation: "UTF-8 reference-counted heap string type.",
  },
  {
    name: "unit",
    category: "primitive",
    detail: "primitive type",
    documentation: "Unit primitive type `()` carrying no runtime value.",
  },
  {
    name: "F32x4",
    category: "primitive",
    detail: "primitive type",
    documentation:
      "Lane-typed SIMD vector primitive: four f32 lanes in one 16-byte value. A pure value type (never on the heap, never across the host boundary). Constructors: `F32x4.splat(x)` and the collection windows (`a.loadF32x4(i)`); operations are the values' own methods (`v.add(w)`, `v.lane(0)`, `v.lt(w)`) and the builtin operators (`+ - * /`, unary `-`).",
  },
  {
    name: "I32x4",
    category: "primitive",
    detail: "primitive type",
    documentation:
      "Lane-typed SIMD vector primitive: four i32 lanes in one 16-byte value. A pure value type. Constructors: `I32x4.splat(x)` and the collection windows; per-lane wrapping arithmetic, the bit operators (`& | ^ << >>`), the min/max and compare-mask methods.",
  },
  {
    name: "F64x2",
    category: "primitive",
    detail: "primitive type",
    documentation:
      "Lane-typed SIMD vector primitive: two f64 lanes in one 16-byte value. A pure value type. Constructors: `F64x2.splat(x)` and the collection windows; the per-lane IEEE methods and the `+ - * /` operators, lane indices in `0..1`.",
  },
  {
    name: "I64x2",
    category: "primitive",
    detail: "primitive type",
    documentation:
      "Lane-typed SIMD vector primitive: two i64 lanes in one 16-byte value. A pure value type. Constructors: `I64x2.splat(x)` and the collection windows; per-lane wrapping arithmetic, the bit operators, lane indices in `0..1`.",
  },
  {
    name: "I16x8",
    category: "primitive",
    detail: "primitive type",
    documentation:
      "Lane-typed SIMD vector primitive: eight i16 lanes in one 16-byte value. A pure value type. Constructors: `I16x8.splat(x)` (the lane takes the scalar's low 16 bits), the Array[f16]/Array[bf16] half-storage windows and the Bytes windows; saturating arithmetic, `laneS`/`laneU` signed/zero-extended lane reads.",
  },
  {
    name: "I8x16",
    category: "primitive",
    detail: "primitive type",
    documentation:
      "Lane-typed SIMD vector primitive: sixteen i8 lanes in one 16-byte value. A pure value type. Constructors: `I8x16.splat(x)` (the lane takes the scalar's low 8 bits) and the Bytes windows; saturating arithmetic, `shuffle`'s sixteen compile-time lane literals, `laneS`/`laneU` lane reads.",
  },
  {
    name: "Option",
    category: "builtin",
    detail: "builtin type",
    documentation: "Optional value representing either `Some(T)` or `None`.",
  },
  {
    name: "Result",
    category: "builtin",
    detail: "builtin type",
    documentation: "Result type representing either success `Ok(T)` or error `Err(E)`.",
  },
  {
    name: "Range",
    category: "builtin",
    detail: "builtin type",
    documentation:
      "The compiler-provided range value: four `i32` words — `start`, `end`, `step` and `flags` (the inclusive and unset-endpoint bits) — in a 16-byte value struct, resolvable without an import and never heap-allocated. Built by `a..b`, `a..=b` and the open forms; walked by `for`, brackets over a sized collection, or the methods `step`, `rev`, `len` and `next`.",
  },
  {
    name: "Array",
    category: "builtin",
    detail: "builtin type",
    documentation:
      "Growable contiguous heap-allocated array `Array[T]`. Two arrays compare equal with `==` element-wise (lengths equal, every element pair equal) when T itself supports equality — primitives (string by its bytes), Bytes bytewise, tuples and nested arrays recursively; struct/enum elements are refused, the tuple equality law's own boundary.",
  },
  {
    name: "[T; N]",
    category: "builtin",
    detail: "builtin type",
    documentation:
      "Fixed-size inline array `[T; N]` — exactly N elements stored without a heap object (no allocation, no RC); indexes must be compile-time integer literals in 0..N-1 (E0220) and `for v in arr` iterates the elements in order. Two fixed arrays of the same type compare equal with `==` member-wise when the element type itself supports equality (the Array[T] equality law).",
  },
  {
    name: "Slice",
    category: "builtin",
    detail: "builtin type",
    documentation:
      "Borrowing view `Slice[T]` over an Array[T] or Bytes region — three scalar words (owner, start, len), no allocation; built by slicing `xs[start..end]`, element access `s[i]` traps out of range, `for v in s` iterates the window. A view never outlives the owner binding it borrows (E0221).",
  },
  {
    name: "Map",
    category: "builtin",
    detail: "builtin type",
    documentation: "Key-value hash map `Map[K, V]`.",
  },
  {
    name: "Set",
    category: "builtin",
    detail: "builtin type",
    documentation: "Hash set of unique elements `Set[T]`.",
  },
  {
    name: "Bytes",
    category: "builtin",
    detail: "builtin type",
    documentation:
      "Mutable or immutable byte buffer. Two buffers compare equal with `==` exactly when their lengths match and every byte pair matches — bytewise, the hash tables' own key comparator. The ordering operators (`<`, `<=`, `>`, `>=`) carry the same law as a total order: lexicographic by unsigned byte, the first differing byte deciding and a prefix tie ordering the shorter buffer first — the standard byte-string order. A mixed-type operand refuses at compile time; Array ordering does not exist, and a tuple orders only through the synthesized structural walk (the ordering law the statements page spells).",
  },
  {
    name: "Weak",
    category: "builtin",
    detail: "builtin type",
    documentation: "Non-owning weak reference `Weak[T]` for breaking reference cycles.",
  },
  {
    name: "TrapInfo",
    category: "builtin",
    detail: "builtin type",
    documentation: "What a registered panic hook receives on every trap: `kind` (the trap record's kind word), `msg` (the rendered message, empty where the kind carries none), `file` (the entry source path), `offset` (the failing site's byte offset), and `frames` (a debug build's shadow-stack frames, innermost first; empty in a release build). Built by the runtime's fire path from the trap record and the shadow stack; handed to the hook `setPanicHook` registered.",
  },
];

/** A built-in function the checker resolves without a user declaration. */
export interface BuiltinFunctionInfo {
  name: string;
  /** Full signature as written in rho, with type parameters where inferred. */
  detail: string;
  documentation: string;
}

/**
 * The user-visible built-in functions of the language, kept in step with the
 * checker's builtin list: the `print` family, the stdin reader, the
 * checking trio (`assert`, `debug_assert`, `unreachable`), and the public
 * atomic and memory-statistics primitives (the atomics gated on the
 * build's `threads` feature, the statistics ungated). These are the
 * names every program may write, and the only function names
 * `rho doc --builtins` lists — the snake_case runtime primitives live in
 * `RHO_PRIMITIVE_FUNCTIONS` below: they resolve only through the
 * compiler's reserved `core/raw` intrinsic module, and their user surface
 * is the camelCase methods, statics and constructor sugar documented
 * under the types.
 */
export const RHO_BUILTIN_FUNCTIONS: readonly BuiltinFunctionInfo[] = [
  {
    name: "print",
    detail: "fn print(...values) -> unit",
    documentation:
      "Write every value to stdout, operands separated by one space, with no trailing newline. Heterogeneous and of any arity: each argument renders through its own law — a number, `bool`, `char` or `string` directly, anything else through its `Show` — and the pieces reach the output one by one, so nothing is packed and no joined string is built.",
  },
  {
    name: "println",
    detail: "fn println(...values) -> unit",
    documentation:
      "Write every value to stdout — each through its own rendering, separated by one space — followed by a newline. Of any arity and heterogeneous (`println(\"a\", 1, 2.5)`); with no arguments it writes just the newline.",
  },
  {
    name: "eprint",
    detail: "fn eprint(...values) -> unit",
    documentation:
      "Write every value to stderr, operands separated by one space, with no trailing newline — the heterogeneous any-arity law `print` carries, on stderr.",
  },
  {
    name: "eprintln",
    detail: "fn eprintln(...values) -> unit",
    documentation:
      "Write every value to stderr, separated by one space, followed by a newline — the heterogeneous any-arity law `println` carries, on stderr.",
  },
  {
    name: "readLine",
    detail: "fn readLine() -> string",
    documentation:
      "Read one line from standard input without the trailing newline; returns an empty string at end of input.",
  },
  {
    name: "assert",
    detail: "fn assert(condition: bool, message: string) -> unit",
    documentation:
      "End the run with the assertion trap record when `condition` is false; the message must be a string literal or template (`\"x was ${x}\"`) the trap record can carry. The check runs in every build — the check is the contract, not a diagnostic.",
  },
  {
    name: "debug_assert",
    detail: "fn debug_assert(condition: bool, message: string) -> unit",
    documentation:
      "assert, compiled in only when the build carries `debug = true`; a release build drops the call entirely, so the condition is never evaluated.",
  },
  {
    name: "unreachable",
    detail: "fn unreachable(message: string) -> unit",
    documentation:
      "Mark a branch no input can reach; the run ends with the assertion trap record carrying the message if it ever executes.",
  },
  {
    name: "externBound",
    detail: "fn externBound(ns: string, name: string) -> bool",
    documentation:
      "Answer whether the module's OPTIONAL extern `ns.name` is bound: true when the host wrote the pair into the module's `rho_optional` table, false when it omitted the group. Probe before calling — a call to an unbound optional extern traps naming the extern — so the fallback is one `if` away. The module must declare the extern `optional` (`extern \"env\" optional fn ...;`); a probe in a module with no optional extern is a compile error.",
  },
  {
    name: "setPanicHook",
    detail: "fn setPanicHook(hook: fn(TrapInfo)) -> unit",
    documentation:
      "Record the function the runtime calls on every trap before the run ends: after the trap record is written, the hook receives a `TrapInfo` — the trap's `kind`, its rendered `msg`, the entry source path as `file`, the failing site's byte `offset`, and (a `debug` build) the shadow stack's `frames`, innermost first — and may log, flush buffered output, or end the run itself with its own exit code through `std/process.exit`. A trap inside the hook ends the run at once: exactly one hook call per trap, the record left holding the trap that started it all. A re-registration displaces the previous hook; the armed closure is the runtime's own state, so a program that registers a hook and ends clean reports no leak. The name resolves wherever the compile carries the compiler's `core/raw` intrinsic module — every project build, and a lone file that imports \"core/raw\" — and a bare lone file's compile refuses with the move-to-a-project voice (E0301). A module whose reachable code never registers emits the plain trap path, byte-identical to a hook-less module's; the `rho_abi` section's panic-hook record names which shape the module carries.",
  },
  // The threads tier's atomic primitives: public core builtins, one wasm
  // atomic instruction each over the shared region's raw addresses. The
  // gate is the build's `threads` feature alone (a threads-off build
  // refuses the call with E0300); std/atomic's typed wrappers carry the
  // same #[cfg(threads)] selection and are the comfortable surface.
  {
    name: "atomic_region_base",
    detail: "fn atomic_region_base() -> i32",
    documentation:
      "The shared region's first address — the raw base every offset a program lays out in the shared region is written against. The region is immortal and zero-initialized; the build's `threads` feature reserves it (4096 bytes by default, `[build] shared-region-bytes` spells a larger one). Every atomic here takes an address at or past the base.",
  },
  {
    name: "atomic_load_i8",
    detail: "fn atomic_load_i8(addr: i32) -> i32",
    documentation:
      "Atomically load the BYTE at `addr`, zero-extended into the i32 answered. One seq_cst total order with every other atomic; narrow widths carry loads and stores only.",
  },
  {
    name: "atomic_load_i16",
    detail: "fn atomic_load_i16(addr: i32) -> i32",
    documentation:
      "Atomically load the HALF (two bytes) at `addr`, zero-extended into the i32 answered; 2-aligned addresses keep the access unexceptional.",
  },
  {
    name: "atomic_load_i32",
    detail: "fn atomic_load_i32(addr: i32) -> i32",
    documentation:
      "Atomically load one i32 at `addr`, 4-aligned. One seq_cst total order with every other atomic of every width.",
  },
  {
    name: "atomic_load_i64",
    detail: "fn atomic_load_i64(addr: i32) -> i64",
    documentation:
      "Atomically load one i64 at `addr`, 8-aligned; the wide read parks through memory.atomic.wait64 in its wait form.",
  },
  {
    name: "atomic_store_i8",
    detail: "fn atomic_store_i8(addr: i32, v: i32) -> unit",
    documentation:
      "Atomically store the low byte of `v` into the byte at `addr`; the value's high words are the caller's own discipline.",
  },
  {
    name: "atomic_store_i16",
    detail: "fn atomic_store_i16(addr: i32, v: i32) -> unit",
    documentation:
      "Atomically store the low half of `v` into the half at `addr`, 2-aligned.",
  },
  {
    name: "atomic_store_i32",
    detail: "fn atomic_store_i32(addr: i32, v: i32) -> unit",
    documentation:
      "Atomically store `v` into one i32 at `addr`. Publishing with a store BEFORE a `atomic_notify_i32` is the order every waiter's reload expects.",
  },
  {
    name: "atomic_store_i64",
    detail: "fn atomic_store_i64(addr: i32, v: i64) -> unit",
    documentation:
      "Atomically store `v` into one i64 at `addr`, 8-aligned.",
  },
  {
    name: "atomic_add_i32",
    detail: "fn atomic_add_i32(addr: i32, v: i32) -> i32",
    documentation:
      "Atomically add `v` to one i32 at `addr`, answering the OLD value: N workers adding 1 to one cell leave it at exactly the sum, whatever the interleaving.",
  },
  {
    name: "atomic_sub_i32",
    detail: "fn atomic_sub_i32(addr: i32, v: i32) -> i32",
    documentation:
      "Atomically subtract `v` from one i32 at `addr`, answering the OLD value — the fetch-subtract twin of `atomic_add_i32`.",
  },
  {
    name: "atomic_and_i32",
    detail: "fn atomic_and_i32(addr: i32, v: i32) -> i32",
    documentation:
      "Atomically bit-AND `v` into one i32 at `addr`, answering the OLD value: flag clearing without a lost update.",
  },
  {
    name: "atomic_or_i32",
    detail: "fn atomic_or_i32(addr: i32, v: i32) -> i32",
    documentation:
      "Atomically bit-OR `v` into one i32 at `addr`, answering the OLD value: flag setting without a lost update.",
  },
  {
    name: "atomic_xor_i32",
    detail: "fn atomic_xor_i32(addr: i32, v: i32) -> i32",
    documentation:
      "Atomically bit-XOR `v` into one i32 at `addr`, answering the OLD value: toggling bits without a lost update.",
  },
  {
    name: "atomic_xchg_i32",
    detail: "fn atomic_xchg_i32(addr: i32, v: i32) -> i32",
    documentation:
      "Atomically exchange `v` into one i32 at `addr`, answering the OLD value — an unconditional swap whose expected never matters.",
  },
  {
    name: "atomic_add_i64",
    detail: "fn atomic_add_i64(addr: i32, v: i64) -> i64",
    documentation:
      "Atomically add `v` to one i64 at `addr` (8-aligned), answering the OLD value.",
  },
  {
    name: "atomic_cas_i32",
    detail: "fn atomic_cas_i32(addr: i32, expected: i32, swap: i32) -> i32",
    documentation:
      "Atomically compare-and-swap one i32 at `addr`: when the cell holds `expected`, store `swap`, answering the old value either way — a miss answers the value actually read, a hit answers `expected` itself. The claim-loop primitive: every range is claimed exactly once.",
  },
  {
    name: "atomic_cas_i64",
    detail: "fn atomic_cas_i64(addr: i32, expected: i64, swap: i64) -> i64",
    documentation:
      "The wide compare-and-swap over one 8-aligned i64 at `addr` (see `atomic_cas_i32` for the law).",
  },
  {
    name: "atomic_poll_i32",
    detail: "fn atomic_poll_i32(addr: i32, expected: i32) -> i32",
    documentation:
      "Park the calling thread until the i32 at `addr` stops holding `expected`: blocks in the engine's wait queue until an `atomic_notify_i32` on the same address wakes it (answers 0), or answers 1 immediately when the value already differs. The infinite-timeout form; every operation here is sequentially consistent, so the publish's store lands before its notify wakes anyone.",
  },
  {
    name: "atomic_poll_i64",
    detail: "fn atomic_poll_i64(addr: i32, expected: i64) -> i32",
    documentation:
      "Park until the i64 at `addr` stops holding `expected` — the wide cell's own wait through memory.atomic.wait64, the expected word compared full-width (0 woken, 1 the value already differed).",
  },
  {
    name: "atomic_notify_i32",
    detail: "fn atomic_notify_i32(addr: i32, count: i32) -> i32",
    documentation:
      "Wake up to `count` threads parked in an atomic poll on `addr`, answering how many were woken. Storing the new value BEFORE notifying is the order the waiters' own reload expects.",
  },
  // The memory statistics' readers: public core builtins over the
  // allocator's counters — no allocation, no host group; the same
  // specification exports the host's --mem-report reads.
  {
    name: "mem_stats_live_objects",
    detail: "fn mem_stats_live_objects() -> i32",
    documentation:
      "The live counted objects right now — the same number the host's exit-time leak check reads through `__rho_live_objects`. std/memory's `liveObjects()` wraps this name. Allocates nothing, touches no host group.",
  },
  {
    name: "mem_stats_allocs",
    detail: "fn mem_stats_allocs() -> i64",
    documentation:
      "Total allocations since the module started — every counted object the module allocated, this reading's own callers included. std/memory's `allocations()` wraps this name.",
  },
  {
    name: "mem_stats_frees",
    detail: "fn mem_stats_frees() -> i64",
    documentation:
      "Total object recycles since the module started; with `mem_stats_allocs`, the live-object identity — the difference answers `mem_stats_live_objects` at every pause. std/memory's `deallocations()` wraps this name.",
  },
  {
    name: "mem_stats_live_bytes",
    detail: "fn mem_stats_live_bytes() -> i64",
    documentation:
      "The bytes the live counted objects' blocks reserve — the sum of their class sizes. std/memory's `liveBytes()` wraps this name.",
  },
  {
    name: "mem_stats_high_water",
    detail: "fn mem_stats_high_water() -> i64",
    documentation:
      "The largest `mem_stats_live_bytes` reading ever seen — the run's peak, held after the drop. std/memory's `highWater()` wraps this name.",
  },
  {
    name: "mem_stats_pages",
    detail: "fn mem_stats_pages() -> i32",
    documentation:
      "The linear memory's current page count (64 KiB per page) — the engine's reserved footprint. std/memory's `pages()` wraps this name.",
  },
  {
    name: "mem_stats_hist",
    detail: "fn mem_stats_hist(class: i32) -> i32",
    documentation:
      "The live counted objects in one size class, without building the histogram array — the allocator's 32-class ladder; an index outside 0..31 answers 0. std/memory's `classCount(i)` wraps this name.",
  },
];

/**
 * The runtime primitives behind the user surface: the snake_case functions
 * the emitter's vocabulary is written in. The raw vocabulary's law hides
 * them from user code — the checker resolves these names only inside the
 * compiler's reserved intrinsic module (core.raw, the module the reserved
 * `core/raw` import binds; see the checker's RAW_PRIMITIVES) — and every
 * entry's documentation names the camelCase twin that replaces it for
 * user code: the constructor sugar (`Array.new()`), the method or static
 * spelling (`s.len()`, `f64.fromBits(b)`, `Weak.new(v)`, `w.upgrade()`),
 * or the qualified namespace form (`string.fromBytes(b)`). The raw
 * memory, allocator, trap and seam operations are the intrinsic module's
 * own surface (`raw.load32`, `raw.bytesPtr`, ...) and appear in
 * spec/internals/primitives.md, never in the user-facing builtin pages.
 */
export const RHO_PRIMITIVE_FUNCTIONS: readonly BuiltinFunctionInfo[] = [
  {
    name: "str_len",
    detail: "fn str_len(s: string) -> i32",
    documentation: "Return the length of a string in bytes. User surface: `s.len()`.",
  },
  {
    name: "str_chars",
    detail: "fn str_chars(s: string) -> Array[char]",
    documentation:
      "Return the string's characters as a snapshot array; each invalid UTF-8 byte yields U+FFFD. User surface: `s.chars()`.",
  },
  {
    name: "str_char_at",
    detail: "fn str_char_at(s: string, index: i32) -> Option[char]",
    documentation:
      "Return the character at a character index (the positions chars() yields), or None when the index is out of range. User surface: `s.charAt(i)`.",
  },
  {
    name: "str_chars_count",
    detail: "fn str_chars_count(s: string) -> i32",
    documentation:
      "Return the number of characters (Unicode scalar values) in a string; invalid UTF-8 bytes count as U+FFFD each. User surface: `s.charsCount()`.",
  },
  {
    name: "str_from_bytes",
    detail: "fn string.fromBytes(b: Bytes) -> Option[string]",
    documentation:
      "Decode a Bytes buffer as UTF-8: Some of the string when the buffer is well-formed RFC 3629 (no overlong forms, no surrogate halves, nothing above U+10FFFF, no truncated sequence), None otherwise. Consumes the buffer. See also string.fromBytesLossy. User surface: `string.fromBytes(b)`.",
  },
  {
    name: "str_from_bytes_lossy",
    detail: "fn string.fromBytesLossy(b: Bytes) -> string",
    documentation:
      "Decode a Bytes buffer as UTF-8 with replacement: one U+FFFD per maximal ill-formed subsequence (WHATWG / Unicode recommended practice) — C0 80 yields two, ED A0 80 three, a truncated well-formed prefix at the end one. The result is always well-formed text. Consumes the buffer. User surface: `string.fromBytesLossy(b)`.",
  },
  {
    name: "str_into_bytes",
    detail: "fn string.intoBytes(s: string) -> Bytes",
    documentation:
      "Move the string's UTF-8 bytes into a fresh Bytes buffer of the exact byte length and consume the string. The bytes were always well-formed UTF-8, so the move is the whole story; string.fromBytes accepts them back. User surface: `string.intoBytes(s)` or `s.intoBytes()`.",
  },
  {
    name: "array_push",
    detail: "fn array_push(a: Array[T], value: T) -> unit",
    documentation: "Append a value to the end of an array. User surface: `a.push(v)`.",
  },
  {
    name: "array_pop",
    detail: "fn array_pop(a: Array[T]) -> T",
    documentation: "Remove and return the last element of an array. User surface: `a.pop()`.",
  },
  {
    name: "array_get",
    detail: "fn array_get(a: Array[T], index: i32) -> T",
    documentation: "Return the element of an array at `index`. User surface: `a.get(i)` (or `a[i]`).",
  },
  {
    name: "array_set",
    detail: "fn array_set(a: Array[T], index: i32, value: T) -> unit",
    documentation: "Overwrite the element of an array at `index`. User surface: `a.set(i, v)` (or `a[i] = v`).",
  },
  {
    name: "array_len",
    detail: "fn array_len(a: Array[T]) -> i32",
    documentation: "Return the number of elements of an array. User surface: `a.len()`.",
  },
  {
    name: "bytes_push",
    detail: "fn bytes_push(b: Bytes, value: i32) -> unit",
    documentation: "Append a byte value to the end of a byte buffer. User surface: `b.push(v)`.",
  },
  {
    name: "bytes_get",
    detail: "fn bytes_get(b: Bytes, index: i32) -> i32",
    documentation: "Return the byte of a buffer at `index` as an i32. User surface: `b.get(i)` (or `b[i]`).",
  },
  {
    name: "bytes_set",
    detail: "fn bytes_set(b: Bytes, index: i32, value: i32) -> unit",
    documentation:
      "Overwrite the byte at `index` with `value`'s low 8 bits (bounds-checked). User surface: `b.set(i, v)` (or `b[i] = v`).",
  },
  {
    name: "bytes_len",
    detail: "fn bytes_len(b: Bytes) -> i32",
    documentation: "Return the number of bytes in a buffer. User surface: `b.len()`.",
  },
  {
    name: "map_set",
    detail: "fn map_set(m: Map[K, V], key: K, value: V) -> unit",
    documentation: "Insert or overwrite `key` with `value` in a map. User surface: `m.set(k, v)`.",
  },
  {
    name: "map_get",
    detail: "fn map_get(m: Map[K, V], key: K) -> Option[V]",
    documentation:
      "Return `Some(value)` when `key` is present, `None` otherwise. User surface: `m.get(k)`.",
  },
  {
    name: "map_get_or",
    detail: "fn map_get_or(m: Map[K, V], key: K, fallback: V) -> V",
    documentation:
      "Return the value stored at `key` when present, `fallback` when it is not — the hand-rolled `m.get(k).unwrapOr(fb)` shape in one call. The fallback is checked against V, so a mismatch is a type error at the argument, and it is an ordinary argument: always evaluated, on a hit included (rho has no lazy arguments) — the lazy twin is `getOrInit(key, build)`, whose `fn() -> V` runs only on a miss and stores its result. The map keeps its value — the lookup is get's own. User surface: `m.getOr(k, d)`.",
  },
  {
    name: "map_get_or_init",
    detail: "fn map_get_or_init(m: Map[K, V], key: K, build: fn() -> V) -> V",
    documentation:
      "Return the value stored at `key`, and on a miss call the zero-parameter `build` once, STORE its result under `key`, and answer it. The lazy twin of `map_get_or`: on a hit `build` never runs (a print or a counter inside it stays invisible); on a miss its value becomes the entry, so every later read — and every later `getOrInit` — sees it without running `build` again. The insertion makes it a write: the receiver must be a mutable place. User surface: `m.getOrInit(k, fn() => v)`.",
  },
  {
    name: "map_has",
    detail: "fn map_has(m: Map[K, V], key: K) -> bool",
    documentation: "Return whether `key` is present in a map. User surface: `m.has(k)`.",
  },
  {
    name: "map_len",
    detail: "fn map_len(m: Map[K, V]) -> i32",
    documentation: "Return the number of entries of a map. User surface: `m.len()`.",
  },
  {
    name: "map_remove",
    detail: "fn map_remove(m: Map[K, V], key: K) -> bool",
    documentation: "Remove `key` from a map; returns whether it was present. User surface: `m.remove(k)`.",
  },
  {
    name: "map_keys",
    detail: "fn map_keys(m: Map[K, V]) -> Array[K]",
    documentation:
      "Return the map's keys as a snapshot array (later changes to the map are not reflected). User surface: `m.keys()`.",
  },
  {
    name: "map_values",
    detail: "fn map_values(m: Map[K, V]) -> Array[V]",
    documentation:
      "Return the map's values as a snapshot array (later changes to the map are not reflected). User surface: `m.values()`.",
  },
  {
    name: "set_add",
    detail: "fn set_add(s: Set[T], value: T) -> unit",
    documentation: "Add a value to a set; duplicates are ignored. User surface: `s.add(v)`.",
  },
  {
    name: "set_has",
    detail: "fn set_has(s: Set[T], value: T) -> bool",
    documentation: "Return whether `value` is a member of a set. User surface: `s.has(v)`.",
  },
  {
    name: "set_len",
    detail: "fn set_len(s: Set[T]) -> i32",
    documentation: "Return the number of elements of a set. User surface: `s.len()`.",
  },
  {
    name: "set_remove",
    detail: "fn set_remove(s: Set[T], value: T) -> bool",
    documentation: "Remove `value` from a set; returns whether it was present. User surface: `s.remove(v)`.",
  },
  {
    name: "weak_new",
    detail: "fn weak_new(value: T) -> Weak[T]",
    documentation:
      "Create a non-owning weak reference to a heap value. User surface: `Weak.new(v)`.",
  },
  {
    name: "weak_upgrade",
    detail: "fn weak_upgrade(w: Weak[T]) -> Option[T]",
    documentation:
      "Return `Some(value)` when the weak reference is still alive, `None` otherwise. User surface: `w.upgrade()`.",
  },
  // The bit-reinterpretation constructors of the f32/f64 `toBits()` methods:
  // no numeric conversion happens, so `f64.fromBits(x.toBits())` is
  // bit-for-bit `x` and every NaN payload survives the round trip.
  {
    name: "f64_from_bits",
    detail: "fn f64.fromBits(b: i64) -> f64",
    documentation:
      "Reinterpret the bits of an i64 as an f64 without any numeric conversion: `f64.fromBits(x.toBits())` is bit-for-bit `x`, NaN payloads included. User surface: `f64.fromBits(b)`.",
  },
  {
    name: "f32_from_bits",
    detail: "fn f32.fromBits(b: i32) -> f32",
    documentation:
      "Reinterpret the bits of an i32 as an f32 without any numeric conversion: `f32.fromBits(x.toBits())` is bit-for-bit `x`, NaN payloads included. User surface: `f32.fromBits(b)`.",
  },
];

/**
 * The argument count a spec's signature declares: the top-level comma count
 * of its parameter list, bracket-aware — a `fn(T) -> U` inside a parameter,
 * a generic argument with its own commas, never adds to the count. The
 * registry is the arity truth the checker's wrong-count refusal reads (a
 * miscounted call to a method the surface carries names this count), so
 * the doc tables and the diagnostic can never disagree.
 */
export function builtinSignatureArgCount(signature: string): number {
  const open = signature.indexOf("(");
  if (open < 0) return 0;
  let depth = 0;
  let end = -1;
  for (let i = open; i < signature.length; i++) {
    const c = signature[i];
    if (c === "(" || c === "[" || c === "<") depth++;
    else if (c === ")" || c === "]" || c === ">") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) return 0;
  const params = signature.slice(open + 1, end).trim();
  if (params.length === 0) return 0;
  let nested = 0;
  let count = 1;
  for (const c of params) {
    if (c === "(" || c === "[" || c === "<") nested++;
    else if (c === ")" || c === "]" || c === ">") nested--;
    else if (c === "," && nested === 0) count++;
  }
  return count;
}

/**
 * One builtin method of a builtin type's surface: `x.push(v)` on an
 * `Array[T]` receiver, `x.sqrt()` on an f64 receiver.
 */
export interface BuiltinMethodSpec {
  name: string;
  /** Signature over the receiver type's own parameter names (`T`, `K`, `V`). */
  signature: string;
  /** The `RHO_BUILTIN_FUNCTIONS` entry whose documentation describes the method. */
  builtin?: string;
  /** The method's own documentation, when there is no `builtin` entry for it. */
  documentation?: string;
}

export const STRING_METHODS: readonly BuiltinMethodSpec[] = [
  { name: "len", signature: "fn len() -> i32", builtin: "str_len" },
  {
    name: "byteLen",
    signature: "fn byteLen() -> i32",
    documentation:
      "Return the string's length in bytes — len() under the byte-level spelling, the bound every byte-surface read (byteAt, sliceBytes, charIndexAt) checks against. User surface: `s.byteLen()`.",
  },
  { name: "chars", signature: "fn chars() -> Array[char]", builtin: "str_chars" },
  { name: "charAt", signature: "fn charAt(index: i32) -> Option[char]", builtin: "str_char_at" },
  { name: "charsCount", signature: "fn charsCount() -> i32", builtin: "str_chars_count" },
  {
    name: "byteAt",
    signature: "fn byteAt(index: i32) -> byte",
    documentation:
      "Return the single UTF-8 byte at byte offset `index` — the byte-level read on a string. Out of range (negative or past the last byte) is a trap with the located out-of-range record, the same law `Bytes.get` answers under. Reading a string byte-by-byte needs no `intoBytes()` round trip. User surface: `s.byteAt(i)`.",
  },
  {
    name: "sliceBytes",
    signature: "fn sliceBytes(start: i32, end: i32) -> string",
    documentation:
      "Copy the byte window [start, end) verbatim into a fresh string — the byte-level slice. Validated at creation with the slice law (trap unless `0 <= start <= end <= byteLen()`, the located record naming the lower bound). The window is not checked against the character grid: it is the byte-level API, and the decode law makes any byte string readable (a stray fragment decodes as U+FFFD). A slice of an ASCII string is ASCII. User surface: `s.sliceBytes(a, b)`.",
  },
  {
    name: "charIndexAt",
    signature: "fn charIndexAt(offset: i32) -> i32",
    documentation:
      "Return the character index of the character containing byte offset `offset` — the reverse of charAt's mapping. The offset is bounds-checked inclusive: `offset == byteLen()` answers `charsCount()`, anything past traps with the located record. An offset inside a multi-byte scalar names the scalar it landed in (the floor), so any byte offset a byte-surface read produced maps back to a character position. An ASCII string answers the offset itself. User surface: `s.charIndexAt(b)`.",
  },
  {
    name: "intoBytes",
    signature: "fn intoBytes() -> Bytes",
    builtin: "str_into_bytes",
  },
];

export const ARRAY_METHODS: readonly BuiltinMethodSpec[] = [
  { name: "push", signature: "fn push(value: T) -> unit", builtin: "array_push" },
  { name: "pop", signature: "fn pop() -> T", builtin: "array_pop" },
  { name: "get", signature: "fn get(index: i32) -> T", builtin: "array_get" },
  {
    name: "getUnchecked",
    signature: "fn getUnchecked(index: i32) -> T",
    documentation:
      "Return the element at `index` with no bounds check emitted. Out of range the read is undefined within the sandbox — it may read garbage, corrupt the heap, or trap; use it only where a proof the analysis cannot see holds.",
  },
  { name: "set", signature: "fn set(index: i32, value: T) -> unit", builtin: "array_set" },
  {
    name: "setUnchecked",
    signature: "fn setUnchecked(index: i32, value: T) -> unit",
    documentation:
      "Overwrite the element at `index` with no bounds check emitted. Out of range the write is undefined within the sandbox — it may corrupt the heap or trap; use it only where a proof the analysis cannot see holds.",
  },
  {
    name: "insert",
    signature: "fn insert(at: i32, value: T) -> unit",
    documentation:
      "Slide `value` into the index: elements at or after `at` shift up one slot and the array grows by one. `at == len` appends; an index outside 0..len traps at run time with the element access bounds record (the record's length word is the post-shift length the failed store saw).",
  },
  {
    name: "removeAt",
    signature: "fn removeAt(at: i32) -> T",
    documentation:
      "Remove and return the element at `at`; the tail slides down one slot and the array shrinks by one. An index outside 0..len-1 traps with the element access bounds record — an empty array included, the same family pop's empty law rides, spelling the index the call named.",
  },
  {
    name: "contains",
    signature: "fn contains(value: T) -> bool",
    documentation:
      "True when an element equals `value`, false otherwise — one linear walk using the builtin element equality (`==` on Array[T]: element-wise, string elements by their bytes, Bytes bytewise, nested arrays recursively; struct/enum elements do not support it and are refused at compile time, the tuple law's own boundary).",
  },
  {
    name: "indexOf",
    signature: "fn indexOf(value: T) -> i32",
    documentation:
      "The first index of an element equal to `value`, or -1 when nothing matches — contains's walk carrying the cursor. The same builtin element equality law as contains; unsupported element types are refused at compile time.",
  },
  {
    name: "first",
    signature: "fn first() -> Option[T]",
    documentation:
      "The first element as `Some(element)`, or None for an empty array. The element is read with the ordinary bounds-checked element law.",
  },
  {
    name: "last",
    signature: "fn last() -> Option[T]",
    documentation:
      "The last element as `Some(element)`, or None for an empty array. The element is read with the ordinary bounds-checked element law.",
  },
  {
    name: "clear",
    signature: "fn clear() -> unit",
    documentation:
      "Drop every element and set the length to zero; the buffer's capacity stays (the next pushes reuse it). Each element leaves through pop's own law, so heap elements die exactly as they would popping by hand.",
  },
  {
    name: "truncate",
    signature: "fn truncate(n: i32) -> unit",
    documentation:
      "Keep the first n elements, drop the rest. n is clamped into 0..len (the std clamp law fill/retain/slice spell), so the call never traps and never grows. Heap tails die element-wise through pop's law, like clear.",
  },
  { name: "len", signature: "fn len() -> i32", builtin: "array_len" },
];

/**
 * The fixed-array method surface: exactly one method, `toArray()` — the
 * explicit, copying escape hatch to a heap `Array[T]` (one allocation, one
 * `push` per element). Everything else on a `[T; N]` receiver is refused by
 * the checker with the pointed no-method diagnostic, so the completion list
 * shows the one call that exists.
 */
export const FIXARRAY_METHODS: readonly BuiltinMethodSpec[] = [
  {
    name: "toArray",
    signature: "fn toArray() -> Array[T]",
    documentation:
      "Copy the fixed array's elements into a fresh heap Array (the element indexes were proven in range at compile time). The source array keeps its elements — the copy is independent.",
  },
];

/**
 * The slice method surface: the view's minimum vocabulary — `len()` (the
 * window's own length), and the two unchecked hatches (they skip the
 * slice's own check and nothing else). Element access is the `s[i]` sugar,
 * extension is a re-slice (`s[a..b]`), and iteration is `for v in s` —
 * none of those are methods, so the completion list shows exactly the
 * three calls that exist.
 */
export const SLICE_METHODS: readonly BuiltinMethodSpec[] = [
  {
    name: "len",
    signature: "fn len() -> i32",
    documentation:
      "Return the view's own window length — the third word of the slice, read as a plain group member (no runtime call). Growth of the owner after the view was taken does not change this number; the memory the window covers is live.",
  },
  {
    name: "getUnchecked",
    signature: "fn getUnchecked(index: i32) -> T",
    documentation:
      "Return the element at `index` with no view check emitted (the owner array's own header stays the truth about the region). Out of range the read is undefined within the sandbox; use it only where a proof the analysis cannot see holds.",
  },
  {
    name: "setUnchecked",
    signature: "fn setUnchecked(index: i32, value: T) -> unit",
    documentation:
      "Overwrite the element at `index` with no view check emitted (the owner array's own header stays the truth about the region). Out of range the write is undefined within the sandbox; use it only where a proof the analysis cannot see holds.",
  },
];

/**
 * The typed scalar loads and stores over byte storage, spelled per carrier.
 * The offset is a BYTE offset on every carrier, the whole width must fit the
 * byte length (the index-out-of-bounds record names the offset and the
 * length), the bytes are little-endian by the wasm memory law, and every
 * access lowers to exactly one wasm load/store instruction — any byte
 * offset is legal (a buffer's data starts 8-aligned; the scalar access never
 * demands more). The narrow forms widen exactly as their names say; the
 * `*Unchecked` twins run the same one instruction with no check.
 */
const SCALAR_MEM_DOCS: readonly BuiltinMethodSpec[] = [
  {
    name: "loadI8",
    signature: "fn loadI8(offset: i32) -> i8",
    documentation:
      "Read the sign-extended i8 at the byte `offset` — one wasm load, little-endian (a single byte). The whole width must fit the buffer: `offset + 1 <= len`, else the access traps with the index-out-of-bounds record naming the offset and the length.",
  },
  {
    name: "loadU8",
    signature: "fn loadU8(offset: i32) -> byte",
    documentation:
      "Read the zero-extended byte at the byte `offset` — one wasm load. The whole width must fit the buffer: `offset + 1 <= len`, else the access traps with the index-out-of-bounds record naming the offset and the length.",
  },
  {
    name: "loadI16",
    signature: "fn loadI16(offset: i32) -> i16",
    documentation:
      "Read the sign-extended little-endian i16 at the byte `offset` — one wasm load. The whole width must fit the buffer: `offset + 2 <= len`, else the access traps with the index-out-of-bounds record naming the offset and the length.",
  },
  {
    name: "loadU16",
    signature: "fn loadU16(offset: i32) -> u16",
    documentation:
      "Read the zero-extended little-endian u16 at the byte `offset` — one wasm load. The whole width must fit the buffer: `offset + 2 <= len`, else the access traps with the index-out-of-bounds record naming the offset and the length.",
  },
  {
    name: "loadI32",
    signature: "fn loadI32(offset: i32) -> i32",
    documentation:
      "Read the little-endian i32 at the byte `offset` — one wasm load. The whole width must fit the buffer: `offset + 4 <= len`, else the access traps with the index-out-of-bounds record naming the offset and the length.",
  },
  {
    name: "loadU32",
    signature: "fn loadU32(offset: i32) -> u32",
    documentation:
      "Read the little-endian u32 at the byte `offset` — the same one wasm load `loadI32` is, read as unsigned. The whole width must fit the buffer: `offset + 4 <= len`, else the access traps with the index-out-of-bounds record naming the offset and the length.",
  },
  {
    name: "loadI64",
    signature: "fn loadI64(offset: i32) -> i64",
    documentation:
      "Read the little-endian i64 at the byte `offset` — one wasm load. The whole width must fit the buffer: `offset + 8 <= len`, else the access traps with the index-out-of-bounds record naming the offset and the length.",
  },
  {
    name: "loadF32",
    signature: "fn loadF32(offset: i32) -> f32",
    documentation:
      "Read the little-endian f32 at the byte `offset` — one wasm load (the raw bits, no conversion). The whole width must fit the buffer: `offset + 4 <= len`, else the access traps with the index-out-of-bounds record naming the offset and the length.",
  },
  {
    name: "loadF64",
    signature: "fn loadF64(offset: i32) -> f64",
    documentation:
      "Read the little-endian f64 at the byte `offset` — one wasm load (the raw bits, no conversion). The whole width must fit the buffer: `offset + 8 <= len`, else the access traps with the index-out-of-bounds record naming the offset and the length.",
  },
  {
    name: "storeI8",
    signature: "fn storeI8(offset: i32, value: i8) -> unit",
    documentation:
      "Write `value`'s low 8 bits at the byte `offset` — one wasm store. The whole width must fit the buffer: `offset + 1 <= len`, else the access traps with the index-out-of-bounds record naming the offset and the length.",
  },
  {
    name: "storeU8",
    signature: "fn storeU8(offset: i32, value: byte) -> unit",
    documentation:
      "Write the byte at the byte `offset` — one wasm store. The whole width must fit the buffer: `offset + 1 <= len`, else the access traps with the index-out-of-bounds record naming the offset and the length.",
  },
  {
    name: "storeI16",
    signature: "fn storeI16(offset: i32, value: i16) -> unit",
    documentation:
      "Write the little-endian i16 at the byte `offset` — one wasm store. The whole width must fit the buffer: `offset + 2 <= len`, else the access traps with the index-out-of-bounds record naming the offset and the length.",
  },
  {
    name: "storeU16",
    signature: "fn storeU16(offset: i32, value: u16) -> unit",
    documentation:
      "Write the little-endian u16 at the byte `offset` — one wasm store. The whole width must fit the buffer: `offset + 2 <= len`, else the access traps with the index-out-of-bounds record naming the offset and the length.",
  },
  {
    name: "storeI32",
    signature: "fn storeI32(offset: i32, value: i32) -> unit",
    documentation:
      "Write the little-endian i32 at the byte `offset` — one wasm store. The whole width must fit the buffer: `offset + 4 <= len`, else the access traps with the index-out-of-bounds record naming the offset and the length.",
  },
  {
    name: "storeU32",
    signature: "fn storeU32(offset: i32, value: u32) -> unit",
    documentation:
      "Write the little-endian u32 at the byte `offset` — one wasm store. The whole width must fit the buffer: `offset + 4 <= len`, else the access traps with the index-out-of-bounds record naming the offset and the length.",
  },
  {
    name: "storeI64",
    signature: "fn storeI64(offset: i32, value: i64) -> unit",
    documentation:
      "Write the little-endian i64 at the byte `offset` — one wasm store. The whole width must fit the buffer: `offset + 8 <= len`, else the access traps with the index-out-of-bounds record naming the offset and the length.",
  },
  {
    name: "storeF32",
    signature: "fn storeF32(offset: i32, value: f32) -> unit",
    documentation:
      "Write the little-endian f32 at the byte `offset` — one wasm store (the raw bits, no conversion). The whole width must fit the buffer: `offset + 4 <= len`, else the access traps with the index-out-of-bounds record naming the offset and the length.",
  },
  {
    name: "storeF64",
    signature: "fn storeF64(offset: i32, value: f64) -> unit",
    documentation:
      "Write the little-endian f64 at the byte `offset` — one wasm store (the raw bits, no conversion). The whole width must fit the buffer: `offset + 8 <= len`, else the access traps with the index-out-of-bounds record naming the offset and the length.",
  },
];

/** The Unchecked twins: the same one instruction with no check emitted. */
const SCALAR_MEM_UNCHECKED_DOCS: readonly BuiltinMethodSpec[] = SCALAR_MEM_DOCS.map((method) => ({
  name: `${method.name}Unchecked`,
  signature: method.signature
    .replace("-> i8", "-> i8")
    .replace("fn load", "fn load")
    .replace("fn store", "fn store")
    .replace("(", "Unchecked("),
  documentation:
    "The same one wasm instruction the checked twin lowers to, with no bounds check emitted. Out of range the access is undefined within the sandbox — it may read garbage, corrupt the heap, or trap; use it only where a proof the analysis cannot see holds.",
}));
/**
 * The byte view's scalar surface: the Bytes twins' law over the view's
 * window — the offset names the first byte INSIDE the view, the view's own
 * length is the bound (the record names the offset and the view's length),
 * and the owner array's header stays the truth about the region's life. An
 * element view (`Slice[i32]` and friends) answers only its own element's
 * windows: byte offsets are the byte storage's surface alone.
 */
export const SLICE_BYTE_METHODS: readonly BuiltinMethodSpec[] = [...SCALAR_MEM_DOCS, ...SCALAR_MEM_UNCHECKED_DOCS];

export const BYTES_METHODS: readonly BuiltinMethodSpec[] = [
  { name: "push", signature: "fn push(value: i32) -> unit", builtin: "bytes_push" },
  { name: "get", signature: "fn get(index: i32) -> i32", builtin: "bytes_get" },
  {
    name: "getUnchecked",
    signature: "fn getUnchecked(index: i32) -> i32",
    documentation:
      "Return the byte at `index` as an i32 with no bounds check emitted. Out of range the read is undefined within the sandbox — it may read garbage, corrupt the heap, or trap; use it only where a proof the analysis cannot see holds.",
  },
  { name: "set", signature: "fn set(index: i32, value: i32) -> unit", builtin: "bytes_set" },
  {
    name: "setUnchecked",
    signature: "fn setUnchecked(index: i32, value: i32) -> unit",
    documentation:
      "Overwrite the byte at `index` with `value`'s low 8 bits, no bounds check emitted. Out of range the write is undefined within the sandbox — it may corrupt the heap or trap; use it only where a proof the analysis cannot see holds.",
  },
  { name: "len", signature: "fn len() -> i32", builtin: "bytes_len" },
  ...SCALAR_MEM_DOCS,
  ...SCALAR_MEM_UNCHECKED_DOCS,
];

/**
 * The byte-array carrier's scalar surface: the Bytes twins' law over the
 * array's own byte payload (the same +12 length / +20 data-pointer header
 * both carriers keep). A word-wide array's element slots are its element's
 * own — `Array[i32]` does not answer byte offsets, and `Array[i8]` /
 * `Array[i16]` / `Array[u16]` stay word-wide (the numeric stack does not use
 * them for storage; it stores those dtypes as bytes here).
 */
export const ARRAY_BYTE_METHODS: readonly BuiltinMethodSpec[] = [...SCALAR_MEM_DOCS, ...SCALAR_MEM_UNCHECKED_DOCS];

export const MAP_METHODS: readonly BuiltinMethodSpec[] = [
  { name: "set", signature: "fn set(key: K, value: V) -> unit", builtin: "map_set" },
  { name: "get", signature: "fn get(key: K) -> Option[V]", builtin: "map_get" },
  { name: "getOr", signature: "fn getOr(key: K, fallback: V) -> V", builtin: "map_get_or" },
  { name: "getOrInit", signature: "fn getOrInit(key: K, build: fn() -> V) -> V", builtin: "map_get_or_init" },
  { name: "has", signature: "fn has(key: K) -> bool", builtin: "map_has" },
  { name: "remove", signature: "fn remove(key: K) -> bool", builtin: "map_remove" },
  { name: "len", signature: "fn len() -> i32", builtin: "map_len" },
  { name: "keys", signature: "fn keys() -> Array[K]", builtin: "map_keys" },
  { name: "values", signature: "fn values() -> Array[V]", builtin: "map_values" },
];

export const SET_METHODS: readonly BuiltinMethodSpec[] = [
  { name: "add", signature: "fn add(value: T) -> unit", builtin: "set_add" },
  { name: "has", signature: "fn has(value: T) -> bool", builtin: "set_has" },
  { name: "remove", signature: "fn remove(value: T) -> bool", builtin: "set_remove" },
  { name: "len", signature: "fn len() -> i32", builtin: "set_len" },
];

/**
 * The f64 math intrinsics and bit cast, spelled exactly as the checker's
 * `FloatMathOp` set and `toBits` accept them. Each `float_math` method is
 * one wasm instruction, so the documented semantics ARE the wasm spec's;
 * the f32 table below is the same surface with `f32` in every signature
 * position the receiver's own type occupies.
 */
export const F64_METHODS: readonly BuiltinMethodSpec[] = [
  {
    name: "sqrt",
    signature: "fn sqrt() -> f64",
    documentation: "The square root, correctly rounded per IEEE 754; `NaN` in, `NaN` out.",
  },
  {
    name: "abs",
    signature: "fn abs() -> f64",
    documentation: "The absolute value: flips the sign bit only, so `abs(-0.0)` is `+0.0`.",
  },
  {
    name: "floor",
    signature: "fn floor() -> f64",
    documentation: "Rounds toward negative infinity, keeping signed zeros (`floor(-0.5)` is `-0.0`).",
  },
  {
    name: "ceil",
    signature: "fn ceil() -> f64",
    documentation: "Rounds toward positive infinity, keeping signed zeros.",
  },
  {
    name: "trunc",
    signature: "fn trunc() -> f64",
    documentation: "Rounds toward zero, keeping signed zeros.",
  },
  {
    name: "nearest",
    signature: "fn nearest() -> f64",
    documentation:
      "Rounds to the nearest representable value; exact halves go to the one with an even last digit (ties-to-even: 2.5 to 2, -0.5 to -0).",
  },
  {
    name: "min",
    signature: "fn min(y: f64) -> f64",
    documentation:
      "The smaller of `self` and `y`; propagates `NaN` when either side is `NaN`, and `min(+0, -0)` is `-0`.",
  },
  {
    name: "max",
    signature: "fn max(y: f64) -> f64",
    documentation:
      "The larger of `self` and `y`; propagates `NaN` when either side is `NaN`, and `max(+0, -0)` is `+0`.",
  },
  {
    name: "copysign",
    signature: "fn copysign(y: f64) -> f64",
    documentation: "The magnitude of `self` carrying the sign bit of `y`.",
  },
  {
    name: "isNaN",
    signature: "fn isNaN() -> bool",
    documentation: "True exactly for NaN (every payload); `f != f`.",
  },
  {
    name: "isInfinite",
    signature: "fn isInfinite() -> bool",
    documentation: "True for +inf and -inf only.",
  },
  {
    name: "isFinite",
    signature: "fn isFinite() -> bool",
    documentation:
      "True for everything except NaN and the infinities: zero, subnormals and every finite magnitude.",
  },
  {
    name: "isNormal",
    signature: "fn isNormal() -> bool",
    documentation:
      "True for finite non-zero values at full exponent: false for NaN, \u00b10.0 and every subnormal; the infinities are excluded too.",
  },
  {
    name: "toBits",
    signature: "fn toBits() -> i64",
    documentation:
      "Reinterprets the receiver's bits as an i64 without conversion: `f64.fromBits(x.toBits())` is bit-for-bit `x`.",
  },
];

/** The same float surface as `F64_METHODS`, on an f32 receiver. */
export const F32_METHODS: readonly BuiltinMethodSpec[] = [
  {
    name: "sqrt",
    signature: "fn sqrt() -> f32",
    documentation: "The square root, correctly rounded per IEEE 754; `NaN` in, `NaN` out.",
  },
  {
    name: "abs",
    signature: "fn abs() -> f32",
    documentation: "The absolute value: flips the sign bit only, so `abs(-0.0)` is `+0.0`.",
  },
  {
    name: "floor",
    signature: "fn floor() -> f32",
    documentation: "Rounds toward negative infinity, keeping signed zeros (`floor(-0.5)` is `-0.0`).",
  },
  {
    name: "ceil",
    signature: "fn ceil() -> f32",
    documentation: "Rounds toward positive infinity, keeping signed zeros.",
  },
  {
    name: "trunc",
    signature: "fn trunc() -> f32",
    documentation: "Rounds toward zero, keeping signed zeros.",
  },
  {
    name: "nearest",
    signature: "fn nearest() -> f32",
    documentation:
      "Rounds to the nearest representable value; exact halves go to the one with an even last digit (ties-to-even: 2.5 to 2, -0.5 to -0).",
  },
  {
    name: "min",
    signature: "fn min(y: f32) -> f32",
    documentation:
      "The smaller of `self` and `y`; propagates `NaN` when either side is `NaN`, and `min(+0, -0)` is `-0`.",
  },
  {
    name: "max",
    signature: "fn max(y: f32) -> f32",
    documentation:
      "The larger of `self` and `y`; propagates `NaN` when either side is `NaN`, and `max(+0, -0)` is `+0`.",
  },
  {
    name: "copysign",
    signature: "fn copysign(y: f32) -> f32",
    documentation: "The magnitude of `self` carrying the sign bit of `y`.",
  },
  {
    name: "isNaN",
    signature: "fn isNaN() -> bool",
    documentation: "True exactly for NaN (every payload); `f != f`.",
  },
  {
    name: "isInfinite",
    signature: "fn isInfinite() -> bool",
    documentation: "True for +inf and -inf only.",
  },
  {
    name: "isFinite",
    signature: "fn isFinite() -> bool",
    documentation:
      "True for everything except NaN and the infinities: zero, subnormals and every finite magnitude.",
  },
  {
    name: "isNormal",
    signature: "fn isNormal() -> bool",
    documentation:
      "True for finite non-zero values at full exponent: false for NaN, \u00b10.0 and every subnormal; the infinities are excluded too.",
  },
  {
    name: "toBits",
    signature: "fn toBits() -> i32",
    documentation:
      "Reinterprets the receiver's bits as an i32 without conversion: `f32.fromBits(x.toBits())` is bit-for-bit `x`.",
  },
];

/**
 * The `Weak[T]` method surface: the one call a non-owning observer makes.
 * `upgrade()` answers Option[T] — Some of the object while its strong count
 * is positive, None after the last strong reference dropped — and keeps the
 * receiver, so an observer can ask repeatedly.
 */
export const WEAK_METHODS: readonly BuiltinMethodSpec[] = [
  { name: "upgrade", signature: "fn upgrade() -> Option[T]", builtin: "weak_upgrade" },
];

/**
 * The `Option[T]` method surface — the vocabulary for reading or unwrapping
 * an `Option` without spelling the two-arm `match`. The receiver keeps
 * its value through the reading methods (a tag read or a payload copy), so
 * `o` after `o.unwrapOr(0)` is exactly the `o` it was; `unwrap` is the one
 * exception — on None it ends the run with the kind-8 trap record, the
 * assertion family's shape with the fixed message "unwrap on None".
 */
export const OPTION_METHODS: readonly BuiltinMethodSpec[] = [
  { name: "isSome", signature: "fn isSome() -> bool", documentation: "True exactly when the value is `Some(_)`." },
  { name: "isNone", signature: "fn isNone() -> bool", documentation: "True exactly when the value is `None`." },
  {
    name: "unwrap",
    signature: "fn unwrap() -> T",
    documentation:
      "The payload when the value is `Some(v)`; on `None` the run ends with the trapping kind-8 record — the fixed message \"unwrap on None\" and the call site as the reported position, no value interpolation. Prefer `?` in an Option-returning function or `unwrapOr` with a real default.",
  },
  {
    name: "unwrapOr",
    signature: "fn unwrapOr(fallback: T) -> T",
    documentation:
      "The payload when the value is `Some(v)`, the fallback when it is `None`. The fallback is checked against T, so a mismatch is a type error at the argument.",
  },
  {
    name: "okOr",
    signature: "fn okOr(err: F) -> Result[T, F]",
    documentation:
      "`Ok(v)` when the value is `Some(v)`, `Err(err)` when it is `None` — the Option-to-Result bridge, so `?` in a Result-returning function carries the absence out as a failure. The argument is an ordinary value (always evaluated) and its own type is the answer's error type.",
  },
  {
    name: "map",
    signature: "fn map(f: fn(T) -> R) -> Option[R]",
    documentation:
      "`Some(f(v))` when the value is `Some(v)`, `None` when it is `None`. The function is a closure or a first-class fn; the answer's payload type is the function's return.",
  },
  {
    name: "andThen",
    signature: "fn andThen(f: fn(T) -> Option[R]) -> Option[R]",
    documentation:
      "`f(v)` when the value is `Some(v)`, `None` when it is `None` — the chain friendly form of map whose function answers an Option itself.",
  },
];

/** The `Result[T, E]` method surface: Option's vocabulary plus the error side. */
export const RESULT_METHODS: readonly BuiltinMethodSpec[] = [
  { name: "isOk", signature: "fn isOk() -> bool", documentation: "True exactly when the value is `Ok(_)`." },
  { name: "isErr", signature: "fn isErr() -> bool", documentation: "True exactly when the value is `Err(_)`." },
  {
    name: "unwrapOr",
    signature: "fn unwrapOr(fallback: T) -> T",
    documentation: "The ok payload when the value is `Ok(v)`, the fallback when it is `Err(_)`.",
  },
  {
    name: "map",
    signature: "fn map(f: fn(T) -> R) -> Result[R, E]",
    documentation:
      "`Ok(f(v))` when the value is `Ok(v)`, `Err(e)` unchanged when it is `Err(e)` — the error payload carries over.",
  },
  {
    name: "mapErr",
    signature: "fn mapErr(f: fn(E) -> F) -> Result[T, F]",
    documentation:
      "`Err(f(e))` when the value is `Err(e)`, `Ok(v)` unchanged when it is `Ok(v)` — re-rendering an error without touching the ok value.",
  },
  {
    name: "andThen",
    signature: "fn andThen(f: fn(T) -> Result[R, E]) -> Result[R, E]",
    documentation:
      "`f(v)` when the value is `Ok(v)`, `Err(e)` propagated when it is `Err(e)` — the `?`-shaped chain as an expression.",
  },
];

/** The checked arithmetic surface of an i64 receiver, one `Option[i64]` answer each. */
export const I64_METHODS: readonly BuiltinMethodSpec[] = [
  {
    name: "checked_add",
    signature: "fn checked_add(y: i64) -> Option[i64]",
    documentation:
      "`Some(a + y)` when the sum fits i64, None on overflow. The test is the branchless two's-complement trick: both operands' signs differ from the sum's sign, `(a^t) & (b^t) < 0`.",
  },
  {
    name: "checked_sub",
    signature: "fn checked_sub(y: i64) -> Option[i64]",
    documentation:
      "`Some(a - y)` when the difference fits i64, None on overflow — the same shape as checked_add with `(a^b) & (a^t) < 0`.",
  },
  {
    name: "checked_mul",
    signature: "fn checked_mul(y: i64) -> Option[i64]",
    documentation:
      "`Some(a * y)` when the product fits i64, None on overflow; `MIN * -1` is THE multiplication overflow. The wrapped product is probed by a trap-free division (its divisor is neither 0 nor -1).",
  },
  {
    name: "checked_div",
    signature: "fn checked_div(y: i64) -> Option[i64]",
    documentation:
      "`Some(a / y)` unless the division is impossible: None for a zero divisor AND for `MIN / -1` — the one division the raw `/` traps on.",
  },
  {
    name: "checked_rem",
    signature: "fn checked_rem(y: i64) -> Option[i64]",
    documentation:
      "`Some(a % y)`; None ONLY for a zero divisor. `MIN % -1` is defined here as 0, exactly what wasm's rem_s and Rust's checked_rem answer.",
  },
  {
    name: "rotl",
    signature: "fn rotl(y: i64) -> i64",
    documentation:
      "Rotate the bit pattern left by `y` (one `i64.rotl` instruction). The count is masked by the width (low 6 bits), so counts of 64 and up wrap — `rotl(x, 64)` is `x` — and a negative count rotates by its two's-complement residue. Never traps.",
  },
  {
    name: "rotr",
    signature: "fn rotr(y: i64) -> i64",
    documentation:
      "Rotate the bit pattern right by `y` (one `i64.rotr` instruction). The count is masked by the width (low 6 bits), so counts of 64 and up wrap — `rotr(x, 64)` is `x`. Never traps.",
  },
  {
    name: "clz",
    signature: "fn clz() -> i64",
    documentation:
      "Count leading zero bits (one `i64.clz` instruction); an all-zero receiver answers 64, `1i64.clz()` is 63. The answer is i64, the receiver's own width.",
  },
  {
    name: "ctz",
    signature: "fn ctz() -> i64",
    documentation:
      "Count trailing zero bits (one `i64.ctz` instruction); an all-zero receiver answers 64. The answer is i64, the receiver's own width.",
  },
  {
    name: "popcount",
    signature: "fn popcount() -> i64",
    documentation:
      "Count the set bits (one `i64.popcnt` instruction); an all-ones receiver answers 64. The answer is i64, the receiver's own width.",
  },
  {
    name: "byteswap",
    signature: "fn byteswap() -> i64",
    documentation:
      "Reverse the receiver's eight bytes (bit-exact permutation, never traps): `0x0001020304050607i64.byteswap()` is `0x0706050403020100`. No single wasm instruction exists, so the lowering expands a fixed rotate-and-mask pair.",
  },
];

/**
 * NOTE ON THE SIMD SURFACE (std/simd): the RAW V128 methods deliberately have
 * NO entry in RHO_BUILTIN_METHODS. That table's rendering law (rho doc
 * --builtins and the LSP completion tables) requires every method group to
 * hang off a RHO_BUILTIN_TYPES entry, and V128 is the raw mnemonic module's
 * assembler value (a 16-byte machine type like f64), not the presented
 * surface — so it does not belong in the table. The six lane-typed family
 * primitives (F32x4, I32x4, F64x2, I64x2, I16x8, I8x16) ARE language-level
 * builtin types and hold their entries above; their method groups join the
 * same table the way the other builtins' do as the typed surface's docs
 * grow. Until then the typed surface is documented in its homes:
 * std/simd's module documentation and the reference's SIMD section. The
 * checker's own resolution tables live in checker/surfaces.ts
 * (SIMD_V128_METHODS, SIMD_FAMILY_METHODS and friends) and are unaffected by
 * this file.
 */

/** The same checked arithmetic surface as `I64_METHODS`, on an i32 receiver. */
export const I32_METHODS: readonly BuiltinMethodSpec[] = [
  {
    name: "checked_add",
    signature: "fn checked_add(y: i32) -> Option[i32]",
    documentation:
      "`Some(a + y)` when the sum fits i32, None on overflow. The test is the branchless two's-complement trick: both operands' signs differ from the sum's sign, `(a^t) & (b^t) < 0`.",
  },
  {
    name: "checked_sub",
    signature: "fn checked_sub(y: i32) -> Option[i32]",
    documentation:
      "`Some(a - y)` when the difference fits i32, None on overflow — the same shape as checked_add with `(a^b) & (a^t) < 0`.",
  },
  {
    name: "checked_mul",
    signature: "fn checked_mul(y: i32) -> Option[i32]",
    documentation:
      "`Some(a * y)` when the product fits i32, None on overflow; `MIN * -1` is THE multiplication overflow. The exact product is compared against the i32 range in i64 — no division, no traps.",
  },
  {
    name: "checked_div",
    signature: "fn checked_div(y: i32) -> Option[i32]",
    documentation:
      "`Some(a / y)` unless the division is impossible: None for a zero divisor AND for `MIN / -1` — the one division the raw `/` traps on.",
  },
  {
    name: "checked_rem",
    signature: "fn checked_rem(y: i32) -> Option[i32]",
    documentation:
      "`Some(a % y)`; None ONLY for a zero divisor. `MIN % -1` is defined here as 0, exactly what wasm's rem_s and Rust's checked_rem answer.",
  },
  {
    name: "rotl",
    signature: "fn rotl(y: i32) -> i32",
    documentation:
      "Rotate the bit pattern left by `y` (one `i32.rotl` instruction). The count is masked by the width (low 5 bits), so counts of 32 and up wrap — `rotl(x, 32)` is `x` — and a negative count rotates by its two's-complement residue. Never traps.",
  },
  {
    name: "rotr",
    signature: "fn rotr(y: i32) -> i32",
    documentation:
      "Rotate the bit pattern right by `y` (one `i32.rotr` instruction). The count is masked by the width (low 5 bits), so counts of 32 and up wrap — `rotr(x, 32)` is `x`. Never traps.",
  },
  {
    name: "clz",
    signature: "fn clz() -> i32",
    documentation:
      "Count leading zero bits (one `i32.clz` instruction); an all-zero receiver answers 32, `1i32.clz()` is 31. The answer is i32, the receiver's own width.",
  },
  {
    name: "ctz",
    signature: "fn ctz() -> i32",
    documentation:
      "Count trailing zero bits (one `i32.ctz` instruction); an all-zero receiver answers 32. The answer is i32, the receiver's own width.",
  },
  {
    name: "popcount",
    signature: "fn popcount() -> i32",
    documentation:
      "Count the set bits (one `i32.popcnt` instruction); an all-ones receiver answers 32. The answer is i32, the receiver's own width.",
  },
  {
    name: "byteswap",
    signature: "fn byteswap() -> i32",
    documentation:
      "Reverse the receiver's four bytes (bit-exact permutation, never traps): `0x12345678i32.byteswap()` is `0x78563412`. No single wasm instruction exists, so the lowering expands a fixed rotate-and-mask pair.",
  },
];

export const RANGE_METHODS: readonly BuiltinMethodSpec[] = [
  {
    name: "step",
    signature: "fn step(n: i32) -> Range",
    documentation:
      "The same range with step `n`: the walk visits `start + k·n` (to the end for an exclusive span, through it when `n` divides an inclusive span). A negative `n` visits the positive twin's indices in descending order. A literal `0` or `i32`'s minimum refuses at compile time; a computed one raises the invariant trap at the walk.",
  },
  {
    name: "rev",
    signature: "fn rev() -> Range",
    documentation:
      "The reversed walk: `step(-1)` on a step-1 range, the reversal of whatever step the range carries otherwise; applying `rev()` twice answers the original walk.",
  },
  {
    name: "len",
    signature: "fn len() -> i32",
    documentation:
      "The visit count: `max(0, ceil((end - start) / step))` for a set exclusive span, `max(0, floor((end - start) / step) + 1)` for an inclusive one, and a reversed or negatively stepped range answers its positive twin's count. A computed unset endpoint or a count that does not fit `i32` raises the invariant trap.",
  },
  {
    name: "next",
    signature: "fn next() -> Option[i32]",
    documentation:
      "The iterator pull `for` lowers to: `Some(v)` while the walk continues, `None` when it ends. A range value allocates nothing — the cursor rides the value's own flags word. The pull writes through the receiver (the cursor advances), so it answers only a mutable place.",
  },
];

/** A builtin method with its documentation resolved (see `resolveMethodDocs`). */
export interface ResolvedBuiltinMethod {
  name: string;
  /** The signature as spelled over the receiver's own parameter names. */
  signature: string;
  /** The method's documentation: its own text, or the linked builtin's. */
  documentation: string;
}

/** One builtin type's method surface, ready for documentation rendering. */
export interface BuiltinTypeDoc {
  /** The receiver type as spelled in the language: `string`, `Array[T]`, `Map[K, V]`. */
  type: string;
  /** The type's own parameter names, in the order the signatures use them. */
  typeParams: readonly string[];
  /** The methods, in the table's order, each with its documentation resolved. */
  methods: readonly ResolvedBuiltinMethod[];
}

/**
 * One method spec's documentation text: the spec's own text when it carries
 * one, else the documentation of the `RHO_BUILTIN_FUNCTIONS` entry it links
 * to. Every method must resolve — a spec with neither its own text nor a
 * live `builtin` link is a table bug, and this loud failure keeps the
 * renderer from shipping a bare signature. Exported so the editor-side
 * consumers that read the raw tables (the LSP's hover, signature help and
 * completion) resolve through this one law instead of re-deriving it — the
 * linked entries (`charAt` -> `str_char_at`, `getOr` -> `map_get_or`) then
 * hover with exactly the text `rho doc --builtins` renders.
 */
export function resolveMethodDocumentation(spec: BuiltinMethodSpec): string {
  const documentation =
    spec.documentation ??
    (spec.builtin !== undefined
      ? (RHO_BUILTIN_FUNCTIONS.find((fn) => fn.name === spec.builtin) ??
          RHO_PRIMITIVE_FUNCTIONS.find((fn) => fn.name === spec.builtin)
        )?.documentation
      : undefined);
  if (documentation === undefined) {
    throw new Error(
      `builtin method '${spec.name}' (${spec.signature}) carries no documentation of its own and no live RHO_BUILTIN_FUNCTIONS link`,
    );
  }
  return documentation;
}

function resolveMethodDocs(spec: BuiltinMethodSpec): ResolvedBuiltinMethod {
  return { name: spec.name, signature: spec.signature, documentation: resolveMethodDocumentation(spec) };
}

/**
 * Every builtin type that carries methods, in a fixed display order — the
 * collection-like receivers first (string, Array, Bytes, Map, Set), then the
 * builtin enums (Option, Result), then the numeric ones (i32, i64, f32, f64).
 * Option's and Result's methods are the flat vocabulary the two-arm `match`
 * spelled (isSome/isNone/isOk/isErr, unwrapOr, okOr, map/mapErr/andThen); the
 * `Some(T)`/`None` and `Ok(T)`/`Err(E)` constructor spellings keep working
 * beside them. This aggregate is what `rho doc --builtins` and the website's
 * API reference render; the per-receiver tables above remain the LSP's
 * completion source.
 */
export const RHO_BUILTIN_METHODS: readonly BuiltinTypeDoc[] = [
  { type: "string", typeParams: [], methods: STRING_METHODS.map(resolveMethodDocs) },
  { type: "Array[T]", typeParams: ["T"], methods: ARRAY_METHODS.map(resolveMethodDocs) },
  { type: "Array[byte]", typeParams: [], methods: ARRAY_BYTE_METHODS.map(resolveMethodDocs) },
  { type: "[T; N]", typeParams: ["T"], methods: FIXARRAY_METHODS.map(resolveMethodDocs) },
  { type: "Slice[T]", typeParams: ["T"], methods: SLICE_METHODS.map(resolveMethodDocs) },
  { type: "Slice[byte]", typeParams: [], methods: SLICE_BYTE_METHODS.map(resolveMethodDocs) },
  { type: "Bytes", typeParams: [], methods: BYTES_METHODS.map(resolveMethodDocs) },
  { type: "Map[K, V]", typeParams: ["K", "V"], methods: MAP_METHODS.map(resolveMethodDocs) },
  { type: "Set[T]", typeParams: ["T"], methods: SET_METHODS.map(resolveMethodDocs) },
  { type: "Weak[T]", typeParams: ["T"], methods: WEAK_METHODS.map(resolveMethodDocs) },
  { type: "Option[T]", typeParams: ["T"], methods: OPTION_METHODS.map(resolveMethodDocs) },
  { type: "Result[T, E]", typeParams: ["T", "E"], methods: RESULT_METHODS.map(resolveMethodDocs) },
  { type: "Range", typeParams: [], methods: RANGE_METHODS.map(resolveMethodDocs) },
  { type: "i32", typeParams: [], methods: I32_METHODS.map(resolveMethodDocs) },
  { type: "i64", typeParams: [], methods: I64_METHODS.map(resolveMethodDocs) },
  { type: "f32", typeParams: [], methods: F32_METHODS.map(resolveMethodDocs) },
  { type: "f64", typeParams: [], methods: F64_METHODS.map(resolveMethodDocs) },
];

/**
 * The method surface of one builtin type (matched on the spelled receiver,
 * `Array[T]` and so on), or undefined when the type carries none.
 * `RHO_BUILTIN_METHODS` is the doc renderer's array; the per-receiver tables
 * above remain the LSP's completion source, keyed by receiver kind.
 */
export function builtinMethodsOf(type: string): BuiltinTypeDoc | undefined {
  return RHO_BUILTIN_METHODS.find((surface) => surface.type === type);
}

// -------------------------------------------------------------------------
// The `Type.new()` constructor sugar
// -------------------------------------------------------------------------

/**
 * One static-call form on a builtin type name: the constructor sugar
 * (`Type.new()`) and the primitive types' static functions
 * (`f64.fromBits(b)`, `string.fromBytes(b)`, …). The collection forms are
 * the language's only constructor spellings — the legacy bare aliases
 * (`array_new()` and friends) left the language, so a typed `Type.` offers
 * these forms everywhere.
 */
export interface BuiltinConstructorSpec {
  /** The type name the sugar is written on (`Map.new` — `Map`). */
  type: string;
  /**
   * The builtin primitive the sugar resolves to, for the shared
   * documentation. Undefined only for a form whose lowering has no user
   * surface of its own — the collection constructors and the two-argument
   * fill/tabulate forms — those carry `builtinDetail` and `documentation`
   * inline.
   */
  builtin?: string;
  /** What the picker lists (`new()`, `new(capacity)` — the arity is visible). */
  label: string;
  /** The signature line hover and completions show: `Map.new() -> Map[K, V]`. */
  detail: string;
  /** The snippet inserted after the typed `Type.` — the `new(...)` part. */
  snippet: string;
  /**
   * Inline signature line for a form with no bare builtin link (`builtin`
   * undefined): hover shows this where the linked bare's `detail` would go.
   */
  builtinDetail?: string;
  /** Inline documentation for a form with no bare builtin link. */
  documentation?: string;
}

/**
 * One constructor-sugar form with its documentation resolved (the linked
 * builtin's, or the spec's own inline text), ready for completion and hover.
 */
export interface ResolvedBuiltinConstructor {
  type: string;
  label: string;
  detail: string;
  snippet: string;
  /** The signature line hover and completions show (`fn Map.new[K, V]() -> Map[K, V]`). */
  builtinDetail: string;
  /** The form's documentation text. */
  documentation: string;
}

/**
 * Every constructor-sugar form of the current language, in rank order (the
 * zero-arity forms first, `Bytes`' two arity forms as separate items so a
 * picker ranks them by shape). Kept in step with the checker's
 * `tryCheckConstructorSugar` — the arities the table spells are exactly the
 * ones the checker accepts; the lsp tests pin both directions against the
 * real checker.
 */
const CONSTRUCTOR_SPECS: readonly BuiltinConstructorSpec[] = [
  {
    type: "Array",
    label: "new()",
    detail: "Array.new() -> Array[T]",
    snippet: "new()$0",
    builtinDetail: "fn Array.new[T]() -> Array[T]",
    documentation: "Create an empty array; the element type is inferred from use.",
  },
  {
    // The two arity forms are separate items so the picker ranks them by
    // shape, exactly like the Bytes pair below: the one-arg form is the
    // preallocating constructor — a fresh, EMPTY array whose buffer is sized
    // for `capacity` appends before the next growth.
    type: "Array",
    label: "new(capacity)",
    detail: "Array.new(capacity: i32) -> Array[T] — preallocates room for capacity appends (the array starts empty)",
    snippet: "new(${1:capacity})$0",
    builtinDetail: "fn Array.new[T](capacity: i32) -> Array[T]",
    documentation:
      "Create an empty array whose buffer is sized for `capacity` appends before the next growth — a capacity HINT, not a length; the array starts empty and small or negative values clamp to the plain form's starter buffer.",
  },
  {
    // The two-argument constructor: `fill` may be a value (evaluated ONCE;
    // every slot holds it — value-semantic or immutable types only, a
    // mutable reference refuses with this form's closure spelling as the
    // fix) or a `fn(i) => …` closure / fn value (the tabulate overload,
    // called per index, a fresh slot each). The first parameter is the
    // LENGTH here, where the one-arg form's is the capacity hint.
    type: "Array",
    label: "new(count, fill)",
    detail:
      "Array.new(count: i32, fill: T or fn(i32) -> T) -> Array[T] — a length-count array whose every slot holds fill (a value evaluated once, or a fn called per index for fresh slots)",
    snippet: "new(${1:count}, ${2:fill})$0",
    builtinDetail: "fn Array.new(count: i32, fill) -> Array[T]",
    documentation:
      "Builds an Array[T] of exactly count elements in one allocation. With a value-semantic fill (scalars, byte, char, bool, string, tuples, enums) every slot holds THAT value, evaluated once — a mutable reference type (struct, Array, Map, Set, Bytes, dyn) is refused because every slot would alias one object. With a fn(i32) -> T (a 'fn(i) => …' closure or a fn value) the function is called once per index 0..count, so each slot is a fresh value. A negative count traps (a length is data, not a hint — only the one-argument capacity form clamps); a zero count is empty.",
  },
  {
    type: "Map",
    label: "new()",
    detail: "Map.new() -> Map[K, V]",
    snippet: "new()$0",
    builtinDetail: "fn Map.new[K, V]() -> Map[K, V]",
    documentation: "Create an empty map; key and value types are inferred from use.",
  },
  {
    // The one-arg form passes a capacity HINT: the hash table pre-sizes
    // before its first growth; behavior with fewer or more entries is the
    // plain form's own.
    type: "Map",
    label: "new(capacity)",
    detail: "Map.new(capacity: i32) -> Map[K, V] — pre-sizes the table for the entries to come (a hint, not a length)",
    snippet: "new(${1:capacity})$0",
    builtinDetail: "fn Map.new[K, V](capacity: i32) -> Map[K, V]",
    documentation:
      "Create an empty map whose table pre-sizes for the entries to come — a hint, not a length; the growth and lookup laws are the plain form's own.",
  },
  {
    type: "Set",
    label: "new()",
    detail: "Set.new() -> Set[T]",
    snippet: "new()$0",
    builtinDetail: "fn Set.new[T]() -> Set[T]",
    documentation: "Create an empty set; the element type is inferred from use.",
  },
  {
    type: "Set",
    label: "new(capacity)",
    detail: "Set.new(capacity: i32) -> Set[T] — pre-sizes the table for the elements to come (a hint, not a length)",
    snippet: "new(${1:capacity})$0",
    builtinDetail: "fn Set.new[T](capacity: i32) -> Set[T]",
    documentation:
      "Create an empty set whose table pre-sizes for the elements to come — a hint, not a length; the growth and dedup laws are the plain form's own.",
  },
  {
    // The weak-reference constructor: the user surface of the weak_new
    // primitive. The element type follows the argument — there is no
    // type-argument list to pin it.
    type: "Weak",
    builtin: "weak_new",
    label: "new(value)",
    detail: "Weak.new(value: T) -> Weak[T] — a non-owning observer of a heap value",
    snippet: "new(${1:value})$0",
  },
  {
    // The float bit-reinterpretation statics: the user surface of the
    // f64_from_bits / f32_from_bits primitives. No numeric conversion
    // happens, so `f64.fromBits(x.toBits())` is bit-for-bit `x`.
    type: "f64",
    builtin: "f64_from_bits",
    label: "fromBits(b)",
    detail: "f64.fromBits(b: i64) -> f64 — reinterpret an i64's bits as an f64, no conversion",
    snippet: "fromBits(${1:b})$0",
  },
  {
    type: "f32",
    builtin: "f32_from_bits",
    label: "fromBits(b)",
    detail: "f32.fromBits(b: i32) -> f32 — reinterpret an i32's bits as an f32, no conversion",
    snippet: "fromBits(${1:b})$0",
  },
  {
    // The string namespace's conversions. fromBytes validates UTF-8 and
    // answers an Option; fromBytesLossy replaces every ill-formed byte run
    // with U+FFFD; intoBytes moves the text's bytes into a fresh buffer.
    type: "string",
    builtin: "str_from_bytes",
    label: "fromBytes(b)",
    detail: "string.fromBytes(b: Bytes) -> Option[string] — decode UTF-8, None when ill-formed",
    snippet: "fromBytes(${1:b})$0",
  },
  {
    type: "string",
    builtin: "str_from_bytes_lossy",
    label: "fromBytesLossy(b)",
    detail: "string.fromBytesLossy(b: Bytes) -> string — decode UTF-8 with U+FFFD replacement",
    snippet: "fromBytesLossy(${1:b})$0",
  },
  {
    type: "string",
    builtin: "str_into_bytes",
    label: "intoBytes(s)",
    detail: "string.intoBytes(s: string) -> Bytes — move the text's UTF-8 bytes into a fresh buffer",
    snippet: "intoBytes(${1:s})$0",
  },
  {
    type: "Bytes",
    label: "new()",
    detail: "Bytes.new() -> Bytes",
    snippet: "new()$0",
    builtinDetail: "fn Bytes.new() -> Bytes",
    documentation: "Create an empty, growable byte buffer.",
  },
  {
    // The two arity forms are separate items so the picker ranks them by
    // shape instead of hiding one behind a choice placeholder; both match a
    // typed `new`, and the labels keep the arity visible before picking.
    type: "Bytes",
    label: "new(capacity)",
    detail: "Bytes.new(capacity: i32) -> Bytes — preallocates room for capacity appends",
    snippet: "new(${1:capacity})$0",
    builtinDetail: "fn Bytes.new(capacity: i32) -> Bytes",
    documentation:
      "Create an empty byte buffer whose allocation is sized for `capacity` appends before the next growth — a hint, not a length; small or negative values clamp to the plain form's starter buffer.",
  },
  {
    // The two-argument constructor: a length-`count` buffer whose every byte
    // is `fill` (one `memory.fill` over the exact allocation). The same law
    // as `Array.new(count, fill)` at a byte's width — and the count is the
    // LENGTH here, where the one-arg form's is the capacity hint.
    type: "Bytes",
    label: "new(count, fill)",
    detail: "Bytes.new(count: i32, fill: byte) -> Bytes — a length-count buffer whose every byte is fill",
    snippet: "new(${1:count}, ${2:fill})$0",
    builtinDetail: "fn Bytes.new(count: i32, fill: byte) -> Bytes",
    documentation:
      "Builds a Bytes of exactly count bytes, every one painted with fill (a byte, 0..255), in one allocation. A negative count traps (a length is data, not a hint — only the one-argument capacity form clamps); a zero count is empty.",
  },
];

/**
 * The documentation of a constructor spec: the linked builtin's signature
 * and text, or the spec's own inline pair. Every spec must resolve — a spec
 * whose `builtin` link is dead is a table bug, and this loud failure keeps
 * the editor from shipping a dead signature.
 */
function resolveConstructorDocs(spec: BuiltinConstructorSpec): ResolvedBuiltinConstructor {
  if (spec.builtin === undefined) {
    // A form with no bare spelling carries its own documentation inline; a
    // spec that names neither a link nor inline text is a table bug.
    if (spec.builtinDetail === undefined || spec.documentation === undefined) {
      throw new Error(
        `constructor sugar '${spec.type}.${spec.label}' names no bare builtin and no inline documentation`,
      );
    }
    return {
      type: spec.type,
      label: spec.label,
      detail: spec.detail,
      snippet: spec.snippet,
      builtinDetail: spec.builtinDetail,
      documentation: spec.documentation,
    };
  }
  const bare = RHO_BUILTIN_FUNCTIONS.find((fn) => fn.name === spec.builtin) ??
    RHO_PRIMITIVE_FUNCTIONS.find((fn) => fn.name === spec.builtin);
  if (bare === undefined) {
    throw new Error(
      `constructor sugar '${spec.type}.${spec.label}' links to '${spec.builtin}', which is neither a RHO_BUILTIN_FUNCTIONS nor a RHO_PRIMITIVE_FUNCTIONS entry`,
    );
  }
  return {
    type: spec.type,
    label: spec.label,
    detail: spec.detail,
    snippet: spec.snippet,
    builtinDetail: bare.detail,
    documentation: bare.documentation,
  };
}

/**
 * The constructor-sugar surface, each form's documentation resolved. A dead
 * `builtin` link throws here, at import time, the way `resolveMethodDocs`
 * does for the method tables.
 */
export const RHO_BUILTIN_CONSTRUCTORS: readonly ResolvedBuiltinConstructor[] =
  CONSTRUCTOR_SPECS.map(resolveConstructorDocs);

/** The constructor-sugar forms of the builtin type called `name`, in rank order. */
export function builtinConstructorsOf(name: string): ResolvedBuiltinConstructor[] {
  return RHO_BUILTIN_CONSTRUCTORS.filter((spec) => spec.type === name);
}

/** Whether the builtin type called `name` carries constructor sugar at all. */
export function hasConstructorSugar(name: string): boolean {
  return RHO_BUILTIN_CONSTRUCTORS.some((spec) => spec.type === name);
}

/**
 * The predefined traits: the `trait` declarations the checker provides
 * without a user declaration — the operator contracts (`Add`, `Eq`, `Cmp`,
 * ...) and `Show`, the one printing contract `println` and `${...}`
 * dispatch through. Each entry carries the trait's methods exactly as the
 * checker declares them, so `rho doc --builtins` and the editors render the
 * impl surface from the same table (the checker's own declaration list is
 * the truth this table mirrors; the lsp suite pins both directions).
 */
interface BuiltinTraitInfo {
  name: string;
  detail: string;
  documentation: string;
  /** The impl surface: `fn name(params) -> ret` per trait method. */
  methods: { name: string; signature: string; documentation: string }[];
}

export const RHO_BUILTIN_TRAITS: readonly BuiltinTraitInfo[] = [
  {
    name: "Show",
    detail: "trait Show { fn show(self) -> string; }",
    documentation:
      "The one printing contract: `println`/`print`/`eprint`/`eprintln` and the `${...}` interpolation render any non-scalar value through it. Implement it to control how a type prints; types without an impl print through the compiler-provided default printer, synthesized when the program first needs it — a struct or enum in source shape (`P { x: 1, y: 2 }`, `Fork(Tip, 20, Tip)`), tuples (`(3, \"wasm\")`), containers (`[1, 2, 3]`, `{\"rho\": 4}` in loop order), `Bytes` as `0x`-prefixed hex, and `Option`/`Result` as `Some(..)`/`Ok(..)`/`Err(..)`. Two rendering laws: a string printed directly is raw, while a string nested inside a composite prints quoted with the lexer's escapes (`[\"a\", \"b\"]` is unambiguous); a `Map` or `Set` prints in its loop order. A user impl always replaces the default.",
    methods: [
      {
        name: "show",
        signature: "fn show(self) -> string",
        documentation: "The type's text rendering; `println(v)` and `\${v}` hand the string straight to the output.",
      },
    ],
  },
];
