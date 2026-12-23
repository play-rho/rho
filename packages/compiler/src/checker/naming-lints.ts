// Naming and cycle lint tables (W0201/W0206) with their suggestion helpers — moved verbatim from checker.ts.

import { KEYWORDS } from "../lexer.js";

/**
 * The naming lint (W0201), the checker's voice for spec/style.md's naming
 * laws. Naming is convention in 0.1.x, so every answer here is a WARNING,
 * never an error, and each declaration is reported once (keyed by its name
 * span, so a generic function's body — checked once per monomorphized
 * instance — still warns each binding a single time):
 * - a function, method, parameter or local binding carrying an underscore
 *   anywhere in its name (`text_sub`), except `self` and the discard
 *   wildcard `_` (the language writes both) and the bare runtime primitives
 *   (a std file shadowing `str_len` keeps the alias's spelling);
 * - a struct, enum or trait name that is not PascalCase with acronyms
 *   capitalized once (`CSVParser` warns, `CsvParser` does not);
 * - an enum member that is not PascalCase.
 * Not checked here: file and module names (the project driver owns module
 * names under E0210), and `extern` names (they mirror the host ABI's own
 * spellings, WASI's included). Test files lint like any other file.
 */
export const NAMING_LINT_CODE = "W0201";

/**
 * The std-only law: the snake_case runtime primitives and the user surface
 * that replaces each. `str_len`, `str_from_bytes`, `weak_new`,
 * `f64_from_bits` and their kin are the emitter's own vocabulary — the
 * runtime layer's function names, not the language's — so the checker
 * resolves them only inside the files the project loader resolved under the
 * `std` dependency (see `stdRanges`). Everywhere else the name is undefined
 * (E0205) with the camelCase spelling named, because every primitive has a
 * user-surface twin: the constructor sugar (`Array.new()`), the method or
 * static spelling (`s.len()`, `f64.fromBits(b)`, `Weak.new(v)`), or the
 * qualified namespace form (`string.fromBytes(b)`). The eight visible
 * builtins (`print`, `println`, `eprint`, `eprintln`, `readLine`, `assert`,
 * `debug_assert`, `unreachable`) are the language's own I/O and checking
 * vocabulary and stay resolvable everywhere — they are camelCase or law
 * words, never snake_case. The runtime primitives themselves are documented
 * in spec/internals/primitives.md, never in the user-facing builtin pages.
 */
export const STD_ONLY_PRIMITIVES: ReadonlyMap<string, string> = new Map([
  ["str_len", "s.len()"],
  ["str_chars", "s.chars()"],
  ["str_char_at", "s.charAt(i)"],
  ["str_chars_count", "s.charsCount()"],
  ["str_from_bytes", "string.fromBytes(b)"],
  ["str_from_bytes_lossy", "string.fromBytesLossy(b)"],
  ["str_into_bytes", "string.intoBytes(s)"],
  ["array_push", "a.push(v)"],
  ["array_pop", "a.pop()"],
  ["array_get", "a.get(i)"],
  ["array_set", "a.set(i, v)"],
  ["array_len", "a.len()"],
  ["bytes_push", "b.push(v)"],
  ["bytes_get", "b.get(i)"],
  ["bytes_set", "b.set(i, v)"],
  ["bytes_len", "b.len()"],
  ["map_set", "m.set(k, v)"],
  ["map_get", "m.get(k)"],
  ["map_get_or", "m.getOr(k, d)"],
  ["map_has", "m.has(k)"],
  ["map_len", "m.len()"],
  ["map_remove", "m.remove(k)"],
  ["map_keys", "m.keys()"],
  ["map_values", "m.values()"],
  ["set_add", "s.add(v)"],
  ["set_has", "s.has(v)"],
  ["set_len", "s.len()"],
  ["set_remove", "s.remove(v)"],
  ["weak_new", "Weak.new(v)"],
  ["weak_upgrade", "w.upgrade()"],
  ["f64_from_bits", "f64.fromBits(b)"],
  ["f32_from_bits", "f32.fromBits(b)"],
  // The threads tier's atomic primitives (std/atomic is their only home):
  // raw addresses into the shared region, one wasm atomic instruction each.
  ["atomic_region_base", "atomic.regionBase()"],
  ["atomic_load_i8", "atomic.loadI8(a)"],
  ["atomic_load_i16", "atomic.loadI16(a)"],
  ["atomic_load_i32", "atomic.loadI32(a)"],
  ["atomic_store_i8", "atomic.storeI8(a, v)"],
  ["atomic_store_i16", "atomic.storeI16(a, v)"],
  ["atomic_store_i32", "atomic.storeI32(a, v)"],
  ["atomic_add_i32", "atomic.addI32(a, v)"],
  ["atomic_sub_i32", "atomic.subI32(a, v)"],
  ["atomic_and_i32", "atomic.andI32(a, v)"],
  ["atomic_or_i32", "atomic.orI32(a, v)"],
  ["atomic_xor_i32", "atomic.xorI32(a, v)"],
  ["atomic_xchg_i32", "atomic.xchgI32(a, v)"],
  ["atomic_poll_i64", "atomic.pollI64(a, expected)"],
  ["atomic_cas_i32", "atomic.casI32(a, e, s)"],
  ["atomic_poll_i32", "atomic.pollI32(a, e)"],
  ["atomic_notify_i32", "atomic.notifyI32(a, n)"],
  ["atomic_load_i64", "atomic.loadI64(a)"],
  ["atomic_store_i64", "atomic.storeI64(a, v)"],
  ["atomic_add_i64", "atomic.addI64(a, v)"],
  ["atomic_cas_i64", "atomic.casI64(a, e, s)"],
  // The memory statistics' primitives (std/memory is their only home):
  // reads over the allocator's counters, no allocation, no host group.
  ["mem_stats_live_objects", "memory.liveObjects()"],
  ["mem_stats_allocs", "memory.allocations()"],
  ["mem_stats_frees", "memory.deallocations()"],
  ["mem_stats_live_bytes", "memory.liveBytes()"],
  ["mem_stats_high_water", "memory.highWater()"],
  ["mem_stats_pages", "memory.pages()"],
  ["mem_stats_hist", "memory.classCount(i)"],
]);

/**
 * The core-only law: the raw bootstrap vocabulary resolves only inside the
 * core route — the runtime's own source files (`packages/core/`, the
 * embedded builtins and no_core modules the compiler carries; see
 * `coreRanges`). Where the std-only primitives above have a user-surface
 * twin to name in the refusal, these have none: a raw address load, a trap
 * record write, and the RC layer's own entry points are implementer
 * territory, the vocabulary that lets core's own law be spelled in rho (the
 * bootstrap core) rather than only as hand-written wasm — never a user
 * surface. Outside the core route the name is simply unknown (E0205), the
 * same voice any unresolved name gets, with the route named in the message.
 */
export const CORE_ONLY_PRIMITIVES: ReadonlySet<string> = new Set([
  // The address group: raw words in linear memory, one wasm instruction
  // each. The object header law (spec/abi.md's heap chapter) reads and
  // writes these at the documented offsets.
  "raw_load32",
  "raw_load64",
  "raw_load8",
  "raw_store32",
  "raw_store64",
  "raw_store8",
  "raw_mem_size",
  "raw_mem_grow",
  // The WASI seam's address primitive: a heap byte buffer's payload
  // address (the data pointer at +20). The seam units compose preview1's
  // iovecs and result cells over scratch buffers they own, and this is how
  // the raw load/store group above aims at them.
  "raw_bytes_ptr",
  // The trap vocabulary: stage a checked-failure record with the caller's
  // kind and operands, then trap. The record's shape is the runtime's own.
  "raw_trap",
  // The panic hook's fire path: the string object a TrapInfo field carries,
  // built from raw record bytes, and the registered closure's dispatch. The
  // fire function is the runtime's own rho source; the registration surface
  // a program writes is `setPanicHook` (a builtin everywhere, not gated).
  "raw_string_from",
  "raw_call_hook",
  // The allocator-entry group: the RC layer's own entry points, callable
  // where the RC pass will not insert them — the bootstrap allocator's law.
  "rho_alloc",
  "rho_raw_alloc",
  "rho_dup",
  "rho_drop",
]);

/**
 * The struct-reference-cycle lint (W0206), the checker's voice for the type
 * graph's leak shape: a strongly connected component of size > 1 in the
 * struct field-type graph whose every edge is a strong field. Reference
 * counting frees an object exactly when its strong count reaches zero, so
 * instances linked through mutual strong fields can strand each other forever
 * — the leak `rho run --leak-report` names at exit, caught here at the
 * declaration. The law (see the W0206 registry row for the full exemptions):
 * edges run from struct S to struct T when S declares a field whose type is
 * the heap struct T; `Weak[T]` fields are the fix and never edges; enum
 * payload references are the data shape (rho's List enum self-references) and
 * never edges; a struct field of its own type is a size-1 component — still
 * able to build acyclic chains, and the write-site lint W0205 catches the
 * actual self-store — so it stays silent; collections, tuples, fixed arrays
 * and generic instantiations are not graph nodes. The diagnostic names the
 * back edge — the first-declared member's first field pointing inside the
 * component — and the `Weak[T]` spelling that breaks the cycle. A WARNING,
 * like every checker lint: the shape permits leaks, it does not force them
 * (a null field breaks any instance graph at runtime).
 */
export const CYCLE_LINT_CODE = "W0206";

/**
 * The removed bare constructor spellings, each mapped to the `Type.new()`
 * constructor spelling that replaces it. The four legacy aliases
 * (`array_new`, `map_new`, `set_new`, `bytes_new`) left the language with
 * the deprecation lint that used to warn on them — the pre-release has
 * nothing published, so there was nothing to carry — and the name now
 * refuses everywhere (the checker's dispatch answers it with this map's
 * fix). The spellings' own methods (`a.push(v)` and friends) are the
 * current surface and untouched.
 */
export const REMOVED_BARE_CONSTRUCTORS: ReadonlyMap<string, string> = new Map([
  ["array_new", "Array.new()"],
  ["map_new", "Map.new()"],
  ["set_new", "Set.new()"],
  ["bytes_new", "Bytes.new()"],
]);

/**
 * The bare builtins the naming lint (W0201) exempts: a user declaration
 * shadowing one of these names may keep the builtin's own spelling (the
 * snake shapes below predate the camelCase rename — new surface names
 * arrive camelCase, like `readLine`, and never warn; `debug_assert` is the
 * one visible builtin whose own spelling carries an underscore, the law
 * word the exemption covers). Kept in step with `RHO_BUILTIN_FUNCTIONS` +
 * `RHO_PRIMITIVE_FUNCTIONS` in builtins-doc.ts (the names are duplicated
 * here rather than imported so the checker's bundle does not grow by the
 * whole documentation table); the builtins-doc census asserts the three
 * sets agree.
 */
export const BARE_BUILTIN_NAMES: ReadonlySet<string> = new Set([
  "print",
  "println",
  "eprint",
  "eprintln",
  "readLine",
  "assert",
  "debug_assert",
  "unreachable",
  "externBound",
  "str_len",
  "str_chars",
  "str_char_at",
  "str_chars_count",
  "str_from_bytes",
  "str_from_bytes_lossy",
  "str_into_bytes",
  "array_push",
  "array_pop",
  "array_get",
  "array_set",
  "array_len",
  "bytes_push",
  "bytes_get",
  "bytes_set",
  "bytes_len",
  "map_set",
  "map_get",
  "map_get_or",
  "map_get_or_init",
  "map_has",
  "map_len",
  "map_remove",
  "map_keys",
  "map_values",
  "set_add",
  "set_has",
  "set_len",
  "set_remove",
  "weak_new",
  "weak_upgrade",
  "f64_from_bits",
  "f32_from_bits",
]);

/** True for a shout-free PascalCase name: `CsvErr`, `Base64Err`, `JErr`, `WFrame`, `BitR` — never `CSVErr`, `JSON`, `BIOErr` or `csvErr`. */
export function isStylePascalCase(name: string): boolean {
  if (!/^[A-Z]/.test(name)) return false;
  if (name.includes("_")) return false;
  // An uppercase letter that follows another uppercase and is not itself
  // followed by a lowercase is a member of a shouting acronym — `CSVErr`'s
  // S and V, `JSON`'s O, S and N. Every other uppercase starts or ends its
  // own word: `JErr`'s E, `WFrame`'s F, the R of `BitR`.
  for (let i = 1; i < name.length; i++) {
    const ch = name[i]!;
    if (ch < "A" || ch > "Z") continue;
    const prev = name[i - 1]!;
    if (prev < "A" || prev > "Z") continue;
    const next = name[i + 1];
    const nextLower = next !== undefined && next >= "a" && next <= "z";
    if (!nextLower) return false;
  }
  return true;
}

/**
 * The style-guide spelling of a name that broke the PascalCase law, the
 * mirror of isStylePascalCase's law: underscore runs split words, each word
 * capitalizes once, and only a shouting member (an uppercase that follows an
 * uppercase without a lowercase after it) folds to lower case — so
 * `CSVParser` suggests `CsvParser`, `BIOErr` `BioErr`, while `BitR` stays.
 */
export function pascalCaseSuggestion(name: string): string {
  return name
    .split(/_+/)
    .filter((w) => w.length > 0)
    .map((word) => {
      let out = word.charAt(0).toUpperCase();
      for (let i = 1; i < word.length; i++) {
        const ch = word[i]!;
        const prev = word[i - 1]!;
        const next = word[i + 1];
        const upper = ch >= "A" && ch <= "Z";
        const prevUpper = prev >= "A" && prev <= "Z";
        const nextLower = next !== undefined && next >= "a" && next <= "z";
        out += upper && prevUpper && !nextLower ? ch.toLowerCase() : ch;
      }
      return out;
    })
    .join("");
}

/**
 * The style-guide spelling of a name that broke the camelCase law: the
 * pascalCaseSuggestion shape with its first character lowercased — underscore
 * runs split words, each later word capitalizes once — so `text_sub` suggests
 * `textSub`, `parse_CSV` `parseCsv`. The mirror of the camelCase half of
 * spec/style.md's naming laws, exactly as pascalCaseSuggestion mirrors the
 * PascalCase half.
 */
export function camelCaseSuggestion(name: string): string {
  const pascal = pascalCaseSuggestion(name);
  return pascal.charAt(0).toLowerCase() + pascal.slice(1);
}

/**
 * Whether a suggested spelling can name a declaration at all: an identifier
 * shape that is not a keyword and not `self` — the language writes `self` —
 * and never starts with a digit (`_2fast` suggests `2fast`, which no
 * declaration can carry). The naming lint embeds a suggestion in its warning
 * only when this holds, so a consumer can key a rename fix on the clause
 * without re-deriving the law.
 */
export function usableSuggestion(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9]*$/.test(name) && !KEYWORD_NAMES.has(name) && name !== "self";
}

/** The reserved words usableSuggestion refuses, keyed off the lexer's table. */
export const KEYWORD_NAMES: ReadonlySet<string> = new Set(Object.keys(KEYWORDS));

