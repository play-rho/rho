/**
 * Lowering: checked AST -> mid-level IR.
 *
 * Expressions are evaluated into fresh local slots; heap-typed temporaries hold
 * owned references. The RC pass (`rc.ts`) later makes ownership transfers and
 * scope-end releases explicit by inserting Dup/Drop instructions.
 */

import { MatchArm, Pattern } from "./ast.js";
import { CheckResult } from "./checker.js";
import {
  IrFunc,
  IrLocal,
  IrModule,
  STRING_POOL_BASE,
} from "./ir.js";
import { EnumType, FnSignature, RhoType, isNicheEnum, wasmOf } from "./types.js";
import {
  DEBUG_STEP_FIELD,
  DEBUG_STEP_FUNC,
  DEBUG_STEP_MODULE,
  STATIC_STRING_DATA_OFFSET,
  align16,
} from "./lower/shared.js";
export { FrameBudgetAbort } from "./lower/shared.js";
import { Lowerer } from "./lower/core.js";
import type { FunctionReuseCache, ReuseFile, ReuseLowerOptions } from "./incremental.js";
import { ReuseSession } from "./incremental.js";
import { buildConstPool } from "./lower/constpool.js";
import { WithFunctions } from "./lower/functions.js";
import { WithDebug } from "./lower/debug.js";
import { WithLabels } from "./lower/labels.js";
import { WithStatements } from "./lower/statements.js";
import { WithLoops } from "./lower/loops.js";
import { WithReturns } from "./lower/returns.js";
import { WithBinary } from "./lower/binary.js";
import { WithText } from "./lower/text.js";
import { WithBuiltins } from "./lower/builtins.js";
import { WithBuiltinsCollections } from "./lower/builtins-collections.js";
import { WithIndexing } from "./lower/indexing.js";
import { WithFieldPathBinding } from "./lower/fieldbind.js";
import { WithCalls } from "./lower/calls.js";
import { WithLiterals } from "./lower/literals.js";
import { WithExpressions } from "./lower/expressions.js";
import { WithMatch } from "./lower/match.js";
import { WithAsyncLower } from "./lower/async.js";

const LowererFull =
  WithAsyncLower(
    WithMatch(
      WithExpressions(
      WithLiterals(
        WithCalls(
          WithIndexing(
            WithFieldPathBinding(
              WithBuiltinsCollections(
                WithBuiltins(
                  WithText(
                    WithBinary(
                      WithReturns(
                        WithLoops(
                          WithStatements(
                            WithLabels(
                              WithDebug(
                                WithFunctions(
                                  Lowerer,
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  ),
  );

/**
 * The IR stub for an extern declaration: the declared signature with no body,
 * carrying the wasm import pair. The emitter turns reachable stubs into
 * import entries and binds their call sites by name; the IR passes see an
 * empty body and have nothing to transform. The stub's params carry
 * `heap: false` even for the rich kinds: a heap flag would make the balance
 * verifier demand a release no body ever performs, and the stub names no
 * frame — the borrow law for a rich parameter lives at the CALL SITES (rc.ts
 * keeps their argument slots' ownership because the lowerer marks the call
 * `borrowArgs`), not in a callee that does not exist.
 *
 * An OPTIONAL stub additionally interns its table payload into the static
 * pool: the namespace and field literals (`__rho_extern_bound` compares
 * arguments against them by content — immortal string objects, so the
 * borrowed-twin comparison reads them without owning them), and the
 * unbound-trap message's own literal (`unbound optional extern 'ns.name'` —
 * the record's pool words name the extern the program missed). The slot is
 * NOT assigned here: it numbers the KEPT optional externs, a set only the
 * emitter's reachability walk fixes, so the emitter writes it.
 */


function externStub(sig: FnSignature, lowerer: Lowerer): IrFunc {
  const params: IrLocal[] = sig.params.map((param, index) => ({
    index,
    name: param.name,
    type: param.type,
    wasm: wasmOf(param.type),
    heap: false,
    isParam: true,
    isTemp: false,
  }));
  const stated = sig.requires ?? [];
  const externField = sig.extern!;
  let optional: NonNullable<IrFunc["extern"]>["optional"];
  if (externField.optional === true) {
    // The table payload's literals intern into the static pool: the same
    // immortal string objects every source literal becomes, deduplicated
    // against them, so the borrowed comparisons and the trap message read
    // stable addresses for the module's whole life.
    const ns = lowerer.addPoolString(externField.module);
    const name = lowerer.addPoolString(externField.name);
    const msg = lowerer.addPoolString(
      `unbound optional extern '${externField.module}.${externField.name}'`,
    );
    optional = {
      // The namespace and field literals ride as string OBJECT addresses
      // (the pool layout's object start) — `__rho_extern_bound` compares
      // through `rho_str_eq_borrow`, which reads the header (+12) and the
      // inline bytes (+20) the object law spells. The trap message rides
      // the record's raw-bytes contract instead: its address starts at the
      // object's data (+20), its length the byte count.
      nsPtr: lowerer.poolBase + ns.offset,
      nsLen: ns.len,
      namePtr: lowerer.poolBase + name.offset,
      nameLen: name.len,
      msgPtr: lowerer.poolBase + msg.offset + STATIC_STRING_DATA_OFFSET,
      msgLen: msg.len,
      // Assigned by the emitter, over the KEPT optional externs.
      slot: -1,
    };
  }
  // An ASYNC extern's wasm import: the declared parameters plus the
  // trailing i32 ticket the call site claims over its completion closure,
  // and NO result — the resolve export delivers the extern's own Result on
  // a later host turn. The stub's retType spells unit (the wasm truth);
  // the section's import row reads the declared Ok type off asyncResolve.
  const isAsync = externField.async === true;
  if (isAsync) {
    params.push({
      index: params.length,
      name: "__ticket",
      type: lowerer.check.ctx.prim("i32"),
      wasm: "i32",
      heap: false,
      isParam: true,
      isTemp: false,
    });
  }
  return {
    name: sig.name,
    params,
    locals: params,
    retType: isAsync ? lowerer.check.ctx.prim("unit") : sig.returnType,
    wasmRet: isAsync ? "none" : wasmOf(sig.returnType),
    body: [],
    declSpan: sig.nameSpan,
    ...(stated.length > 0 ? { requires: stated } : {}),
    extern: {
      module: externField.module,
      name: externField.name,
      ...(externField.wasmName !== undefined ? { wasmName: externField.wasmName } : {}),
      ...(externField.exitHandoff === true ? { exitHandoff: true } : {}),
      ...(optional !== undefined ? { optional } : {}),
      ...(externField.throws === true ? { throws: true } : {}),
      ...(isAsync ? { asyncResolve: { ordinal: externField.ordinal, declaredResult: sig.returnType } } : {}),
    },
  };
}

/**
 * The niche declension (`lab/notes/option-niche-design.md`, section 2): the
 * nullable-pointer Option repr is INTERNAL — a module whose boundary
 * surfaces carry an `Option[heapT]` instantiation keeps that instantiation
 * BOXED, because the host reads the crossing through the `rho_abi` section's
 * boxed option record (size/tag/payload offset; `boundaryAbiValue`) and the
 * ABI wrappers build the shell object. Serving a niche repr at a crossing
 * would hand a JS host payload pointers where it reads wrappers — the R1
 * corruption — so every `genericBase === "Option"` def reachable from a
 * crossing signature or an exported type clears its stamp here, after check
 * and before any lower-time reader (the const-pool builder, the weak-upgrade
 * call site) consults the flag. The walk descends the same composite shapes
 * the checker's boundary walks classify (struct fields, enum payloads,
 * Result arms, Option inners, array elements, table values); over-descending
 * is sound — it only clears more — while under-descending is the refusal
 * condition. The stamp is per-instantiation and modules never share heap
 * objects, so two modules may represent `Option[String]` differently without
 * ever observing each other's bytes.
 *
 * The same principle covers the RUNTIME HELPERS that construct an Option
 * object inside their own bodies — the construction the lowerer hands over
 * as (optTypeId, optSize) for the helper to build the boxed shell: the
 * table lookups' `rho_map_get` (its plain and composite-key twins, reached
 * by `get`/`getOr`/`getOrInit`), `rho_read_line` (Option[string], None at
 * end-of-file) and the strict `rho_str_from_bytes`. Those helpers bake the
 * boxed repr, so an instantiation answering through one declines here — the
 * note's three-op surface holds for every construction spelled through the
 * IR (`allocEnum`; the checked-arith and array first/last sites all emit
 * it), and the helper-baked sites are this pass's own boundary faces. The
 * weak upgrade is the one construction site with a niche twin (the repr IS
 * the word), so it keeps its flag.
 */
const HELPER_BUILT_OPTIONS = new Set([
  "map_get",
  "map_get_or",
  "map_get_or_init",
  "read_line",
  "str_from_bytes",
]);

function declenseBoundaryOptions(check: CheckResult): void {
  const visited = new Set<object>();
  const visit = (type: RhoType): void => {
    if (type.kind === "error") return;
    if (visited.has(type)) return;
    visited.add(type);
    if (type.kind === "enum") {
      if (type.def.genericBase === "Option") {
        // The crossing's Option: the boxed record is the wire law.
        type.def.niche = false;
      }
      if (type.def.genericBase === "Result") {
        for (const t of type.def.typeArgs ?? []) visit(t);
        return;
      }
      // A user enum's payloads descend too (an Option payload slot inside a
      // crossing enum is the boxed record's inner edge).
      for (const variant of type.def.variants) {
        for (const slot of variant.slots) visit(slot.type);
      }
      return;
    }
    if (type.kind === "struct" && type.def.value !== true) {
      for (const field of type.def.fields) visit(field.type);
      return;
    }
    if (type.kind === "array") visit(type.elem);
    if (type.kind === "map") {
      visit(type.val);
      return;
    }
    if (type.kind === "set") visit(type.elem);
    if (type.kind === "weak") visit(type.inner);
  };
  // The crossing signatures: the module's exports (the host calls in) and
  // the externs (the host provides the results; the dynamic face's doors and
  // the extern-class methods ride the same mark).
  for (const name of check.fnOrder) {
    const sig = check.functions.get(name)!;
    if (sig.isExport !== true && sig.extern === undefined) continue;
    for (const param of sig.params) visit(param.type);
    visit(sig.returnType);
  }
  // The `#[export]`-annotated types: the `rho_abi_types` section records
  // their shapes for host construction, so every field and payload edge is
  // host-readable exactly like a signature's.
  for (const def of check.ctx.structDefs()) {
    if (def.exported !== true) continue;
    for (const field of def.fields) visit(field.type);
  }
  for (const def of check.ctx.enumDefs()) {
    if (def.exported !== true) continue;
    for (const variant of def.variants) {
      for (const slot of variant.slots) visit(slot.type);
    }
  }
  // The helper-built Options: every builtin call site whose answer's Option
  // object the runtime helper allocates itself (see HELPER_BUILT_OPTIONS).
  for (const info of check.builtinCalls.values()) {
    if (!HELPER_BUILT_OPTIONS.has(info.kind)) continue;
    const opt = info.optionType;
    if (opt !== undefined && opt.def.genericBase === "Option") opt.def.niche = false;
  }
}

/**
 * Lower a checked module into IR.
 */
export function lowerModule(
  check: CheckResult,
  opts?: {
    debug?: boolean | "full";
    coverage?: boolean;
    /** The release build's overflow-check opt-in (`EmitOptions.overflow`). */
    overflow?: "wrap" | "trap";
    /** The division-by-constant strength reduction's switch (default on). */
    strengthDivRem?: boolean;
    /**
     * The field-path element-access binding's switch (default on;
     * lower/fieldbind.ts). The off value is the field-path tax's A/B baseline's
     * side of its record — one compiler, both sides.
     */
    fieldPathBind?: boolean;
    /**
     * The source-map build's mode (`EmitOptions.sourcemap`): stamps every
     * statement boundary with the emitter's zero-code `smStmt` marker, so
     * the map carries the statement lines. No byte changes anywhere — the
     * stamps are in-memory only.
     */
    sourcemap?: boolean;
    /** The root source's text, for the site suffix's line:col computation. */
    source?: string;
    /**
     * The root file's DISPLAY IDENTITY — `modulePath ?? path` as the driver
     * resolved it (`compileChecked` threads it) — that every baked string
     * spells. The Result-main Err epilogue's ` at <file>:<line>:<col>` suffix
     * is the consumer: the bytes carry the module's chosen artifact identity,
     * never a checkout path the driver did not choose for the artifact.
     * Compile diagnostics are not this option's concern; they stay on the
     * real path the checker carries and never enter the bytes.
     */
    path?: string;
    poolBase?: number;
    /**
     * The unwind build's panic mode (`EmitOptions.panic === "unwind"`,
     * unwind): allocates the `defer` registrations' pad flags and records
     * the landing-pad facts the emitter's `try_table` wrapper reads.
     */
    panic?: boolean;
    /**
     * The temporaries' labels' lab switch: forces the `$t<count>.<label>`
     * minting in a release build, so both sides of the memory A/B (the
     * lane's occupancy records) ride one compiler — the same shape
     * `strengthDivRem` serves for the i64-division record. Every real
     * build passes nothing.
     */
    tempLabels?: boolean;
    /**
     * The incremental-lowering session's inputs (`ProjectOptions.reuse`):
     * the host's function-reuse cache, the loaded files' composite layout,
     * and the lowering options the fingerprints bind. Present only when the
     * host holds a cache across rebuilds; absent, every compile lowers
     * everything.
     */
    reuse?: FunctionReuseCache;
    files?: ReuseFile[];
  },
): IrModule {
  // The niche declension runs FIRST — the boundary surfaces' boxed law is
  // fixed by the checked signatures, and every lower-time reader of the
  // flag (the const-pool builder at emit, the weak-upgrade call site below)
  // must see the declensed state.
  declenseBoundaryOptions(check);
  const debugFull = opts?.debug === "full";
  const debugOn = opts?.debug === true || debugFull;
  const covOn = opts?.coverage === true;
  const session: ReuseSession | null =
    opts?.reuse !== undefined && opts?.files !== undefined
      ? opts.reuse.open(check, opts.files, {
          ...(opts?.debug !== undefined ? { debug: opts.debug } : {}),
          ...(opts?.coverage !== undefined ? { coverage: opts.coverage } : {}),
          ...(opts?.overflow !== undefined ? { overflow: opts.overflow } : {}),
          ...(opts?.sourcemap !== undefined ? { sourcemap: opts.sourcemap } : {}),
          ...(opts?.poolBase !== undefined ? { poolBase: opts.poolBase } : {}),
          ...(opts?.strengthDivRem !== undefined ? { strengthDivRem: opts.strengthDivRem } : {}),
          ...(opts?.fieldPathBind !== undefined ? { fieldPathBind: opts.fieldPathBind } : {}),
          ...(opts?.panic === true ? { panic: true } : {}),
          // The baked strings spell this option's value (the display
          // identity): the session marks the units whose recorded strings
          // spell it and refuses exactly those on a changed identity, so a
          // replay never resurrects a stale suffix (see
          // ReuseLowerOptions.displayPath — deliberately not in the key,
          // a moved checkout keeps the cache warm).
          ...(opts?.path !== undefined ? { displayPath: opts.path } : {}),
        } satisfies ReuseLowerOptions)
      : null;
  const lowerer = new LowererFull(
    check,
    debugOn,
    opts?.source !== undefined || opts?.path !== undefined
      ? { ...(opts?.source !== undefined ? { text: opts.source } : {}), ...(opts?.path !== undefined ? { path: opts.path } : {}) }
      : undefined,
    debugFull,
    covOn,
    // The static data's base: the plain 4096, or the dynamic-core shape's
    // relocated pool (EmitOptions.poolBase, threaded from the same build
    // options the emitter reads — one value, two sides).
    opts?.poolBase,
    // The release build's overflow-check opt-in (`EmitOptions.overflow ===
    // "trap"`, threaded from the same build options the emitter reads):
    // stamps the source-level i32/i64 arithmetic sites exactly as a debug
    // build does, with no other debug instrument joining.
    opts?.overflow === "trap",
    // The division-by-constant strength reduction's switch (default on; the
    // off value is the lab A/B harness's side of the i64-division record —
    // one compiler, both sides).
    opts?.strengthDivRem !== false,
    // The field-path element-access binding's switch (default on; the off
    // value is the field-path tax's A/B baseline's side of its record — one
    // compiler, both sides).
    opts?.fieldPathBind !== false,
    // The source-map build's statement markers (`EmitOptions.sourcemap`):
    // the zero-code boundary stamps the emitter maps. No byte changes — the
    // lowering carries the statement spans, the emitter collects them.
    opts?.sourcemap === true,
    // The panic mode's lowering switch (`EmitOptions.panic === "unwind"`,
    // unwind): the defer registrations' pad flags and the recorded pad
    // facts. An abort build passes false — no pad flags, no pad bytes.
    opts?.panic === true,
    // The temporaries' labels' lab switch (`tempLabels`): both sides of the
    // memory A/B ride one compiler through it. Every real build passes
    // nothing — a debug build labels through `debugEnabled` alone.
    opts?.tempLabels === true,
  );
  session?.attach(lowerer);
  const funcs: IrFunc[] = [];

  for (const name of check.fnOrder) {
    const sig = check.functions.get(name)!;
    const decl = check.fnDecls.get(name);
    if (decl === undefined) {
      // An extern: no rho body to lower — the import stub takes its place.
      // Extern stubs are never reused: they are body-less and cheap, and a
      // fresh stub interns its optional-extern literals at the current pool
      // position, exactly as a full recompile would.
      if (sig.extern !== undefined) funcs.push(externStub(sig, lowerer));
      continue;
    }
    if (sig.async === true) {
      // An async fn: the entry allocates the future and runs the step; the
      // step and the per-site delivery closures hoist beside it. Never
      // reused: the state machine's shape is the lowering's own synthesis.
      funcs.push(lowerer.lowerAsyncFunction(decl, sig));
      continue;
    }
    funcs.push(
      session === null
        ? lowerer.lowerFunction(decl, sig)
        : session.lowerOrReuse(lowerer, name, () => lowerer.lowerFunction(decl, sig)),
    );
  }

  // The async externs' resolve exports, one per declaration in order (the
  // ordinal the import row's async cell names). Synthesized for every async
  // extern the compile carries; the exported flag roots each at the
  // dead-code walk, and an extern whose calls never reach prunes its stub
  // while its resolve stays as inert plumbing.
  for (const name of check.fnOrder) {
    const sig = check.functions.get(name)!;
    if (sig.extern?.async === true) funcs.push(lowerer.buildResolveExport(sig));
  }

  // The exported async fns' completion watchers, one per exported async fn
  // in declaration order (the ordinal keys the per-fn `rho_async_done$N`
  // import and the section's async-exports record; the done word is the
  // answer's boundary word). The entry and the watch are the module's
  // Promise face — the glue calls the entry, holds the frame, and names
  // its Promise with the watch.
  const asyncExports: NonNullable<IrModule["asyncExports"]> = [];
  {
    let watchOrdinal = 0;
    for (const name of check.fnOrder) {
      const sig = check.functions.get(name)!;
      if (sig.async !== true || sig.isExport !== true) continue;
      funcs.push(lowerer.buildAsyncWatchExport(sig, watchOrdinal));
      const word = wasmOf(sig.returnType);
      asyncExports.push({
        export: sig.exportName ?? name,
        ordinal: watchOrdinal,
        ...(word !== "none" ? { word } : {}),
      });
      watchOrdinal++;
    }
  }

  // Hoist closure bodies after user functions. Lowering a body can itself
  // claim new closure sites (closures inside closures), so iterate until
  // every pending site is hoisted. A replayed owner re-pushed its recorded
  // sites; the session answers each with the recorded body (also replayed)
  // or, when verification fell back, a fresh lowering of the site's record.
  let hoistIndex = 0;
  while (hoistIndex < lowerer.pendingClosures.length) {
    const pc = lowerer.pendingClosures[hoistIndex++]!;
    funcs.push(
      session === null
        ? lowerer.lowerClosureBody(pc)
        : session.closureOrReuse(lowerer, pc, () => lowerer.lowerClosureBody(pc)),
    );
  }
  funcs.push(...lowerer.hoistedFuncs);

  // The build is complete: every unit has lowered or replayed, so the
  // session's recorded file hashes, dependency graph and digest become the
  // next build's dirty-law comparison state. A lowering that throws above
  // this line never reaches it, leaving the cache at its previous state.
  session?.finishBuild();

  // The debug build's shadow call stack names every frame: intern each
  // lowered function's name as a pool literal (deduplicated — same-string
  // names share one object, and a name that collides with a source literal
  // shares that literal's object; only the bytes are ever read) and record
  // where the bytes live. The emitter reads the map when the trace
  // instrumentation is on; a release build interns nothing and pushes no
  // entries, keeping the module byte-identical to the unchecked shape.
  const traceNames = debugOn ? new Map<string, { ptr: number; len: number }>() : undefined;
  if (traceNames !== undefined) {
    for (const fn of funcs) {
      if (traceNames.has(fn.name)) continue;
      const entry = lowerer.addPoolString(fn.name);
      // +STATIC_STRING_DATA_OFFSET skips the pool string object's header
      // (strong_rc, weak_rc, type tag, len, capacity, side-index slot — the
      // layout addString lays out) to the UTF-8 bytes the trace entry names.
      traceNames.set(fn.name, {
        ptr: lowerer.poolBase + entry.offset + STATIC_STRING_DATA_OFFSET,
        len: entry.len,
      });
    }
  }

  // The instrumented build's step hook (debugFull): the shadow frames that
  // collected sites, laid out into one contiguous region of 8-byte slots
  // per spillable local, block per frame. A program with no statement
  // boundaries collects no frames, records no stub and no debug info — the
  // build stays byte-identical to the plain debug build (the invariant
  // this file pins).
  let debugInfo: IrModule["debugInfo"] = undefined;
  if (debugFull && lowerer.stepFrames.length > 0) {
    // The step extern: the synthetic stub joins the funcs and the emitter
    // imports it like any reachable extern declaration. The (frame, stmt)
    // ids cross as the import's two i32 parameters — the host names a stop
    // from the call alone, no section decode needed — so the hook's
    // signature is fixed: `rho_debug.step(i32, i32) -> ()`.
    const stepStub = (): IrFunc => {
      const i32Type: RhoType = { kind: "prim", name: "i32", wasm: "i32", heap: false };
      const frameParam: IrLocal = {
        index: 0,
        name: "frame",
        type: i32Type,
        wasm: "i32",
        heap: false,
        isParam: true,
        isTemp: false,
      };
      const stmtParam: IrLocal = {
        index: 1,
        name: "stmt",
        type: i32Type,
        wasm: "i32",
        heap: false,
        isParam: true,
        isTemp: false,
      };
      return {
        name: DEBUG_STEP_FUNC,
        params: [frameParam, stmtParam],
        locals: [frameParam, stmtParam],
        retType: check.ctx.unit,
        wasmRet: "none",
        body: [],
        extern: { module: DEBUG_STEP_MODULE, name: DEBUG_STEP_FIELD },
      };
    };
    const existing = funcs.find((fn) => fn.name === DEBUG_STEP_FUNC);
    if (existing === undefined) {
      funcs.push(stepStub());
    } else if (
      existing.extern === undefined ||
      existing.extern.module !== DEBUG_STEP_MODULE ||
      existing.extern.name !== DEBUG_STEP_FIELD ||
      existing.params.length !== 0
    ) {
      throw new Error("internal: 'rho_debug.step' is reserved for the runtime's step hook");
    }
    let cursor = 0;
    for (const frame of lowerer.stepFrames) {
      frame.base = cursor;
      cursor += frame.locals.length * 8;
    }
    debugInfo = { shadowBytes: cursor, frames: lowerer.stepFrames };
  }

  // The coverage build's statement map (covOn): the sites the lowering
  // stamped, in stamp order — site i answers counter word i. A build whose
  // program carries no statement boundaries records none and stays
  // byte-identical to the plain release shape, the same law the step hook
  // keeps for its frames.
  const coverage: IrModule["coverage"] =
    covOn && lowerer.coverageSites.length > 0 ? { stmts: lowerer.coverageSites } : undefined;

  // The aggregate-constant pool: the static objects every mentioned
  // heap-shaped constant names. Every body (hoisted closure bodies
  // included) has lowered by now, so the mention list is complete, the
  // string pool is final (nested string elements intern into it), and the
  // builder can assign absolute addresses below the heap start and patch
  // the mention placeholders in place. A program that mentions no
  // heap-shaped constant builds no pool and keeps the exact no-pool layout.
  const constPool = buildConstPool(lowerer);

  // The handle defs: the namespace table ranks here — the sorted
  // set of the module's handle namespaces decides each object's namespace
  // word and the section's edge ranks. A module with no handle declaration
  // carries no rows.
  const handleDefs = check.ctx.handleDefs();
  const handleNsList = [...new Set(handleDefs.map((d) => d.ns))].sort();
  const handles = handleDefs.map((d) => ({ ...d, nsIndex: handleNsList.indexOf(d.ns) }));

  return {
    structs: check.ctx.structDefs(),
    enums: check.ctx.enumDefs(),
    ...(check.ctx.unboxedArrayShapes().length > 0 ? { unboxedArrays: check.ctx.unboxedArrayShapes() } : {}),
    ...(check.ctx.guardedGroupArrayShapes().length > 0 ? { guardedGroupArrays: check.ctx.guardedGroupArrayShapes() } : {}),
    closures: check.ctx.closureDefs(),
    cells: check.ctx.cellDefs(),
    handles,
    funcs,
    table: lowerer.table,
    ...(lowerer.boundaryThunkNames.length > 0 ? { boundaryThunks: [...lowerer.boundaryThunkNames] } : {}),
    stringPool: {
      // The pool compacts to an exact-size Uint8Array here: the lowering
      // writer's doubling buffer may run ~2x the pool, and this module is the
      // object every later stage (emit, the link record) holds — one copy at
      // the boundary bounds what the IR carries to the pool's own weight
      // (one byte per pool byte; the number[] it rode in as cost ~8).
      bytes: new Uint8Array(lowerer.poolBytes.bytes),
      entries: new Map(
        Array.from(lowerer.poolEntries.entries()).map(([value, entry]) => [
          value,
          {
            offset: entry.offset,
            len: entry.len,
            ...(entry.idxOff !== undefined ? { idxOff: entry.idxOff } : {}),
          },
        ]),
      ),
    },
    ...(constPool !== undefined ? { constPool: { base: constPool.base, objects: constPool.objects } } : {}),
    heapStart:
      constPool !== undefined
        ? align16(
            constPool.base +
              constPool.objects.reduce((max, obj) => Math.max(max, obj.offset + obj.bytes.length), 0),
          )
        : align16(lowerer.poolBase + lowerer.poolBytes.length),
    ...(asyncExports.length > 0 ? { asyncExports } : {}),
    ...(traceNames !== undefined ? { traceNames } : {}),
    ...(debugInfo !== undefined ? { debugInfo } : {}),
    ...(coverage !== undefined ? { coverage } : {}),
  };
}

export type { IrModule, IrFunc, IrInstr, IrLocal } from "./ir.js";
export { STRING_POOL_BASE };
export type { Pattern, MatchArm };
