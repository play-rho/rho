/**
 * TypeScript declaration generation from a compiled module's `rho_abi`
 * section: one `export declare function` per exported `pub fn`, exactly
 * typed by the boundary mapping (see `RHO_SCALAR_TS_TYPES` — `i32`, `f32`,
 * `f64` and `byte` are `number`, `i64` is exact as `bigint`, `bool` is
 * `boolean`, a unit result is `void` — and the rich row via
 * `rhoValueTsType`: `string` is `string`, `Bytes` and `Array[byte]` are
 * `Uint8Array`), plus — version 4's import table — one `RhoImports`
 * interface naming the host functions the module's reachable `extern`
 * declarations expect, keyed by the (module, field) pair the import section
 * carries. This is what `rho build --dts` writes for direct
 * `WebAssembly.Instance` hosts; a rich value crosses as the
 * `rho_abi_alloc`/`rho_abi_free` pointer/length protocol (see
 * wasm/abiwrappers.ts), which the raw declarations surface faithfully: on
 * the import side a rich value is one `number` — the object pointer, its
 * length in the header at +12 — a parameter borrowed for the call only, a
 * result allocated through the module's own `rho_abi_alloc` with 0 as the
 * failure report. (The ES-module glue's own flavor — one async `load()` —
 * is generated CLI-side, where the glue text itself lives.)
 *
 * The module's own surface — `memory`, the `__rho_live_objects` leak
 * counter, the `main` entry and its `_start` wrapper, and the compiler's
 * boundary helpers `rho_abi_alloc`/`rho_abi_free` — is plumbing, not
 * library API, and is never declared. The one escape hatch is the walk's
 * `includeMain` option (see `walkDeclarableMethods`): a host that exposes
 * `main` as a callable of its own flavor — the ES-module glue's flavor does,
 * `rho run` does not — opts in and the ABI's own `main` entry is declared
 * with the rest, exactly as the section records it.
 *
 * The text is a pure function of the module bytes: same module, same bytes.
 * It compiles under `strict` and contains no `any`.
 *
 * Zero Node-only dependencies for browser compatibility.
 */
import { type RhoAbiValueType } from "./abi.js";
/** Options for `generateDeclarations` — all optional. */
export interface DeclarationOptions {
    /**
     * The module's name (the manifest's `module-name`, say), named in a header
     * line of the generated text when given. Cosmetic only; the declarations
     * are the same either way.
     */
    moduleName?: string;
}
/** What `generateDeclarations` produced for one module. */
export interface DeclarationResult {
    /** The full `.d.ts` text, newline-terminated. */
    text: string;
    /** How many `export declare function` lines `text` carries. */
    exports: number;
    /** How many import fields the `RhoImports` interface declares (0 = none emitted). */
    imports: number;
    /**
     * The exports dropped for cause, in section order: a name that is not a
     * TypeScript identifier, a name another already-declared export took, or a
     * signature outside the boundary table. The module's own surface (`memory`,
     * `__rho_live_objects`, `main`, `_start`, the `rho_abi_*` helpers) is not
     * listed — those are never declared, by design, not dropped.
     */
    skipped: string[];
}
/**
 * The names a declaration file (module code, always strict mode) cannot
 * spell: the ECMAScript keywords, the strict-mode reserved words, and the
 * `null`/`true`/`false` literals.
 */
declare const TS_RESERVED: Set<string>;
/** Generated code stays ASCII: this, plus not being reserved, makes a name declarable. */
declare const TS_IDENTIFIER: RegExp;
/** Options of `walkDeclarableMethods` — all optional. */
export interface DeclarationWalkOptions {
    /**
     * Declare the module's `main` entry with the rest of its surface (default
     * false). The raw flavor keeps `main` off the declarations — a program's
     * entry is plumbing for `_start` — but the ABI section records main's
     * signature (no parameters; the checker restricts the result to `i32`,
     * `i64` and unit, read back as `number`, `bigint` and `void`), so a flavor
     * whose module object exposes `main` — the ES-module glue's — declares it
     * from the section instead of re-reading the ABI. The declaration lands in
     * the section's own order (`main` exports before the `pub fn`s), and the
     * ordinary laws hold: a `main` outside the boundary table would be skipped
     * and reported like any other export, not approximated.
     */
    includeMain?: boolean;
}
/**
 * One declared export: the JS name, the parameter/result type texts (all
 * already mapped through the boundary table), and the RAW boundary values —
 * the composite kinds carry their shape records, which a flavor that names
 * its own types (the CLI's glue generator) reads instead of the flat texts.
 */
interface DeclaredMethod {
    name: string;
    params: string[];
    result: string;
    rawParams: RhoAbiValueType[];
    rawResult?: RhoAbiValueType;
}
/**
 * One declared import: the (module, field) pair the wasm import section
 * carries and the RAW boundary values — each flavor maps them itself, since
 * the raw flavor types a rich value as `number` (the object pointer a direct
 * host implements the protocol for) while the glue flavor spells the natural
 * JS row with `| null` on rich results.
 */
interface DeclaredImport {
    module: string;
    name: string;
    params: RhoAbiValueType[];
    result?: RhoAbiValueType;
}
/**
 * Walk the section's exports into declarable methods: the `pub fn` exports
 * in order, each either fully mapped or reported in `skipped`. The plumbing
 * names never appear here — `main` included, unless `opts.includeMain` opts
 * it in (the ABI records its signature, so an opting-in flavor declares it
 * like any other export); a name that cannot be declared (not an
 * identifier, reserved, taken) or a signature outside the boundary table is
 * skipped, never approximated. The import walk (version 4's table) rides
 * along: one entry per reachable `extern`, the pointer spelling for rich
 * values, skipped — as `module.field` — when a type is outside the table.
 */
declare function declarableMethods(wasm: Uint8Array, skipped: string[], opts?: DeclarationWalkOptions): {
    methods: DeclaredMethod[];
    imports: DeclaredImport[];
    compilerVersion: string;
    version: number;
} | undefined;
/**
 * Generate the declaration text for a compiled module's exported functions,
 * in the `rho_abi` section's order. Returns undefined when the module
 * carries no readable section (none at all, a malformed one, or a format
 * version this reader does not implement — see `readRhoAbi`). The ABI
 * records types, not parameter names, so parameters are spelled positionally
 * (`arg0`, `arg1`, ...). An export whose name or signature cannot be
 * declared is skipped and reported in `skipped`; `exports` counts only what
 * the text declares. A module whose externs survive the walk additionally
 * carries the `RhoImports` interface (version 4's import table).
 */
export declare function generateDeclarations(wasm: Uint8Array, opts?: DeclarationOptions): DeclarationResult | undefined;
/**
 * The method walk shared with the CLI's glue-flavored declarations: the
 * section's exports as fully mapped method signatures (the plumbing names
 * absent, `main` included when `opts.includeMain` opts it in) plus the raw
 * import table, with everything undeclarable reported in `skipped`. The raw
 * flavor's `generateDeclarations` and the CLI's glue both build on it, so
 * the skip laws cannot drift between the flavors.
 */
export { declarableMethods as walkDeclarableMethods };
export type { DeclaredMethod as DeclaredMethodShape };
/** Shared with the glue's declaration generator, which names composite types too. */
export { TS_RESERVED, TS_IDENTIFIER };
//# sourceMappingURL=dts.d.ts.map