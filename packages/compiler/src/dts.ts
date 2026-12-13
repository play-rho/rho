/**
 * TypeScript declaration generation from a compiled module's `rho_abi`
 * section: one `export declare function` per exported `pub fn`, exactly
 * typed by the boundary mapping (see `RHO_SCALAR_TS_TYPES` — `i32`, `f32`,
 * `f64` and `byte` are `number`, `i64` is exact as `bigint`, `bool` is
 * `boolean`, a unit result is `void` — and the rich row via
 * `rhoValueTsType`: `string` is `string`, `Bytes` and `Array[byte]` are
 * `Uint8Array`). This is what `rho build --dts` writes for direct
 * `WebAssembly.Instance` hosts; a rich value crosses as the
 * `rho_abi_alloc`/`rho_abi_free` pointer/length protocol (see
 * wasm/abiwrappers.ts), which the raw declarations surface faithfully.
 * (The ES-module glue's own flavor — one async `load()` — is generated
 * CLI-side, where the glue text itself lives.)
 *
 * The module's own surface — `memory`, the `__rho_live_objects` leak
 * counter, the `main` entry and its `_start` wrapper, and the compiler's
 * boundary helpers `rho_abi_alloc`/`rho_abi_free` — is plumbing, not
 * library API, and is never declared.
 *
 * The text is a pure function of the module bytes: same module, same bytes.
 * It compiles under `strict` and contains no `any`.
 *
 * Zero Node-only dependencies for browser compatibility.
 */

import { readRhoAbi, rhoValueTsType } from "./abi.js";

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
const TS_RESERVED = new Set([
  "await", "break", "case", "catch", "class", "const", "continue", "debugger",
  "default", "delete", "do", "else", "enum", "export", "extends", "false",
  "finally", "for", "function", "if", "implements", "import", "in",
  "instanceof", "interface", "let", "new", "null", "package", "private",
  "protected", "public", "return", "static", "super", "switch", "this",
  "throw", "true", "try", "typeof", "var", "void", "while", "with", "yield",
]);

/** Generated code stays ASCII: this, plus not being reserved, makes a name declarable. */
const TS_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** The `rho_abi` export names that are the module's own plumbing, never API. */
const INTERNAL_EXPORTS = new Set([
  "memory",
  "__rho_live_objects",
  "main",
  "_start",
  "rho_abi_alloc",
  "rho_abi_free",
]);

/**
 * One declared export: the JS name and the parameter/result type texts, all
 * already mapped through the boundary table.
 */
interface DeclaredMethod {
  name: string;
  params: string[];
  result: string;
}

/**
 * Walk the section's exports into declarable methods: the `pub fn` exports
 * in order, each either fully mapped or reported in `skipped`. The plumbing
 * names never appear here; a name that cannot be declared (not an
 * identifier, reserved, taken) or a signature outside the boundary table is
 * skipped, never approximated.
 */
function declarableMethods(
  wasm: Uint8Array,
  skipped: string[],
): { methods: DeclaredMethod[]; compilerVersion: string; version: number } | undefined {
  const abi = readRhoAbi(wasm);
  if (abi === undefined) return undefined;

  const methods: DeclaredMethod[] = [];
  const taken = new Set<string>();
  for (const exp of abi.exports) {
    if (exp.kind !== "fn" || INTERNAL_EXPORTS.has(exp.name)) continue;
    if (!TS_IDENTIFIER.test(exp.name) || TS_RESERVED.has(exp.name) || taken.has(exp.name)) {
      skipped.push(exp.name);
      continue;
    }
    const paramTypes = exp.params.map((t) => rhoValueTsType(t));
    const resultType = exp.result !== undefined ? rhoValueTsType(exp.result) : "void";
    // A signature with a type outside the boundary table has no declared
    // shape: skip the whole export rather than spell an approximation.
    if (paramTypes.some((t) => t === undefined) || resultType === undefined) {
      skipped.push(exp.name);
      continue;
    }
    taken.add(exp.name);
    methods.push({ name: exp.name, params: paramTypes as string[], result: resultType });
  }
  return { methods, compilerVersion: abi.compilerVersion, version: abi.version };
}

/**
 * Generate the declaration text for a compiled module's exported functions,
 * in the `rho_abi` section's order. Returns undefined when the module
 * carries no readable section (none at all, a malformed one, or a format
 * version this reader does not implement — see `readRhoAbi`). The ABI
 * records types, not parameter names, so parameters are spelled positionally
 * (`arg0`, `arg1`, ...). An export whose name or signature cannot be
 * declared is skipped and reported in `skipped`; `exports` counts only what
 * the text declares.
 */
export function generateDeclarations(
  wasm: Uint8Array,
  opts?: DeclarationOptions,
): DeclarationResult | undefined {
  const skipped: string[] = [];
  const walked = declarableMethods(wasm, skipped);
  if (walked === undefined) return undefined;

  const who = walked.compilerVersion !== "" ? `rho ${walked.compilerVersion}` : "rho";
  const lines = [
    `// Generated by ${who} from the module's rho_abi section — do not edit.`,
    `// rho ABI version ${walked.version}.`,
  ];
  if (opts?.moduleName !== undefined) {
    lines.push(`// Module: ${opts.moduleName}.`);
  }
  const declared = walked.methods.map((method) => {
    const params = method.params.map((t, i) => `arg${i}: ${t}`).join(", ");
    return `export declare function ${method.name}(${params}): ${method.result};`;
  });

  if (declared.length > 0) lines.push("");
  const text = [...lines, ...declared].map((line) => `${line}\n`).join("");
  return { text, exports: declared.length, skipped };
}

/** The method walk shared with the CLI's glue-flavored declarations. */
export { declarableMethods as walkDeclarableMethods };
export type { DeclaredMethod as DeclaredMethodShape };
