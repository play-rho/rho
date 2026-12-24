/**
 * The analysis job's parsed-module supply (`AnalysisIo.parsedModules`): the
 * loader consults the session cache before it parses, and records its own
 * fresh parses into it, so a keystroke re-analyzes the whole import closure
 * but re-parses only the units whose text moved. The laws under test, each
 * through the real `runAnalysis` over a real project with a counting cache:
 *
 * - the first analysis records every loaded unit; the keystroke's
 *   re-analysis (the root's text changed, every import the same) records
 *   none of them, and publishes exactly what a fresh run publishes — the
 *   parse is skipped, the check still runs;
 * - an edited import invalidates exactly itself: the changed unit
 *   re-parses (one new record), every other unit rides the cache, and the
 *   edit's own findings appear — the importer's publish and the imported
 *   file's group both refresh;
 * - the dependents flow (a root whose text did not move re-analyzing
 *   because an import changed) rides the same cache: only the moved unit
 *   re-parses;
 * - the cache is bounded: past the capacity, insertion order evicts — the
 *   same law every session cache here carries.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runAnalysis, createParsedModuleCache, type AnalysisIo, type AnalysisSpec } from "../src/analysisJob.js";
import type { ParsedModuleCache, ParsedModuleEntry, ProjectOptions } from "@play-rho/compiler";

/** A counting cache over the supply interface, for the laws' assertions. */
function countingCache(): ParsedModuleCache & { puts: string[] } {
  const store = new Map<string, ParsedModuleEntry>();
  return {
    puts: [],
    get(path: string): ParsedModuleEntry | undefined {
      return store.get(path);
    },
    put(path: string, entry: ParsedModuleEntry): void {
      this.puts.push(path);
      store.set(path, entry);
    },
  };
}

/** An in-memory resolver over a map of file name -> source, spelled the way
 * the real hosts spell it: the compiler hands the candidate path AS WRITTEN
 * (relative to the importing file's directory) and the host joins it; a
 * `mod.rho` probe answers the whole directory module, each unit named by its
 * joined display path, exactly what a disk host enumerates. */
function files(map: Record<string, string>): NonNullable<ProjectOptions["resolve"]> {
  return (path, importingFile) => {
    const baseDir = importingFile.slice(0, Math.max(importingFile.lastIndexOf("/"), 0));
    const name = `${baseDir}/${path.replace(/^\.\//, "")}`;
    const cut = name.lastIndexOf("/");
    if (cut === -1 || name.slice(cut + 1) !== "mod.rho") return map[name] ?? null;
    const dir = name.slice(0, cut + 1);
    const entry = map[name];
    if (entry === undefined) return null;
    const unitNames = Object.keys(map)
      .filter((n) => n.startsWith(dir) && n !== name && !n.endsWith(".test.rho") && !n.slice(dir.length).includes("/"))
      .sort();
    return {
      entry: name,
      files: [{ path: name, source: entry }, ...unitNames.map((n) => ({ path: n, source: map[n]! }))],
    };
  };
}

const ROOT = (call: string) => [
  'import "util";',
  'import "shapes";',
  "",
  `fn main() -> i32 {`,
  `  ${call}`,
  "}",
  "",
].join("\n");

const UTIL_OK = "pub fn twice(x: i32) -> i32 {\n  x * 2\n}\n";
const UTIL_BROKEN = "pub fn twice(x: i32) -> i32 {\n  thrice(x)\n}\n";

function projectMap(utilText: string): Record<string, string> {
  return {
    "/p/main.rho": ROOT("util.twice(21) + shapes.area(2, 3)"),
    "/p/util.rho": utilText,
    // A directory module: the entry and its sibling unit share ONE
    // namespace — the entry calls the sibling's `scale` bare, no import.
    "/p/shapes/mod.rho": "pub fn area(w: i32, h: i32) -> i32 {\n  scale(w * h)\n}\n",
    "/p/shapes/geom.rho": "pub fn scale(x: i32) -> i32 {\n  x * 100\n}\n",
  };
}

function specFor(rootPath: string, rootText: string): AnalysisSpec {
  return { rootPath, rootText, lintAll: false };
}

function ioFor(resolve: NonNullable<ProjectOptions["resolve"]>, parsedModules?: ParsedModuleCache): AnalysisIo {
  return {
    resolve,
    onServe: () => {},
    ...(parsedModules !== undefined ? { parsedModules } : {}),
    checkpoint: () => {},
  };
}

/** The publish's shape a cached run must reproduce exactly. */
function publishShape(result: ReturnType<typeof runAnalysis>) {
  if (result.status !== "ok") return result.status;
  return {
    published: result.published.map((d) => [d.message, d.start, d.end, d.code]),
    groups: result.importedGroups.map((g) => [g.path, g.diagnostics.length]),
    diagnostics: result.state.diagnostics.length,
    items: result.state.module.items.length,
    modules: result.state.project?.modules.length ?? -1,
    functions: result.state.analysis?.functions.size ?? -1,
  };
}

describe("the analysis job's parsed-module supply", () => {
  it("the first analysis records every unit and the keystroke's re-analysis parses none", () => {
    const map = projectMap(UTIL_OK);
    const resolve = files(map);
    const cache = countingCache();
    const first = runAnalysis(specFor("/p/main.rho", map["/p/main.rho"]!), ioFor(resolve, cache));
    assert.equal(first.status, "ok");
    assert.ok(cache.puts.includes("/p/util.rho"), "util.rho recorded");
    assert.ok(cache.puts.includes("/p/shapes/mod.rho"), "shapes/mod.rho recorded");
    assert.ok(cache.puts.includes("/p/shapes/geom.rho"), "shapes/geom.rho recorded");

    // The keystroke: the root's text changed, every import is the same text.
    const putsBefore = cache.puts.length;
    const second = runAnalysis(
      specFor("/p/main.rho", `${ROOT("util.twice(21) + shapes.area(2, 3)")}// k1\n`),
      ioFor(resolve, cache),
    );
    assert.equal(second.status, "ok");
    assert.deepEqual(cache.puts.slice(putsBefore), [], "no unit re-parsed");

    // The cached run publishes exactly what a fresh (cache-less) run does.
    const fresh = runAnalysis(
      specFor("/p/main.rho", `${ROOT("util.twice(21) + shapes.area(2, 3)")}// k1\n`),
      ioFor(resolve),
    );
    assert.deepEqual(publishShape(second), publishShape(fresh));
  });

  it("an edited import invalidates exactly itself and its findings refresh", () => {
    const resolve = files(projectMap(UTIL_OK));
    const broken = files(projectMap(UTIL_BROKEN));
    const cache = countingCache();
    const first = runAnalysis(specFor("/p/main.rho", ROOT("util.twice(21) + shapes.area(2, 3)")), ioFor(resolve, cache));
    assert.equal(first.status, "ok");
    const utilGroupBefore = first.importedGroups.find((g) => g.path === "/p/util.rho");
    // A clean unit publishes no group: the groups form per diagnostic, so
    // absence IS the clean state here.
    assert.ok(utilGroupBefore === undefined || utilGroupBefore.diagnostics.length === 0);

    // The import's text moved (an unsaved edit in the imported unit): its
    // unknown-name error must surface under its own file, and on the
    // importer's import line — the overlay-edit refresh law.
    const putsBefore = cache.puts.length;
    const second = runAnalysis(specFor("/p/main.rho", ROOT("util.twice(21) + shapes.area(2, 3)")), ioFor(broken, cache));
    assert.equal(second.status, "ok");
    assert.deepEqual(cache.puts.slice(putsBefore), ["/p/util.rho"], "only the edited unit re-parsed");
    const utilGroup = second.importedGroups.find((g) => g.path === "/p/util.rho");
    assert.ok(utilGroup !== undefined && utilGroup.diagnostics.length > 0, "the edit's finding publishes");
    assert.ok(
      second.published.some((d) => d.message.includes("util.rho")),
      "the import-line remap carries the edit's finding",
    );
  });

  it("the dependents flow (root unchanged, import moved) re-parses only the import", () => {
    const resolve = files(projectMap(UTIL_OK));
    const cache = countingCache();
    const rootText = ROOT("util.twice(21) + shapes.area(2, 3)");
    const first = runAnalysis(specFor("/p/main.rho", rootText), ioFor(resolve, cache));
    assert.equal(first.status, "ok");
    // The dependent's re-analysis: its own text did not move; the import's
    // did. Only the import re-parses — the root still parses fresh (its
    // nodes are the run's own objects), the rest of the closure rides the
    // cache.
    const broken = files(projectMap(UTIL_BROKEN));
    const putsBefore = cache.puts.length;
    const second = runAnalysis(specFor("/p/main.rho", rootText), ioFor(broken, cache));
    assert.equal(second.status, "ok");
    assert.deepEqual(cache.puts.slice(putsBefore), ["/p/util.rho"]);
    assert.ok(second.importedGroups.find((g) => g.path === "/p/util.rho")?.diagnostics.length === 1);
  });

  it("the cache is bounded: past the capacity, insertion order evicts", () => {
    const cache = createParsedModuleCache(3);
    const entry = (text: string): ParsedModuleEntry => ({
      source: text,
      ast: { kind: "Module", items: [], span: { start: 0, end: text.length } },
      diagnostics: [],
    });
    cache.put("/a", entry("a"));
    cache.put("/b", entry("b"));
    cache.put("/c", entry("c"));
    assert.equal(cache.size, 3);
    // A refreshed entry moves to the end of the eviction order.
    cache.put("/a", entry("a2"));
    cache.put("/d", entry("d"));
    assert.equal(cache.size, 3);
    assert.ok(cache.get("/a") !== undefined, "the refreshed entry survived");
    assert.ok(cache.get("/b") === undefined, "the oldest entry evicted");
    // The default capacity is the session cap.
    assert.equal(createParsedModuleCache().size, 0);
    const big = createParsedModuleCache();
    for (let i = 0; i < 260; i++) big.put(`/p/${i}`, entry(`t${i}`));
    assert.equal(big.size, 256);
  });
});
