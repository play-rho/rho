/**
 * The JavaScript side of rho's export boundary: turning a module's `rho_abi`
 * section into the rows a playground panel shows (one per `pub fn`, with its
 * exact scalar signature), and turning an operator's text into the JS values
 * the WebAssembly embedding accepts at that boundary (`number` for i32/f32/
 * f64/byte/u32, `bigint` for i64, `boolean` for bool — the same mapping
 * `RHO_SCALAR_TS_TYPES` spells for declarations). An i64 argument is parsed
 * to its exact `bigint` always: the generated glue also accepts a safe
 * integer `number` on an i64 parameter (converting with `BigInt(v)`), but
 * the panel hands the exact type, and results answer `bigint` either way.
 *
 * Pure logic, no DOM: the panel component (`exports-panel.ts`) renders what
 * this module decides, so both halves are testable on their own.
 */

import type { RhoAbi, RhoAbiExport, RhoAbiValueType } from "@play-rho/compiler";

/** One argument or result at the export boundary, in JavaScript terms. */
export type ScalarValue = number | bigint | boolean;

/**
 * The module's own surface — plumbing every compiled module exports, never
 * API. Mirrors `generateDeclarations`' `INTERNAL_EXPORTS` in
 * `@play-rho/compiler`: `main` runs through the page's Run button, not here,
 * the v2 boundary's alloc/free helpers serve the glue's string and
 * buffer parameters and results, not a panel row, the trap law's
 * leak answer (`__rho_trap_leaked`, a specification export of every
 * module) answers the host's trap bookkeeping, not an API call, and the
 * memory statistics' six getters are the host's reading of the
 * allocator's counters, not API.
 * A plain array, not a `Set` at module scope, so importing this module has
 * no side effects and bundlers can tree-shake it freely.
 */
const INTERNAL_EXPORT_NAMES = [
  "memory",
  "__rho_live_objects",
  "__rho_trap_leaked",
  // The trap record's read side (`rho_trap(ptr, cap) -> len`) — a frozen
  // specification export of every module, beside its trap-law twin.
  "rho_trap",
  // The memory statistics' specification exports — every module carries
  // them beside the leak counter; a panel row is the module's own API.
  "__rho_stats_allocs",
  "__rho_stats_frees",
  "__rho_stats_live_bytes",
  "__rho_stats_high_water",
  "__rho_stats_pages",
  "__rho_stats_hist",
  "main",
  "_start",
  "rho_abi_alloc",
  "rho_abi_free",
  "rho_abi_alloc_obj",
];

/** True when an ABI entry is a `pub fn` a JavaScript caller can invoke. */
export function isCallableExport(exp: RhoAbiExport): boolean {
  return exp.kind === "fn" && !INTERNAL_EXPORT_NAMES.includes(exp.name);
}

/** One callable export a panel can offer: the ABI entry plus its display signature. */
export interface ExportRow {
  /** The wasm export's name (the rho function's name). */
  name: string;
  /** The exact signature the `rho_abi` section records: `add(i32, i32) -> i32`. */
  signature: string;
  /** The parameters' rho type names, in order. */
  params: string[];
  /** The result's rho type name; absent for a unit result. */
  result?: string;
}

/** Text of one export's signature, the way rho writes it in diagnostics. */
export function formatSignature(name: string, params: readonly string[], result?: string): string {
  const head = `${name}(${params.join(", ")})`;
  return result === undefined ? head : `${head} -> ${result}`;
}

/**
 * The rho spelling of one boundary value, as the `rho_abi` section records
 * it: a scalar shows its prim name, the rich kinds their type spellings.
 */
export function boundaryValueName(value: RhoAbiValueType): string {
  return value.kind === "scalar" ? (value.name ?? "?") : value.kind === "bytes" ? "Bytes" : value.kind === "array-byte" ? "Array[byte]" : "string";
}

/**
 * The callable exports of a module, in the `rho_abi` section's order (the
 * declaration order of the `pub fn`s). `undefined` for a module without a
 * readable section, and an empty list for one that exports only plumbing.
 */
export function exportRows(abi: RhoAbi | undefined): ExportRow[] {
  if (abi === undefined) return [];
  return abi.exports
    .filter(isCallableExport)
    .map((exp) => {
      const params = exp.params.map(boundaryValueName);
      const result = exp.result !== undefined ? boundaryValueName(exp.result) : undefined;
      return {
        name: exp.name,
        signature: formatSignature(exp.name, params, result),
        params,
        ...(result !== undefined ? { result } : {}),
      };
    });
}

/** How a parameter type asks to be edited, and what the wasm side expects. */
export type ScalarInputKind = "integer" | "float" | "byte" | "u32" | "u64" | "u16" | "i8" | "i16" | "char" | "boolean" | "unsupported";

/** Classify one boundary type name for input rendering and validation. */
export function scalarInputKind(type: string): ScalarInputKind {
  switch (type) {
    case "i32":
    case "i64":
      return "integer";
    case "f32":
    case "f64":
      return "float";
    case "byte":
      return "byte";
    case "u32":
      return "u32";
    case "u64":
      return "u64";
    case "u16":
      return "u16";
    case "i8":
      return "i8";
    case "i16":
      return "i16";
    case "char":
      return "char";
    case "bool":
      return "boolean";
    default:
      // The checker refuses non-scalar signatures at the boundary today; a
      // future one would arrive here only from an ABI a newer compiler wrote.
      return "unsupported";
  }
}

/** What reading an operator's text produced. */
export type ParsedArgument =
  | { ok: true; value: ScalarValue }
  | { ok: false; message: string };

const INTEGER_TEXT = /^[+-]?\d+$/;
const FLOAT_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const NAN_TEXT = /^[+-]?nan$/i;
const INF_TEXT = /^[+-]?inf(?:inity)?$/i;

const I32_MIN = -0x80000000;
const I32_MAX = 0x7fffffff;
const I64_MIN = -(2n ** 63n);
const I64_MAX = 2n ** 63n - 1n;

/**
 * Read one argument the operator typed, for the boundary type `type`. Empty
 * text, a wrong shape or an out-of-range integer all come back as `ok: false`
 * with a short message a panel can show as is (the wording matches rho's
 * diagnostics, which are English). NaN and the infinity spellings are legal
 * float text: they are values, not mistakes.
 */
export function parseScalarArgument(type: string, text: string): ParsedArgument {
  const input = text.trim();
  switch (scalarInputKind(type)) {
    case "integer": {
      if (!INTEGER_TEXT.test(input)) return { ok: false, message: "not an integer" };
      if (type === "i64") {
        const value = BigInt(input);
        if (value < I64_MIN || value > I64_MAX) {
          return { ok: false, message: `out of i64 range (${I64_MIN} to ${I64_MAX})` };
        }
        return { ok: true, value };
      }
      const value = Number(input);
      if (value < I32_MIN || value > I32_MAX) {
        return { ok: false, message: `out of i32 range (${I32_MIN} to ${I32_MAX})` };
      }
      return { ok: true, value };
    }
    case "byte": {
      if (!INTEGER_TEXT.test(input)) return { ok: false, message: "not an integer" };
      const value = Number(input);
      if (value < 0 || value > 255) {
        return { ok: false, message: "out of byte range (0 to 255)" };
      }
      return { ok: true, value };
    }
    case "u32": {
      // The UNSIGNED reading: 0..4294967295 (the all-ones word is a value).
      if (!INTEGER_TEXT.test(input)) return { ok: false, message: "not an integer" };
      const value = Number(input);
      if (!Number.isSafeInteger(value) || value < 0 || value > 4294967295) {
        return { ok: false, message: "out of u32 range (0 to 4294967295)" };
      }
      return { ok: true, value };
    }
    case "u64": {
      // The UNSIGNED reading as a bigint: 0..2^64-1. Values that fit a safe
      // integer number cross as one (the boundary's number leg); anything
      // wider stays a bigint, which BigInt reads exactly.
      if (!INTEGER_TEXT.test(input)) return { ok: false, message: "not an integer" };
      const value = BigInt(input);
      if (value < 0n || value > 18446744073709551615n) {
        return { ok: false, message: "out of u64 range (0 to 18446744073709551615)" };
      }
      return { ok: true, value: value <= Number.MAX_SAFE_INTEGER ? Number(value) : value };
    }
    case "u16":
    case "i8":
    case "i16": {
      if (!INTEGER_TEXT.test(input)) return { ok: false, message: "not an integer" };
      const value = Number(input);
      const [lo, hi] = type === "u16" ? [0, 65535] : type === "i8" ? [-128, 127] : [-32768, 32767];
      if (!Number.isSafeInteger(value) || value < lo || value > hi) {
        return { ok: false, message: `out of ${type} range (${lo} to ${hi})` };
      }
      return { ok: true, value };
    }
    case "char": {
      // A char is a Unicode scalar value: its code point, outside the
      // surrogate range (the same law the boundary glue validates with).
      if (!INTEGER_TEXT.test(input)) return { ok: false, message: "not an integer" };
      const value = Number(input);
      if (!Number.isSafeInteger(value) || value < 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) {
        return { ok: false, message: "out of char range (a Unicode scalar value: 0 to 1114111 outside the surrogate range)" };
      }
      return { ok: true, value };
    }
    case "float": {
      if (NAN_TEXT.test(input)) return { ok: true, value: Number.NaN };
      if (INF_TEXT.test(input)) {
        return { ok: true, value: input.startsWith("-") ? -Number.POSITIVE_INFINITY : Number.POSITIVE_INFINITY };
      }
      if (!FLOAT_TEXT.test(input)) {
        return { ok: false, message: "not a number (NaN, inf and -inf are allowed)" };
      }
      return { ok: true, value: Number(input) };
    }
    case "boolean": {
      if (/^true$/i.test(input)) return { ok: true, value: true };
      if (/^false$/i.test(input)) return { ok: true, value: false };
      return { ok: false, message: "not true or false" };
    }
    default:
      return { ok: false, message: `'${type}' cannot cross the JavaScript boundary yet` };
  }
}
