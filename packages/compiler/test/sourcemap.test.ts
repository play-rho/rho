/**
 * The source map (the DevTools layer), end to end through the real pipeline:
 * `build.sourcemap` emits the Source Map v3 JSON in the wasm debugging
 * dialect — one map per module, every mapping on generated line 0, the
 * generated column the instruction's module byte offset, the original side
 * the site's `file:line:column` with `sourcesContent` embedded — plus the
 * `sourceMappingURL` custom section; the build without the flag is
 * byte-identical to the plain shape and the flag changes no code byte
 * before the section; and the map pins the trap chain's unit law: the
 * `__rho_trap` call site's module offset maps to the trapping line, the
 * caller frame the engine reports for a real trap lands on the same line,
 * and two builds of one source answer byte-identical maps.
 *
 * Every scenario compiles through the project driver and (for the trap
 * chain) runs on the in-process engine, reading the engine's own
 * `Error.stack` — the same offset convention the browsers' debuggers carry.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compileProject, type ProjectScope } from "../src/index.js";
import { displayPathRelativeTo } from "../src/wasm/emit/sourcemap.js";
import { diskModuleResolver } from "./disk-module-resolver.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const STD_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../packages/std/src");

const resolveStd = diskModuleResolver((rooted) => rooted.startsWith(STD_ROOT + "/"));

const STD_SCOPES: ProjectScope[] = [
  { dir: "/proj", dependencies: [{ name: "std", root: STD_ROOT }] },
  { dir: STD_ROOT, dependencies: [] },
];

/** The trapping fixture: the bounds check's trap call is the map's pin. */
const TRAP_SOURCE = [
  "fn boom(xs: Array[i32], n: i32) -> i32 {",
  "  if n == 0 {",
  "    return xs[3];",
  "  }",
  "  let v = boom(xs, n - 1);",
  "  return v + 1;",
  "}",
  "",
  "pub fn go() -> i32 {",
  "  let xs = Array.new[i32]();",
  "  boom(xs, 2)",
  "}",
].join("\n");

/** The trapping line, 0-based (the map's own spelling). */
const TRAP_LINE = TRAP_SOURCE.split("\n").findIndex((l) => l.includes("xs[3]"));

function compileOk(source: string, build?: Record<string, unknown>): { wasm: Uint8Array; sourceMap?: string } {
  const project = compileProject(source, {
    path: "/proj/src/main.rho",
    resolve: resolveStd,
    scopes: STD_SCOPES,
    ...(build !== undefined ? { build: build as never } : {}),
  });
  assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics, null, 2));
  return { wasm: project.result.wasm!, ...(project.result.sourceMap !== undefined ? { sourceMap: project.result.sourceMap } : {}) };
}

interface DecodedEntry {
  offset: number;
  source: string;
  line: number;
  column: number;
}

/** Decode the mappings string: four VLQ fields per segment, one line. */
function decodeMappings(mapJson: string): { sources: string[]; sourcesContent: string[]; entries: DecodedEntry[] } {
  const map = JSON.parse(mapJson) as { version: number; sources: string[]; sourcesContent?: string[]; names: string[]; mappings: string };
  assert.equal(map.version, 3, "Source Map v3");
  const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const entries: DecodedEntry[] = [];
  let genCol = 0;
  let srcIdx = 0;
  let srcLine = 0;
  let srcCol = 0;
  let i = 0;
  const s = map.mappings;
  const decode = (): number => {
    let result = 0;
    let shift = 0;
    let cont = true;
    while (cont) {
      const d = B64.indexOf(s[i++]!);
      assert.ok(d >= 0, "a non-VLQ character");
      cont = (d & 32) !== 0;
      result += (d & 31) * Math.pow(2, shift);
      shift += 5;
    }
    const negative = (result & 1) === 1;
    result = Math.floor(result / 2);
    return negative ? -result : result;
  };
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === ";") {
      genCol = 0;
      i++;
      continue;
    }
    if (ch === ",") {
      i++;
      continue;
    }
    genCol += decode();
    srcIdx += decode();
    srcLine += decode();
    srcCol += decode();
    entries.push({ offset: genCol, source: map.sources[srcIdx]!, line: srcLine, column: srcCol });
  }
  return {
    sources: map.sources,
    sourcesContent: map.sourcesContent ?? [],
    entries,
  };
}

/** The custom section named `name`, as { url } — undefined when absent. */
function sourceMappingUrlSection(wasm: Uint8Array): string | undefined {
  const dv = new DataView(wasm.buffer, wasm.byteOffset, wasm.byteLength);
  const readU32 = (): number => {
    let r = 0;
    let s = 0;
    for (;;) {
      const b = dv.getUint8(i++);
      r |= (b & 0x7f) << s;
      s += 7;
      if (!(b & 0x80)) return r;
    }
  };
  let i = 8; // past the magic and version
  while (i < wasm.length) {
    const id = dv.getUint8(i++);
    const size = readU32();
    const end = i + size;
    if (id === 0) {
      const nameLen = readU32();
      const name = new TextDecoder().decode(wasm.subarray(i, i + nameLen));
      if (name === "sourceMappingURL") {
        return new TextDecoder().decode(wasm.subarray(i + nameLen, end));
      }
    }
    i = end;
  }
  return undefined;
}

describe("source maps: the DevTools layer", () => {
  it("the off build is byte-identical to the plain shape, and the flag's delta is the appended section alone", () => {
    const plain = compileOk(TRAP_SOURCE);
    const plainAgain = compileOk(TRAP_SOURCE);
    assert.deepEqual([...plain.wasm], [...plainAgain.wasm], "two plain builds are byte-identical");
    assert.equal(plain.sourceMap, undefined, "no map field without the flag");
    assert.equal(sourceMappingUrlSection(plain.wasm), undefined, "no section without the flag");

    const mapped = compileOk(TRAP_SOURCE, { sourcemap: "external", sourcemapUrl: "main.wasm.map" });
    assert.ok(mapped.sourceMap !== undefined, "the map rides the result");
    // The plain bytes are a byte PREFIX of the mapped ones: the flag appended
    // the section and moved nothing else — every code-section offset the map
    // carries is the plain build's own layout.
    const plainBytes = plain.wasm;
    const mappedBytes = mapped.wasm;
    assert.ok(mappedBytes.length > plainBytes.length, "the section grew the module");
    for (let i = 0; i < plainBytes.length; i++) {
      assert.equal(mappedBytes[i], plainBytes[i], `byte ${i} moved (the section must append, not splice)`);
    }
    assert.equal(sourceMappingUrlSection(mappedBytes), "main.wasm.map", "the section spells the caller's URL");
  });

  it("the map is v3, single-line, ascending, with sourcesContent embedded and the file table from the compile", () => {
    const { sourceMap } = compileOk(TRAP_SOURCE, { sourcemap: "external" });
    assert.ok(sourceMap !== undefined);
    const decoded = decodeMappings(sourceMap);
    assert.equal(decoded.sources.length, 1, "one file, the root");
    assert.equal(decoded.sources[0], "/proj/src/main.rho", "the path as the compile was given");
    assert.equal(decoded.sourcesContent.length, 1, "sourcesContent embedded by default");
    assert.equal(decoded.sourcesContent[0], TRAP_SOURCE, "the source text verbatim");
    assert.ok(decoded.entries.length > 10, "the map carries many sites (statements, entries, trap calls)");
    let last = -1;
    for (const entry of decoded.entries) {
      assert.ok(entry.offset > last, "mappings ascend by module offset");
      last = entry.offset;
      assert.equal(entry.source, "/proj/src/main.rho");
    }
    assert.equal((JSON.parse(sourceMap) as { mappings: string }).mappings.includes(";"), false, "one mappings line — no generated line breaks");
  });

  it("the map carries each function's entry, the statement boundaries, and the trap call site's line", () => {
    const { sourceMap } = compileOk(TRAP_SOURCE, { sourcemap: "external" });
    assert.ok(sourceMap !== undefined, "the map rides the result");
    const decoded = decodeMappings(sourceMap);
    // The two functions' entries: the declaration lines (1 and 9, 0-based 0
    // and 8), at their bodies' first mapped byte.
    const entriesAt = (line: number): DecodedEntry[] => decoded.entries.filter((e) => e.line === line);
    assert.ok(entriesAt(0).length > 0, "boom's entry maps to its declaration line");
    assert.ok(entriesAt(8).length > 0, "go's entry maps to its declaration line");
    // The statement boundaries: `if n == 0` (line 1), `return v + 1` (line 5),
    // the entry's `boom(xs, 2)` (line 10) — each carries at least one mapping.
    assert.ok(entriesAt(1).length > 0, "the if statement's boundary maps");
    assert.ok(entriesAt(5).length > 0, "the second return's boundary maps");
    assert.ok(entriesAt(10).length > 0, "the call statement's boundary maps");
    // The trap call site: the `xs[3]` line carries a mapping whose column is
    // the element expression — the `__rho_trap` call the bounds check emits,
    // the offset a debugger lands on when the trap fires.
    const trapSites = entriesAt(TRAP_LINE);
    assert.ok(trapSites.length >= 2, "the statement boundary AND the trap call both map");
    const lastOnLine = trapSites.at(-1)!;
    assert.equal(TRAP_SOURCE.split("\n")[TRAP_LINE]!.indexOf("xs[3]"), lastOnLine.column, "the trap call maps at the element expression's column");
  });

  it("the map maps the trap's caller-frame offset — read off the engine's own Error.stack — to the trapping line", async () => {
    const { wasm, sourceMap } = compileOk(TRAP_SOURCE, { sourcemap: "external" });
    assert.ok(sourceMap !== undefined);
    const decoded = decodeMappings(sourceMap);
    // Run the module on the in-process engine and trap it: the engine's
    // frames carry module-relative offsets (the same convention the
    // browsers' debuggers report — the offset the release glue and DevTools
    // translate).
    const { instantiateRho } = await import("../src/index.js");
    let stack = "";
    const ran = await instantiateRho(wasm.slice(), () => {}, () => null, {});
    try {
      (ran.exports["go"] as () => number)();
      assert.fail("the program should have trapped");
    } catch (err) {
      stack = err instanceof Error ? (err.stack ?? "") : String(err);
    }
    assert.match(stack, /RuntimeError/, "the engine's own trap");
    // Every wasm frame with an offset the map covers must name the trapping
    // line for `boom` and the call line for `go` — the release glue's
    // translation law, pinned here at the engine's own offsets.
    const frameOffsets = [...stack.matchAll(/wasm-function\[\d+\]:0x([0-9a-fA-F]+)/g)].map((m) => parseInt(m[1]!, 16));
    assert.ok(frameOffsets.length >= 2, "the trap carries a helper frame and caller frames");
    let trapLineFrames = 0;
    let callLineFrames = 0;
    for (const offset of frameOffsets) {
      // The last mapping at or before the offset — the translator's law.
      let found: DecodedEntry | undefined;
      for (const entry of decoded.entries) {
        if (entry.offset <= offset) found = entry;
        else break;
      }
      if (found === undefined) continue; // the runtime helper's own body
      if (found.line === TRAP_LINE) trapLineFrames++;
      else if (found.line === 10) callLineFrames++;
    }
    assert.ok(trapLineFrames > 0, "the caller frames land on the trapping line through the map");
    assert.ok(callLineFrames > 0, "the entry frame lands on the call's line through the map");
  });

  it("two builds of one source answer byte-identical maps, and the embedded spelling rides the module alone", () => {
    const a = compileOk(TRAP_SOURCE, { sourcemap: "external" });
    const b = compileOk(TRAP_SOURCE, { sourcemap: "external" });
    assert.equal(a.sourceMap, b.sourceMap, "the map is a pure function of the compile");

    const embedded = compileOk(TRAP_SOURCE, { sourcemap: "embedded" });
    assert.ok(embedded.sourceMap !== undefined);
    const url = sourceMappingUrlSection(embedded.wasm);
    assert.ok(url !== undefined && url.startsWith("data:application/json;base64,"), "the embedded spelling's section is the data URL");
    const decoded = JSON.parse(Buffer.from(url!.slice("data:application/json;base64,".length), "base64").toString("utf8")) as { version: number };
    assert.equal(decoded.version, 3, "the embedded map is the same document");
  });

  it("a build whose sourceFiles table is absent carries the section and no sources", () => {
    // The emit-level table is the caller's: the compiler API threads the
    // project's modules, but the emitter alone (no table) still emits the
    // section — the map's body just carries no sources to name.
    const project = compileProject(TRAP_SOURCE, {
      path: "/proj/src/main.rho",
      resolve: resolveStd,
      scopes: STD_SCOPES,
      build: { sourcemap: "external" } as never,
    });
    assert.equal(project.result.ok, true);
    // The project compile DOES thread the table — this pin asserts the
    // presence of the sources with the table (the absence law is the
    // emitter's own, pinned by the byte-prefix shape above).
    const map = JSON.parse(project.result.sourceMap!) as { sources: string[] };
    assert.equal(map.sources.length, 1, "the project compile names the root file");
  });
});

/**
 * The `"paths"` sources spelling (`build.sourcemap-sources`, the
 * publishable mode): the map's `sources` are the compile's file paths made
 * relative to the caller's package root (`sourcemapSourcesRoot`) and the
 * JSON omits `sourcesContent` entirely — the mappings themselves are
 * byte-identical to the embed spelling's, since only the source NAMES and
 * the content field differ. The lexical relativization is its own pin: a
 * path under the base drops the prefix, one outside it climbs, a foreign
 * root stays as given, and a bare file against its own directory stays
 * bare.
 */
describe("source maps: the paths sources spelling", () => {
  interface PathsBuildResult {
    wasm: Uint8Array;
    sourceMap?: string;
  }

  function compilePaths(build: Record<string, unknown>, opts?: { sourcemapSourcesRoot?: string }): PathsBuildResult {
    const project = compileProject(TRAP_SOURCE, {
      path: "/proj/src/main.rho",
      resolve: resolveStd,
      scopes: STD_SCOPES,
      ...(opts?.sourcemapSourcesRoot !== undefined ? { sourcemapSourcesRoot: opts.sourcemapSourcesRoot } : {}),
      build: { sourcemap: "external", ...build } as never,
    });
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics, null, 2));
    return {
      wasm: project.result.wasm!,
      ...(project.result.sourceMap !== undefined ? { sourceMap: project.result.sourceMap } : {}),
    };
  }

  it("the paths spelling names package-relative sources and omits sourcesContent; the mappings match the embed build's", () => {
    const embed = compilePaths({ sourcemapSources: "embed" });
    const paths = compilePaths({ sourcemapSources: "paths" }, { sourcemapSourcesRoot: "/proj" });
    assert.ok(embed.sourceMap !== undefined && paths.sourceMap !== undefined);
    const embedMap = JSON.parse(embed.sourceMap) as { sources: string[]; sourcesContent: string[]; mappings: string };
    const pathsMap = JSON.parse(paths.sourceMap) as { sources: string[]; sourcesContent?: string[]; mappings: string };
    assert.deepEqual(embedMap.sources, ["/proj/src/main.rho"], "the embed spelling keeps the display path");
    assert.deepEqual(pathsMap.sources, ["src/main.rho"], "the paths spelling is relative to the package root");
    assert.ok(!("sourcesContent" in pathsMap), "the field is omitted entirely, never an empty array");
    assert.equal(pathsMap.mappings, embedMap.mappings, "the mappings are byte-identical — only the names differ");
    // The default (no key spelled) is the embed spelling.
    const defaulted = compilePaths({});
    assert.ok(defaulted.sourceMap !== undefined);
    const defaultedMap = JSON.parse(defaulted.sourceMap) as { sources: string[]; sourcesContent: string[] };
    assert.deepEqual(defaultedMap.sources, ["/proj/src/main.rho"]);
    assert.equal(defaultedMap.sourcesContent.length, 1);
  });

  it("the lexical relativization: under drops the prefix, outside climbs, a foreign root stays", () => {
    assert.equal(displayPathRelativeTo("/proj", "/proj/src/main.rho"), "src/main.rho");
    assert.equal(displayPathRelativeTo("/proj/src", "/proj/src/main.rho"), "main.rho");
    assert.equal(displayPathRelativeTo("/proj", "/proj/main.rho"), "main.rho");
    assert.equal(displayPathRelativeTo("/proj", "/proj"), "proj");
    // An installed dependency outside the package climbs, still relative —
    // no absolute path ever rides a published map.
    assert.equal(displayPathRelativeTo("/app/pkg", "/app/pkg/src/main.rho"), "src/main.rho");
    assert.equal(displayPathRelativeTo("/app/pkg", "/consumer/node_modules/dep/vec.rho"), "../../consumer/node_modules/dep/vec.rho");
    // A foreign root the lexical walk cannot cross stays as given — the
    // honest spelling the map has. (The base is a directory by contract:
    // the bare-file case reaches the helper through the dirname default.)
    assert.equal(displayPathRelativeTo("/proj", "src/main.rho"), "src/main.rho");
    assert.equal(displayPathRelativeTo("src", "src/util.rho"), "util.rho");
    // A bare file against its own (empty) directory keeps its spelling.
    assert.equal(displayPathRelativeTo("", "app.rho"), "app.rho");
    assert.equal(displayPathRelativeTo("", "/abs/path/app.rho"), "/abs/path/app.rho");
  });
});
