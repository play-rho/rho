/**
 * Generation of the ES-module JS glue `rho build --web` writes beside a
 * compiled module: one async `load(source, options?)` that instantiates the
 * module and returns an object with one method per exported `pub fn`, typed
 * exactly as the module's `rho_abi` section says (scalars as numbers/bigint/
 * boolean, strings as JS strings over UTF-8, `Bytes` and `Array[byte]` as
 * byte views), plus the glue's own `.d.ts`.
 *
 * The glue is the boundary's enforcement layer, so a wrong call can never
 * trap the module: every parameter is validated in JS before anything
 * crosses (a violation raises `TypeError`, naming the function and the
 * parameter), buffer lengths are bounded before allocation, and memory views
 * are cached per `ArrayBuffer` and refreshed after every step that may grow
 * linear memory (`rho_abi_alloc`, any export call). String parameters are
 * encoded with `TextEncoder` (always valid UTF-8); string results are decoded
 * with a non-fatal `TextDecoder`, so a byte sequence that is not well-formed
 * UTF-8 decodes to U+FFFD rather than throwing — rho strings are always
 * valid, but a host may pass raw buffer kinds through and read them back as
 * strings only at its own discretion. A rich result returns the object's
 * pointer with its length in the header at +12 (see wasm/abiwrappers.ts);
 * the glue reads the header, copies the payload out of linear memory, then
 * releases the object with `rho_abi_free`.
 *
 * Imports: a module that declares none instantiates with an empty import
 * object; a program's WASI shims (`proc_exit`, `fd_write`, `fd_read`) and the
 * `rho.oom` hook are built exactly when the module declares them (the CLI
 * enumerates the import section at build time and embeds the list); anything
 * else is an `extern` the host supplies through `options.imports`.
 *
 * The text is a pure function of the module bytes and the enumerated import
 * list: same module, same glue. This module stays CLI-side on purpose — the
 * compiler package remains free of Node-only APIs and its ABI reader
 * (`readRhoAbi`) is browser-usable, so a server could generate the same glue.
 */

import { ABI_VALUE_KIND_CODES, readRhoAbi, walkDeclarableMethods, type RhoAbiValueType } from "@play-rho/compiler";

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
  /** How many module methods the glue exposes (excluding `liveObjects`). */
  exports: number;
  /** Export names skipped by the declaration generator, if any. */
  skipped: string[];
}

/** The scalar validation expression per rho scalar name, in generated code. */
const SCALAR_CHECKS: Record<string, (arg: string) => string> = {
  i32: (a) => `Number.isSafeInteger(${a}) && ${a} >= -2147483648 && ${a} <= 2147483647`,
  i64: (a) =>
    `typeof ${a} === "bigint" && ${a} >= -9223372036854775808n && ${a} <= 9223372036854775807n`,
  f32: (a) => `typeof ${a} === "number"`,
  f64: (a) => `typeof ${a} === "number"`,
  byte: (a) => `Number.isSafeInteger(${a}) && ${a} >= 0 && ${a} <= 255`,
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
      case "bool":
        return "a boolean";
    }
  }
  if (value.kind === "string") return "a string";
  return "a Uint8Array";
}

/** The JS expression validating one argument against its boundary value. */
function checkExpr(value: RhoAbiValueType, arg: string): string | undefined {
  if (value.kind === "scalar") return SCALAR_CHECKS[value.name ?? ""]?.(arg);
  if (value.kind === "string") return `typeof ${arg} === "string"`;
  return `${arg} instanceof Uint8Array`;
}

/** What the glue's own declaration generation produced. */
interface GlueDts {
  text: string;
  exports: number;
  skipped: string[];
}

/**
 * The glue-flavored declarations: an async `load()` resolving to a
 * `RhoModule` object with one method per export plus a `liveObjects()` leak
 * counter. Same walk and skip rules as the compiler's raw flavor (see
 * `walkDeclarableMethods`); the shape is the glue's, which is why this text
 * is generated beside the glue rather than in the compiler.
 */
function generateGlueDeclarations(
  wasm: Uint8Array,
  opts?: { moduleName?: string },
): GlueDts | undefined {
  const skipped: string[] = [];
  const walked = walkDeclarableMethods(wasm, skipped);
  if (walked === undefined) return undefined;

  const who = walked.compilerVersion !== "" ? `rho ${walked.compilerVersion}` : "rho";
  const lines = [
    `// Generated by ${who} from the module's rho_abi section — do not edit.`,
    `// rho ABI version ${walked.version}.`,
  ];
  if (opts?.moduleName !== undefined) {
    lines.push(`// Module: ${opts.moduleName}.`);
  }
  const declared = walked.methods.map(
    (method) => `  ${method.name}(${method.params.map((t, i) => `arg${i}: ${t}`).join(", ")}): ${method.result};`,
  );

  if (walked.methods.length > 0) lines.push("");
  lines.push("export interface RhoModule {");
  lines.push(...declared);
  lines.push("  /** Live heap objects — the module's exit-time leak counter. */");
  lines.push("  liveObjects(): number;");
  lines.push("}");
  lines.push("");
  lines.push("export interface LoadOptions {");
  lines.push("  /** Receives the program's fd 1/fd 2 text, one call per write. */");
  lines.push("  write?: (text: string, fd: number) => void;");
  lines.push("  /** Serves stdin bytes for read_line(); null ends the input. */");
  lines.push("  read?: () => Uint8Array | null;");
  lines.push("  /** Extra host imports for `extern` declarations, keyed module.field. */");
  lines.push("  imports?: WebAssembly.Imports;");
  lines.push("}");
  lines.push("");
  lines.push("export declare function load(source: BufferSource, options?: LoadOptions): Promise<RhoModule>;");
  return { text: lines.map((line) => `${line}\n`).join(""), exports: walked.methods.length, skipped };
}

/** The largest buffer the glue will ask the module to allocate, in bytes. */
const MAX_BYTES = 2147483647;

/**
 * Generate the glue text and its declarations for a compiled module.
 * `imports` is the module's own import section as the CLI enumerated it;
 * only declared pairs get shims. Returns undefined when the module carries
 * no readable `rho_abi` section (nothing to generate from).
 */
export function generateGlue(
  wasm: Uint8Array,
  imports: ModuleImport[],
  opts?: { moduleName?: string; compilerVersion?: string },
): GlueResult | undefined {
  const abi = readRhoAbi(wasm);
  if (abi === undefined) return undefined;

  const declared = generateGlueDeclarations(wasm, {
    ...(opts?.moduleName !== undefined ? { moduleName: opts.moduleName } : {}),
  });
  // Without a readable section there is no API; with no functions to declare
  // the glue still works (a main-only program), so the JS is always produced.
  const who = opts?.compilerVersion ?? abi.compilerVersion;
  // The glue exposes exactly the names the declaration generator declared:
  // anything it skipped (not a safe identifier, reserved, taken, or outside
  // the boundary table) has no method here either.
  const declaredNames = new Set<string>();
  for (const exp of abi.exports) {
    if (
      exp.kind === "fn" &&
      !["memory", "__rho_live_objects", "main", "_start", "rho_abi_alloc", "rho_abi_free"].includes(exp.name) &&
      !declared!.skipped.includes(exp.name)
    ) {
      declaredNames.add(exp.name);
    }
  }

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
  emit(`// - Buffer lengths are checked against ${MAX_BYTES} (the largest request an`);
  emit("//   addressable linear memory could honor) before anything crosses.");
  emit("// - Every parameter is validated before the call; a wrong call raises");
  emit("//   TypeError naming the parameter and never traps the module. A module");
  emit("//   that traps MID-call may retain its parameter buffers (its RC pass dies");
  emit("//   with the call); clean calls leave nothing behind.");
  emit("");

  // The declared imports, grouped by module name.
  const importPairs = imports.map((imp) => [imp.module, imp.name] as const);
  emit(`const IMPORTS = ${JSON.stringify(importPairs.map((p) => `${p[0]}.${p[1]}`))};`);
  emit("");

  emit("export async function load(source, options = {}) {");
  emit("  const write = options.write ?? (() => {});");
  emit("  const read = options.read ?? (() => null);");
  emit("  const external = options.imports;");
  emit("  const imports = {};");
  emit("  for (const pair of IMPORTS) {");
  emit("    const dot = pair.indexOf(\".\");");
  emit("    const module = pair.slice(0, dot);");
  emit("    const field = pair.slice(dot + 1);");
  emit("    if (module === \"wasi_snapshot_preview1\") {");
  emit("      imports[module] = imports[module] ?? {};");

  // WASI shims, exactly the declared subset. The fd_write/fd_read bodies
  // mirror the compiler's own host shims (iovec walk, streaming decode across
  // iovecs, short-read remainder), so a program behaves identically under
  // both hosts.
  const wasiFields = new Set(importPairs.filter(([m]) => m === "wasi_snapshot_preview1").map(([, f]) => f));
  if (wasiFields.has("fd_write") || wasiFields.has("fd_read")) {
    emit("      let ioBuf = null, ioView = null, ioBytes = null;");
    emit("      const io = () => {");
    emit("        const b = MEM.buffer;");
    emit("        if (b !== ioBuf) { ioBuf = b; ioView = new DataView(b); ioBytes = new Uint8Array(b); }");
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
  emit("      imports[module][field] = provided;");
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
  emit("  let buf = null, view = null, bytes = null;");
  emit("  // Views over linear memory, rebuilt whenever a grow replaced the buffer.");
  emit("  const V = () => {");
  emit("    const b = MEM.buffer;");
  emit("    if (b !== buf) { buf = b; view = new DataView(b); bytes = new Uint8Array(b); }");
  emit("    return { view, bytes };");
  emit("  };");

  const hasBuffers = abi.exports.some(
    (e) => e.kind === "fn" && (e.params.some((p) => p.kind !== "scalar") || (e.result !== undefined && e.result.kind !== "scalar")),
  );
  // Validation applies to scalars too, so `fail` exists whenever any export
  // is exposed; the buffer machinery only when a rich value crosses.
  if (declaredNames.size > 0) {
    emit("  const fail = (fn, param, expected) => {");
    emit("    throw new TypeError(`${fn}: parameter '${param}' must be ${expected}`);");
    emit("  };");
  }
  if (hasBuffers) {
    emit("  const ALLOC = M.rho_abi_alloc;");
    emit("  const FREE = M.rho_abi_free;");
    emit("  const ENC = new TextEncoder();");
    emit("  const DEC = new TextDecoder(); // non-fatal: invalid UTF-8 reads as U+FFFD");
    emit("");
  }

  // One method per declared fn export, in section order.
  for (const exp of abi.exports) {
    if (exp.kind !== "fn" || !declaredNames.has(exp.name)) continue;

    emit(`  const ${exp.name} = (${exp.params.map((_, i) => `arg${i}`).join(", ")}) => {`);
    // Validate everything first: no allocation, no crossing on a wrong call.
    exp.params.forEach((param, i) => {
      const arg = `arg${i}`;
      const check = checkExpr(param, arg)!;
      const expected = JSON.stringify(expectedOf(param));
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
      const expected = JSON.stringify(`${expectedOf(param)} of at most ${MAX_BYTES} bytes`);
      emit(`    if (${encoded}.length > ${MAX_BYTES}) fail(${JSON.stringify(exp.name)}, ${JSON.stringify(`arg${i}`)}, ${expected});`);
      buffers.push({ arg: i, encoded, len: `${encoded}.length`, ptr: `p${i}` });
    });
    // Allocate + fill (views refreshed: ALLOC may grow memory). A string
    // buffer's payload sits inline at ptr+20; a Uint8Array kind's payload
    // lives behind the data pointer at obj+20.
    for (const b of buffers) {
      const param = exp.params[b.arg]!;
      // The allocator's kind parameter is the section's own kind code.
      const kindCode = ABI_VALUE_KIND_CODES[param.kind];
      emit(`    const ${b.ptr} = ALLOC(${b.len}, ${kindCode});`);
      if (param.kind === "string") {
        emit(`    V().bytes.set(${b.encoded}, ${b.ptr} + 20);`);
      } else {
        emit(`    { const v = V(); v.bytes.set(${b.encoded}, v.view.getUint32(${b.ptr} + 20, true)); }`);
      }
    }
    // Call with the boundary arguments: one pointer per rich value.
    const callArgs: string[] = [];
    exp.params.forEach((param, i) => {
      if (param.kind === "scalar") callArgs.push(`arg${i}`);
      else {
        const b = buffers.find((x) => x.arg === i)!;
        callArgs.push(b.ptr);
      }
    });
    const richResult = exp.result !== undefined && exp.result.kind !== "scalar";
    const call = `M.${exp.name}(${callArgs.join(", ")})`;
    if (!richResult) {
      // A bool rides a wasm i32; expose the boolean the declarations spell.
      if (exp.result !== undefined && exp.result.kind === "scalar" && exp.result.name === "bool") {
        emit(`    return ${call} !== 0;`);
      } else {
        emit(`    return ${call};`);
      }
    } else {
      // A rich result is the object's pointer; its length sits in the
      // header at +12 (the one offset every boundary shape shares). Copy
      // the payload out BEFORE releasing — views refreshed after the call,
      // which may have grown memory.
      emit(`    const r = ${call};`);
      if (exp.result!.kind === "string") {
        emit("    const { view: rv, bytes: rb } = V();");
        emit("    const len = rv.getUint32(r + 12, true);");
        emit("    const text = DEC.decode(rb.subarray(r + 20, r + 20 + len));");
        emit("    FREE(r);");
        emit("    return text;");
      } else {
        emit("    // Bytes/Array[byte] keep their payload behind an indirect data pointer.");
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
  emit("    liveObjects: () => M.__rho_live_objects(),");
  emit("  };");
  emit("}");

  return {
    js: lines.map((line) => `${line}\n`).join(""),
    dts: declared!.text,
    exports: declared!.exports,
    skipped: declared!.skipped,
  };
}
