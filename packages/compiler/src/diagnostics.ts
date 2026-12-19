/**
 * The compiler's diagnostic codes as data: one row per allocated code, with
 * the phase block it belongs to, the family it names, and what the family
 * covers. This module is the single source of truth for that surface. It is
 * pure data with zero imports (Node-free, browser-safe), so every consumer
 * can import it cheaply:
 *
 * - the drift census (`packages/compiler/test/diagnostics-codes.test.ts`)
 *   walks the compiled diagnostic surface and asserts the codes the compiler
 *   can emit match this table exactly, and that the spec pages document it;
 * - `rho doc`, the website and the playground read the same rows instead of
 *   a hand copy, so documentation and tooling agree by construction.
 *
 * Allocation policy (mirrored in `spec/overview.md` under "Diagnostics"):
 *
 * - Codes are grouped by phase into blocks: `E0001`-`E0009` lexing, `E0100`
 *   parsing, `E02xx` type checking and the project driver, `E0900` emission,
 *   `W02xx` checker warnings.
 * - Inside a block, each family holds exactly one code. The next new family
 *   takes the next unallocated number in its block; numbers are never
 *   reused and never skipped, so a block stays gap-free.
 * - `E0200` is the checker's fallback voice: general type, binding and
 *   statement errors, and anything a raise site does not place in a family.
 *   Every other checker family owns its code outright, and every raise site
 *   carries exactly one family code (or the fallback).
 * - `E0008` is phase-wide: it is the truncation note any phase appends when
 *   it stops reporting at `MAX_DIAGNOSTICS`, so it belongs to no family.
 * - Warning codes keep the same shape with a `W` prefix; `W0200` is the
 *   checker's warning voice, `W0201` names the naming-style lint (the
 *   first warning family to split out), and `W0202` names the deprecation
 *   lint for the legacy bare constructor builtins (the second). Warning
 *   families take the next unallocated number in the warning block under
 *   the same rules.
 */

/** One allocated diagnostic code and the family it names. */
export interface DiagnosticCodeInfo {
  code: string;
  /** The phase block the code belongs to. */
  phase: string;
  /** Short family name (one code per family inside a block). */
  family: string;
  /** What the family covers, phrased for the docs table. */
  summary: string;
  /** A representative message from the family, for the docs table. */
  example: string;
}

export const DIAGNOSTIC_CODES: readonly DiagnosticCodeInfo[] = [
  {
    code: "E0001",
    phase: "lexer",
    family: "comment scanning",
    summary: "unterminated block comment",
    example: "unterminated block comment",
  },
  {
    code: "E0002",
    phase: "lexer",
    family: "radix literals",
    summary: "malformed hex/binary literal: missing digits or an invalid digit run",
    example: "expected hexadecimal digits after '0x'",
  },
  {
    code: "E0003",
    phase: "lexer",
    family: "float literals",
    summary: "an exponent with no digits",
    example: "expected exponent digits in float literal",
  },
  {
    code: "E0004",
    phase: "lexer",
    family: "literal suffixes",
    summary: "unknown numeric literal suffix",
    example: "unknown numeric literal suffix 'u32'; numeric suffixes are i32, i64, f32, f64 and byte",
  },
  {
    code: "E0005",
    phase: "lexer",
    family: "string escapes",
    summary: "malformed escape sequence in a string literal",
    example: "invalid hex escape sequence in string literal",
  },
  {
    code: "E0006",
    phase: "lexer",
    family: "string literals",
    summary: "unterminated string literal",
    example: "unterminated string literal",
  },
  {
    code: "E0007",
    phase: "lexer",
    family: "character literals",
    summary: "malformed char literal: bad escape, empty, multi-character or unterminated",
    example: "character literal may only contain a single character",
  },
  {
    code: "E0008",
    phase: "all phases",
    family: "report limit",
    summary:
      "truncation note appended when a phase stops reporting at 100 diagnostics (phase-wide, not a family)",
    example: "too many diagnostics; stopped reporting after 100",
  },
  {
    code: "E0009",
    phase: "lexer",
    family: "unknown characters",
    summary: "a character that starts no token",
    example: "unexpected character '#'",
  },
  {
    code: "E0100",
    phase: "parser",
    family: "syntax",
    summary: "every syntax error: expected/found, misplaced tokens, nesting overflow",
    example: "expected ';', found 'let'",
  },
  {
    code: "E0200",
    phase: "type checker",
    family: "types & bindings (fallback)",
    summary:
      "general type errors: mismatches, undefined names, casts, operators, comparisons, assignments, returns, loop labels, literal ranges, duplicate definitions — and the fallback for anything unmatched",
    example: "initializing 'x': expected 'i32', found 'string'",
  },
  {
    code: "E0201",
    phase: "type checker",
    family: "export boundary",
    summary: "a `pub fn` export violates the export contract",
    example: "exported function 'f' takes a 'Map[i32, i32]' parameter — exported parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes and Array[byte] so far",
  },
  {
    code: "E0202",
    phase: "type checker",
    family: "extern boundary",
    summary: "an `extern` declaration violates the host ABI boundary",
    example: "extern 'f' takes a 'string[]' parameter — extern parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes and Array[byte] so far",
  },
  {
    code: "E0203",
    phase: "type checker",
    family: "deferred init",
    summary: "use of a deferred binding before its initializing assignment",
    example: "cannot use 'x': it is not assigned yet — a 'let x: ...' binding starts unassigned and reads only after its first assignment",
  },
  {
    code: "E0204",
    phase: "type checker",
    family: "match & patterns",
    summary:
      "match scrutinee/guard/arm errors, non-exhaustive matches, unreachable or malformed patterns, destructuring",
    example: "match is not exhaustive: missing variant(s) 'None'; add arms for them, or a catch-all '_ =>'",
  },
  {
    code: "E0205",
    phase: "type checker",
    family: "calls & overloads",
    summary:
      "call errors: not-callable values, undefined functions, argument counts and types, overload resolution, builtin and enum-constructor calls",
    example: "no overload of 'min' takes 3 argument(s); declared as min(i32, i32) -> i32",
  },
  {
    code: "E0206",
    phase: "type checker",
    family: "traits, impls & methods",
    summary:
      "trait declarations and bounds, impl conformance, dyn trait objects, method resolution, operator-overload impls",
    example: "missing method 'area' in impl 'Shape' for 'Circle'",
  },
  {
    code: "E0207",
    phase: "type checker",
    family: "generics & inference",
    summary:
      "type parameters and type arguments, inference failures, runaway/limit-bounded generic instantiation",
    example:
      "cannot infer type parameter 'T' at this call; pass it explicitly — write 'make[T](...)' — or annotate the arguments",
  },
  {
    code: "E0208",
    phase: "type checker",
    family: "closures & captures",
    summary:
      "closure rules: capture/move violations into closures and method values, closure return and parameter errors",
    example: "cannot move 'xs' into a closure inside a loop; 'xs' is declared outside the loop body and would be read again after being moved",
  },
  {
    code: "E0209",
    phase: "type checker",
    family: "modules & paths",
    summary: "checker-level module rules: unsupported imports, malformed `A::B::C` paths",
    example: "path 'a::b::c::d' has too many segments; at most module::Type::Variant is supported",
  },
  {
    code: "E0210",
    phase: "project driver",
    family: "import paths & module names",
    summary:
      "import path and module-name errors: empty, absolute, a stem that is no usable identifier, reserved or duplicate module names, imports in non-root files, a main in an imported file",
    example: "main is only valid in the program's root file",
  },
  {
    code: "E0211",
    phase: "project driver",
    family: "unresolved imports",
    summary:
      "an import cannot be resolved to a file: the candidate law (exact path, then path + .rho, against the importing file's directory, then the named dependency's root) answered nothing",
    example:
      "cannot resolve import 'std/jso'; tried 'std/jso', 'std/jso.rho': imports resolve against the importing file's directory, then under dependency 'std' at '/toolchain/std'",
  },
  {
    code: "E0212",
    phase: "project driver",
    family: "ambiguous imports",
    summary:
      "an import resolves to more than one candidate file: several of the candidate law's locations or spellings answered",
    example:
      "import 'util' is ambiguous: it resolves to 'util.rho', 'deps/math/util.rho'; an import must resolve to exactly one file",
  },
  {
    code: "E0213",
    phase: "type checker",
    family: "build feature gates",
    summary:
      "a call into a compiler surface this build disabled: the SIMD builtin surface under `simd = false` (profiles, the [build] section, or the host's EmitOptions) rejects every V128 method, splat and window load/store at its call site",
    example:
      "SIMD method 'f32x4Add' is disabled by this build (the 'simd' feature is off) — a build with simd = false rejects every SIMD builtin call; drop the call, or build with simd enabled",
  },
  {
    code: "E0214",
    phase: "type checker",
    family: "value-type placements", // the family extends to fixed arrays ([T; N], the same inline-group law)
    summary:
      "a `value struct` is used where an inline group of wasm locals cannot travel: as a function's return type (the wasm ABI is single-result — returning would box the value back onto the heap), as a closure capture (the env object is a heap box), as a `dyn Trait` payload (the box stores one reference), as an `Array`/`Map`/`Set` element or key (slots are reference-sized), as an enum variant payload (slots live inside a heap object's tagged layout), inside `weak[T]` (a weak reference needs a heap object), or across the `pub fn` export / `extern` boundary (the host ABI carries single scalars and heap pointers). Each diagnostic names its carrier and the workaround; the family also refuses heap-typed or self-referential fields in a value struct's own declaration (the eligibility law), a generic value struct instantiated at a heap type argument, and the sharing law of the fill constructors — `Array.new(count, fill)`'s fill and the `[v; N]` repeat literal's value refuse a mutable reference type (struct, Array, Map, Set, Bytes, dyn), because every slot would alias one object",
    example:
      "cannot return 'Point': a value struct is an inline group of wasm locals and a function result is a single value — returning it would box it straight back onto the heap; return a plain struct instead",
  },
  {
    code: "E0215",
    phase: "type checker",
    family: "fixed-array indexing",
    summary:
      "a fixed array is indexed by anything but a compile-time integer literal in 0..N: an out-of-range literal (the check is a compile-time law — there is no runtime bounds check behind the store and so no trap to recover from) or a non-literal index (a fixed array has no runtime indexing; iterate with `for v in arr`, or copy to a heap array with `arr.toArray()` when the index is computed)",
    example:
      "fixed-array index 3 is out of range for '[i32; 3]': valid indexes are 0..2, and the check is a compile-time law (E0215) — there is no runtime trap to recover from",
  },
  {
    code: "E0216",
    phase: "type checker",
    family: "slice laws",
    summary:
      "a slice view `Slice[T]` used where its borrowing three-i32 representation cannot travel, or a view whose owner cannot protect it: as a function's return type (a callee's owner dies at return — the view would dangle), as a closure capture or method value (the env object may outlive the owner's scope), as a `dyn Trait` box, an `Array`/`Map`/`Set` element or key, an enum payload (Option/Result included), a `weak[T]` inner, a struct field, the `pub fn` export or `extern` boundary, or `Slice[T]` itself as a slice element (no creator); also a view taken of anything but an `Array[T]`/`Bytes` binding or another slice (a call result or field path has no binding whose scope the view can live inside), a view created inside a loop over a binding declared outside it (the next iteration reads a moved binding), an assignment of a view into a binding whose scope is shallower than the owner's (the outlives law), and literal construction (`Slice[i32] { ... }` — a slice is built by slicing)",
    example:
      "cannot return 'Slice[i32]': a slice is a borrowing three-i32 view that never lives on the heap and a function result outlives the callee's frame — the owner the view borrows dies at return, so a returned view would dangle; return the array and slice at the call site",
  },
  {
    code: "E0217",
    phase: "type checker",
    family: "top-level constants",
    summary:
      "a top-level `const` declaration breaks the constant law: the initializer is not a scalar literal (a number, bool, char or string literal, or a number with a leading '-' — the same compile-time-value notion the fixed-array index law evaluates), the name collides with a function of the same name, the constant is declared twice, or the name is reserved (`rho_` prefix); the initializer must also honor the declared annotation",
    example:
      "constant initializer must be a literal — a number, bool, char or string literal, or a number with a leading '-' (E0217); a constant is inlined at every use site, so a computed value needs a zero-arg function or a local binding",
  },
  {
    code: "E0218",
    phase: "type checker",
    family: "mutating methods (`mut self`)",
    summary:
      "the mut-self design's reserved refusals, one per site naming its carrier and the workaround: `mut self` on a trait requirement or in a trait impl (requirements cannot spell receiver mutability and the dyn path's by-value payload forwarding has no borrowed slot), on an operator-trait impl method (the operator laws pin by-value `self`), on an enum (the payload cannot be rewritten in place), or on a value struct (the borrowed-receiver convention rides the pointer ABI and an inline group of scalars has no pointer); a mut call whose receiver is not a mutable place (a `let mut` binding or a field chain over one) — call results and literals, immutable roots, and paths through call or index steps; a method value of a mut method (a closure over a copy — the mutation would be lost); a closure capture of `self` in a mut body (struct captures move and the borrowed slot is never consumed); a whole-binding assignment to `self` inside a mut body (the borrowed view is never moveable); and a mut call on a bare type parameter (a bound cannot require receiver mutability)",
    example:
      "receiver of a mut call must be a mutable place: 'c' is immutable, and the method writes through the caller's object — change its declaration to 'let mut c'",
  },
  {
    code: "E0219",
    phase: "type checker",
    family: "From conversion impls",
    summary:
      "an `impl From[E] for F` — the `?` operator's cross-error-type conversion surface — violates its header law: the trait name carries exactly one source type argument (`From[E]`), the target after `for` is a concrete user struct or enum, the block carries exactly one method `fn from(e: E) -> F` (a conversion function with no `self`), the pair is defined once, and the generic-parameter form of a target is refused (each instantiation names its own concrete pair); a user `trait From` declaration is also refused — the name is the compiler's",
    example:
      "the 'from' method takes exactly one non-self parameter: write 'fn from(e: ParseErr) -> NetErr' — it is a conversion function, not a method call",
  },
  {
    code: "E0220",
    phase: "type checker",
    family: "explicit type arguments",
    summary:
      "a call site's explicit type-argument list (`f[T](x)`, `mod::f[T](x)`, `Map.new[K, V]()`, `Result::Err[T, E](e)`) misfits its callee: the count does not match the callee's type parameters, or the callee takes none — a non-generic function, an overload set, a bare builtin constructor or builtin function, a method, a concrete enum's variant, a type name used as a callee, or a plain variable whose brackets meant an index (the refusal returns the parenthesized index-then-call spelling)",
    example:
      "function 'id' expects 1 type argument(s), found 2",
  },
  {
    code: "E0900",
    phase: "emit",
    family: "RC balance tripwire",
    summary:
      "internal: the RC balance verifier disagreed with the inserted counts — a compiler bug, never caused by user input",
    example: "internal RC balance error in 'f': slot 3 is consumed after its last use",
  },
  {
    code: "W0200",
    phase: "type checker",
    family: "warnings (fallback)",
    summary: "checker warnings: field-less structs, discarded `if` values, unreachable match arms",
    example: "unreachable match arm",
  },
  {
    code: "W0201",
    phase: "type checker",
    family: "naming style",
    summary:
      "a declaration breaks spec/style.md's naming laws: an underscore inside a function, method, parameter or local name; a type, trait or enum member that is not PascalCase with acronyms capitalized once",
    example:
      "'text_sub' carries an underscore — functions and methods are camelCase per spec/style.md's naming laws (write 'textSub')",
  },
  {
    code: "W0202",
    phase: "type checker",
    family: "deprecation",
    summary:
      "a deprecated builtin alias: the legacy bare constructor spellings array_new/map_new/set_new/bytes_new, which the Type.new() sugar (Array.new(), Map.new(), Set.new(), Bytes.new()) replaces",
    example:
      "'array_new' is deprecated — write 'Array.new()' (spec/style.md prefers the Type.new() constructor spellings)",
  },
];
