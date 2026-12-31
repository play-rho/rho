// The #[real_time] check: the transitive allocation proof over the call
// graph — a marked function and everything it calls must allocate nothing
// and grow nothing, refused at the first allocating call (E0308).

import {
  CallExpr,
  Expr,
  FnDecl,
  Module,
  Stmt,
  StructLitExpr,
} from "../ast.js";
import { isValueStruct, typeName } from "../types.js";
import type { Span } from "../span.js";
import type { CheckerCtor } from "./core.js";
import type { BuiltinCallInfo } from "./records.js";

/** The builtin-call kind vocabulary (the checker records' union member). */
type BuiltinCallKind = BuiltinCallInfo["kind"];

/**
 * One recorded shape in a function's body: a DIRECT allocation/growth (the
 * body's own heap shape) or a call EDGE (a callee the proof follows). Sites
 * keep their source span and a human noun the refusal spells out.
 */
interface RtSite {
  /** Shape discriminator: a direct heap shape, or a call edge to `target`. */
  direct: boolean;
  span: Span;
  /** The noun the refusal names ("a heap struct ('Point') literal"). */
  what: string;
  /** The fnDecls/functions key the edge points at (edges only). */
  target?: string;
  /** The callee spelling as written (edges only), for the message. */
  written?: string;
}

/**
 * The builtin-call kinds the proof answers CLEAN — the vocabulary whose
 * lowering is one raw memory access, one arithmetic instruction, or one
 * allocation-free trap/exit path. Every builtin kind outside this set
 * refuses: the conservative direction is the sound one (an unknown shape
 * may allocate; a false refusal only moves the code, a false admission
 * would let a callback allocate on the audio thread).
 */
const CLEAN_BUILTIN_KINDS: ReadonlySet<BuiltinCallKind> = new Set([
  // The threads tier's atomics (std/atomic's vocabulary): one wasm atomic
  // instruction each — no allocation, no growth.
  "atomic_region_base",
  "atomic_load_i8",
  "atomic_load_i16",
  "atomic_load_i32",
  "atomic_load_i64",
  "atomic_store_i8",
  "atomic_store_i16",
  "atomic_store_i32",
  "atomic_store_i64",
  "atomic_add_i32",
  "atomic_add_i64",
  "atomic_sub_i32",
  "atomic_sub_i64",
  "atomic_and_i32",
  "atomic_and_i64",
  "atomic_or_i32",
  "atomic_or_i64",
  "atomic_xor_i32",
  "atomic_xor_i64",
  "atomic_xchg_i32",
  "atomic_xchg_i64",
  "atomic_cas_i32",
  "atomic_cas_i64",
  "atomic_poll_i32",
  "atomic_poll_i64",
  "atomic_notify_i32",
  // The raw-memory vocabulary (std/memory's scalars, the bootstrap
  // allocator's own reads): raw loads, stores, size and pointer reads, and
  // the trap — all one instruction. `raw_mem_grow` is deliberately OUTSIDE
  // the set: growing linear memory is exactly what the law forbids.
  "raw_load32",
  "raw_load64",
  "raw_load16",
  "raw_load8",
  "raw_loadf32",
  "raw_loadf64",
  "raw_loadv128",
  "raw_store32",
  "raw_store64",
  "raw_store16",
  "raw_store8",
  "raw_storef32",
  "raw_storef64",
  "raw_storev128",
  "raw_mem_size",
  "raw_bytes_ptr",
  "raw_trap",
  // The scalar getter vocabulary: element reads/writes, lengths, character
  // and byte reads (no new object is built), the float/int intrinsic
  // families, the checked-arithmetic traps, the SIMD ops (a v128 value is
  // inline — no heap object), and the allocation-statistics' scalar readers
  // (std/memory's documented allocation-free scalars; `histogram` — the
  // array-returning member — is outside the set).
  "array_get",
  "array_get_unchecked",
  "array_set",
  "array_set_unchecked",
  "array_len",
  "array_contains",
  "array_indexOf",
  "fix_get",
  "slice_get",
  "slice_len",
  "slice_get_unchecked",
  "slice_set_unchecked",
  "bytes_get",
  "bytes_get_unchecked",
  "bytes_set",
  "bytes_set_unchecked",
  "bytes_len",
  "str_len",
  "str_char_at",
  "str_byte_at",
  "str_char_index_at",
  "str_chars_count",
  "float_math",
  "float_class",
  "float_to_bits",
  "float_from_bits",
  "checked_arith",
  "int_bits",
  "int_cmp",
  "simd",
  "simd_load",
  "simd_store",
  "mem_stats_live_objects",
  "mem_stats_allocs",
  "mem_stats_frees",
  "mem_stats_live_bytes",
  "mem_stats_high_water",
  "mem_stats_pages",
  "map_has",
  "map_len",
  "map_get_or",
  "set_has",
  "set_len",
  // The byte-writing vocabulary (print/eprint ride fd_write over the bytes
  // they are handed — a static literal allocates nothing; the interpolated
  // template and the Show rendering are refused at their own shapes) and
  // the trap/exit forms (a trap has no success path to allocate on).
  "print",
  "assert",
  "debug_assert",
  "unreachable",
  "extern_bound",
  // The RC release: freeing is not allocating.
  "rho_drop",
]);

/** The Option/Result builtin methods that answer without building a variant box. */
const CLEAN_ENUM_METHODS: ReadonlySet<string> = new Set([
  "isPresent",
  "isAbsent",
  "unwrap",
  "unwrapOr",
]);

/** The indefinite article a spelled noun takes: vowel-initial spellings take 'an' ('an Array.new'), the rest 'a' ('a Map.new'). */
function articleFor(spelled: string): "n" | "" {
  const first = spelled[0];
  return first !== undefined && "aeiou".includes(first.toLowerCase()) ? "n" : "";
}

/** A short noun per refusing builtin kind group, for the message. */
function builtinRefusalNoun(kind: BuiltinCallKind): string {
  // The surface spellings a program writes, for the common kinds.
  const surface: Partial<Record<BuiltinCallKind, string>> = {
    array_new: "Array.new",
    array_new_cap: "Array.newCap",
    array_new_fill: "Array.newFill",
    array_new_tabulate: "Array.newTabulate",
    array_push: "push",
    array_pop: "pop",
    array_insert: "insert",
    array_remove_at: "removeAt",
    array_first: "first",
    array_last: "last",
    array_clear: "clear",
    array_truncate: "truncate",
    fixarr_toArray: "toArray",
    bytes_new: "Bytes.new",
    bytes_new_cap: "Bytes.newCap",
    bytes_new_fill: "Bytes.newFill",
    bytes_push: "push",
    map_new: "Map.new",
    map_new_cap: "Map.newCap",
    map_set: "set",
    map_get: "get (builds the Option box)",
    map_get_or_init: "getOrInit",
    map_keys: "keys (builds the array)",
    map_values: "values (builds the array)",
    set_new: "Set.new",
    set_new_cap: "Set.newCap",
    set_add: "add",
    set_remove: "remove",
    str_chars: "chars (builds the array)",
    str_slice_bytes: "the slice (builds the substring)",
    str_from_bytes: "String.fromBytes",
    str_into_bytes: "intoBytes",
    weak_new: "Weak.new",
    weak_upgrade: "upgrade (builds the Option box)",
    rho_alloc: "rho_alloc",
    rho_raw_alloc: "rho_raw_alloc",
    rho_dup: "rho_dup",
    raw_mem_grow: "raw_mem_grow (grows linear memory)",
    read_line: "read_line",
    mem_stats_hist: "histogram (builds the array)",
  };
  const spelled = surface[kind];
  if (spelled !== undefined) return `a${articleFor(spelled)} '${spelled}' call`;
  if (kind === "enum_method") {
    return "an Option/Result 'map'/'mapErr'/'andThen'/'okOr' call (builds the variant box)";
  }
  if (kind === "raw_string_from" || kind === "raw_call_hook" || kind === "set_panic_hook") {
    return `a '${kind}' call (builds a string or registers a closure)`;
  }
  return `a '${kind}' call`;
}

export function WithRealtime<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
  /**
   * The worker export's discarded-output warning (W0006): every resolved
   * print-family call that lies inside a `#[export(worker)]` function's
   * body warns — a worker instance's `fd_write` discards its bytes, so the
   * text never reaches the caller. One warning per call site, at the call.
   * Runs once after every body has checked (the same hook the real-time
   * proof rides), so the builtin-call records are complete; a compile that
   * already failed skips (broken records prove nothing).
   */
  warnWorkerExports(module: Module): void {
    if (this.errorCount > 0) return;
    // The worker-marked bodies: the decls whose signatures carry the mark.
    const bodies: { name: string; start: number; end: number }[] = [];
    for (const [name, sig] of this.functions) {
      if (sig.workerExport !== true) continue;
      const decl = this.fnDecls.get(name);
      if (decl === undefined) continue;
      bodies.push({ name, start: decl.body.span.start, end: decl.body.span.end });
    }
    if (bodies.length === 0) return;
    for (const [expr, info] of this.builtinCalls) {
      if (info.kind !== "print") continue;
      const home = bodies.find((b) => expr.span.start >= b.start && expr.span.end <= b.end);
      if (home === undefined) continue;
      this.warning(
        `#[export(worker)] on '${home.name}': this print writes to a worker instance's stdout, which is discarded — the words never reach the caller (a worker's fd_write throws its bytes away); return the text instead, or drop the worker mark`,
        expr.span,
        "W0006",
      );
    }
  }

  /**
   * The #[real_time] check, run once after every body has checked and the
   * resolution records are final (the same postlude position as the
   * struct-reference-cycle lint). Skipped entirely when the compile already
   * carries errors: the walk reads the CHECKED bodies' records, and a body
   * that failed has no trustworthy call map to prove over.
   *
   * The proof, in three bounded steps (nothing here scales against a
   * program: one AST walk per function, one worklist pass over the call
   * graph, one chain walk per refusal):
   *
   * 1. Per function (every fnDecls entry — free functions, impl methods,
   *    synthesized instances): one walk collecting the DIRECT heap shapes
   *    (struct literals of non-value structs, boxed enum variants, array/
   *    map/set literals, closure and fn-value and method-value objects, dyn
   *    boxes, string templates and concatenations, `?` propagation's failure
   *    variants, the growing builtin calls) and the call EDGES (direct
   *    calls to module functions, whose targets are the fnDecls keys; an
   *    extern is its own refusal site — the host side is outside the
   *    proof). The shape set is exactly what the lowerer lowers to an
   *    `alloc*`/`concatN` instruction or a growth call, read off the same
   *    resolution records the lowering reads — the escape pass and the
   *    alloc-log's site table answer the same question from the IR side.
   * 2. The fixpoint over the call graph: every function with a direct
   *    shape is dirty; dirtiness flows backwards along edges until the
   *    worklist empties (a clean recursion converges — a cycle with no
   *    direct shape stays clean, a cycle hung on one allocating member
   *    marks the whole component in one pass).
   * 3. Per `#[real_time]`-marked function (generic instances share the
   *    template's spans; the mark is deduped by span so a generic's
   *    instances report once): the first site in source order that is a
   *    direct shape, or an edge whose target is dirty, is THE refusal —
   *    located at that call, naming the allocating callee and the chain of
   *    hops that reaches it. One diagnostic per marked function.
   */
  checkRealTimeFunctions(module: Module): void {
    if (this.errorCount > 0) return;

    // The mark rides functions only; anything else carrying it refuses at
    // the item (the attribute's own span), once per item.
    for (const item of module.items) {
      if (item.kind === "FnDecl") continue;
      const attr = item.attributes?.find((a) => a.attr === "real_time");
      if (attr === undefined) continue;
      const what =
        item.kind === "StructDecl" ? `struct '${item.name}'`
        : item.kind === "EnumDecl" ? `enum '${item.name}'`
        : item.kind === "TraitDecl" ? `trait '${item.name}'`
        : item.kind === "ConstDecl" ? `constant '${item.name}'`
        : item.kind === "ImplDecl" ? "an impl block"
        : item.kind === "ExtDecl" ? "an ext block"
        : item.kind === "ExternDecl" ? "an extern declaration"
        : item.kind === "ImportDecl" ? "an import"
        : "this item";
      this.error(
        `#[real_time] rides functions, not ${what} — the mark states a function's runtime law (the body and everything it calls allocate nothing), and only a function's body can carry it`,
        attr.span,
        "E0308",
      );
    }

    // The gate (step 3's mark scan, pulled ahead of the work): with no FnDecl
    // actually carrying `#[real_time]`, the marks map below stays empty and
    // step 3 can produce no refusal — so the per-function AST walk (step 1)
    // and the call-graph fixpoint (step 2) are pure waste. The zero-mark
    // compile — every program that never writes the attribute — pays only
    // the misplaced-attribute item loop above and this scan, which reads the
    // declarations' attribute arrays alone (no body walks).
    const marks = new Map<number, string>();
    for (const [name, decl] of this.fnDecls) {
      const attr = decl.attributes?.find((a) => a.attr === "real_time");
      if (attr === undefined) continue;
      marks.set(decl.span.start, name);
    }
    if (marks.size === 0) return;

    // Step 1: per-function direct shapes + call edges, one AST walk each.
    const sites = new Map<string, RtSite[]>();
    for (const [name, decl] of this.fnDecls) {
      sites.set(name, this.realTimeSitesOf(decl));
    }

    // Step 2: the dirty fixpoint — direct shapes seed, edges propagate.
    const dirty = new Set<string>();
    const callers = new Map<string, string[]>();
    for (const [name, fnsites] of sites) {
      if (fnsites.some((s) => s.direct)) dirty.add(name);
      for (const s of fnsites) {
        if (s.target === undefined) continue;
        let list = callers.get(s.target);
        if (list === undefined) callers.set(s.target, (list = []));
        list.push(name);
      }
    }
    const work = [...dirty];
    while (work.length > 0) {
      const fn = work.pop()!;
      for (const caller of callers.get(fn) ?? []) {
        if (!dirty.has(caller)) {
          dirty.add(caller);
          work.push(caller);
        }
      }
    }

    // Step 3: the marked functions, in declaration order, one refusal each.
    // A generic's instances share the template's spans — the map (built at
    // the gate above) keeps the LAST registration per span (the checked
    // instance, whose body carries the instantiation's own call records), so
    // the mark reports once per template and reads the checked body.
    for (const [, name] of marks) {
      const decl = this.fnDecls.get(name)!;
      const fnsites = sites.get(name) ?? [];
      const bad = fnsites
        .filter((s) => s.direct || (s.target !== undefined && dirty.has(s.target)))
        .sort((a, b) => a.span.start - b.span.start)[0];
      if (bad === undefined) continue;
      if (bad.direct) {
        this.error(
          `#[real_time] function '${decl.name}' allocates: its own body builds ${bad.what} — a real-time function and everything it calls must allocate nothing and grow nothing (the audio-callback law: the audio thread cannot construct, grow or build a string; compute into preallocated buffers instead)`,
          bad.span,
          "E0308",
        );
      } else {
        const chain = this.realTimeChain(bad.target!, sites, dirty);
        this.error(
          `#[real_time] function '${decl.name}' allocates: this call to '${bad.written}' ${chain} — a real-time function and everything it calls must allocate nothing and grow nothing (the audio-callback law: the audio thread cannot construct, grow or build a string; compute into preallocated buffers instead)`,
          bad.span,
          "E0308",
        );
      }
    }
  }

  /**
   * The chain a refusal names: from the call's target, follow first-dirty
   * edges (in source order) until a function with a DIRECT shape —
   * dirtiness only ever originates there, so the walk always lands.
   * Answers "reaches 'makeWave', which builds ..." for a direct callee and
   * "reaches 'makeWave' through 'shape', which builds ..." when the
   * allocation sits one hop deeper — the intermediate hops named so the
   * reader can walk the same path the proof took.
   */
  realTimeChain(target: string, sites: Map<string, RtSite[]>, dirty: Set<string>): string {
    const hops: string[] = [target];
    const visited = new Set<string>([target]);
    let cur = target;
    for (;;) {
      const fnsites = sites.get(cur) ?? [];
      const direct = fnsites.find((s) => s.direct);
      if (direct !== undefined) {
        const intermediates = hops.slice(1, -1);
        const via = intermediates.length === 0 ? "" : ` through ${intermediates.map((h) => `'${h}'`).join(" then ")}`;
        return `reaches '${cur}'${via}, which builds ${direct.what}`;
      }
      const next = fnsites
        .filter((s) => !s.direct && s.target !== undefined && dirty.has(s.target) && !visited.has(s.target))
        .sort((a, b) => a.span.start - b.span.start)[0];
      if (next === undefined || next.target === undefined) {
        // Unreachable in a converged fixpoint (dirtiness originates at a
        // direct shape); answer conservatively rather than loop.
        return `'${cur}' (whose allocation the proof traced)`;
      }
      visited.add(next.target);
      hops.push(next.target);
      cur = next.target;
    }
  }

  /** One function's direct shapes and call edges, in source order. */
  realTimeSitesOf(decl: FnDecl): RtSite[] {
    const out: RtSite[] = [];
    const push = (site: RtSite): void => {
      out.push(site);
    };
    const walkExpr = (expr: Expr): void => {
      if (expr.kind === "ErrorExpr") return;
      // The heap shapes keyed by the resolution records, read before the
      // structural walk so a site records once.
      if (this.dynUpcasts.has(expr)) {
        push({ direct: true, span: expr.span, what: "a 'dyn Trait' box (the vtable object)" });
        return;
      }
      if (this.showCalls.has(expr)) {
        push({ direct: true, span: expr.span, what: "a Show rendering (builds the display string)" });
        return;
      }
      if (this.fnValues.has(expr)) {
        push({ direct: true, span: expr.span, what: "a fn value (the zero-capture closure object)" });
        return;
      }
      switch (expr.kind) {
        case "IntLitExpr":
        case "FloatLitExpr":
        case "BoolLitExpr":
        case "CharLitExpr":
        case "StringLitExpr":
        case "BytesLitExpr":
        case "UnitLitExpr":
          return; // static literals allocate nothing (the pool is immortal)
        case "ComptimeExpr":
          return; // folded at compile time; nothing rides the runtime
        case "InterpStringExpr": {
          if (expr.parts.some((p) => p.kind === "expr")) {
            push({ direct: true, span: expr.span, what: "a string template (one concatenation allocation)" });
          }
          return;
        }
        case "IdentExpr":
        case "PathExpr":
          if (expr.kind === "PathExpr" && this.variantCtorValues.has(expr)) {
            push({ direct: true, span: expr.span, what: "a variant constructor as a value (the closure object)" });
          }
          return;
        case "UnaryExpr":
          walkExpr(expr.operand);
          return;
        case "BinaryExpr": {
          const t = this.typeOf.get(expr);
          if (
            expr.op === "+" &&
            t !== undefined &&
            (t.kind === "prim" ? t.name === "string" : t.kind === "bytes")
          ) {
            push({ direct: true, span: expr.span, what: t.kind === "bytes" ? "a Bytes concatenation" : "a string concatenation" });
            return;
          }
          walkExpr(expr.left);
          walkExpr(expr.right);
          return;
        }
        case "FieldExpr": {
          if (this.methodValues.has(expr)) {
            push({ direct: true, span: expr.span, what: "a method value (the receiver-capturing closure object)" });
            return;
          }
          walkExpr(expr.object);
          return;
        }
        case "IndexExpr": {
          if (this.userIndexCalls.has(expr)) {
            // The user Index impl's synthesized get call: an ordinary edge.
            const synth = this.userIndexCalls.get(expr)!;
            this.recordCallSite(synth, push);
            return;
          }
          walkExpr(expr.object);
          for (const idx of expr.indices) walkExpr(idx);
          return;
        }
        case "SliceExpr": {
          // The overload reading (the Slice-position law's bracket range on
          // an `impl Index` type): the synthesized get call is an ordinary
          // call edge — its own allocation facts ride it, never the
          // string-slice sentence below.
          if (this.userSliceIndexCalls.has(expr)) {
            const synth = this.userSliceIndexCalls.get(expr)!;
            this.recordCallSite(synth, push);
            return;
          }
          const t = this.typeOf.get(expr.object);
          if (t !== undefined && t.kind === "prim" && t.name === "string") {
            push({ direct: true, span: expr.span, what: "a string slice (builds the substring)" });
            return;
          }
          walkExpr(expr.object);
          if (expr.start !== undefined) walkExpr(expr.start);
          if (expr.end !== undefined) walkExpr(expr.end);
          return;
        }
        case "RangeExpr":
          if (expr.start !== undefined) walkExpr(expr.start);
          if (expr.end !== undefined) walkExpr(expr.end);
          return;
        case "TryExpr":
          push({ direct: true, span: expr.span, what: "a '?' propagation (builds the failure variant on the error path)" });
          walkExpr(expr.expr);
          return;
        case "CastExpr": {
          const target = this.castCalls.get(expr);
          if (target !== undefined) {
            const sig = this.functions.get(target);
            if (sig?.extern !== undefined) {
              push({ direct: true, span: expr.span, what: `a 'From' conversion through the extern '${target}' (the host side is outside this proof)` });
              return;
            }
            push({ direct: false, span: expr.span, what: "a From conversion", target, written: "as" });
            return;
          }
          walkExpr(expr.expr);
          return;
        }
        case "StructLitExpr": {
          if (!realTimeStructLiteralIsValue(expr, this.typeOf.get(expr))) {
            const t = this.typeOf.get(expr);
            const named = t !== undefined && t.kind === "struct" ? ` ('${typeName(t)}')` : "";
            push({ direct: true, span: expr.span, what: `a heap struct${named} literal` });
            return;
          }
          for (const field of expr.fields) walkExpr(field.value);
          if (expr.base !== undefined) walkExpr(expr.base);
          return;
        }
        case "TupleExpr":
          for (const e of expr.elems) walkExpr(e);
          return;
        case "ArrayLitExpr":
          push({ direct: true, span: expr.span, what: "an array literal (builds the element buffer)" });
          return;
        case "MapLitExpr":
          push({ direct: true, span: expr.span, what: "a map literal (builds the table)" });
          return;
        case "SetLitExpr":
          push({ direct: true, span: expr.span, what: "a set literal (builds the table)" });
          return;
        case "ClosureExpr":
          push({ direct: true, span: expr.span, what: "a closure env object (name the callback as a function instead)" });
          return;
        case "BlockExpr":
          for (const stmt of expr.stmts) walkStmt(stmt);
          if (expr.tail !== undefined) walkExpr(expr.tail);
          return;
        case "IfExpr":
          walkExpr(expr.cond);
          for (const stmt of expr.thenBranch.stmts) walkStmt(stmt);
          if (expr.thenBranch.tail !== undefined) walkExpr(expr.thenBranch.tail);
          if (expr.elseBranch !== undefined) walkExpr(expr.elseBranch);
          return;
        case "MatchExpr": {
          walkExpr(expr.scrutinee);
          for (const arm of expr.arms) {
            if (arm.guard !== undefined) walkExpr(arm.guard);
            walkExpr(arm.body);
          }
          return;
        }
        case "LoopExpr":
          for (const stmt of expr.body.stmts) walkStmt(stmt);
          if (expr.body.tail !== undefined) walkExpr(expr.body.tail);
          return;
        case "CallExpr": {
          // Default-argument fills lower at the call site: their shapes are
          // the caller's own.
          for (const fill of this.defaultArgs.get(expr) ?? []) walkExpr(fill);
          // The arguments and the callee expression are this body's shapes
          // too: a dirty edge or a heap shape inside an argument —
          // `print("x" + s)`, `cell.set(k, build())` — is the marked
          // function's own allocation exactly as much as one spelled in a
          // let init, and the walk must reach it for the fixpoint to see
          // the edge. The callee descends when it is itself an expression
          // that can carry shapes (a nested call, a field chain off one);
          // the plain name and path spellings carry none.
          for (const arg of expr.args) walkExpr(arg);
          if (expr.callee.kind !== "IdentExpr" && expr.callee.kind !== "PathExpr") {
            walkExpr(expr.callee);
          }
          this.recordCallSite(expr, push);
          return;
        }
        case "SpreadExpr":
          walkExpr(expr.expr);
          return;
      }
    };
    const walkStmt = (stmt: Stmt): void => {
      switch (stmt.kind) {
        case "LetStmt":
          walkExpr(stmt.init);
          // The early-exit block is part of the statement: a call or heap
          // shape inside `else { ... }` is the body's own.
          if (stmt.elseBlock !== undefined) walkExpr(stmt.elseBlock);
          return;
        case "AssignStmt": {
          const synthesized = this.userIndexAssignCalls.get(stmt);
          if (synthesized !== undefined) {
            this.recordCallSite(synthesized, push);
            return;
          }
          if (stmt.target.kind === "FieldTarget") walkExpr(stmt.target.object);
          if (stmt.target.kind === "IndexTarget") {
            walkExpr(stmt.target.object);
            for (const idx of stmt.target.indices) walkExpr(idx);
          }
          walkExpr(stmt.value);
          const opTarget = this.compoundAssignCalls.get(stmt);
          if (opTarget !== undefined) {
            const sig = this.functions.get(opTarget);
            if (sig?.extern !== undefined) {
              push({ direct: true, span: stmt.span, what: `an operator impl through the extern '${opTarget}' (the host side is outside this proof)` });
            } else {
              push({ direct: false, span: stmt.span, what: "an operator impl call", target: opTarget, written: "an operator" });
            }
          }
          // `+=` on a string-typed place is a concatenation allocation, the
          // compound spelling of the binary shape above.
          if (this.stringConcatAssigns.has(stmt)) {
            push({ direct: true, span: stmt.span, what: "a string concatenation" });
          }
          return;
        }
        case "WhileStmt":
          walkExpr(stmt.cond);
          for (const s of stmt.body.stmts) walkStmt(s);
          if (stmt.body.tail !== undefined) walkExpr(stmt.body.tail);
          return;
        case "ForStmt": {
          // The iteration law: a single-sequence loop over an array, Bytes,
          // a string, a set or a range reads live and allocates nothing (the
          // pinned no-snapshot law). The pair forms refuse: a map's entry
          // pair and the zip form's per-iteration tuple are heap shapes.
          const pairs = stmt.destructure !== undefined || stmt.second !== undefined || stmt.iterable.kind === "expr" && this.typeOf.get(stmt.iterable.expr)?.kind === "map";
          if (pairs) {
            push({ direct: true, span: stmt.span, what: "a pair-form loop (the entry pair is a heap tuple)" });
            return;
          }
          if (stmt.iterable.kind === "range") {
            if (stmt.iterable.start !== undefined) walkExpr(stmt.iterable.start);
            if (stmt.iterable.end !== undefined) walkExpr(stmt.iterable.end);
          } else {
            walkExpr(stmt.iterable.expr);
          }
          for (const s of stmt.body.stmts) walkStmt(s);
          if (stmt.body.tail !== undefined) walkExpr(stmt.body.tail);
          return;
        }
        case "ReturnStmt":
          if (stmt.value !== undefined) walkExpr(stmt.value);
          return;
        case "BreakStmt":
          if (stmt.value !== undefined) walkExpr(stmt.value);
          return;
        case "ContinueStmt":
          return;
        case "DeferStmt":
          walkStmt(stmt.stmt);
          return;
        case "ExprStmt":
          walkExpr(stmt.expr);
          return;
      }
    };
    for (const stmt of decl.body.stmts) walkStmt(stmt);
    if (decl.body.tail !== undefined) walkExpr(decl.body.tail);
    return out;
  }

  /**
   * One call site's classification, mirroring the lowerer's dispatch order
   * (variadic, builtin, method, indirect, enum ctor, generic, overload,
   * plain name): a builtin consults the clean-kind set, a direct module
   * call is an edge, an extern / fn-value call / dyn dispatch / unknown
   * shape refuses at the site.
   */
  recordCallSite(expr: CallExpr, push: (s: RtSite) => void): void {
    const site = (direct: boolean, what: string, target?: string, written?: string): void => {
      push({ direct, span: expr.span, what, ...(target !== undefined ? { target } : {}), ...(written !== undefined ? { written } : {}) });
    };
    const edgeFor = (name: string, written: string): void => {
      const sig = this.functions.get(name);
      if (sig === undefined) {
        site(true, `a call to '${written}' the resolution records do not carry`);
        return;
      }
      if (sig.extern !== undefined) {
        site(true, `a call to the extern '${written}' (the host side is outside this proof)`);
        return;
      }
      site(false, "a call", name, written);
    };

    // Variadic: the gathered tail builds the rest array. The one refined
    // shape — exactly one spread argument — passes the borrowing view
    // through and builds nothing.
    const variadic = this.variadicCalls.get(expr);
    if (variadic !== undefined) {
      const refined = variadic.spreadArg !== undefined && expr.args.length === variadic.fixedCount + 1;
      if (!refined) {
        site(true, "a variadic call (gathers the rest parameter's array)");
        return;
      }
      edgeFor(variadic.target, this.callWrittenName(expr));
      return;
    }
    const builtin = this.builtinCalls.get(expr);
    if (builtin !== undefined) {
      if (builtin.kind === "enum_method") {
        if (builtin.enumMethod !== undefined && !CLEAN_ENUM_METHODS.has(builtin.enumMethod)) {
          site(true, builtinRefusalNoun("enum_method"));
        }
        return;
      }
      if (!CLEAN_BUILTIN_KINDS.has(builtin.kind)) {
        site(true, builtinRefusalNoun(builtin.kind));
      }
      return;
    }
    if (this.dynMethodCalls.has(expr)) {
      site(true, "a dyn dispatch (the target method is a runtime choice; a Self-returning requirement builds a fresh box)");
      return;
    }
    if (this.fnCalls.has(expr)) {
      site(true, "an indirect call through a fn value (the callee is a runtime value)");
      return;
    }
    const callee = expr.callee;
    const written = this.callWrittenName(expr);
      const ctor = this.enumCtors.get(expr);
      if (ctor !== undefined) {
        if (ctor.def.inline === true) return; // an inline enum's value is a group — never allocated
        site(true, `a boxed enum variant ('${written}')`);
        return;
      }
      const method = this.methodCalls.get(expr);
      if (method !== undefined) {
        edgeFor(method, written);
        return;
      }
      const generic = this.genericCalls.get(expr);
      if (generic !== undefined) {
        edgeFor(generic, written);
        return;
      }
      const overload = this.overloadCalls.get(expr);
      if (overload !== undefined) {
        edgeFor(overload, written);
        return;
      }
    if (callee.kind === "IdentExpr") {
      edgeFor(callee.name, written);
      return;
    }
    site(true, `a call to '${written}' (the callee shape carries no body this compile proves over)`);
  }

  /** The callee's spelling as written, for the message. */
  callWrittenName(expr: CallExpr): string {
    const callee = expr.callee;
    if (callee.kind === "IdentExpr") return callee.name;
    if (callee.kind === "PathExpr") return callee.segments.join(".");
    if (callee.kind === "FieldExpr") {
      const obj = callee.object;
      const base = obj.kind === "IdentExpr" ? obj.name
        : obj.kind === "FieldExpr" ? `${this.callWrittenName({ ...expr, callee: obj } as CallExpr)}`
        : "<...>";
      return `${base}.${callee.field}`;
    }
    return "<call>";
  }
};
}

/** Whether a struct literal's type is the value-struct (never-heap) layout. */
function realTimeStructLiteralIsValue(expr: StructLitExpr, type: import("../types.js").RhoType | undefined): boolean {
  if (type === undefined) return false;
  return isValueStruct(type);
}
