// The emitter's assembly: emitWasm composing the FuncEmitter mixin chain (the definition tables and the fixed body list live as runtimedefs.ts builders, the state writes go through state.ts's setters).

import { RhoAbiValueType, boundaryAbiValue } from "../../abi.js";
import { ByteWriter, encodeLocals, SectionId, ValType, WASM_MAGIC, WASM_VERSION, valTypeByte } from "../encoder.js";
import { BOUNDARY_REGION_SIZE, DEFAULT_STACK_BUDGET, FRAME_FIXED_OVERHEAD_BYTES, FREE_LIST_CLASSES, SHARED_REGION_BYTES } from "./layout.js";
import { EmitOptions, EmitReport, ReportDataBlock, ReportFunction } from "./options.js";
import { FN_RHO_ALLOC, FN_RHO_ALLOCLOG_PUT, FN_RHO_ALLOCLOG_REMOVE, FN_RHO_CLASS_SIZE, FN_RHO_DROP, FN_RHO_GC_DISPOSE_ONE, FN_RHO_RAW_ALLOC, FN_RHO_TRAP, FN_RHO_WEAK_DROP } from "./ordinals.js";
import { FnPlan, planFunc } from "./plan.js";
import { FuncEmitter } from "./funcemitter.js";
import { WithUnwind } from "./fe-unwind.js";
import { InterpPieceKind, IrFunc, IrInstr, IrModule, STRING_POOL_BASE, TRACE_ENTRY_BYTES, TRAP_SOURCE_NAME, TRAP_SOURCE_NAME_CAPACITY, isOverflowCheckedBinop } from "../../ir.js";
import { BLOCK_VOID, OP_BLOCK, OP_BR_IF, OP_END, OP_I32_ADD, OP_I32_AND, OP_I32_CONST, OP_I32_EQZ, OP_I32_GE_U, OP_I32_LOAD, OP_I32_MUL, OP_I32_NE, OP_I32_STORE, OP_I32_WRAP_I64, OP_I32_XOR, OP_I64_CONST, OP_I64_SHR_U, OP_LOCAL_GET, OP_LOCAL_SET, OP_LOOP, OP_RETURN } from "./ops.js";
import { EnumDef, StructDef, flattenWasmParams, flattenWasmResults, groupTypeMembers } from "../../types.js";
import { CORE_GLOBAL_NAMES, CORE_PROVIDER_DATA_LIMIT, CORE_REGISTRY_COUNT_ADDR, CORE_REGISTRY_ENTRIES_ADDR, CORE_REGISTRY_ENTRY_BYTES, CORE_REGISTRY_EXPORT, CORE_REGISTRY_MAX_ENTRIES, CORE_TYPE_ID_BASE, CORE_VERSION_EXPORT, DYNAMIC_POOL_BASE, RHO_CORE_MODULE, coreVersionPair, isModuleShapedFixed, packedCoreVersion } from "./dynamiccore.js";
import { BUMP_PATH_ORDS, RUNTIME_DEPS, STATS_EXPORT_NAMES, buildBorrowDefs, buildFixedBodyEmitters, buildInlineEnumDefs, buildRuntimeDefs, buildTextHelpers, buildWideDefs } from "./runtimedefs.js";
import { rootHookFamilies } from "./hooksroot.js";
import { LinkPlan, emitAbiSection } from "./abisection.js";
import { COMPONENT_RUNTIME_SEEDS } from "./componentruntime.js";
import { HANDLE_RUNTIME_SEEDS } from "./boundaryfns.js";
import { buildLinkPlan } from "./linkplan.js";
import { TypeTable } from "./typetable.js";
import { WASM_FEATURES, isWasmFeatureName } from "../../features.js";
import { WasmImport, reserveSharedRegion, threadsMaxPages, threadsMemoryImport, writeWasmImport } from "./threads.js";
import { pushAsyncDoneImports } from "./asyncrt.js";
import { WasmFuncSig, scanBodyCalls, scanBodyMaxStack } from "../scan.js";
import { WithAccess } from "./fe-access.js";
import { WithInstr } from "./fe-instr.js";
import { allocLogEmit, dropHookIndices, ensureRtMap, fidx, gcCollectEmit, gcEmit, gcShapesBase, globalGcHead, hookEmit, hookFireName, importedFuncs, oomEmit, overflowChecksEmit, rtMap, setAllocLogEmit, setBoundaryRegionEmit, setClosurePoolEmit, setCovEmitBase, setDebugStepEmit, setDropHookIndices, setExitTagEmit, setFixedMemoryEmit, setFnFdRead, setFnFdWrite, setFnProcExit, setFnProcExitHost, setFnRhoOom, setGcCollectEmit, setGcEmit, setGcRawHeads, setGcShapesBase, setGlobalGcHead, setGlobalGcWorkBase, setGlobalGcWorkCap, setGlobalGcWorkTop, setHeapBase, setHookEmit, setHookFireName, setImportedFuncs, setOomEmit, setOverflowChecksEmit, setPoolBaseEmit, setSegRefEmit, setSharedRegionEmit, setSmEmit, setStackEmit, setTailCallEmit, setTraceEmit, setTraceNamesEmit, setTrapBlockTypeEmit, setTrapTagEmit, setUnwindBlockTypesEmit, setUnwindEmit, stackEmit, traceEmit, trapBlockTypeEmit, trapTagEmit, u32LebLength, unwindEmit } from "./state.js";
import { buildGcShapeTable, moduleHasWeakSlots } from "./gcshape.js";
import { buildFixArrayHelper, buildGroupArrayHelper, buildUnboxedArrayHelper } from "./groups.js";
import { OPTIONAL_EXTERN_HELPER, assembleExternImports, buildTablePayloads, exitHandoffIndex, moduleProbesExternBound, optionalExternHelperDef, registerOptionalExternHelper } from "./optionalextern.js";
import { collectCalled, collectConcatNShapes, collectDirectHelpers, collectIndirectSigs, funcMentionsStructDef } from "./reach.js";
import { planStringPoolSegments } from "./strpool.js";
import { emitRhoStrConcatNBody } from "./strings.js";
import { buildWasmSourceMap, embeddedSourceMapUrl } from "./sourcemap.js";
import { buildGlobalSectionPayload } from "./runtimeglobals.js";
import { buildExportSurface, serializeExportSection } from "./exportsurface.js";
import { buildNameSection } from "./namesection.js";
import { buildDataSegments, serializeDataSection } from "./datasection.js";
import { emitStartBody } from "./io.js";
import { wrapRuntimeBodyWithBoundary } from "./traps.js";
import { isPlainIntegerDivision } from "./traps.js";
import { parseFixArrayHelper, parseGroupArrayHelper, parseUnboxedArrayHelper } from "../../grouparray.js";
import { assignClosurePool, reserveClosurePool } from "./closurepool.js";
import { planConstPoolSegments } from "./constpool.js";

const FuncEmitterFull = WithUnwind(WithAccess(WithInstr(FuncEmitter)));

/**
 * Emit a complete standard WebAssembly binary for `module`.
 *
 * A module needs no host beyond linear memory unless the program writes output
 * or reads input, in which case it imports `wasi_snapshot_preview1.fd_write`
 * and/or `fd_read`. In `"hook"` oom mode the allocator reports a failed memory
 * grow through the imported `rho.oom` as a clean host error instead of a trap
 * (the default trap mode needs no import), and a module with a `main` also
 * imports `proc_exit` and exports a `_start` WASI-command wrapper that calls
 * `main` and relays its result to the process exit status, so engines run it
 * like a command.
 */
export function emitWasm(module: IrModule, sourcePath?: string, opts?: EmitOptions): Uint8Array {
  // Resolve the build options once, validating caller input here so a bad
  // option fails loudly at compile time instead of producing a module the
  // engine refuses.
  const oom = opts?.oom ?? "trap";
  if (oom !== "trap" && oom !== "hook") {
    throw new Error(`emitWasm: oom must be "trap" or "hook", found ${String(opts?.oom)}`);
  }
  // The build's feature declaration: unknown names fail here, before any
  // bytes are built, with the known set named — a build never records a
  // tier the feature law does not define (features.ts).
  if (opts?.features !== undefined) {
    for (const feature of opts.features) {
      if (!isWasmFeatureName(feature)) {
        throw new Error(`emitWasm: unknown build feature '${feature}' — known features: ${WASM_FEATURES.join(", ")}`);
      }
    }
  }
  // A library build has no program surface: `main` is neither a root nor an
  // export, so no `_start` wrapper or `proc_exit` import may exist either.
  const libraryBuild = opts?.library === true;
  // The dynamic-core shape and the core-provider shape (spec/abi.md
  // chapters 6 and 9): a build is one or the other — the dynamic module
  // imports the shared core's surface, the provider exports it — never
  // both, and either way the runtime's bodies must be exactly the default
  // release build's (the shared core is one implementation; an instrumented
  // variant would export a core no default dynamic module can match).
  const dynamicCore = opts?.dynamicCore === true;
  const coreProvider = opts?.coreProvider === true;
  if (dynamicCore && coreProvider) {
    throw new Error("emitWasm: dynamicCore and coreProvider name two shapes of one law — a build is either the dynamic module or the core instance, never both");
  }
  if (dynamicCore || coreProvider) {
    const refuse = (what: string, on: boolean): void => {
      if (on) {
        throw new Error(
          `emitWasm: the ${dynamicCore ? "dynamic-core" : "core-provider"} shape composes with the default release build only — ${what} changes the runtime's bodies or state in ways the shared core cannot match`,
        );
      }
    };
    refuse("cycleCollector", opts?.cycleCollector === true);
    refuse("heapReset", opts?.heapReset === true);
    refuse("allocLog", opts?.allocLog === true);
    refuse("the debug instruments", opts?.debug === true || opts?.debug === "full");
    refuse("coverage", opts?.coverage === true);
    refuse("counters", opts?.counters === true);
    refuse("staticClosures", opts?.staticClosures === true);
    refuse('oom: "hook"', opts?.oom === "hook");
    refuse("the threads tier", opts?.features?.includes("threads") === true);
  }
  // The static data's base (the string-literal pool): the plain 4096, or the
  // dynamic shape's relocated base (`EmitOptions.poolBase`). Validated here
  // so a bad option fails loudly before any byte is built.
  const poolBase = opts?.poolBase ?? STRING_POOL_BASE;
  if (!Number.isInteger(poolBase) || poolBase < 4096 || poolBase % 16 !== 0) {
    throw new Error(`emitWasm: poolBase must be a 16-aligned integer of at least 4096, found ${String(opts?.poolBase)}`);
  }
  const requestedPages = opts?.initialPages;
  if (
    requestedPages !== undefined &&
    (!Number.isInteger(requestedPages) || requestedPages < 1 || requestedPages > 65536)
  ) {
    throw new Error(`emitWasm: initialPages must be an integer in 1..65536, found ${String(opts?.initialPages)}`);
  }
  // The static data (runtime low-memory areas below the string pool, the pool
  // itself, and — below those — the source name region) ends at `heapStart`,
  // where the bump allocator starts; a data segment reaching past the initial
  // memory makes instantiation fail before any code runs. Auto-fit default
  // builds up to the data's page count; an explicit initialPages that cannot
  // hold the data is a compile-time error naming the required page count.
  //
  // The run-report counter region (`EmitOptions.counters`) sits between the
  // two: three i32 words per defined function (allocations, dups, drops),
  // 8-aligned over the static data's end. Reserving for module.funcs — an
  // upper bound, since only the kept functions take ordinals — pins the
  // layout before the reachability walk runs; the unused tail stays zero.
  // Everything below reads `heapStart` (the effective bump-heap base), never
  // `module.heapStart` again.
  const countersOn = opts?.counters === true;
  const counterBase = countersOn ? (module.heapStart + 7) & ~7 : module.heapStart;
  // The instrumented build's frame shadow blocks (`debugInfo`, present only
  // when the lowering recorded step sites) ride after the counter region:
  // 8-byte slots back to back per frame under one shared (frame, stmt)
  // header. The block is zero-initialized memory — no data segment — so
  // reserving it here, before the auto-fit computes the page count, is the
  // whole placement; the spills write at `debugStepBase + frame.base +
  // slot` and the `rho_debug` section records the absolute base.
  const debugInfo = module.debugInfo;
  const debugStepBase = debugInfo !== undefined ? (countersOn ? counterBase + 12 * module.funcs.length : module.heapStart) : -1;
  // The coverage build's counter region (`EmitOptions.coverage`) rides
  // after the shadow blocks: one i32 word per statement slot, zero-initialized
  // memory like the shadows (no data segment — reserving it here is the
  // whole placement). The stamps bump `covBase + 4*slot`; the `rho_debug`
  // section's `cov` payload and `EmitReport.coverage` record the absolute
  // base and the statement spans. A build without the instrumentation (or
  // without statement boundaries — the lowering records no map for one)
  // leaves `covBase` negative and every byte below the heap exactly as it
  // was.
  const covStmts = module.coverage?.stmts;
  const covBase =
    opts?.coverage === true && covStmts !== undefined && covStmts.length > 0
      ? debugInfo !== undefined
        ? debugStepBase + debugInfo.shadowBytes
        : countersOn
          ? counterBase + 12 * module.funcs.length
          : module.heapStart
      : -1;
  // The gc builds' shape table (`EmitOptions.cycleCollector` / `heapReset`)
  // rides the static data above everything else: its word count is a pure
  // function of the module's types, so the reservation sized here — before
  // the auto-fit computes the page count — and the segment written at the
  // end of assembly come from the same builder. The hook words patch after
  // the kept functions are numbered; the size does not depend on them.
  const gcOn = opts?.cycleCollector === true || opts?.heapReset === true;
  const gcShapeInfo = gcOn ? buildGcShapeTable(module) : undefined;
  const beforeShapes =
    covBase >= 0
      ? covBase + 4 * covStmts!.length
      : debugInfo !== undefined
        ? debugStepBase + debugInfo.shadowBytes
        : countersOn
          ? counterBase + 12 * module.funcs.length
          : module.heapStart;
  let heapStart =
    gcShapeInfo !== undefined
      ? ((beforeShapes + 7) & -8) + gcShapeInfo.words.length * 4
      : beforeShapes;
  // A gc build's static raw free-list head table (`FREE_LIST_CLASSES` words,
  // see FREE_HEADS): 8-aligned between the other static regions and the
  // shape table, zero-initialized memory so the heads start empty. Only gc
  // builds carry it; every other build's layout is untouched.
  if (gcOn) {
    setGcRawHeads(heapStart);
    heapStart += FREE_LIST_CLASSES * 4;
  }
  // The threads build's shared region (the law in threads.ts): reserved
  // below the heap start; every other build's layout stays byte-identical.
  // The size is `EmitOptions.sharedRegionBytes` when the build spells one
  // (the manifest's `shared-region-bytes`), the default constant
  // otherwise; the knob is refused without the tier — a region exists only
  // where a shared memory does — and its shape is validated here so a bad
  // value fails loudly before any byte is built.
  const threadsOn = opts?.features?.includes("threads") === true;
  const regionBytes = opts?.sharedRegionBytes;
  if (regionBytes !== undefined) {
    if (!threadsOn) {
      throw new Error(
        'emitWasm: sharedRegionBytes needs the threads feature — the shared region exists only in a threads build; add "threads" to the build\'s features list, or drop shared-region-bytes',
      );
    }
    if (!Number.isInteger(regionBytes) || regionBytes < 16 || regionBytes % 8 !== 0) {
      throw new Error(
        `emitWasm: sharedRegionBytes must be an 8-aligned integer of at least 16 bytes (16 keeps std/parallel's coordination block addressable), found ${String(regionBytes)}`,
      );
    }
  }
  const sharedBase = reserveSharedRegion(heapStart);
  if (threadsOn) {
    setSharedRegionEmit(sharedBase);
    heapStart = sharedBase + (regionBytes ?? SHARED_REGION_BYTES);
  } else {
    setSharedRegionEmit(-1);
  }
  // The boundary region (the closures-out slice — layout.ts's constants):
  // the invoke area, the entry-context save stack and the registration
  // table's cells, one fixed zero-initialized block below the heap start.
  // Reserved when the module's SURFACE could carry an fn value — scanned
  // coarsely over every function here (reachability has not run yet); the
  // precise kept-signature scan below decides the exports and the seeding.
  // A pruned fn crossing leaves an unused immortal region below the heap,
  // the counter region's own upper-bound law.
  {
    const fnSurface = module.funcs.some(
      (fn) =>
        (fn.extern !== undefined && fn.params.some((p) => p.type.kind === "fn")) ||
        (fn.exported === true &&
          (fn.params.some((p) => p.type.kind === "fn") ||
            (fn.retType.kind === "fn"))),
    );
    if (fnSurface) {
      const base = (heapStart + 7) & -8;
      setBoundaryRegionEmit(base);
      heapStart = base + BOUNDARY_REGION_SIZE;
    } else {
      setBoundaryRegionEmit(-1);
    }
  }
  setClosurePoolEmit(undefined);
  // The static-closures build's immortal closure pool
  // (`EmitOptions.staticClosures`): reserved here as an UPPER BOUND over
  // every lowered function's non-capturing sites, because the kept sites and
  // their final slot numbers only exist after the table compaction below.
  // The kept subset can only be smaller; its unused tail stays below the
  // heap start like the counter region's does. The blocks themselves (with
  // their addresses) are assigned after `slotRemap` and the data segment
  // rides at the end of assembly; a build without the flag reserves nothing
  // — byte-identical to the plain shape.
  const staticClosuresOn = opts?.staticClosures === true;
  let closurePoolBase = -1;
  if (staticClosuresOn) {
    const poolBytes = reserveClosurePool(module);
    if (poolBytes > 0) {
      closurePoolBase = (heapStart + 7) & -8;
      heapStart = closurePoolBase + poolBytes;
    }
  }
  // The tail-call tier's codegen switch (features.ts): a declared build lets
  // the lowered tail-call shapes emit return_call; every other build keeps
  // the plain call-then-return bytes.
  setTailCallEmit(opts?.features?.includes("tail-call") === true);
  // The panic mode's codegen switch: an unwind build throws the
  // module's tags and wraps its cleanup in try_table landing pads. Abort
  // (the default, the floor decision's answer) keeps every byte unchanged.
  setUnwindEmit(opts?.panic === "unwind");
  // The core provider reserves the dynamic window: its bump heap starts at
  // DYNAMIC_POOL_BASE, leaving [4096, DYNAMIC_POOL_BASE) for its own static
  // data — whose top slice is the type registry (the link's registry rows
  // resolve through it, chapters 4 and 6). A provider whose data outgrows
  // the reserve is refused — the dynamic module's relocated pool lands
  // exactly at DYNAMIC_POOL_BASE, and the loader patches the provider's heap
  // pointer above it.
  if (coreProvider) {
    if (heapStart > CORE_PROVIDER_DATA_LIMIT) {
      throw new Error(
        `emitWasm: a core provider's static data ends at byte ${heapStart}, past its reserve's registry region at ${CORE_PROVIDER_DATA_LIMIT} — a provider's own data must fit below the type registry (whose entries end at the dynamic window, ${DYNAMIC_POOL_BASE})`,
      );
    }
    heapStart = DYNAMIC_POOL_BASE;
  }
  const dataPages = Math.ceil(heapStart / 65536);
  let initialPages: number;
  if (requestedPages === undefined) {
    initialPages = Math.max(1, dataPages);
    if (initialPages > 65536) {
      throw new Error(
        `emitWasm: the module's static data ends at byte ${heapStart}, needing ${dataPages} pages — past the 65536-page wasm limit`,
      );
    }
  } else if (requestedPages < dataPages) {
    throw new Error(
      `emitWasm: initialPages ${requestedPages} cannot hold this module's static data, which ends at byte ${heapStart} and needs ${dataPages} pages (64 KiB each); pass at least ${dataPages}, or drop initialPages to auto-fit`,
    );
  } else {
    initialPages = requestedPages;
  }
  let maxPages = opts?.maxPages;
  if (opts?.fixedMemory === true) {
    // Fixed mode pins the maximum at the (effective) initial size; a
    // different explicit maximum contradicts the mode and is rejected.
    if (maxPages !== undefined && maxPages !== initialPages) {
      throw new Error("emitWasm: fixedMemory pins the memory maximum to initialPages; pass maxPages = initialPages or drop it");
    }
    maxPages = initialPages;
  } else if (
    maxPages !== undefined &&
    (!Number.isInteger(maxPages) || maxPages < initialPages || maxPages > 65536)
  ) {
    throw new Error(`emitWasm: maxPages must be an integer of at least initialPages (${initialPages}), found ${String(opts?.maxPages)}`);
  }
  if (threadsOn) maxPages = threadsMaxPages(maxPages, initialPages);
  setOomEmit(oom);
  setFixedMemoryEmit(opts?.fixedMemory === true);
  // The source map (`EmitOptions.sourcemap`): the collection-side switch.
  // The lowering's statement stamps were emitted only when the build asked
  // for a map (the two sides key off the same option), so the flag here and
  // the stamps in the IR agree; every other build collects nothing and emits
  // byte-identical code. The section and the JSON build after the code
  // section below, once the bodies' module offsets exist.
  const smSpec = opts?.sourcemap !== undefined
    ? {
        mode: opts.sourcemap,
        ...(opts.sourcemapUrl !== undefined ? { url: opts.sourcemapUrl } : {}),
        sourceFiles: opts.sourceFiles ?? [],
        ...(opts.onSourceMap !== undefined ? { onMap: opts.onSourceMap } : {}),
      }
    : undefined;
  setSmEmit(smSpec !== undefined);
  // The debug build's overflow checks (`EmitOptions.debug`), plus the
  // release opt-in (`EmitOptions.overflow = "trap"`): the sites the
  // lowering stamped carry their per-op test and the kind-9 record; a plain
  // release build stamps nothing, so the predicate can never fire and the
  // module stays byte-identical to the unchecked shape. The instrumented
  // `"full"` build carries every plain-debug instrument too.
  const debugOn = opts?.debug === true || opts?.debug === "full";
  setOverflowChecksEmit(debugOn || opts?.overflow === "trap");
  // The same flag's shadow call stack: calls push (caller name, call site)
  // onto the linear-memory trace stack, returns pop. The name map comes from
  // the lowering (debug builds intern every function's name into the pool).
  setTraceEmit(debugOn);
  setTraceNamesEmit(traceEmit ? module.traceNames : undefined);
  // The step hook's spill context: the shadow region's absolute base and the
  // frames by function name. Present only on an instrumented build whose
  // lowering recorded step sites — a build without them (and every other
  // build) leaves the emitter's call path untouched.
  setDebugStepEmit(
    debugInfo !== undefined
      ? {
          base: debugStepBase,
          frames: new Map(debugInfo.frames.map((f) => [f.name, f])),
        }
      : undefined
  );
  setCovEmitBase(covBase);
  // The leak report's allocation log (`EmitOptions.allocLog`): a release
  // build emits none of it — the table helpers stay out, and the module
  // stays byte-identical to the unchecked shape.
  setAllocLogEmit(opts?.allocLog === true);
  // The cycle registry (`EmitOptions.cycleCollector` / `heapReset`): either
  // flag links every allocation; the collector's helpers join only with the
  // collector flag. Off in every other build — byte-identical to the plain
  // shape. The shape table's base lands above every other static region,
  // 8-aligned; the gc globals follow the core four (assigned after the
  // stack-budget check decided whether g_stack exists).
  setGcEmit(gcOn);
  setGcCollectEmit(opts?.cycleCollector === true);
  setGcShapesBase(gcShapeInfo !== undefined ? (beforeShapes + 7) & -8 : 0);
  // The stack-budget check defaults on; `false` (or the CLI's
  // `stack-budget = 0`) removes it entirely — no g_stack global, no prologue
  // work, no frame-size measurement.
  const stackBudget = opts?.stackBudget === undefined ? DEFAULT_STACK_BUDGET : opts.stackBudget;
  if (stackBudget !== false && (!Number.isInteger(stackBudget) || stackBudget < 1 || stackBudget > 0x7fffffff)) {
    throw new Error(`emitWasm: stackBudget must be a positive integer or false, found ${String(opts?.stackBudget)}`);
  }
  setStackEmit(stackBudget === false ? { on: false, budget: DEFAULT_STACK_BUDGET } : { on: true, budget: stackBudget });
  // The gc globals follow the core four (g_heap_ptr, g_live_objects,
  // g_trap_offset, and g_stack when the check is on): the registry head in
  // every gc build, then — a collector build only — the scratch stack's
  // base/top/cap. The body emitters embed the indices.
  setGlobalGcHead(gcEmit ? (stackEmit.on ? 4 : 3) : -1);
  setGlobalGcWorkBase(gcCollectEmit ? globalGcHead + 1 : -1);
  setGlobalGcWorkTop(gcCollectEmit ? globalGcHead + 2 : -1);
  setGlobalGcWorkCap(gcCollectEmit ? globalGcHead + 3 : -1);

  const types = new TypeTable();
  const funcTypeIndices: number[] = [];
  const bodies: Uint8Array[] = [];
  const funcIndices = new Map<string, number>();
  const runtimeWithResult = new Set<string>();
  const runtimeInlineEnumResults = new Map<string, number>();
  const runtimeGroupResults = new Map<string, number>();

  const I = ValType.I32;
  const J = ValType.I64;
  const runtimeDefs = buildRuntimeDefs();
  const textHelpers = buildTextHelpers();
  const wideDefs = buildWideDefs();
  const borrowDefs = buildBorrowDefs();
  const inlineEnumDefs = buildInlineEnumDefs();
  const allFuncs = new Map<string, IrFunc>();
  for (const fn of module.funcs) {
    allFuncs.set(fn.name, fn);
  }
  const rawTable: string[] = module.table ?? [];
  const reachable = new Set<string>();
  const reachWorklist: IrFunc[] = [];
  // The closures-out boundary thunks (`bndry$<slot>`): hoisted bodies no IR
  // call names — the module's `rho_invoke` dispatches to them through the
  // registration pair the import handed the host — so the reachability walk
  // roots them by name and the table-compaction keeps their slots whole.
  // Whatever fn-kind crossing created them keeps them; a module whose fn
  // extern was itself pruned carries none.
  const boundaryThunks = new Set<string>(module.boundaryThunks ?? []);
  for (const name of boundaryThunks) {
    if (!allFuncs.has(name)) continue;
    reachable.add(name);
    reachWorklist.push(allFuncs.get(name)!);
  }
  // The keep-reason graph the build report renders: for each discovered
  // function, the edge that FIRST discovered it — the root reason (the
  // program entry or a pub export) or the discovering parent plus the edge
  // kind. The chain follows parents to a root. First-discovery makes the
  // chain deterministic (the walk's worklist order is deterministic), even
  // where several callers could vouch for one function.
  const keptVia = new Map<string, { parent: string | undefined; how: "program entry" | "export" | "call" | "closure" | "vtable" | "drop hook" | "externbound probe" | "panic hook" }>();
  const mainRoot = libraryBuild ? undefined : allFuncs.get("main");
  if (mainRoot !== undefined) {
    reachable.add("main");
    keptVia.set("main", { parent: undefined, how: "program entry" });
    reachWorklist.push(mainRoot);
  }
  for (const fn of module.funcs) {
    // A link door (the library build's `[lib.instantiate]` surface) roots
    // the walk exactly like an export: the door must survive tree-shaking
    // although no wasm-side caller vouches for it — the consumer's import
    // is the caller, and it resolves at link time.
    if ((fn.exported === true || fn.doorKey !== undefined) && !reachable.has(fn.name)) {
      reachable.add(fn.name);
      keptVia.set(fn.name, { parent: undefined, how: "export" });
      reachWorklist.push(fn);
    }
  }
  const scanReachability = (instrs: IrInstr[], from: string): void => {
    const stack: IrInstr[][] = [instrs];
    while (stack.length > 0) {
      for (const instr of stack.pop()!) {
        if (instr.k === "call") {
          const callee = allFuncs.get(instr.func);
          if (callee !== undefined && !reachable.has(instr.func)) {
            reachable.add(instr.func);
            keptVia.set(instr.func, { parent: from, how: "call" });
            reachWorklist.push(callee);
          }
        } else if (instr.k === "allocClosure") {
          const name = rawTable[instr.fnSlot];
          const callee = name !== undefined ? allFuncs.get(name) : undefined;
          if (name !== undefined && callee !== undefined && !reachable.has(name)) {
            reachable.add(name);
            keptVia.set(name, { parent: from, how: "closure" });
            reachWorklist.push(callee);
          }
        } else if (instr.k === "allocDyn") {
          // A trait object's vtable spans consecutive slots.
          for (let s = instr.vtableSlot; s < instr.vtableSlot + instr.vtableCount; s++) {
            const name = rawTable[s];
            const callee = name !== undefined ? allFuncs.get(name) : undefined;
            if (name !== undefined && callee !== undefined && !reachable.has(name)) {
              reachable.add(name);
              keptVia.set(name, { parent: from, how: "vtable" });
              reachWorklist.push(callee);
            }
          }
        } else if (instr.k === "const" && instr.slotRef !== undefined) {
          // A vtable-compare arm (the downcast match, the dyn-to-dyn
          // upcast): the slot names the (trait, type) thunk the box may
          // dispatch through, and the compare is what makes the arm live —
          // the thunk roots here even where no box of the pair is allocated
          // in this function.
          const name = rawTable[instr.slotRef];
          const callee = name !== undefined ? allFuncs.get(name) : undefined;
          if (name !== undefined && callee !== undefined && !reachable.has(name)) {
            reachable.add(name);
            keptVia.set(name, { parent: from, how: "vtable" });
            reachWorklist.push(callee);
          }
        } else if (instr.k === "if") {
          stack.push(instr.else, instr.then);
        } else if (instr.k === "switch") {
          stack.push(...instr.cases.map((c) => c.body), instr.fallback);
        } else if (instr.k === "while") {
          stack.push(instr.body, instr.condInstrs);
        } else if (instr.k === "blockScope") {
          stack.push(instr.body);
        }
      }
    }
  };
  // The landing pads are real call edges: the pad is a defer
  // callee's sole voucher once the inliner takes the natural-replay site.
  const drainReachWorklist = (): void => {
    while (reachWorklist.length > 0) {
      const next = reachWorklist.pop()!;
      scanReachability(next.body, next.name);
      if (next.pad !== undefined) scanReachability(next.pad, next.name);
    }
  };
  drainReachWorklist();
  // The two hook families the IR walk cannot reach — the disposal walk's
  // drop hooks (constructed-objects root them) and the panic hook's fire
  // path (a reachable registration roots it) — root here, and the walk
  // resumes over each rooted body's own edges.
  const panicHookSite = rootHookFamilies({
    module,
    reachable,
    keptVia,
    reachWorklist,
    allFuncs,
    scanReachability,
    onFireName: setHookFireName,
  });
  // The `#[export]`-annotated structs' own hooks: a host-built object (the
  // glue constructs it through `rho_abi_alloc_obj` from the type table's
  // shape) is released by `rho_abi_free`, whose disposal walk dispatches the
  // hook by type tag — no IR call or construction site inside the module can
  // vouch for it. A struct no reachable code allocates keeps its hook out of
  // the module otherwise; the export mark roots it exactly like the exports
  // root their callees.
  for (const s of module.structs) {
    if (s.exported !== true || s.dropFunc === undefined) continue;
    const hook = allFuncs.get(s.dropFunc);
    if (hook !== undefined && !reachable.has(hook.name)) {
      reachable.add(hook.name);
      keptVia.set(hook.name, { parent: undefined, how: "drop hook" });
      reachWorklist.push(hook);
    }
  }
  drainReachWorklist();
  // An `externBound` probe keeps the module's OPTIONAL externs whole (see
  // moduleProbesExternBound — without the edge a probe would compile
  // against a table missing the very row it names).
  if (moduleProbesExternBound(module, reachable)) {
    for (const fn of module.funcs) {
      if (fn.extern?.optional === undefined || reachable.has(fn.name)) continue;
      reachable.add(fn.name);
      keptVia.set(fn.name, { parent: undefined, how: "externbound probe" });
    }
  }
  /**
   * The keep chain of one kept function, root first, ending at the
   * function's own direct reason. Each step names the function it vouches
   * for and how it entered: the root carries its own reason (`main
   * (program entry)`, `foo (export)`), every further step names the
   * discovering edge — `helper (called by main)`, `body (closure in
   * helper)`, `impl (vtable in caller)` — so the last step restates the
   * reported function's direct keep reason and every line reads whole on
   * its own.
   */
  const keepChainOf = (name: string): string[] => {
    const steps: { name: string; via: { parent: string | undefined; how: string } }[] = [];
    const seen = new Set<string>();
    let cur: string | undefined = name;
    while (cur !== undefined && !seen.has(cur)) {
      seen.add(cur);
      const via = keptVia.get(cur);
      if (via === undefined) break;
      steps.push({ name: cur, via });
      cur = via.parent;
    }
    return steps.reverse().map(({ name: n, via }) => {
      if (via.parent === undefined) return `${n} (${via.how})`;
      const how = via.how === "call" ? "called by" : via.how === "closure" ? "closure in" : "vtable in";
      return `${n} (${how} ${via.parent})`;
    });
  };
  // Extern declarations are import entries, not defined functions: a
  // reachable one joins the import section (in declaration order), an
  // uncalled one contributes nothing — tree-shaking keeps the import section
  // to what the code actually calls, so a module whose only extern is dead
  // still loads with an empty import object.
  const keptExterns = module.funcs.filter((fn) => fn.extern !== undefined && reachable.has(fn.name));
  const keptFuncs = module.funcs.filter((fn) => fn.extern === undefined && reachable.has(fn.name));

  // The aggregate-constant pool prunes with the tree shaking (the walk lives
  // in constpool.ts, kept out of this file by the split-layout ceiling); its
  // segments push into the data section at assembly. The string pool prunes
  // the same way (strpool.ts's walk, the same law): a dropped function's
  // literals leave the section, and the kept entries emit in runs at their
  // original offsets — the baked pointers never move, `heapStart` keeps its
  // whole-pool reservation.
  const constPoolPlan = planConstPoolSegments(module, keptFuncs);
  const stringPoolPlan = planStringPoolSegments({
    module,
    poolBase,
    keptFuncs,
    keptExterns,
    liveConstObjects: constPoolPlan.liveObjects,
    constObjectMentions: constPoolPlan.mentions,
    traceNames: traceEmit ? module.traceNames : undefined,
    keptNames: reachable,
  });

  // Per-function emission plans: which element-access call sites expand in
  // place (the rest keep the runtime call, included by name below), and which
  // temporary round trips fold away. One decision drives both the inclusion
  // set and the emitter.
  const plans = new Map<IrFunc, FnPlan>();
  for (const fn of keptFuncs) {
    plans.set(fn, planFunc(fn));
  }

  // Funcref-table slots the kept bodies still reference. Slots whose only
  // creator died with the dead code leave too, and the rest renumber densely;
  // `allocClosure` constants rewrite through `slotRemap` (an identity map when
  // nothing moved, left undefined so bodies emit unchanged).
  const referencedSlots = new Set<number>();
  for (let slot = 0; slot < rawTable.length; slot++) {
    if (boundaryThunks.has(rawTable[slot]!)) referencedSlots.add(slot);
  }
  for (const fn of keptFuncs) {
    const stack: IrInstr[][] = [fn.body];
    while (stack.length > 0) {
      for (const instr of stack.pop()!) {
        if (instr.k === "call" && instr.fnSlots !== undefined) {
          for (const slot of instr.fnSlots) {
            if (slot !== undefined) referencedSlots.add(slot);
          }
        }
        if (instr.k === "allocClosure") {
          referencedSlots.add(instr.fnSlot);
        } else if (instr.k === "allocDyn") {
          for (let s = instr.vtableSlot; s < instr.vtableSlot + instr.vtableCount; s++) {
            referencedSlots.add(s);
          }
        } else if (instr.k === "const" && instr.slotRef !== undefined) {
          // A vtable-compare arm: the slot is the compare's identity, kept
          // alive and remapped beside the boxes that store it.
          referencedSlots.add(instr.slotRef);
        } else if (instr.k === "if") {
          stack.push(instr.else, instr.then);
        } else if (instr.k === "switch") {
          stack.push(...instr.cases.map((c) => c.body), instr.fallback);
        } else if (instr.k === "while") {
          stack.push(instr.body, instr.condInstrs);
        } else if (instr.k === "blockScope") {
          stack.push(instr.body);
        }
      }
    }
  }
  let keptTable: string[] | undefined;
  let slotRemap: Map<number, number> | undefined;
  if (rawTable.length > 0 && referencedSlots.size !== rawTable.length) {
    keptTable = [];
    slotRemap = new Map<number, number>();
    for (let slot = 0; slot < rawTable.length; slot++) {
      if (!referencedSlots.has(slot)) continue;
      slotRemap.set(slot, keptTable.length);
      keptTable.push(rawTable[slot]!);
    }
    // Every slot a kept body creates must name a function the reachability
    // walk kept (the walk visits the same bodies), so the compacted table can
    // never name a dropped function.
    for (const name of keptTable) {
      if (!reachable.has(name)) {
        throw new Error(`internal: funcref table kept an entry for unreachable function '${name}'`);
      }
    }
  }

  // Validation net: a kept body naming a dropped function would emit a call
  // into the runtime's index space — broken code — so it fails loudly here
  // instead. (Runtime-helper calls resolve through `called` below and never
  // hit this check; only user-function names are user-visible here.)
  const keptDirectCalls = new Set<string>();
  for (const fn of keptFuncs) {
    collectCalled(fn.body, keptDirectCalls, plans.get(fn)?.elementInline);
  }
  for (const name of keptDirectCalls) {
    if (allFuncs.has(name) && !reachable.has(name)) {
      throw new Error(`internal: reachable function calls dropped function '${name}'`);
    }
  }
  // A kept `call_indirect` whose funcref slots all dropped still validates:
  // the dispatch is dynamically unreachable (the async resolve kept for a
  // never-live call site — the registry answers 0 before any dispatch), and
  // the table assembly below fills slot 0 with a kept function so the
  // instruction has its table.
  let keptIndirect = 0;
  for (const fn of keptFuncs) {
    const stack: IrInstr[][] = [fn.body];
    while (stack.length > 0) {
      for (const instr of stack.pop()!) {
        if (instr.k === "callIndirect") keptIndirect += 1;
        else if (instr.k === "if") stack.push(instr.else, instr.then);
        else if (instr.k === "switch") stack.push(...instr.cases.map((c) => c.body), instr.fallback);
        else if (instr.k === "while") stack.push(instr.body, instr.condInstrs);
        else if (instr.k === "blockScope") stack.push(instr.body);
      }
    }
  }

  // The static-closures build's pool blocks: assigned over the KEPT sites,
  // with the final slot numbers fixed by `slotRemap` (the reservation above
  // already sized the pool from every lowered function's pairs — the same
  // pairs at the same strides — so the kept subset always fits). The fold
  // itself reads `closurePoolEmit` in the instruction emitter; the data
  // segment rides at the end of assembly.
  let closurePoolBytes: number[] | undefined;
  if (staticClosuresOn && closurePoolBase >= 0) {
    const pool = assignClosurePool(keptFuncs, slotRemap, closurePoolBase);
    setClosurePoolEmit(pool.addrs);
    closurePoolBytes = pool.bytes;
  }

  // The data section's segment EXTENTS assemble before the bodies emit (the
  // same builder, the same order): the link build's segment-reference hook
  // resolves every pool address the emitter bakes against this very list —
  // the ids the link record spells. The section itself serializes at
  // assembly from a FRESH build: the gc shape table's hook words patch after
  // the kept functions are numbered, and the serialized bytes must carry the
  // patched table (the extents' addresses and lengths are identical — only
  // the hook words differ — so the ids match).
  const segmentExtents = buildDataSegments({
    ...(stringPoolPlan !== undefined ? { stringPoolSegments: stringPoolPlan.segments } : {}),
    ...(sourcePath !== undefined ? { sourcePath } : {}),
    skipSourceName: coreProvider,
    ...(gcShapeInfo !== undefined ? { gcShapeWords: gcShapeInfo.words } : {}),
    gcShapesBase,
    ...(closurePoolBytes !== undefined ? { closurePoolBytes } : {}),
    closurePoolBase,
    constPoolSegments: constPoolPlan.segments,
  });

  const called = new Set<string>();
  if (coreProvider) {
    // The provider exports the whole importable surface, so its own
    // inclusion set seeds every module-independent helper the registry
    // defines — its program's needs add nothing to the export law. The
    // module-shaped helpers (the disposal walk, the composite-key family)
    // ride only when the closure pulls them, and stay embedded: the
    // provider never exports them (dynamiccore.ts's classification).
    runtimeDefs.forEach(([name], ord) => {
      if (!isModuleShapedFixed(ord)) called.add(name);
    });
    for (const helper of wideDefs) called.add(helper.name);
    for (const helper of borrowDefs) called.add(helper.name);
    for (const helper of inlineEnumDefs) called.add(helper.name);
    for (const helper of textHelpers) called.add(helper.name);
  }
  for (const fn of keptFuncs) {
    collectCalled(fn.body, called, plans.get(fn)?.elementInline);
  }
  // Several instruction kinds call runtime helpers directly from the
  // instruction emitter instead of going through named `call` instructions, so
  // the walk above cannot see them. Note the helpers each one needs: the
  // allocation cells (`allocStruct` / `allocEnum` / `allocClosure`) call
  // `rho_alloc`; the reference-count instructions (`dup`, `dupReg`, `drop`,
  // `dropField`) call the strong or the weak twin depending on the local's
  // static type.
  for (const fn of keptFuncs) collectDirectHelpers(fn, called, staticClosuresOn);
  // `__rho_live_objects` is exported from every module (the host's exit-time
  // leak checks read it), so its helper is always in. Its trap-law twin
  // `__rho_trap_leaked` rides along — the specification export that answers
  // the trapped call's surviving allocations (see FN_RHO_TRAP_LEAKED and the
  // export surface's order) — and so does the trap record's read side
  // `rho_trap(ptr, cap)` (see FN_RHO_ABI_TRAP_READ): the frozen specification
  // export the host's one supported record read goes through.
  called.add("__rho_live_objects");
  called.add("__rho_trap_leaked");
  called.add("rho_trap");
  // The memory statistics' specification exports join it: every module
  // carries the six getters (the host's `--mem-report` and std/memory both
  // read them), so their bodies are always in. The counting helpers ride
  // the allocators' dependency edges instead — a module that cannot
  // allocate counts nothing, and its getters answer zeros (a correct
  // statistic).
  for (const statsExport of STATS_EXPORT_NAMES) called.add(statsExport);
  // The gc exports: `rho_gc_collect` only in a cycle-collector build,
  // `rho_abi_reset` only in a heap-reset one. Either flag's registry
  // machinery (the alloc/link/dead writes) rides the allocator bodies, whose
  // emit-time flags are already set — no inclusion edge for those.
  if (gcCollectEmit) {
    called.add("rho_gc_collect");
  }
  if (opts?.heapReset === true) {
    called.add("rho_abi_reset");
  }
  // The debug build's shadow call stack: every call site whose callee has a
  // rho frame pushes one entry through `__rho_trace_push` (the emitter
  // writes the pushes, not the IR — the IR `call`s keep their own names).
  // The helper comes in when the debug instrumentation is on AND at least
  // one kept body actually calls such a callee — a call-free debug module
  // (or one calling only runtime helpers and externs) carries neither the
  // pushes nor the body.
  if (traceEmit) {
    let anyKeptCall = false;
    const scanTraceCalls = (owner: IrFunc, instrs: IrInstr[]): boolean => {
      const stack: IrInstr[][] = [instrs];
      while (stack.length > 0) {
        for (const instr of stack.pop()!) {
          if (instr.k === "callIndirect") {
            // An indirect dispatch always targets a hoisted rho body.
            return true;
          }
          if (instr.k === "call") {
            // An inlined element-access site is not a call at run time, and
            // a runtime-helper or extern callee has no rho frame to pop the
            // entry — neither pushes.
            if (plans.get(owner)?.elementInline?.has(instr)) continue;
            const callee = allFuncs.get(instr.func);
            if (callee !== undefined && callee.extern === undefined) return true;
            continue;
          }
          if (instr.k === "if") stack.push(instr.else, instr.then);
          else if (instr.k === "while") stack.push(instr.body, instr.condInstrs);
          else if (instr.k === "blockScope") stack.push(instr.body);
        }
      }
      return false;
    };
    for (const fn of keptFuncs) {
      if (scanTraceCalls(fn, fn.body)) {
        anyKeptCall = true;
        break;
      }
    }
    if (anyKeptCall) {
      called.add("__rho_trace_push");
    }
  }
  // With the stack-budget check on, every function prologue's overflow path
  // calls `__rho_trap` directly (the emitter writes those calls, not the IR).
  if (stackEmit.on) {
    called.add("__rho_trap");
  } else {
    // Without the depth check the module may still hand-report: every plain
    // division's fault check, and — with the debug instrumentation on — every
    // overflow-checked `+`/`-`/`*`, calls `__rho_trap` from hand-emitted code
    // (no IR call exists for either), so their presence seeds the helper the
    // same way. A debug module keeps this scan meaningful too: overflowChecks
    // is on exactly when the stamp predicate can fire.
    const stack: IrInstr[][] = [];
    for (const fn of keptFuncs) {
      stack.push(fn.body);
    }
    let reports = false;
    while (stack.length > 0 && !reports) {
      for (const instr of stack.pop()!) {
        if (isPlainIntegerDivision(instr) || (overflowChecksEmit && isOverflowCheckedBinop(instr))) {
          reports = true;
          break;
        }
        if (instr.k === "if") stack.push(instr.else, instr.then);
        else if (instr.k === "while") stack.push(instr.body, instr.condInstrs);
        else if (instr.k === "blockScope") stack.push(instr.body);
      }
    }
    if (reports) {
      called.add("__rho_trap");
    }
  }
  // The panic hook's emit mark (the reach walk rooted `panicHookFire` when a
  // registration existed): the variant trap body, the fire path and the
  // export prologues' flag reset all read it. A module without a
  // registration emits the plain trap body, byte for byte.
  setHookEmit(panicHookSite);
  // The n-ary concat helpers allocate their result and consume their pieces,
  // both through fixed runtime calls.
  const concatArityWanted = new Map<string, InterpPieceKind[]>();
  for (const fn of keptFuncs) {
    collectConcatNShapes(fn.body, concatArityWanted);
  }
  if (concatArityWanted.size > 0) {
    called.add("rho_alloc");
    called.add("rho_drop");
  }
  // The rich boundary (strings and byte buffers crossing as heap pointers
  // with the length in the object header at +12 — see wasm/abiwrappers.ts):
  // an export or a REACHABLE extern whose signature carries a rich value
  // needs the host-side `rho_abi_alloc(len, kind)` allocator exported (and
  // `rho_drop` under its boundary name `rho_abi_free` for the release side).
  // For the exports every rich value is one wasm i32 — the object pointer —
  // so the export always IS the function itself: no adapters stand between
  // the host and the module. For the externs the same pointer law holds: a
  // rich parameter is a borrow of an object the module owns, and a rich
  // RESULT is a pointer the HOST allocated through `rho_abi_alloc` — which
  // is exactly why a rich extern forces the helpers out: the host has
  // nothing to allocate through without them. The helpers call the runtime
  // directly — hand-emitted bodies, not IR, so the walks above cannot see
  // them. Seeds pull `rho_alloc`/`rho_raw_alloc` in through RUNTIME_DEPS.
  let hasRichBoundary = false;
  let hasRichExternResult = false;
  let hasObjBoundary = false;
  let hasTableBoundary = false;
  const isComposite = (value: RhoAbiValueType): boolean =>
    value.kind === "struct" ||
    value.kind === "enum" ||
    value.kind === "option" ||
    value.kind === "result" ||
    value.kind === "tuple" ||
    // An extern handle materializes through the same shell allocator (item
    // 80): the host builds the [RC][ns][id] object with rho_abi_alloc_obj,
    // exactly like a host-built struct's shell. The handle face's kind
    // (code 21) is NOT here — its pointer forwards live; the dynamic too.
    value.kind === "extern-handle" ||
    value.kind === "dynamic";
  /** True when a value or anything inside it is a composite. An `array-ref`
   * PARAM's own shell is the plain word-slot array, but its composite
   * elements are objects the host BUILDS through `rho_abi_alloc_obj` — the
   * ABI section spells the element shape for exactly that walk, so a row
   * whose shell door is missing invites a build that cannot run (the async
   * entry's decomposition rows included: the section says the host builds
   * the tree the entry unboxes). The ANSWER side only reads, so the reach
   * arms the param scan alone. */
  const reachesComposite = (value: RhoAbiValueType): boolean => {
    if (isComposite(value)) return true;
    return value.kind === "array-ref" && reachesComposite(value.elem);
  };
  /** True when a value or anything it reaches carries a table kind (map/set). */
  const reachesTable = (value: RhoAbiValueType): boolean => {
    switch (value.kind) {
      case "map":
      case "set":
        return true;
      case "array-ref":
        return reachesTable(value.elem);
      case "tuple":
        return value.elems.some((e) => reachesTable(e.value));
      case "struct":
        return value.fields.some((f) => reachesTable(f.value));
      case "enum":
        return value.variants.some((v) => v.payloads.some((p) => reachesTable(p.value)));
      case "option":
        return reachesTable(value.inner);
      case "result":
        return reachesTable(value.ok) || reachesTable(value.err);
      default:
        return false;
    }
  };
  // An async entry's boundary answer is its DECLARED type (fn.asyncEntry —
  // the wasm answer is the frame pointer, and the future struct's own shape
  // never crosses the boundary); every other function reads its own retType.
  const boundaryResultOf = (fn: IrFunc): RhoAbiValueType | undefined => {
    const type = fn.asyncEntry ?? fn.retType;
    return type.kind === "prim" && type.name === "unit" ? undefined : boundaryAbiValue(type);
  };
  const richResultOf = (fn: IrFunc): boolean => {
    const value = boundaryResultOf(fn);
    return value !== undefined && value.kind !== "scalar";
  };
  for (const fn of keptFuncs) {
    if (fn.exported !== true || fn.name === "main") continue;
    if (
      fn.params.some((p) => {
        const value = boundaryAbiValue(p.type);
        return value !== undefined && value.kind !== "scalar";
      }) ||
      richResultOf(fn)
    ) {
      hasRichBoundary = true;
      break;
    }
  }
  // A composite value (struct/enum/Option/Result/tuple — rho_abi v1) crosses
  // as an object the host builds or reads, so its exports also carry the
  // shell allocator `rho_abi_alloc_obj` (the buffer kinds need only the plain
  // `rho_abi_alloc`). Scanned over every export, independent of the rich scan
  // above: the first rich export may be a plain string one while a later one
  // is composite. A table kind (map/set) anywhere in the closure pulls the
  // two table doors beside them — the fresh-table door and the insert door —
  // and with them the borrowed insert family the door dispatches to (the
  // door's runtime dispatch can meet any of the three variants, so the seed
  // pulls the family whole).
  let hasHandleBoundary = false;
  for (const fn of keptFuncs) {
    if (fn.exported !== true || fn.name === "main") continue;
    const value = boundaryResultOf(fn);
    const paramValues = fn.params.map((p) => boundaryAbiValue(p.type));
    // The answer side keeps the top-level arm only (the host reads a
    // returned tree, never builds one); the param side reaches through the
    // `array-ref` rows (the host builds the element objects).
    const values = [...paramValues, ...(value !== undefined ? [value] : [])];
    if (
      values.some((pv) => pv !== undefined && isComposite(pv)) ||
      paramValues.some((pv) => pv !== undefined && reachesComposite(pv))
    ) {
      hasObjBoundary = true;
    }
    if (values.some((pv) => pv !== undefined && reachesTable(pv))) {
      hasTableBoundary = true;
    }
    // The handle face: a method export whose receiver is the live
    // pointer, or any export whose signature spells the handle kind. The
    // face pulls `rho_release` in (the handle surface's one-release door)
    // beside the boundary free.
    if (fn.handleSelf === true) {
      hasHandleBoundary = true;
    }
  }
  // A handle face with no methods (the type carries no pub impl methods)
  // still crosses live instances: the host class's dispose() and its
  // finalizer drive the same release door.
  if (module.structs.some((t) => t.exportHandle === true)) {
    hasHandleBoundary = true;
  }
  // The async face's release door: the host's dropped-Promise path releases
  // the frame the dropped Promise stopped watching, through the same one-reference drop the
  // handle surface spells (`rho_release` — `rho_drop` under the boundary
  // name), so a frame the machine never completes still frees whole (the
  // buffered answer's field drop rides the frame's own).
  if (module.asyncExports !== undefined && module.asyncExports.length > 0) {
    hasHandleBoundary = true;
    called.add("rho_drop");
  }
  for (const fn of keptExterns) {
    for (const p of fn.params) {
      const value = boundaryAbiValue(p.type);
      if (value !== undefined && value.kind !== "scalar") {
        hasRichBoundary = true;
      }
      // A table kind on an IMPORT row needs no doors: the host-side wrapper
      // decodes the borrowed table through the shape records only (the
      // doors are the parameter BUILD path, an export-side need).
    }
    if (richResultOf(fn)) {
      hasRichBoundary = true;
      hasRichExternResult = true;
    }
    // An IMPORT row carrying an object shape (a composite, or a handle —
    // the [RC][ns][id] record) has the host BUILD the value on the
    // way in: the shell allocator exports beside the boundary, the same
    // law an export-side composite keeps (a throws extern's auto Result
    // result is itself a composite, and rides the same arm).
    const resultValue = fn.wasmRet === "none" ? undefined : boundaryAbiValue(fn.retType);
    if (
      fn.params.some((p) => {
        const v = boundaryAbiValue(p.type);
        return v !== undefined && isComposite(v);
      }) ||
      (resultValue !== undefined && isComposite(resultValue))
    ) {
      hasObjBoundary = true;
    }
  }
  if (hasRichBoundary) {
    called.add("rho_abi_alloc");
    // The free side is the runtime's own disposal walk, exported under its
    // boundary name — no second body to include.
    called.add("rho_drop");
  }
  if (hasObjBoundary) {
    // The composite kinds' shell allocator (see wasm/abiwrappers.ts); it
    // pulls `rho_alloc` in through RUNTIME_DEPS.
    called.add("rho_abi_alloc_obj");
  }
  let hasFnBoundary = false;
  for (const fn of keptExterns) {
    if (fn.params.some((p) => p.type.kind === "fn")) {
      hasFnBoundary = true;
      break;
    }
  }
  if (hasFnBoundary) {
    // The closures-out slice (see wasm/emit/boundaryfns.ts): the keep-alive
    // the crossing emits (`closureKeepAlive` lowers to
    // `__rho_closure_register`), the host's release door and the invoke
    // dispatch — the three specification exports the fn-kind signatures
    // ride. The rich scan above already pulled the alloc/free pair for the
    // invoke area's string parameters (the fn kind reads as a non-scalar
    // boundary value there).
    called.add("__rho_closure_register");
    called.add("rho_js_release");
    called.add("rho_invoke");
  }
  // The face runtimes seed whole when the face is on (each list's own header carries the law).
  if (opts?.component === true) for (const name of COMPONENT_RUNTIME_SEEDS) called.add(name);
  if ((module.handles?.length ?? 0) > 0) for (const name of HANDLE_RUNTIME_SEEDS) called.add(name);
  if (hasTableBoundary) {
    // The table doors (see wasm/abiwrappers.ts): the fresh-table door and
    // the insert door, plus the borrowed insert family the insert door's
    // dispatch can reach for any table shape the module builds (the whole
    // family, so the door's indices always resolve) and the trap reporter
    // the doors' tag guards go through.
    called.add("rho_abi_table_new");
    called.add("rho_abi_table_insert");
    called.add("rho_map_new");
    called.add("rho_map_new8");
    called.add("rho_map_set_b");
    called.add("rho_map_set8_b");
    called.add("rho_set_add_b");
    called.add("__rho_trap");
    // A host-built table released as a result goes through the boundary
    // free like every rich result.
    called.add("rho_drop");
  }
  if (hasRichExternResult) {
    // Every call site of a rich-result extern checks the returned pointer
    // for 0 (allocation failure — TRAP_KIND_EXTERN) and traps through
    // `__rho_trap`; the hand-emitted checks are not IR, so the helper is
    // seeded here. An uncalled rich extern keeps neither the helper nor the
    // import (keptExterns is the reachable set).
    called.add("__rho_trap");
  }
  // The `#[export]`-annotated types' own boundary needs: a type the host can
  // CONSTRUCT (the type table's shape records drive `rho_abi_alloc_obj`)
  // exports the shell allocator even when no export's signature carries a
  // composite, and a type carrying a rich member (a string or Bytes field)
  // exports the plain allocator too — the glue walks the shape's inner
  // allocations through the same pair every composite signature uses.
  const exportedTypes = [...module.structs, ...module.enums].filter((s) => {
    if (s.exported !== true) return false;
    // The compiler-provided Range def materializes on any checked range
    // value — a dead function's included — and is no user #[export]
    // annotation: a value struct cannot cross the host boundary (E0220).
    // Root its exported-type row and boundary helpers only while reachable
    // code still names the type, so a dead `.rev()` user retains none.
    if (s.kind === "struct" && s.provided === true) {
      return keptFuncs.some((fn) => funcMentionsStructDef(fn, s));
    }
    return true;
  });
  let hasAnnotatedTypeFree = false;
  if (exportedTypes.length > 0) {
    hasObjBoundary = true;
    called.add("rho_abi_alloc_obj");
    // The constructed object must be releasable: an annotated type always
    // exports the boundary free (the disposal walk under its boundary name)
    // — the class surface's `free()` is the host's release law, and a
    // scalar-only annotated type needs it exactly like a rich one.
    hasAnnotatedTypeFree = true;
    called.add("rho_drop");
    // A rich MEMBER (a string, Bytes or buffer-typed field/payload) needs the
    // plain allocator — the glue allocates each through `rho_abi_alloc`
    // before writing it into the shell object. A composite member needs only
    // the recursive `rho_abi_alloc_obj`, which the export above covers.
    const carriesRich = (t: StructDef | EnumDef): boolean => {
      const members = "fields" in t ? t.fields.map((f) => f.type) : t.variants.flatMap((v) => v.payloads);
      return members.some(
        (m) => m.kind === "bytes" || m.kind === "array" || (m.kind === "prim" && m.name === "string"),
      );
    };
    if (exportedTypes.some(carriesRich)) {
      hasRichBoundary = true;
      called.add("rho_abi_alloc");
      called.add("rho_drop");
    }
  }
  for (let grew = true; grew; ) {
    grew = false;
    for (const helper of [...wideDefs, ...borrowDefs, ...textHelpers, ...inlineEnumDefs]) {
      if (!called.has(helper.name)) continue;
      for (const name of helper.calls) {
        if (!called.has(name)) {
          called.add(name);
          grew = true;
        }
      }
    }
  }
  const usedWide = wideDefs.filter((helper) => called.has(helper.name));
  const usedBorrow = borrowDefs.filter((helper) => called.has(helper.name));
  const usedInlineEnum = inlineEnumDefs.filter((helper) => called.has(helper.name));
  const usedHelpers = textHelpers.filter((helper) => called.has(helper.name));
  // The group-array family (inline value-struct elements): the names the
  // lowering emitted, read off `called` after the family fixpoint. Their
  // dependencies are fixed runtime names only, pulled in here ahead of the
  // fixed inclusion so the family and its allocators travel together.
  const groupDefs = [...called]
    .filter((name) => parseGroupArrayHelper(name) !== undefined)
    .sort()
    .map((name) => buildGroupArrayHelper(name));
  for (const helper of groupDefs) {
    for (const dep of helper.calls) called.add(dep);
  }
  // The fixed-array access family (the runtime index over a memory-backed
  // receiver): the same inclusion law, read off `called` after the group
  // family's fixpoint. Its dependencies are fixed runtime names only.
  const fixDefs = [...called]
    .filter((name) => parseFixArrayHelper(name) !== undefined)
    .sort()
    .map((name) => buildFixArrayHelper(name));
  for (const helper of fixDefs) {
    for (const dep of helper.calls) called.add(dep);
  }
  // The unboxed heap-struct family (the struct-array lever): the same
  // inclusion law read off `called` after the fix families'. Its
  // dependencies are fixed runtime names only.
  const unboxedDefs = [...called]
    .filter((name) => parseUnboxedArrayHelper(name) !== undefined)
    .sort()
    .map((name) => buildUnboxedArrayHelper(name));
  for (const helper of unboxedDefs) {
    for (const dep of helper.calls) called.add(dep);
  }
  // A group-family member the width suffix spells as v128 puts 0xFD-prefixed
  // ops in a runtime body — the feature mark the signatures-and-bodies walk
  // below cannot see (it reads user functions and type signatures only).
  const helpersV128 =
    groupDefs.some((h) => h.params.includes(ValType.V128) || h.results.includes(ValType.V128)) ||
    fixDefs.some((h) => h.params.includes(ValType.V128) || h.results.includes(ValType.V128));
  // The optional-extern lookup's inclusion edges, before the fixed graph closes.
  if (called.has(OPTIONAL_EXTERN_HELPER)) {
    called.add("rho_str_eq_borrow");
    called.add("rho_drop");
  }

  // The fixed runtime's candidate bodies, keyed by the `FN_*` ordinal order of
  // `runtimeDefs`. Emitted twice for the included subset: once under the
  // provisional map below to discover the graph, once with the final indices.
  const fixedBodyEmitters = buildFixedBodyEmitters(module, funcIndices, types);
  if (fixedBodyEmitters.length !== runtimeDefs.length) {
    throw new Error("internal: fixed runtime body list and signature list disagree");
  }
  if (RUNTIME_DEPS.length !== runtimeDefs.length) {
    throw new Error("internal: fixed runtime dependency list and signature list disagree");
  }

  // Close `called` over the fixed runtime's call graph. The weak-disposal
  // edge out of `rho_drop` is the one module-dependent entry: the walk inside
  // the drop body references `rho_weak_drop` only when some type in the module
  // actually has a weak slot to dispose. In trap OOM mode the two allocators'
  // grow paths report through `__rho_trap`, which is then part of their
  // bodies' edge sets.
  const fixedDeps = RUNTIME_DEPS.map((deps, ord) => {
    const out = ord === FN_RHO_DROP && moduleHasWeakSlots(module) ? [...deps, FN_RHO_WEAK_DROP] : [...deps];
    // A gc build's death walk computes the class-end trailer through the
    // class ladder (the registry section's class-end law); the class index
    // for the free-list push is a standing edge, the class size joins only
    // here.
    if (gcEmit && ord === FN_RHO_DROP) out.push(FN_RHO_CLASS_SIZE);
    // The alloc-log build's table edges: `rho_alloc`'s tail files every
    // allocation, the disposal walk removes every death. (A release build
    // emits neither call and pulls neither helper.)
    if (allocLogEmit && ord === FN_RHO_ALLOC) out.push(FN_RHO_ALLOCLOG_PUT);
    if (allocLogEmit && ord === FN_RHO_DROP) out.push(FN_RHO_ALLOCLOG_REMOVE);
    // A build with both the log and the collector: the collector's own
    // disposal tombstones the leak-report entry too, so the table keeps
    // counting exactly what `__rho_live_objects` counts.
    if (allocLogEmit && ord === FN_RHO_GC_DISPOSE_ONE) out.push(FN_RHO_ALLOCLOG_REMOVE);
    // In trap OOM mode every body with a bump path (the shared
    // `BUMP_PATH_ORDS` list) reports through `__rho_trap`; hook mode reports
    // through the `rho.oom` import instead (see `wantsOom` below).
    if (oomEmit === "trap" && BUMP_PATH_ORDS.includes(ord)) {
      out.push(FN_RHO_TRAP);
    }
    return out;
  });
  for (let grew = true; grew; ) {
    grew = false;
    for (let ord = 0; ord < runtimeDefs.length; ord++) {
      if (!called.has(runtimeDefs[ord]![0])) continue;
      for (const dep of fixedDeps[ord]!) {
        const name = runtimeDefs[dep]![0];
        if (!called.has(name)) {
          called.add(name);
          grew = true;
        }
      }
    }
  }

  // The imports a module can have, decided only once `called` closes
  // over every inclusion edge: WASI `fd_write` for a program that writes
  // output, `fd_read` for one that reads input, `proc_exit` for the `_start`
  // wrapper a module with a `main` carries, and — hook OOM mode only — the
  // compiler's own `rho.oom` when allocation is reachable (trap mode, the
  // default, reports through the trap record and needs no import; a module
  // that cannot allocate imports nothing in either mode). After them, one
  // entry per REACHABLE extern declaration, in declaration order. Duplicates
  // never arise: the wasm field name is the extern's (module-qualified) name
  // and names are unique per program, so there is nothing to dedupe — two
  // externs of one host module are two imports under distinct field names.
  // All imports come first in the function index space, in this order.
  setHeapBase(heapStart);
  setPoolBaseEmit(poolBase);
  // fd_write comes with the print helpers, direct twins included: a module
  // that only prints integers never carries the string-printing twin but still
  // needs the import.
  const wantsWrite =
    called.has("rho_print") ||
    called.has("rho_print_i32") ||
    called.has("rho_print_byte") ||
    called.has("rho_print_u32") ||
    called.has("rho_print_i64") ||
    called.has("rho_print_u64") ||
    called.has("rho_print_char");
  const wantsRead = called.has("rho_read_line");
  // A library build has no `_start` wrapper, so a `main` defined in the
  // source is inert: no proc_exit import may ride on it. The component face
  // is the same shape one door over: the injection's run door replaces the
  // WASI-command face — main's wrapper and its proc_exit import stay off.
  const mainFunc = libraryBuild || opts?.component === true ? undefined : module.funcs.find((fn) => fn.name === "main");
  // proc_exit is only called by the `_start` wrapper of a status-returning
  // main (i32 or i64); a unit main's wrapper returns to the engine, so a
  // quiet unit-main program imports nothing at all.
  const wantsProcExit =
    mainFunc !== undefined && (mainFunc.wasmRet === "i32" || mainFunc.wasmRet === "i64");
  // In hook OOM mode the `rho.oom` import joins the module exactly when some
  // bump-path body is included (the shared `BUMP_PATH_ORDS` list — the same
  // set trap mode's fixed-graph closure covers with `__rho_trap`): every one
  // of those bodies calls the import from its refused-grow path, so an
  // inclusion without the import would leave the body calling a function
  // index the module never imported. A module with no bump path at all (no
  // allocator, no stack or table or region reservation) imports nothing.
  const wantsOom = oomEmit === "hook" && BUMP_PATH_ORDS.some((ord) => called.has(runtimeDefs[ord]![0]));
  // The import section's entries (the shapes live in threads.ts): the
  // fixed function imports, the externs, a threads build's shared memory last.
  const imports: WasmImport[] = [];
  /** The unwind build's tag-section type indexes, in tag-index order. */
  const tagTypes: number[] = [];
  /** The unwind wrapper's multi-value block types, per kept function. */
  let unwindBlockTypes: Map<IrFunc, number> | undefined = undefined;
  if (wantsOom) {
    setFnRhoOom(imports.length);
    // The hook receives the refused byte count and the allocation site — the
    // same two facts the trap-mode record carries — so the host's RhoOOM can
    // name the size and resolve the location. (A zero-arg host shim still
    // binds: wasm checks the section's type, JS ignores extra arguments.)
    imports.push({ module: "rho", name: "oom", typeIndex: types.intern([ValType.I32, ValType.I32], []) });
  } else {
    setFnRhoOom(-1);
  }
  if (wantsWrite) {
    setFnFdWrite(imports.length);
    imports.push({ module: "wasi_snapshot_preview1", name: "fd_write", typeIndex: types.intern([I, I, I, I], [I]) });
  } else {
    setFnFdWrite(-1);
  }
  if (wantsRead) {
    setFnFdRead(imports.length);
    imports.push({ module: "wasi_snapshot_preview1", name: "fd_read", typeIndex: types.intern([I, I, I, I], [I]) });
  } else {
    setFnFdRead(-1);
  }
  if (wantsProcExit) {
    setFnProcExit(imports.length);
    imports.push({ module: "wasi_snapshot_preview1", name: "proc_exit", typeIndex: types.intern([I], []) });
  } else {
    setFnProcExit(-1);
  }
  // Extern imports, one entry per REQUIRED extern (the signature from the
  // stub, the field name as declared), indices between the fixed imports
  // and the runtime helpers; the OPTIONAL externs' slot assignment rides
  // assembleExternImports (optionalextern.ts).
  const optionalExterns = assembleExternImports(
    keptExterns, imports, funcIndices, types,
    (params, results) => types.intern(params, results),
    () => imports.length,
  );

  // The async done imports, one per exported async fn (the asyncExports
  // rows the lowering recorded) — the assembly lives beside the registry's
  // own emitters (asyncrt.ts).
  pushAsyncDoneImports(imports, funcIndices, (params, results) => types.intern(params, results), module.asyncExports ?? []);

  // The unwind build's tags and boundary facts: the kept exit intrinsic's
  // import index is the exit landing's host handoff; the trap tag carries
  // the six record words, the exit tag the status word, and the trap
  // landing's multi-value blocktype interns beside them. Abort builds skip
  // the whole block — no tag section, no recorded tier.
  if (unwindEmit) {
    // The exit landing's host handoff by intrinsic mark: the compiler-owned
    // exit extern is the one declaration whose import the landing re-finds,
    // the ABI field pinned beside the mark.
    const exitImport = exitHandoffIndex(keptExterns, funcIndices);
    setFnProcExitHost(exitImport);
    // The tag section's entries, in index order: the trap tag (the six
    // record words), then — when the exit extern survived reachability —
    // the exit tag (the status word). A tag's signature's PARAMETERS name
    // what a `throw` carries; its results are empty by the proposal's law.
    const trapTagType = types.intern([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32], []);
    const exitTagType = exitImport >= 0 ? types.intern([ValType.I32], []) : -1;
    tagTypes.push(trapTagType);
    if (exitTagType >= 0) tagTypes.push(exitTagType);
    setTrapTagEmit(0);
    setExitTagEmit(exitImport >= 0 ? 1 : -1);
    // The trap landing's multi-value blocktype: `() -> (6 x i32)`.
    setTrapBlockTypeEmit(types.intern([], [ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  } else {
    setFnProcExitHost(-1);
    setTrapTagEmit(-1);
    setExitTagEmit(-1);
    setTrapBlockTypeEmit(-1);
  }
  // A called optional extern's guard traps through `__rho_trap`.
  if (optionalExterns.some((fn) => called.has(fn.name))) called.add("__rho_trap");
  // The handles' release import: one door, module `rho`, field
  // `js_release` — the drop walk's handle branch answers it with the host
  // table's id (the entry's module-side count decrements; at zero the host
  // drops its strong reference and a later GC can collect). An import and
  // an export may share a spelling: the export `rho_js_release` is the
  // closure registrations' release (host → module); this import is the
  // handle release (module → host). Both answer the live count.
  if ((module.handles?.length ?? 0) > 0) {
    funcIndices.set("rho.js_release", imports.length);
    imports.push({ module: "rho", name: "js_release", typeIndex: types.intern([I], [I]) });
  }
  // The dynamic-core shape's rho.core imports: one entry per importable
  // runtime helper the inclusion set reached, module name `rho.core`, field
  // = the registry name verbatim (the spec names — never shortened), in the
  // registry's own rank order (fixed defs, then the wide, borrowed,
  // inline-enum and text families — the same order the static shape defines
  // them in, so the two shapes' type sections intern in one order). The
  // module-shaped helpers are absent on purpose: they stay embedded (see
  // the registration below). The globals and the shared memory land after
  // the imported-FUNCTION count is fixed (they consume no function index).
  const coreFunctionIndex = new Map<string, number>();
  if (dynamicCore) {
    const coreImport = (name: string, params: number[], results: number[]): void => {
      imports.push({ module: RHO_CORE_MODULE, name, typeIndex: types.intern(params, results) });
      coreFunctionIndex.set(name, imports.length - 1);
    };
    runtimeDefs.forEach(([name, params, results], ord) => {
      if (called.has(name) && !isModuleShapedFixed(ord)) coreImport(name, params, results);
    });
    for (const helper of usedWide) coreImport(helper.name, helper.params, helper.results);
    for (const helper of usedBorrow) coreImport(helper.name, helper.params, helper.results);
    for (const helper of usedInlineEnum) coreImport(helper.name, helper.params, helper.results);
    for (const helper of usedHelpers) coreImport(helper.name, helper.params, helper.results);
  }
  // The imported-FUNCTION count fidx builds on: the threads build's
  // shared-memory import and the dynamic shape's memory/globals join the
  // section below but are no functions, so the count reads the array before
  // they are added (threads.ts).
  setImportedFuncs(imports.length);
  if (threadsOn) {
    imports.push(threadsMemoryImport(initialPages, maxPages!));
  }
  if (dynamicCore) {
    // The shared linear memory comes from the core instance (its own export,
    // re-exported here as this module's `memory`): one heap, one bump
    // pointer, the only way imported core bodies and this module's own
    // pointers ever name the same bytes. The import carries the minimum only
    // — the provider's memory defines no maximum, and the loader grows it
    // over this module's relocated static data before instantiating.
    imports.push({ module: RHO_CORE_MODULE, name: "memory", memImport: { initial: 1 } });
    // The four runtime globals, in their fixed index order, so this
    // module's global-index constants (GLOBAL_HEAP_PTR=0 .. GLOBAL_STACK_BYTES=3)
    // hold unchanged: the prologue's frame-budget cells, the staged trap
    // offsets and the disposal walk's live counter are the CORE instance's
    // own globals, shared by import exactly like the memory.
    for (const name of CORE_GLOBAL_NAMES) {
      imports.push({ module: RHO_CORE_MODULE, name, globalImport: { valueType: ValType.I32, mutable: true } });
    }
  }

  // Fixed runtime helpers: the included ones, densely ranked so the module
  // carries no dead entries. The dynamic shape splits the set: the
  // module-shaped ordinals stay DEFINED here (their bodies dispatch on this
  // module's own type tags and call its own drop hooks), everything else
  // resolves to the rho.core import the assembly above already created —
  // `rtMap` and `funcIndices` carry the import's absolute index, so every
  // body emitter and inlined call site resolves imports exactly like
  // defined functions. `rtMap` now holds the final indices either way.
  const usedFixed: number[] = [];
  // The def table is the map's size truth (the growth guard in state.ts —
  // an appended slice's ordinals must resolve without a re-count, and an
  // out-of-bounds typed-array write would silently drop them).
  ensureRtMap(runtimeDefs.length);
  runtimeDefs.forEach(([name], ord) => {
    if (called.has(name)) usedFixed.push(ord);
  });
  const definedFixed = dynamicCore ? usedFixed.filter((ord) => isModuleShapedFixed(ord)) : usedFixed;
  const importedFixed = new Set(usedFixed.filter((ord) => !definedFixed.includes(ord)));
  rtMap.fill(-1);
  definedFixed.forEach((ord, rank) => {
    rtMap[ord] = fidx(rank);
    const [name, params, results, hasRes] = runtimeDefs[ord]!;
    funcTypeIndices.push(types.intern(params, results));
    funcIndices.set(name, fidx(rank));
    if (hasRes) runtimeWithResult.add(name);
  });
  if (dynamicCore) {
    usedFixed.forEach((ord) => {
      if (!importedFixed.has(ord)) return;
      const [name, , , hasRes] = runtimeDefs[ord]!;
      const idx = coreFunctionIndex.get(name)!;
      rtMap[ord] = idx;
      funcIndices.set(name, idx);
      if (hasRes) runtimeWithResult.add(name);
    });
  }

  // Wide-slot variants the program needs: signatures first, so the snapshot
  // bodies below can resolve their sibling indices by name. The dynamic
  // shape imports every one of them (none is module-shaped): the index is
  // the rho.core import's own, the type interned at the import assembly.
  usedWide.forEach((helper, n) => {
    if (dynamicCore) {
      funcIndices.set(helper.name, coreFunctionIndex.get(helper.name)!);
    } else {
      funcTypeIndices.push(types.intern(helper.params, helper.results));
      funcIndices.set(helper.name, fidx(usedFixed.length + n));
    }
    if (helper.results.length > 0) runtimeWithResult.add(helper.name);
  });

  // Borrowed-receiver variants the program needs, registered right after the
  // wide ones (their bodies resolve only fixed-runtime and wide indices).
  usedBorrow.forEach((helper, n) => {
    if (dynamicCore) {
      funcIndices.set(helper.name, coreFunctionIndex.get(helper.name)!);
    } else {
      funcTypeIndices.push(types.intern(helper.params, helper.results));
      funcIndices.set(helper.name, fidx(usedFixed.length + usedWide.length + n));
    }
    if (helper.results.length > 0) runtimeWithResult.add(helper.name);
  });

  // The runtime bodies are GENERATED after the user function indices below
  // are assigned: the disposal walk inside `rho_drop` calls user drop hooks
  // (a struct's `impl Drop` method) by absolute index, and those indices
  // only exist once `keptFuncs` is numbered. Deferring the generation keeps
  // both orders the bytes depend on — the type section interns in its
  // original sequence (fixed, wide, borrowed, inline-enum lookup, text,
  // concat, then user), and the code section receives the runtime bodies
  // before the user bodies — so a module without drop hooks assembles to
  // the same bytes the direct generation produced.
  const runtimeBodyEmitters: (() => Uint8Array)[] = [];

  // Inline-enum lookup variants, registered right after the borrowed ones.
  // NOT in `runtimeWithResult`: they answer two (or three) wasm values, the
  // count the discarded-result drop path takes from the entry's results list
  // through `calleeResultSlots`.
  usedInlineEnum.forEach((helper, n) => {
    if (dynamicCore) {
      funcIndices.set(helper.name, coreFunctionIndex.get(helper.name)!);
    } else {
      funcTypeIndices.push(types.intern(helper.params, helper.results));
      funcIndices.set(helper.name, fidx(usedFixed.length + usedWide.length + usedBorrow.length + n));
    }
    runtimeInlineEnumResults.set(helper.name, helper.results.length);
  });

  // Fixed runtime helper bodies, in the included order, with `rtMap`
  // carrying the final dense indices. The dynamic shape generates none of the
  // imported helpers — only the module-shaped embedded ones land here.
  for (const ord of definedFixed) {
    runtimeBodyEmitters.push(fixedBodyEmitters[ord]!);
  }

  // Wide-slot variants, in registration order. Nothing in the dynamic shape
  // (every member rides its rho.core import).
  if (!dynamicCore) {
    usedWide.forEach((helper) => {
      runtimeBodyEmitters.push(() => helper.body((name) => funcIndices.get(name)!));
    });

    // Borrowed-receiver variants, in registration order.
    usedBorrow.forEach((helper) => {
      runtimeBodyEmitters.push(() => helper.body((name) => funcIndices.get(name)!));
    });

    // Inline-enum lookup bodies, in registration order — deferred with the
    // rest (the disposal walk's drop-hook indices must exist first), slotting
    // in exactly where the type section interned their signatures.
    usedInlineEnum.forEach((helper) => {
      runtimeBodyEmitters.push(() => helper.body((name) => funcIndices.get(name)!));
    });
  }

  // Text helpers the program uses. The dynamic shape imports each one: the
  // index is the import's, no body is generated.
  usedHelpers.forEach((helper, n) => {
    if (dynamicCore) {
      funcIndices.set(helper.name, coreFunctionIndex.get(helper.name)!);
      if (helper.results.length > 0) runtimeWithResult.add(helper.name);
      return;
    }
    funcTypeIndices.push(types.intern(helper.params, helper.results));
    funcIndices.set(helper.name, fidx(usedFixed.length + usedWide.length + usedBorrow.length + usedInlineEnum.length + n));
    if (helper.results.length > 0) runtimeWithResult.add(helper.name);
    runtimeBodyEmitters.push(() => helper.body((name) => funcIndices.get(name)!));
  });

  // N-ary concat: one body per piece count the module actually uses, each
  // taking the pieces on the operand stack (see emitRhoStrConcatNBody). They
  // come after the wide variants and the text helpers, in that order. The
  // arities were collected before the inclusion fixpoint (their helpers pull
  // fixed runtime calls into `called`). The rank base counts the DEFINED
  // runtime functions only — in the dynamic shape the wide/borrow/
  // inline-enum/text sets ride their rho.core imports, so only the embedded
  // fixed helpers precede these bodies.
  const concatNArities = new Map<string, number>();
  const sortedShapes = Array.from(concatArityWanted.keys()).sort();
  const concatNBase = dynamicCore
    ? definedFixed.length
    : usedFixed.length + usedWide.length + usedBorrow.length + usedInlineEnum.length + usedHelpers.length;
  sortedShapes.forEach((key, n) => {
    const kinds = concatArityWanted.get(key)!;
    funcTypeIndices.push(
      types.intern(kinds.map((kind) => (kind === "i64" || kind === "u64" ? J : I)), [I]),
    );
    funcIndices.set(`rho_str_concat_n/${key}`, fidx(concatNBase + n));
    runtimeWithResult.add(`rho_str_concat_n/${key}`);
    concatNArities.set(key, fidx(concatNBase + n));
    runtimeBodyEmitters.push(() => emitRhoStrConcatNBody(kinds));
  });

  // Group-array (inline value-struct) variants, registered after the concat
  // bodies. NOT in `runtimeWithResult`: the multi-result helpers answer one
  // wasm value per member, the count the discarded-result drop path takes
  // from the entry through `calleeResultSlots` (same law as the inline-enum
  // lookup flavors).
  const groupBase = concatNBase + sortedShapes.length;
  groupDefs.forEach((helper, n) => {
    funcTypeIndices.push(types.intern(helper.params, helper.results));
    funcIndices.set(helper.name, fidx(groupBase + n));
    runtimeGroupResults.set(helper.name, helper.results.length);
    runtimeBodyEmitters.push(() => helper.body((name) => funcIndices.get(name)!));
  });

  // Fixed-array access variants, registered after the group-array bodies and
  // under the same multi-result law: a get answers one wasm value per member.
  const fixBase = groupBase + groupDefs.length;
  fixDefs.forEach((helper: { name: string; params: number[]; results: number[]; calls: string[]; body: (indexOf: (name: string) => number) => Uint8Array; }, n: number) => {
    funcTypeIndices.push(types.intern(helper.params, helper.results));
    funcIndices.set(helper.name, fidx(fixBase + n));
    runtimeGroupResults.set(helper.name, helper.results.length);
    runtimeBodyEmitters.push(() => helper.body((name) => funcIndices.get(name)!));
  });

  // Unboxed heap-struct variants, registered after the fixed-array bodies
  // under the same single-result law (get/pop answer one i32 pointer).
  const unboxedBase = fixBase + fixDefs.length;
  unboxedDefs.forEach((helper, n) => {
    funcTypeIndices.push(types.intern(helper.params, helper.results));
    funcIndices.set(helper.name, fidx(unboxedBase + n));
    runtimeBodyEmitters.push(() => helper.body((name) => funcIndices.get(name)!));
  });

  // The optional-extern lookup (`__rho_extern_bound`): one per-module body
  // over the kept optional externs' interned literals and table slots.
  const optionalExternDefs = optionalExternHelperDef(called.has(OPTIONAL_EXTERN_HELPER));
  registerOptionalExternHelper(
    optionalExternDefs,
    optionalExterns,
    unboxedBase + unboxedDefs.length,
    types,
    funcTypeIndices,
    funcIndices,
    runtimeWithResult,
    runtimeBodyEmitters,
    fidx,
  );

  const runtimeCount = runtimeBodyEmitters.length;

  // User function indices and signatures. Defined functions come after every
  // lazily included runtime group: the included fixed helpers, the wide-slot
  // variants, the borrowed-receiver variants, the text helpers, then the
  // per-arity concat bodies. Only the reachable functions take indices; the
  // dropped ones leave the index space to the functions that remain. The
  // assignment runs BEFORE the runtime bodies generate (see above): the
  // drop hooks' absolute indices are what `rho_drop`'s walk names.
  const userFnBase = runtimeCount;
  keptFuncs.forEach((fn, idx) => {
    funcIndices.set(fn.name, fidx(userFnBase + idx));
    // The parameter ABI: value-struct parameters FLATTEN into their member
    // list (flattenWasmParams — field-declaration order, depth-first), the
    // same order FuncEmitter assigns the group's consecutive wasm locals and
    // call sites push the group's operands. Scalars map as before. The
    // result half is the same mirror (flattenWasmResults): a value-struct
    // result flattens to one wasm result per member — the multi-value ABI —
    // while every other type answers its single width (or none), so a heap
    // struct's signature stays single-result.
    const params = flattenWasmParams(fn.params.map((p) => p.type)).map((w) => valTypeByte(w));
    const results = flattenWasmResults(fn.retType).map((w) => valTypeByte(w));
    // A value-struct `mut self` method's writeback channel: the `self`
    // parameter's member widths append after the declared results — the
    // extra results every return path pushes and every call site's `dst2`
    // collects (the field-wise in-and-out the pointer-less receiver rides).
    if (fn.extraResult !== undefined) {
      const extra = fn.locals[fn.extraResult];
      const members = extra !== undefined ? groupTypeMembers(extra.type) : undefined;
      if (members !== undefined) {
        for (const m of members) results.push(valTypeByte(m.wasm));
      }
    }
    funcTypeIndices.push(types.intern(params, results));
    // The unwind build's wrapper block type: a cleanup-carrying
    // function's landing wrapper closes a block whose end hands the
    // function's own result stack to the function frame, so a multi-result
    // function (a value-struct return, a mut-self writeback) needs its
    // results interned as a blocktype — the same flattened list the
    // signature above uses, minus the parameters. Single-result and unit
    // functions use the valtype shorthand / void and need no entry.
    if (unwindEmit && results.length > 1) {
      const hasPad = fn.pad !== undefined;
      if (hasPad || fn.name === "main" || fn.exported === true) {
        let map = unwindBlockTypes;
        if (map === undefined) {
          map = new Map();
          unwindBlockTypes = map;
        }
        map.set(fn, types.intern([], results));
      }
    }
  });
  setUnwindBlockTypesEmit(unwindBlockTypes);

  // The drop hooks the runtime may call: `rho_drop`'s disposal walk names one
  // kept user function per Drop struct (guarded per struct — a hook whose
  // struct is only ever built in dead code was not kept and is not called).
  // These are the ONLY user-function targets a runtime body may name; the
  // validation below refuses every other.
  const dropHookTargets = new Set<number>();
  setDropHookIndices(new Map<number, number>());
  for (const s of module.structs) {
    if (s.dropFunc === undefined) continue;
    const idx = funcIndices.get(s.dropFunc);
    if (idx !== undefined) {
      dropHookTargets.add(idx);
      dropHookIndices.set(s.typeId, idx);
    }
  }

  // Generate the runtime bodies, in registration order (fixed, wide,
  // borrowed, text, concat), once every index they can name exists.
  // An unwind build wraps the host-reachable plumbing — `rho_drop` (the
  // boundary free, whose walk runs user Drop hooks), the boundary
  // allocators and the table doors, the collector and the whole-heap
  // reset — in the boundary pad: a trap inside one throws the tag, and a
  // pad at the host-called entry is what converts it back to the ordinary
  // trap (record from the caught payload, `unreachable`) instead of an
  // escaping uncaught exception. No hook fire and no state restore here —
  // these boundaries are not instance entries.
  /**
   * The exception-handling tier's mark: true once any kept
   * function emitted inside a try_table wrapper or any wrapped plumbing
   * body went out — the per-byte recording `recordedWasmFeatures` reads.
   */
  let usedEH = false;
  const runtimeNames: string[] = [
    ...definedFixed.map((ord) => runtimeDefs[ord]![0]),
    ...(dynamicCore ? [] : usedWide.map((h) => h.name)),
    ...(dynamicCore ? [] : usedBorrow.map((h) => h.name)),
    ...(dynamicCore ? [] : usedInlineEnum.map((h) => h.name)),
    ...(dynamicCore ? [] : usedHelpers.map((h) => h.name)),
    ...sortedShapes.map((key) => `rho_str_concat_n/${key}`),
    ...groupDefs.map((h) => h.name),
    ...optionalExternDefs.map((h) => h.name),
  ];
  // The wrapped plumbing exports and their shapes off the defs table: the
  // boundary's block A and handler region carry the body's result valtype
  // (a fixed runtime body ends with its result on the stack — see
  // wrapRuntimeBodyWithBoundary) and the landing's scratch base sits after
  // the body's parameters, so every wrapped name needs its defs row beside
  // it.
  const unwindWrapShapes = unwindEmit
    ? new Map(
        ["rho_drop", "rho_abi_alloc", "rho_abi_alloc_obj", "rho_abi_table_new", "rho_abi_table_insert", "rho_abi_reset", "rho_gc_collect"].map((name) => {
          const def = runtimeDefs.find(([def]) => def === name);
          return [name, { results: def?.[2] ?? [], params: def?.[1].length ?? 0 }] as const;
        }),
      )
    : undefined;
  for (let i = 0; i < runtimeBodyEmitters.length; i++) {
    const body = runtimeBodyEmitters[i]!();
    const shapes = unwindWrapShapes?.get(runtimeNames[i] ?? "");
    if (shapes !== undefined) usedEH = true;
    bodies.push(shapes !== undefined ? wrapRuntimeBodyWithBoundary(body, { trapTag: trapTagEmit, trapBlockType: trapBlockTypeEmit, results: shapes.results, params: shapes.params }) : body);
  }

  // Validation: every call in every included runtime body (fixed helpers,
  // wide/borrowed/text variants, concat bodies — exactly the bodies pushed so
  // far) must land inside the runtime's index span, on an import, or — from
  // the disposal walk — on a drop hook. Any other target past the span names
  // a user function the runtime has no business calling, so it means an
  // inclusion edge was missed and the module would be broken.
  // The panic hook's fire path: the variant trap body dispatches the rooted
  // rho function — an IR body, not a runtime helper — so its index joins the
  // exemption set beside the drop hooks (empty without a registration).
  const panicHookTargets = new Set<number>();
  if (hookEmit) {
    const fireIdx = funcIndices.get(hookFireName);
    if (fireIdx === undefined) {
      throw new Error("internal: the panic hook's fire path was rooted but never indexed");
    }
    panicHookTargets.add(fireIdx);
  }
  for (let i = 0; i < runtimeCount; i++) {
    for (const target of scanBodyCalls(bodies[i]!)) {
      const ord = target - importedFuncs;
      if (ord >= runtimeCount && !dropHookTargets.has(target) && !panicHookTargets.has(target)) {
        throw new Error(
          `internal: runtime helper '${runtimeNames[i]}' calls '${ord >= 0 && ord < runtimeDefs.length ? runtimeDefs[ord]![0] : `#${target}`}', which is not included`,
        );
      }
    }
  }

  // The run-report's allocation attribution (`EmitOptions.counters`): the
  // absolute function indices of the runtime helpers whose bodies can reach
  // an allocation primitive (rho_alloc / rho_raw_alloc). Computed from the
  // included bodies themselves — the same mechanical scan the validation
  // above runs — so the set cannot drift from the bytes: a helper that
  // gains an allocating call joins the set on the next emission. A user
  // function's `call` to one of these bumps its alloc counter at the call
  // site; an object construction (allocStruct & co.) bumps its own.
  const allocatingHelpers = new Set<number>();
  if (countersOn) {
    const posAllocates = new Array<boolean>(runtimeCount).fill(false);
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < runtimeCount; i++) {
        if (posAllocates[i]) continue;
        const abs = importedFuncs + i;
        // rt() would throw on an excluded helper — a module that cannot
        // allocate includes neither primitive — so the map is read raw (an
        // excluded ordinal reads -1 and matches no absolute index).
        if (abs === rtMap[FN_RHO_ALLOC] || abs === rtMap[FN_RHO_RAW_ALLOC]) {
          posAllocates[i] = true;
          changed = true;
          continue;
        }
        for (const target of scanBodyCalls(bodies[i]!)) {
          const p = target - importedFuncs;
          if (p >= 0 && p < runtimeCount && posAllocates[p]) {
            posAllocates[i] = true;
            changed = true;
            break;
          }
        }
      }
    }
    for (let i = 0; i < runtimeCount; i++) {
      if (posAllocates[i]) allocatingHelpers.add(importedFuncs + i);
    }
  }

  // User function indices and signatures were assigned above, before the
  // runtime bodies generated (the disposal walk's drop-hook calls name them);
  // `userFnBase` and the keptFuncs numbering live there.
  // The `_start` WASI-command wrapper, the last defined function when the
  // module has a main (the checker guarantees no parameters and an i32, i64
  // or unit return). It is never called from IR, so registering it in
  // `funcIndices` only names it in the `name` section (and keeps a profile
  // stack from showing `wasm-function[N]` for that frame).
  const startOrd = userFnBase + keptFuncs.length;
  if (mainFunc !== undefined) {
    funcTypeIndices.push(types.intern([], []));
    funcIndices.set("_start", fidx(startOrd));
  }
  // The core provider's identity export (`__rho_core_version() -> i64`),
  // the last defined function: a constant body (the toolchain's version
  // pair packed major-high/minor-low — see dynamiccore.ts's identity law),
  // no calls, no locals. The dynamic module never imports it (its LOADER
  // calls it on the core instance before instantiating), so it rides the
  // provider's export surface alone.
  const coreVersion = coreVersionPair();
  let coreVersionOrd = -1;
  let coreRegistryOrd = -1;
  if (coreProvider) {
    coreVersionOrd = startOrd + (mainFunc !== undefined ? 1 : 0);
    funcTypeIndices.push(types.intern([], [ValType.I64]));
    funcIndices.set(CORE_VERSION_EXPORT, fidx(coreVersionOrd));
    // The type registry's intern (`__rho_core_register_type(hash: i64) -> i32`),
    // beside the identity export: the linked program's loader walks every
    // linked module's registry rows against this one function, and the
    // structural content hash decides identity (chapters 4 and 6). The body
    // below runs before any rho code of the chain — the loader calls it
    // during the link — so its linear scan over the entries never meets a
    // concurrent writer.
    coreRegistryOrd = coreVersionOrd + 1;
    funcTypeIndices.push(types.intern([ValType.I64], [ValType.I32]));
    funcIndices.set(CORE_REGISTRY_EXPORT, fidx(coreRegistryOrd));
  }

  // Intern every call_indirect signature BEFORE the type section payload is
  // serialized (interning is memoized, so the later lookups during body
  // emission return the same indices).
  for (const fn of keptFuncs) {
    collectIndirectSigs(fn.body, types);
  }

  // Type section
  const typePayload = new ByteWriter();
  typePayload.u32(types.sigs.length);
  for (const sig of types.sigs) {
    typePayload.byte(0x60);
    typePayload.u32(sig.params.length).raw(sig.params);
    typePayload.u32(sig.results.length).raw(sig.results);
  }

  // Import section: module name, field name, kind byte, kind payload.
  const importPayload = new ByteWriter();
  importPayload.u32(imports.length);
  for (const imp of imports) {
    writeWasmImport(importPayload, imp);
  }

  // Function section: one type index per defined function (imports excluded)
  const funcPayload = new ByteWriter();
  funcPayload.u32(funcTypeIndices.length);
  for (const ti of funcTypeIndices) {
    funcPayload.u32(ti);
  }

  // Table section: the funcref table backing function values (one entry per
  // hoisted closure body / fn-reference thunk), present only when needed.
  // Compacted: slots whose creating code was dropped left with it. A gc
  // build appends the kept Drop hooks: the shape records' hook words hold
  // TABLE SLOTS (the record-driven `call_indirect` needs the function in the
  // table), patched into the shape words before the data segment assembles.
  const table: string[] = keptTable ?? rawTable;
  if (table.length === 0 && keptIndirect > 0 && keptFuncs.length > 0) {
    // A kept `call_indirect` with no surviving funcref slot: the dispatch is
    // dynamically unreachable (see the walk above the compaction — an async
    // resolve whose registry can only answer 0), and table 0 exists for the
    // instruction's validation alone. Any kept function fills slot 0; the
    // dispatch never names it.
    table.push(keptFuncs[0]!.name);
  }
  if (gcEmit && gcShapeInfo !== undefined) {
    // Slot 0 is reserved: a record's hook word of 0 spells "no hook", so no
    // hook may live there. The filler (any kept function — the dispatch
    // never calls it) occupies the slot whenever the rest of the module
    // created no table of its own, and every hook lands at slot 1 up.
    if (table.length === 0) {
      table.push("__rho_live_objects");
    }
    for (const patch of gcShapeInfo.hookPatches) {
      const hookFn = module.structs.find((s) => s.typeId === patch.typeId)?.dropFunc;
      if (hookFn === undefined) continue;
      const idx = funcIndices.get(hookFn);
      if (idx === undefined) continue; // the hook's struct is only built in dead code
      table.push(hookFn);
      gcShapeInfo.words[patch.wordIndex] = table.length - 1;
    }
  }
  // rho_invoke's dispatch reads table 0. A module whose surface carries no
  // fn value creates no slots of its own — the CORE PROVIDER is exactly
  // that shape — so the filler keeps the dispatch body valid: a dispatch
  // into an empty table traps, the same filler law the gc hooks keep.
  if (called.has("rho_invoke") && table.length === 0) {
    table.push("__rho_live_objects");
  }
  // The table + element sections' payloads: the closures'/vtables' own
  // funcref table as table 0, the OPTIONAL externs' dispatch table as
  // table 1 (see buildTablePayloads — the two never mix).
  const optionalExternCount = optionalExterns.length;
  const { tablePayload, elemPayload } = buildTablePayloads(table, optionalExternCount, funcIndices);

  // Memory section: 1 linear memory, initial pages from the build options —
  // the requested count, or the auto-fitted count when the option was omitted
  // (see the resolution at the top of emitWasm). A maximum — given
  // explicitly, or pinned by fixed-size mode — rides the limits flags, so
  // `memory.grow` refuses past it and the allocator's OOM path fires.
  // A threads build defines NO memory: the shared memory arrives as an
  // import (see the import assembly above), so the section is omitted and
  // the exported "memory" is the imported one. The dynamic-core shape
  // imports it the same way (from `rho.core` — the core instance's own
  // export).
  const memPayload = new ByteWriter();
  if (!threadsOn && !dynamicCore) {
    memPayload.u32(1);
    if (maxPages !== undefined) {
      memPayload.byte(0x01).u32(initialPages).u32(maxPages);
    } else {
      memPayload.byte(0x00).u32(initialPages);
    }
  }

  // Global section: the runtime globals' payload (runtimeglobals.ts carries
  // the law). The dynamic-core shape defines none of them — the four
  // globals are the core instance's, imported in their fixed index order
  // (see the import assembly) — so this module's global index space is
  // exactly the imports 0..3 and the section is omitted.
  const gcGlobalCount = gcEmit ? (gcCollectEmit ? 4 : 1) : 0;
  const globalPayloadBytes = buildGlobalSectionPayload({
    dynamicCore,
    stackOn: stackEmit.on,
    gcGlobalCount,
    heapStart,
  });

  // Export section: every entry, assembled in exportsurface.ts — memory,
  // __rho_live_objects (always included, see the seeding of `called`), the
  // boundary allocators, the core provider's surface, main and its
  // `_start` command wrapper (when main is defined), and every `pub fn`
  // export under its own name. Each entry carries the boundary signature
  // the `rho_abi` section records; a library build — no main — exports
  // only its `pub fns` here, with no `_start` and no WASI imports anywhere
  // in the module. A rich export points at its adapter function, not at
  // the wrapped body.
  const exports = buildExportSurface({
    funcIndices,
    ...(opts?.component === true ? { componentArms: true } : {}),
    ...(opts?.component === true ? { componentFace: true } : {}),
    hasRichBoundary,
    hasAnnotatedTypeFree,
    hasObjBoundary,
    hasTableBoundary,
    hasFnBoundary,
    hasHandleBoundary,
    gcCollectEmit,
    heapReset: opts?.heapReset === true,
    coreProvider,
    libraryBuild,
    usedFixed,
    runtimeDefs,
    usedWide,
    usedBorrow,
    usedInlineEnum,
    usedHelpers,
    allFuncs,
    keptFuncs,
    startIdx: fidx(startOrd),
    optionalExternCount: optionalExterns.length,
  });
  const exportPayloadBytes = serializeExportSection(exports);

  // Code section: runtime helpers + user functions (+ the `_start` wrapper).
  // Every export entry's prologue clears the trap record (main and every
  // `pub fn` export — the instance-entry set), so every entry into the
  // program — direct `main` export, the `_start` wrapper, a pub export —
  // starts with nothing pending.
  // With the stack-budget check on, each user body is measured after emission:
  // the globals every body may read are all i32 (g_heap_ptr, g_live_objects,
  // g_trap_offset — and g_stack when the check is on), so the scan's push
  // weights need the count, not a lookup table.
  const stackEmitGlobalTypes = stackEmit.on
    ? [ValType.I32, ValType.I32, ValType.I32, ValType.I32]
    : [ValType.I32, ValType.I32, ValType.I32];
  // The module's v128 usage, from the three places it can appear: a type
  // signature (a v128 parameter or result), the kept function bodies
  // (v128 local slots and 0xFD-prefixed opcodes — FuncEmitter records both),
  // and the included group-family runtime helpers whose member widths spell
  // v128 (`helpersV128`, read off the helper names above). A dead SIMD
  // function the tree-shaking dropped records nothing.
  let usedV128 = helpersV128 || types.sigs.some((s) => s.params.includes(ValType.V128) || s.results.includes(ValType.V128));
  // The tail-call tier's mark: true once any kept function emitted a
  // return_call (the per-site detection the `rho_abi` section records —
  // features.ts's used-tier law).
  let usedTailCall = false;
  // scanBodyMaxStack walks the bytes for the peak operand-stack depth, the
  // frame size folds that with the frame slots and the fixed overhead, and the
  // prologue/epilogue placeholders are patched in place. The runtime helpers
  // carry no check of their own (they are leaf calls — the budget counts the
  // user frames).
  // The source map's per-body sites, keyed by function: each emitter
  // collected its own body-relative marks while emitting (statement
  // boundaries, span-carrying instructions, the entry, the hand-emitted
  // trap calls); the map section turns them into module byte offsets once
  // the code section's layout is known. Empty on every non-source-map
  // build — nothing records into a body's list.
  const smEmitterSites = new Map<IrFunc, { at: number; src: number }[]>();
  keptFuncs.forEach((fn, ordinal) => {
    // The link build's segment-reference hook: this function's pool
    // addresses collect into its own set, riding the IrFunc as `segRefs`
    // for the link record's per-function segment lists. Resolved against
    // the same segment list the data section serializes. On every build the
    // hook is the emission-side net over the pruning walks: a baked static
    // address must land inside an emitted segment — a mention kind the IR
    // walk missed would otherwise bake a pointer into bytes the section
    // never carries, and that fails loudly here instead of shipping a
    // broken module.
    const fnSegRefs = new Set<number>();
    setSegRefEmit((addr) => {
      for (let i = 0; i < segmentExtents.length; i++) {
        const seg = segmentExtents[i]!;
        if (addr >= seg.addr && addr < seg.addr + seg.bytes.length) {
          if (libraryBuild) fnSegRefs.add(i);
          return;
        }
      }
      throw new Error(
        `internal: function '${fn.name}' references static data at ${addr} that no emitted segment carries — a mention kind the pruning walk missed`,
      );
    });
    const emitter = new FuncEmitterFull(
      fn,
      funcIndices,
      types,
      plans.get(fn)!,
      // Every export entry's prologue clears any pending trap record —
      // `main` and every `pub fn` export, the instance-entry set: a clean
      // call after a trap clears the record at its door, so the host reads
      // the pair (trapState / rho_trap) after the trap and before the
      // recovery entry, and no stale record survives into a clean call. The
      // boundary plumbing is not in the set. The trap law's entry recording
      // follows the same set. A run shape that calls each entry exactly
      // once and never re-enters after a trap — the CLI's worker pool —
      // compiles the reset out (`trapRecordReset: false`, EmitOptions): the
      // record's cells are global across the pool's shared memory, and a
      // sibling instance's entry-start clear landing inside a trapped
      // instance's fill-to-read window erases the record before its own
      // host reads it. The fill sites are unchanged.
      (fn.name === "main" || fn.exported === true) && opts?.trapRecordReset !== false,
      countersOn ? { base: counterBase, ordinal, allocating: allocatingHelpers } : undefined,
      // The trap law's entry recording: `main` and every `pub fn` export —
      // the same instance-entry set the stack-budget and trace resets
      // follow — store g_live_objects into TRAP_ENTRY_LIVE in their
      // prologues, so `__rho_trap_leaked()` answers the trapped call's
      // surviving allocations.
      fn.name === "main" || fn.exported === true,
    );
    emitter.allFuncs = allFuncs;
    emitter.runtimeWithResult = runtimeWithResult;
    emitter.concatNArities = concatNArities;
    emitter.slotRemap = slotRemap;
    const body = emitter.emit();
    if (smSpec !== undefined && emitter.mapSites.length > 0) {
      smEmitterSites.set(fn, emitter.mapSites);
    }
    setSegRefEmit(undefined);
    if (libraryBuild && fnSegRefs.size > 0) fn.segRefs = [...fnSegRefs].sort((a, b) => a - b);
    if (emitter.usesV128) usedV128 = true;
    if (emitter.usesReturnCall) usedTailCall = true;
    if (emitter.usesTryTable) usedEH = true;
    if (stackEmit.on) {
      const params = flattenWasmParams(fn.params.map((p) => p.type)).map((w) => valTypeByte(w));
      const results = fn.wasmRet === "none" ? [] : [valTypeByte(fn.wasmRet)];
      const sigOfFuncIndex = (target: number): WasmFuncSig => {
        // Imported functions sit at the list's front (the memory import
        // joins last, threads.ts), so `target < importedFuncs` names one.
        const typeIndex =
          target < importedFuncs ? (imports[target] as { typeIndex: number }).typeIndex : funcTypeIndices[target - importedFuncs]!;
        return types.sigs[typeIndex]!;
      };
      const peakUnits = (() => {
        try {
          return scanBodyMaxStack(
            body,
            params,
            emitter.localTypes,
            stackEmitGlobalTypes,
            results,
            sigOfFuncIndex,
            (typeIndex: number) => types.sigs[typeIndex]!,
          );
        } catch (err) {
          throw new Error(`internal: stack-depth scan failed for function '${fn.name}': ${String(err instanceof Error ? err.message : err)}`);
        }
      })();
      // The debug build's shadow entry rides the charge: TRACE_ENTRY_BYTES
      // per frame, so a depth the budget admits has exactly the memory its
      // shadow stack needs for it — the two features compose (and the
      // measured frames-that-fit law keeps holding, a debug frame being a
      // fixed number of bytes deeper than the release frame of the same
      // function).
      const frameBytes =
        FRAME_FIXED_OVERHEAD_BYTES + 8 * (emitter.frameSlotUnits + peakUnits) + (traceEmit ? TRACE_ENTRY_BYTES : 0);
      if (!Number.isSafeInteger(frameBytes) || frameBytes > 0x7fffffff) {
        throw new Error(`internal: function '${fn.name}' measured a frame of ${frameBytes} bytes, past the s32 range`);
      }
      emitter.patchFrameBytes(frameBytes);
    }
    bodies.push(body);
  });
  let startBody: Uint8Array | undefined;
  if (mainFunc !== undefined) {
    startBody = emitStartBody(funcIndices.get("main")!, mainFunc.wasmRet);
    bodies.push(startBody);
  }
  if (coreProvider) {
    // The identity export's constant body: the empty locals vector, then
    // `i64.const <packed>` — the version pair packed major-high/minor-low,
    // read back as an unsigned i64 bigint by the loader's
    // `__rho_core_version()` call and split the same way.
    const versionBytes = new ByteWriter();
    versionBytes.raw(encodeLocals([]));
    versionBytes
      .byte(OP_I64_CONST)
      .s64(BigInt.asIntN(64, packedCoreVersion(coreVersion.major, coreVersion.minor)))
      .byte(OP_END);
    bodies.push(versionBytes.bytes);
    // The registry intern's body (`__rho_core_register_type(hash: i64) ->
    // i32`): the repo's slot-hash/probe law over the provider reserve's
    // entry area. The key IS the structural content hash — nothing left to
    // hash — so the start slot is its two halves folded with one xor under
    // the power-of-two slot mask; the slot count equals
    // CORE_REGISTRY_MAX_ENTRIES (one entry per slot, the documented
    // capacity), and the probe steps one slot forward with a wrap. An
    // entry's id word is the occupancy mark — ids mint from
    // CORE_TYPE_ID_BASE = 16 and engine-zeroed memory reads 0 — and the
    // registry is append-only, so no tombstone ever forms. The probe law at
    // this loop: the slot and the step count advance BEFORE every branch
    // back to the loop head, so the head never re-tests one slot; the head
    // then refuses once SLOTS steps have joined — every slot tested exactly
    // once, meaning a full region met a key it does not hold, the
    // documented wall, and the 0 the loader's refusal names rides the outer
    // block — while any slot the region holds still answers its id there,
    // at the wall included. Ids
    // mint from the count, never from a slot, so the first-registration
    // order is untouched by the lookup's cost. Locals: 1 the probe slot,
    // 2 the count, 3 the entry's base address, 4 the probe steps taken.
    const registryBytes = new ByteWriter();
    registryBytes.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
    const w = registryBytes;
    // count = *COUNT_ADDR
    w.byte(OP_I32_CONST).s32(CORE_REGISTRY_COUNT_ADDR).byte(OP_I32_LOAD).u32(2).u32(0);
    w.byte(OP_LOCAL_SET).u32(2);
    // slot = (low ^ high) & (SLOTS - 1) — the fold carries both halves of
    // the u64 into the mask (locals zero at entry: steps starts at 0)
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_WRAP_I64);
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_I64_CONST).s64(32n).byte(OP_I64_SHR_U).byte(OP_I32_WRAP_I64);
    w.byte(OP_I32_XOR);
    w.byte(OP_I32_CONST).s32(CORE_REGISTRY_MAX_ENTRIES - 1).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(1);
    // outer block answers i32 (the refusal's 0 rides it); the inner block's
    // exit is the insert path at the walked slot
    w.byte(OP_BLOCK).byte(ValType.I32);
    w.byte(OP_BLOCK).byte(BLOCK_VOID);
    w.byte(OP_LOOP).byte(BLOCK_VOID);
    // SLOTS steps taken -> every slot tested once, no match, no empty:
    // the walk is done and the region was full (br 2 carries the 0)
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(CORE_REGISTRY_MAX_ENTRIES).byte(OP_I32_GE_U);
    w.byte(OP_BR_IF).u32(2);
    // base = ENTRIES + slot * ENTRY_BYTES
    w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(CORE_REGISTRY_ENTRY_BYTES).byte(OP_I32_MUL);
    w.byte(OP_I32_CONST).s32(CORE_REGISTRY_ENTRIES_ADDR).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(3);
    // the id word reads 0 -> empty slot: the key is absent, the walk won
    // this slot (br 1 lands on the insert path with base addressing it)
    w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_LOAD).u32(2).u32(8).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
    // the slot and the step count join BEFORE the branches back — the loop
    // head re-derives base from the advanced slot, so no slot is re-tested
    w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
    w.byte(OP_I32_CONST).s32(CORE_REGISTRY_MAX_ENTRIES - 1).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(1);
    w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(4);
    // low word mismatch -> loop head (the advanced slot)
    w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_LOAD).u32(2).u32(0);
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_WRAP_I64);
    w.byte(OP_I32_NE).byte(OP_BR_IF).u32(0);
    // high word mismatch -> loop head
    w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_LOAD).u32(2).u32(4);
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_I64_CONST).s64(32n).byte(OP_I64_SHR_U).byte(OP_I32_WRAP_I64);
    w.byte(OP_I32_NE).byte(OP_BR_IF).u32(0);
    // hit: the entry's canonical id is the answer
    w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_LOAD).u32(2).u32(8).byte(OP_RETURN);
    w.byte(OP_END); // loop
    w.byte(OP_END); // inner block
    // insert at the walked slot: hash low word, hash high word, the minted
    // id CORE_TYPE_ID_BASE + count; the answer stays on the stack for the
    // outer block's end
    w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_WRAP_I64).byte(OP_I32_STORE).u32(2).u32(0);
    w.byte(OP_LOCAL_GET).u32(3);
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_I64_CONST).s64(32n).byte(OP_I64_SHR_U).byte(OP_I32_WRAP_I64);
    w.byte(OP_I32_STORE).u32(2).u32(4);
    w.byte(OP_LOCAL_GET).u32(3);
    w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(CORE_TYPE_ID_BASE).byte(OP_I32_ADD);
    w.byte(OP_I32_STORE).u32(2).u32(8);
    // *COUNT_ADDR = count + 1
    w.byte(OP_I32_CONST).s32(CORE_REGISTRY_COUNT_ADDR);
    w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
    w.byte(OP_I32_STORE).u32(2).u32(0);
    // the minted id answers through the outer block's end
    w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(CORE_TYPE_ID_BASE).byte(OP_I32_ADD);
    w.byte(OP_END); // outer block
    // the function answers whatever the outer block left (the id, or the
    // refusal's 0)
    w.byte(OP_END);
    bodies.push(registryBytes.bytes);
  }
  const codePayload = new ByteWriter();
  codePayload.u32(bodies.length);
  for (const body of bodies) {
    codePayload.u32(body.length).raw(body);
  }

  // The build report (`EmitOptions.onReport`): one entry per code-section
  // body, in section order, with the user functions' keep chains. The
  // per-function weight is the encoded entry — LEB size prefix plus body —
  // so the entries plus the one count prefix sum to the payload exactly.
  // Measurement only: nothing here feeds back into the bytes.
  const codeSectionBytes = 1 + u32LebLength(codePayload.bytes.length) + codePayload.bytes.length;
  const reportFunctions: ReportFunction[] = [];
  for (let i = 0; i < runtimeCount; i++) {
    reportFunctions.push({
      kind: "runtime",
      name: runtimeNames[i]!,
      bodyBytes: u32LebLength(bodies[i]!.length) + bodies[i]!.length,
    });
  }
  keptFuncs.forEach((fn, i) => {
    const body = bodies[runtimeCount + i]!;
    reportFunctions.push({
      kind: "user",
      name: fn.name,
      bodyBytes: u32LebLength(body.length) + body.length,
      keptChain: keepChainOf(fn.name),
      ...(fn.declSpan !== undefined ? { declOffset: fn.declSpan.start } : {}),
    });
  });
  if (mainFunc !== undefined) {
    const start = startBody!;
    reportFunctions.push({
      kind: "start",
      name: "_start",
      bodyBytes: u32LebLength(start.length) + start.length,
    });
  }

  // Assemble module. Sections sit in the order the specification requires.
  const out = new ByteWriter();
  out.raw(WASM_MAGIC).raw(WASM_VERSION);
  // Every code-section body's start as a MODULE byte offset, filled in
  // below the section writes (the source map's generated columns).
  let smBodyStarts: number[] = [];
  out.section(SectionId.Type, typePayload.bytes);
  if (imports.length > 0) {
    out.section(SectionId.Import, importPayload.bytes);
  }
  out.section(SectionId.Function, funcPayload.bytes);
  if (tablePayload !== undefined) {
    // The table section stands alone when only the OPTIONAL externs'
    // dispatch table exists (an empty table 0 declared so table 1's index
    // is valid, no element segment to fill anything).
    out.section(SectionId.Table, tablePayload.bytes);
  }
  if (!threadsOn && !dynamicCore) {
    out.section(SectionId.Memory, memPayload.bytes);
  }
  if (unwindEmit && tagTypes.length > 0) {
    // The tag section: one entry per tag, attribute byte 0x00
    // then the signature type index. The section sits between memory and
    // global in the specification's order; an abort build writes none.
    const payload = new ByteWriter();
    payload.u32(tagTypes.length);
    for (const typeIdx of tagTypes) {
      payload.byte(0x00).u32(typeIdx);
    }
    out.section(SectionId.Tag, payload.bytes);
  }
  if (!dynamicCore) {
    out.section(SectionId.Global, globalPayloadBytes);
  }
  out.section(SectionId.Export, exportPayloadBytes);
  if (elemPayload !== undefined) {
    out.section(SectionId.Elem, elemPayload.bytes);
  }
  {
    // The code section's layout facts, for the source map's generated
    // columns: the section's payload begins after the id byte and the size
    // prefix, and body i begins after the bodies' count prefix and the
    // (LEB size prefix + bytes) of every body before it. A source-map build
    // adds each kept user body's start to its body-relative sites below.
    const payloadStart = out.length + 1 + u32LebLength(codePayload.bytes.length);
    smBodyStarts = [];
    let cursor = payloadStart + u32LebLength(bodies.length);
    for (const body of bodies) {
      smBodyStarts.push(cursor);
      cursor += u32LebLength(body.length) + body.length;
    }
  }
  out.section(SectionId.Code, codePayload.bytes);

  // Data section: the segments assemble in datasection.ts (the pool, the
  // trap-name region, the gc shape table, the static-closures pool) — a
  // FRESH build at assembly, so the gc hook words the numbering patched
  // ride the serialized bytes (the extents above only fixed the addresses
  // the link build's hook resolved against; the ASCII marking is
  // idempotent, so the rebuild produces the same segment order).
  const dataSegments = buildDataSegments({
    ...(stringPoolPlan !== undefined ? { stringPoolSegments: stringPoolPlan.segments } : {}),
    ...(sourcePath !== undefined ? { sourcePath } : {}),
    skipSourceName: coreProvider,
    ...(gcShapeInfo !== undefined ? { gcShapeWords: gcShapeInfo.words } : {}),
    gcShapesBase,
    ...(closurePoolBytes !== undefined ? { closurePoolBytes } : {}),
    closurePoolBase,
    constPoolSegments: constPoolPlan.segments,
  });
  const dataPayloadBytes = serializeDataSection(dataSegments);
  let dataSectionBytes = 0;
  if (dataPayloadBytes !== undefined) {
    out.section(SectionId.Data, dataPayloadBytes);
    dataSectionBytes = 1 + u32LebLength(dataPayloadBytes.length) + dataPayloadBytes.length;
  }

  // Custom section `name` — the standard name section's profiler subset
  // (namesection.ts carries the law). The release artifact law for the
  // dynamic library shape strips it (`EmitOptions.names` default true;
  // `--names` keeps it on a --lib build).
  if (opts?.names !== false) {
    out.section(
      SectionId.Custom,
      buildNameSection({
        imports,
        importedFuncs,
        funcIndices,
        ...(opts?.moduleName !== undefined ? { moduleName: opts.moduleName } : {}),
      }),
    );
  }

  // Custom section `rho_debug` — the instrumented build's step-hook map
  // (`EmitOptions.debug === "full"`, present only when the lowering
  // recorded step sites) and the coverage build's statement map, in one
  // BINARY payload (version 2 — the encoding law the DAP adapter, the
  // playground debugger and `rho test --coverage` read):
  //
  //   u32  version = 2
  //   u32  stringCount; per string: u32 byteLen, UTF-8 bytes — the ONE
  //        string table; names and type spellings ride as indices
  //   s32  regionBase — the shadow region's absolute base (a coverage-only
  //        build spells -1: it has counters but no frames and no region)
  //   byte hasCov; when 1: u32 covBase, u32 stmtCount, per stmt u32 start,
  //        u32 end — slot i owns the counter word `covBase + 4*i`, so a
  //        host that holds only the module bytes maps counters back to
  //        lines per file (in-process hosts read the same map off
  //        `EmitReport.coverage`)
  //   u32  frameCount — frames ONLY for the functions the build KEPT: a
  //        tree-shaken body's frame is dropped, its code is gone and no
  //        stop can ever name it (the ids stay the lowering's, so a stop's
  //        (frame, stmt) pair reads the same either way)
  //   per frame:
  //     u32 id, u32 nameIdx, u32 blockBase — the frame's shadow block as a
  //       byte offset from regionBase
  //     u32 localCount; per local, RECORDED ONCE per frame:
  //       u32 nameIdx, u32 slot (byte offset inside the frame's block),
  //       byte wasm (0 i32 | 1 i64 | 2 f32 | 3 f64), u32 typeIdx,
  //       byte hasCell; when 1: u32 cellOffset
  //       u32 rangeCount; per range u32 firstStep, u32 stepCount — the
  //       run(s) of the frame's step list whose spill names the local;
  //       the steps carry no locals list of their own
  //     u32 stepCount; per step: u32 stmt, u32 start, u32 end (source span)
  //
  // Every integer is unsigned LEB128 except regionBase (signed LEB128).
  // The DAP adapter reads the section to turn a stopped (frame, stmt) pair
  // into locations and variable values; a section-absent module simply
  // carries no hook.
  const covPayload =
    opts?.coverage === true && module.coverage !== undefined && covBase >= 0
      ? { base: covBase, stmts: module.coverage.stmts.map((s) => [s.start, s.end]) }
      : undefined;
  let debugSectionReport: EmitReport["debugSection"] = undefined;
  if (debugInfo !== undefined || covPayload !== undefined) {
    // The frames the build kept: a tree-shaken body's frame is dropped —
    // its code never reached the module, so no stop can name its id.
    const keptFrames = (debugInfo?.frames ?? []).filter((f) => reachable.has(f.name));
    // The one string table: function names, local names and the rho type
    // spellings intern once, in first-use order, and ride as indices.
    const strings: string[] = [];
    const stringIds = new Map<string, number>();
    const intern = (s: string): number => {
      const found = stringIds.get(s);
      if (found !== undefined) return found;
      const id = strings.length;
      strings.push(s);
      stringIds.set(s, id);
      return id;
    };
    for (const f of keptFrames) {
      intern(f.name);
      for (const l of f.locals) {
        intern(l.name);
        intern(l.type);
      }
    }
    const payload = new ByteWriter();
    payload.u32(2); // version
    payload.u32(strings.length);
    for (const s of strings) payload.name(s);
    payload.s32(debugStepBase);
    if (covPayload !== undefined) {
      payload.byte(1).u32(covPayload.base).u32(covPayload.stmts.length);
      for (const span of covPayload.stmts) payload.u32(span[0]!).u32(span[1]!);
    } else {
      payload.byte(0);
    }
    payload.u32(keptFrames.length);
    for (const f of keptFrames) {
      // Each local's live ranges: runs over the frame's step list — the
      // steps whose spill names the local (the lowering records every
      // site's list as a subset of the frame's locals, keyed by the IR
      // local index `stepSlotFor` deduped on).
      const localIndex = new Map<number, number>(f.locals.map((l, i) => [l.local, i]));
      const runs: { first: number; count: number }[][] = f.locals.map(() => []);
      const lastStep: number[] = f.locals.map(() => -1);
      f.steps.forEach((s, si) => {
        for (const l of s.locals) {
          const li = localIndex.get(l.local);
          if (li === undefined) {
            throw new Error(`internal: the step map names a local its frame never recorded (${f.name})`);
          }
          const seen = runs[li]!;
          if (seen.length > 0 && lastStep[li] === si - 1) {
            seen[seen.length - 1]!.count += 1;
          } else {
            seen.push({ first: si, count: 1 });
          }
          lastStep[li] = si;
        }
      });
      payload.u32(f.id).u32(intern(f.name)).u32(f.base);
      payload.u32(f.locals.length);
      for (let li = 0; li < f.locals.length; li++) {
        const l = f.locals[li]!;
        const code = l.wasm === "i32" ? 0 : l.wasm === "i64" ? 1 : l.wasm === "f32" ? 2 : l.wasm === "f64" ? 3 : -1;
        if (code < 0) {
          throw new Error(`internal: the step map records a local of unspillable width '${l.wasm}' (${f.name})`);
        }
        payload.u32(intern(l.name)).u32(l.slot).byte(code).u32(intern(l.type));
        if (l.cellOffset !== undefined) payload.byte(1).u32(l.cellOffset);
        else payload.byte(0);
        const rs = runs[li]!;
        payload.u32(rs.length);
        for (const r of rs) payload.u32(r.first).u32(r.count);
      }
      payload.u32(f.steps.length);
      for (const s of f.steps) payload.u32(s.stmt).u32(s.start).u32(s.end);
    }
    const section = new ByteWriter();
    section.name("rho_debug").raw(payload.bytes);
    out.section(SectionId.Custom, section.bytes);
    // The measurement `rho build --report` prints against the code
    // section: the section's full encoded weight plus the table sizes.
    debugSectionReport = {
      bytes: 1 + u32LebLength(section.bytes.length) + section.bytes.length,
      frames: keptFrames.length,
      locals: keptFrames.reduce((n, f) => n + f.locals.length, 0),
      steps: keptFrames.reduce((n, f) => n + f.steps.length, 0),
    };
  }

  // The link plan (a library build): the `$name` doors, the per-function
  // callee and segment lists, and the rho.core registry names — the link
  // (9) and core (10) records' payload, built from the finished build's
  // own facts.
  let linkPlan: LinkPlan | undefined;
  if (libraryBuild) {
    linkPlan = buildLinkPlan({
      keptFuncs,
      funcIndices,
      importedFuncs,
      segments: segmentExtents.map((seg) => ({ addr: seg.addr, len: seg.bytes.length })),
      table: keptTable ?? rawTable,
      bodies,
      coreRequires: imports
        .filter((imp) => imp.module === RHO_CORE_MODULE)
        .map((imp) => imp.name),
    });
  }

  // Custom section `rho_abi` — the module's self-description (the writer
  // lives in abisection.ts, beside the reader abi.ts spells back).
  emitAbiSection({
    out,
    exports,
    keptExterns,
    keptFuncs,
    usedV128,
    usedTailCall,
    usedEH,
    // The fixed preview1 imports (print's fd_write, readLine's fd_read, a
    // status main's proc_exit) record their seam tier beside the declared
    // externs — the capability list is the import section's tiers, wherever
    // each import was born.
    fixedWasiImports: imports
      .filter((imp) => imp.module === "wasi_snapshot_preview1")
      .map((imp) => ({ module: imp.module, name: imp.name })),
    ...(opts !== undefined ? { opts } : {}),
    exportedTypes,
    coreVersion,
    hookPath: panicHookSite,
    ...(linkPlan !== undefined ? { link: linkPlan } : {}),
    ...(module.asyncExports !== undefined && module.asyncExports.length > 0
      ? {
          asyncExports: module.asyncExports.map((row) => ({ export: row.export, ordinal: row.ordinal })),
        }
      : {}),
    ...(() => {
      const rows = keptExterns
        .filter((fn) => fn.extern?.asyncResolve !== undefined)
        .map((fn) => ({ module: fn.extern!.module, name: fn.extern!.name, ordinal: fn.extern!.asyncResolve!.ordinal }));
      return rows.length > 0 ? { asyncImports: rows } : {};
    })(),
  });

  // Custom section `sourceMappingURL` — the source map's pointer (the map
  // builder lives in sourcemap.ts, beside the runtime's reader). The
  // mappings are the kept user bodies' collected sites turned into MODULE
  // byte offsets; every other body (the runtime helpers, the `_start`
  // wrapper) collected none. The section rides LAST — custom sections are
  // legal anywhere, and appending keeps every byte the map's offsets name
  // exactly where they were. The JSON reaches `onSourceMap` before the
  // report reads the finished bytes, so a reporting build's moduleBytes
  // count the section too.
  if (smSpec !== undefined) {
    const sites: { at: number; src: number }[] = [];
    for (let i = 0; i < keptFuncs.length; i++) {
      const emitterSites = keptFuncs[i] === undefined ? undefined : smEmitterSites.get(keptFuncs[i]!);
      if (emitterSites === undefined) continue;
      const bodyStart = smBodyStarts[runtimeCount + i]!;
      for (const site of emitterSites) {
        sites.push({ at: bodyStart + site.at, src: site.src });
      }
    }
    const map = buildWasmSourceMap(sites, smSpec.sourceFiles, opts?.sourcemapSources);
    const url =
      smSpec.mode === "embedded"
        ? embeddedSourceMapUrl(map)
        : (smSpec.url ??
          `${opts?.moduleName !== undefined ? opts.moduleName : "module"}.wasm.map`);
    const payload = new ByteWriter();
    payload.name("sourceMappingURL");
    payload.raw(new TextEncoder().encode(url));
    out.section(SectionId.Custom, payload.bytes);
    smSpec.onMap?.(map);
  }

  // The report leaves last, over finished bytes: every number in it was
  // read off the section payloads above.
  if (opts?.onReport !== undefined) {
    const moduleBytes = out.bytes.length;
    // The data section's blocks, with the kept functions that root each —
    // the analyzer's per-data-block view. A run's roots come off the plans
    // (first-mention order); the closure pool's off the site scan; the
    // source name and the gc shape table ride the build's own law, no
    // reachability edge roots them.
    const dataBlocks: ReportDataBlock[] = [];
    if (stringPoolPlan !== undefined) {
      stringPoolPlan.segments.forEach((seg, i) => {
        dataBlocks.push({
          kind: "string pool",
          addr: seg.addr,
          bytes: seg.bytes.length,
          roots: stringPoolPlan.runRoots[i] ?? [],
        });
      });
    }
    if (sourcePath !== undefined && !coreProvider) {
      const encoded = new TextEncoder().encode(sourcePath);
      if (encoded.length <= TRAP_SOURCE_NAME_CAPACITY) {
        dataBlocks.push({
          kind: "source name",
          addr: TRAP_SOURCE_NAME,
          bytes: 4 + encoded.length,
          roots: [],
        });
      }
    }
    if (gcShapeInfo !== undefined) {
      dataBlocks.push({
        kind: "gc shapes",
        addr: gcShapesBase,
        bytes: gcShapeInfo.words.length * 4,
        roots: [],
      });
    }
    if (closurePoolBytes !== undefined) {
      const siteFns = new Map<string, true>();
      for (const fn of keptFuncs) {
        const stack: IrInstr[][] = [fn.body];
        while (stack.length > 0) {
          for (const instr of stack.pop()!) {
            if (instr.k === "allocClosure" && instr.captures.length === 0) siteFns.set(fn.name, true);
            else if (instr.k === "if") stack.push(instr.else, instr.then);
            else if (instr.k === "switch") stack.push(...instr.cases.map((c) => c.body), instr.fallback);
            else if (instr.k === "while") stack.push(instr.body, instr.condInstrs);
            else if (instr.k === "blockScope") stack.push(instr.body);
          }
        }
      }
      dataBlocks.push({
        kind: "closure pool",
        addr: closurePoolBase,
        bytes: closurePoolBytes.length,
        roots: [...siteFns.keys()],
      });
    }
    constPoolPlan.segments.forEach((seg, i) => {
      dataBlocks.push({
        kind: "constant pool",
        addr: seg.addr,
        bytes: seg.bytes.length,
        roots: constPoolPlan.runRoots[i] ?? [],
      });
    });
    opts.onReport({
      functions: reportFunctions,
      codeSectionBytes,
      dataSectionBytes,
      moduleBytes,
      // The pool's EMITTED facts: what the section carries after the
      // pruning walk (the totals ride `stringPoolPruned` when they differ —
      // the report names both, the analysis reading "why is my pool this
      // size" gets the dropped weight too).
      stringPoolEntries: stringPoolPlan !== undefined ? stringPoolPlan.liveEntries : 0,
      stringPoolBytes: stringPoolPlan !== undefined ? stringPoolPlan.bytesTotal : 0,
      ...(stringPoolPlan !== undefined && stringPoolPlan.liveEntries !== stringPoolPlan.totalEntries
        ? {
            stringPoolPruned: {
              entries: stringPoolPlan.totalEntries - stringPoolPlan.liveEntries,
              bytes: stringPoolPlan.totalBytes - stringPoolPlan.bytesTotal,
            },
          }
        : {}),
      dataBlocks,
      ...(constPoolPlan.bytesTotal > 0 ? { constPoolBytes: constPoolPlan.bytesTotal } : {}),
      imports: imports.map((imp) => `${imp.module}.${imp.name}`),
      externsKept: keptExterns.map((fn) => fn.name),
      externsDropped: module.funcs
        .filter((fn) => fn.extern !== undefined && !reachable.has(fn.name))
        .map((fn) => fn.name)
        .sort(),
      dropped: module.funcs
        .filter((fn) => fn.extern === undefined && !reachable.has(fn.name))
        .map((fn) => fn.name)
        .sort(),
      ...(countersOn ? { counters: { base: counterBase, funcs: keptFuncs.map((fn) => fn.name) } } : {}),
      ...(covBase >= 0 && module.coverage !== undefined
        ? { coverage: { base: covBase, stmts: module.coverage.stmts.map((s) => ({ start: s.start, end: s.end })) } }
        : {}),
      ...(debugSectionReport !== undefined ? { debugSection: debugSectionReport } : {}),
      coreVersion,
      heapStart,
    });
  }

  // Compact copy: releases the writer's over-allocated backing buffer and
  // hands the caller exactly the module's bytes.
  return out.bytes.slice();
}
