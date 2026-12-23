// The export section's surface assembly: every entry the wasm export
// section and the `rho_abi` section both record, in one order — memory,
// the leak counter and its trap-law twin `__rho_trap_leaked`, the trap
// record's read side `rho_trap`, the boundary
// allocators, the gc pair, the core provider's surface, main and its
// `_start` wrapper, then every `pub fn` export under its entry name. Each entry carries the boundary signature
// the `rho_abi` section records; a library build — no main — exports only
// its `pub fns` here, with no `_start` and no WASI imports anywhere in the
// module. A rich export points at its adapter function, not at the wrapped
// body.

import { boundaryAbiValue } from "../../abi.js";
import { doorNameOf } from "../../link.js";
import { IrFunc } from "../../ir.js";
import { ByteWriter, ExportKind, ValType } from "../encoder.js";
import { CORE_GLOBAL_NAMES, CORE_REGISTRY_EXPORT, CORE_VERSION_EXPORT, isModuleShapedFixed } from "./dynamiccore.js";
import { AbiExportEntry, ExportSig } from "./abisection.js";
import { linkDoorKeysOf } from "./linkplan.js";

/** A demand-family helper as the registration lists carry it. */
type HelperDef = {
  name: string;
  params: number[];
  results: number[];
};

/** Input of `buildExportSurface` — the assembled build's facts and indices. */
export interface ExportSurfaceInput {
  /** The name -> absolute function index map, fully populated. */
  funcIndices: Map<string, number>;
  /** A rich value crosses some signature: the alloc/free boundary pair exports. */
  hasRichBoundary: boolean;
  /** The module annotates types but none carries a rich member: the free alone. */
  hasAnnotatedTypeFree: boolean;
  /** A composite crosses (or the exported-type table has rows): alloc_obj exports. */
  hasObjBoundary: boolean;
  /** A map or set crosses some signature: the two table doors export. */
  hasTableBoundary: boolean;
  /** An `fn` value crosses some signature: `rho_invoke` and `rho_js_release` export. */
  hasFnBoundary: boolean;
  /** The handle face is present (a method export or a handle-kind crossing): `rho_release` exports. */
  hasHandleBoundary: boolean;
  /** The collector build: `rho_gc_collect` exports. */
  gcCollectEmit: boolean;
  /** The heap-reset build: `rho_abi_reset` exports. */
  heapReset: boolean;
  /** The core-provider shape: the whole importable surface exports. */
  coreProvider: boolean;
  /** A library build: main and `_start` export only in a program. */
  libraryBuild: boolean;
  /** The included fixed-runtime ordinals, in the registry's rank order. */
  usedFixed: number[];
  /** The registry's definition tuples (name, params, results, hasResult). */
  runtimeDefs: [string, number[], number[], boolean][];
  /** The demand families the module carries (wide, borrowed, inline-enum, text). */
  usedWide: HelperDef[];
  usedBorrow: HelperDef[];
  usedInlineEnum: HelperDef[];
  usedHelpers: HelperDef[];
  /** All of the module's functions, by name (main's result type reads here). */
  allFuncs: Map<string, IrFunc>;
  /** The kept functions in emission order (the pub exports walk them). */
  keptFuncs: IrFunc[];
  /** The `_start` wrapper's absolute function index (fidx(startOrd)). */
  startIdx: number;
  /** The kept optional externs' count — their dispatch table exports when nonzero. */
  optionalExternCount: number;
  /**
   * The component face: the export table records the throw-face Results'
   * arms (`-> Result[unit, E]` carries `{ok: unit, err: E}` where the
   * JavaScript throw face records no row) — the rows the WIT world
   * generator reads for its `result<_, E>` spellings.
   */
  componentArms?: boolean;
  /** The component face is on: `cabi_realloc` exports beside the API. */
  componentFace?: boolean;
}

/** The wasm-width scalar name a boundary sig spells a valtype byte with. */
function wasmScalarName(byte: number): string {
  return byte === ValType.I64 ? "i64" : byte === ValType.F64 ? "f64" : byte === ValType.F32 ? "f32" : "i32";
}

/**
 * The export name the optional externs' dispatch table carries:
 * table 1 of a module whose reachable externs include an `optional` one. The
 * spec's host-extern chapter names it; a loader writes each bound pair's
 * slot after instantiation and leaves the rest null.
 */
export const OPTIONAL_TABLE_EXPORT = "rho_optional";

/**
 * Every export entry, in the section's fixed order. The same array feeds
 * the wasm export section and the `rho_abi` section's export table.
 */
export function buildExportSurface(input: ExportSurfaceInput): AbiExportEntry[] {
  const { funcIndices } = input;
  const exports: AbiExportEntry[] = [
    {
      name: "memory",
      kind: ExportKind.Memory,
      index: 0,
    },
    // The optional externs' dispatch table: one nullable funcref
    // slot per kept optional extern, in the declaration order the section's
    // import rows record. Exported only when the module carries optional
    // externs — a loader that binds the group writes the slots after
    // instantiation; an absent table means the module has nothing optional
    // to bind. No signature row: a table exports no boundary signature.
    ...(input.optionalExternCount > 0
      ? [{ name: OPTIONAL_TABLE_EXPORT, kind: ExportKind.Table, index: 1 } as AbiExportEntry]
      : []),
    {
      name: "__rho_live_objects",
      kind: ExportKind.Func,
      index: funcIndices.get("__rho_live_objects")!,
      sig: { params: [], paramNames: [], result: { kind: "scalar", name: "i32" } },
    },
    {
      // The trap law's leak answer: the trapped call's surviving allocations
      // (the difference against the entry count the export boundary
      // recorded). A specification export, in every module — a plain export
      // entry, no new section record kind.
      name: "__rho_trap_leaked",
      kind: ExportKind.Func,
      index: funcIndices.get("__rho_trap_leaked")!,
      sig: { params: [], paramNames: [], result: { kind: "scalar", name: "i32" } },
    },
    {
      // The trap record's read side (`rho_trap(ptr, cap) -> len`): the
      // frozen specification export the host's one supported record read
      // goes through — 0 for nothing pending, otherwise the record's fixed
      // 24-byte length with the six words copied when `cap` holds them.
      // A specification export, in every module, beside its trap-law twin.
      name: "rho_trap",
      kind: ExportKind.Func,
      index: funcIndices.get("rho_trap")!,
      sig: {
        params: [{ kind: "scalar", name: "i32" }, { kind: "scalar", name: "i32" }],
        paramNames: ["", ""],
        result: { kind: "scalar", name: "i32" },
      },
    },
    // The memory statistics' specification exports (every module, beside the
    // leak counter and its twin): the counters answer i64 (BigInt across the
    // JS boundary), pages and the histogram i32, everything 0 before the
    // first allocation. Section data, not a new record kind — the rows ride
    // the export table the section already keeps.
    {
      name: "__rho_stats_allocs",
      kind: ExportKind.Func,
      index: funcIndices.get("__rho_stats_allocs")!,
      sig: { params: [], paramNames: [], result: { kind: "scalar", name: "i64" } },
    },
    {
      name: "__rho_stats_frees",
      kind: ExportKind.Func,
      index: funcIndices.get("__rho_stats_frees")!,
      sig: { params: [], paramNames: [], result: { kind: "scalar", name: "i64" } },
    },
    {
      name: "__rho_stats_live_bytes",
      kind: ExportKind.Func,
      index: funcIndices.get("__rho_stats_live_bytes")!,
      sig: { params: [], paramNames: [], result: { kind: "scalar", name: "i64" } },
    },
    {
      name: "__rho_stats_high_water",
      kind: ExportKind.Func,
      index: funcIndices.get("__rho_stats_high_water")!,
      sig: { params: [], paramNames: [], result: { kind: "scalar", name: "i64" } },
    },
    {
      name: "__rho_stats_pages",
      kind: ExportKind.Func,
      index: funcIndices.get("__rho_stats_pages")!,
      sig: { params: [], paramNames: [], result: { kind: "scalar", name: "i32" } },
    },
    {
      name: "__rho_stats_hist",
      kind: ExportKind.Func,
      index: funcIndices.get("__rho_stats_hist")!,
      sig: { params: [{ kind: "scalar", name: "i32" }], paramNames: [""], result: { kind: "scalar", name: "i32" } },
    },

  ];
  // The rich boundary's host-side pair, exported only when some export needs
  // them: `rho_abi_alloc` hands the host a parameter buffer, `rho_abi_free`
  // — the runtime's own `rho_drop`, exported under its boundary name —
  // releases a host-owned result (the ownership contract lives in
  // wasm/abiwrappers.ts). The section records them like any export, so the
  // generated glue and declarations know they exist (and never declare
  // them). `rho_abi_alloc` pulls `rho_alloc` in through RUNTIME_DEPS;
  // `hasRichBoundary` seeded `rho_drop` for the free side.
  if (input.hasRichBoundary) {
    exports.push({
      name: "rho_abi_alloc",
      kind: ExportKind.Func,
      index: funcIndices.get("rho_abi_alloc")!,
      sig: {
        params: [{ kind: "scalar", name: "i32" }, { kind: "scalar", name: "i32" }],
        paramNames: ["", ""],
        result: { kind: "scalar", name: "i32" },
      },
    });
    exports.push({
      name: "rho_abi_free",
      kind: ExportKind.Func,
      index: funcIndices.get("rho_drop")!,
      sig: { params: [{ kind: "scalar", name: "i32" }], paramNames: [""] },
    });
  } else if (input.hasAnnotatedTypeFree) {
    // An annotated type without rich members still ships the boundary free:
    // the constructed object's release law (the class surface's `free()`).
    exports.push({
      name: "rho_abi_free",
      kind: ExportKind.Func,
      index: funcIndices.get("rho_drop")!,
      sig: { params: [{ kind: "scalar", name: "i32" }], paramNames: [""] },
    });
  }
  if (input.hasObjBoundary) {
    exports.push({
      name: "rho_abi_alloc_obj",
      kind: ExportKind.Func,
      index: funcIndices.get("rho_abi_alloc_obj")!,
      sig: {
        params: [{ kind: "scalar", name: "i32" }, { kind: "scalar", name: "i32" }],
        paramNames: ["", ""],
        result: { kind: "scalar", name: "i32" },
      },
    });
  }
  // The table doors (the boundary map/set kinds' parameter builders): the
  // fresh-table door takes the requested tag (guarded to 4..9 — the six
  // table shapes, a word outside fills the kind-13 record and traps), the
  // insert door takes (obj, keyLo, keyHi, valueLo, valueHi, keyMode) and
  // dispatches to the module's own borrowed insert family. Exported exactly
  // when a signature carries a map or a set (see wasm/abiwrappers.ts).
  if (input.hasTableBoundary) {
    exports.push({
      name: "rho_abi_table_new",
      kind: ExportKind.Func,
      index: funcIndices.get("rho_abi_table_new")!,
      sig: {
        params: [{ kind: "scalar", name: "i32" }, { kind: "scalar", name: "i32" }],
        paramNames: ["", ""],
        result: { kind: "scalar", name: "i32" },
      },
    });
    exports.push({
      name: "rho_abi_table_insert",
      kind: ExportKind.Func,
      index: funcIndices.get("rho_abi_table_insert")!,
      sig: {
        params: [
          { kind: "scalar", name: "i32" },
          { kind: "scalar", name: "i32" },
          { kind: "scalar", name: "i32" },
          { kind: "scalar", name: "i32" },
          { kind: "scalar", name: "i32" },
          { kind: "scalar", name: "i32" },
        ],
        paramNames: ["", "", "", "", "", ""],
      },
    });
  }
  // The closures-out slice's two specification exports, present exactly
  // when a signature carries an `fn` value: `rho_invoke(slot, env) -> i32`,
  // the one dispatch every host-held callable enters (the boundary thunk's
  // table slot and the environment pointer the fn-kind record crossed as),
  // and `rho_js_release(env) -> i32`, the release that drops one
  // registration from the module-side table (the callable's keep-alive) and
  // answers the remaining entries. Both join the frozen specification-names
  // list at spec/abi.md chapter 7.
  if (input.hasFnBoundary) {
    exports.push({
      name: "rho_invoke",
      kind: ExportKind.Func,
      index: funcIndices.get("rho_invoke")!,
      sig: {
        params: [{ kind: "scalar", name: "i32" }, { kind: "scalar", name: "i32" }],
        paramNames: ["", ""],
        result: { kind: "scalar", name: "i32" },
      },
    });
    exports.push({
      name: "rho_js_release",
      kind: ExportKind.Func,
      index: funcIndices.get("rho_js_release")!,
      sig: {
        params: [{ kind: "scalar", name: "i32" }],
        paramNames: [""],
        result: { kind: "scalar", name: "i32" },
      },
    });
  }
  // The handle face's one-release door (item 81), present exactly when the
  // face is: `rho_release(ptr)` is the handle surface's name for the same
  // drop `rho_abi_free` serves — one call, exactly once, the host class's
  // `dispose()` / `[Symbol.dispose]()` / finalizer's spelling. The body is
  // the runtime's own `rho_drop` under the second name (the boundary free's
  // alias, like `rho_abi_free` itself); the section records it like any
  // specification export.
  if (input.hasHandleBoundary) {
    exports.push({
      name: "rho_release",
      kind: ExportKind.Func,
      index: funcIndices.get("rho_drop")!,
      sig: { params: [{ kind: "scalar", name: "i32" }], paramNames: [""] },
    });
  }
  // The component face's canonical allocator: the one specification export
  // the engine's lowering protocol expects beside the API (wit-component's
  // realloc option reads it by the conventional `cabi_realloc` name). The
  // runtime definition stays `rho_cabi_realloc` (the rho_ namespace is the
  // module's own); the export carries the protocol's spelling. Included and
  // exported exactly when the face is on (the seed in emitWasm pulls the
  // body).
  if (input.componentFace === true) {
    exports.push({
      name: "cabi_realloc",
      kind: ExportKind.Func,
      index: funcIndices.get("rho_cabi_realloc")!,
      sig: {
        params: [
          { kind: "scalar", name: "i32" },
          { kind: "scalar", name: "i32" },
          { kind: "scalar", name: "i32" },
          { kind: "scalar", name: "i32" },
        ],
        paramNames: ["", "", "", ""],
        result: { kind: "scalar", name: "i32" },
      },
    });
  }
  // The gc builds' two exports: `rho_gc_collect` (Bacon–Rajan over the
  // registry, answering the cycles freed) and `rho_abi_reset` (drop
  // everything, rewind the allocator, answer the objects dropped). The
  // section records them like any export, so the generated glue and
  // declarations know they exist (and never declare them as API).
  if (input.gcCollectEmit) {
    exports.push({
      name: "rho_gc_collect",
      kind: ExportKind.Func,
      index: funcIndices.get("rho_gc_collect")!,
      sig: { params: [], paramNames: [], result: { kind: "scalar", name: "i32" } },
    });
  }
  if (input.heapReset) {
    exports.push({
      name: "rho_abi_reset",
      kind: ExportKind.Func,
      index: funcIndices.get("rho_abi_reset")!,
      sig: { params: [], paramNames: [], result: { kind: "scalar", name: "i32" } },
    });
  }
  // The core provider's export surface (the spec names, never shortened):
  // every module-independent fixed helper it carries, under its registry
  // name — the surface a dynamic module's rho.core imports resolve against —
  // then the four runtime globals (ABI v8's kind byte 3, in their fixed
  // index order), then the identity export. The sigs are the plumbing
  // spell: source-name-less scalars by the wasm widths (I32/I64/F64), the
  // same convention the boundary pair above records its entries with; the
  // declaration walk never declares them (the rho_/g_ namespaces are the
  // spec's, not API).
  if (input.coreProvider) {
    const surfaceExport = (name: string, params: number[], results: number[]): void => {
      // `__rho_live_objects`, its trap-law twin `__rho_trap_leaked`, the
      // trap record's read side `rho_trap` and the six statistics getters
      // are already in the standard export list above (every module exports
      // them); the surface walk skips exactly those. The two counting
      // helpers (`__rho_stats_alloc`/`__rho_stats_free`) are not in it —
      // they ride the allocator's inclusion edge and a dynamic module
      // imports them like any other non-module-shaped helper.
      if (
        name === "__rho_live_objects" ||
        name === "__rho_trap_leaked" ||
        name === "rho_trap" ||
        (name.startsWith("__rho_stats_") && name !== "__rho_stats_alloc" && name !== "__rho_stats_free")
      ) {
        return;
      }
      exports.push({
        name,
        kind: ExportKind.Func,
        index: funcIndices.get(name)!,
        sig: {
          params: params.map((b) => ({ kind: "scalar", name: wasmScalarName(b) })),
          paramNames: params.map(() => ""),
          ...(results.length > 0 ? { result: { kind: "scalar", name: wasmScalarName(results[0]!) } } : {}),
        },
      });
    };
    for (const ord of input.usedFixed) {
      if (isModuleShapedFixed(ord)) continue;
      const [name, params, results] = input.runtimeDefs[ord]!;
      surfaceExport(name, params, results);
    }
    // The demand families ride the surface too: a dynamic module imports any
    // text/wide/borrowed/inline-enum helper by its registry name (the seed
    // above included them all), so the provider exports each one it carries.
    for (const helper of input.usedWide) surfaceExport(helper.name, helper.params, helper.results);
    for (const helper of input.usedBorrow) surfaceExport(helper.name, helper.params, helper.results);
    for (const helper of input.usedInlineEnum) surfaceExport(helper.name, helper.params, helper.results);
    for (const helper of input.usedHelpers) surfaceExport(helper.name, helper.params, helper.results);
    CORE_GLOBAL_NAMES.forEach((name, idx) => {
      exports.push({ name, kind: ExportKind.Global, index: idx });
    });
    exports.push({
      name: CORE_VERSION_EXPORT,
      kind: ExportKind.Func,
      index: funcIndices.get(CORE_VERSION_EXPORT)!,
      sig: { params: [], paramNames: [], result: { kind: "scalar", name: "i64" } },
    });
    // The type registry's intern beside it — the cross-module identity the
    // link's registry rows resolve through (chapters 4 and 6). One i64 in
    // (the structural content hash's bit pattern), one i32 out (the
    // canonical id; 0 the failure report).
    exports.push({
      name: CORE_REGISTRY_EXPORT,
      kind: ExportKind.Func,
      index: funcIndices.get(CORE_REGISTRY_EXPORT)!,
      sig: { params: [{ kind: "scalar", name: "i64" }], paramNames: [""], result: { kind: "scalar", name: "i32" } },
    });
  }
  // main and its `_start` wrapper export only in a program build. A library
  // build never reaches here with main reachable unless a pub export's body
  // calls `main()` itself — the guard keeps even that corner a library.
  // The component face's command surface is the run door: the plain
  // main/_start exports stay off beside the library build's.
  const mainIdx = input.libraryBuild || input.componentFace === true ? undefined : funcIndices.get("main");
  if (mainIdx !== undefined) {
    const mainIr = input.allFuncs.get("main")!;
    // main is checker-restricted to i32, i64 and unit results, so its
    // boundary value is always a scalar (and unit leaves the result off).
    const mainResult =
      mainIr.retType.kind === "prim" && mainIr.retType.name !== "unit"
        ? boundaryAbiValue(mainIr.retType)
        : undefined;
    exports.push({
      name: "main",
      kind: ExportKind.Func,
      index: mainIdx,
      sig: { params: [], paramNames: [], ...(mainResult !== undefined ? { result: mainResult } : {}) },
    });
    exports.push({ name: "_start", kind: ExportKind.Func, index: input.startIdx, sig: { params: [], paramNames: [] } });
  }
  for (const fn of input.keptFuncs) {
    if (fn.exported !== true || fn.name === "main") continue;
    // The async plumbing exports sig-less: the watch
    // (`rho_async_watch$<ordinal>` — frame and ticket as raw i32s) stays a
    // real wasm export the glue calls, but its row carries no boundary
    // signature — the compiler's plumbing convention — and the section's
    // async-exports record keys its name from the ordinal. The same law the
    // `$` resolve exports' raw shapes keep on the way out.
    const idx = funcIndices.get(fn.name);
    if (idx === undefined) {
      throw new Error(`internal: exported function '${fn.name}' was dropped by the reachability walk`);
    }
    if (fn.asyncWatch !== undefined) {
      exports.push({
        name: fn.exportName ?? fn.name,
        kind: ExportKind.Func,
        index: idx,
        sig: {
          params: [
            { kind: "scalar", name: "i32" },
            { kind: "scalar", name: "i32" },
          ],
          paramNames: ["", ""],
        },
      });
      continue;
    }
    // The canonical-flat thunk (canonical.ts) carries the export flag and
    // the flat wire form; the boundary SHAPES the section records stay the
    // body's — the `canonical-flat` policy row is what says the wire is
    // their flat expansion.
    const boundary = fn.exportOf !== undefined ? input.allFuncs.get(fn.exportOf)! : fn;
    // The ABI records the boundary values as written (a `byte` or `bool`
    // value rides a wasm i32 but reads back by its own name; a string or a
    // byte buffer reads back by its kind — every export passed the checker's
    // boundary set, so the classifier never misses here). The source
    // parameter names ride along verbatim (ABI v2): an exported `pub fn`'s
    // parameters are user declarations, so each carries its identifier. A
    // trailing default rides its folded constant value (ABI v4): the
    // generated glue fills an omitted JS argument with it.
    // The handle face's receiver (item 81): parameter 0 spells the HANDLE
    // kind — the live pointer the host class holds, forwarded never built —
    // wrapping the struct shape the value face spells.
    const handleSelf = boundary.handleSelf === true;
    const sig: ExportSig = {
      params: boundary.params.map((p, i) => {
        const value = boundaryAbiValue(p.type)!;
        return handleSelf && i === 0 ? { kind: "handle" as const, type: value } : value;
      }),
      paramNames: boundary.params.map((p) => p.name ?? ""),
      ...(boundary.paramDefaults !== undefined ? { paramDefaults: boundary.paramDefaults } : {}),
      // The declaration's attached `///` doc run rides the boundary
      // signature: the section's docs record keys it by the export's surface
      // name, and the generated `.d.ts` renders it as JSDoc.
      ...(boundary.doc !== undefined ? { doc: boundary.doc } : {}),
      // The worker mark rides the boundary signature too: the section's
      // worker-exports record names the export, and the glue spells the
      // Promise row.
      ...(boundary.workerExport === true ? { worker: true } : {}),
      // The variadic marker rides the boundary signature too: the body is
      // what carries the rest parameter (a canonical-flat thunk's own
      // params are the flat wire), and the section spells the owning form
      // — the host packs a real array the callee owns.
      ...(boundary.variadicRest === true ? { variadicRest: true } : {}),
    };
    // The async entry's result spells the DECLARED answer (the value the
    // Promise carries, and the async-exports record's reading): the wasm
    // answer is the frame pointer — a raw i32 the record's ordinal keys the
    // watch through — so the future struct's own shape stays out of the row.
    const declaredResult = fn.asyncEntry;
    if (declaredResult !== undefined) {
      // A unit answer spells no result edge (the Promise settles empty).
      const declared = boundaryAbiValue(declaredResult);
      if (declared !== undefined) sig.result = declared;
    } else if (boundary.wasmRet !== "none") {
      sig.result = boundaryAbiValue(boundary.retType, false, input.componentArms === true ? { componentArms: true } : undefined)!;
    }    // The entry-export naming law: an `#[export("jsName")]` rename names the
    // wasm export (the name the ABI section, the declarations and the glue
    // carry); the bare `#[export]` and the default mode's `pub fn` exports
    // keep the rho name verbatim.
    exports.push({ name: fn.exportName ?? fn.name, kind: ExportKind.Func, index: idx, sig });
  }
  // The link doors (a library build only): beside every host export, the
  // `$name` door another rho module calls — the SAME function index under a
  // name no rho identifier can spell, no boundary signature row (the door's
  // surface lives in the section's link record, keyed by its signature
  // content hash; the export table stays the host's surface). The walk is
  // the link record's own (linkplan.ts's list), so the wasm export section
  // and the record never drift.
  if (input.libraryBuild) {
    for (const { key, fn } of linkDoorKeysOf(input.keptFuncs)) {
      const idx = funcIndices.get(fn.name);
      if (idx === undefined) {
        throw new Error(`internal: link door '${key}' names function '${fn.name}', which was not indexed`);
      }
      // The door's row carries the same boundary signature the host export's
      // does (the section is the truth the consumer's compiler type-checks
      // against); the `$` prefix is what keeps every declaration walk —
      // dts, the glue, abi.json's API rows — from declaring it.
      const boundary = fn.exportOf !== undefined ? input.allFuncs.get(fn.exportOf) ?? fn : fn;
      const doorSig: ExportSig = {
        params: boundary.params.map((p) => boundaryAbiValue(p.type)!),
        paramNames: boundary.params.map((p) => p.name ?? ""),
      };
      if (boundary.wasmRet !== "none") doorSig.result = boundaryAbiValue(boundary.retType)!;
      exports.push({ name: doorNameOf(key), kind: ExportKind.Func, index: idx, sig: doorSig });
    }
  }
  return exports;
}

/** The export section's payload, serialized from the surface. */
export function serializeExportSection(exports: AbiExportEntry[]): Uint8Array {
  const payload = new ByteWriter();
  payload.u32(exports.length);
  for (const exp of exports) {
    payload.name(exp.name).byte(exp.kind).u32(exp.index);
  }
  return payload.bytes;
}
