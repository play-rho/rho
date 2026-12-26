/**
 * Text rendering of the build and run reports (`rho build --report`,
 * `rho run --report`) and of the previous-report comparison (`rho build
 * --report=<file> --compare <prev>`).
 *
 * The formats are machine-stable: every fact sits on a line with a fixed
 * prefix (`fn `, `rt `, `counters `, `cmp `, ...), so a script — or the
 * comparison itself — can parse one report without knowing the module. The
 * numbers come from the compiler's `EmitReport` (byte-exact against the
 * emitted sections) and from the instrumented module's counter table; this
 * module only formats and diff-folds them.
 */

// The module/offset map rides the compiler's light host face: a report
// renders without loading the compile pipeline.
import { moduleAtOffset } from "@play-rho/compiler/host";
import type { EmitReport, ProjectModuleInfo, VectorizeReport } from "@play-rho/compiler";

/** The lines a comparison parses out of a previous build report. */
function parseReportSizes(text: string): Map<string, number> {
  const sizes = new Map<string, number>();
  for (const line of text.split("\n")) {
    // `fn <name> <bytes> bytes; ...` and `rt <name> <bytes> bytes` — the
    // per-function lines, build report and comparison alike.
    const m = /^(?:fn|rt) (\S+) (\d+) bytes/.exec(line);
    if (m !== null) {
      sizes.set(m[1]!, Number(m[2]));
    }
  }
  return sizes;
}

/** Total bytes over one kind's entries ("user functions", "runtime helpers"). */
function kindBytes(report: EmitReport, kind: "user" | "runtime" | "start"): { bodies: number; bytes: number } {
  const rows = report.functions.filter((f) => f.kind === kind);
  return { bodies: rows.length, bytes: rows.reduce((sum, f) => sum + f.bodyBytes, 0) };
}

/**
 * The whole build report as one markdown-plain text block. `unitPaths`
 * carries the compilation's source files in load order (a single-file build
 * has exactly one); `moduleOfOffset` resolves a function's declaration
 * offset onto a unit — a project build maps it through the loaded modules,
 * and a function with no declaration span (a closure body) lands in the
 * compiler-generated bucket when any exists.
 */
export function renderBuildReport(
  report: EmitReport,
  ctx: { source: string; output: string; unitPaths: string[]; moduleOfOffset: ((offset: number) => number | undefined) | undefined },
): string {
  const lines: string[] = [];
  lines.push(`build report for ${ctx.source} -> ${ctx.output}`);
  lines.push(
    `module ${report.moduleBytes} bytes; code section ${report.codeSectionBytes} bytes in ${report.functions.length} bodies; ` +
      `data section ${report.dataSectionBytes} bytes`,
  );
  lines.push(
    `string pool ${report.stringPoolEntries} literals, ${report.stringPoolBytes} bytes` +
      (report.stringPoolPruned !== undefined
        ? ` (pruned ${report.stringPoolPruned.entries} literals, ${report.stringPoolPruned.bytes} bytes)`
        : ""),
  );
  lines.push(
    report.imports.length > 0
      ? `imports ${report.imports.length}: ${report.imports.join(", ")}`
      : "imports 0",
  );
  lines.push(
    `externs kept ${report.externsKept.length}${report.externsKept.length > 0 ? `: ${report.externsKept.join(", ")}` : ""}, ` +
      `dropped ${report.externsDropped.length}${report.externsDropped.length > 0 ? `: ${report.externsDropped.join(", ")}` : ""}`,
  );
  lines.push(
    report.dropped.length > 0
      ? `tree-shaken ${report.dropped.length}: ${report.dropped.join(", ")}`
      : "tree-shaken 0",
  );
  // The `rho_debug` section's weight against the code section, when the
  // build carries one (the instrumented build's step-hook map, the
  // coverage build's statement map, or both). A measurement, not a gate:
  // the encoding law keeps the payload to the kept functions' frames with
  // each local recorded once, so the number names what debugging this
  // build costs on top of its code.
  if (report.debugSection !== undefined) {
    const d = report.debugSection;
    lines.push(
      `rho_debug section ${d.bytes} bytes (${d.frames} frames, ${d.locals} locals, ${d.steps} steps) ` +
        `against code section ${report.codeSectionBytes} bytes`,
    );
  }
  lines.push("");

  const user = kindBytes(report, "user");
  const runtime = kindBytes(report, "runtime");
  const start = kindBytes(report, "start");
  lines.push(`user functions (${user.bodies} bodies, ${user.bytes} bytes)`);
  for (const f of report.functions) {
    if (f.kind !== "user") continue;
    lines.push(`fn ${f.name} ${f.bodyBytes} bytes; kept: ${f.keptChain?.join(" -> ") ?? ""}`);
  }
  lines.push(`runtime helpers (${runtime.bodies} bodies, ${runtime.bytes} bytes)`);
  for (const f of report.functions) {
    if (f.kind !== "runtime") continue;
    lines.push(`rt ${f.name} ${f.bodyBytes} bytes`);
  }
  lines.push(`start wrapper (${start.bodies} bodies, ${start.bytes} bytes)`);
  for (const f of report.functions) {
    if (f.kind !== "start") continue;
    lines.push(`rt ${f.name} ${f.bodyBytes} bytes`);
  }
  lines.push("");

  // Per-unit aggregation over the user functions: a multi-file build
  // resolves each declaration offset onto the unit that declares it (a
  // function with no declaration span — a closure body — lands in the
  // compiler-generated bucket when any exists); a single-unit build has one
  // unit and everything is its. Runtime helpers are the runtime's own code
  // and stay unattributed.
  const perUnit = new Map<number, { bodies: number; bytes: number }>();
  const generated = { bodies: 0, bytes: 0 };
  const singleUnit = ctx.unitPaths.length === 1;
  for (const f of report.functions) {
    if (f.kind !== "user") continue;
    let unit: number | undefined;
    if (singleUnit) {
      unit = 0;
    } else if (ctx.moduleOfOffset !== undefined && f.declOffset !== undefined) {
      unit = ctx.moduleOfOffset(f.declOffset);
    }
    const bucket = unit !== undefined ? perUnit.get(unit) ?? { bodies: 0, bytes: 0 } : generated;
    if (unit !== undefined && !perUnit.has(unit)) perUnit.set(unit, bucket);
    bucket.bodies += 1;
    bucket.bytes += f.bodyBytes;
  }
  lines.push(`units (user code only) ${ctx.unitPaths.length}`);
  for (let i = 0; i < ctx.unitPaths.length; i++) {
    const bucket = perUnit.get(i) ?? { bodies: 0, bytes: 0 };
    lines.push(`unit ${ctx.unitPaths[i]!}: ${bucket.bodies} bodies, ${bucket.bytes} bytes`);
  }
  if (generated.bodies > 0) {
    lines.push(`unit (compiler-generated): ${generated.bodies} bodies, ${generated.bytes} bytes`);
  }
  lines.push("");

  // The data section's blocks: the analyzer's per-data-block view, each
  // line naming the kept functions that root the block (the `why:` answer
  // follows those names to their full keep chains). A block no function
  // roots prints without the roots clause — the build's own law keeps it.
  if (report.dataBlocks.length > 0) {
    lines.push(`data blocks ${report.dataBlocks.length}`);
    for (const block of report.dataBlocks) {
      lines.push(
        `data ${block.kind} @${block.addr} ${block.bytes} bytes` +
          (block.roots.length > 0 ? `; roots: ${block.roots.join(", ")}` : ""),
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}

/**
 * The `rho build --report=why:<symbol>` answer: the chain of reasons the
 * build kept one item. The symbol names a kept function (by its IR name,
 * or by a `unit/leaf` spelling whose tail matches the IR name —
 * `std/json.parse` resolves to the IR's `json.parse`), a tree-shaken
 * function, or a data block (matched through its roots). Everything else
 * is a refusal naming what the report holds.
 */
export function renderWhyReport(report: EmitReport, symbol: string): string {
  const lines: string[] = [];
  const tail = symbol.includes("/") ? symbol.slice(symbol.lastIndexOf("/") + 1) : symbol;
  const byName = (name: string): { kind: "user" | "runtime" | "start"; bodyBytes: number; chain?: string[] } | undefined => {
    const fn = report.functions.find((f) => f.name === name);
    if (fn === undefined) return undefined;
    return { kind: fn.kind, bodyBytes: fn.bodyBytes, ...(fn.keptChain !== undefined ? { chain: fn.keptChain } : {}) };
  };
  const kept = byName(symbol) ?? byName(tail);
  if (kept !== undefined) {
    lines.push(`why ${symbol}`);
    lines.push(`fn ${kept.kind === "user" ? symbol : kept.kind} ${kept.bodyBytes} bytes`);
    if (kept.chain !== undefined) {
      lines.push(`kept: ${kept.chain.join(" -> ")}`);
    } else {
      lines.push("kept: the demand-included runtime machinery (the code section's inclusion set, no keep chain)");
    }
    return lines.join("\n");
  }
  if (report.dropped.includes(symbol) || report.dropped.includes(tail)) {
    const name = report.dropped.includes(symbol) ? symbol : tail;
    lines.push(`why ${symbol}`);
    lines.push(
      `${name} was tree-shaken: no kept root reaches it — the module's roots are the program entry (main), the pub exports, the library link imports, and the rooted hook families.`,
    );
    return lines.join("\n");
  }
  const block = report.dataBlocks.find((b) => b.roots.includes(symbol) || b.roots.includes(tail));
  if (block !== undefined) {
    const root = block.roots.find((r) => r === symbol || r === tail)!;
    const keptRoot = byName(root);
    lines.push(`why ${symbol}`);
    lines.push(`data ${block.kind} @${block.addr} ${block.bytes} bytes; rooted by ${root}`);
    if (keptRoot?.chain !== undefined) {
      lines.push(`kept: ${keptRoot.chain.join(" -> ")}`);
    } else {
      lines.push(`kept: ${root} is in the module's inclusion set (a demand-included runtime helper, no keep chain)`);
    }
    return lines.join("\n");
  }
  lines.push(
    `no kept item named '${symbol}' in this build's report — the report carries ${report.functions.filter((f) => f.kind === "user").length} kept functions, ${report.dropped.length} tree-shaken, and ${report.dataBlocks.length} data blocks; spell a function's IR name (or unit/leaf form) to follow one.`,
  );
  return lines.join("\n");
}

/** The run report's rows: one instrumented function's three counters. */
export interface RunCounters {
  funcs: string[];
  /** Parallel to `funcs`: allocations, dups, drops. */
  counts: [number, number, number][];
}

/**
 * The run report as text — the exit-time live-object count and, for every
 * instrumented function that moved a counter, its allocation/dup/drop
 * counts in table order. Functions whose whole row stayed zero collapse
 * into one `quiet` line; a run that touched nothing at all prints one
 * `counters none`.
 */
export function renderRunReport(label: string, liveObjects: number, counters: RunCounters): string {
  const lines: string[] = [];
  lines.push(`run report for ${label}`);
  lines.push(`live objects at exit: ${liveObjects}`);
  let quiet = 0;
  for (const [i, [allocs, dups, drops]] of counters.counts.entries()) {
    if (allocs === 0 && dups === 0 && drops === 0) {
      quiet += 1;
      continue;
    }
    lines.push(`counters ${counters.funcs[i]} ${allocs} ${dups} ${drops}`);
  }
  // Every row quiet collapses to the one `counters none` line — the quiet
  // tally only matters when something did move.
  if (quiet > 0 && quiet < counters.counts.length) lines.push(`quiet ${quiet}`);
  if (quiet === counters.counts.length) lines.push("counters none");
  return lines.join("\n");
}

/**
 * The previous-report comparison as text: per-function byte deltas (changed
 * functions first, by name), then the functions the new build added or
 * removed, with the code-section totals on the header line. Only movement
 * is listed — an unchanged module says so in one line.
 */
export function renderComparison(prevPath: string, prevText: string, report: EmitReport): string {
  const prev = parseReportSizes(prevText);
  const next = new Map<string, number>();
  for (const f of report.functions) next.set(f.name, f.bodyBytes);
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  let prevTotal = 0;
  for (const [name, bytes] of prev) {
    prevTotal += bytes;
    const now = next.get(name);
    if (now === undefined) {
      removed.push(`gone ${name} (was ${bytes} bytes)`);
    } else if (now !== bytes) {
      const delta = now - bytes;
      changed.push(`cmp ${name} ${bytes} -> ${now} (${delta >= 0 ? "+" : ""}${delta})`);
    }
  }
  let nextTotal = 0;
  for (const [name, bytes] of next) {
    nextTotal += bytes;
    if (!prev.has(name)) added.push(`new ${name} ${bytes} bytes`);
  }
  changed.sort();
  added.sort();
  removed.sort();
  const totalDelta = nextTotal - prevTotal;
  const lines: string[] = [];
  lines.push(
    `compare against ${prevPath}: per-function bytes ${prevTotal} -> ${nextTotal} (${totalDelta >= 0 ? "+" : ""}${totalDelta}); ` +
      `code section ${report.codeSectionBytes} bytes`,
  );
  lines.push(...changed, ...added, ...removed);
  if (changed.length === 0 && added.length === 0 && removed.length === 0) {
    lines.push("no per-function byte changes");
  }
  return lines.join("\n");
}

/**
 * The unit resolver a project build report uses: each function's
 * declaration offset maps onto the loaded module whose span covers it
 * (composite-source offsets — see `moduleAtOffset`). A function the map
 * cannot place (or a build with no module list) resolves to undefined.
 */
export function moduleUnitOf(
  modules: ProjectModuleInfo[] | undefined,
): ((offset: number) => number | undefined) | undefined {
  if (modules === undefined || modules.length === 0) return undefined;
  return (offset: number) => {
    const at = moduleAtOffset(modules, offset);
    return modules.indexOf(at);
  };
}

/**
 * The loop vectorizer's per-loop remarks (`rho build --vectorize-report`,
 * or the `[build] vectorize-report` key): one line per candidate loop —
 * the loops that vectorized with their window width, lane family and
 * shape (plus, when the recognizer's guard admission discharged proven
 * stretch guards, the receiver count they carried — `guards=N`), and the
 * loops that stayed scalar with the reason. Machine-stable like the size
 * report's lines: every fact sits on a `vec ` line with fixed fields, so a
 * script can parse it without knowing the module.
 */
export function renderVectorizeReport(report: VectorizeReport | undefined): string {
  if (report === undefined || report.remarks.length === 0) {
    return "vectorization report: no candidate loops";
  }
  const lines: string[] = [];
  for (const rem of report.remarks) {
    const at = rem.span !== undefined ? ` @${rem.span.start}` : "";
    if (rem.vectorized) {
      const guards = rem.guardsDischarged !== undefined ? ` guards=${rem.guardsDischarged}` : "";
      lines.push(`vec ${rem.fn}${at} vectorized width=${rem.width} family="${rem.family}" shape=${rem.shape}${guards}`);
    } else {
      lines.push(`vec ${rem.fn}${at} scalar reason="${rem.reason}"`);
    }
  }
  return lines.join("\n");
}
