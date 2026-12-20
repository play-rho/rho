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
      "Fixed-size inline array `[T; N]` — exactly N elements stored without a heap object (no allocation, no RC); indexes must be compile-time integer literals in 0..N-1 (E0215) and `for v in arr` iterates the elements in order. Two fixed arrays of the same type compare equal with `==` member-wise when the element type itself supports equality (the Array[T] equality law).",
  },
  {
    name: "Slice",
    category: "builtin",
    detail: "builtin type",
    documentation:
      "Borrowing view `Slice[T]` over an Array[T] or Bytes region — three scalar words (owner, start, len), no allocation; built by slicing `xs[start..end]`, element access `s[i]` traps out of range, `for v in s` iterates the window. A view never outlives the owner binding it borrows (E0216).",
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
      "Mutable or immutable byte buffer. Two buffers compare equal with `==` exactly when their lengths match and every byte pair matches — bytewise, the hash tables' own key comparator. The ordering operators (`<`, `<=`, `>`, `>=`) carry the same law as a total order: lexicographic by unsigned byte, the first differing byte deciding and a prefix tie ordering the shorter buffer first — the standard byte-string order. A mixed-type operand refuses at compile time; Array and tuple ordering does not exist.",
  },
  {
    name: "Weak",
    category: "builtin",
    detail: "builtin type",
    documentation: "Non-owning weak reference `Weak[T]` for breaking reference cycles.",
  },
];

/** A built-in function the checker resolves without a user declaration. */
export interface BuiltinFunctionInfo {
  name: string;
  /** Full signature as written in rho, with type parameters where inferred. */
  detail: string;
  documentation: string;
  /**
   * Set when the spelling is deprecated: the `Type.new()` constructor
   * spelling that replaces it (`Array.new()` for `array_new`). The bare
   * alias still compiles, but every call warns — W0202, the checker's
   * deprecation lint — so documentation shows the modern spelling first.
   */
  deprecated?: string;
}

/**
 * The user-visible built-in functions of the language, kept in step with the
 * checker's builtin list: the `print` family, the stdin reader and the
 * checking trio (`assert`, `debug_assert`, `unreachable`). These are the
 * names every program may write, and the only function names
 * `rho doc --builtins` lists — the snake_case runtime primitives live in
 * `RHO_PRIMITIVE_FUNCTIONS` below: they resolve only inside the standard
 * library's own files, and their user surface is the camelCase methods,
 * statics and constructor sugar documented under the types.
 */
export const RHO_BUILTIN_FUNCTIONS: readonly BuiltinFunctionInfo[] = [
  {
    name: "print",
    detail: "fn print(value) -> unit",
    documentation: "Print a value to stdout without a trailing newline.",
  },
  {
    name: "println",
    detail: "fn println(value) -> unit",
    documentation: "Print a value to stdout followed by a newline.",
  },
  {
    name: "eprint",
    detail: "fn eprint(value) -> unit",
    documentation: "Print a value to stderr without a trailing newline.",
  },
  {
    name: "eprintln",
    detail: "fn eprintln(value) -> unit",
    documentation: "Print a value to stderr followed by a newline.",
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
];

/**
 * The runtime primitives behind the user surface: the snake_case functions
 * the emitter's vocabulary is written in. The std-only law hides them from
 * user code — the checker resolves these names only inside the files the
 * project loader resolved under the `std` dependency (see the checker's
 * STD_ONLY_PRIMITIVES) — and every entry's documentation names the
 * camelCase twin that replaces it for user code: the constructor sugar
 * (`Array.new()`), the method or static spelling (`s.len()`,
 * `f64.fromBits(b)`, `Weak.new(v)`, `w.upgrade()`), or the qualified
 * namespace form (`string.fromBytes(b)`). Documented in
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
    name: "array_new",
    detail: "fn array_new[T]() -> Array[T]",
    documentation: "Create an empty array; the element type is inferred from use.",
    deprecated: "Array.new()",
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
    name: "bytes_new",
    detail: "fn bytes_new() -> Bytes",
    documentation: "Create an empty, growable byte buffer.",
    deprecated: "Bytes.new()",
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
    name: "map_new",
    detail: "fn map_new[K, V]() -> Map[K, V]",
    documentation: "Create an empty map; key and value types are inferred from use.",
    deprecated: "Map.new()",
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
      "Return the value stored at `key` when present, `fallback` when it is not — the hand-rolled `m.get(k).unwrapOr(fb)` shape in one call. The fallback is checked against V, so a mismatch is a type error at the argument, and it is an ordinary argument: always evaluated, on a hit included (rho has no lazy arguments). The map keeps its value — the lookup is get's own. User surface: `m.getOr(k, d)`.",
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
    name: "set_new",
    detail: "fn set_new[T]() -> Set[T]",
    documentation: "Create an empty set; the element type is inferred from use.",
    deprecated: "Set.new()",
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

/** The primitive entry called `name`, from the std-only runtime registry. */
export function primitiveFunctionNamed(name: string): BuiltinFunctionInfo | undefined {
  return RHO_PRIMITIVE_FUNCTIONS.find((fn) => fn.name === name);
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
  { name: "chars", signature: "fn chars() -> Array[char]", builtin: "str_chars" },
  { name: "charAt", signature: "fn charAt(index: i32) -> Option[char]", builtin: "str_char_at" },
  { name: "charsCount", signature: "fn charsCount() -> i32", builtin: "str_chars_count" },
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
];

export const MAP_METHODS: readonly BuiltinMethodSpec[] = [
  { name: "set", signature: "fn set(key: K, value: V) -> unit", builtin: "map_set" },
  { name: "get", signature: "fn get(key: K) -> Option[V]", builtin: "map_get" },
  { name: "getOr", signature: "fn getOr(key: K, fallback: V) -> V", builtin: "map_get_or" },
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
  {
    name: "udiv",
    signature: "fn udiv(y: i64) -> i64",
    documentation:
      "Divide reading BOTH operands as unsigned bit patterns (a negative i64 behaves as 2^64 + x). Traps ONLY on a zero divisor — with the same file:line:col trap record `/` fills; the signed `MIN / -1` corner does not exist unsigned.",
  },
  {
    name: "urem",
    signature: "fn urem(y: i64) -> i64",
    documentation:
      "Remainder reading BOTH operands as unsigned bit patterns. Traps ONLY on a zero divisor, exactly like udiv.",
  },
  {
    name: "shr_u",
    signature: "fn shr_u(y: i64) -> i64",
    documentation:
      "Shift the bit pattern right, zeros in (one `i64.shr_u` instruction) — the unsigned view `>>` gives only on `byte`. Counts wrap by the width like the rotates (wasm masks the count): `shr_u(x, 64)` is `x` and `shr_u(x, 65)` is `shr_u(x, 1)`; a negative receiver shifts as its unsigned bit pattern.",
  },
  {
    name: "ult",
    signature: "fn ult(y: i64) -> bool",
    documentation:
      "True when the receiver is SMALLER reading BOTH operands as unsigned bit patterns (one `i64.lt_u` instruction) — `(0 - 1i64).ult(0i64)` is false, where the signed `<` says -1 < 0. Length words, hash keys and bit patterns order through this, never through the signed operators.",
  },
  {
    name: "ule",
    signature: "fn ule(y: i64) -> bool",
    documentation:
      "Unsigned `<=` over the bit patterns (one `i64.le_u` instruction), exactly like ult with ties answering true.",
  },
  {
    name: "ugt",
    signature: "fn ugt(y: i64) -> bool",
    documentation:
      "Unsigned `>` over the bit patterns (one `i64.gt_u` instruction) — `(0 - 1i64).ugt(0i64)` is true: 2^64 - 1 is greater than 0.",
  },
  {
    name: "uge",
    signature: "fn uge(y: i64) -> bool",
    documentation:
      "Unsigned `>=` over the bit patterns (one `i64.ge_u` instruction), exactly like ugt with ties answering true.",
  },
  {
    name: "ucmp",
    signature: "fn ucmp(y: i64) -> i32",
    documentation:
      "Three-way compare in unsigned order: -1 when the receiver is smaller as a bit pattern, 0 when equal, 1 when larger — the same sign convention the `Cmp` trait's `cmp` returns, so `a.ucmp(b) < 0` reads like the user-type spelling. The lowering is the branchless `ugt - ult` (three instructions, no branches, no traps).",
  },
];

/**
 * NOTE ON THE SIMD SURFACE (std/simd): the V128 methods deliberately have NO
 * entry in RHO_BUILTIN_METHODS. That table's rendering law (rho doc --builtins
 * and the LSP completion tables) requires every method group to hang off a
 * RHO_BUILTIN_TYPES entry, and the primitive-type table is pinned 1:1 to the
 * spec's builtin-type list by the LSP suite — V128 is a raw machine type (a
 * 16-byte value like f64), not a language-level builtin with its own literal
 * syntax, so it does not belong in that table. Until the pin grows a V128
 * entry deliberately, the SIMD surface is documented in its two homes:
 * std/simd.rho's module documentation and spec/overview.md's SIMD
 * subsection. The checker's own resolution tables live in checker.ts
 * (SIMD_METHOD_NAMES and friends) and are unaffected by this file.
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
  {
    name: "udiv",
    signature: "fn udiv(y: i32) -> i32",
    documentation:
      "Divide reading BOTH operands as unsigned bit patterns (a negative i32 behaves as 2^32 + x). Traps ONLY on a zero divisor — with the same file:line:col trap record `/` fills; the signed `MIN / -1` corner does not exist unsigned.",
  },
  {
    name: "urem",
    signature: "fn urem(y: i32) -> i32",
    documentation:
      "Remainder reading BOTH operands as unsigned bit patterns. Traps ONLY on a zero divisor, exactly like udiv.",
  },
  {
    name: "shr_u",
    signature: "fn shr_u(y: i32) -> i32",
    documentation:
      "Shift the bit pattern right, zeros in (one `i32.shr_u` instruction) — the unsigned view `>>` gives only on `byte`. Counts wrap by the width like the rotates (wasm masks the count): `shr_u(x, 32)` is `x` and `shr_u(x, 33)` is `shr_u(x, 1)`; a negative receiver shifts as its unsigned bit pattern.",
  },
  {
    name: "ult",
    signature: "fn ult(y: i32) -> bool",
    documentation:
      "True when the receiver is SMALLER reading BOTH operands as unsigned bit patterns (one `i32.lt_u` instruction) — `(0 - 1).ult(0)` is false, where the signed `<` says -1 < 0. Sort keys, CRCs and hash words order through this, never through the signed operators.",
  },
  {
    name: "ule",
    signature: "fn ule(y: i32) -> bool",
    documentation:
      "Unsigned `<=` over the bit patterns (one `i32.le_u` instruction), exactly like ult with ties answering true.",
  },
  {
    name: "ugt",
    signature: "fn ugt(y: i32) -> bool",
    documentation:
      "Unsigned `>` over the bit patterns (one `i32.gt_u` instruction) — `(0 - 1).ugt(0)` is true: 4294967295 is greater than 0.",
  },
  {
    name: "uge",
    signature: "fn uge(y: i32) -> bool",
    documentation:
      "Unsigned `>=` over the bit patterns (one `i32.ge_u` instruction), exactly like ugt with ties answering true.",
  },
  {
    name: "ucmp",
    signature: "fn ucmp(y: i32) -> i32",
    documentation:
      "Three-way compare in unsigned order: -1 when the receiver is smaller as a bit pattern, 0 when equal, 1 when larger — the same sign convention the `Cmp` trait's `cmp` returns, so `a.ucmp(b) < 0` reads like the user-type spelling. The lowering is the branchless `ugt - ult` (three instructions, no branches, no traps).",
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
 * spelled (isSome/isNone/isOk/isErr, unwrapOr, map/mapErr/andThen); the
 * `Some(T)`/`None` and `Ok(T)`/`Err(E)` constructor spellings keep working
 * beside them. This aggregate is what `rho doc --builtins` and the website's
 * API reference render; the per-receiver tables above remain the LSP's
 * completion source.
 */
export const RHO_BUILTIN_METHODS: readonly BuiltinTypeDoc[] = [
  { type: "string", typeParams: [], methods: STRING_METHODS.map(resolveMethodDocs) },
  { type: "Array[T]", typeParams: ["T"], methods: ARRAY_METHODS.map(resolveMethodDocs) },
  { type: "[T; N]", typeParams: ["T"], methods: FIXARRAY_METHODS.map(resolveMethodDocs) },
  { type: "Slice[T]", typeParams: ["T"], methods: SLICE_METHODS.map(resolveMethodDocs) },
  { type: "Bytes", typeParams: [], methods: BYTES_METHODS.map(resolveMethodDocs) },
  { type: "Map[K, V]", typeParams: ["K", "V"], methods: MAP_METHODS.map(resolveMethodDocs) },
  { type: "Set[T]", typeParams: ["T"], methods: SET_METHODS.map(resolveMethodDocs) },
  { type: "Weak[T]", typeParams: ["T"], methods: WEAK_METHODS.map(resolveMethodDocs) },
  { type: "Option[T]", typeParams: ["T"], methods: OPTION_METHODS.map(resolveMethodDocs) },
  { type: "Result[T, E]", typeParams: ["T", "E"], methods: RESULT_METHODS.map(resolveMethodDocs) },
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
 * (`f64.fromBits(b)`, `string.fromBytes(b)`, …). Each resolves to the same
 * builtin the bare spelling (`array_new()`, …) names; since the std-only
 * law those bare names resolve only inside the standard library's own
 * files, so outside std these are the only completions a typed `Type.`
 * offers.
 */
export interface BuiltinConstructorSpec {
  /** The type name the sugar is written on (`Map.new` — `Map`). */
  type: string;
  /**
   * The bare builtin the sugar resolves to, for the shared documentation.
   * Undefined only for a form with no bare spelling of its own (the
   * two-argument fill/tabulate constructors) — those carry `builtinDetail`
   * and `documentation` inline.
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
 * builtin's), ready for completion and hover.
 */
export interface ResolvedBuiltinConstructor {
  type: string;
  label: string;
  detail: string;
  snippet: string;
  /** The linked bare builtin's signature line (`fn map_new[K, V]() -> Map[K, V]`). */
  builtinDetail: string;
  /** The linked bare builtin's documentation. */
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
    builtin: "array_new",
    label: "new()",
    detail: "Array.new() -> Array[T]",
    snippet: "new()$0",
  },
  {
    // The two arity forms are separate items so the picker ranks them by
    // shape, exactly like the Bytes pair below: the one-arg form is the
    // preallocating constructor — a fresh, EMPTY array whose buffer is sized
    // for `capacity` appends before the next growth.
    type: "Array",
    builtin: "array_new",
    label: "new(capacity)",
    detail: "Array.new(capacity: i32) -> Array[T] — preallocates room for capacity appends (the array starts empty)",
    snippet: "new(${1:capacity})$0",
  },
  {
    // The two-argument constructor: `fill` may be a value (evaluated ONCE;
    // every slot holds it — value-semantic or immutable types only, a
    // mutable reference refuses with this form's closure spelling as the
    // fix) or a `fn(i) => …` closure / fn value (the tabulate overload,
    // called per index, a fresh slot each). No bare spelling exists — the
    // documentation rides inline. The first parameter is the LENGTH here,
    // where the one-arg form's is the capacity hint.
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
    builtin: "map_new",
    label: "new()",
    detail: "Map.new() -> Map[K, V]",
    snippet: "new()$0",
  },
  {
    // The one-arg form passes a capacity HINT: the hash table pre-sizes
    // before its first growth; behavior with fewer or more entries is the
    // plain form's own.
    type: "Map",
    builtin: "map_new",
    label: "new(capacity)",
    detail: "Map.new(capacity: i32) -> Map[K, V] — pre-sizes the table for the entries to come (a hint, not a length)",
    snippet: "new(${1:capacity})$0",
  },
  {
    type: "Set",
    builtin: "set_new",
    label: "new()",
    detail: "Set.new() -> Set[T]",
    snippet: "new()$0",
  },
  {
    type: "Set",
    builtin: "set_new",
    label: "new(capacity)",
    detail: "Set.new(capacity: i32) -> Set[T] — pre-sizes the table for the elements to come (a hint, not a length)",
    snippet: "new(${1:capacity})$0",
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
    builtin: "bytes_new",
    label: "new()",
    detail: "Bytes.new() -> Bytes",
    snippet: "new()$0",
  },
  {
    // The two arity forms are separate items so the picker ranks them by
    // shape instead of hiding one behind a choice placeholder; both match a
    // typed `new`, and the labels keep the arity visible before picking.
    type: "Bytes",
    builtin: "bytes_new",
    label: "new(capacity)",
    detail: "Bytes.new(capacity: i32) -> Bytes — preallocates room for capacity appends",
    snippet: "new(${1:capacity})$0",
  },
  {
    // The two-argument constructor: a length-`count` buffer whose every byte
    // is `fill` (one `memory.fill` over the exact allocation). The same law
    // as `Array.new(count, fill)` at a byte's width — and the count is the
    // LENGTH here, where the one-arg form's is the capacity hint. No bare
    // spelling exists; the documentation rides inline.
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
 * The documentation of a constructor spec: the linked bare builtin's
 * signature and text. Every spec must resolve — a spec whose `builtin` link
 * is dead is a table bug, and this loud failure keeps the editor from
 * shipping a bare signature.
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
export interface BuiltinTraitInfo {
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
