/**
 * The pass pipeline's developer instrumentation: per-pass timing, IR dumps,
 * changed-shape summaries, the pass remark stream, and verify-each. Every
 * switch is off by default and the manager pays nothing when they are — the
 * dev controller is an optional argument the production compile never
 * builds, and the trace rides the same env-then-console.error channel the
 * incremental layer's trace uses (`incremental.ts`), so nothing here needs
 * a Node API and the browser bundle carries it harmlessly dormant.
 *
 * The env spellings:
 *
 * - `RHO_PIPELINE_TRACE=1` — per-pass timing, changed-shape summaries and
 *   the remark stream, printed to stderr after the pipeline ran;
 *   `=2` adds the IR text dump after every pass (and before the first).
 * - `RHO_PIPELINE_VERIFY_EACH=1` — after every pass, the shape invariants
 *   hold (and, once the RC insertion ran, the balance verifier holds too);
 *   a failing pass is named in the thrown error. This is the tripwire a
 *   planted pass bug hits — the shipped pipeline runs the verifier once, at
 *   the verify phase; verify-each narrows a regression to the pass that
 *   caused it.
 *
 * The structured form (`createPassDev` + `runPassPipeline`'s dev argument)
 * is what the manager tests drive; the env spellings are the shell-side
 * convenience over the same controller.
 */

import { walkInstrs, writerOf } from "./irwalk.js";
import type { IrInstr, IrModule } from "./ir.js";

/** The dev switches, all off by default. */
interface PassDevOptions {
  /** Per-pass wall timing (performance.now around each pass's run). */
  timing?: boolean;
  /** Per-pass changed-shape summaries: instruction counts by kind, before/after. */
  changed?: boolean;
  /** The IR text dump after every pass (and before the first). */
  dumps?: boolean;
  /**
   * Verify after every pass: the shape invariants always; the RC balance
   * once the insertion phase ran; the control-shape check on the passes
   * whose descriptors declare `rewritesControlFlow`. A failure throws
   * naming the pass.
   */
  verifyEach?: boolean;
}

/** One pass's dev record: what the pass cost and what it changed. */
interface PassDevRecord {
  /** The pass's registry name. */
  name: string;
  /** Wall milliseconds, when timing asked. */
  ms?: number;
  /** The instruction-kind deltas the pass left, when `changed` asked. */
  changed?: { kind: string; delta: number }[];
  /** The pass's own remarks (the remark stream), when it emitted any. */
  remarks?: string[];
  /** The IR text dump after the pass, when `dumps` asked. */
  dump?: string;
}

/** The dev report the controller collects: one record per ran pass. */
interface PassDevReport {
  passes: PassDevRecord[];
}

/** The controller the manager reads; `createPassDev` builds it. */
export interface PassDevController {
  /** The switches this controller was built with. */
  readonly options: PassDevOptions;
  /** The report under collection. */
  readonly report: PassDevReport;
  /** The pass remark stream: the manager's ctx.remark lands on the open record. */
  remark(text: string): void;
  /** Internal: open the current pass's record (the manager calls this). */
  _begin(name: string): void;
  /** Internal: close the current pass's record with its measurements. */
  _end(record: Omit<PassDevRecord, "name" | "remarks">): void;
}

/** The controller over one report: the manager's dev-side plumbing. */
export function createPassDev(options: PassDevOptions): PassDevController {
  const report: PassDevReport = { passes: [] };
  let current: PassDevRecord | undefined;
  return {
    options,
    report,
    _begin(name: string) {
      current = { name };
    },
    _end(measured) {
      if (current === undefined) return;
      report.passes.push({
        name: current.name,
        ...(measured.ms !== undefined ? { ms: measured.ms } : {}),
        ...(measured.changed !== undefined ? { changed: measured.changed } : {}),
        ...(current.remarks !== undefined ? { remarks: current.remarks } : {}),
        ...(measured.dump !== undefined ? { dump: measured.dump } : {}),
      });
      current = undefined;
    },
    /** The remark stream: the manager's ctx.remark lands on the open record. */
    remark(text: string) {
      if (current === undefined) return;
      current.remarks = current.remarks === undefined ? [text] : [...current.remarks, text];
    },
  };
}

/** The env reader, the incremental layer's spelling (browser-safe). */
function envValue(name: string): string {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return proc?.env?.[name] ?? "";
}

/**
 * The controller from the environment spellings, or undefined when every
 * switch is off — the shape `compileChecked` reads, so an uninstrumented
 * compile builds no controller at all.
 */
export function passDevFromEnv(): PassDevController | undefined {
  const trace = envValue("RHO_PIPELINE_TRACE");
  const verifyEach = envValue("RHO_PIPELINE_VERIFY_EACH") === "1";
  if (trace === "" && !verifyEach) return undefined;
  return createPassDev({
    timing: trace !== "",
    changed: trace !== "",
    dumps: trace === "2",
    verifyEach,
  });
}

/** The module's shape summary: function count, local count, instructions by kind. */
export function moduleShapeSummary(module: IrModule): { funcs: number; locals: number; byKind: Record<string, number> } {
  let locals = 0;
  const byKind: Record<string, number> = {};
  for (const fn of module.funcs) {
    locals += fn.locals.length;
    walkInstrs(fn.body, (instr) => {
      byKind[instr.k] = (byKind[instr.k] ?? 0) + 1;
    });
  }
  return { funcs: module.funcs.length, locals, byKind };
}

/** The kind deltas between two summaries, ascending by kind name. */
export function summaryDelta(
  before: { funcs: number; locals: number; byKind: Record<string, number> },
  after: { funcs: number; locals: number; byKind: Record<string, number> },
): { kind: string; delta: number }[] {
  const deltas: { kind: string; delta: number }[] = [];
  const kinds = new Set([...Object.keys(before.byKind), ...Object.keys(after.byKind)]);
  for (const kind of kinds) {
    const delta = (after.byKind[kind] ?? 0) - (before.byKind[kind] ?? 0);
    if (delta !== 0) deltas.push({ kind, delta });
  }
  deltas.sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
  return deltas;
}

/**
 * The instruction's JSON body with the `"k":"..."` member removed (the kind
 * is the dump line's prefix; a leading comma from the removal goes too).
 */
function stripKind(body: string): string {
  const stripped = body.replace(/"k":"[a-zA-Z]+",?/, "").replace(/\{,/, "{");
  return stripped === "{}" ? "{}" : stripped;
}

/** One indented dump line per instruction: the kind, then the JSON body. */
function dumpInstrs(instrs: IrInstr[], depth: number, out: string[]): void {
  const pad = "  ".repeat(depth);
  for (const instr of instrs) {
    // BigInt literals do not JSON-serialize; the dump spells them `42n`.
    const body = JSON.stringify(instr, (_key, value) =>
      typeof value === "bigint" ? `${value}n` : value,
    );
    out.push(`${pad}${instr.k} ${stripKind(body)}`);
    if (instr.k === "if") {
      out.push(`${pad}  then:`);
      dumpInstrs(instr.then, depth + 2, out);
      out.push(`${pad}  else:`);
      dumpInstrs(instr.else, depth + 2, out);
    } else if (instr.k === "while") {
      out.push(`${pad}  cond:`);
      dumpInstrs(instr.condInstrs, depth + 2, out);
      out.push(`${pad}  body:`);
      dumpInstrs(instr.body, depth + 2, out);
    } else if (instr.k === "switch") {
      for (const c of instr.cases) {
        out.push(`${pad}  case:`);
        dumpInstrs(c.body, depth + 2, out);
      }
      out.push(`${pad}  fallback:`);
      dumpInstrs(instr.fallback, depth + 2, out);
    } else if (instr.k === "blockScope") {
      dumpInstrs(instr.body, depth + 1, out);
    }
  }
}

/** The IR text dump: one function header per function, one line per instruction. */
export function dumpIr(module: IrModule): string {
  const out: string[] = [];
  for (const fn of module.funcs) {
    out.push(
      `fn ${fn.name} [${fn.params.length} params, ${fn.locals.length} locals] -> ${
        fn.wasmRet === "none" ? "()" : String(fn.wasmRet)
      }`,
    );
    dumpInstrs(fn.body, 1, out);
  }
  return out.join("\n");
}

/**
 * The ownership/shape invariants every emitted module holds. The checks are
 * the structural laws the walks and the emitter assume: the nested lists
 * are real arrays with no holes, every instruction names a known kind, the
 * slot references are integers inside the function's locals, the calls name
 * their arguments. A rewrite that spliced a list wrong shows up here as a
 * hole or a detached arm, with the function and instruction named.
 */
export function checkIrShape(module: IrModule): string | undefined {
  const fail = (fn: string, at: string, problem: string): string =>
    `${fn}: ${at}: ${problem}`;
  for (const fn of module.funcs) {
    const visit = (instrs: IrInstr[], where: string): string | undefined => {
      if (!Array.isArray(instrs)) return fail(fn.name, where, "the list is not an array");
      for (let i = 0; i < instrs.length; i++) {
        const instr = instrs[i]!;
        if (instr === undefined || instr === null) {
          return fail(fn.name, `${where}[${i}]`, "a hole in the instruction list (a bad splice)");
        }
        if (typeof instr.k !== "string") {
          return fail(fn.name, `${where}[${i}]`, `the instruction carries no kind`);
        }
        const slot = writerOf(instr);
        if (slot !== undefined && !Number.isInteger(slot)) {
          return fail(fn.name, `${where}[${i}]`, `the write target ${String(slot)} is not a local slot`);
        }
        if (slot !== undefined && slot >= fn.locals.length) {
          return fail(fn.name, `${where}[${i}]`, `the write target ${slot} names no declared local (${fn.locals.length} locals)`);
        }
        if (instr.k === "call") {
          if (typeof instr.func !== "string") {
            return fail(fn.name, `${where}[${i}]`, "the call names no function");
          }
          if (!Array.isArray(instr.args)) {
            return fail(fn.name, `${where}[${i}]`, "the call's arguments are not a list");
          }
        }
        if (instr.k === "dup" && !Number.isInteger(instr.src)) {
          return fail(fn.name, `${where}[${i}]`, "the dup names no source local");
        }
        if (instr.k === "while") {
          if (!Array.isArray(instr.condInstrs)) {
            return fail(fn.name, `${where}[${i}]`, "the loop carries no condition list");
          }
          if (!Array.isArray(instr.body)) {
            return fail(fn.name, `${where}[${i}]`, "the loop carries no body list");
          }
          const sub = visit(instr.condInstrs, `${where}[${i}].cond`) ?? visit(instr.body, `${where}[${i}].body`);
          if (sub !== undefined) return sub;
        } else if (instr.k === "if") {
          if (!Array.isArray(instr.then) || !Array.isArray(instr.else)) {
            return fail(fn.name, `${where}[${i}]`, "the branch is missing an arm");
          }
          const sub = visit(instr.then, `${where}[${i}].then`) ?? visit(instr.else, `${where}[${i}].else`);
          if (sub !== undefined) return sub;
        } else if (instr.k === "switch") {
          if (!Array.isArray(instr.cases) || !Array.isArray(instr.fallback)) {
            return fail(fn.name, `${where}[${i}]`, "the dispatch is missing an arm");
          }
          for (let c = 0; c < instr.cases.length; c++) {
            const sub = visit(instr.cases[c]!.body, `${where}[${i}].case${c}`);
            if (sub !== undefined) return sub;
          }
          const sub = visit(instr.fallback, `${where}[${i}].fallback`);
          if (sub !== undefined) return sub;
        } else if (instr.k === "blockScope") {
          if (!Array.isArray(instr.body)) {
            return fail(fn.name, `${where}[${i}]`, "the block carries no body list");
          }
          const sub = visit(instr.body, `${where}[${i}].block`);
          if (sub !== undefined) return sub;
        }
      }
      return undefined;
    };
    const problem = visit(fn.body, "body");
    if (problem !== undefined) return problem;
  }
  return undefined;
}

/**
 * The control-flow rewriters' extra shape check: the base invariants, plus
 * the loop-completeness law — every loop's condition survived the rewrite:
 * either at least one condition instruction (its comparison) or the
 * structured-SSA spelling, whose condition rides the carried header param
 * (`cond` names a declared local — the entry edge stores it and the loop
 * tail recomputes it, so the empty list is the legal shape the substrate
 * spells after the conversion dissolves the cond-list computation). A loop
 * rewrite that dropped a condition would still walk (the base check sees
 * lists), so the completeness law is the one that names it.
 */
export function checkControlShape(module: IrModule): string | undefined {
  const base = checkIrShape(module);
  if (base !== undefined) return base;
  const fail = (fn: string, at: string, problem: string): string =>
    `${fn}: ${at}: ${problem}`;
  for (const fn of module.funcs) {
    const visit = (instrs: IrInstr[], where: string): string | undefined => {
      for (let i = 0; i < instrs.length; i++) {
        const instr = instrs[i]!;
        if (instr.k === "while") {
          if (
            instr.condInstrs.length === 0 &&
            !(instr.cond >= 0 && instr.cond < fn.locals.length)
          ) {
            return fail(fn.name, `${where}[${i}]`, "the loop's condition is empty — a control-flow rewrite dropped it");
          }
          const sub = visit(instr.condInstrs, `${where}[${i}].cond`) ?? visit(instr.body, `${where}[${i}].body`);
          if (sub !== undefined) return sub;
        } else if (instr.k === "if") {
          const sub = visit(instr.then, `${where}[${i}].then`) ?? visit(instr.else, `${where}[${i}].else`);
          if (sub !== undefined) return sub;
        } else if (instr.k === "switch") {
          for (let c = 0; c < instr.cases.length; c++) {
            const sub = visit(instr.cases[c]!.body, `${where}[${i}].case${c}`);
            if (sub !== undefined) return sub;
          }
          const sub = visit(instr.fallback, `${where}[${i}].fallback`);
          if (sub !== undefined) return sub;
        } else if (instr.k === "blockScope") {
          const sub = visit(instr.body, `${where}[${i}].block`);
          if (sub !== undefined) return sub;
        }
      }
      return undefined;
    };
    const problem = visit(fn.body, "body");
    if (problem !== undefined) return problem;
  }
  return undefined;
}

/**
 * The trace lines the env spelling prints (the incremental trace's channel):
 * one line per pass, the dumps interleaved when the level asked for them.
 * The vectorizer's per-loop detail rides the compile result's
 * `vectorizeReport` (the public on-request report); the stream here carries
 * the pass-level summary.
 */
export function printPassDevReport(report: PassDevReport, print: (line: string) => void): void {
  for (const record of report.passes) {
    const parts: string[] = [];
    if (record.ms !== undefined) parts.push(`${record.ms.toFixed(2)}ms`);
    if (record.changed !== undefined && record.changed.length > 0) {
      parts.push(record.changed.map((c) => `${c.delta > 0 ? "+" : ""}${c.delta} ${c.kind}`).join(", "));
    }
    if (record.remarks !== undefined) parts.push(...record.remarks);
    print(`[pipeline] ${record.name}${parts.length > 0 ? ` — ${parts.join(" — ")}` : ""}`);
    if (record.dump !== undefined) {
      print(`[pipeline] ${record.name} dump:\n${record.dump}`);
    }
  }
}
