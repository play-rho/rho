/**
 * The parsed-module supply (`ProjectOptions.parsedModules`): the loader's
 * seam for hosts that re-resolve the same import closure on every reload —
 * the language server above all. The laws under test, each through the real
 * project driver with an in-memory resolver and a counting cache:
 *
 * - a validated hit replays the recorded parse: the second check over the
 *   same imports parses none of them (the cache records no new entry), and
 *   its diagnostics, module bases and import spans are exactly a fresh
 *   parse's — the spans/offsets law;
 * - a unit whose text moved invalidates exactly itself: the changed unit
 *   parses fresh (one new record), every other unit still rides the cache;
 * - a foreign entry is refused, never served: a recorded text that differs
   from the served one, or a recorded cfg vocabulary that differs from the
 *   build's, costs a fresh parse (the loader's second net over the host's
 *   own invalidation);
 * - the trust law's other face: an entry beside its exact text and this
 *   build's vocabulary is served as-is, whatever the recorded AST carries —
 *   spans past the file's end and diagnostics the served text never
 *   produced replay shifted like a fresh parse's, never validated (the
 *   host only records loader-produced pairs; nothing at the seam re-checks
 *   them);
 * - a cached unit's parse diagnostics replay shifted like fresh ones, so a
 *   parse error on an unchanged import republishes on every reload;
 * - the recorded entries stay pristine: the merge's name rewrites land on
 *   the run's structural copy, never through to the cached object (a
 *   mangled name — the module prefix a merged program spells — would prove
 *   a write-through);
 * - the root file is never recorded: its nodes are the run's own objects;
 * - the supply is a pure option: absent, everything parses fresh exactly as
 *   before.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  checkProject,
  CORE_BUILTINS_ENTRY,
  moduleAtOffset,
  type ParsedModuleCache,
  type ParsedModuleEntry,
  type ProjectOptions,
} from "../src/index.js";

/** A counting cache over the supply interface, for the laws' assertions. */
function countingCache(entries?: Map<string, ParsedModuleEntry>): ParsedModuleCache & {
  puts: string[];
  gets: string[];
} {
  const store = entries ?? new Map<string, ParsedModuleEntry>();
  return {
    puts: [],
    gets: [],
    get(path: string): ParsedModuleEntry | undefined {
      this.gets.push(path);
      return store.get(path);
    },
    put(path: string, entry: ParsedModuleEntry): void {
      this.puts.push(path);
      store.set(path, entry);
    },
  };
}

/**
 * An in-memory resolver over a map of file name -> source (multi-file's
 * shape): a plain name answers its string, and a `mod.rho` probe answers the
 * whole directory module — the entry plus the map's other keys under its
 * directory — exactly what a disk host enumerates.
 */
function files(map: Record<string, string>): NonNullable<ProjectOptions["resolve"]> {
  return (path) => {
    const name = path.replace(/^\.\//, "");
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

const UTIL_RHO = [
  "pub fn twice(x: i32) -> i32 {",
  "  x * 2",
  "}",
  "",
].join("\n");

const GEOM_RHO = [
  "pub fn scale(x: i32) -> i32 {",
  "  x * 100",
  "}",
  "",
  "pub enum Color { Red, Green }",
  "",
  "pub fn shade(c: Color) -> i32 {",
  "  return match c {",
  "    Color.Red => 1,",
  "    Color.Green => 2,",
  "  };",
  "}",
  "",
  "pub fn pairTup(p: (Color, Color)) -> i32 {",
  "  return match p {",
  "    (Color.Red, _) => 10,",
  "    _ => 20,",
  "  };",
  "}",
  "",
].join("\n");

const ROOT = (call: string) => [
  'import "util";',
  'import "shapes";',
  "",
  `fn main() -> i32 {`,
  `  ${call}`,
  "}",
  "",
].join("\n");

interface Fixture {
  map: Record<string, string>;
  resolve: NonNullable<ProjectOptions["resolve"]>;
}

function fixture(rootCall: string): Fixture {
  const map: Record<string, string> = {
    "main.rho": ROOT(rootCall),
    "util.rho": UTIL_RHO,
    // A directory module: the entry and its sibling unit share ONE
    // namespace — the entry calls the sibling's `scale` bare, no import.
    "shapes/mod.rho": 'pub fn area(w: i32, h: i32) -> i32 {\n  scale(w * h)\n}\n',
    "shapes/geom.rho": GEOM_RHO,
  };
  return { map, resolve: files(map) };
}

/** The diagnostics' shape a cached run must reproduce exactly. */
function diagnosticShape(result: ReturnType<typeof checkProject>): Array<{
  message: string;
  start: number;
  end: number;
  file: string | undefined;
  code: string | undefined;
}> {
  return result.diagnostics.map((d) => ({
    message: d.message,
    start: d.start,
    end: d.end,
    file: d.file,
    code: d.code,
  }));
}

describe("the parsed-module supply", () => {
  it("the first check records every loaded unit and the second parses none of them", () => {
    const f = fixture("util.twice(21) + shapes.area(2, 3)");
    const cache = countingCache();
    const first = checkProject(f.map["main.rho"]!, {
      path: "main.rho",
      resolve: f.resolve,
      parsedModules: cache,
    });
    assert.equal(first.ok, true);
    // Every loaded file recorded itself: the two local imports, the
    // directory module's two files, and the compiler's own embedded
    // modules (they load through the same walk, base past the root's).
    assert.ok(cache.puts.includes("util.rho"), "util.rho recorded");
    assert.ok(cache.puts.includes("shapes/mod.rho"), "shapes/mod.rho recorded");
    assert.ok(cache.puts.includes("shapes/geom.rho"), "shapes/geom.rho recorded");
    const rootPuts = cache.puts.filter((p) => p === "main.rho");
    assert.equal(rootPuts.length, 0, "the root file is never recorded");

    // The keystroke: the root's text changed, every import is the same text.
    const putsBeforeSecond = cache.puts.length;
    const second = checkProject(ROOT("util.twice(22) + shapes.area(2, 3)"), {
      path: "main.rho",
      resolve: f.resolve,
      parsedModules: cache,
    });
    assert.equal(second.ok, true);
    assert.deepEqual(cache.puts.slice(putsBeforeSecond), [], "no unit re-parsed");
  });

  it("a cached run's diagnostics, bases and import spans match a fresh parse exactly", () => {
    const f = fixture("util.twice(21) + shapes.area(2, 3)");
    const cache = countingCache();
    checkProject(f.map["main.rho"]!, { path: "main.rho", resolve: f.resolve, parsedModules: cache });
    const cached = checkProject(ROOT("util.twice(22)"), {
      path: "main.rho",
      resolve: f.resolve,
      parsedModules: cache,
    });
    const fresh = checkProject(ROOT("util.twice(22)"), { path: "main.rho", resolve: f.resolve });
    assert.deepEqual(diagnosticShape(cached), diagnosticShape(fresh));
    assert.equal(cached.composite, fresh.composite);
    // The loaded modules' composite placement: same base per path, same
    // root-level import spans, same module names.
    const shapeOf = (result: ReturnType<typeof checkProject>) =>
      result.modules.map((m) => [
        m.path,
        m.base,
        m.name,
        m.imports.map((i) => [i.path, i.span.start, i.span.end, i.module]),
      ]);
    assert.deepEqual(shapeOf(cached), shapeOf(fresh));
    assert.equal(cached.rootModule.items.length, fresh.rootModule.items.length);
  });

  it("a unit whose text moved invalidates exactly itself", () => {
    const f = fixture("util.twice(21) + shapes.area(2, 3)");
    const cache = countingCache();
    checkProject(f.map["main.rho"]!, { path: "main.rho", resolve: f.resolve, parsedModules: cache });
    const putsBefore = cache.puts.length;
    // One import's text changes on the "disk" the resolver serves.
    const map2: Record<string, string> = {
      ...f.map,
      "util.rho": UTIL_RHO.replace("x * 2", "x + x"),
    };
    const second = checkProject(ROOT("util.twice(21) + shapes.area(2, 3)"), {
      path: "main.rho",
      resolve: files(map2),
      parsedModules: cache,
    });
    assert.equal(second.ok, true);
    const newPuts = cache.puts.slice(putsBefore);
    assert.deepEqual(newPuts, ["util.rho"], "only the moved unit re-parsed");
  });

  it("an entry whose recorded text differs is refused, never served", () => {
    const f = fixture("util.twice(21)");
    const cache = countingCache();
    checkProject(f.map["main.rho"]!, { path: "main.rho", resolve: f.resolve, parsedModules: cache });
    // Poison one entry: a valid parse of DIFFERENT text under the same path.
    const poisoned = cache.get("util.rho")!;
    cache.put("util.rho", { ...poisoned, source: "pub fn twice(x: i32) -> i32 { 0 }" });
    const putsBefore = cache.puts.length;
    const result = checkProject(ROOT("util.twice(21)"), {
      path: "main.rho",
      resolve: f.resolve,
      parsedModules: cache,
    });
    assert.equal(result.ok, true);
    assert.ok(cache.puts.slice(putsBefore).includes("util.rho"), "the poisoned unit parsed fresh");
  });

  it("an entry beside matching text is served as-is: poisoned spans replay shifted, never validated", () => {
    const f = fixture("util.twice(21)");
    const cache = countingCache();
    checkProject(f.map["main.rho"]!, { path: "main.rho", resolve: f.resolve, parsedModules: cache });
    // The trust law's other face: validation at the seam is text identity
    // plus the cfg vocabulary, nothing more. An entry whose recorded source
    // is EXACTLY the served text is served whatever its AST carries — here
    // every span pushed past the file's end, plus a diagnostic the served
    // text never produced. The host only records loader-produced pairs; a
    // future defensive validation would change replay behavior, so the
    // served-as-is law is pinned here, not improvised.
    const recorded = cache.get("util.rho")!;
    const past = recorded.source.length + 9000;
    const poisonedAst = structuredClone(recorded.ast);
    for (const item of poisonedAst.items) {
      (item as { span: { start: number; end: number } }).span = { start: past, end: past + 10 };
    }
    cache.put("util.rho", {
      ...recorded,
      ast: poisonedAst,
      diagnostics: [
        { severity: "error", message: "poisoned span served unchecked", start: past, end: past + 10, file: "util.rho" },
      ],
    });
    const putsBefore = cache.puts.length;
    const result = checkProject(ROOT("util.twice(21)"), {
      path: "main.rho",
      resolve: f.resolve,
      parsedModules: cache,
    });
    // Served, not re-parsed: no span validation sits at the seam.
    assert.ok(!cache.puts.slice(putsBefore).includes("util.rho"), "the poisoned entry was served as-is");
    const mod = result.modules.find((m) => m.path === "util.rho");
    assert.ok(mod !== undefined, "util.rho loaded");
    // The recorded spans shift by the module's base exactly as a fresh
    // parse's do — the loader adds the base and nothing else.
    assert.equal((mod.ast.items[0] as { span: { start: number } }).span.start, past + mod.base);
    const replayed = result.diagnostics.find((d) => d.message === "poisoned span served unchecked");
    assert.ok(replayed !== undefined, "the recorded diagnostic replayed");
    assert.equal(replayed.start, past + mod.base);
    assert.equal(replayed.end, past + 10 + mod.base);
    // And the published file is the span's composite position, never the
    // record's stamp — the same mapping a fresh diagnostic obeys.
    assert.equal(replayed.file, moduleAtOffset(result.modules, replayed.start).path);
  });

  it("an entry recorded under another cfg vocabulary is refused", () => {
    const f = fixture("util.twice(21)");
    const cache = countingCache();
    checkProject(f.map["main.rho"]!, { path: "main.rho", resolve: f.resolve, parsedModules: cache });
    const putsBefore = cache.puts.length;
    // The same served text, but the build now declares a project feature:
    // the parser's cfg vocabulary moved, so every recorded entry refuses.
    const result = checkProject(ROOT("util.twice(21)"), {
      path: "main.rho",
      resolve: f.resolve,
      parsedModules: cache,
      unitFeatures: { declared: ["gpu"], enabled: [] },
    });
    assert.equal(result.ok, true);
    const refills = cache.puts.slice(putsBefore);
    assert.ok(refills.includes("util.rho"), "the vocabulary move re-parsed util.rho");
    const reRecorded = cache.get("util.rho");
    assert.deepEqual(reRecorded?.declaredFeatures, ["gpu"]);
    // And the refilled entry serves the next build that spells the same
    // vocabulary, while the plain-vocabulary build re-parses again.
    const putsBefore2 = cache.puts.length;
    checkProject(ROOT("util.twice(21)"), {
      path: "main.rho",
      resolve: f.resolve,
      parsedModules: cache,
      unitFeatures: { declared: ["gpu"], enabled: [] },
    });
    assert.ok(!cache.puts.slice(putsBefore2).includes("util.rho"), "the matching build rode the cache");
    const putsBefore3 = cache.puts.length;
    checkProject(ROOT("util.twice(21)"), {
      path: "main.rho",
      resolve: f.resolve,
      parsedModules: cache,
    });
    assert.ok(cache.puts.slice(putsBefore3).includes("util.rho"), "the plain build re-parsed again");
  });

  it("a cached unit's parse diagnostics replay like fresh ones", () => {
    const map: Record<string, string> = {
      "main.rho": ROOT("util.twice(21)"),
      // A parse error in the import: an unclosed brace.
      "util.rho": "pub fn twice(x: i32) -> i32 {\n  x * 2\n",
    };
    const cache = countingCache();
    const first = checkProject(map["main.rho"]!, {
      path: "main.rho",
      resolve: files(map),
      parsedModules: cache,
    });
    assert.equal(first.ok, false);
    const parseErrors = first.diagnostics.filter((d) => d.file === "util.rho");
    assert.ok(parseErrors.length > 0, "the parse error published");
    const recorded = cache.get("util.rho");
    assert.ok(recorded !== undefined && recorded.diagnostics.length > 0, "the entry carries its diagnostics");
    // The second check over the same import rides the cache and must
    // republish the same error at the same place — never a silent import.
    const second = checkProject(ROOT("util.twice(22)"), {
      path: "main.rho",
      resolve: files(map),
      parsedModules: cache,
    });
    assert.equal(second.ok, false);
    const replayed = second.diagnostics.filter((d) => d.file === "util.rho");
    assert.deepEqual(
      replayed.map((d) => [d.message, d.start, d.end]),
      parseErrors.map((d) => [d.message, d.start, d.end]),
    );
  });

  it("the recorded entries stay pristine: no merged name ever reaches them", () => {
    const f = fixture("util.twice(21) + shapes.area(2, 3)");
    const cache = countingCache();
    checkProject(f.map["main.rho"]!, { path: "main.rho", resolve: f.resolve, parsedModules: cache });
    // Several reloads: any write-through would accumulate by now.
    for (let i = 0; i < 3; i++) {
      checkProject(ROOT(`util.twice(${21 + i})`), {
        path: "main.rho",
        resolve: f.resolve,
        parsedModules: cache,
      });
    }
    for (const path of ["util.rho", "shapes/mod.rho", "shapes/geom.rho", CORE_BUILTINS_ENTRY]) {
      const entry = cache.get(path);
      assert.ok(entry !== undefined, `${path} recorded`);
      // The whole object graph, not just item names: the merge rewrites
      // pattern heads inside function bodies too (this fixture's
      // `Color.Red` arms and `(Color.Red, _)` tuple elements), and any
      // write-through would surface the merged prefix somewhere in the
      // recorded AST. The unit's own source never spells its module name,
      // so one occurrence proves a write-through.
      const recorded = JSON.stringify(entry.ast, (_k, v) =>
        typeof v === "bigint" ? v.toString() : v,
      );
      assert.ok(!recorded.includes("shapes."), `${path}'s recorded AST carries no merged prefix`);
      for (const item of entry.ast.items) {
        const name = (item as { name?: string }).name;
        if (typeof name === "string") {
          assert.ok(!name.includes("."), `${path}'s recorded item '${name}' carries no merged prefix`);
        }
        // And the spans are file-local: none reaches past the file's text.
        const span = (item as { span?: { start: number; end: number } }).span;
        if (span !== undefined) {
          assert.ok(
            span.end <= entry.source.length,
            `${path}'s recorded item span stays inside its own file`,
          );
        }
      }
    }
  });

  it("the supply is a pure option: absent, everything parses fresh", () => {
    const f = fixture("util.twice(21)");
    const cache = countingCache();
    const withSupply = checkProject(f.map["main.rho"]!, {
      path: "main.rho",
      resolve: f.resolve,
      parsedModules: cache,
    });
    const without = checkProject(f.map["main.rho"]!, { path: "main.rho", resolve: f.resolve });
    assert.deepEqual(diagnosticShape(withSupply), diagnosticShape(without));
    assert.equal(withSupply.composite, without.composite);
    assert.ok(cache.gets.length > 0, "the supplied cache was consulted");
  });
});
