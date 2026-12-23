/**
 * TypeScript declaration generation from a compiled module's `rho_abi`
 * section: one `export declare function` per exported `pub fn`, exactly
 * typed by the boundary mapping (see `RHO_SCALAR_TS_TYPES` — `i32`, `f32`,
 * `f64` and `byte` are `number`, `i64` is exact as `bigint`, `bool` is
 * `boolean`, a unit result is `void`), plus — the import table — one
 * interface naming the host functions the module's reachable `extern`
 * declarations expect, keyed by the (module, field) pair the import section
 * carries. Generated TYPE names carry the module's own name as a prefix
 * (`rhoTsNames`: a module named `app` declares `AppRhoImports`), so two
 * modules' generated files import into one TypeScript source without
 * identifier collisions; the `export declare function` lines keep the wasm
 * export names — they NAME the module's real exports, and a host holding two
 * modules namespaces them with plain import aliases. This is what
 * `rho build --dts` writes for direct `WebAssembly.Instance` hosts, and the
 * POINTER LAW holds on both sides of it: every non-scalar value — `string`,
 * `Bytes`, `Array[byte]`, the typed scalar arrays, and the composites
 * `struct`/`enum`/`Option`/`Result` — crosses as ONE wasm i32, the heap
 * object's pointer with its length in the header at +12, so the declaration
 * spells `number` exactly where the wasm export takes a pointer. A rich
 * parameter is protocol work for the caller (allocate through the module's
 * exported `rho_abi_alloc`, write the bytes, pass the pointer; a rich
 * result comes back host-owned: copy what you need, release with
 * `rho_abi_free`) — the rows spell what the host's hand-written protocol
 * passes. The rows that spell JS values instead (`string`, `Uint8Array`,
 * the composite interfaces) are the `--web` glue's declarations' business:
 * there a generated wrapper does the protocol FOR the caller. (The glue's
 * own flavor — one async `load()` — is generated CLI-side, where the glue
 * text itself lives.)
 *
 * The module's own surface — `memory`, the `__rho_live_objects` leak
 * counter and its trap-law twin `__rho_trap_leaked`, the `main` entry and
 * its `_start` wrapper, and the compiler's boundary helpers
 * `rho_abi_alloc`/`rho_abi_free` — is plumbing, not library API, and is
 * never declared. The one escape hatch is the walk's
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

import { readRhoAbi, RHO_SCALAR_TS_TYPES, rhoValueTsType, isArrayValue, type RhoAbiValueType } from "./abi.js";
import type { ParamDefault } from "./types.js";

/** Options for `generateDeclarations` — all optional. */
export interface DeclarationOptions {
  /**
   * The module's name (the manifest's `module-name`, say), named in a header
   * line of the generated text, and — since generated type names carry it as
   * a prefix (see `rhoTsNames`) — the source of the `RhoImports` interface's
   * name. An unnamed module keeps the bare `RhoImports` spelling.
   */
  moduleName?: string;
}

/**
 * The TypeScript surface names one generated declaration file spells, all
 * derived from the module's own name so two modules' generated files can be
 * imported into one TypeScript source with no identifier collisions: every
 * type name starts with the module's PascalCased prefix, and the load
 * function spells `load` + the prefix.
 */
export interface RhoTsNames {
  /** The sanitized PascalCase prefix every type name carries ("" when unnamed). */
  prefix: string;
  /** The module object's interface (the glue flavor). */
  module: string;
  /** The Err carrier class (the glue flavor; the runtime `name` stays "RhoError"). */
  error: string;
  /** The imports interface (both flavors). */
  imports: string;
  /** The load options interface (the glue flavor). */
  loadOptions: string;
  /** The load function (`load` + the prefix; bare `load` when unnamed). */
  load: string;
  /** The compile function (`compile` + the prefix; bare `compile` when unnamed) — the once-per-program step whose WebAssembly.Module load accepts. */
  compile: string;
  /** The core-instance exports interface (the dynamic shape's glue flavor). */
  coreExports: string;
}

/**
 * Sanitize a module name into a PascalCase TypeScript identifier prefix:
 * split on runs of characters outside `[A-Za-z0-9_$]`, capitalize each
 * part's first letter, join (`my-app` → `MyApp`); an identifier cannot open
 * with a digit, so one gets `_` (`2d` → `_2d`); a name with no usable
 * characters falls back to `Rho`. Pure string work — browser-safe.
 */
export function rhoTsPrefix(rawName: string): string {
  const parts = rawName.split(/[^A-Za-z0-9_$]+/).filter((part) => part !== "");
  let out = parts.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("");
  if (out === "") return "Rho";
  if (!/^[A-Za-z_$]/.test(out)) out = `_${out}`;
  return out;
}

/**
 * The surface names for one module's generated declarations. An UNNAMED
 * module (no `moduleName` handed to the generator) keeps the legacy bare
 * spellings — `RhoModule`, `RhoError`, `RhoImports`, `LoadOptions`, `load` —
 * the un-namespaced shape an embedding host opted out of the cross-module
 * law for. Every host that knows the module's name (the CLI: the manifest's
 * `module-name`, else the output file's basename; the vite plugin: the
 * `.rho` file's basename) passes it, and the names namespace themselves.
 */
export function rhoTsNames(moduleName?: string): RhoTsNames {
  const prefix = moduleName === undefined ? "" : rhoTsPrefix(moduleName);
  return {
    prefix,
    module: `${prefix}RhoModule`,
    error: `${prefix}RhoError`,
    imports: `${prefix}RhoImports`,
    loadOptions: `${prefix}LoadOptions`,
    load: `load${prefix}`,
    compile: `compile${prefix}`,
    coreExports: `${prefix}CoreExports`,
  };
}

/** What `generateDeclarations` produced for one module. */
export interface DeclarationResult {
  /** The full `.d.ts` text, newline-terminated. */
  text: string;
  /** How many `export declare function` lines `text` carries. */
  exports: number;
  /** How many import fields the imports interface declares (0 = none emitted). */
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

/**
 * The `rho_abi` export names that are the module's own plumbing, never API —
 * `main` excepted when the walk opts in (see `DeclarationWalkOptions`): the
 * ABI records its signature, so a flavor that exposes `main` declares it like
 * any other export.
 */
const INTERNAL_EXPORTS = new Set([
  "memory",
  "__rho_live_objects",
  "__rho_trap_leaked",
  // The trap record's read side (every module).
  "rho_trap",
  // The memory statistics' specification exports (every module).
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
  // The closures-out pair (1.4) and the handle release door (1.5): the
  // specification exports the callable and handle surfaces ride — the
  // protocol's own names, never declared rows (the .d.ts law carries no
  // rho_* identifier).
  "rho_invoke",
  "rho_js_release",
  "rho_release",
]);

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
 * already mapped through the boundary table), the parameters' SOURCE names
 * as the section records them (empty when the producer had none), the
 * attached `///` doc run the docs record carried (absent when none), and
 * the RAW boundary values —
 * the composite kinds carry their shape records, which a flavor that names
 * its own types (the CLI's glue generator) reads instead of the flat texts.
 */
interface DeclaredMethod {
  name: string;
  params: string[];
  paramNames: string[];
  /**
   * The export's attached doc run (`\n`-joined, the docs record's payload);
   * undefined when the export carries none. Every declaration flavor
   * renders it as a JSDoc comment above the row.
   */
  doc?: string;
  /**
   * True for a `#[export(worker)]` export (the worker-exports record): the
   * glue flavor's declaration spells the `Promise` answer; the raw flavor
   * ignores it (its pointer law has no worker machinery).
   */
  worker?: boolean;
  /**
   * The parameters' trailing defaults (ABI v4), parallel to `params`: a
   * defined row means the parameter is optional in the rho source — the
   * declaration spells it `width?: number`, and the ABI row carries the
   * folded constant the glue fills an omitted argument with.
   */
  paramDefaults?: (ParamDefault | undefined)[];
  /**
   * True for a variadic export (ABI v10's list): the LAST parameter is the
   * rest parameter (`rest: T...`) — every declaration flavor spells it as
   * the JS rest parameter (`...rest: number[]`), the gathered array the
   * wrapper packs.
   */
  variadicRest?: boolean;
  result: string;
  rawParams: RhoAbiValueType[];
  rawResult?: RhoAbiValueType;
}

/**
 * One declared import: the (module, field) pair the wasm import section
 * carries, the RAW boundary values, and the extern's parameter source names
 * (empty when the producer had none) — each flavor maps them itself, since
 * the raw flavor types a rich value as `number` (the object pointer a direct
 * host implements the protocol for) while the glue flavor spells the natural
 * JS row with `| null` on rich results.
 */
interface DeclaredImport {
  module: string;
  name: string;
  params: RhoAbiValueType[];
  paramNames: string[];
  result?: RhoAbiValueType;
  /**
   * An `optional` extern: the row carries the pair's slot in the module's
   * exported `rho_optional` table. No wasm import exists for it — a flavor
   * that spells the imports interface marks the property optional (the host
   * may omit it; the glue binds the slot when provided), and the raw flavor
   * skips the row entirely (a direct host binds through the table, whose
   * slots the section's rows record).
   */
  optional?: { slot: number };
  /**
   * A `throws`-marked group (`extern "ns" throws fn ...;`): the boundary
   * catches the group's host exceptions into the row's own result composite
   * (`Result[T, JsError]`). The glue flavor reads the mark to spell the
   * import's Ok arm and to intern the JsError shape; the raw flavor keeps
   * the pointer law's spelling either way — a raw host builds the Err arm
   * itself.
   */
  throws?: boolean;
}

/**
 * The law comment the imports interface carries: the pointer protocol a
 * direct host implements, in five lines.
 */
const RHO_IMPORTS_DOC = [
  "/**",
  " * The host functions this module imports (its `extern` declarations), keyed",
  " * by the (module, field) names the wasm import section carries — provide one",
  " * object per module name under `WebAssembly.instantiate`'s imports.",
  " *",
  " * A rich value (string, Bytes, Array[byte]) crosses as one i32: the heap",
  " * object's POINTER, its payload length in the object header at +12. A rich",
  " * parameter is BORROWED for the call only — the module owns the object and",
  " * releases it itself, so never retain the pointer (or the bytes it names)",
  " * past the call. A rich result must be a pointer this module's exported",
  " * `rho_abi_alloc(len, kind)` returned after the host filled the payload —",
  " * returning 0 reports allocation failure and traps the call (kind-6 record;",
  " * the module never UTF-8-validates a host-produced string result, so bytes",
  " * that are not well-formed UTF-8 read back as U+FFFD per sequence).",
  " */",
].join("\n");

/**
 * Walk the section's exports into declarable methods: the `pub fn` exports
 * in order, each either fully mapped or reported in `skipped`. The plumbing
 * names never appear here — `main` included, unless `opts.includeMain` opts
 * it in (the ABI records its signature, so an opting-in flavor declares it
 * like any other export); a name that cannot be declared (not an
 * identifier, reserved, taken) or a signature outside the boundary table is
 * skipped, never approximated. The import walk rides
 * along: one entry per reachable `extern` with its parameter source names,
 * the pointer spelling for rich
 * values, skipped — as `module.field` — when a type is outside the table.
 */
function declarableMethods(
  wasm: Uint8Array,
  skipped: string[],
  opts?: DeclarationWalkOptions,
): {
  methods: DeclaredMethod[];
  imports: DeclaredImport[];
  /** The `#[export]`-annotated types' shape records (the type pool's exported rows). */
  types: RhoAbiValueType[];
  compilerVersion: string;
  abiVersion: { major: number; minor: number };
} | undefined {
  const abi = readRhoAbi(wasm);
  if (abi === undefined) return undefined;

  const methods: DeclaredMethod[] = [];
  const taken = new Set<string>();
  for (const exp of abi.exports) {
    if (exp.kind !== "fn") continue;
    // A `$`-prefixed name is a link door (the section's link record is its
    // surface, keyed by signature content hash) — never a declared API row.
    if (exp.name.startsWith("$")) continue;
    if (INTERNAL_EXPORTS.has(exp.name) && !(opts?.includeMain === true && exp.name === "main")) continue;
    // A dotted name is the handle face's method row (`Decoder.decode`) —
    // the class's member, declared by the flavors that read the face; it
    // never joins the top-level walk, and rho identifiers cannot spell a
    // dot, so nothing else produces one.
    if (exp.name.includes(".")) continue;
    if (!TS_IDENTIFIER.test(exp.name) || TS_RESERVED.has(exp.name) || taken.has(exp.name)) {
      skipped.push(exp.name);
      continue;
    }
    // The parameter spellings carry the GLUE flavors' i64 law (this walk
    // feeds exactly the flavors whose runtime is the generated glue — the
    // CLI's and the vite plugin's): an i64 parameter accepts a bigint or a
    // safe integer number, the wrapper converting with BigInt(v), so the
    // declaration spells `bigint | number`. A typed scalar-array parameter
    // spells the plain-array arm readonly (the wrapper only reads it — the
    // one copy in is the boundary's): `readonly number[] | Int32Array`, the
    // typed class keeping its mutable row (a view is a view). The raw
    // flavor never reads these rows — `generateDeclarations` re-derives its
    // texts from `rawParams` through `rawTsType`, whose i64 stays the
    // engine's exact `bigint`.
    const paramTypes = exp.params.map((t) => {
      const base = rhoValueTsType(t);
      if (base === undefined) return undefined;
      if (t.kind === "scalar" && t.name === "i64") return "bigint | number";
      if (isArrayValue(t)) return `readonly ${base}`;
      return base;
    });
    const resultType = exp.result !== undefined ? rhoValueTsType(exp.result) : "void";
    // A signature with a type outside the boundary table has no declared
    // shape: skip the whole export rather than spell an approximation.
    if (paramTypes.some((t) => t === undefined) || resultType === undefined) {
      skipped.push(exp.name);
      continue;
    }
    taken.add(exp.name);
    methods.push({
      name: exp.name,
      params: paramTypes as string[],
      paramNames: exp.paramNames,
      ...(exp.doc !== undefined ? { doc: exp.doc } : {}),
      ...(exp.worker === true ? { worker: true } : {}),
      ...(exp.paramDefaults !== undefined ? { paramDefaults: exp.paramDefaults } : {}),
      ...(abi.variadicExports.includes(exp.name) ? { variadicRest: true } : {}),
      result: resultType,
      rawParams: exp.params,
      ...(exp.result !== undefined ? { rawResult: exp.result } : {}),
    });
  }

  // The imports: the raw boundary values, one entry per reachable extern.
  // A value outside the boundary table (only a hand-built module can carry
  // one — the checker rejects the rest) skips the entry, spelled module.field
  // in `skipped`.
  const imports: DeclaredImport[] = [];
  const inBoundary = (value: RhoAbiValueType): boolean => {
    if (value.kind === "scalar") return RHO_SCALAR_TS_TYPES[value.name ?? ""] !== undefined;
    return true;
  };
  for (const imp of abi.imports) {
    if (imp.params.some((p) => !inBoundary(p)) || (imp.result !== undefined && !inBoundary(imp.result))) {
      skipped.push(`${imp.module}.${imp.name}`);
      continue;
    }
    imports.push({
      module: imp.module,
      name: imp.name,
      params: imp.params,
      paramNames: imp.paramNames,
      ...(imp.result !== undefined ? { result: imp.result } : {}),
      ...(imp.optional !== undefined ? { optional: imp.optional } : {}),
      ...(imp.throws === true ? { throws: true } : {}),
    });
  }
  // The exported types (v7): the `#[export]`-annotated composites' shape
  // records, passed through for the flavors that declare type surfaces (the
  // glue's interfaces and unions). The raw flavor ignores them — its rows
  // spell pointers, and a type no export mentions has no call to declare.
  return { methods, imports, types: abi.types, compilerVersion: abi.compilerVersion, abiVersion: abi.abiVersion };
}

/**
 * The raw flavor's TypeScript spelling for one boundary value: the scalar
 * table for the scalars (`undefined` — skip the export — for a scalar
 * outside it), and `number` for every rich kind. The pointer law, both
 * directions: a `string`, `Bytes`, `Array[byte]`, a typed scalar array and
 * a composite (struct / enum / Option / Result) each cross as ONE wasm i32 —
 * the heap object's pointer, its length in the header at +12 — so a direct
 * host passes (and receives back) a pointer, never a JS value. The JS rows
 * for the same kinds (`string`, `Uint8Array`, `number[] | Int32Array`, the
 * composite interfaces) belong to the glue flavor's declarations, where a
 * generated wrapper actually converts them; spelling them here made the raw
 * file type-check calls that silently coerce (`greet("hi", 1)` passes the
 * string as ToNumber's NaN, i.e. pointer 0) and mis-type pointer results as
 * `string`.
 */
function rawTsType(value: RhoAbiValueType): string | undefined {
  if (value.kind === "scalar") return RHO_SCALAR_TS_TYPES[value.name ?? ""];
  return "number";
}

/**
 * The JSDoc comment one declared row carries above it: the export's
 * attached `///` run, rendered as a block comment with every line prefixed
 * ` * `. Empty lines stay empty inside the comment (no trailing spaces); a
 * line already ending in a closing-comment sequence cannot occur in a
 * `///` run (each line's text is the slice after the slashes), so no
 * escaping is needed. `undefined` when the doc run is absent — the flavor
 * emits no comment at all.
 */
export function jsDocComment(doc: string | undefined): string | undefined {
  if (doc === undefined) return undefined;
  const lines = doc.split("\n");
  const body = lines.map((line) => (line.trim() === "" ? " *" : ` * ${line}`));
  return ["/**", ...body, " */"].join("\n");
}

/**
 * The parameter name one declaration spells: the ABI v2 source name when it
 * is a legal, unclaimed TypeScript binding name, else the positional `argN`
 * spelling (a hand-built section's empty name, a reserved word, a name an
 * earlier parameter of the same signature took). `taken` carries the names
 * this signature's earlier parameters claimed — the fallback spellings are
 * claimed too, so two parameters can never spell one binding name. Every
 * declaration flavor (the raw flavor, the CLI's glue, the vite plugin)
 * names parameters through this one helper, so the fallback law cannot
 * drift between them.
 */
export function tsParamName(name: string | undefined, index: number, taken: Set<string>): string {
  const usable = name !== undefined && TS_IDENTIFIER.test(name) && !TS_RESERVED.has(name);
  let candidate = usable ? name! : `arg${index}`;
  if (!taken.has(candidate)) {
    taken.add(candidate);
    return candidate;
  }
  // The preferred spelling is claimed: the positional spelling is the
  // fallback, and a numeric suffix keeps even a signature whose names
  // already spell `arg0`/`arg1` collision-free.
  candidate = `arg${index}`;
  if (!taken.has(candidate)) {
    taken.add(candidate);
    return candidate;
  }
  let n = 2;
  let suffixed = `arg${index}_${n}`;
  while (taken.has(suffixed)) {
    n += 1;
    suffixed = `arg${index}_${n}`;
  }
  taken.add(suffixed);
  return suffixed;
}

/**
 * Generate the declaration text for a compiled module's exported functions,
 * in the `rho_abi` section's order. Returns undefined when the module
 * carries no readable section (none at all, a malformed one, or a format
 * version this reader does not implement — see `readRhoAbi`). Parameters
 * spell their ABI v2 SOURCE names (`add(a: number, b: number)`); a
 * parameter whose name the section does not record (a hand-built module's
 * empty name) or that cannot be a TypeScript binding name falls back to the
 * positional spelling (`arg0`, `arg1`, ... — see `tsParamName`). An export
 * whose name or signature cannot be
 * declared is skipped and reported in `skipped`; `exports` counts only what
 * the text declares. A module whose externs survive the walk additionally
 * carries the module-prefixed imports interface (the import table).
 */
export function generateDeclarations(
  wasm: Uint8Array,
  opts?: DeclarationOptions,
): DeclarationResult | undefined {
  const skipped: string[] = [];
  const walked = declarableMethods(wasm, skipped);
  if (walked === undefined) return undefined;
  const names = rhoTsNames(opts?.moduleName);

  const who = walked.compilerVersion !== "" ? `rho ${walked.compilerVersion}` : "rho";
  const lines = [
    `// Generated by ${who} from the module's rho_abi section — do not edit.`,
    `// rho ABI ${walked.abiVersion.major}.${walked.abiVersion.minor}.`,
    // The pointer law, visible in every raw artifact: the rows below spell
    // what the wasm exports take, not what the JS glue converts.
    "// Non-scalar values cross as one number — the heap object's pointer (length in the header at +12): implement the rho_abi_alloc/rho_abi_free protocol to call them, or use the rho build --web glue, which implements it and spells the JS rows.",
    // The optional-parameter law, beside it: a `?` documents the rho source's
    // trailing default; the wasm export still takes every slot, and the glue
    // is what fills an omitted argument with the ABI-recorded constant.
    "// A `?` parameter is optional in the rho source (its '= expr' default fills rho call sites): the wasm export still takes every slot — pass all of them, or call through the rho build --web glue, which fills an omitted argument with the default.",
  ];
  if (opts?.moduleName !== undefined) {
    lines.push(`// Module: ${opts.moduleName}.`);
    // The cross-module naming law, visible in every artifact: a host that
    // consumes two modules can always see WHY the generated names cannot
    // collide.
    lines.push(
      `// This file's type names (${names.imports}) carry the module's name as a prefix: two modules' generated files import into one TypeScript source without identifier collisions — alias the function imports per module.`,
    );
  }
  const declared = walked.methods.map((method) => {
    const paramTaken = new Set<string>();
    const params = method.rawParams
      .flatMap((raw, i) => {
        // ABI v4's trailing default: the parameter is optional in the rho
        // source, so the declaration spells `width?: number`. The wasm export
        // still takes every slot — the module's header note names that law,
        // and a host that wants the filling done reads the glue (whose
        // wrapper substitutes the ABI-recorded constant). A variadic rest
        // keeps the gathered-array row here: the raw flavor's host packs the
        // array itself (one pointer), and the JS rest parameter is the GLUE
        // flavor's spelling, where a wrapper does the packing.
        const optional = method.paramDefaults?.[i] !== undefined ? "?" : "";
        // An fn value rides TWO raw words at its position (the boundary
        // thunk's table slot, then the closure object pointer): the raw
        // flavor's host receives the pair the registration machinery
        // serves, spelled as two positional parameters.
        if (raw.kind === "fn") {
          const slotName = tsParamName(method.paramNames[i] !== undefined ? `${method.paramNames[i]}Slot` : undefined, i, paramTaken);
          const envName = tsParamName(method.paramNames[i] !== undefined ? `${method.paramNames[i]}Env` : undefined, i, paramTaken);
          return [`${slotName}: number`, `${envName}: number`];
        }
        return [`${tsParamName(method.paramNames[i], i, paramTaken)}${optional}: ${rawTsType(raw)}`];
      })
      .join(", ");
    const result = method.rawResult === undefined ? "void" : rawTsType(method.rawResult);
    const row = `export declare function ${method.name}(${params}): ${result};`;
    // The attached doc run renders as JSDoc directly above the row: a
    // documented export's declaration carries the author's words, the same
    // run `rho doc` printed.
    const doc = jsDocComment(method.doc);
    return doc === undefined ? row : `${doc}\n${row}`;
  });

  if (declared.length > 0) {
    lines.push("");
    lines.push(...declared);
  }

  // The import surface, grouped per module name in section order. Quoted
  // keys throughout: an imported file's externs carry qualified field names
  // (`math.scale`) that are properties, not identifiers. Every extern name
  // is a rho identifier, so no string literal needs escaping. The pointer
  // law's spelling: scalars via the table, a rich value always `number`.
  // An OPTIONAL extern never joins the raw interface: it contributes no wasm
  // import (the engine has nothing to refuse), so an entry here would spell
  // a property the import object ignores — a direct host binds an optional
  // pair by writing its slot in the module's exported `rho_optional` table,
  // the slots the section's rows record.
  let importCount = 0;
  const requiredImports = walked.imports.filter((imp) => imp.optional === undefined);
  if (requiredImports.length > 0) {
    const importSpelling = (value: RhoAbiValueType): string => {
      if (value.kind === "scalar") return RHO_SCALAR_TS_TYPES[value.name ?? ""] ?? "number";
      return "number";
    };
    const byModule = new Map<string, DeclaredImport[]>();
    for (const imp of requiredImports) {
      const group = byModule.get(imp.module);
      if (group === undefined) byModule.set(imp.module, [imp]);
      else group.push(imp);
    }
    if (declared.length === 0) lines.push("");
    if (requiredImports.length !== walked.imports.length) {
      // The doc block ends with its closing `*/`; splice the optional law's
      // lines in before it, so the whole note stays one comment.
      const docLines = RHO_IMPORTS_DOC.split("\n");
      const close = docLines.lastIndexOf(" */");
      docLines.splice(
        close,
        0,
        " *",
        " * The module's OPTIONAL externs (its `extern ... optional fn` declarations) are",
        " * not listed here: they are no wasm imports — bind one by writing its slot in",
        " * the exported `rho_optional` table (the slots the rho_abi section's import",
        " * rows record), or leave it null and every call traps naming the extern.",
      );
      lines.push(docLines.join("\n"));
    } else {
      lines.push(RHO_IMPORTS_DOC);
    }
    lines.push(`export interface ${names.imports} {`);
    for (const [mod, group] of byModule) {
      lines.push(`  ${JSON.stringify(mod)}: {`);
      for (const imp of group) {
        const paramTaken = new Set<string>();
        const params = imp.params
          .map((t, i) => `${tsParamName(imp.paramNames[i], i, paramTaken)}: ${importSpelling(t)}`)
          .join(", ");
        const result = imp.result === undefined ? "void" : importSpelling(imp.result);
        lines.push(`    ${JSON.stringify(imp.name)}(${params}): ${result};`);
      }
      lines.push("  };");
    }
    lines.push("}");
    importCount = requiredImports.length;
  }

  const text = lines.map((line) => `${line}\n`).join("");
  return { text, exports: declared.length, imports: importCount, skipped };
}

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
