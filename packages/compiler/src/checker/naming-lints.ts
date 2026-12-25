// Naming and cycle lint tables (W0201/W0206) with their suggestion helpers,
// and the qualified-builtin-constructor style lint (W0217)'s shared pieces.

import { KEYWORDS } from "../lexer.js";
import type { Span } from "../span.js";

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
 * The raw vocabulary's law: the snake_case primitives are the emitter's
 * own vocabulary — the runtime layer's function names, not the language's
 * — so the checker resolves them ONLY inside the compiler's reserved
 * intrinsic module (core.raw, the module the reserved `core/raw` import
 * binds; see `rawRanges`). No route, directory, file name or package
 * grants them anywhere else. The map carries each name's user-surface twin
 * where one exists (the method or static spelling, the constructor sugar,
 * the qualified namespace form): the refusal names it, so the gate is also
 * the migration pointer. The raw memory, allocator, trap and seam
 * operations have no twin — implementer territory, reached only through
 * the intrinsic module's own surface (`raw.load32`, `raw.bytesPtr`, ...)
 * — and their refusal names that import. The atomic operations and the
 * memory statistics' readers are NOT gated here: they are public core
 * builtins, callable bare in any source (the atomics gated on the build's
 * `threads` feature alone, the same law the SIMD surface keeps).
 */
export const RAW_PRIMITIVES: ReadonlyMap<string, string | undefined> = new Map([
  // The container and text primitives beneath the builtin method surface.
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
  // The raw memory, allocator, trap and seam operations: no user-surface
  // twin, the intrinsic module's own surface instead. The address group:
  // raw words in linear memory, one wasm instruction each; the object
  // header law (spec/abi.md's heap chapter) reads and writes these at the
  // documented offsets.
  ["raw_load32", undefined],
  ["raw_load64", undefined],
  ["raw_load8", undefined],
  ["raw_store32", undefined],
  ["raw_store64", undefined],
  ["raw_store8", undefined],
  ["raw_mem_size", undefined],
  ["raw_mem_grow", undefined],
  // The WASI seam's address primitive: a heap byte buffer's payload
  // address (the data pointer at +20). The seam units compose preview1's
  // iovecs and result cells over scratch buffers they own, and this is how
  // the raw load/store group above aims at them.
  ["raw_bytes_ptr", undefined],
  // The trap vocabulary: stage a checked-failure record with the caller's
  // kind and operands, then trap. The record's shape is the runtime's own.
  ["raw_trap", undefined],
  // The panic hook's fire path: the string object a TrapInfo field carries,
  // built from raw record bytes, and the registered closure's dispatch. The
  // fire function is the runtime's own rho source; the registration surface
  // a program writes is `setPanicHook` (a builtin everywhere, not gated).
  ["raw_string_from", undefined],
  ["raw_call_hook", undefined],
  // The allocator-entry group: the RC layer's own entry points, callable
  // where the RC pass will not insert them — the bootstrap allocator's law.
  ["rho_alloc", undefined],
  ["rho_raw_alloc", undefined],
  ["rho_dup", undefined],
  ["rho_drop", undefined],
]);

/**
 * The atomic operations: public core builtins, callable bare in any source,
 * each one wasm atomic instruction over the shared region's raw addresses.
 * The gate is the build's `threads` feature alone (the checker's E0213,
 * the same voice the SIMD surface's off build answers) — a build whose
 * features list omits `threads` refuses every direct call; std/atomic's
 * wrappers carry the same `#[cfg(threads)]` selection as before. Nothing
 * about a route or a module name gates or grants them.
 */
export const ATOMIC_PRIMITIVES: ReadonlySet<string> = new Set([
  "atomic_region_base",
  "atomic_load_i8",
  "atomic_load_i16",
  "atomic_load_i32",
  "atomic_store_i8",
  "atomic_store_i16",
  "atomic_store_i32",
  "atomic_add_i32",
  "atomic_sub_i32",
  "atomic_and_i32",
  "atomic_or_i32",
  "atomic_xor_i32",
  "atomic_xchg_i32",
  "atomic_poll_i64",
  "atomic_cas_i32",
  "atomic_poll_i32",
  "atomic_notify_i32",
  "atomic_load_i64",
  "atomic_store_i64",
  "atomic_add_i64",
  "atomic_cas_i64",
]);

/**
 * The memory statistics' readers: public core builtins, callable bare in
 * any source, no gate — reads over the allocator's counters, no
 * allocation, no host group. std/memory's surface wraps them unchanged.
 */
export const MEMORY_STATS_PRIMITIVES: ReadonlySet<string> = new Set([
  "mem_stats_live_objects",
  "mem_stats_allocs",
  "mem_stats_frees",
  "mem_stats_live_bytes",
  "mem_stats_high_water",
  "mem_stats_pages",
  "mem_stats_hist",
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
 * The qualified-builtin-constructor style lint (W0217), the checker's voice
 * for spec/style.md's constructor law: when a call or pattern spells a
 * built-in Option/Result constructor qualified (`Option.Some(x)`,
 * `Result.Err(e)`, the value spelling `Option.None`) where the bare form
 * (`Some(x)`, `Err(e)`, `None`) provably resolves to the same constructor,
 * the site warns with the bare spelling as the fix. The proof is the
 * checker's own resolution law: a bare constructor name resolves by the
 * site's expected type (a pattern, by the scrutinee's) exactly when no user
 * function and no user enum variant of the same name shadows it — so the
 * lint fires only under that same gate and stays silent on every
 * load-bearing qualification: explicit type arguments (`Option.Some[i32](x)`
 * resolves nominally through a different branch and never reaches this
 * voice), a shadowing name, a constructor used as a first-class value
 * (`xs.map(Result.Ok)` — the bare name has no value spelling), a constructor
 * prefix under further dots (`Option.None.unwrapOr(d)` — the bare spelling
 * parses as a two-segment path call, never the constructor), and the
 * compiler's synthesized bodies (their spans are degenerate, and a warning
 * with no text to rewrite is noise). The fix travels as data
 * (`data.fix = "bare-ctor"` beside the base and the variant name), so the
 * language server's quick fix rewrites the qualified path only and never
 * parses message text.
 */
export const QUALIFIED_CTOR_LINT_CODE = "W0217";

/**
 * True for an enum def the checker synthesized for the built-in Option/Result
 * (its name carries the instantiation's brackets, a user enum name cannot):
 * the test `hasUserVariantNamed` uses to keep the built-ins' own
 * instantiations out of the shadowing decision, and the pattern lint's test
 * for "the scrutinee really is the builtin".
 */
export function isBuiltinOptionResultDef(def: { name: string }): boolean {
  return def.name.startsWith("Option[") || def.name.startsWith("Result[");
}

/**
 * The span a two-segment qualified constructor path spells in the source:
 * the first segment's start through the second segment's end, so a warning
 * (and its quick fix) covers exactly the `Option.Some` text and never the
 * call's arguments. Falls back to the whole path's span when the parser
 * recorded no per-segment spans.
 */
export function twoSegmentPathSpan(path: {
  segments: string[];
  segmentSpans?: Span[];
  span: Span;
}): Span {
  const spans = path.segmentSpans;
  if (spans !== undefined && spans.length >= 2) {
    const merged: Span = { start: spans[0]!.start, end: spans[1]!.end };
    if (merged.end > merged.start) return merged;
  }
  return path.span;
}

/**
 * The removed bare constructor spellings, each mapped to the `Type.new()`
 * constructor spelling that replaces it. The four legacy aliases
 * (`array_new`, `map_new`, `set_new`, `bytes_new`) are not the language's —
 * no deprecation lint warns on them — the pre-release has
 * nothing published, so there is nothing to carry — and the name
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
 * sets agree. The public atomic and memory-statistics primitives are in
 * the visible table (their own entries), so their spellings ride here too.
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
  // The public atomic operations and memory-statistics readers (the
  // visible table's own entries): a user declaration shadowing one keeps
  // the spelling.
  "atomic_region_base",
  "atomic_load_i8",
  "atomic_load_i16",
  "atomic_load_i32",
  "atomic_store_i8",
  "atomic_store_i16",
  "atomic_store_i32",
  "atomic_add_i32",
  "atomic_sub_i32",
  "atomic_and_i32",
  "atomic_or_i32",
  "atomic_xor_i32",
  "atomic_xchg_i32",
  "atomic_poll_i64",
  "atomic_cas_i32",
  "atomic_poll_i32",
  "atomic_notify_i32",
  "atomic_load_i64",
  "atomic_store_i64",
  "atomic_add_i64",
  "atomic_cas_i64",
  "mem_stats_live_objects",
  "mem_stats_allocs",
  "mem_stats_frees",
  "mem_stats_live_bytes",
  "mem_stats_high_water",
  "mem_stats_pages",
  "mem_stats_hist",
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

