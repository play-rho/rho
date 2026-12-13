/**
 * Generation of the ES-module JS glue `rho build --web` writes beside a
 * compiled module: one async `load(source, options?)` that instantiates the
 * module and returns an object with one method per exported `pub fn`, typed
 * exactly as the module's `rho_abi` section says (scalars as numbers/bigint/
 * boolean, `char` as its code point number or a one-character string by the
 * per-export configuration, strings as JS strings over UTF-8, `Bytes` and
 * `Array[byte]` as byte views — copied out by default, or as zero-copy views
 * over module memory under the per-export view configuration), plus the
 * glue's own `.d.ts`.
 *
 * The glue is the boundary's enforcement layer, so a wrong call can never
 * trap the module: every parameter is validated in JS before anything
 * crosses (a violation raises `TypeError`, naming the function and the
 * parameter), buffer lengths are bounded before allocation, and memory views
 * are cached per `ArrayBuffer` and refreshed after every step that may grow
 * linear memory (`rho_abi_alloc`, any export call) — the refresh checks both
 * the buffer's identity and its byte length, because a grow detaches the old
 * `ArrayBuffer` and detaching zeroes what a stale identity check alone can
 * miss. String parameters are encoded with `TextEncoder` (always valid
 * UTF-8); string results are decoded with a non-fatal `TextDecoder`, so a
 * byte sequence that is not well-formed UTF-8 decodes to U+FFFD rather than
 * throwing — rho strings are always valid, but a host may pass raw buffer
 * kinds through and read them back as strings only at its own discretion. A
 * rich result returns the object's pointer with its length in the header at
 * +12 (see wasm/abiwrappers.ts); the glue reads the header, copies the
 * payload out of linear memory, then releases the object with
 * `rho_abi_free` — except under the view mode, where the payload is not
 * copied and the object stays host-owned until the host releases it.
 *
 * View mode ([web.views] in the manifest, per export, per value): a
 * view-mode buffer result comes back as a real typed array over the result
 * object's payload region in module memory — no copy out, no release. The
 * shape is the payload's own law: a Bytes payload and an Array[byte]
 * payload are both byte-packed (one byte per element) and view as a
 * `Uint8Array`. The
 * object stays host-owned until `module.release(view)` frees it (the view
 * law's `rho_abi_free`: never calling it leaks and the leak shows in
 * `liveObjects()`; a copy or an already-released view is refused). The view
 * is valid until a call that may grow memory — a growth detaches every
 * `ArrayBuffer` the old memory backed — and until `release(view)`, which
 * frees the region. Every view handed out is created over the memory current
 * at that call's end, never over a detached buffer. A view-mode buffer
 * parameter allocates in module memory exactly once (one copy in — the only
 * copy the wasm model permits) and the module owns it from the call on, view
 * or not; a kernel that transforms it in place and returns it hands the same
 * region back through the result view.
 *
 * Char mapping ([web.chars] in the manifest, per export): a `char` value
 * rides a wasm i32 and maps to its code point number by default; the
 * configuration maps an export's char values to one-character strings
 * instead — a string parameter must hold exactly one code point (astral
 * included), and a result outside the Unicode scalar range reads as U+FFFD,
 * the same non-fatal law the string decode has.
 *
 * Imports: a module that declares none instantiates with an empty import
 * object; a program's WASI shims (`proc_exit`, `fd_write`, `fd_read`) and the
 * `rho.oom` hook are built exactly when the module declares them (the CLI
 * enumerates the import section at build time and embeds the list); anything
 * else is an `extern` the host supplies through `options.imports` — and an
 * extern whose signature carries rich values is WRAPPED, not passed through:
 * the host implements the natural JS shape the .d.ts spells (a string comes
 * in decoded, a buffer parameter comes in as a live `Uint8Array` view over
 * module memory — the module owns the object, the host borrows it for the
 * call only and must not retain it; the same detach-on-grow law every view
 * over module memory lives by applies), and a rich result may be a plain JS
 * string or `Uint8Array`, which the wrapper allocates through the module's
 * own `rho_abi_alloc` and fills (byte-packed through the data pointer at
 * obj+20 for the buffer kinds, inline at ptr+20 for a string) before the
 * pointer crosses — or `null`/`undefined`, which the wrapper passes as 0,
 * the boundary's allocation-failure report (the call traps with the kind-6
 * record; see wasm/abiwrappers.ts). Anything else a host returns raises a
 * `TypeError` naming the import — validation on the JAVASCRIPT side of the
 * boundary, the same layer the exports are validated on. Scalar externs pass
 * through unwrapped: a `bool` crossing is converted between the JS boolean
 * and its wasm i32 by the wrapper, everything else by value.
 *
 * The text is a pure function of the module bytes, the enumerated import
 * list and the per-export configuration: same module, same config, same
 * glue. This module stays CLI-side on purpose — the compiler package remains
 * free of Node-only APIs and its ABI reader (`readRhoAbi`) is
 * browser-usable, so a server could generate the same glue.
 */

import {
  ABI_VALUE_KIND_CODES,
  readRhoAbi,
  rhoValueTsType,
  walkDeclarableMethods,
  type RhoAbi,
  type RhoAbiExport,
  type RhoAbiImport,
  type RhoAbiValueType,
} from "@play-rho/compiler";

/** One declared import of the module, as `WebAssembly.Module.imports` reports it. */
export interface ModuleImport {
  module: string;
  name: string;
  kind: string;
}

/** What `generateGlue` produced for one module. */
export interface GlueResult {
  /** The full `.js` glue text (an ES module), newline-terminated. */
  js: string;
  /** The full `.d.ts` text for the glue's surface, newline-terminated. */
  dts: string;
  /** How many module methods the glue exposes (excluding `liveObjects` and `release`). */
  exports: number;
  /** Export names skipped by the declaration generator, if any. */
  skipped: string[];
}

/**
 * Per-export view-mode configuration, as the manifest's `[web.views]` table
 * spells it: `true` puts every buffer value of the export (each `Bytes`/
 * `Array[byte]` parameter and the result) in view mode; a table lists the
 * values that take the mode, keyed `arg0`, `arg1`, ... (parameter positions,
 * because the ABI section records types, not names) and `result`.
 */
export type GlueViewSpec = Record<string, true | Record<string, boolean>>;

/**
 * Per-export char mapping, as the manifest's `[web.chars]` table spells it:
 * `"string"` maps that export's `char` parameters and results to
 * one-character strings instead of the default code point number.
 */
export type GlueCharSpec = Record<string, string>;

/** Raised when the per-export configuration names something the module's own signature does not carry. */
export class GlueConfigError extends Error {}

/** The scalar validation expression per rho scalar name, in generated code. */
const SCALAR_CHECKS: Record<string, (arg: string) => string> = {
  i32: (a) => `Number.isSafeInteger(${a}) && ${a} >= -2147483648 && ${a} <= 2147483647`,
  i64: (a) =>
    `typeof ${a} === "bigint" && ${a} >= -9223372036854775808n && ${a} <= 9223372036854775807n`,
  f32: (a) => `typeof ${a} === "number"`,
  f64: (a) => `typeof ${a} === "number"`,
  byte: (a) => `Number.isSafeInteger(${a}) && ${a} >= 0 && ${a} <= 255`,
  char: (a) =>
    `typeof ${a} === "number" && Number.isSafeInteger(${a}) && ${a} >= 0 && ${a} <= 0x10ffff && !(${a} >= 0xd800 && ${a} <= 0xdfff)`,
  bool: (a) => `typeof ${a} === "boolean"`,
};

/** The human phrase each kind expects, for the TypeError text. */
function expectedOf(value: RhoAbiValueType): string {
  if (value.kind === "scalar") {
    switch (value.name) {
      case "i32":
        return "an i32 (integer in [-2147483648, 2147483647])";
      case "i64":
        return "an i64 (bigint in [-9223372036854775808, 9223372036854775807])";
      case "f32":
      case "f64":
        return "a number (NaN and ±Infinity pass through exactly)";
      case "byte":
        return "a byte (integer in [0, 255])";
      case "char":
        return "a char (a Unicode scalar value: an integer in [0, 1114111] outside the surrogate range)";
      case "bool":
        return "a boolean";
    }
  }
  if (value.kind === "string") return "a string";
  return "a Uint8Array";
}

/** The phrase a char parameter expects, under the export's mapping. */
function charExpected(stringMode: boolean): string {
  return stringMode
    ? 'a string holding exactly one code point (a char, astral included, e.g. "a" or "🎉")'
    : "a char (a Unicode scalar value: an integer in [0, 1114111] outside the surrogate range)";
}

/** The JS expression validating one argument against its boundary value. */
function checkExpr(value: RhoAbiValueType, arg: string, charStringMode: boolean): string | undefined {
  if (value.kind === "scalar") {
    if (value.name === "char" && charStringMode) return `typeof ${arg} === "string" && oneChar(${arg})`;
    return SCALAR_CHECKS[value.name ?? ""]?.(arg);
  }
  if (value.kind === "string") return `typeof ${arg} === "string"`;
  return `${arg} instanceof Uint8Array`;
}

/** True when the boundary value is a buffer kind (Bytes or Array[byte]). */
function isBufferKind(value: RhoAbiValueType | undefined): boolean {
  return value !== undefined && (value.kind === "bytes" || value.kind === "array-byte");
}

/** True when the boundary value is a char. */
function isChar(value: RhoAbiValueType | undefined): boolean {
  return value !== undefined && value.kind === "scalar" && value.name === "char";
}

/**
 * True when an import needs the glue's wrapper: a rich value anywhere
 * (decoded parameters in, allocated results out through the module's own
 * rho_abi_alloc) or a bool cell (the JS boolean <-> wasm i32 conversion the
 * declarations spell). An extern with neither passes through untouched.
 */
function needsImportWrapper(imp: RhoAbiImport): boolean {
  const hasBool = (v: RhoAbiValueType | undefined): boolean =>
    v !== undefined && v.kind === "scalar" && v.name === "bool";
  return (
    imp.params.some((p) => p.kind !== "scalar" || hasBool(p)) ||
    (imp.result !== undefined && (imp.result.kind !== "scalar" || hasBool(imp.result)))
  );
}

/**
 * The view-mode values one export takes, resolved and validated against the
 * module's own signature (see `GlueViewSpec`): exactly the row the glue's
 * declarations and its view machinery both read, so the generated `.d.ts`
 * cannot name a view the JS does not hand out.
 */
export interface GlueResolvedViews {
  /** Parameter positions in view mode (validated buffer parameters). */
  params: number[];
  /** True when the export's buffer result takes the mode. */
  result: boolean;
  /** The buffer result's kind, when the result takes the mode. */
  resultKind?: "bytes" | "array-byte";
}

/**
 * Resolve the per-export configuration against the module's own signatures:
 * a view key must name an existing buffer parameter (`argN`) or a buffer
 * result, and a char mapping must name an export that carries a char. A
 * configuration that names anything else is a build-time `GlueConfigError` —
 * the manifest is strict, and the glue it describes must exist.
 */
function resolveBoundaryConfig(
  abi: RhoAbi,
  declaredNames: Set<string>,
  views: GlueViewSpec | undefined,
  chars: GlueCharSpec | undefined,
): Map<string, GlueResolvedViews> {
  const byName = new Map<string, RhoAbiExport>();
  for (const exp of abi.exports) byName.set(exp.name, exp);

  const resolved = new Map<string, GlueResolvedViews>();
  if (views !== undefined) {
    for (const [name, spec] of Object.entries(views)) {
      const exp = byName.get(name);
      if (exp === undefined || exp.kind !== "fn" || !declaredNames.has(name)) {
        throw new GlueConfigError(`web.views.${name}: no exported function '${name}' in this module`);
      }
      if (spec === true) {
        const params = exp.params.map((p, i) => (isBufferKind(p) ? i : -1)).filter((i) => i >= 0);
        const result = isBufferKind(exp.result);
        if (params.length === 0 && !result) {
          throw new GlueConfigError(
            `web.views.${name}: the export has no Bytes/Array[byte] parameter or result to view`,
          );
        }
        resolved.set(name, {
          params,
          result,
          ...(result ? { resultKind: exp.result!.kind as "bytes" | "array-byte" } : {}),
        });
      } else {
        if (typeof spec !== "object" || Array.isArray(spec)) {
          throw new GlueConfigError(
            `web.views.${name}: must be true or a table keyed arg0.../result, found ${typeof spec}`,
          );
        }
        const params: number[] = [];
        let result = false;
        for (const [key, value] of Object.entries(spec)) {
          if (value !== true) {
            throw new GlueConfigError(`web.views.${name}.${key}: must be true — list only the values that cross as views`);
          }
          if (key === "result") {
            if (!isBufferKind(exp.result)) {
              throw new GlueConfigError(
                `web.views.${name}.result: the export's result is not a Bytes/Array[byte] value`,
              );
            }
            result = true;
          } else if (/^arg\d+$/.test(key)) {
            const i = Number(key.slice(3));
            if (i >= exp.params.length) {
              throw new GlueConfigError(
                `web.views.${name}.${key}: the export has ${exp.params.length} parameter${exp.params.length === 1 ? "" : "s"}`,
              );
            }
            if (!isBufferKind(exp.params[i])) {
              throw new GlueConfigError(
                `web.views.${name}.${key}: parameter ${i} is not a Bytes/Array[byte] value — only buffers cross as views`,
              );
            }
            params.push(i);
          } else {
            throw new GlueConfigError(
              `web.views.${name}.${key}: unknown value key — name a parameter as arg0, arg1, ... or the result`,
            );
          }
        }
        if (params.length === 0 && !result) {
          throw new GlueConfigError(`web.views.${name}: names no value — set true, or list arg0.../result keys`);
        }
        resolved.set(name, {
          params,
          result,
          ...(result ? { resultKind: exp.result!.kind as "bytes" | "array-byte" } : {}),
        });
      }
    }
  }

  if (chars !== undefined) {
    for (const [name, mapping] of Object.entries(chars)) {
      const exp = byName.get(name);
      if (exp === undefined || exp.kind !== "fn" || !declaredNames.has(name)) {
        throw new GlueConfigError(`web.chars.${name}: no exported function '${name}' in this module`);
      }
      if (mapping !== "string") {
        throw new GlueConfigError(`web.chars.${name}: invalid mapping '${mapping}' — use "string"`);
      }
      const hasChar =
        exp.params.some(isChar) || isChar(exp.result);
      if (!hasChar) {
        throw new GlueConfigError(`web.chars.${name}: the export has no char parameter or result to map`);
      }
    }
  }

  return resolved;
}

/** What `generateGlueDeclarations` produced for one module. */
export interface GlueDeclarationResult {
  /** The full `.d.ts` text for the glue's surface, newline-terminated. */
  text: string;
  /** How many module methods the `RhoModule` interface declares. */
  exports: number;
}

/** Options of `generateGlueDeclarations` — all optional. */
export interface GlueDeclarationOptions {
  /**
   * The module's name (the manifest's `module-name`, say), named in a header
   * line of the generated text when given. Cosmetic only; the declarations
   * are the same either way.
   */
  moduleName?: string;
  /**
   * The per-export char mapping ([web.chars]): for each export mapped to
   * strings, the char positions it maps — `params` lists the parameter
   * positions, `result` says the result maps too. A mapped position spells
   * `string` instead of the code-point `number`. `generateGlue` builds this
   * from the manifest's `[web.chars]` table; a caller outside the CLI passes
   * its own resolved configuration in the same shape.
   */
  charStrings?: Map<string, { params: number[]; result: boolean }>;
  /**
   * The resolved view-mode values per export (see `GlueResolvedViews`): an
   * export with a view-mode result carries the lifetime law in its doc
   * comment, and a view-mode `Array[byte]` result spells `Uint8Array` (the
   * byte-packed shape law). `generateGlue` builds this from the manifest's
   * `[web.views]` table, validated against the module's own signatures.
   */
  views?: Map<string, GlueResolvedViews>;
}

/**
 * The glue-flavored declarations: an async `load()` resolving to a
 * `RhoModule` object with one method per export plus a `liveObjects()` leak
 * counter and — when any export crosses a buffer result as a view — a
 * `release(view)` for the objects those views wrap, and the `RhoImports`
 * interface for the module's externs with the import-side spelling the glue
 * enforces (a rich result carries `| null`, the allocation-failure report —
 * one law, `rhoValueTsType`'s `"glue-import"` flavor). The walk and skip
 * rules are the compiler's raw flavor's (see `walkDeclarableMethods`, called
 * by the caller so its skip list can gate the glue's own method surface);
 * the shape is the glue's, which is why this text is generated beside the
 * glue rather than in the compiler. The per-export configuration is applied
 * on top of the boundary table's spellings: a char position with the string
 * mapping spells `string`, a view-mode method carries the lifetime law in
 * its doc comment.
 *
 * Exported so a host embedding the glue — `@play-rho/vite-plugin` does —
 * spells its import surface from the same law instead of re-reading the ABI.
 */
export function generateGlueDeclarations(
  walked: NonNullable<ReturnType<typeof walkDeclarableMethods>>,
  opts?: GlueDeclarationOptions,
): GlueDeclarationResult {
  const who = walked.compilerVersion !== "" ? `rho ${walked.compilerVersion}` : "rho";
  const lines = [
    `// Generated by ${who} from the module's rho_abi section — do not edit.`,
    `// rho ABI version ${walked.version}.`,
  ];
  if (opts?.moduleName !== undefined) {
    lines.push(`// Module: ${opts.moduleName}.`);
  }
  const hasViews = opts?.views !== undefined && [...opts.views.values()].some((v) => v.result);
  const declared = walked.methods.map((method) => {
    const charInfo = opts?.charStrings?.get(method.name);
    const params = method.params.map(
      (t, i) => (charInfo !== undefined && charInfo.params.includes(i) && t === "number" ? "string" : t),
    );
    const viewInfo = opts?.views?.get(method.name);
    // A view-mode result keeps its copy-mode type's identity (a typed array
    // over module memory) but spells the shape the payload's own law gives
    // it: byte-packed Bytes and byte-packed Array[byte] are both a
    // Uint8Array (one byte per element).
    const result =
      viewInfo !== undefined && viewInfo.result && viewInfo.resultKind === "array-byte"
        ? "Uint8Array"
        : charInfo !== undefined && charInfo.result && method.result === "number"
          ? "string"
          : method.result;
    const docs: string[] = [];
    if (viewInfo !== undefined && viewInfo.result) {
      docs.push(
        "  /** Zero-copy view over module memory: valid until a call that may grow memory",
        "   *  (a growth detaches it — byteLength then reads 0) or until release(view).",
        "   *  Copy out (slice()) to keep the values past either.",
        "   */",
      );
    }
    if (charInfo !== undefined) {
      docs.push(
        "  /** char mapped to a one-character string ([web.chars]): a parameter holds exactly",
        "   *  one code point (astral included); a result outside the scalar range reads as",
        '   *  U+FFFD. The default mapping is the code point number.',
        "   */",
      );
    }
    return [...docs, `  ${method.name}(${params.map((t, i) => `arg${i}: ${t}`).join(", ")}): ${result};`];
  });

  if (walked.methods.length > 0) lines.push("");
  lines.push("export interface RhoModule {");
  lines.push(...declared.flat());
  if (hasViews) {
    lines.push(
      "  /** Releases the module-owned object a view wraps (the view law's rho_abi_free):",
      "   *  never calling it leaks, and liveObjects() shows the leak; a copy or an",
      "   *  already-released view is refused with a TypeError.",
      "   */",
    );
    lines.push("  release(view: Uint8Array): void;");
  }
  lines.push("  /** Live heap objects — the module's exit-time leak counter. */");
  lines.push("  liveObjects(): number;");
  lines.push("}");

  // The import surface, keyed by the module names the import section
  // carries. A rich value crosses in the GLUE's natural spelling: a string
  // parameter arrives decoded, a buffer parameter as a live Uint8Array view
  // (the borrow law in the doc), and a rich result is the JS value the glue
  // allocates through the module's own rho_abi_alloc — with `null` spelled
  // as the allocation-failure report. Scalars spell exactly as the exports
  // do (a `char` is its code point number; the [web.chars] mapping is an
  // export configuration and does not apply here).
  if (walked.imports.length > 0) {
    lines.push("");
    lines.push("/**");
    lines.push(" * The host functions this module imports (its `extern` declarations), keyed");
    lines.push(" * by the module names the import section carries — pass them through");
    lines.push(" * `load`'s `options.imports`.");
    lines.push(" *");
    lines.push(" * A rich parameter (string / Uint8Array) is BORROWED for the call only:");
    lines.push(" * the module owns the object and releases it itself, the buffer view reads");
    lines.push(" * module memory directly, and neither survives past the call (a growth");
    lines.push(" * detaches every view over module memory). A rich result may be a plain");
    lines.push(" * JS string / Uint8Array — the glue allocates it through the module's own");
    lines.push(" * rho_abi_alloc and the module owns the object from the call on — or");
    lines.push(" * `null` to report allocation failure, which traps the call (kind-6");
    lines.push(" * record). Anything else raises TypeError naming the import before");
    lines.push(" * anything crosses.");
    lines.push(" */");
    lines.push("export interface RhoImports {");
    const byModule = new Map<string, RhoAbiImport[]>();
    for (const imp of walked.imports) {
      const group = byModule.get(imp.module);
      if (group === undefined) byModule.set(imp.module, [imp]);
      else group.push(imp);
    }
    for (const [mod, group] of byModule) {
      lines.push(`  ${JSON.stringify(mod)}: {`);
      for (const imp of group) {
        const params = imp.params.map((t, i) => `arg${i}: ${rhoValueTsType(t) ?? "number"}`).join(", ");
        // The import-side spelling is one law, `rhoValueTsType`'s
        // `"glue-import"` flavor: a rich result spells `| null` — the
        // allocation-failure report the wrapper's 0 crossing carries — and
        // a scalar result spells exactly as the exports do.
        const result = imp.result === undefined ? "void" : (rhoValueTsType(imp.result, "glue-import") ?? "number");
        lines.push(`    ${JSON.stringify(imp.name)}(${params}): ${result};`);
      }
      lines.push("  };");
    }
    lines.push("}");
    lines.push("");
    lines.push("export interface LoadOptions {");
    lines.push("  /** Receives the program's fd 1/fd 2 text, one call per write. */");
    lines.push("  write?: (text: string, fd: number) => void;");
    lines.push("  /** Serves stdin bytes for read_line(); null ends the input. */");
    lines.push("  read?: () => Uint8Array | null;");
    lines.push("  /** The host functions this module imports (see RhoImports). */");
    lines.push("  imports?: RhoImports;");
    lines.push("}");
  } else {
    lines.push("");
    lines.push("export interface LoadOptions {");
    lines.push("  /** Receives the program's fd 1/fd 2 text, one call per write. */");
    lines.push("  write?: (text: string, fd: number) => void;");
    lines.push("  /** Serves stdin bytes for read_line(); null ends the input. */");
    lines.push("  read?: () => Uint8Array | null;");
    lines.push("  /** Extra host imports for `extern` declarations, keyed module.field. */");
    lines.push("  imports?: WebAssembly.Imports;");
    lines.push("}");
  }
  lines.push("");
  lines.push("export declare function load(source: BufferSource, options?: LoadOptions): Promise<RhoModule>;");
  return { text: lines.map((line) => `${line}\n`).join(""), exports: walked.methods.length };
}

/** The largest buffer the glue will ask the module to allocate, in bytes. */
const MAX_BYTES = 2147483647;
/**
 * The largest `Array[byte]` the glue will ask the module to allocate: the
 * array is byte-packed (one byte per element), so the allocation is `len`
 * bytes under the same i32 ceiling the byte kinds answer to.
 */
const MAX_ELEMS = MAX_BYTES;

/**
 * Generate the glue text and its declarations for a compiled module.
 * `imports` is the module's own import section as the CLI enumerated it;
 * only declared pairs get shims. `views` and `chars` are the manifest's
 * per-export boundary configurations, validated here against the module's
 * own signatures. Returns undefined when the module carries no readable
 * `rho_abi` section (nothing to generate from).
 */
export function generateGlue(
  wasm: Uint8Array,
  imports: ModuleImport[],
  opts?: {
    moduleName?: string;
    compilerVersion?: string;
    views?: GlueViewSpec;
    chars?: GlueCharSpec;
  },
): GlueResult | undefined {
  const abi = readRhoAbi(wasm);
  if (abi === undefined) return undefined;

  // The glue exposes exactly the names the declaration walk declares:
  // anything it skipped (not a safe identifier, reserved, taken, or outside
  // the boundary table) has no method here either.
  const skipped: string[] = [];
  const walked = walkDeclarableMethods(wasm, skipped);
  // Without a readable section there is no API; with no functions to declare
  // the glue still works (a main-only program), so the JS is always produced.
  const who = opts?.compilerVersion ?? abi.compilerVersion;
  const declaredNames = new Set<string>(walked?.methods.map((m) => m.name) ?? []);
  const resolved = resolveBoundaryConfig(abi, declaredNames, opts?.views, opts?.chars);

  // The char positions each export maps to strings, for the declarations.
  const charStrings = new Map<string, { params: number[]; result: boolean }>();
  for (const [name, exp] of abi.exports.entries()) {
    if (!declaredNames.has(exp.name) || exp.kind !== "fn") continue;
    const chars = (opts?.chars?.[exp.name] ?? "") === "string";
    if (!chars) continue;
    charStrings.set(exp.name, {
      params: exp.params.map((p, i) => (isChar(p) ? i : -1)).filter((i) => i >= 0),
      result: isChar(exp.result),
    });
  }

  // The extern surface, keyed the way the generated import loop looks it up:
  // a rich one gets a WRAPPER installed between the host's function and the
  // module (decode rich parameters out, allocate+fill rich results through
  // the module's own rho_abi_alloc), a scalar one passes through untouched.
  const importByKey = new Map<string, RhoAbiImport>();
  for (const imp of abi.imports) importByKey.set(`${imp.module}.${imp.name}`, imp);

  const lines: string[] = [];
  const emit = (line = ""): void => void lines.push(line);

  emit(`// Generated by ${who !== "" ? `rho ${who}` : "rho"} from the module's rho_abi section — do not edit.`);
  emit(`// rho ABI version ${abi.version}.`);
  if (opts?.moduleName !== undefined) emit(`// Module: ${opts.moduleName}.`);
  emit("//");
  emit("// Boundary contract (rich values cross as heap pointers; the length sits");
  emit("//   in the object header at +12 for every shape):");
  emit("// - A string parameter is encoded to UTF-8, the host allocates the module");
  emit("//   buffer with rho_abi_alloc(len, kind) — kind is the section's own kind");
  emit("//   code — writes at ptr+20 and passes ptr. The module owns the object");
  emit("//   from the call on and releases it itself.");
  emit("// - A Uint8Array parameter (Bytes / Array[byte]) allocates with its own");
  emit("//   kind code and writes through the data pointer at obj+20; the object");
  emit("//   arrives in the exact shape the module's signature names.");
  emit("// - A rich result is the object's pointer; its length sits in the object");
  emit("//   header at +12 (a string's bytes are inline at ptr+20, a Uint8Array");
  emit("//   result's payload behind the data pointer at ptr+20). The glue reads");
  emit("//   the header, copies the bytes out (string decode is non-fatal: invalid");
  emit("//   UTF-8 reads as U+FFFD), then releases the object with");
  emit("//   rho_abi_free(ptr) — the module's own drop, one call, exactly once.");
  emit("// - A char value rides a wasm i32: its Unicode scalar value. The default");
  emit("//   mapping is the code point number; an export with the string mapping");
  emit("//   takes a string of exactly one code point and returns one-character");
  emit("//   strings — a result outside the scalar range reads as U+FFFD, the same");
  emit("//   non-fatal law the string decode has.");
  emit("// - A view-mode buffer result ([web.views]) is not copied and not freed:");
  emit("//   it comes back as a real typed array over the result object's payload");
  emit("//   region in module memory — a Uint8Array for a Bytes result (byte-packed),");
  emit("//   a Uint8Array for an Array[byte] result too (byte-packed, one byte per");
  emit("//   element) — host-owned until release(view) frees it.");
  emit("//   Never calling release leaks (liveObjects() shows it), releasing a copy");
  emit("//   or twice is a TypeError. A view is valid until a call that may grow");
  emit("//   memory — a growth detaches every ArrayBuffer the old memory backed");
  emit("//   (byteLength reads 0), so any typed array over module memory dies with");
  emit("//   it — and until release(view), which frees the region. Every view");
  emit("//   handed out is created over the memory current at that call's end,");
  emit("//   never over a detached buffer, and this glue's own caches re-wrap when");
  emit("//   memory.buffer's identity or byte length changes. A view-mode buffer");
  emit("//   parameter allocates in module memory exactly once (one copy in — the");
  emit("//   only copy the wasm model permits) and the module owns it from the");
  emit("//   call on, view or not; a kernel that transforms it in place and");
  emit("//   returns it hands the same region back through the result view.");
  emit(`// - Buffer lengths are checked against ${MAX_BYTES} (the largest request an`);
  emit("//   addressable linear memory could honor) before anything crosses.");
  emit("// - Every parameter is validated before the call; a wrong call raises");
  emit("//   TypeError naming the parameter and never traps the module. A module");
  emit("//   that traps MID-call may retain its parameter buffers (its RC pass dies");
  emit("//   with the call); clean calls leave nothing behind.");
  emit("// - IMPORTS (extern declarations) read the same law backwards: a rich");
  emit("//   parameter arrives decoded — a JS string, or a Uint8Array view over");
  emit("//   module memory the module owns and the host borrows for the call only");
  emit("//   (never retain it past the call; a growth detaches every view over");
  emit("//   module memory, so a host callback that calls back into the module");
  emit("//   invalidates the views it was handed). A rich result may be a JS");
  emit("//   string / Uint8Array — the glue allocates it through the module's own");
  emit("//   rho_abi_alloc and the module owns the object from the call on — or");
  emit("//   null/undefined, which crosses as 0 and reports allocation failure");
  emit("//   (the call traps with the kind-6 record; that is the one way null");
  emit("//   reaches a rich result). Anything else raises TypeError naming the");
  emit("//   import before anything crosses. A bool crossing converts between the");
  emit("//   JS boolean and its wasm i32; every other scalar passes through.");
  emit("");

  // The declared imports, as (module, field) pairs — never a joined string,
  // because a module name may itself carry dots and the split would land in
  // the wrong place.
  const importPairs = imports.map((imp) => [imp.module, imp.name] as const);
  emit(`const IMPORTS = ${JSON.stringify(importPairs.map((p) => [p[0], p[1]]))};`);
  emit("");

  emit("export async function load(source, options = {}) {");
  emit("  const write = options.write ?? (() => {});");
  emit("  const read = options.read ?? (() => null);");
  // The rich-import wrappers, keyed "module.field". A rich extern is
  // WRAPPED, not passed through: the wrapper decodes rich parameters on the
  // way out (a string per the non-fatal decode law, a buffer as a live
  // Uint8Array view over module memory — the borrow law says the host may
  // read it for the call only), converts the bool cells, calls the host
  // function, and — for a rich result — validates the returned JS value,
  // allocates through the module's own rho_abi_alloc, fills the payload,
  // and hands the module the pointer it owns from there; null/undefined
  // crosses as 0, the allocation-failure report that traps with the kind-6
  // record. The wrappers reference V/ALLOC/ENC/DEC, declared further down
  // the same function: fine, because nothing here RUNS until a method call
  // re-enters the module. Scalars cross unwrapped except the bool cells.
  if (importByKey.size > 0) {
    emit("  const WRAP = {");
    for (const imp of abi.imports) {
      if (!needsImportWrapper(imp)) continue;
      const key = JSON.stringify(`${imp.module}.${imp.name}`);
      const args = imp.params.map((_, i) => `arg${i}`).join(", ");
      emit(`    ${key}: (provided) => (${args}) => {`);
      const callArgs: string[] = [];
      imp.params.forEach((param, i) => {
        const arg = `arg${i}`;
        if (param.kind === "scalar") {
          callArgs.push(param.name === "bool" ? `(${arg} !== 0)` : arg);
          return;
        }
        if (param.kind === "string") {
          emit(`      const { view: pv${i}, bytes: pb${i} } = V();`);
          emit(`      const t${i} = DEC.decode(pb${i}.subarray(${arg} + 20, ${arg} + 20 + pv${i}.getUint32(${arg} + 12, true)));`);
          callArgs.push(`t${i}`);
          return;
        }
        // Bytes / Array[byte]: len at +12, byte-packed payload behind the
        // data pointer at +20 — one subarray, a view over module memory.
        emit(`      const { view: pv${i}, bytes: pb${i} } = V();`);
        emit(`      const d${i} = pv${i}.getUint32(${arg} + 20, true);`);
        emit(`      const t${i} = pb${i}.subarray(d${i}, d${i} + pv${i}.getUint32(${arg} + 12, true));`);
        callArgs.push(`t${i}`);
      });
      const call = `provided(${callArgs.join(", ")})`;
      const result = imp.result;
      if (result === undefined) {
        emit(`      ${call};`);
      } else if (result.kind === "scalar" && result.name === "bool") {
        emit(`      const r = ${call};`);
        emit(`      if (typeof r !== "boolean") throw new TypeError(${JSON.stringify(`${imp.module}.${imp.name}: the result must be a boolean`)});`);
        emit("      return r ? 1 : 0;");
      } else if (result.kind === "scalar") {
        emit(`      return ${call};`);
      } else {
        emit(`      const r = ${call};`);
        emit("      if (r === null || r === undefined) return 0;");
        if (result.kind === "string") {
          emit(`      if (typeof r !== "string") throw new TypeError(${JSON.stringify(`${imp.module}.${imp.name}: the result must be a string (or null to report allocation failure)`)});`);
          emit("      const e = ENC.encode(r);");
          emit(`      if (e.length > ${MAX_BYTES}) throw new TypeError(${JSON.stringify(`${imp.module}.${imp.name}: the result must be a string of at most ${MAX_BYTES} bytes`)});`);
          emit(`      const p = ALLOC(e.length, ${ABI_VALUE_KIND_CODES.string});`);
          emit("      V().bytes.set(e, p + 20);");
          emit("      return p;");
        } else {
          emit(`      if (!(r instanceof Uint8Array)) throw new TypeError(${JSON.stringify(`${imp.module}.${imp.name}: the result must be a Uint8Array (or null to report allocation failure)`)});`);
          const isByteElem = result.kind === "array-byte";
          const bound = isByteElem ? MAX_ELEMS : MAX_BYTES;
          const unit = isByteElem ? "elements" : "bytes";
          emit(`      if (r.length > ${bound}) throw new TypeError(${JSON.stringify(`${imp.module}.${imp.name}: the result must be a Uint8Array of at most ${bound} ${unit}`)});`);
          emit(`      if (r.byteLength === 0 && detached(r)) throw new TypeError(${JSON.stringify(`${imp.module}.${imp.name}: the result must be a live Uint8Array (one over a detached ArrayBuffer is refused)`)});`);
          emit(`      const p = ALLOC(r.length, ${ABI_VALUE_KIND_CODES[result.kind as "bytes" | "array-byte"]});`);
          emit("      { const v = V(); v.bytes.set(r, v.view.getUint32(p + 20, true)); }");
          emit("      return p;");
        }
      }
      emit("    },");
    }
    emit("  };");
  }
  emit("  const external = options.imports;");
  emit("  const imports = {};");
  emit("  for (const [module, field] of IMPORTS) {");
  emit("    if (module === \"wasi_snapshot_preview1\" && (field === \"fd_write\" || field === \"fd_read\" || field === \"proc_exit\")) {");
  emit("      imports[module] = imports[module] ?? {};");

  // WASI shims, exactly the declared subset. proc_exit is matched here only
  // so the else branch never demands it from options.imports — the shim
  // itself is installed after the loop (its throw is the run's end). The
  // fd_write/fd_read bodies
  // mirror the compiler's own host shims (iovec walk, streaming decode across
  // iovecs, short-read remainder), so a program behaves identically under
  // both hosts. The view caches re-wrap on a changed buffer identity OR byte
  // length: a grow detaches the old ArrayBuffer, and the detach is what the
  // byte-length check catches even if an identity check alone ran first.
  const wasiFields = new Set(importPairs.filter(([m]) => m === "wasi_snapshot_preview1").map(([, f]) => f));
  if (wasiFields.has("fd_write") || wasiFields.has("fd_read")) {
    emit("      let ioBuf = null, ioLen = 0, ioView = null, ioBytes = null;");
    emit("      const io = () => {");
    emit("        const b = MEM.buffer;");
    emit("        if (b !== ioBuf || b.byteLength !== ioLen) { ioBuf = b; ioLen = b.byteLength; ioView = new DataView(b); ioBytes = new Uint8Array(b); }");
    emit("        return { view: ioView, bytes: ioBytes };");
    emit("      };");
  }
  if (wasiFields.has("fd_write")) {
    emit("      const dec = new TextDecoder();");
    emit("      imports.wasi_snapshot_preview1.fd_write = (fd, iovs, iovsLen, nwritten) => {");
    emit("        if (fd !== 1 && fd !== 2) return 8;");
    emit("        const { view, bytes } = io();");
    emit("        let total = 0;");
    emit("        let text = \"\";");
    emit("        for (let i = 0; i < iovsLen; i++) {");
    emit("          const ptr = view.getUint32(iovs + i * 8, true);");
    emit("          const len = view.getUint32(iovs + i * 8 + 4, true);");
    emit("          text += dec.decode(bytes.subarray(ptr, ptr + len), { stream: i < iovsLen - 1 });");
    emit("          total += len;");
    emit("        }");
    emit("        view.setUint32(nwritten, total, true);");
    emit("        write(text, fd);");
    emit("        return 0;");
    emit("      };");
  }
  if (wasiFields.has("fd_read")) {
    emit("      let pending = null, pendingOffset = 0;");
    emit("      const pull = (target, start, want) => {");
    emit("        let filled = 0;");
    emit("        while (filled < want) {");
    emit("          if (pending === null || pendingOffset >= pending.length) {");
    emit("            const chunk = read();");
    emit("            pendingOffset = 0;");
    emit("            if (chunk === null || chunk === undefined || chunk.length === 0) { pending = null; break; }");
    emit("            pending = chunk;");
    emit("          }");
    emit("          const take = Math.min(want - filled, pending.length - pendingOffset);");
    emit("          target.set(pending.subarray(pendingOffset, pendingOffset + take), start + filled);");
    emit("          pendingOffset += take;");
    emit("          filled += take;");
    emit("        }");
    emit("        return filled;");
    emit("      };");
    emit("      imports.wasi_snapshot_preview1.fd_read = (fd, iovs, iovsLen, nread) => {");
    emit("        if (fd !== 0) return 8;");
    emit("        const { view, bytes } = io();");
    emit("        let total = 0;");
    emit("        let exhausted = false;");
    emit("        for (let i = 0; i < iovsLen && !exhausted; i++) {");
    emit("          const ptr = view.getUint32(iovs + i * 8, true);");
    emit("          const len = view.getUint32(iovs + i * 8 + 4, true);");
    emit("          const filled = pull(bytes, ptr, len);");
    emit("          total += filled;");
    emit("          exhausted = filled < len;");
    emit("        }");
    emit("        view.setUint32(nread, total, true);");
    emit("        return 0;");
    emit("      };");
  }
  emit("    } else if (module === \"rho\" && field === \"oom\") {");
  emit("      class RhoOOM extends Error {");
  emit("        constructor() { super(\"out of memory\"); this.name = \"RhoOOM\"; }");
  emit("      }");
  emit("      imports.rho = { oom: () => { throw new RhoOOM(); } };");
  emit("    } else {");
  emit("      const provided = external?.[module]?.[field];");
  emit("      if (typeof provided !== \"function\") {");
  emit(`        throw new TypeError(\`load: this module imports "\${module}.\${field}" — supply it via options.imports\`);`);
  emit("      }");
  emit("      imports[module] = imports[module] ?? {};");
  emit("      const wrap = WRAP[module + \".\" + field];");
  emit("      imports[module][field] = wrap !== undefined ? wrap(provided) : provided;");
  emit("    }");
  emit("  }");
  emit("");

  // proc_exit ends the run the way WASI does: the throw is the run's end.
  if (wasiFields.has("proc_exit")) {
    emit("  class RhoExit extends Error {");
    emit("    constructor(code) { super(`rho module exited with status ${code}`); this.name = \"RhoExit\"; this.code = code; }");
    emit("  }");
    emit("  imports.wasi_snapshot_preview1 = imports.wasi_snapshot_preview1 ?? {};");
    emit("  imports.wasi_snapshot_preview1.proc_exit = (code) => { throw new RhoExit(code); };");
    emit("");
  }

  emit("  const { instance } = await WebAssembly.instantiate(source, imports);");
  emit("  const M = instance.exports;");
  emit("  const MEM = M.memory;");
  emit("  let buf = null, bufLen = 0, view = null, bytes = null;");
  emit("  // Views over linear memory, rebuilt whenever a grow replaced the buffer —");
  emit("  // checked by identity AND byte length, because the grow detaches the old");
  emit("  // ArrayBuffer whose detached length reads 0.");
  emit("  const V = () => {");
  emit("    const b = MEM.buffer;");
  emit("    if (b !== buf || b.byteLength !== bufLen) { buf = b; bufLen = b.byteLength; view = new DataView(b); bytes = new Uint8Array(b); }");
  emit("    return { view, bytes };");
  emit("  };");

  const hasRichImports = abi.imports.some(
    (imp) => imp.params.some((p) => p.kind !== "scalar") || (imp.result !== undefined && imp.result.kind !== "scalar"),
  );
  const hasBuffers =
    abi.exports.some(
      (e) => e.kind === "fn" && (e.params.some((p) => p.kind !== "scalar") || (e.result !== undefined && e.result.kind !== "scalar")),
    ) || hasRichImports;
  const hasCharStrings = charStrings.size > 0;
  // The view registry and release() exist only when some export hands out a
  // view result — pay for what the boundary uses.
  const hasViews = [...resolved.values()].some((v) => v.result);
  // Validation applies to scalars too, so `fail` exists whenever any export
  // is exposed; the buffer machinery only when a rich value crosses.
  if (declaredNames.size > 0) {
    emit("  const fail = (fn, param, expected) => {");
    emit("    throw new TypeError(`${fn}: parameter '${param}' must be ${expected}`);");
    emit("  };");
  }
  if (hasCharStrings) {
    emit("  // Exactly one code point, surrogate pairs included and lone surrogates");
    emit("  // refused: the one-character law of the [web.chars] string mapping.");
    emit("  const oneChar = (s) => {");
    emit("    const n = s.length;");
    emit("    if (n === 1) { const c = s.charCodeAt(0); return c < 0xd800 || c > 0xdfff; }");
    emit("    if (n === 2) { const c = s.charCodeAt(0); return c >= 0xd800 && c <= 0xdbff && s.charCodeAt(1) >= 0xdc00 && s.charCodeAt(1) <= 0xdfff; }");
    emit("    return false;");
    emit("  };");
  }
  if (hasBuffers) {
    emit("  const ALLOC = M.rho_abi_alloc;");
    emit("  const FREE = M.rho_abi_free;");
    emit("  const ENC = new TextEncoder();");
    emit("  const DEC = new TextDecoder(); // non-fatal: invalid UTF-8 reads as U+FFFD");
    emit("  // A host typed array over a DETACHED ArrayBuffer reads as length 0 —");
    emit("  // exactly an empty buffer to every read — but writing through it throws,");
    emit("  // and reading a byte out of one hands the fill `undefined`. A zero-length");
    emit("  // argument is probed (slice throws exactly on a detached buffer), so a");
    emit("  // detached one is refused here by name, never deeper and never silently.");
    emit("  const detached = (a) => {");
    emit("    try { a.buffer.slice(0, 0); return false; } catch { return true; }");
    emit("  };");
    emit("");
  }
  if (hasViews) {
    emit("  // The live view results, keyed by the view object, valued by the result");
    emit("  // object each wraps. The objects stay host-owned until release(view) —");
    emit("  // never releasing leaks, and the leak shows in liveObjects().");
    emit("  const VIEWS = new Map();");
    emit("  const release = (view) => {");
    emit("    if (!(view instanceof Uint8Array)) {");
    emit(`      fail("release", "view", "a live view this module handed out (a Uint8Array over module memory)");`);
    emit("    }");
    emit("    const obj = VIEWS.get(view);");
    emit("    if (obj === undefined) {");
    emit(`      fail("release", "view", "a live view this module handed out — a copy, or one already released, is refused");`);
    emit("    }");
    emit("    VIEWS.delete(view);");
    emit("    FREE(obj);");
    emit("  };");
    emit("");
  }

  // One method per declared fn export, in section order.
  for (const exp of abi.exports) {
    if (exp.kind !== "fn" || !declaredNames.has(exp.name)) continue;
    const conf = resolved.get(exp.name);
    const charString = (opts?.chars?.[exp.name] ?? "") === "string";

    emit(`  const ${exp.name} = (${exp.params.map((_, i) => `arg${i}`).join(", ")}) => {`);
    // Validate everything first: no allocation, no crossing on a wrong call.
    exp.params.forEach((param, i) => {
      const arg = `arg${i}`;
      const check = checkExpr(param, arg, charString)!;
      const expected = param.kind === "scalar" && param.name === "char" && charString
        ? JSON.stringify(charExpected(true))
        : JSON.stringify(expectedOf(param));
      emit(`    if (!(${check})) fail(${JSON.stringify(exp.name)}, ${JSON.stringify(arg)}, ${expected});`);
    });
    // Encode rich parameters.
    const buffers: { arg: number; encoded: string; len: string; ptr: string }[] = [];
    exp.params.forEach((param, i) => {
      if (param.kind === "scalar") return;
      const encoded = `b${i}`;
      if (param.kind === "string") {
        emit(`    const ${encoded} = ENC.encode(arg${i});`);
      } else {
        emit(`    const ${encoded} = arg${i};`);
      }
      // The length bound is the allocation the kind asks the module for:
      // bytes for a string or Bytes value, element slots for Array[byte]
      // (the array law's 4-byte word slots keep 4*len inside the same i32
      // ceiling the byte kinds answer to).
      const isByteElem = param.kind === "array-byte";
      const bound = isByteElem ? MAX_ELEMS : MAX_BYTES;
      const unit = isByteElem ? "elements" : "bytes";
      const expected = JSON.stringify(`${expectedOf(param)} of at most ${bound} ${unit}`);
      emit(`    if (${encoded}.length > ${bound}) fail(${JSON.stringify(exp.name)}, ${JSON.stringify(`arg${i}`)}, ${expected});`);
      emit(`    if (${encoded}.byteLength === 0 && detached(${encoded})) fail(${JSON.stringify(exp.name)}, ${JSON.stringify(`arg${i}`)}, ${JSON.stringify("a live Uint8Array (one over a detached ArrayBuffer is refused)")});`);
      buffers.push({ arg: i, encoded, len: `${encoded}.length`, ptr: `p${i}` });
    });
    // Allocate + fill (views refreshed: ALLOC may grow memory). A string
    // buffer's payload sits inline at ptr+20; a Bytes payload lives behind
    // the data pointer at obj+20, byte-packed; an Array[byte] payload is
    // byte-packed the same way — one byte per element behind the same
    // pointer (the allocator zeroed the slots, so the host writes each
    // byte into place). A
    // view-mode buffer parameter takes the same pathway — one copy in, then
    // the module owns it.
    for (const b of buffers) {
      const param = exp.params[b.arg]!;
      // The allocator's kind parameter is the section's own kind code.
      const kindCode = ABI_VALUE_KIND_CODES[param.kind];
      emit(`    const ${b.ptr} = ALLOC(${b.len}, ${kindCode});`);
      if (param.kind === "string") {
        emit(`    V().bytes.set(${b.encoded}, ${b.ptr} + 20);`);
      } else if (param.kind === "bytes") {
        emit(`    { const v = V(); v.bytes.set(${b.encoded}, v.view.getUint32(${b.ptr} + 20, true)); }`);
      } else {
        emit(`    { const v = V(); const d = v.view.getUint32(${b.ptr} + 20, true); v.bytes.set(${b.encoded}, d); }`);
      }
    }
    // Call with the boundary arguments: one pointer per rich value; a char
    // in the string mapping rides its code point.
    const callArgs: string[] = [];
    exp.params.forEach((param, i) => {
      if (param.kind === "scalar") {
        if (param.name === "char" && charString) {
          callArgs.push(`arg${i}.codePointAt(0)`);
        } else {
          callArgs.push(`arg${i}`);
        }
      } else {
        const b = buffers.find((x) => x.arg === i)!;
        callArgs.push(b.ptr);
      }
    });
    const richResult = exp.result !== undefined && exp.result.kind !== "scalar";
    const call = `M.${exp.name}(${callArgs.join(", ")})`;
    if (!richResult) {
      if (exp.result !== undefined && exp.result.kind === "scalar" && exp.result.name === "char" && charString) {
        // A char in the string mapping converts back to a one-character
        // string; a value outside the scalar range reads as U+FFFD, the same
        // non-fatal law the string decode has (only a hand-built module can
        // produce one — rho's own char law keeps its values scalar).
        emit(`    const cp = ${call};`);
        emit(`    return cp >= 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : "\\uFFFD";`);
      } else if (exp.result !== undefined && exp.result.kind === "scalar" && exp.result.name === "bool") {
        // A bool rides a wasm i32; expose the boolean the declarations spell.
        emit(`    return ${call} !== 0;`);
      } else {
        emit(`    return ${call};`);
      }
    } else {
      // A rich result is the object's pointer; its length sits in the
      // header at +12 (the one offset every boundary shape shares). In
      // view mode the payload is NOT copied out and the object is NOT
      // released: the host reads it through a real Uint8Array over module
      // memory and releases the object with release(view). Views are
      // refreshed after the call, which may have grown memory, so the view
      // is always created over the buffer current at the call's end.
      emit(`    const r = ${call};`);
      if (exp.result!.kind === "string") {
        emit("    const { view: rv, bytes: rb } = V();");
        emit("    const len = rv.getUint32(r + 12, true);");
        emit("    const text = DEC.decode(rb.subarray(r + 20, r + 20 + len));");
        emit("    FREE(r);");
        emit("    return text;");
      } else if (conf?.result === true) {
        // Zero-copy view mode: the payload region of the host-owned result
        // object, no copy out, no release — release(view) frees it. A view
        // is valid until a call that may grow memory (a growth detaches it)
        // or until its release. The view's shape is the payload's own law:
        // a Bytes payload and an Array[byte] payload are both byte-packed
        // (a Uint8Array over the region, one byte per element). Views are
        // refreshed after the call, which may have grown memory, so every
        // view is created over the buffer current at the call's end.
        emit("    const { view: rv } = V();");
        emit("    const len = rv.getUint32(r + 12, true);");
        emit("    const data = rv.getUint32(r + 20, true);");
        emit("    const out = new Uint8Array(MEM.buffer, data, len);");
        emit("    VIEWS.set(out, r);");
        emit("    return out;");
      } else {
        // Copy mode: the payload is gathered out of the region the result
        // object owns, then the object is released. A Bytes payload and an
        // Array[byte] payload are both byte-packed — one contiguous slice.
        emit("    const { view: rv, bytes: rb } = V();");
        emit("    const len = rv.getUint32(r + 12, true);");
        emit("    const data = rv.getUint32(r + 20, true);");
        emit("    const out = rb.slice(data, data + len);");
        emit("    FREE(r);");
        emit("    return out;");
      }
    }
    emit("  };");
    emit("");
  }

  emit("  return {");
  for (const exp of abi.exports) {
    if (exp.kind === "fn" && declaredNames.has(exp.name)) {
      emit(`    ${exp.name},`);
    }
  }
  if (hasViews) {
    emit("    release,");
  }
  emit("    liveObjects: () => M.__rho_live_objects(),");
  emit("  };");
  emit("}");

  const dts = generateGlueDeclarations(walked!, {
    ...(opts?.moduleName !== undefined ? { moduleName: opts.moduleName } : {}),
    ...(charStrings.size > 0 ? { charStrings } : {}),
    ...(hasViews ? { views: resolved } : {}),
  });

  return {
    js: lines.map((line) => `${line}\n`).join(""),
    dts: dts.text,
    exports: dts.exports,
    skipped,
  };
}
