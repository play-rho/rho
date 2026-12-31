/**
 * The compiler's diagnostic registry: one row per allocated code, with the
 * phase block it belongs to, the family it names, the summary/cause/fix text
 * the tools print, and a minimal reproducer the census compiles. This module
 * is the single source of truth for that surface. It is pure data with zero
 * imports (Node-free, browser-safe), so every consumer can import it cheaply:
 *
 * - the drift census (`packages/compiler/test/diagnostics-codes.test.ts`)
 *   walks the compiled diagnostic surface and asserts the codes the compiler
 *   can emit match this table exactly, that every field is filled, and that
 *   each reproducer compiles and raises exactly its code;
 * - `rho --explain` prints a row's text; `rho check` links each code to the
 *   generated errors page (`docs/errors.md`, rendered from this table by
 *   `tools/gen-errors-page.mjs`);
 * - the LSP attaches the page's URL to every diagnostic it publishes;
 * - `rho doc`, the website and the playground read the same rows instead of
 *   a hand copy, so documentation and tooling agree by construction.
 *
 * Allocation policy (the site's spec page, `packages/site/src/spec/index.html`,
 * carries the same voice for readers):
 * - Codes are grouped by phase into blocks (`DIAGNOSTIC_BLOCKS` below):
 *   `E0001`-`E0011` lexing, `E0100` parsing, `E02xx` type checking and the
 *   project driver, `E03xx` the module boundary (ABI) and capabilities,
 *   `E04xx` the post-check lowering refusals (a program the checker admits
 *   whose lowered shape the substrate refuses under a named resource limit —
 *   E0400 the function frame budget), `E90xx` emission (internal), `W00xx`
 *   checker warnings and style lints.
 * - Inside a block, each family holds exactly one code. The next new family
 *   takes the next unallocated number in its block; numbers are never
 *   reused and never skipped, so a block stays gap-free. The 0.1.0
 *   numbering is the release's own allocation, arranged once in this clean
 *   phase order before anything published depended on it; the
 *   never-reused, never-skipped law stands from the release forward.
 * - Within a block the families sit in contiguous ranges that follow the
 *   compile pipeline and the phase's own diagnostic logic; within a range,
 *   families keep their first-declaration order in this table. The E02
 *   block runs: `E0200`-`E0206` the project driver's families (the import
 *   naming law, unresolved and ambiguous imports, the file-spelling
 *   refusal, the binary dependency link surfaces, the import visibility
 *   law — resolution answers before bodies check — and `E0206` the
 *   ambiguous imported trait family, a bare imported trait name two or
 *   more imported modules each declare: the driver refuses the ambiguity,
 *   naming every owning module and the qualified spelling that picks one),
 *   `E0207`-`E0214` the checker's modules & paths, the fallback voice and
 *   the constants families, `E0215`-`E0216` deferred init and match,
 *   `E0217`-`E0218` the mutability laws, `E0219`-`E0224` collections &
 *   value placement, `E0225`-`E0230` calls, inference & generics,
 *   `E0231`-`E0236` traits & impls, `E0237` the impl block bounds and
 *   `E0238` the index overload surface at the block's tail. The E03 block
 *   collects every family that states the compiled module's contract with
 *   the host: `E0300`-`E0317` the module boundary surface, checked during
 *   checking (the export/extern boundaries, the instantiation and link
 *   doors, the real-time allocation law, the throws wrappers, the
 *   fn-value/invoke families, the worker and extern-class laws, the async
 *   marks, `E0317` the trap entry's surface), then `E0318`-`E0323` the
 *   capability gates — a build without the capability cannot ship the
 *   contract. A new
 *   family appends at the block's tail (the next free number), so it joins
 *   its range only while the tail is that range's — the ranges state the
 *   present allocation, the append law keeps it gap-free.
 * - `E0208` is the checker's fallback voice: general type, binding and
 *   statement errors, and anything a raise site does not place in a family.
 *   Every other checker family owns its code outright, and every raise site
 *   carries exactly one family code (or the fallback) — the former
 *   catch-all families keep that law too: E0226 narrows to type inference,
 *   and the generic-declaration (E0228), closure-inference (E0229) and
 *   Map/Set key-type (E0219) families own their sites outright.
 * - `E0008` is phase-wide: it is the truncation note any phase appends when
 *   it stops reporting at `MAX_DIAGNOSTICS`, so it belongs to no family.
 * - Warning codes keep the same shape with a `W` prefix, their own `W00`
 *   block grouped by voice in pipeline order. `W0001` is the checker's
 *   warning voice and `W0002` names the naming-style lint, the warning
 *   block's first family. `W0003` stays in the checker's voice
 *   for the struct-reference-cycle lint, whose struct field-type graph the
 *   compiler sees whole, and `W0004` the redundant-widening-cast lint —
 *   the checker is what proves a written cast redundant (the consumption
 *   where its removal is absorbed is the checker's own decision), and the
 *   lint rides `rho lint` and the language server, never a plain compile.
 *   `W0010`-`W0012` are the lint command's voice (`rho lint`): the
 *   documentation-coverage lints (W0010 missing pub-item paragraphs,
 *   W0011 a std-profile unit's missing module example) and the
 *   manual-index-loop style lint (W0012). `W0013` is the
 *   manual-unwrap-or style lint, the same hybrid voice: the checker
 *   resolves the match over the builtin Option/Result and records the
 *   exact two-arm shape, and the lint command's pass renders the
 *   diagnostic and the mechanical rewrite. `W0014`-`W0018` are the
 *   language server's camelCase, discarded-result, float-equality,
 *   reference-cycle and oversized-document lints, rows in this table like
 *   any other code, and `W0009` the driver's voice for the
 *   module-shadowing lint (the file's imports and bindings are what the
 *   driver sees whole), sitting at the checker-and-driver range's tail.
 *   Lint families
 *   take the next unallocated number in the warning block under the same
 *   rules — the block continues append-only.
 *
 * Rule for extension: a new rule takes a new family code (the next free
 * number of its phase's block); a code is never reused; a message joins an
 * existing code only when the fix is identical; and the registry entry lands
 * in the commit that adds the raise site — the census fails the build
 * otherwise, in both directions.
 */

/**
 * A minimal rho program that raises one code, as data. The census compiles
 * `source` (with `files` as the in-memory import candidates, `scopes` as the
 * dependency roots, `features` as the `[build]` gate and `lint` as the lint
 * voice) and pins that the named diagnostic comes out.
 */
export interface DiagnosticRepro {
  /** The root file's source. */
  source: string;
  /**
   * Import candidates the resolver answers, keyed by the candidate path the
   * driver hands the resolver (the import as written for a candidate under
   * the importing file's directory, the joined dependency path for one under
   * a dependency root). Absent: single-file compile.
   */
  files?: Record<string, string>;
  /**
   * Dependency scopes for a project-shaped repro, `{ dir, dependencies:
   * [{ name, root }] }` — the same shape ProjectOptions.scopes takes.
   */
  scopes?: Array<{
    dir: string;
    dependencies?: Array<{ name: string; root: string }>;
  }>;
  /** The display path of the root file, when the repro is project-shaped. */
  path?: string;
  /**
   * `[build].features` for the repro's compile (the wasm feature tiers the
   * build declares — an empty list is the baseline build); absent means the
   * default.
   */
  features?: string[];
  /**
   * `[build].shared-region-bytes` for the repro's compile (the threads
   * build's shared-region reservation); absent means the default.
   */
  sharedRegionBytes?: number;
  /**
   * Run the lint voice over the root (`ProjectOptions.lints = { all: true }`),
   * the way `rho lint` compiles — the lints never ride a plain compile.
   * Absent: the compile carries no lint voice.
   */
  lint?: boolean;
  /**
   * The std profile on for the repro's compile (the lint command's
   * `--std-profile` spelling): the profiled root is the repro `path`'s own
   * directory, so a W0011 reproducer compiles as a profiled unit. Absent:
   * no profile.
   */
  stdProfile?: boolean;
  /**
   * The build's constant overrides for the repro's compile, keyed and valued
   * exactly as `EmitOptions.define` takes them (`--set NAME=value`'s table).
   * Absent: no overrides.
   */
  define?: Record<string, string>;
  /**
   * The build's target (`EmitOptions.target`, the manifest's `[host].target`)
   * the repro's compile selects against. Absent: the default target.
   */
  target?: string;
  /**
   * The build's host surface for the repro's compile, spelled exactly as
   * `EmitOptions.host` takes it (the manifest's `[host]` table). Absent: the
   * default (`wasi = "full"` — the gate never fires).
   */
  host?: { wasi?: "none" | "streams" | "fs" | "full" };
  /**
   * `[lib.instantiate]` instantiation keys for the repro's compile, exactly
   * as a rho.toml `[lib.instantiate]` table lists them (`build.libInstantiate`).
   * Absent: no seeding.
   */
  libInstantiate?: string[];
  /**
   * Binary link dependencies for a project-shaped repro, exactly as
   * `ProjectOptions.linkDeps` takes them (`{ name, wasm }`). Absent: the
   * compile links no binary dependency.
   */
  linkDeps?: Array<{ name: string; wasm: Uint8Array }>;
  /**
   * The repro must go through `compile` (the lowering runs) instead of
   * `check` (types only). The post-check rows' programs type-check clean —
   * their refusal fires when the lowering names a shape the checker admits
   * (the frame budget, E0400) — so a `check` reproducer would raise nothing.
   * Absent: the census checks the repro like every pre-check row.
   */
  compile?: true;
}

/** One allocated diagnostic code and everything the tools say about it. */
export interface DiagnosticCodeInfo {
  code: string;
  /** Stable short name (kebab-case) — the handle prose and pages can use. */
  name: string;
  /** The phase block the code belongs to. */
  phase: string;
  /** Short family name (one code per family inside a block). */
  family: string;
  /** What the family covers, phrased for the docs table. */
  summary: string;
  /** The rule behind the code: why a program trips it. */
  cause: string;
  /** How to repair a program the code refused. */
  fix: string;
  /** A representative message from the family, for the docs table. */
  example: string;
  /**
   * A minimal rho program that raises the code; the census compiles it.
   * Present on every compiler row except the internal ones — no rho program
   * raises E9000 or E9001, so there is nothing a reproducer could pin
   * there. The language server's lint rows carry none either: their lints
   * ride the open buffer's analysis, not a compile, and the server's own
   * suites pin where they fire.
   */
  repro?: DiagnosticRepro;
  /**
   * Example secondary labels (notes) the code's diagnostics carry, when the
   * raise sites know a root cause's second place — the human text a note
   * shows, one string per shape. Present only on rows whose diagnostics
   * actually carry notes; `rho --explain` prints them and the generated
   * errors page lists them under the example message.
   */
  exampleNotes?: readonly string[];
  /**
   * True only for compiler-internal codes no user input can raise (E9000
   * the RC balance tripwire, E9001 the unwind landing pad verification):
   * the census exempts exactly these from the reproducer compile, and no
   * other row may carry the flag.
   */
  internal?: true;
}

export const DIAGNOSTIC_CODES: readonly DiagnosticCodeInfo[] = [
  {
    code: "E0001",
    name: "unterminated-block-comment",
    phase: "lexer",
    family: "comment scanning",
    summary: "unterminated block comment",
    cause:
      "a `/*` opened a block comment that never closes — the compiler reached the end of the file still inside it",
    fix: "close the comment with `*/`, or drop the opener if the text is no comment",
    example: "unterminated block comment",
    repro: { source: "fn main() -> i32 { /* } 0" },
  },
  {
    code: "E0002",
    name: "bad-radix-literal",
    phase: "lexer",
    family: "radix literals",
    summary: "malformed hex/binary literal: missing digits or an invalid digit run",
    cause:
      "a `0x` or `0b` prefix is not followed by digits of its radix — nothing after the prefix, or a digit the radix does not have (`0xGH`, `0b2`)",
    fix: "write the digits the prefix promises: `0xFF`, `0b1010`",
    example: "expected hexadecimal digits after '0x'",
    repro: { source: "fn main() -> i32 { let x = 0x; 0 }" },
  },
  {
    code: "E0003",
    name: "float-exponent-empty",
    phase: "lexer",
    family: "float literals",
    summary: "an exponent with no digits",
    cause:
      "a float literal's `e` (or `E`) is not followed by exponent digits — `1e` ends the file, or a non-digit follows",
    fix: "write the exponent's digits: `1e21`, `1e-7`",
    example: "expected exponent digits in float literal",
    repro: { source: "fn main() -> i32 { let x = 1e; 0 }" },
  },
  {
    code: "E0004",
    name: "unknown-literal-suffix",
    phase: "lexer",
    family: "literal suffixes",
    summary: "unknown numeric literal suffix",
    cause:
      "a numeric literal carries a suffix the compiler does not allocate — the numeric suffixes are i32, i64, u32, u64, u16, i8, i16, f32, f64 and byte",
    fix: "use one of the allocated suffixes (`5i64`, `1.5f32`, `255byte`, `5u32`) or drop the suffix",
    example:
      "unknown numeric literal suffix 'u128'; numeric suffixes are i32, i64, u32, u64, u16, i8, i16, f32, f64 and byte",
    repro: { source: "fn main() -> i32 { let x = 5u128; 0 }" },
  },
  {
    code: "E0005",
    name: "bad-string-escape",
    phase: "lexer",
    family: "string escapes",
    summary: "malformed escape sequence in a string literal",
    cause:
      "a backslash in a string literal starts an escape the compiler does not know — a `\\x` without two hex digits, a `\\u{...}` without a code point, or a letter that names no escape",
    fix: "use an allocated escape (`\\n`, `\\t`, `\\r`, `\\\\`, `\\\"`, `\\xNN`, `\\u{...}`) or drop the backslash",
    example: "invalid hex escape sequence in string literal",
    repro: { source: 'fn main() -> i32 { let s = "\\xG1"; 0 }' },
  },
  {
    code: "E0006",
    name: "unterminated-string",
    phase: "lexer",
    family: "string literals",
    summary: "unterminated string literal (quoted or raw triple-quoted)",
    cause:
      "a `\"` opened a string literal that never closes — the compiler reached the end of the line (or the file) still inside it. A raw triple-quoted string `\"\"\"…\"\"\"` spans lines and reports the same code when its closing `\"\"\"` never arrives",
    fix: "close the string with `\"` (a quoted literal does not span lines; for multi-line text use the raw `\"\"\"…\"\"\"` form)",
    example: "unterminated string literal",
    repro: { source: 'fn main() -> i32 { let s = "abc; 0 }' },
  },
  {
    code: "E0007",
    name: "bad-char-literal",
    phase: "lexer",
    family: "character literals",
    summary: "malformed char literal: bad escape, empty, multi-character or unterminated",
    cause:
      "a `'` opens a char literal that holds zero characters, more than one, a broken escape, or never closes",
    fix: "put exactly one character (or one escape) between the quotes: `'a'`, `'\\n'`",
    example: "character literal may only contain a single character",
    repro: { source: "fn main() -> i32 { let c = 'ab'; 0 }" },
  },
  {
    code: "E0008",
    name: "report-truncated",
    // The lexing block's slot (E0001-E0011, one code per family); the note
    // itself is phase-wide — any phase appends it at the cap — which the
    // summary, the block's purpose note and the header comment each state.
    phase: "lexer",
    family: "report limit",
    summary:
      "truncation note appended when a phase stops reporting at 100 diagnostics (phase-wide, not a family)",
    cause:
      "the input produced more than 100 diagnostics in one phase, so the phase stopped reporting at the cap — the report is bounded, the rest of the mistakes still exist",
    fix: "fix the reported diagnostics first and recompile; the later ones surface as the early ones clear",
    example: "too many diagnostics; stopped reporting after 100",
    repro: { source: "`\n".repeat(120) },
  },
  {
    code: "E0009",
    name: "unknown-character",
    phase: "lexer",
    family: "unknown characters",
    summary: "a character that starts no token",
    cause:
      "the file contains a character no rho token can start with (outside a string or comment) — a stray backtick, control character or similar",
    fix: "remove the character or quote it into a string literal if it is meant as text",
    example: "unexpected character '`'",
    repro: { source: "fn main() -> i32 { ` } 0" },
  },
  {
    code: "E0010",
    name: "double-colon-separator",
    phase: "lexer",
    family: "path separators",
    summary: "a double colon spelled as a path separator — `.` is the one separator",
    cause:
      "the file spells a path with two colons where rho wants a dot; rho's one separator is `.`, and what `a.b` means is decided by what `a` is — a local binding, then a type name, then a module name",
    fix: "write the path with a dot: `json.parse`, `Result.Ok`, `vector.Item`",
    example: "a double colon is not a rho path separator — write '.' instead (json.parse, Result.Ok, f64.fromBits)",
    repro: { source: 'fn main() -> i32 { let x = json::parse(""); 0 }' },
  },
  {
    code: "E0011",
    name: "raw-string-layout",
    phase: "lexer",
    family: "raw string literals",
    summary:
      "raw string layout: a content line less indented than the closing delimiter, a blank line's whitespace fitting neither inside nor around it, a non-blank opening line, or the closing `\"\"\"` not on its own line",
    cause:
      "a raw triple-quoted string's value is the C#/Kotlin law: the whitespace the closing `\"\"\"` line carries is the indentation stripped from every content line, so a content line with less indentation has no value to spell, a blank line whose whitespace mixes kinds with that indentation is ambiguous, a literal that spans lines must open with a blank first line, and the closing `\"\"\"` must sit on its own line",
    fix:
      "indent every content line to at least the closing line's indentation, keep blank lines' whitespace inside (or a prefix of) it, open the multi-line form with a blank first line, and close on a fresh line",
    example:
      "a raw string content line carries less indentation than the closing '\"\"\"' — every content line starts with the whitespace the closing line carries",
    repro: {
      source: 'fn main() -> i32 {\n  let s = """\nshort\n    ok\n    """;\n  0\n}',
    },
  },
  {
    code: "E0100",
    name: "syntax-error",
    phase: "parser",
    family: "syntax",
    summary: "every syntax error: expected/found, misplaced tokens, nesting overflow",
    cause:
      "the token stream does not form rho grammar — a missing separator, a keyword out of place, an unclosed bracket, a nested construct deeper than the parser's limit",
    fix: "repair the syntax at the reported position: the message names what it expected and what it found",
    example: "expected ';' after let statement, found 'let'",
    repro: { source: "fn main() -> i32 { let x = 1 let y = 2; 0 }" },
  },
  {
    code: "E0200",
    name: "import-path-rule",
    phase: "project driver",
    family: "import paths & module names",
    summary:
      "import path and module-name errors: empty, absolute, a stem that is no usable identifier, a reserved stem or alias, an alias colliding with a top-level item of its file, two imports of one file binding the same name to different modules, imports in non-root files, a main in an imported file",
    cause:
      "an import path or a module name breaks the project's naming law — an empty or absolute path, a stem that is no identifier, a reserved stem or alias, an alias colliding with a top-level item of its file, two imports of one file binding the same name to different modules, an import in a file that is not a project root, or a `main` in an imported file",
    fix: "use a relative import path whose stem is an identifier, spell an alias when two imports of one file would bind one name, and keep `main` and imports in the roles the project law gives them",
    example: "main is only valid in the program's root file",
    repro: {
      source: 'import "vec";\nfn main() -> i32 { 0 }',
      path: "main.rho",
      files: { "vec.rho": "pub fn v() -> i32 { 0 }\nfn main() -> i32 { 0 }" },
    },
  },
  {
    code: "E0201",
    name: "unresolved-import",
    phase: "project driver",
    family: "unresolved imports",
    summary:
      "an import cannot be resolved to a module — the candidate law (the file module x.rho, then the directory module x/mod.rho, against the importing file's directory, then the enclosing package's root, then the named dependency's root) answered nothing — or it names a file inside a module, which no import can reach",
    cause:
      "no location the candidate law searches holds the imported module — not beside the importing file under either shape, and not under the named dependency's root — or the path spells a file inside a directory module (`json/parser` under a `json/` that holds mod.rho): a module's files are not modules, the module is",
    fix:
      "create the module at one of the tried paths the message lists, or correct the import's spelling; a path inside a module imports the module instead — write 'json', not 'json/parser'",
    example:
      "cannot resolve import 'std/jso'; tried 'std/jso.rho', 'std/jso/mod.rho': imports resolve against the importing file's directory, then under dependency 'std' at '/toolchain/std'",
    repro: {
      source: 'import "std/jso";\nfn main() -> i32 { 0 }',
      path: "/toolchain/main.rho",
      scopes: [{ dir: "/toolchain", dependencies: [{ name: "std", root: "/toolchain/std" }] }],
      files: {},
    },
  },
  {
    code: "E0202",
    name: "ambiguous-import",
    phase: "project driver",
    family: "ambiguous imports",
    summary:
      "an import resolves to more than one candidate module: several of the candidate law's locations or shapes answered",
    cause:
      "the import resolves to more than one module — the file module `x.rho` and the directory module `x/mod.rho` both answer at one location, or candidates at two locations answer (beside the importing file and under a dependency root) — and a module binding must resolve to exactly one module",
    fix: "disambiguate the import path so exactly one candidate answers — rename the file module or the directory, or import with the path that picks the intended one",
    example:
      "import 'util' is ambiguous: it resolves to both 'util.rho' and 'util/mod.rho'; a module binding must resolve to exactly one module",
    repro: {
      source: 'import "util";\nfn main() -> i32 { 0 }',
      path: "main.rho",
      files: {
        "util.rho": "pub fn sum(xs: Array[i32]) -> i32 { 0 }",
        "util/mod.rho": "pub fn total(xs: Array[i32]) -> i32 { 0 }",
      },
    },
  },
  {
    code: "E0203",
    name: "import-file-spelling",
    phase: "project driver",
    family: "import file spellings",
    summary:
      "an import path spelled with the `.rho` extension — an import names a module, never a file, so the file spelling is refused outright (nothing is published, so there is no compatibility window)",
    cause:
      "the import spells `x.rho` where only module names are written: an import names a module — the file module `x.rho` or the directory module `x/` — and the `.rho` extension is the file spelling the module law retired",
    fix: "strip the extension and write the module's name: `import 'json';`, not `import 'json.rho';`",
    example: "an import names a module, not a file: write 'json'",
    repro: {
      source: 'import "json.rho";\nfn main() -> i32 { 0 }',
      path: "main.rho",
      files: {},
    },
  },
  {
    code: "E0204",
    name: "binary-dependency-link",
    phase: "type checker, project driver",
    family: "binary dependency link surfaces",
    summary:
      "a link through a binary dependency that cannot answer it: the dependency's bytes carry no readable `rho_abi` section (or no link record), or the program calls one of its generic items under an instantiation its `[lib.instantiate]` list does not ship",
    cause:
      "a binary dependency offers its surface only through its own `rho_abi` section's link record — the doors it shipped, each keyed by a signature content hash — and only the instantiations its rho.toml listed under `[lib.instantiate]` exist as doors; a module without the record is not a linkable package, and a call whose instantiation was never listed has no door to bind",
    fix:
      "rebuild the dependency with `rho build --lib` (a linked package always ships the section and the record), or — for a generic call — depend on the package's sources so the instantiation compiles into your program, or ask its owner to list the instantiation under `[lib.instantiate]` in its rho.toml and rebuild",
    example:
      "the binary dependency 'image' carries no readable rho_abi section (or no link record) — a linked package always ships both; rebuild the package with 'rho build --lib'",
    repro: {
      source: 'import "image";\nfn main() -> i32 { 0 }',
      files: {},
      linkDeps: [{ name: "image", wasm: new Uint8Array(0) }],
    },
  },
  {
    code: "E0205",
    name: "visibility-boundary",
    phase: "project driver",
    family: "the import visibility law",
    summary:
      "a cross-module use of a non-`pub` declaration: a qualified name (`helper.helper`), a type, pattern or struct-literal head, an impl header's target or trait, a bound, a variant path — any head an import map resolves — reaching a declaration the declaring module does not mark `pub`",
    cause:
      "`pub` is the module's import surface: a module's own files read every name bare, and another file reaches the module only through an import, so the qualified heads the driver resolves through an import map answer the module's `pub` declarations alone — a fn, a constant, a type or a trait without the mark is the module's own, and the method-call sugar resolves over the same surface (a non-pub unit fn is no sugar candidate)",
    fix:
      "spell `pub` on the declaration in its own module (the quick fix inserts the mark), or keep the use inside the declaring module (its files read the name bare); an extern is a host import and never crosses — the module that needs the host function declares its own extern",
    example:
      "'helper.helper' is not pub — a module's import surface is its 'pub' declarations: 'helper' declares the function without the mark, so spell 'pub' on it in 'helper', or keep the use inside 'helper' (a module's own files read every name bare)",
    repro: {
      source: 'import "helper";\nfn main() -> i32 {\n  let n = helper.helper();\n  0\n}',
      files: { "helper.rho": "fn helper() -> i32 { 1 }" },
      path: "main.rho",
    },
  },
  {
    code: "E0206",
    name: "ambiguous-imported-trait",
    phase: "project driver",
    family: "ambiguous imported traits",
    summary:
      "a bare imported trait name an impl header spells (`impl Tr for Local`) is declared by two or more of the file's imported modules — the project driver refuses the ambiguity instead of letting one import win silently, naming every module that owns the name and the qualified spelling that picks one",
    cause:
      "two different modules the file imports each declare a pub trait of the same bare name, so `impl Tr for Local` names no single trait — the trait the impl conforms to and registers under would depend on import order, not on the source's meaning",
    fix:
      "spell the trait with its module qualifier — `impl a.Tr for Local` or `impl b.Tr for Local` — so the impl names exactly one imported trait",
    example:
      "bare trait 'Tr' is ambiguous: the imported modules 'a' and 'b' each declare a pub trait 'Tr' — spell the trait with its module qualifier ('a.Tr' or 'b.Tr') so the impl names one trait",
    repro: {
      source:
        'import "a";\nimport "b";\nstruct Local { v: i32 }\nimpl Tr for Local { fn a(self) -> i32 { return self.v; } }\nfn main() -> i32 { return 0; }',
      path: "main.rho",
      files: {
        "a.rho": "pub trait Tr { fn a(self) -> i32; }",
        "b.rho": "pub trait Tr { fn b(self) -> i32; }",
      },
    },
  },
  {
    code: "E0207",
    name: "module-path-error",
    phase: "type checker",
    family: "modules & paths",
    summary: "checker-level module rules: unsupported imports, malformed `A.B.C` paths",
    cause:
      "a qualified path has more segments than the `module.Type.Variant` law allows, or an import form the checker does not support is used",
    fix: "shorten the path to at most `module.Type.Variant` — reach methods and fields with `.` instead of deeper chains",
    example: "path 'a.b.c.d' has too many segments; at most module.Type.Variant is supported",
    repro: {
      source: "fn main() -> i32 { let x = a.b.c.d; 0 }",
    },
  },
  {
    code: "E0208",
    name: "type-error",
    phase: "type checker",
    family: "types & bindings (fallback)",
    summary:
      "general type errors: mismatches, undefined names, casts, operators, comparisons, assignments, returns, loop labels, literal ranges, duplicate definitions, the iterate law a for's iterable answers (the builtin sequences, or the iterator trait's `for`) — and the fallback for anything unmatched",
    cause:
      "the program breaks a general type or binding rule no dedicated family owns — a value of one type flows into a slot of another, a name is not defined, a literal is out of range for its type, an assignment targets an immutable binding, a for's iterable is neither a builtin sequence nor a type implementing the iterator trait (the refusal names the trait: an associated 'type Item' plus 'fn next(mut self) -> Option[Item]'), a zip side names a shape that form does not ride. Where the checker knows the root cause it attaches a NOTE (a second labeled span): the written annotation a mismatch came from, or the pattern whose dropped bindings a use reads through — a use of a name the pattern would have bound is marked downstream",
    fix: "read the message's found/expected pair and repair at the reported position — cast explicitly with `as`, define or import the missing name, or correct the value; a typo'd name carries a structured suggestion (the one close spelling) the tools rename to",
    example: "initializing 'x': expected 'i32', found 'string'",
    exampleNotes: [
      "expected 'i32' because of this annotation",
      "this is where 'v' should have been bound",
    ],
    repro: { source: 'fn main() -> i32 { let x: i32 = "s"; 0 }' },
  },
  {
    code: "E0209",
    name: "float-literal-fit",
    phase: "type checker",
    family: "float literal fit",
    summary:
      "a float literal that does not fit its width: a literal whose digits round (IEEE round-to-nearest, ties to even) to infinity, or a non-zero literal whose digits round to zero, at the precision its type names",
    cause:
      "the literal's digits need more range or more precision than its width carries — `1e999` is past f64's largest finite value, `1e-400` is below f64's smallest non-zero magnitude — so the compiled constant would hold `inf` or `0.0` where the source spelled a finite, non-zero number; the same law holds at f32 for a literal that fits f64 but not f32",
    fix: "write the nearest representable neighbor the message names — the largest finite value for an overflow, the smallest non-zero value for an underflow — or restructure the computation (a bit-pattern build through `f64.fromBits`, a computed ratio); an `f32` literal may also drop the suffix and keep the f64 value",
    example:
      "float literal '1e999' rounds to infinity in f64 — the nearest representable neighbors are '1.7976931348623157e308' and 'inf'",
    repro: {
      source: "fn main() -> i64 { let x: f64 = 1e999; 0 }",
    },
  },
  {
    code: "E0210",
    name: "const-law",
    phase: "type checker",
    family: "top-level constants",
    summary:
      "a top-level `const` declaration breaks the constant law: the initializer is not a literal of the declared type (a number, bool, char or string literal, an array, struct, enum or tuple literal — nested — or a constant expression over constants of scalar type: the arithmetic and bitwise operators, a leading '-', a numeric `as` cast), the name collides with a function of the same name, the constant is declared twice, or the name is reserved (`rho_` prefix); the initializer must also honor the declared annotation",
    cause:
      "a top-level `const` initializer names no compile-time value the checker can evaluate once (a call, a condition, an alias of an aggregate constant — anything the literal-and-constant-expression family does not accept), or the constant's name breaks the naming law — a function collision, a duplicate, or the reserved `rho_` prefix",
    fix: "initialize the constant with a literal of its annotated type or a constant expression over constants of scalar type; compute derived values in a zero-arg function or a local binding instead",
    example:
      "constant initializer must be a literal of the declared type — a number, bool, char or string literal, an array, struct, enum or tuple literal (nested), or a constant expression over constants of scalar type (E0210); a computed value needs a zero-arg function or a local binding",
    repro: {
      source: "fn one() -> i32 { 1 }\nconst N: i32 = one();\nfn main() -> i32 { N }",
    },
  },
  {
    code: "E0211",
    name: "build-define-mismatch",
    phase: "type checker",
    family: "build-time constant overrides",
    summary:
      "a build-time constant override whose value does not fit the constant's declared type — `--set NAME=value`, `[build.define]` or a bundler plugin's `define` naming a `const` whose type is not the one the value spells (an int constant takes an integer in its range, a float constant a decimal number, a bool constant true or false, a string constant any text; a char or aggregate constant takes no override)",
    cause:
      "the build's override table names a declared constant, but the value parses to a different shape than the declared type — `true` against an i32 constant, `abc` against an f64 constant, any value against a char, array, struct, tuple or enum constant — or the integer parses but does not fit the declared width (`300` against an i8 constant; an override never wraps, the value is external text and the declared type is the contract)",
    fix: "spell a value the declared type accepts — an integer (decimal, 0x, 0o or 0b, optional sign) for an int constant, a decimal number for a float constant, `true` or `false` for a bool constant, verbatim text for a string constant — or drop the override; the message names both the constant and the offending value",
    example:
      "build-time override 'RELEASE' = 'true' does not fit the declared type 'i32' — the value must be an integer literal (decimal, 0x, 0o or 0b, optional sign) (E0211); spell a value the declared type accepts, or drop the override",
    repro: {
      source: "const RELEASE: i32 = 0;\nfn main() -> i32 { RELEASE }",
      define: { RELEASE: "true" },
    },
  },
  {
    code: "E0212",
    name: "comptime-eval",
    phase: "type checker",
    family: "the comptime evaluation law",
    summary:
      "a `const NAME: T = comptime f(args);` evaluation the compile-time law refuses — the prefix wrapping anything but one call, an argument that is not a compile-time value, a callee whose body the compiler does not hold (an extern or binary-package function), a reached construct the evaluator does not carry, an impure builtin (I/O, a clock, an allocation side), a budget exceeded (the build's `[build.comptime]` steps or call-depth ceiling), or a trap the compile-time world has no runtime for (a division by zero, an out-of-range index, a failed assert)",
    cause:
      "the comptime prefix evaluates a pure function at compile time under a stated budget: the callee is a function this compile holds the source of, everything it reaches stays inside that world (no externs — the binary-package law — no I/O, no clocks), its arguments are the constant-expression family (literals, constants declared before it, the arithmetic over them), its computation runs on the language's pure data and control flow (locals, arrays, structs, tuples, enums, strings and Bytes with their pure surfaces, if/match/while/for, and the carried pure builtins), and every failure the runtime would trap on refuses instead — a constant has no runtime to trap in. Comptime constants evaluate in declaration order, so a callee reads only constants declared before its own",
    fix:
      "spell the callee as a plain function whose body this compile carries, keep its computation pure and inside the budgets (raise [build.comptime] max-steps or max-depth when the computation is genuinely large), pass only compile-time argument values, and replace the constructs the evaluator does not carry (closures, fn values, slices, `?`, maps and sets, string templates, variadic gathers) with the carried spellings; a call whose body is an extern or a binary package's function cannot evaluate — compute the value in source, or keep the call at runtime",
    example:
      "comptime evaluation of 'T' called 'now', whose body the compiler does not hold — an extern (or binary-package) function imports its body from another module, and comptime evaluates source this compile carries only (E0212); a comptime callee is a function this compile holds the source of, and its evaluation stays pure and inside the budgets",
    repro: {
      source:
        'extern "rho_clock" fn now() -> f64;\nconst T: f64 = comptime now();\nfn main() -> i32 { 0 }',
    },
  },
  {
    code: "E0213",
    name: "const-generic-argument",
    phase: "type checker",
    family: "const generic arguments",
    summary:
      "a `const` parameter or argument breaking the const-generic law: a const parameter declared over a non-scalar type (a float's bit pattern or a string's heap reference has no compile-time identity), a method declaring its own const parameter, a const-argument slot (the `[3, 4]` of `Mat[3, 4]`, the length of `[f64; N]`) written a non-constant — a call, a runtime binding, a string or float literal — a constant of the wrong family, a value out of the declared width, or a constant expression that divides by zero",
    cause:
      "a const argument is a compile-time VALUE the instantiation is built from: each distinct argument tuple is its own instance (the mangled key spells the value), so the argument must fold to one number the parameter's declared width holds — a literal, a `const` item, a `const` parameter of the enclosing declaration, or arithmetic over those. Nothing runtime-shaped can answer, a constant is never inferred from a call's arguments, and a float (or a string) has no value identity a type can pin",
    fix:
      "spell a constant expression of the parameter's declared type — an integer, bool or char literal, a `const` item, arithmetic over those — and declare the const parameter over an integer type, bool or char; a method takes the const parameter from the type its impl targets",
    example:
      "the type arguments of 'Row': 'n' names no constant here — the slot fills 'N', a const parameter of 'Row', and takes a constant expression: a literal, a const item, or arithmetic over those (E0213)",
    repro: {
      source:
        'struct Row[const N: i32] { xs: [f64; N] }\nfn main() -> i32 {\n  let n = 4;\n  let r: Row[n] = Row { xs: [0.0; 4] };\n  return 0;\n}',
    },
  },
  {
    code: "E0214",
    name: "layout-constant-shape",
    phase: "type checker",
    family: "the layout constants (sizeOf / alignOf / offsetOf)",
    summary:
      "a sizeOf, alignOf or offsetOf call whose shape the compile-time question cannot take — a type argument that is not a type name, an arity off the law, or an offsetOf whose field name is not a string literal",
    cause:
      "the layout constants are compile-time questions about a TYPE's byte layout: the argument is a type name written in type position (sizeOf(Vertex), alignOf(u16)), and offsetOf names the field with a string literal (offsetOf(Vertex, \"u\")) so the answer can fold to a constant. A value argument has no type for the question to read, and a computed field name has no constant to answer",
    fix:
      "write the type name in the argument (sizeOf(Vertex)), keep the arity the law spells, and spell the field name as a string literal (offsetOf(Vertex, \"u\"))",
    example:
      "'offsetOf' takes a type and a field name in quotes — offsetOf(Vertex, \"u\"); the field name is a compile-time question, no string value crosses here",
    repro: {
      source: 'struct V { x: i32 }\nfn main() -> i32 { println(offsetOf(V, x)); 0 }',
    },
  },
  {
    code: "E0215",
    name: "use-before-init",
    phase: "type checker",
    family: "deferred init",
    summary: "use of a deferred binding before its initializing assignment",
    cause:
      "a `let x: T;` binding starts unassigned and the program reads it before its first assignment — the deferred-init law keeps every read after an initialization",
    fix: "assign the binding first, or initialize it in the `let` if a value exists at declaration time",
    example:
      "cannot use 'x': it is not assigned yet — a 'let x: ...' binding starts unassigned and reads only after its first assignment",
    repro: {
      source: "fn main() -> i32 { let x: i32; let y = x + 1; y }",
    },
  },
  {
    code: "E0216",
    name: "match-pattern-error",
    phase: "type checker",
    family: "match & patterns",
    summary:
      "match scrutinee/guard/arm errors, non-exhaustive matches, unreachable or malformed patterns, destructuring",
    cause:
      "a `match` breaks the pattern law — no arm covers a scrutinee variant (the match is not exhaustive), the arms' columns are each jointly covered while no value is (every arm covers part of the cross product, no arm covers the value the message names), an arm can never fire, a pattern misfits its scrutinee's shape, or a destructuring targets a non-tuple",
    fix: "add arms for the missing variants the message names (or a catch-all `_ =>`), and make each pattern's shape and bindings match the scrutinee",
    example:
      "match on P is not exhaustive: no arm covers P { a: true, b: true }; add a total struct pattern or a catch-all '_ =>'",
    repro: {
      source:
        "struct P { a: bool, b: bool }\nfn f(p: P) -> i32 { match p { P { a: true, b: false } => 1, P { a: false, b: true } => 2 } }\nfn main() -> i32 { 0 }",
    },
  },
  {
    code: "E0217",
    name: "mut-self-law",
    phase: "type checker",
    family: "the one mutability law (writes through a binding)",
    summary:
      "a write through a binding whose root is not mutable. Mutability is a property of the binding, and every write through one requires `let mut` (or a `mut` parameter): a `mut self` call whose receiver is not a mutable place (a `let mut` binding, or a chain of field, index and `get` steps over one) — call results and literals (the fresh value's only reference dies at the statement end), a step through a slice view's element read (a view hands out fresh references into a frozen region), a step into a moved value, immutable roots, and constant roots (a constant's name answers its static value and is not addressable for writing — over a value struct or inline enum the members ride back out through the receiver's place, which the constant cannot be); a builtin mutator (`push`, `pop`, `set`, `setUnchecked`, `insert`, `removeAt`, `clear`, `truncate`, `add`, `remove`, the SIMD `store*` windows) or an index write (`a[i] = v`) whose receiver's root binding is a `let`, or a fresh temporary the write would die in — the same law as `mut self`, with the offending method named; the operator-trait impl methods (the operator laws pin by-value `self`); a method value of a mut method whose receiver breaks the place law (a root that is not a `let mut` binding, an immutable root, a parameter root, or a group receiver — a value struct's or inline enum's members have no cell to capture, so the closure over the copy would lose the write); a closure capture of `self` in a mut body (struct captures move and the borrowed slot is never consumed); a whole-binding assignment to `self` inside a mut method of a heap struct (the borrowed view is never moveable) and a computed whole-variant assignment inside a boxed enum's mut method (the borrowed pointer must not move — spell the constructor form); a trait impl whose method's receiver mutability disagrees with the requirement it implements (`mut self` missing where the trait spells the mutating receiver, or spelled where the trait spells the plain by-value `self` — the dispatcher's ABI and the impl's must agree); and a mut call on a bare type parameter (the method must come from a bound)",
    cause:
      "a write goes through a binding whose root is immutable — a `mut self` call, a builtin mutator, or an index write over a `let` binding (or a fresh temporary, a slice element, a moved value or a constant the write would be lost through) — or a mut-method surface breaks its place law (a method value whose receiver is not a mutable binding root, a capture of `self`, a whole-`self` assignment that is not a constructor form, an impl whose receiver mutability disagrees with its trait, or a mut call on a bare type parameter)",
    fix: "declare the binding the write goes through mutable — the message names it: a local changes its declaration line to `let mut x`, a parameter spells `mut xs: T` on the header, a `for` variable spells `for mut x`; bind a refused receiver step or a constant receiver first (`let mut c = <the constant>; c.bump();`); spell the whole-variant assignment as the constructor form (`self = Lamp.Lit(7);`); make the impl's receiver agree with the trait's spelling; or take the method value from a `let mut` binding root — the message names the shape and its fix",
    example:
      "receiver of a mut call must be a mutable place: 'xs' is immutable, and 'push' writes through the caller's object — change its declaration to 'let mut xs'",
    repro: {
      source: "fn main() -> i32 { let xs = Array.new[i32](); xs.push(1); 0 }",
    },
  },
  {
    code: "E0218",
    name: "unboxed-twin-write",
    phase: "type checker",
    family: "the unboxed twin write law",
    summary:
      "a field or place write through a local whose value is the boxed twin an unboxed-element array handed out — `Array[S]` over a plain struct whose elements ride the inline strided storage: every index read over such an array boxes a fresh twin (the member words copied out, the heap-field handles dup'd), the `for` loop's element bind runs the same read once per iteration, and a mut-method call on the twin (or on a chain of the twin's own inline words) writes through it — so the write or the call mutates the twin alone and the element never sees it. A write or call through any other read's result stays legal: a boxed-array read hands out the shared element object the slot points at, a value-struct array read hands out the group copy the value law keeps, a clone is the explicit copy, a descent through the twin's heap-typed fields reaches shared pointees the write is visible in, and a pop hands out the retired element's own boxed value — its slot is beyond the new length, so the popped binding is the value's only home",
    cause:
      "the struct-array lever's storage change breaks the alias the spelling promises: a plain struct everywhere else is a reference type (`let y = p; y.f = v` mutates p's object), so `let mut x = a[i]; x.f = v` reads as an element write — but the lever's `a[i]` allocates a fresh boxed twin per read, the loop bind runs that read each iteration, and the borrowed receiver of a mut call IS the twin's object (a value receiver's write-back routes through the twin's own words), so the mutation lands in the copy and dies with it, and no path of the program can observe it; the supported mutation surface is the round-trip place, which the lowering spells as one get-box, the field write, and the set-decompose",
    fix:
      "write the round-trip place the message spells (`a[0].x = v` — the statement shape the write already has, addressed straight at the element), or make the copy explicit when a scratch value is what you meant (`let mut p = a[0].clone(); p.x = v;`); a whole-element store-back (`a[i] = x`) is the other way the twin's value returns. From the loop bind: take the loop's index bind (`for mut i, v in a`) and write the element in place inside the loop (`a[i].x = v`), or mutate a clone; from a mut-method call: write the element in place, or mutate an explicit copy and store it back (`let mut c = a[0].clone(); c.bump(); a[0] = c;`)",
    example:
      "cannot assign to 'p.x': 'p' holds the boxed twin the index read 'a[0]' handed out — an array whose element type stores inline boxes a fresh element per read, so this write mutates the twin and the array's element never sees it — write the element in place ('a[0].x = v'), or bind an explicit copy ('let mut p = a[0].clone();') when a scratch value is what you meant",
    repro: {
      source:
        "struct Point { x: i32, y: i32 }\nfn main() -> i32 {\n  let mut a: Array[Point] = Array.new();\n  a.push(Point { x: 1, y: 2 });\n  let mut p = a[0];\n  p.x = 5;\n  return 0;\n}",
    },
  },
  {
    code: "E0219",
    name: "key-type-law",
    phase: "type checker",
    family: "Map/Set key types",
    summary:
      "a Map key or a Set element that cannot key a hash table — the table stores a deep copy of a composite key and synthesizes the hash, the equality and the copy walks for it, so a type without such a walk refuses with its own reason: a float member (a float's bit pattern is not its value), a user `impl Eq` (the impl's equality and the field-walk hash could disagree), a self-referential shape (no bounded walk), `dyn`, closures, collections, `Weak`, slices, `V128` and `unit`",
    cause:
      "the Map key or Set element is not a KEY type — the primitive leaves (string, the integer widths, char, bool), `Bytes`, or a composite whose every member is itself a key type; anything the synthesized hash walk cannot prove deterministic refuses, each shape with its own reason named in the message",
    fix: "key the table with a type the walk can hash — a string, an integer, `Bytes`, or a composite over those — or wrap the offending member in a form the law accepts; the message names the exact member that refused",
    example:
      "Map keys: 'f64' cannot be hashed — a float's bit pattern is not its value (0.0 and -0.0 compare equal, NaN is not even equal to itself)",
    repro: {
      source:
        "fn main() -> i32 {\n  let m: Map[f64, i32] = Map.new();\n  return 0;\n}",
    },
  },
  {
    code: "E0220",
    name: "value-type-placement",
    phase: "type checker",
    family: "value-type placements", // the family extends to fixed arrays ([T; N], the same inline-group law)
    summary:
      "an inline group of wasm locals used where it cannot travel: a `value struct` as a `dyn Trait` payload (the box stores one reference), as a `Map`/`Set` value (slots are reference-sized; a value struct still keys a table — the key law, E0219, boxes the group member-wise), inside `Weak[T]` (a weak reference needs a heap object), across the `pub fn` export / `extern` boundary unless the build states `[abi] canonical = \"flat\"` (the flat wire carries the group member-wise — the wasm multi-value ABI flattens a group result into one wasm value per member), or as a field of a `#[repr(packed)]` struct (the packed law has no 16-byte width) — and the SIMD `V128` vector (the raw surface or one of the six lane-typed family primitives, `F32x4` and friends) in the placements its pure-value law still refuses: a `Map`/`Set` slot, a packed struct field, a `Weak` inner, a `dyn` box, or the host boundary — a pure value type (like f64) that never lives on the heap or behind a pointer. Field layout admits the 16-byte slot: an `Array` element (a vector rides as the one-member group, one 16-byte slot per element at stride 16), a closure capture, an enum variant payload, a struct field and a tuple element ride the group layouts: one packed group per array slot with no header and no RC word, the env object's capture span packing the captured member words. Function and closure returns are not carriers. Each diagnostic names its carrier and the workaround; the family also refuses heap-typed or self-referential fields in a value struct's own declaration (the eligibility law), a generic value struct instantiated at a heap type argument, and a fixed array over 8192 laid-out elements (the width law — one declared wasm local per element per copy, and the engines cap a function at 50000 declared locals; nested arrays count flattened, so the law judges the laid-out total; the heap `Array.new(N, v)`/`Bytes` spellings are the cure, and the frame-budget backstop E0400 refuses what several lawful arrays sum to in one function)",
    cause:
      "an inline group is placed where its wasm-local representation cannot travel — the carrier (a dyn box, a Map/Set value slot, a weak inner, a packed span, a boundary without the flat policy) holds one reference-sized word or a heap pointer, not the group; the SIMD vector is the one-member group of the same law, refused wherever the slot is a reference-sized word or the wire is the host's; a fixed array over the width ceiling would ride its frame as more declared locals than a function may carry",
    fix: "use the workaround the diagnostic names — box the value in a heap struct for the dyn box and the Map/Set value sides, key the table by the group (E0219's member-wise boxing) instead of storing it as a value, flatten the fields into scalars at the host boundary or state `[abi] canonical = \"flat\"`, keep a SIMD vector in a local, a parameter, a return, a struct field, or an `Array` element, and build a too-wide fixed array's bulk data on the heap with `Array.new(N, v)` or `Bytes`",
    example:
      "collections cannot hold 'Point': a value struct is an inline group of wasm locals and collection slots are reference-sized words — use a plain struct, or store the fields separately",
    repro: {
      source:
        "value struct Point { x: i32 }\nfn main() -> i32 {\n  let m: Map[i32, Point] = Map.new();\n  return 0;\n}",
    },
  },
  {
    code: "E0221",
    name: "fixed-array-index",
    phase: "type checker",
    family: "fixed-array indexing",
    summary:
      "a fixed array's index the compiler can already judge, or cannot lower: an out-of-range literal (the check is a compile-time law — a literal the compiler knows the answer for never reaches a runtime trap) or a runtime index whose receiver serves neither lowering (a long local group: a group of wasm locals has no address and no compact dispatch past 16 elements — iterate with `for v in arr`, move the data under a heap object, or copy to a heap array with `arr.toArray()`; a runtime index on a short group or on a heap-object field compiles and traps instead)",
    cause:
      "a fixed array `[T; N]` is indexed by a literal outside `0..N-1` (the compile-time law), or by a runtime expression whose receiver is a longer local group — the one storage shape neither runtime path addresses",
    fix: "index with a literal inside the declared range, iterate with `for v in arr`, move the array under a heap object (a struct field) when the index is computed at length, or copy to a heap array with `arr.toArray()`",
    example:
      "fixed-array index 3 is out of range for '[i32; 3]': valid indexes are 0..2, and the check is a compile-time law (E0221) — a literal the compiler can already judge never reaches a runtime trap",
    repro: {
      source:
        "fn main() -> i32 { let a: [i32; 3] = [1, 2, 3]; a[3] }",
    },
  },
  {
    code: "E0222",
    name: "slice-law",
    phase: "type checker",
    family: "slice laws",
    summary:
      "a slice view `Slice[T]` used where its borrowing three-i32 representation cannot travel, or a view whose owner cannot protect it: a returned view whose root owner is not one of the returning function's PARAMETERS (the parameter law — a view over a local dangles at return; the legal shape returns a view over a parameter, the caller's argument owning the region), a slice-typed closure return or fn value (no parameter discipline), a trait requirement or trait impl method (a view returned across a trait boundary dispatches through the dyn vtable, whose indirect call carries no borrow marks — the dispatch could not tell the caller which argument's region the view borrows, so the caller's move/drop law could not be derived; a value-struct or owning return crosses the vtable fine, a borrowing view cannot), as a closure capture or method value (the env object may outlive the owner's scope), as a `dyn Trait` box, an `Array`/`Map`/`Set` element (a key is refused by the key law instead, E0219, naming the view's own reason), an enum payload (Option/Result included — the iterator's own `Option[Item]` included, so `type Item = Slice[i32]` refuses at `next`'s signature and an iterator cannot yield a view), a `Weak[T]` inner, a struct field, the `pub fn` export or `extern` boundary, or `Slice[T]` itself as a slice element (no creator); also a view taken of anything but an `Array[T]`/`Bytes` binding or another slice (a call result or field path has no binding whose scope the view can live inside), a temporary passed where the callee's returned view borrows it (the region a temporary owns is dropped when the call returns), a view created inside a loop over a binding declared outside it (the next iteration reads a moved binding), an assignment of a view into a binding whose scope is shallower than the owner's (the outlives law), and literal construction (`Slice[i32] { ... }` — a slice is built by slicing)",
    cause:
      "a slice view is placed where its borrowing three-i32 representation cannot travel, or created where no owner's scope can protect it for the view's whole life — local-rooted returns, captures, boxes, collection slots, payloads, fields, boundaries and the markless dyn vtable all outlive or misplace the borrow",
    fix: "keep the view where the owner can see it — return a view over a parameter (take the region as a parameter and slice it), bind a call's region to a name before passing it where a returned view borrows it, copy with `toArray()` when a value must travel, take views only of `Array[T]`/`Bytes` bindings, and dispatch trait methods statically through a generic bound (`fn f[T: Trait](...)`) whose monomorphized call sites the slice-return law checks",
    example:
      "cannot return 'Slice[i32]' over the local 'xs': the binding lives in this function's own frame, and its scope ends at return — the view would dangle. The parameter law: a function may return a view only when the view's root owner is one of its PARAMETERS, whose caller argument owns the region; take the region as a parameter and slice it here",
    repro: {
      source:
        "fn f() -> Slice[i32] {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  return xs[0..1];\n}\nfn main() -> i32 { 0 }",
    },
  },
  {
    code: "E0223",
    name: "inline-enum-placement",
    phase: "type checker",
    family: "inline enums",
    summary:
      "an inline enum value (an enum whose every payload is a non-heap type and whose widest variant fits a tag word plus two payload words — `Option[i32]`, a payload-less flag enum, an enum over value structs) is placed where the inline representation cannot live: a `Map` value or a `Set` element (those slots are reference-sized words; an `Array` slot rides the inline element layout — one packed group per element, no header, no RC word), a `dyn Trait` box (the box stores one reference), or an export/extern boundary unless the build states `[abi] canonical = \"flat\"` (the flat wire carries the group — the variant tag plus the payload words, the wasm multi-value ABI)",
    cause:
      "an enum on the inline layout is a group of scalar wasm locals — a tag word and payload words — so every placement that would box it or embed it in an RC-managed slot is refused (the array element, the closure capture and the enum payload embed the group member-wise instead)",
    fix:
      "box the value the placement needs: hold it in a plain (heap) struct and store the struct (`Map[i32, BoxedOpt]` over `struct BoxedOpt { v: Option[i32] }`), or keep the enum boxed by giving some variant a heap payload",
    example:
      "collections cannot hold 'Option[i32]': an inline enum is a group of scalar locals (a tag word plus payload words) that never lives on the heap and collection slots are reference-sized words — store a plain struct that holds the value instead ('Map[i32, BoxedOpt]' over 'struct BoxedOpt { v: Option[i32] }'; an Array slot rides the inline element layout)",
    repro: {
      source:
        "fn main() -> i32 {\n  let m: Map[i32, Option[i32]] = Map.new();\n  return 0;\n}",
    },
  },
  {
    code: "E0224",
    name: "collection-type-info",
    phase: "type checker",
    family: "collection construction without type information",
    summary:
      "a collection is built with no type information anywhere at the site: `Array.new()` or `Array.new(n)` with no `Array[T]` expectation, the bare `Map.new[K, V]()`-less `Map.new()` / `Map.new(n)`, `Set.new()` / `Set.new(n)`, an empty array literal `[]`, or an empty map literal `{}` — nothing names the element (or key and value) type, so nothing can be allocated. Nothing defaults silently to i32: the type arguments, a fill value, or an annotation must name the type",
    cause:
      "the constructor or empty literal sits where no expectation types it — the binding carries no annotation, the call position names no `Array[T]`/`Map[K, V]`/`Set[T]`, and no fill value or explicit type-argument list spells the element type",
    fix:
      "name the type at the site: write the explicit type arguments (`Array.new[i32]()`, `Map.new[string, i32]()`), build the array from a fill value (`Array.new(count, fill)` — the fill's type decides), or annotate the binding (`let xs: Array[i32] = Array.new();`, `let m: Map[string, i32] = {};`)",
    example:
      "Array.new has no type information: collections do not default to i32 — write 'Array.new[C]()' with the element type, 'Array.new(count, fill)' to fill it, or annotate the binding ('let xs: Array[i32] = Array.new()')",
    repro: {
      source: "fn main() -> i32 { let xs = Array.new(); return 0; }",
    },
  },
  {
    code: "E0225",
    name: "call-mismatch",
    phase: "type checker",
    family: "calls & overloads",
    summary:
      "call errors: not-callable values, undefined functions, argument counts and types, overload resolution, variadic call sites, builtin and enum-constructor calls",
    cause:
      "a call does not fit any callable — the value's type is not callable, the function is not defined, the argument count or a type misfits, a variadic call's gathered tail breaks its rest parameter's element law (every gathered argument carries one homogeneous element type; a spread source must be an Array or a Slice of it), or no overload (and no widening path) matches",
    fix: "match the callee's signature the message spells — correct the arity, the argument types, or pick the overload explicitly; at a variadic call make every gathered argument carry the rest's element type (annotate or convert the odd one out)",
    example:
      "no overload of 'min' takes 3 argument(s); declared as 'min(i32, i32) -> i32', 'min(f64, f64) -> i32'",
    repro: {
      source:
        "fn min(a: i32, b: i32) -> i32 { a }\nfn min(a: f64, b: f64) -> i32 { 0 }\nfn main() -> i32 { min(1, 2, 3) }",
    },
  },
  {
    code: "E0226",
    name: "inference-failure",
    phase: "type checker",
    family: "type inference",
    summary:
      "the checker cannot pin a type parameter: a generic call's parameter appears in no argument, a generic struct literal's arguments are not derivable from its fields, a generic enum variant's arguments are not derivable from its payload, a generic declaration's parameter appears in no member type (a projection names its head — 'Array[T.Store]' names 'T' — and a 'phantom'-marked parameter is exempt by declaration), a variadic call's rest element appears in no gathered argument (an empty tail infers nothing), or the arguments contradict each other (or an explicit type argument) mid-unification",
    cause:
      "inference binds each type parameter from the call's arguments (or a struct literal's fields, or an enum variant's payloads — a variadic call's rest element from every gathered argument); when a parameter never touches one of those, or two of them pin it to different types, the checker has no honest answer — the parameter appears only in the result, or the written arguments disagree; a declaration's parameter the fields never name (directly or through a projection's head) and no `phantom` mark excuses leaves every construction without a sample to infer it from",
    fix: "pass the type argument explicitly at the call (`make[T](...)`) or annotate the binding; for a generic struct or enum give the annotation that mentions the type (`let p: Pair[i32] = ...`); make a declaration's parameter appear in at least one member type (a projection counts — 'data: Array[T.Store]' names 'T') or mark it 'phantom' in the parameter list and spell its type argument at every construction",
    example:
      "cannot infer type parameter 'T' at this call; pass it explicitly — write 'make[T](...)' — or annotate the arguments",
    repro: {
      source:
        "fn make[T]() -> T { return 0; }\nfn main() -> i32 { return make(); }",
    },
  },
  {
    code: "E0227",
    name: "explicit-type-arguments",
    phase: "type checker",
    family: "explicit type arguments",
    summary:
      "an explicit type-argument list written where it misfits: a call site's list (`f[T](x)`, `mod.f[T](x)`, `Map.new[K, V]()`, `Result.Err[T, E](e)`) whose count does not match the callee's type parameters or whose callee takes none (a non-generic function, an overload set, a bare builtin constructor or builtin function, a method, a concrete enum's variant, a type name used as a callee, a plain variable whose brackets meant an index — the refusal returns the parenthesized index-then-call spelling); a TYPE EXPRESSION whose brackets misfit (`Option[i32, i64]`, a user-generic type with the wrong count, a generic type used bare, a type parameter written with arguments, a struct literal's `[...]` group, a function name used as a value without a call); an index written where type arguments were meant (the hint returns the generic-call spelling); and explicit arguments that conflict with what inference pinned",
    cause:
      "the `[...]` type-argument syntax is written at a site whose callee or named type takes none, takes a different count, or cannot carry a list at all — every type parameter's answer comes from the call's arguments or the written annotation, so a list belongs only where inference fails and only with exactly the declared count",
    fix: "drop the type-argument list where the callee or type takes none, write exactly the parameter count the generic callee or type declares, spell the qualified form at a bare variant (`Option.Some[T](...)`), call the generic function instead of using it as a value, and annotate or infer instead of listing arguments at a non-generic call",
    example: "function 'id' expects 1 type argument(s), found 2",
    repro: {
      source:
        "fn id[T](x: T) -> T { x }\nfn main() -> i32 { return id[i32, i32](1); }",
    },
  },
  {
    code: "E0228",
    name: "generic-declaration-error",
    phase: "type checker",
    family: "generic declarations & methods",
    summary:
      "the generic machinery's declaration and instantiation laws: a duplicate type parameter, a parameter that shadows a known type name (on a fn, a struct or an ext block — a method's own parameters may shadow nothing of their owner), a trait impl method declaring its own type parameters against a concrete requirement signature (a generic requirement is served by the impl method's own parameters — the trait-method-parameters law), and a generic instantiation that recurses without converging (the depth limit or the mangled-name length limit)",
    cause:
      "a generic declaration breaks its shape law — type parameters must be fresh names nothing else owns, a trait impl's method must match the trait's requirement signature (its own parameters serving a generic requirement, none against a concrete one), or the program instantiates recursively without bound so no finite instance set exists",
    fix: "rename the offending parameter, match the trait's requirement signature (declare the impl method's own parameters for a generic requirement, drop them for a concrete one) or move the method into an inherent impl or an ext block, or break a runaway recursion by making the recursion's types concrete at a finite depth",
    example:
      "method 'get' declares type parameter 'T', shadowing the impl's own parameter of the same name — the two families must stay nameable apart; rename the method's parameter",
    repro: {
      source:
        "struct P[T] { v: T }\nimpl P[T] { fn get[T](self) -> T { return self.v; } }\nfn main() -> i32 { let p: P[i32] = P { v: 1 }; return p.get(); }",
    },
  },
  {
    code: "E0229",
    name: "closure-inference",
    phase: "type checker",
    family: "closure inference",
    summary:
      "a light `=>` closure whose bare parameters cannot take a type: no expected fn type exists at the site and the body pins nothing (a parameter no use gives a type to, two uses naming two different types, a receiver method no builtin surface carries), or the expectation the site carries is not a fn type",
    cause:
      "the `=>` spelling takes its parameter types from the expected fn type where one exists (a parameter annotation, a call's declared parameter); without one, the body's own uses must agree — a binary or comparison operand beside a typed operand, the parameter as a method-call receiver racing the concrete builtin surfaces in the table's order, the tail's own type for the return — and a parameter no use pins, two uses disagreeing on one type, or a method no builtin surface carries leaves the type unnamed; the body never checks, so the refusal is the closure's one diagnostic and a call on the refused binding stays silent",
    fix: "write the typed form `fn(x: T) -> R { ... }` where the closure is bound, or give the binding the fn-type annotation the expectation needs; make the body's uses of the parameter agree on one type",
    example:
      "closure parameter 'x' has nothing to pin its type — no use in the body gives it a type; write the typed form 'fn(x: T) -> R { ... }' or bind the closure where a fn type is expected",
    repro: {
      source:
        "fn main() -> i32 {\n  let f = fn(x) => x;\n  return f(1);\n}",
    },
  },
  {
    code: "E0230",
    name: "closure-capture-error",
    phase: "type checker",
    family: "closures & captures",
    summary:
      "closure rules: capture/move violations into closures and method values, closure return and parameter errors",
    cause:
      "a closure breaks the capture law — a binding is moved into a closure the loop body would run again (`cannot move 'x' into a closure inside a loop`), a method value moves its receiver twice, or the closure's parameters or return misfit its expectation",
    fix: "capture by the law the message names — copy the value into a per-iteration local before the closure, or re-shape the closure's signature to its expectation",
    example:
      "cannot move 'xs' into a closure inside a loop; 'xs' is declared outside the loop body and would be read again after being moved",
    repro: {
      source:
        "struct Point { x: i32 }\nfn main() -> i32 {\n  let xs = Point { x: 1 };\n  let mut total = 0;\n  for i in 0..3 {\n    let f = fn() -> i32 { return xs.x; };\n    total += f();\n  }\n  return total;\n}",
    },
  },
  {
    code: "E0231",
    name: "trait-impl-error",
    phase: "type checker",
    family: "traits, impls & methods",
    summary:
      "trait declarations and bounds, impl conformance, dyn trait objects, method resolution, the receiverless members (a member's impl spells the receiver shape its trait spells, and the call through a bounded type parameter resolves the impl's member — never a concrete type's), operator-overload impls, the synthesized deep copy",
    cause:
      "a trait law breaks — an impl misses a required method or misfits its signature (the receiver shape included: an impl hangs a receiver on a member its trait spells receiverless, or drops the receiver its trait spells), a `dyn` object carries the wrong shape (a trait carrying a receiverless member keeps its dispatch compile-time and takes no object form), a method (or operator overload) cannot resolve — including a receiverless member called on a concrete type or through a parameter no bound provides it, and a value call on a member that takes no receiver — a `.clone()` lands on a type the deep-copy law never covers (the receiver itself is a closure or function value, a `Weak`, a slice or a trait object, or a member of the receiver's shape refuses the walk — that refusal names the member and the two ways out: a user `impl Clone`, or another member type), an operator impl targets a type whose operator surface the compiler owns (the scalar and family-typed primitives keep their built-in operators — V128 is the one widening, the raw vector carrying no builtin operators to shadow; the compare pair refuses for it too, since a SIMD compare answers the family's lane mask, not bool), or it targets a builtin container, which keeps the compiler's own operator surface (the record that moves the container case must answer aliasing and the deep-compare question first), or a reserved trait name is re-declared",
    fix: "conform the impl to the trait: declare the missing methods with the trait's signatures, the receiver shape spelled exactly as the trait spells it, and keep the impl header's trait and target types plain; call a receiverless member through a bounded type parameter ('T.zero()'), never on a value or a concrete type",
    example: "missing method 'area' in impl 'Shape' for 'Circle'",
    repro: {
      source:
        "trait Shape { fn area(self) -> f64; }\nstruct Circle { r: f64 }\nimpl Shape for Circle { }\nfn main() -> i32 { 0 }",
    },
  },
  {
    code: "E0232",
    name: "from-conversion-impl",
    phase: "type checker",
    family: "the conversion impls (From, TryFrom)",
    summary:
      "a conversion impl violates its header law. `impl From[S] for T { fn from(s: S) -> T }` — the conversion surface `?` consults to lift one error type into another and `s as T` consults for every pair the scalar cast table does not own — and `impl TryFrom[S] for T { fn tryFrom(s: S) -> Result[T, E] }` — the fallible surface `s as? T` consults, answering the impl's own `Result[T, E]` — each carries: exactly one source type argument on the trait name (`From[S]`), a concrete target after `for` (a user struct or enum, or a scalar prim, string or Bytes the project provides a conversion for), exactly one conversion method spelled as the law spells it (no `self`), the pair defined once, and no generic-parameter form (each instantiation names its own concrete pair). A pair the scalar cast table owns refuses — the built-in law wins where both apply (`impl From[i64] for i32` cannot shadow `x as i32`), a target with no conversion surface refuses (an array, a map, a slice), and a user `trait From` or `trait TryFrom` declaration is refused — the names are the compiler's",
    cause:
      "a conversion impl breaks its header law — the source argument is missing or duplicated, the target is generic or names a shape with no conversion surface, the pair is one the scalar cast table already owns, the method misfits its one-parameter no-self shape (or spells the wrong name, or answers the wrong type), the pair is declared twice, or `From`/`TryFrom` itself is re-declared",
    fix: "write the header exactly as the law spells it — `impl From[S] for T { fn from(s: S) -> T { ... } }` or `impl TryFrom[S] for T { fn tryFrom(s: S) -> Result[T, E] { ... } }` with a concrete target and a pair the cast table does not own, once per pair",
    example:
      "the 'from' method takes exactly one non-self parameter: write 'fn from(e: ParseErr) -> NetErr' — it is a conversion function, not a method call",
    repro: {
      source:
        "struct ParseErr { n: i32 }\nstruct NetErr { n: i64 }\nimpl From[ParseErr] for NetErr {\n  fn from(self) -> NetErr {\n    return NetErr { n: 1 };\n  }\n}\nfn main() -> i32 { 0 }",
    },
  },
  {
    code: "E0233",
    name: "drop-impl-law",
    phase: "type checker",
    family: "the drop hook (`impl Drop`)",
    summary:
      "an `impl Drop for S` — the destructor hook the runtime's disposal walk calls when a value's strong count reaches zero, before the memory returns to the free list — violates its header law: the target must be a concrete heap struct (a value struct is an inline group of scalars with no heap identity, an enum rebuilds its variants rather than mutating them, a primitive or a slice has no hook surface, and a generic type's parameter form has no concrete def to record the hook on), and the block carries exactly one method spelled `fn drop(mut self)` with no other parameters and no return value (the plain-`self` spelling would hand the hook an owned reference and release the object the walk still owns); a generic-parameter impl form is refused (each instantiation names its own impl), and `dyn Drop` has no trait-object form (the vtable forwards the payload by value; E0231)",
    cause:
      "an `impl Drop` breaks its header law — the target is not a concrete heap struct, the block carries a method other than the one `drop` hook, the receiver is not `mut self`, the hook declares a return value, or the impl targets the generic parameter form",
    fix:
      "target a concrete heap struct and carry exactly one `fn drop(mut self)` with no return value — the body's effect is the point; per-instantiation hooks need one impl each",
    example:
      "cannot impl 'Drop' for value struct 'Point': a value struct is an inline group of scalars — it is never on the heap, so its strong count never reaches zero and no hook can run; make 'Point' a plain (heap) struct, or move the cleanup into a method the code calls explicitly",
    repro: {
      source:
        "value struct Point { x: i32 }\nimpl Drop for Point {\n  fn drop(mut self) {\n    println(\"gone\");\n  }\n}\nfn main() -> i32 { 0 }",
    },
  },
  {
    code: "E0234",
    name: "trait-impl-extra-method",
    phase: "type checker",
    family: "trait impl membership",
    summary:
      "a trait impl declares a method the trait does not require. The trait is the whole contract — an impl carries exactly the trait's requirements and nothing else (the operator traits' one method, From's `from`, Show's `show`, the json tree's `toJson`/`fromJson`) — so the extra method is refused at the impl (concrete and generic alike), is not registered on the type, and a call site spelling it reads the ordinary no-method diagnostic",
    cause:
      "an `impl Trait for Type` block (or a generic trait impl template `impl Trait for Type[T]`) carries a method outside the trait's requirement set — it would register a callable nothing contracts for, and on a generic impl it would materialize per instantiation with no requirement signature to conform to",
    fix:
      "move the method into an inherent `impl Type` block (or `impl Type[T]` for a generic type), where it is an ordinary method of the type; the trait impl keeps exactly the trait's requirements",
    example:
      "method 'extra' is not a requirement of trait 'Eq2'; a trait impl carries exactly its trait's requirements ('eq2') — move 'extra' into an inherent 'impl P'",
    repro: {
      source:
        "struct P { x: i32 }\ntrait Eq2 { fn eq2(self, other: P) -> bool; }\nimpl Eq2 for P {\n  fn eq2(self, other: P) -> bool { self.x == other.x }\n  fn extra(self) -> i32 { self.x * 2 }\n}\nfn main() -> i32 { 0 }",
    },
  },
  {
    code: "E0235",
    name: "unbound-associated-member",
    phase: "type checker",
    family: "associated types and consts",
    summary:
      "an impl that omits (or invents, or duplicates) a binding for one of its trait's associated members — `type Item;` / `const CAP: i32;` are requirements the impl answers with `type Item = i32;` / `const CAP: i32 = 64;`",
    cause:
      "a trait declared an associated type or const (`type Item;`, `const CAP: i32;`) and an `impl` of that trait does not bind it, binds a name the trait does not declare, binds one member twice, declares an associated const of a non-integer type, or carries an associated binding in an impl that declares no trait at all — the projection (`T.Item`, `[f32; T.CAP]`) reads the binding the impl makes, so an unbound member leaves every use site without an answer",
    fix: "bind the member in the impl with the impl-side spelling — `type Item = <the type>;` or `const CAP: <type> = <value>;` — drop the binding if no trait declares it, and keep one binding per member",
    example:
      "unbound associated type 'Item' in impl 'Iter' — the trait requires it, so every impl binds it: write 'type Item = <the type>;' in this impl",
    repro: {
      source:
        "trait Iter { type Item; fn next(mut self) -> Option[Item]; }\nstruct Counter { n: i32 }\nimpl Iter for Counter { fn next(mut self) -> Option[i32] { None } }\nfn main() -> i32 { 0 }",
    },
  },
  {
    code: "E0236",
    name: "impl-ownership-error",
    phase: "type checker",
    family: "impl ownership & extension methods",
    summary:
      "the impl-ownership and ext-header laws: an inherent impl written outside the type's own module (the reader of one module resolves every inherent call from the type's own source), a trait impl of a user trait written in a third module (the orphan rule — the trait's module or the type's), an ext block whose target names no user struct or enum or builtin container (the containers 'Array', 'Map', 'Set' and 'Bytes' take ext blocks; the primitives, string, Slice and Option/Result refuse — their surfaces are compiler-owned and total), whose header fixes a type parameter (an ext takes the type's parameter form whole — `ext[T] List[T]` — because a parameterized instance is a specialization and specialization belongs to the inherent impls), or an ext method whose name the target's own surface already declares (the type's impls, and on a builtin container the builtin method vocabulary — such a name would sit behind the dispatch that wins the lookup and never answer)",
    cause:
      "the cross-module method surface needs one owner per name: an inherent impl is the type's own module's law, a trait impl may sit only beside its trait or its type, an ext block extends a user type or a builtin container from any module but never specializes it, and an ext method cannot shadow a method the target's own surface (its impls, or the builtin vocabulary) already declares",
    fix: "move the impl into the module that owns the type (or the trait), or spell the method as an ext block (`ext[T] List[T] { ... }`; on a builtin container write `ext[T] Array[T] { ... }`) — and rename the ext method when the target's own surface already declares that name",
    example:
      "an inherent impl of 'pair.Pair' must be written in the type's own module 'pair' — this block sits in the root module; move the block into pair's source, or spell the method as an 'ext' block (an ext adds methods to a type from any module)",
    repro: {
      source:
        'import "pair";\nimpl pair.Pair { fn sum(self) -> i32 { return self.a + self.b; } }\nfn main() -> i32 { let p = pair.Pair { a: 1, b: 2 }; return p.sum(); }',
      files: {
        "pair.rho": "pub struct Pair { a: i32, b: i32 }",
      },
    },
  },
  {
    code: "E0237",
    name: "impl-bound-not-carried",
    phase: "type checker",
    family: "impl block bounds",
    summary:
      "a call, method or member of an impl block that declares its own bounds resolves only where the instance's type argument carries them: the call's argument implements none of the bound's traits (or binds a constrained associated type differently), so the block is no candidate for the instance; the refusal names the missing bound and the block",
    cause:
      "an impl block may bound a type parameter the declaration leaves free (`impl[T: Dtype] NdArray[T] { ... }`) — the declaration's own bounds still hold and the block's are additional, and a member of the block is a candidate for an instance only where the instance's argument carries the block's bound. A call whose argument does not carry it (no impl of the bounding trait for that argument) matches no declaring impl that resolves: bounds never specialize, so the bounded block and an unbounded one are distinct candidate sets joined only by the method-name law",
    fix:
      "implement the bound's trait for the argument type beside the block (the ordinary `impl Trait for Type`), or call the member on an instance that carries the bound; the coherence law keeps one impl of one trait per type head whatever its bounds, so the fix is an impl for the missing argument, never a second block",
    example:
      "the call's instance does not carry the bound the block needs: 'Cell' does not implement 'Dtype', so 'impl[T: Dtype] NdArray[T]' — which declares 'loadWindow' — is no candidate for this instance (its members resolve only where the type argument carries the block's bound); implement 'Dtype' for 'Cell' beside the block, or call a method of a block whose bound holds",
    repro: {
      source:
        "trait Dtype {}\nstruct Cell {}\nstruct NdArray[T] { v: T }\nimpl[T: Dtype] NdArray[T] {\n  fn loadWindow(self) -> i32 { return 0; }\n}\nfn main() -> i32 {\n  let a = NdArray[Cell] { v: Cell {} };\n  return a.loadWindow();\n}",
    },
  },
  {
    code: "E0238",
    name: "index-overload-trap-answer",
    phase: "type checker",
    family: "the index overload surface",
    summary:
      "an `impl Index` member whose answer is a `Result` or an `Option` — the one refusal that holds for every index form (the bracket's required `get`, its `set`, and every further `get`/`set` overload the impl declares beside the required pair)",
    cause:
      "`t[i]` is the trapping read: the trait's required `get` answers the associated `Item` and traps out of range, so the index surface exists to answer the element, never a maybe — an overload answering `Result` or `Option` would hand the bracket a failure shape the trap law refuses, and a read that may fail is an ordinary method the type's author writes under its own name (`tryGet(i) -> Option[Item]`, `getOr(i, fallback)`), never an index form",
    fix:
      "answer the overload with the element type it stores (or the value the impl computes) and spell the non-trapping read as an ordinary method under its own name — `tryGet(...) -> Option[...]` or `getOr(i, fallback)` — which the bracket never reaches",
    example:
      "an Index impl's 'get' cannot answer 'Option[i32]': no overload of an index form answers Option — the bracket's read is the trapping one ('t[i]' traps out of range, and the required 'get' answers the trait's 'Item', never an 'Option'), and a read that may fail is an ordinary method this type's author writes under its own name ('tryGet(...) -> Option[...]', 'getOr(i, fallback)')",
      repro: {
        source:
          "struct Grid { cells: Array[i32] }\nimpl Index for Grid {\n  type Item = i32;\n  fn get(self, i: i32) -> i32 { return self.cells[i]; }\n  fn set(mut self, i: i32, v: i32) { self.cells[i] = v; }\n  fn get(self, i: i32, j: i32) -> Option[i32] { return None; }\n}\nfn main() -> i32 { 0 }",
      },
    },
  {
    code: "E0300",
    name: "export-boundary",
    phase: "the module boundary (ABI) and capabilities",
    family: "export boundary",
    summary: "a `pub fn` export violates the export contract",
    cause:
      "a root file's `pub fn` — the compiled module's export surface — takes or returns a type the host ABI does not carry (the scalars, bool, char, string, Bytes, the boundary's arrays, the tuples and the element-walking collections cross)",
    fix: "keep the exported signature inside the boundary's type set, or pass the value as one of the carried shapes (an `Array[byte]`, a string, a `Map` keyed by a boundary key kind)",
    example:
      "exported function 'f' takes a 'Array[Array[i32]]' parameter — exported parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes, Array[byte], the typed scalar arrays (Array of i32, i64, f32, f64, bool or char), Array[string], Array over an exported struct, structs, tuples, enums, Option, Result, Map and Set so far",
    repro: {
      source:
        "pub fn f(m: Array[Array[i32]]) -> i32 { 0 }\nfn main() -> i32 { 0 }",
    },
  },
  {
    code: "E0301",
    name: "extern-boundary",
    phase: "the module boundary (ABI) and capabilities",
    family: "extern boundary",
    summary: "an `extern` declaration violates the host ABI boundary",
    cause:
      "an `extern` declaration takes or returns a type the host ABI does not carry — the parameter side keeps the same set the export boundary does (scalars, string, the buffer kinds, the typed scalar arrays, the element-walking collections and the composite kinds, the shape spelled in the section), the result side stays flat (a rich result is a pointer the host allocates, and no composite mapping answers one)",
    fix: "keep the extern's signature inside the boundary's type set, or bridge the rich value through `Array[byte]`/`string` in the host shim",
    example:
      "extern 'f' takes a 'Array[E]' parameter ('xs') — extern parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes, Array[byte], the typed scalar arrays (Array of i32, i64, f32, f64, bool or char), Array[string], Array over an exported struct, structs, tuples, enums, Option and Map/Set so far",
    repro: {
      source:
        'pub enum E { A(string) }\nextern "env" fn f(xs: Array[E]);\nfn main() -> i32 { 0 }',
    },
  },
  {
    code: "E0302",
    name: "export-attribute",
    phase: "the module boundary (ABI) and capabilities",
    family: "the #[export] attribute",
    summary:
      "a `#[export]` attribute is misplaced: the item it marks is not `pub`, the item kind has no export slot (a trait, a constant, an extern, an impl or trait method), the marked type is generic (no concrete shape exists to record), or the JS-facing rename is not a legal, unreserved JavaScript identifier",
    cause:
      "`#[export]` marks the compiled module's host boundary — a pub fn exported to JavaScript, a pub struct or enum JavaScript can construct — and the mark refuses wherever that boundary cannot exist: a non-pub item, an item kind with no export slot, a generic type, or a rename that no declaration file could spell",
    fix:
      "make the marked item pub (the fix the language server offers), move the attribute onto a pub fn, struct or enum of the root module, or drop it; a rename must spell a legal JavaScript identifier outside the reserved words",
    example:
      "'Helper' carries #[export] but is not pub — #[export] marks the compiled module's host boundary, and only a pub item may cross it: make the type pub, or drop the attribute",
    repro: {
      source: "#[export]\nstruct Helper { n: i32 }\nfn main() -> i32 { 0 }",
    },
  },
  {
    code: "E0303",
    name: "export-name-collision",
    phase: "the module boundary (ABI) and capabilities",
    family: "export names",
    summary:
      "two of the compiled module's exports resolve to one JavaScript name — two `pub fn`s sharing a rho name is refused by the overload law first, so the collision is an `#[export(\"rename\")]` spelled over an existing rho name, or two renames spelled alike; the module's export section cannot carry two entries of one name",
    cause:
      "two exports answer to one JS name: a `#[export(\"jsName\")]` rename lands on a name another export already carries (its own rho name or another rename) — the wasm export section, the generated .d.ts and the glue each carry one entry per name",
    fix:
      "rename one of the two exports with a different #[export(\"…\")] spelling, or make one of them non-pub; every export needs a JavaScript name of its own",
    example:
      "'g' and 'f' both export as 'run' — one JavaScript name carries one export: spell #[export(\"…\")] on one of them to rename it, or make one of them non-pub",
    repro: {
      source:
        '#[export("run")]\npub fn f() -> i32 { 0 }\n#[export("run")]\npub fn g() -> i32 { 1 }\nfn main() -> i32 { 0 }',
    },
  },
  {
    code: "E0304",
    name: "export-closure-privacy",
    phase: "the module boundary (ABI) and capabilities",
    family: "the export closure (privacy)",
    summary:
      "a type an export's signature reaches — a parameter, a result, a field, an enum payload, an Option/Result inner, transitively — is not `pub`: every type the export closure crosses the host ABI with is named and shaped there (the section's records, the .d.ts and the glue spell it), so the private-in-public law holds on the whole path",
    cause:
      "an export's signature reaches a non-pub struct or enum through its composite members: the type would be named and shaped on the host boundary (the rho_abi section, the generated declarations) without being the module's declared surface",
    fix:
      "make the reached type pub (the language server offers the fix), or #[export] a pub type instead; the diagnostic spells the path that reaches it (decode → Image.pixels → …)",
    example:
      "exported function 'decode' returns a 'Image' whose export closure reaches 'Image', which is not pub — every type a module export crosses the host ABI with is named and shaped there, so it must be pub (the path Image): make 'Image' pub, or #[export] a pub type instead",
    repro: {
      source: "pub fn decode() -> Image { Image { w: 1, h: 1 } }\nstruct Image { w: i32, h: i32 }\nfn main() -> i32 { 0 }",
    },
  },
  {
    code: "E0305",
    name: "export-closure-boundary",
    phase: "the module boundary (ABI) and capabilities",
    family: "the export closure (the boundary)",
    summary:
      "a type an export's signature reaches carries a member that cannot cross the host boundary — a closure or fn value, a trait object, a slice view, a Weak reference, an array over enum or array elements, a table keyed outside the boundary key kinds, a nested Result or Option-in-Option, an inline group (value struct, fixed array, inline enum), or a type reaching itself — and the diagnostic names the whole path (decode → Image.pixels → Slice[byte])",
    cause:
      "the export closure walks every composite an exported signature touches, member by member, and one member has no host ABI kind: the section spells each field's and payload's shape inline, so a member outside the boundary value set (or a recursive shape with no finite record) refuses with the path named",
    fix:
      "keep the offending member inside the module's own (non-exported) types, or replace it with a boundary shape — a plain struct field over the entries, the owning array instead of a view, a strong value instead of a weak reference; the diagnostic's clause names the shape's own workaround",
    example:
      "exported function 'draw' returns a 'Image' whose export closure carries a member that cannot cross the host boundary: Image.sprites → Array[Sprite] — an array over enum values has no section kind (the element walk serves string and exported-struct elements) — export the elements as Array of a plain struct, or flatten them into a struct's fields",
    repro: {
      source:
        "pub fn draw() -> Image { Image { sprites: Array.new() } }\npub enum Sprite { P(string) }\npub struct Image { sprites: Array[Sprite] }\nfn main() -> i32 { 0 }",
    },
  },
  {
    code: "E0306",
    name: "lib-instantiate-key",
    phase: "the module boundary (ABI) and capabilities",
    family: "[lib.instantiate] instantiation lists",
    summary:
      "a `[lib.instantiate]` key that is not an instantiation spelling of this package: not spelled as `item[T]` (or the checker's `__`-mangled form), naming no generic function of the package, carrying the wrong number of type arguments, or spelling a type argument that does not resolve",
    cause:
      "each listed key seeds one compiled instantiation of a generic function the package ships, marked with its `$name` link door — so a key must spell a generic item the package declares with exactly as many type arguments as it declares, each argument resolving as a rho type of the package; anything else has no instantiation to compile and no door to write",
    fix:
      "spell the key as the item's name with its type arguments in brackets (`map[i32]`, `Pair[i32, string]`) naming a generic function of the package with the matching arity, or drop the key",
    example:
      "the [lib.instantiate] key 'map[i32]' names no generic function of this package — a library link import exists only for an item that declares type parameters; check the spelling, or drop the key",
    repro: {
      source: "fn main() -> i32 { 0 }",
      libInstantiate: ["map[i32]"],
    },
  },
  {
    code: "E0307",
    name: "link-door-boundary",
    phase: "the module boundary (ABI) and capabilities",
    family: "the link door boundary",
    summary:
      "a `[lib.instantiate]` key whose instantiation's signature carries a shape outside the seed gate's flat set — an instantiation's door call crosses modules through the flat shared-heap set only (the scalars, string, Bytes, the scalar arrays)",
    cause:
      "an instantiation's door is what the two modules agree on at the link (the section's signature content hash), and the seed's gate keeps the flat set — the kinds a shared-heap call hands over raw; a user struct, a fn value or any other composite has no spelling at an instantiation door (a fn value would be called through a table the two modules do not share), so an instantiation whose parameter or return carries one cannot ship a door; the package's plain exports' doors carry the export boundary's own set — the wider law the section's rows spell whole and the generated surface reads back",
    fix:
      "drop the parameter (or spell the value as a boundary kind), or drop the key — the consumer that needs the composite crosses the host export surface instead, not a link door",
    example:
      "the [lib.instantiate] door 'make[S]' cannot carry 'S' — a link door's signature crosses the boundary set only (scalars, string, Bytes, the scalar arrays); drop the parameter, spell the value as a boundary kind, or drop the key",
    repro: {
      source: "struct S { a: i32 }\nfn make[T](v: T) -> T { v }\nfn main() -> i32 { 0 }",
      libInstantiate: ["make[S]"],
    },
  },
  {
    code: "E0308",
    name: "real-time-allocation",
    phase: "the module boundary (ABI) and capabilities",
    family: "the real-time allocation law",
    summary:
      "a `#[real_time]` function whose body — or something its call graph reaches — allocates or grows: a heap struct literal, a boxed enum variant, an array/map/set construction or growth, a closure/fn-value/method-value object, a `dyn` box, a string template or concatenation, a `?` propagation's failure variant, an extern call whose host side allocates, or the mark on an item that is not a function",
    cause:
      "`#[real_time]` states the audio-callback law: the audio thread runs the marked function against a deadline budget, and one allocation (or one buffer growth, or one linear-memory growth) can blow it — so the checker proves the whole transitive call graph allocation-free: every function's body is walked once for the direct heap shapes and the direct call edges (the same resolution records the lowering reads — the escape pass and the alloc-log's site table answer the same question from the IR side), dirtiness flows backwards along the edges in one bounded fixpoint, and the first site in source order that reaches an allocation is the refusal, located at that call and naming the allocating callee and the hops that reach it. An indirect call (a fn value, a dyn dispatch) refuses: the callee is a runtime choice no static proof can cover. An extern refuses: the host side is outside the proof. A clean cycle converges — recursion among allocation-free functions passes",
    fix:
      "make the refused callee allocate nothing (compute into preallocated buffers, return raw words, spell callbacks as named functions instead of closures), or drop the #[real_time] mark from the function that legitimately allocates — a mark that states a law the body cannot keep is the compiler's to refuse, not the reviewer's to catch",
    example:
      "#[real_time] function 'pull' allocates: this call to 'build' reaches 'build', which builds an 'Array.new' call — a real-time function and everything it calls must allocate nothing and grow nothing (the audio-callback law: the audio thread cannot construct, grow or build a string; compute into preallocated buffers instead)",
    repro: {
      source:
        "fn build() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  xs[0]\n}\n#[real_time]\nfn pull() -> i32 {\n  build()\n}\nfn main() -> i32 {\n  0\n}",
    },
  },
  {
    code: "E0309",
    name: "throws-result-wrap",
    phase: "the module boundary (ABI) and capabilities",
    family: "the throws extern's Result wrap",
    summary:
      "a `throws`-marked extern whose declared return is already a `Result` — the mark wraps the declared return into `Result[T, JsError]` itself, so a Result return would be wrapped twice",
    cause:
      "the `throws` mark on an extern group (`extern \"ns\" throws fn ...;`) is the boundary's catch law: the declared return type becomes the extern's own `Result[T, JsError]` automatically, the Err arm built from the caught host exception (`JsError { name, message }`). A source-declared Result return leaves the mark nothing to do that it does not already do — the spelling the source wrote would be wrapped AGAIN, a Result whose Ok arm is itself a Result no boundary mapping answers",
    fix:
      "declare the plain Ok type as the return (`-> i32`, not `-> Result[i32, string]`) and let the mark add the Result; keep the error type only where the source spells real rho code, not on an extern the boundary answers",
    example:
      "extern 'parse' already returns 'Result[i32, string]' — the 'throws' mark wraps the declared return into Result[T, JsError] itself, so a Result return would be wrapped twice; declare the plain Ok type (-> i32) and let the mark add the Result",
    repro: {
      source:
        'extern "dom" throws fn parse(s: string) -> Result[i32, string];\nfn main() -> i32 { 0 }',
    },
  },
  {
    code: "E0310",
    name: "throws-optional-extern",
    phase: "the module boundary (ABI) and capabilities",
    family: "the throws extern (the optional dispatch)",
    summary:
      "an extern marked both `optional` and `throws` — the optional dispatch runs inside the module, where no JavaScript boundary exists to catch a host exception at",
    cause:
      "an `optional` extern (`extern \"ns\" optional fn ...;`) contributes no wasm import: its call sites dispatch through the module's exported `rho_optional` table via `call_indirect`, entirely inside the module. A `throws` mark needs the boundary's wrapper — the JavaScript side between the host function and the module — to catch the host exception and build the Err arm, and on the optional dispatch that wrapper does not exist: an exception unwinds the wasm frames uncaptured, exactly the law the mark exists to change",
    fix:
      "drop one of the two marks: keep `optional` and let a host exception propagate (probe with `externBound` first instead), or drop `optional` so the import exists and the boundary can catch",
    example:
      "extern 'parse' cannot be both 'optional' and 'throws' — an optional extern dispatches through the module's exported rho_optional table inside the module, so a host exception has no boundary to catch at; drop one of the two marks",
    repro: {
      source: 'extern "dom" optional throws fn parse(s: string) -> i32;\nfn main() -> i32 { 0 }',
    },
  },
  {
    code: "E0311",
    name: "throws-unit-return",
    phase: "the module boundary (ABI) and capabilities",
    family: "the throws extern (the unit return)",
    summary:
      "a `throws`-marked extern whose declared return is unit — the Result wrap has no Ok payload to spell on the boundary (the section's value grammar carries no unit edge)",
    cause:
      "the `throws` mark wraps the declared return into `Result[T, JsError]`, and the section's import row spells that composite whole — both arms as boundary values. A unit Ok arm has no boundary spelling (nothing crosses for `()` — the grammar's edge alphabet starts at the scalars), so the wrapped shape cannot be recorded and the boundary could not build the Ok arm it answers",
    fix:
      "declare a value return the wrap can carry — `-> bool` answering true is the ordinary fire-and-forget spelling — or drop the mark and let the host exception propagate",
    example:
      "extern 'ping' returns unit — the 'throws' mark wraps the return into Result[T, JsError], and a unit Ok arm has no boundary spelling; declare a value return (-> bool, answering true) or drop the mark",
    repro: {
      source: 'extern "dom" throws fn ping();\nfn main() -> i32 { 0 }',
    },
  },
  {
    code: "E0312",
    name: "fn-value-position",
    phase: "the module boundary (ABI) and capabilities",
    family: "the fn-value boundary",
    summary:
      "an `fn` value at a host-boundary position that cannot carry one: an export's parameter or result. An fn value crosses OUT to the host only as an extern declaration's parameter",
    cause:
      "a closure that crosses to the host is retained by the module's registration table and invoked through the `rho_invoke` specification export — a door only the extern (import) side spells today; an export's surface has no fn-value door yet, so a signature position there cannot carry one",
    fix:
      "hand the closure to the host through a declared extern (`extern \"env\" fn onEvent(cb: (i32) -> unit);`) instead of an export, or change the export's signature to a boundary kind",
    example:
      "exported function 'make' returns an 'fn' value — an fn value crosses OUT to the host only as an extern's parameter (the registration table and rho_invoke serve the import side); declare an extern that receives the callback and pass it there, or return a boundary kind",
    repro: {
      source:
        'extern "env" fn fire(cb: (i32) -> unit);\npub fn make() -> (i32) -> unit {\n  fn(cb: i32) -> unit {}\n}\nfn main() -> i32 { 0 }',
    },
  },
  {
    code: "E0313",
    name: "fn-invoke-set",
    phase: "the module boundary (ABI) and capabilities",
    family: "the fn invoke set",
    summary:
      "a member of an `fn` parameter's signature is outside the invoke set, or the packed signature passes the invoke area: an fn value's parameters and result carry the boundary scalars, string, Bytes and Array[byte] only, packed within 512 bytes",
    cause:
      "a closure the host calls runs through `rho_invoke`, which reads its arguments from the module's fixed invoke area — the kinds a host builds and reads through `rho_abi_alloc` alone (the scalars, string, Bytes, Array[byte]); a composite, a collection, a typed scalar array, a nested fn value, or a signature too wide to pack has no invoke-area spelling",
    fix: "keep the callback's parameters and result to the invoke set (the scalars, string, Bytes, Array[byte]), or carry the richer shape in the closure's captures instead of its signature",
    example:
      "extern 'fire' carries a callback whose parameter is a 'Point' — an fn value's parameters and result carry the invoke set only (the boundary scalars, string, Bytes, Array[byte]): the invoke area has no composite spelling; pass the scalars instead, or capture the shape in the closure",
    repro: {
      source:
        'struct Point { x: i32, y: i32 }\nextern "env" fn fire(cb: (Point) -> i32);\nfn main() -> i32 { 0 }',
    },
  },
  {
    code: "E0314",
    name: "worker-export-required-extern",
    phase: "the module boundary (ABI) and capabilities",
    family: "the worker export's module law",
    summary:
      "a `#[export(worker)]` export on a module that declares a required extern — a worker instance binds no host function, and a JS function cannot cross postMessage",
    cause:
      "the worker mark (`#[export(worker)]`) is the long-export law: the generated glue runs the call on a worker instance of the same module, whose import table binds the WASI shims and the built-in groups' defaults only. A REQUIRED extern (`extern \"ns\" fn ...;` without `optional`) is a host function the instance must be handed at instantiation, and a JavaScript function cannot cross postMessage to the worker — the instantiation would fail with a missing import the caller cannot supply",
    fix:
      "drop the worker mark, or make the extern(s) optional (`extern \"ns\" optional fn ...;`) so the worker instance leaves their slots null — an optional call in the worker traps naming the extern, the documented absent-binding law",
    example:
      "#[export(worker)] on 'crunch' — the module imports the host function 'env.fetch', and a worker instance binds no host function (a JS function cannot cross postMessage): drop the worker mark, or make that extern optional",
    repro: {
      source:
        'extern "env" fn fetch(s: string) -> i32;\n#[export(worker)]\npub fn crunch(n: i32) -> i32 {\n  n * 2\n}\nfn main() -> i32 { 0 }',
    },
  },
  {
    code: "E0315",
    name: "extern-class-member",
    phase: "the module boundary (ABI) and capabilities",
    family: "the extern class member law",
    summary:
      "a member of an `extern \"ns\" class` breaking the member law: a getter with parameters or without a result type, a setter without exactly one parameter or with a result type, a method without `self` first (or a second `self`), a static carrying a receiver, a constructor carrying `self`, a compound assignment (`op=`) over a property, a read-only property written, or one member name binding two host doors (the same name at one arity twice, or the same name across kinds)",
    cause:
      "each member lowers to ONE wasm import the host binding implements — `rho_extern_<ns>` with a field naming the class and the member — so a member's declared shape IS a door's signature: the accessor pair splits read from write (a getter takes the receiver only, a setter takes the receiver and one value), a method's receiver rides first, a static and a constructor carry no receiver at all, and a name that spelled two doors would bind one host function to two shapes",
    fix:
      "spell each member exactly as its door reads — `get name() -> T;`, `set name(v: T);`, `fn name(self, ...)`, `static fn name(...)`, `new(...)` — keep overloads at distinct arities of the same kind, and give every name one shape; a read-only property stays read-only",
    example:
      "class 'Element' declares 'tag' twice at arity 0 — a member name binds one host door per shape; overloads live at distinct arities of the same kind",
    repro: {
      source:
        'extern "dom" class Element {\n  get tag() -> string;\n  get tag() -> string;\n}\nfn main() -> i32 { 0 }',
    },
  },
  {
    code: "E0316",
    name: "async-mark-law",
    phase: "the module boundary (ABI) and capabilities",
    family: "the async marks' laws",
    summary:
      "an `async` spelling breaking the async laws: an `await` outside an `async fn` (a closure inside one included), an `await` inside a larger expression instead of a statement's own shape, an await operand that is neither a future value in a provably single-delivery shape nor an async extern call, an `async` fn that is generic, carries the export mark, is `main`, returns a value struct, is taken as a first-class value, or an `async` extern marked `optional` or `throws` too, an `async` extern returning unit, an `async` impl or trait method, or a `defer` inside an `async fn`",
    cause:
      "`async fn` compiles a state machine: the call allocates the fn's frame (a heap object carrying the state word, the parent delivery closure, the buffered answer and one field per local that crosses an await), and every `await` suspends the step by returning from it — the frame's parent cell and the async extern's ticket table carry the resumption. Each refusal names the law that shape breaks: an await outside an async fn has no frame to suspend; an await inside a larger expression has no statement boundary to split the machine at; a future read out of a field or index cannot prove single delivery (a second delivery would silently drop the first awaiter); a generic async fn has no single frame layout; an async fn taken as a value would give the machine a copyable face — the call's one future could exist twice, and the delivery could not be proven single; an unexported async fn keeps the host boundary on the callback form until the exported-Promise machinery answers; an optional extern's dispatch bridge answers synchronously, so no boundary can drive a Promise to resolve the completion; the async delivery already answers Result[T, JsError], so a throws wrap would wrap twice; a unit Ok arm has no boundary spelling; and a defer registers per wasm frame — a suspension ends the step's frame, so the registration would neither fire at the completion nor keep its operands",
    fix:
      "follow the message's named fix: mark the enclosing function 'async fn' and keep awaits in statement position, await bindings or calls (not field or index reads), keep async fns concrete and unexported and take one only by calling it where the await consumes the future, drop the conflicting mark, return a value the boundary can spell, or move the effect out of the defer",
    example:
      "'await' outside an async fn — 'await' suspends the enclosing function's state machine, and 'helper' is not async; mark the enclosing function 'async fn' (a closure inside an async fn is still its own function: the await belongs in the async fn's own body), or keep the callback form the extern's call spells",
    repro: {
      source:
        'extern "host" async fn fetch(url: string) -> string;\nfn helper() -> i32 {\n  let n = await fetch("x").len;\n  0\n}\nfn main() -> i32 { 0 }',
    },
  },
  {
    code: "E0317",
    name: "trap-entry-surface",
    phase: "the module boundary (ABI) and capabilities",
    family: "the trap entry's surface",
    summary:
      "a trap entry taken as a first-class fn value — a function whose shape is the trap entry's (a `TrapKind` first parameter, three `i32` operand words, a unit answer; the std trap unit's `raise` is the sanctioned spelling) named as a value instead of called",
    cause:
      "a trap entry's call lowers as the record fill itself: the kind word, the three operand words, and the CALL SITE as the record's site word — the call site is the trap site, the law that makes a library's trap as located as an index form's. A value could dispatch from anywhere, and a dispatch carries no call site to name: the record would lose its position, exactly the wrong-record shape the entry exists to cure. The direct call is the entry's one spelling, and it is always available",
    fix:
      "call the entry directly with a kind from the closed set and the three operand words — 'raise(TrapKind.InvariantFailed, a, b, c)' — so the record locates at that call; there is no value form to pass, store or return",
    example:
      "'myRaise' is a trap entry and has no first-class value — the record's site word is the trap's law, and a call through a fn value carries no call site to name; call it directly ('myRaise(kind, a, b, c)') so the record locates at that call",
    repro: {
      source:
        'fn myRaise(kind: TrapKind, a: i32, b: i32, c: i32) {}\nfn main() -> i32 {\n  let f = myRaise;\n  0\n}',
    },
  },
  {
    code: "E0318",
    name: "feature-disabled",
    phase: "type checker",
    family: "build feature gates",
    summary:
      "a use of a capability the build's `[build].features` list does not provide: the SIMD builtin surface (every V128 method, splat and window load/store, and the raw surface's own `V128` type spelling in any type position) under a list that omits \"simd\", the atomic builtin surface (every `atomic_*` operation over the shared region) under a list that omits \"threads\", and a stated `#[requires(...)]` contract at its use — a call, a first-class fn or method value, a constant read — a type item's at its declaration, a module's `#![requires(...)]` at the attribute; the message names the feature and the flag",
    cause:
      "the program uses a capability the build disabled: a SIMD builtin call or the raw surface's `V128` type spelling under a features list omitting \"simd\", an atomic builtin call under a features list omitting \"threads\", or an item whose `#[requires(...)]` contract names a tier the list omits — a stated contract pins a tier the body's own bytes may never show (a body can stay baseline under `#[requires(threads)]`), so the statement is what holds every build that reaches the use to it",
    fix: 'add the feature to the build\'s `features` list — in the manifest, the profile, or the host\'s EmitOptions — or drop the use (write the scalar path); an item that is one variant of its name can spell `#[cfg(tier)]` / `#[cfg(not(tier))]` instead, which compiles the other variant and turns the refusal into the ordinary undefined-name error naming the variant',
    example:
      "call 'fast' states #[requires(simd)] and this build does not provide 'simd' — add \"simd\" to the build's [build].features list, or drop the call",
    repro: {
      source:
        "#[requires(simd)]\nfn fast() -> i32 { 1 }\nfn main() -> i32 { fast() }",
      features: [],
    },
  },
  {
    code: "E0319",
    name: "panic-hook-intrinsic-only",
    phase: "type checker",
    family: "the panic hook's registration surface",
    summary:
      "a `setPanicHook` registration in a compile that carries none of the compiler's `core/raw` intrinsic module — the bare single-file path, whose module set has no fire path for the trap body to dispatch",
    cause:
      "the registration is a core slot: the trap body's variant dispatches `panicHookFire`, the intrinsic module's own rho source that builds the `TrapInfo` and calls the registered closure — and that function only exists where the compile loads the compiler's reserved `core/raw` module (every project build, and a lone file that imports \"core/raw\"; never the bare single-file path)",
    fix:
      "move the sources into a project (a `rho.toml` naming the files) — every project build carries the intrinsic module and the registration resolves —, import \"core/raw\" beside the registration, or drop the registration",
    example:
      "`setPanicHook` resolves where the compile carries the compiler's 'core/raw' intrinsic module — every project build does, and a lone file that imports \"core/raw\" does too; move the sources into a project (a rho.toml naming the files), import \"core/raw\", or drop the registration",
    repro: {
      source: "fn main() -> i32 {\n  setPanicHook(fn(t: TrapInfo) { let _ = t.kind; });\n  0\n}",
    },
  },
  {
    code: "E0320",
    name: "host-surface",
    phase: "type checker",
    family: "the host surface's wasi-tier gate",
    summary:
      "a use or declaration whose WASI tier the build's `[host] wasi` setting withholds — `print` under `none`, an fs-tier extern declaration under `streams`, the blocking wait under `fs`, a status-returning `main` under `none` — refused at its site, naming the setting",
    cause:
      "the manifest's `[host] wasi` key names the WASI preview1 tiers the module's host offers (`none | streams | fs | full`; the default `full` offers every tier), and the source reached past it: the print family and `readLine` lower to the streams tier's `fd_write`/`fd_read` imports, a status-returning `main`'s `_start` wrapper imports `proc_exit` (the same tier), and a `wasi_snapshot_preview1` extern declaration IS the import need — the file functions (`path_*`, the remaining `fd_*`) are the fs tier, declared in exactly std/fs, and the blocking wait (`poll_oneoff`, std/clock's sleep) is the poll tier, declared in exactly std/clock; the poll tier rides `full` alone, the setting whose surface names the whole of preview1's seam. A build whose setting withholds the tier would emit an import the host surface does not offer, so the need refuses where it is written",
    fix:
      "raise the `[host] wasi` key to a spelling that offers the tier — 'streams' for the fd 0/1/2 surface, 'fs' or 'full' for the file functions, 'full' for the blocking wait — or drop the refused use (under 'none' the module instantiates from the empty import object: no print, no readLine, no status main, no preview1 declaration anywhere in its reach)",
    example:
      "'print' needs the WASI streams tier ('fd_write') and this build's [host] wasi = \"none\" setting does not offer it — raise the key to 'streams', 'fs' or 'full', or drop the call",
    repro: {
      source: 'fn main() {\n  print("hello");\n}',
      host: { wasi: "none" },
    },
  },
  {
    code: "E0321",
    name: "target-arm-coverage",
    phase: "project driver",
    family: "target arm coverage",
    summary:
      "a name whose declarations all carry a `cfg(target(…))` selection keeps no arm under this build's target and has no unconditional fallback — the target group compiled to nothing",
    cause:
      "every declaration of the name is selected by a target (`#[cfg(target(browser))]`, `#[cfg(not(target(node)))]`), and none selects under the build's own target — the manifest's `[host].target` names it — so the name has no compiled body at all; silently building an empty arm group would leave every use of the name the dropped-variant error and the program unable to say which target its build failed to serve",
    fix:
      "add an unconditional fallback declaration of the name, or an arm for the build's target (the message names both the arms the source spells and the target this build compiled for)",
    example:
      "no arm of 'readConfig' survives this build: its declarations are target-selected (target(browser), target(node)) and the build's target is 'wasm' — add an unconditional fallback declaration, or an arm for target 'wasm' (the manifest's [host].target names the build's target)",
    repro: {
      source:
        "#[cfg(target(browser))]\nfn readConfig() -> i32 { 1 }\n\n#[cfg(target(node))]\nfn readConfig() -> i32 { 2 }\n\nfn main() -> i32 { readConfig() }",
      target: "wasm",
    },
  },
  {
    code: "E0322",
    name: "handle-capability",
    phase: "type checker",
    family: "the handle capability law",
    summary:
      "a use that breaks the opaque handle's capability law: `.clone()` (or a `Clone` impl) over an `extern` handle type, a handle at a position the host ABI cannot carry it (V128's word slots, a slice view's owner word — the placements the group laws already name), a `#[export]` or `pub` mark on the declaration, an empty or preview1 namespace, or a Json/Show synthesis over a member whose tree the host side holds",
    cause:
      "an `extern \"ns\" type/class` value is a reference to ONE host object — a `[RC header][namespace][id]` record whose id names the host's object table — so copying the VALUE would name the object twice (two module references, one host object, one release at the first drop), while the host object's shape lives on the host side and no rho-side walk can read or print it. The declaration is import-side: `pub` and `#[export]` name this module's own surface, and the namespace is a host module the binding owns (preview1's vocabulary is the fixed WASI seam)",
    fix:
      "pass the handle (an assignment copies the reference, one more module-side reference on the same host object), or clone the DATA you need out of the host object through its declared members instead of the handle itself; drop the `pub`/`#[export]` mark, spell a namespace of the host's own, and keep handles out of types a `toJson`/`show` synthesis must walk",
    example:
      "cannot clone a value of type 'Element' — an extern handle is a capability (E0322): the value names ONE host object (the host table releases its id when the last reference drops), so a copy would name it twice; pass the handle as-is, or copy the fields you need through the class's declared members",
    repro: {
      source:
        'extern "dom" class Element {\n  new();\n  get tag() -> string;\n}\nfn main() -> i32 {\n  let a = Element.new();\n  let b = a.clone();\n  return 0;\n}',
    },
  },
  {
    code: "E0323",
    name: "shared-region-contract",
    phase: "type checker, project driver",
    family: "the shared region's build contract",
    summary:
      "a build that spells a shared region (the manifest's `[build].shared-region-bytes`, the host's EmitOptions.sharedRegionBytes) without the threads tier — the region exists only where a shared memory does",
    cause:
      "the manifest loader accepts the key without the feature on purpose (a profile may layer the feature in), so the pairing is the compile's own contract to judge; the shared region is static data reserved below the heap start of a SHARED linear memory, and a build whose feature list omits \"threads\" has a plain private memory to reserve it under",
    fix:
      "add \"threads\" to the build's features list — in the manifest, the profile, or the host's EmitOptions — or drop shared-region-bytes",
    example:
      'this build spells a shared region (the manifest\'s shared-region-bytes) without the threads tier — the region exists only where a shared memory does; add "threads" to the build\'s [build].features list, or drop shared-region-bytes',
    repro: {
      source: "fn main() -> i32 { 0 }",
      sharedRegionBytes: 4096,
    },
  },
  {
    code: "E0400",
    name: "function-frame-budget",
    phase: "post-check lowering",
    family: "the function frame budget",
    summary:
      "a function whose own spelling lowers to a frame past the substrate's declared-local budget: 45000 wasm locals per function, the ceiling the pass pipeline's bounded additions can never bridge to the engines' 50000-local function limit (`local count too large` at instantiate). The wide face is bulk data spelled inline: a fixed array's elements ride the frame one wasm local per element per copy — the plain `[0i32; 30000]` literal measures 90002 slots in `main`, and several lawful arrays in one function sum past the budget the same way. The checker's per-array width law (E0220, a fixed array holds at most 8192 laid-out elements) names the single-huge-array face first; this refusal is the class's backstop. The diagnostic sits at the offending function's declaration, and the compile-time refusal replaces the engine-internal death this shape used to die of (the compiler imposed no size budget; the engine's validation answered at instantiate)",
    cause:
      "the function's frame — its bindings and the lowering's per-expression temps — needs more declared wasm locals than one function may carry: every element of every fixed array in the frame is its own local slot, one per copy, and enough of them (three 8000-element arrays measure 72008 slots) push the frame past the budget the later passes' bounded additions reserve",
    fix:
      "move the bulk data onto the heap — `Array.new(N, v)` for a filled `Array[T]`, `Bytes` for a byte fill — whose width costs no frame locals, or split the function so no single frame carries it all; smaller fixed arrays (or fewer copies of one) fit when the data is genuinely frame-sized",
    example:
      "function 'main' lowers to 72008 declared wasm locals, past the 45000-slot function frame budget — the engines cap one function at 50000 declared locals and the later passes' bounded additions reserve the gap, so a frame this wide refuses at compile time: a fixed array's elements ride the frame as one wasm local per element per copy — build bulk data on the heap with 'Array.new' (or 'Bytes'), or split the function",
    repro: {
      source:
        "fn main() -> i32 {\n  let a = [0i32; 8000];\n  let b = [0i32; 8000];\n  let c = [0i32; 8000];\n  return a[0] + b[0] + c[0];\n}",
      compile: true,
    },
  },
  {
    code: "E9000",
    name: "rc-balance-tripwire",
    phase: "emit",
    family: "RC balance tripwire",
    summary:
      "internal: the RC balance verifier disagreed with the inserted counts — a compiler bug, never caused by user input",
    cause:
      "an internal invariant broke: the deterministic RC pass inserted increment/decrement pairs the verifier cannot balance. No rho program can cause this — it is a compiler bug",
    fix: "report it to the compiler's maintainers with the program that tripped it; a user workaround does not exist",
    example: "internal RC balance error in 'f': slot 3 is consumed after its last use",
    internal: true,
  },
  {
    code: "E9001",
    name: "unwind-pad-verification",
    phase: "emit",
    family: "unwind landing pad verification",
    summary:
      "internal: the unwind build's landing-pad verifier disagreed with the recorded pad facts — a compiler bug, never caused by user input",
    cause:
      "an internal invariant broke: the pads are composed after RC insert from facts the lowering and rc-insert recorded on the IR (the flag-guarded defer replays, the frame-end drop walk), and the verifier holds the pad defers as a second body over a maybe-seeded state and the walk structurally — every pad drop names a heap slot some completed frame homed, and no slot drops twice in one pad. No rho program can cause this — it is a compiler bug",
    fix: "report it to the compiler's maintainers with the program that tripped it; a user workaround does not exist",
    example: "unwind landing pad in 'f': pad drops 'b' twice",
    internal: true,
  },
  {
    code: "W0001",
    name: "checker-warning",
    phase: "type checker",
    family: "warnings (fallback)",
    summary: "checker warnings: field-less structs, discarded `if` values, unreachable match arms",
    cause:
      "the program compiles but carries a shape the checker warns about — a struct with no fields, an `if` whose value is computed and dropped, or a match arm that can never fire",
    fix: "give the struct a field (or make it an enum), discard the `if` value explicitly (`let _ = ...`) if the drop is intended, or remove/repair the unreachable arm",
    example: "unreachable match arm: a previous arm already matches everything",
    repro: {
      source: "enum E { A, B }\nfn f(e: E) -> i32 { match e { _ => 1, E.A => 2 } }\nfn main() -> i32 { 0 }",
    },
  },
  {
    code: "W0002",
    name: "naming-style",
    phase: "type checker",
    family: "naming style",
    summary:
      "a declaration breaks spec/style.md's naming laws: an underscore inside a function, method, parameter or local name; a type, trait or enum member that is not PascalCase with acronyms capitalized once",
    cause:
      "a declaration's name breaks spec/style.md's naming laws — an underscore inside a function, method, parameter or local name, or a type/trait/enum member that is not PascalCase with acronyms capitalized once",
    fix: "rename to the style the message spells — camelCase for functions, methods, parameters and locals (drop the underscore), PascalCase for types, traits and enum members",
    example:
      "'text_sub' carries an underscore — functions and methods are camelCase per spec/style.md's naming laws (write 'textSub')",
    repro: {
      source: "fn text_sub() -> i32 { 0 }\nfn main() -> i32 { text_sub() }",
      lint: true,
    },
  },
  {
    code: "W0003",
    name: "struct-reference-cycle",
    phase: "type checker",
    family: "struct reference cycles",
    summary:
      "two or more structs whose strong fields reference one another in a cycle — the type graph's shape for a leak reference counting cannot free",
    cause:
      "the struct field-type graph has a strongly connected component of size > 1 whose every edge is a strong field (a field whose declared type is a heap struct) — instances linked through those fields can form a cycle, and reference counting frees only when a cycle's counts reach zero, which they cannot. The exempt shapes stay quiet: a `Weak[T]` back edge (the fix), enum payload references (an enum's payload spine is the data shape — rho's own List enum self-references), struct self-reference (a lone struct whose field is its own type can still build acyclic chains, and the write-site lint W0017 catches the actual self-store), collections (an `Array[T]` field's element type is not a field edge), tuples and fixed arrays (not user struct declarations), and generic instantiations (the graph walks the program's concrete struct declarations; a monomorphized instance's fields are outside it)",
    fix: "make one direction of the cycle weak: declare that field `Weak[T]`, store it with `Weak.new(value)` and read it back with `.upgrade()` — or restructure so one struct no longer names the other",
    example:
      "structs 'A' and 'B' reference each other through strong fields — a reference cycle reference counting cannot free; make one direction weak: declare 'b' as 'Weak[B]' in struct 'A' (store it with 'Weak.new', read it back with '.upgrade()')",
    repro: {
      source:
        "struct A { b: B }\nstruct B { a: A }\nfn main() -> i32 { 0 }",
    },
  },
  {
    code: "W0004",
    name: "redundant-widening-cast",
    phase: "type checker",
    family: "redundant widening casts",
    summary:
      "a scalar cast the implicit widening absorbs: the value already widens to (or already carries) the cast's target where it flows, so the written `as` spells a conversion the language inserts for free",
    cause:
      "the program writes `expr as T` at a consumption the checker proved absorbs the removal — a slot the value flows into (a let, an assignment, an argument, a return, a struct field, an index) whose type takes the operand's type through the lossless widening lattice (byte→i32→i64, byte→i64, f32→f64), the operand of a binary operator or comparison whose common width the lattice already supplies without the cast, or an identity cast on a type the slot matches exactly. A pair of casts each redundant only while the OTHER holds the operator's width is not reported (`a as i64 + b as i64` over i32 operands runs in i64 only because both casts are written — removing both would re-type the operator, silently where the narrower form still compiles); the same holds for a cast the sibling literal's adaptation leaned on, and for a shift's width-bearing left cast. An overload call's argument never reports: there the written cast is resolution-bearing (it picks the member), so its removal changes the call",
    fix:
      "remove the cast — write the value alone; `rho lint --fix` and the LSP's quick fix delete the `as T` text (a fix whose region carries a comment is reported without one)",
    example:
      "cast to 'i64' is redundant: 'i32' widens to 'i64' implicitly (remove ' as i64'; the language inserts the widening where the value flows)",
    repro: {
      source:
        "fn take(v: i64) -> i64 { v }\nfn main() -> i32 {\n  let x = 7;\n  let _ = take(x as i64);\n  0\n}",
      lint: true,
    },
  },
  {
    code: "W0005",
    name: "unknown-build-define",
    phase: "type checker",
    family: "unknown build-time overrides",
    summary:
      "a build-time constant override — `--set NAME=value`, `[build.define]` or a bundler plugin's `define` — naming a constant the program does not declare: the value compiles nowhere, so the build silently misses what it asked for",
    cause:
      "the build's override table carries a key no `const` in the compiled program answers — a typo in the name, a constant that moved or was renamed, or a constant of another module spelled without its qualified name (the merged program's key is the constant's name as the program sees it: plain in the root file, `module.Name` for an imported unit's items)",
    fix:
      "check the spelling against the constant's declaration — another module's constant is spelled qualified (`vector.SCALE`) — or drop the override; the warning names the key once and the compile succeeds with every declared constant at its own value",
    example:
      "build-time override names 'GIT_HASH', which no constant in this program declares — the value compiles nowhere (W0005); check the spelling (another module's constant is its qualified name) or drop the override",
    repro: {
      source: "const RELEASE: i32 = 0;\nfn main() -> i32 { RELEASE }",
      define: { GIT_HASH: "abc1234" },
    },
  },
  {
    code: "W0006",
    name: "worker-export-prints",
    phase: "type checker",
    family: "the worker export's discarded output",
    summary:
      "a `#[export(worker)]` export whose body prints directly — a worker instance's stdout is discarded, so the text never reaches the caller",
    cause:
      "the worker mark runs the call on a worker instance whose `fd_write` discards its bytes (the pool's stdout discipline: the main thread owns the program's output channel), and the worker's output channel crosses no postMessage. A direct print/println/eprint/eprintln call in the worker-marked body writes text the caller never sees — the call runs, the words vanish",
    fix:
      "return the text instead (`-> string`), or drop the worker mark if the output is the point; a logging call whose text is deliberately disposable can silence the warning by dropping the mark from that one export",
    example:
      "#[export(worker)] on 'crunch': this print writes to a worker instance's stdout, which is discarded — the words never reach the caller (a worker's fd_write throws its bytes away); return the text instead, or drop the worker mark",
    repro: {
      source:
        '#[export(worker)]\npub fn crunch(n: i32) -> i32 {\n  print("crunching", n);\n  n * 2\n}\nfn main() -> i32 { 0 }',
    },
  },
  {
    code: "W0007",
    name: "future-never-awaited",
    phase: "type checker",
    family: "unawaited futures",
    summary:
      "a future value — an `async fn` call's answer — bound to a name the body never `await`s: the state machine frame stays alive to the run's end and the leak check reports it",
    cause:
      "calling an `async fn` starts its state machine: the frame allocates at the call and stays referenced by the binding until the await consumes it (the await is the move that hands the frame its resumption). A future bound and never awaited keeps the frame — its suspended state, its spilled locals, whatever the pending extern holds — alive for the whole run, which the leak check counts as a live object at exit and a run that leaks fails by default",
    fix:
      "await the binding (`await fut`), or drop the binding and drive the chain through the callback form instead (the completion closure an async extern's call spells); a deliberately-buffered future that a later branch awaits conditionally is fine — the await's move marks it consumed on every path that names it",
    example:
      "future 'fut' is never awaited — the state machine frame stays alive to the run's end and the leak check reports it; await the binding, or let the chain complete through the callback form instead",
    repro: {
      source:
        'async fn source() -> string {\n  "x"\n}\nasync fn load() -> string {\n  let fut = source();\n  "done"\n}\nfn main() -> i32 { 0 }',
      lint: true,
    },
  },
  {
    code: "W0008",
    name: "qualified-builtin-constructor",
    phase: "type checker",
    family: "redundant qualified constructors",
    summary:
      "a built-in Option/Result constructor spelled qualified — `Option.Some(x)`, `Result.Err(e)`, the value `Option.None`, a `Result.Ok(v)` pattern — where the bare form (`Some(x)`, `Err(e)`, `None`, `Ok(v)`) resolves to the same constructor",
    cause:
      "the checker resolved the qualified spelling through the builtin constructor path, and its own bare resolution law proves the bare spelling resolves identically at this site: a bare constructor name resolves by the site's expected type (a pattern, by the scrutinee's) exactly when no user function and no user enum variant of the same name shadows it. The lint fires only under that same gate and stays silent on every load-bearing qualification — explicit type arguments (`Option.Some[i32](x)` resolves nominally through a different branch), a shadowing name, a constructor used as a first-class value (`xs.map(Result.Ok)`; the bare name has no value spelling), a constructor prefix under further dots (`Option.None.unwrapOr(d)`, where the bare spelling parses as a two-segment path call, never the constructor), and the compiler's synthesized bodies, whose spans carry no text any fix could rewrite",
    fix:
      "write the bare constructor — `Some(x)`, `None`, `Ok(v)`, `Err(e)`; the qualified spelling stays canonical for explicit type arguments, disambiguation under a shadowing name, and constructor-value positions. `rho lint --fix`-style mechanical edits are unnecessary: the language server's quick fix rewrites the qualified path only (delete the `Option.`/`Result.` head), and the bare form it spells is formatter-clean by construction",
    example:
      "'Option.Some' resolves to the same constructor as the bare form — write 'Some' (bare constructor spellings resolve by the expected type per spec/style.md's constructor law; the qualified spelling is for explicit type arguments or disambiguation)",
    repro: {
      source:
        "fn find(n: i32) -> Option[i32] {\n  if n > 0 { Option.Some(n) } else { Option.None }\n}\n\nfn main() -> i32 {\n  match find(2) {\n    Option.Some(v) => v,\n    Option.None => 0,\n  }\n}",
    },
  },
  {
    code: "W0009",
    name: "module-shadowing",
    phase: "project driver",
    family: "module shadowing",
    summary:
      "a local binding named like an imported module — the fixed resolution order answers a local binding first, so the file's later `mod.` chains read the binding",
    cause:
      "a binding declares a name one of the file's imports binds (`let json = json.parse(s)` under `import \"json.rho\"`), and a later `json.` chain in the same file silently reads the binding, not the module — `.` resolves a local binding before any type or module, so the shadow changes the meaning of every later qualified use",
    fix: "import the module under an alias and spell its uses through the alias ('import \"json\" as jsonMod'), or rename the binding",
    example:
      "'json' shadows the imported module 'json' — one later use of 'json.' in this file read this binding, not the module; if you meant the module, import it under an alias ('import \"json\" as jsonMod') and spell its uses through the alias",
    repro: {
      source:
        'import "json";\nfn main() -> i32 {\n  let json = json.make();\n  let _ = json.used();\n  0\n}',
      files: {
        "json.rho":
          "pub struct Box { n: i32 }\npub fn make() -> Box { Box { n: 0 } }\npub fn used(self: Box) -> i32 { self.n }",
      },
      path: "main.rho",
    },
  },  {
    code: "W0010",
    name: "missing-doc",
    phase: "documentation",
    family: "missing doc paragraphs",
    summary:
      "a `pub` item — fn, struct, enum, trait or const — with no `///` paragraph directly above it: the pub surface is the module's contract, and an undocumented item is a contract nobody wrote",
    cause:
      "a `pub` item's nearest comment run above it is missing, empty, or carries no summary paragraph (only `# ` sections) — the doc-comment run must end on the line directly above the declaration and open with un-sectioned prose. The lints ride `rho lint` and the language server, never a plain compile; inside the std tree the same warning is what the std suite gates on",
    fix: "write a /// paragraph directly above the item describing what it does — one sentence of prose above the declaration; `rho lint --fix` and the LSP's quick fix insert a skeleton to fill in",
    example:
      "'shout' carries no doc paragraph — every pub fn carries a /// paragraph directly above it (write one above 'pub fn shout'; the LSP's quick fix inserts the skeleton)",
    repro: {
      source: "pub fn shout(w: i32, h: i32) -> i32 { w * h }\nfn main() -> i32 { 0 }",
      lint: true,
    },
  },
  {
    code: "W0011",
    name: "missing-module-example",
    phase: "documentation",
    family: "module example coverage",
    summary:
      "a std-profile unit whose header `///` run carries no fenced `rho` example — the unit's page documents itself with a block the tested-examples law compiles and runs",
    cause:
      "the file's header doc-comment run (the `///` block opening the file, before the first item) holds no fenced code block in the `rho` language — or no header run at all. The lint runs only under the lint command's explicit `--std-profile` flag (the roots whose units the run judges); no directory or route name selects it, and a plain compile never carries it",
    fix: "add a '# Example' section with a ```rho fenced block to the unit's header run — a small driver that imports the unit and calls its surface; the block must compile and run clean, because tools/doc-examples.test.mjs runs every one",
    example:
      "std-profile unit 'hex' documents no example — a std-profile unit's header /// run carries a fenced rho example (add a '# Example' section with a ```rho block; the tested-examples law compiles and runs it)",
    repro: {
      source:
        "/// A tiny unit.\n///\n/// Prose but no example block.\npub fn id(x: i32) -> i32 { x }\nfn main() -> i32 { 0 }",
      path: "/rho-std-root/hex.rho",
      scopes: [{ dir: "/rho-work", dependencies: [{ name: "std", root: "/rho-std-root" }] }],
      lint: true,
      stdProfile: true,
    },
  },
  {
    code: "W0012",
    name: "manual-index-loop",
    phase: "style lint",
    family: "manual index loops",
    summary:
      "a plain `let mut i = 0; while i < xs.len() { ... xs[i] ...; i += 1 }` loop over a built-in sequence, pacing itself by hand — an advisory style hint (the only one): it reports on every surface and never fails `rho lint`, and no directive, suppression file or baseline may silence it",
    cause:
      "a `let mut` counter starts at 0 and a `while` compares it against a `.len()` whose sequence the body indexes by that counter, stepping it with a trailing `i += 1` — the manual spelling of a simple local indexed walk. The checker must resolve the sequence to a compiler-owned `Array` or `Bytes` (a `string` indexes no element — the language walks characters with `for..in` — so no manual loop shape can stand over one); a user-defined `len` or `Index.get`/`set` is code with unbounded effects, so it stays silent. The lints ride `rho lint` and the language server, never a plain compile. A loop whose body lacks the `xs[i]` read stays silent, and so does every walk that also writes the counter, continues, is read after the loop, touches the sequence by name, calls code, writes through an index, captures or defers work: those are deliberate shapes with semantics a range rewrite need not preserve, not warnings to suppress. The severity is the rule table's declared hint: pure style advice never blocks a build or a CI gate",
    fix: "rewrite by hand only after checking that `for i in 0..xs.len()` preserves meaning: a range evaluates its bounds once, while the `while` re-evaluates `xs.len()` every iteration, and arrays alias. `rho lint --fix` deliberately never rewrites W0012 and there is no suppression file, baseline or ignore directive. The editor offers the conversion as an opt-in quick fix exactly where the proof holds — a built-in sequence, no call, closure, deferred statement or index write in the body, the counter never written elsewhere, rebound, captured or read after the loop, no `continue`, and no comment in a rewritten region — and nowhere else",
    example:
      "'i' paces the loop by hand — 'let mut i = 0; while i < xs.len() { ... xs[i] ...; i += 1 }' is the manual index loop (consider 'for i in 0..xs.len()' only after checking that the sequence length, the counter's lifetime and the indexed reads keep their meaning; 'rho lint --fix' does not rewrite it)",
    repro: {
      source:
        "fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  let mut total = 0;\n  let mut i = 0;\n  while i < xs.len() {\n    total += xs[i];\n    i += 1;\n  }\n  total\n}",
      lint: true,
    },
  },
  {
    code: "W0013",
    name: "manual-unwrap-or",
    phase: "style lint",
    family: "manual unwrap-or matches",
    summary:
      "a two-arm `match o { Some(x) => x, None => d }` (and the Result twin `Ok(v) => v, Err(_) => d`) spelling the builtin `unwrapOr` method by hand",
    cause:
      "the checker resolved the match over the builtin Option or Result with exactly two unguarded arms — the carrying variant (`Some`/`Ok`, qualified or bare) binding its payload and answering that binding bare, the absent variant (`None`, or `Err` with a `_` payload) answering a plain-value fallback (a literal, a name read, a field read, a tuple or array of those). The method form spells the same law in one call, and the type truth is the checker's own: a user enum with `Some`-spelled variants never records, because there `unwrapOr` does not exist. A computed fallback never reports: the method evaluates its argument on every call while the match evaluates it only on the absent arm, so a call, an index, arithmetic or an early-returning block would change behavior. Guards, third arms, and an `Err(e)` payload the fallback names are not the shape and stay silent. The lint rides `rho lint` and the language server, never a plain compile",
    fix:
      "write `o.unwrapOr(d)` — the method answers the payload on the carrying variant and the fallback otherwise; `rho lint --fix` rewrites the match when the fallback is a plain value (the receiver is grouped when its own top level binds looser than the method call, and a fix whose deleted region carries a comment is reported without one). A shape the fix cannot rewrite honestly reports without a mechanical fix and is left for a hand rewrite; there is no suppression list",
    example:
      "match o { Some(x) => x, None => d } spells the builtin 'unwrapOr' by hand (write 'take(3).unwrapOr(d)' instead; 'rho lint --fix' rewrites it)",
    repro: {
      source:
        "fn take(v: i32) -> Option[i32] {\n  if v > 0 { Some(v) } else { None }\n}\n\nfn main() -> i32 {\n  let v = match take(3) {\n    Some(x) => x,\n    None => 0,\n  };\n  v\n}",
      lint: true,
    },
  },
  {
    code: "W0014",
    name: "camelcase-law",
    phase: "language server",
    family: "camelCase law",
    summary:
      "a value or function name that starts uppercase — the camelCase law of spec/style.md, served by the language server's lint voice over the open buffer",
    cause:
      "a value or function binding is spelled like a type — the name starts uppercase where the camelCase law wants lowercase (single-letter names of either case, `self` and the wildcard `_` are the documented exceptions)",
    fix: "rename to the camelCase spelling the lint suggests — shouting acronym members fold (`CSVParser` to `csvParser`), the first character lowercases (`Total` to `total`)",
    example:
      "'Total' is not camelCase — locals are camelCase per spec/style.md's naming laws (write 'total')",
  },
  {
    code: "W0015",
    name: "discarded-result",
    phase: "language server",
    family: "discarded statement values",
    summary:
      "an expression statement's non-unit value is computed and dropped — the lint voice continues the checker's `if`-without-else warning over the other statement shapes",
    cause:
      "a statement evaluates a value and discards it — no call produced it, so nothing else can read it, which is almost always a forgotten assignment (error-typed and unresolved expressions stay silent: a broken program is the checker's voice, not the lint's)",
    fix: "assign the value, or write `let _ = ...;` if the discard is deliberate",
    example:
      "this statement's value of type 'i32' is discarded — no call produced it, so nothing else can read it (assign it, 'let _ = ...;', if the discard is deliberate)",
  },
  {
    code: "W0016",
    name: "float-equality",
    phase: "language server",
    family: "float equality",
    summary:
      "exact `==`/`!=` between two computed float operands, where rounding makes equality almost never hold",
    cause:
      "`==` or `!=` compares two computed `f32`/`f64` values — two roundings built on the way to each other, so exact equality almost never holds; the deliberate shapes stay quiet (one side a written constant, exact by construction, or the NaN probe `x != x`)",
    fix: "compare with an epsilon — `(a - b).abs() < eps` — or anchor one side to a written constant if the exact comparison is intended",
    example:
      "'==' on computed 'f64' operands compares floats exactly — rounding makes it almost never hold; compare with an epsilon (e.g. '(a - b).abs() < eps'), or anchor one side to a written constant if the exact comparison is intended",
  },
  {
    code: "W0017",
    name: "reference-cycle",
    phase: "language server",
    family: "reference cycles",
    summary:
      "a store that ties a reference-counted object to itself — `a.next = Some(a)`, `a.kids.push(a)` — the one self-reference the write site can check",
    cause:
      "an assignment or push stores an object into a slot of itself; reference counting cannot free a cycle (no cycle collector), so the objects stay counted live forever — the leak the host's exit-time check reports, caught here at the write. Chains, field write-backs, weak spellings and self-referential type definitions stay quiet",
    fix: "break the cycle with a weak reference — store `weak_new(a)` and read it back with `weak_upgrade` — or remove the self-reference",
    example:
      "this assignment stores 'a' inside itself — a reference cycle: reference counting cannot free it, so the objects stay live forever (break the cycle: store 'weak_new(a)' instead and read it back with 'weak_upgrade', or remove the self-reference)",
  },
  {
    code: "W0018",
    name: "document-too-large",
    phase: "language server",
    family: "oversized document",
    summary:
      "an open document above the language server's size budget is skipped with this one warning instead of a half-served analysis — the server's degrade law, never a compile result",
    cause:
      "the open buffer's text exceeds `rho.analysis.maxDocumentBytes` (1 MiB by default) — analyzing it would dominate every keystroke, so the analysis is skipped whole: no hover tables, no project check, no lints for that text",
    fix: "split the document into modules, or raise the budget (`rho.analysis.maxDocumentBytes`, 0 disables the skip) and let the server analyze it",
    example:
      "this document is too large to analyze (1572864 bytes; the limit is 1048576) — the language server skips it rather than serve a half-answer",
  },

];

/**
 * One phase block of the allocation policy, as data. Reserved blocks are
 * documented skips: the policy names them before any code lands there, and
 * the census holds them empty until a design allocates into them.
 */
export interface DiagnosticBlockInfo {
  /** The block's code prefix: the letter plus the hundreds digit (`E02`). */
  prefix: string;
  /** The phase (or phases) the block belongs to. */
  phase: string;
  /** What the block is allocated (or reserved) for. */
  purpose: string;
  /** True while the block holds no allocated codes yet. */
  reserved?: boolean;
  /**
   * The block's next free code, for blocks that still take allocations —
   * kept in the table so the census can pin the derivation.
   */
  next?: string;
}

export const DIAGNOSTIC_BLOCKS: readonly DiagnosticBlockInfo[] = [
  {
    prefix: "E00",
    phase: "lexer",
    purpose:
      "lexing: comments, radix literals, float literals, literal suffixes, string escapes, string and char literals, unknown characters, path separators, raw string layout; E0008 is the phase-wide truncation note",
    next: "E0012",
  },
  {
    prefix: "E01",
    phase: "parser",
    purpose: "parsing: every syntax error carries E0100",
    next: "E0101",
  },
  {
    prefix: "E02",
    phase: "type checker, project driver",
    purpose:
      "type checking and the project driver, one code per family in contiguous ranges that follow the pipeline: E0200-E0206 the project driver's families — the import naming law, unresolved and ambiguous imports, the file-spelling refusal, the binary dependency link surfaces, the import visibility law (the cross-module use of a non-pub declaration), and the ambiguous imported trait family (a bare imported trait name two or more imports declare — resolution answers before bodies check); E0207-E0214 the checker's modules & paths, the fallback voice (E0208 — general type, binding and statement errors), and the constants families — float literal fit, top-level constants, the build-time constant overrides, the comptime evaluation law, the const generic arguments, the layout constants' shape (sizeOf / alignOf / offsetOf asked off the law); E0215-E0216 the statement families — deferred init and match & patterns; E0217-E0218 the mutability laws — the one mutability law (writes through a binding) and the unboxed twin write law (the lost write through an unboxed-element array's boxed twin, by field or place write, through the `for` loop's bind, or through a mut-method call's receiver); E0219-E0224 collections & value placement — the Map/Set key-type law, value-type placements, fixed-array indexing, the slice laws, inline enums, and collection construction without type information; E0225-E0230 calls, inference & generics — calls & overloads, type inference, explicit type arguments, generic declarations & methods, closure inference, closures & captures; E0231-E0236 traits & impls — traits/impls & methods, the conversion impls, the drop hook, trait impl membership, associated types and consts, impl ownership & extension methods; E0237 the impl block bounds (the bounded impl's candidate gate — the refusal names the missing bound and the block), E0238 the index overload surface — the further get/set overloads an `impl Index` declares beside the trait's required pair and the one refusal that holds for every index form (no overload's answer is a `Result` or an `Option`) — append-only, so the next family takes the block's next code",
    next: "E0239",
  },
  {
    prefix: "E03",
    phase: "the module boundary (ABI) and capabilities",
    purpose:
      "the compiled module's contract with the host, and the capability gates that decide a build can ship it: E0300-E0317 the module boundary surface, checked during checking — the export and extern boundaries, the #[export] attribute, export names, the export closure's privacy and boundary families, the [lib.instantiate] instantiation lists, the link door boundary, the real-time allocation law, the throws extern's wrap families (the double wrap, the optional dispatch and the unit return), the fn-value position and fn invoke set families, the worker export's module law, the extern class member law, the async marks' laws, E0317 the trap entry's surface; E0318-E0323 the capability gates — a build without the capability cannot ship the contract (E0318 the build feature gates family — the disabled-feature refusal, E0319 the panic hook's intrinsic-module-only registration, E0320 the host surface's wasi-tier gate, E0321 the target-arm coverage family, E0322 the handle capability law, E0323 the shared region's build contract) — and the next boundary or capability family takes the table's next code",
    next: "E0324",
  },
  {
    prefix: "E04",
    phase: "post-check lowering",
    purpose:
      "post-check lowering refusals: a program the type checker admits whose lowered shape the substrate refuses under a named resource limit — E0400 the function frame budget (the lowering refuses a function whose own spelling demands more than 45000 declared wasm locals, the substrate's frame ceiling under the engines' 50000-local function limit with the later passes' bounded additions reserving the gap; a fixed array's elements ride the frame one wasm local per element per copy, so bulk data belongs on the heap — 'Array.new' or 'Bytes' — or the function splits); the block is append-only, and the next post-check family takes the table's next code",
    next: "E0401",
  },
  {
    prefix: "E90",
    phase: "emit",
    purpose:
      "emission: the RC balance tripwire (E9000) and the unwind landing pad verification (E9001) — both internal, a compiler bug a rho program can never cause",
    next: "E9002",
  },
  {
    prefix: "W00",
    phase: "type checker, language server, lint command",
    purpose:
      "checker warnings and style lints, grouped by voice in pipeline order: W0001-W0008 the checker's warning families — W0001 the fallback voice, W0002 the naming-style lint, W0003 the struct-reference-cycle lint, W0004 the checker's redundant-widening-cast lint, W0005 the checker's unknown-build-time-override warning, W0006 the worker export's discarded-output warning, W0007 the checker's unawaited-future warning, W0008 the qualified-builtin-constructor style lint — and W0009 the driver's module-shadowing lint; W0010-W0011 `rho lint`'s documentation-coverage lints, W0012 the manual-index-loop style hint (the block's one non-gating advisory), W0013 the manual-unwrap-or style lint; W0014-W0018 the language server's camelCase, discarded-result, float-equality and reference-cycle lints and its too-large-document skip (the degrade law's one diagnostic); append-only, so the next lint family takes the block's next code",
    next: "W0019",
  },
];

/**
 * The library trap entry's kinds — the registry's runtime half. The
 * diagnostic codes above name COMPILE-time refusals; a trap is a RUNTIME
 * failure, and its kinds are the ABI's (spec/abi.md, the trap record's
 * table), numbered after the builtin thirteen. The std trap entry
 * (`std/trap`'s `raise`) takes exactly these four — the closed set — and
 * the generated errors page renders this table as the entry's own section,
 * so the numbers, the operands and the entry's use law cannot drift from
 * the page a `rho check` note links to.
 */
export interface TrapLibraryKindInfo {
  /** The ABI kind number (the record's kind word). */
  number: number;
  /** The ABI row's name (the host renderers' words). */
  name: string;
  /** The `TrapKind` variant the std entry's closed set names it by. */
  variant: string;
  /** The three operand words the record carries, in record order. */
  operands: string;
  /** What raises it (the library law this kind serves). */
  use: string;
}

export const TRAP_LIBRARY_KINDS: readonly TrapLibraryKindInfo[] = [
  {
    number: 14,
    name: "library invariant failed",
    variant: "TrapKind.InvariantFailed",
    operands: "the use's pair (index, length); the third word 0",
    use: "an internal invariant the library's own law pins — a stale shared span's hand-out counts, a bulk write through a zero stride's axis and requested cell count",
  },
  {
    number: 15,
    name: "library unsupported shape",
    variant: "TrapKind.UnsupportedShape",
    operands: "the axis, lenA, lenB — the first offending axis and both lengths whole",
    use: "a shape the operation cannot serve: broadcasting cannot resolve, an erased handle's arity disagrees with its runtime rank",
  },
  {
    number: 16,
    name: "library buffer changed under a callback",
    variant: "TrapKind.BufferChanged",
    operands: "expectedLength, foundLength; the third word 0",
    use: "an operation that ran a caller's closure re-read the buffer's length after the return and it disagrees with what it validated before the loop",
  },
  {
    number: 17,
    name: "library dense index out of range",
    variant: "TrapKind.DenseIndexOob",
    operands: "the index, the axis length, and the axis and the rank packed in one word (the axis in its low half, the rank in its high half)",
    use: "the numeric surface's index law: a dense array's bracket read or write past its axis",
  },
];

/** The generated errors page, as a path from the repository root. */
export const ERRORS_PAGE = "docs/errors.md";

/** The repository path and anchor that explains `code` on the errors page. */
export function errorsAnchor(code: string): string {
  return `${ERRORS_PAGE}#${code}`;
}

/** The errors page's canonical online home (the repository's default branch). */
export const ERRORS_PAGE_URL =
  "https://github.com/play-rho/rho/blob/master/docs/errors.md";

/** The absolute URL that explains `code` — what the LSP links. */
export function errorsUrl(code: string): string {
  return `${ERRORS_PAGE_URL}#${code}`;
}

/** The code -> row index over the table, built once at module load. */
const REGISTRY_BY_CODE: ReadonlyMap<string, DiagnosticCodeInfo> = new Map(
  DIAGNOSTIC_CODES.map((row) => [row.code, row]),
);

/** The registry row for `code`, or undefined when the code is not allocated. */
export function registryEntry(code: string): DiagnosticCodeInfo | undefined {
  return REGISTRY_BY_CODE.get(code);
}
