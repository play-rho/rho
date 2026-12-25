import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  REPO_ROOT,
  REGISTRY_REL,
  MAP_JSON_REL,
  MAP_PREVIEW_REL,
  parseRegistryRows,
  parseBlocks,
  buildMap,
  buildMapFromRegistry,
  compareArtifacts,
  renderMapJson,
  renderPreview,
} from "./renumber-map.mjs";
import {
  classifyState,
  countMatches,
  listFiles,
  replaceCodes,
  resortRegistry,
  EXCLUDED_DIRS,
  EXCLUDED_FILES,
  COUNT_ONLY_FILES,
} from "./renumber-apply.mjs";

/**
 * Pins for the diagnostics renumbering machinery (the cleanup audit's
 * Section 1 recluster): the map's completeness against the live registry,
 * the committed artifacts' freshness (the --check drift guard), the locked
 * clustering decisions, the codemod's token-boundary correctness on fixture
 * snippets, and the applier's exclusion list and registry gate.
 */

const registryText = readFileSync(`${REPO_ROOT}/${REGISTRY_REL}`, "utf8");
const registryRows = parseRegistryRows(registryText);
const map = buildMapFromRegistry({});
const oldToNew = new Map(map.entries.filter((e) => e.old !== e.new).map((e) => [e.old, e.new]));
const byOld = new Map(map.entries.map((e) => [e.old, e]));

describe("renumber map — completeness", () => {
  it("every registry code maps exactly once, and every mapped old code exists", () => {
    const registryCodes = registryRows.map((r) => r.code);
    assert.equal(registryCodes.length, new Set(registryCodes).size, "registry codes are unique");
    assert.equal(map.counts.registryRows, registryCodes.length);
    assert.equal(map.counts.codes, registryCodes.length);
    const mappedOlds = map.entries.map((e) => e.old);
    assert.equal(mappedOlds.length, new Set(mappedOlds).size, "no old code maps twice");
    for (const code of registryCodes) {
      assert.ok(byOld.has(code), `${code} is missing from the map`);
    }
    for (const old of mappedOlds) {
      assert.ok(registryCodes.includes(old), `the map names ${old}, which the registry does not allocate`);
    }
  });

  it("new codes never collide", () => {
    const news = map.entries.map((e) => e.new);
    assert.equal(news.length, new Set(news).size, `collision in: ${news.join(", ")}`);
  });

  it("blocks land contiguous ascending: E0200-E0250, E0300-E0305, W0200-W0217", () => {
    const run = (prefix) => {
      const codes = map.entries.map((e) => e.new).filter((c) => c.startsWith(prefix)).map((c) => Number(c.slice(1))).sort((a, b) => a - b);
      for (let k = 1; k < codes.length; k++) {
        assert.equal(codes[k], codes[k - 1] + 1, `${prefix} run has a gap at ${codes[k - 1]} -> ${codes[k]}`);
      }
      return codes;
    };
    const e02 = run("E02");
    assert.equal(e02[0], 200);
    assert.equal(e02[e02.length - 1], 250);
    const e03 = run("E03");
    assert.equal(e03[0], 300);
    assert.equal(e03[e03.length - 1], 305);
    const w02 = run("W02");
    assert.equal(w02[0], 200);
    assert.equal(w02[w02.length - 1], 217);
  });

  it("clusters and families ascend under the new numbering within each block", () => {
    // Assignment order (cluster order, family order, slot order) must be
    // numerically ascending inside each block run.
    const seq = [...map.entries]
      .sort((a, b) => a.order - b.order)
      .filter((e) => e.clusterLabel !== "kept");
    const prevByBlock = new Map();
    for (const e of seq) {
      const block = e.new.slice(0, 3);
      const n = Number(e.new.slice(1));
      const prev = prevByBlock.get(block);
      if (prev !== undefined) {
        assert.ok(n > prev, `${block} numbering dips at ${e.old}->${e.new} after ${prev}`);
      }
      prevByBlock.set(block, n);
    }
  });

  it("the kept blocks keep their slots (E0001-E0011, E0100, E0900-E0901)", () => {
    for (let n = 1; n <= 11; n++) {
      const code = `E0${String(n).padStart(3, "0")}`;
      assert.equal(byOld.get(code).new, code, `${code} must keep its slot`);
    }
    assert.equal(byOld.get("E0100").new, "E0100");
    assert.equal(byOld.get("E0900").new, "E0900");
    assert.equal(byOld.get("E0901").new, "E0901");
    assert.equal(byOld.get("E0008").new, "E0008", "E0008 stays in place, phase-wide");
  });

  it("the committed artifacts parse and carry the meta contract", () => {
    const committed = JSON.parse(readFileSync(`${REPO_ROOT}/${MAP_JSON_REL}`, "utf8"));
    assert.equal(committed.$meta.narrowE0206, false, "the committed map is the unsplit map");
    assert.equal(committed.$meta.counts.codes, registryRows.length);
    assert.equal(committed.$meta.blocksAfter.E02.next, "E0251");
    assert.equal(committed.$meta.blocksAfter.E03.next, "E0306");
    assert.equal(committed.$meta.blocksAfter.W02.next, "W0218");
    const committedPreview = readFileSync(`${REPO_ROOT}/${MAP_PREVIEW_REL}`, "utf8");
    assert.match(committedPreview, /E03xx block/);
    assert.match(committedPreview, /--narrow-e0206/);
  });
});

describe("renumber map — the locked decisions", () => {
  it("cluster 7 moves to the E03xx block with the plan's gates", () => {
    assert.equal(byOld.get("E0213").new, "E0300", "build feature gates");
    assert.equal(byOld.get("E0235").new, "E0301", "panic hook's registration surface");
    assert.equal(byOld.get("E0238").new, "E0302", "host wasi-tier gate");
    assert.equal(byOld.get("E0239").new, "E0303", "target arm coverage");
    assert.equal(byOld.get("E0253").new, "E0304", "handle capability law");
    assert.equal(byOld.get("E0256").new, "E0305", "shared region contract");
  });

  it("the E02xx clusters resequence as the plan ordered them", () => {
    // Cluster 1 driver & imports leads the block.
    assert.equal(byOld.get("E0209").new, "E0200");
    assert.equal(byOld.get("E0224").new, "E0204");
    // Cluster 2: the checker's fallback voice moves off E0200.
    assert.equal(byOld.get("E0200").new, "E0205");
    assert.equal(byOld.get("E0201").new, "E0206");
    assert.equal(byOld.get("E0202").new, "E0207");
    // Cluster 5: E0206 is the traits & impls family.
    assert.equal(byOld.get("E0206").new, "E0225");
    // Cluster 6: the export surface follows.
    assert.equal(byOld.get("E0225").new, "E0231");
    // Cluster 8/9 tail.
    assert.equal(byOld.get("E0233").new, "E0235");
    assert.equal(byOld.get("E0241").new, "E0239");
    assert.equal(byOld.get("E0255").new, "E0250");
  });

  it("W02xx re-voices: checker, doc/style, server, driver", () => {
    assert.equal(byOld.get("W0200").new, "W0200", "the fallback voice stays first");
    assert.equal(byOld.get("W0201").new, "W0201");
    assert.equal(byOld.get("W0206").new, "W0202", "struct-reference-cycle stays in the checker's voice");
    assert.equal(byOld.get("W0217").new, "W0207", "qualified-constructor lint, checker voice");
    assert.equal(byOld.get("W0207").new, "W0208", "missing-doc, doc/style voice");
    assert.equal(byOld.get("W0212").new, "W0211", "manual-unwrap-or, doc/style voice");
    assert.equal(byOld.get("W0202").new, "W0212", "camelCase law, server voice");
    assert.equal(byOld.get("W0214").new, "W0216", "oversized document, server voice");
    assert.equal(byOld.get("W0210").new, "W0217", "module shadowing, the driver's voice, last");
  });

  it("the optional narrow-E0206 split numbers the method-resolution family next", () => {
    const narrow = buildMap(registryRows, { narrowE0206: true });
    const narrowByOld = new Map(narrow.entries.map((e) => [e.old, e]));
    assert.equal(narrowByOld.get("E0206").new, "E0225", "E0206 narrows to trait/impl conformance");
    assert.deepEqual(
      narrow.addedFamilies.map((f) => [f.new, f.family]),
      [["E0226", "method resolution"]],
    );
    assert.equal(narrowByOld.get("E0237").new, "E0231", "the later clusters shift by one");
    assert.equal(narrow.blocksAfter.E02.next, "E0252");
    assert.equal(narrow.counts.codes, registryRows.length, "the split adds no registry row by itself");
  });

  it("the map computation refuses unknown registry codes (the drift guard's teeth)", () => {
    const doctored = [
      ...registryRows,
      { code: "E0299", name: "late-landing", phase: "type checker", family: "a family the table does not know", text: "", start: 0, end: 0 },
    ];
    assert.throws(() => buildMap(doctored), /not covered by the family table/);
  });

  it("the map computation refuses family-label drift", () => {
    const doctored = registryRows.map((r) =>
      r.code === "E0211" ? { ...r, family: "unresolved imports (reworded)" } : r,
    );
    assert.throws(() => buildMap(doctored), /family labels drifted/);
  });
});

describe("renumber map — the drift guard", () => {
  it("--check exits 0 on the committed tree (artifacts byte-match a fresh computation)", () => {
    const run = spawnSync("node", ["tools/renumber-map.mjs", "--check"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    assert.equal(run.status, 0, `--check failed: ${run.stdout}\n${run.stderr}`);
    assert.match(run.stdout, /ok: /);
  });

  it("the guard's comparison has teeth: a doctored map is drift, the committed one is not", () => {
    const committedJson = readFileSync(`${REPO_ROOT}/${MAP_JSON_REL}`, "utf8");
    const committedPreview = readFileSync(`${REPO_ROOT}/${MAP_PREVIEW_REL}`, "utf8");
    const fresh = renderMapJson(map);
    assert.equal(compareArtifacts(committedJson, committedPreview, fresh, committedPreview).ok, true);
    // A single wrong code in the committed JSON is drift, named to the line.
    const doctored = JSON.parse(committedJson);
    doctored.E0200.new = "E0999";
    const doctoredJson = `${JSON.stringify(doctored, null, 2)}\n`;
    const verdict = compareArtifacts(doctoredJson, committedPreview, fresh, committedPreview);
    assert.equal(verdict.ok, false);
    assert.equal(verdict.label, MAP_JSON_REL);
    assert.match(verdict.committedLine, /E0999/);
    assert.match(verdict.freshLine, /E0205/);
    // So is a stale preview.
    const stalePreview = `${committedPreview}stale tail\n`;
    const previewVerdict = compareArtifacts(committedJson, stalePreview, fresh, committedPreview);
    assert.equal(previewVerdict.ok, false);
    assert.equal(previewVerdict.label, MAP_PREVIEW_REL);
  });
});

describe("the codemod's token boundaries", () => {
  it("renames codes but not longer digit runs (E0206 vs E02060)", () => {
    const { text, counts } = replaceCodes("E0206 raise, E02060 stays, 1E0206? no", oldToNew);
    assert.equal(text, "E0225 raise, E02060 stays, 1E0206? no");
    assert.deepEqual(counts, { E0206: 1 });
  });

  it("does not rename inside identifiers (XW0217 stays, W0217 renames)", () => {
    const { text, counts } = replaceCodes("XW0217 keeps its letters; W0217 moves", oldToNew);
    assert.equal(text, "XW0217 keeps its letters; W0207 moves");
    assert.deepEqual(counts, { W0217: 1 });
  });

  it("rewrites anchors and quoted literals (docs/errors.md#E0236)", () => {
    const { text } = replaceCodes(
      'see docs/errors.md#E0236 and the note "this is E0200\'s fallback voice" // also E0200 in a comment',
      oldToNew,
    );
    assert.ok(text.includes("docs/errors.md#E0229"), `anchor rewritten (E0236 -> E0229): ${text}`);
    assert.ok(text.includes('"this is E0205\'s fallback voice"'), "string literal rewritten");
    assert.ok(text.includes("// also E0205 in a comment"), "comment rewritten");
  });

  it("identity codes produce no replacements and stay untouched", () => {
    const { text, counts } = replaceCodes("E0214, E0215, E0216, W0200, W0201, E0100, E0008", new Map());
    assert.equal(text, "E0214, E0215, E0216, W0200, W0201, E0100, E0008");
    assert.deepEqual(counts, {});
    const counted = countMatches("E0214 stays", oldToNew);
    assert.equal(counted, 0, "identity codes are not in the active map");
  });

  it("renames in one pass — no cascade between overlapping old and new codes", () => {
    // E0200 -> E0205, and E0205 -> E0218: a naive sequential replace would
    // walk E0200 all the way to E0218. The single-pass replacer must not.
    const { text, counts } = replaceCodes("E0200 and E0205", oldToNew);
    assert.equal(text, "E0205 and E0218");
    assert.deepEqual(counts, { E0200: 1, E0205: 1 });
  });

  it("counts per old code", () => {
    const { counts } = replaceCodes("E0206 E0206 E0206 W0210", oldToNew);
    assert.deepEqual(counts, { E0206: 3, W0210: 1 });
  });
});

describe("the applier's registry surgery", () => {
  it("re-sorts DIAGNOSTIC_CODES ascending by new code, preserving row text", () => {
    const sorted = resortRegistry(registryText, registryRows, oldToNew);
    const rows = parseRegistryRows(sorted);
    const codes = rows.map((r) => r.code);
    // After re-sorting, the codes in the text are still the OLD codes (the
    // resort only moves rows); assert the row ORDER is the new numbering.
    const order = codes.map((c) => byOld.get(c).new);
    for (let k = 1; k < order.length; k++) {
      assert.ok(order[k] > order[k - 1], `registry row order not ascending at ${order[k - 1]} -> ${order[k]}`);
    }
    // Every row's text survived verbatim.
    for (const row of registryRows) {
      assert.ok(sorted.includes(row.text), `row ${row.code}'s text was lost in the resort`);
    }
    // The surrounding file (interfaces, block table) is intact.
    assert.ok(sorted.includes("export const DIAGNOSTIC_BLOCKS"));
    assert.ok(sorted.length > registryText.length - 1000);
  });

  it("refuses to re-sort when a comment sits between rows", () => {
    const text =
      'export const DIAGNOSTIC_CODES: readonly DiagnosticCodeInfo[] = [\n' +
      '  {\n    code: "E0001",\n  },\n' +
      "  /* a comment between rows */\n" +
      '  {\n    code: "E0002",\n  },\n];';
    const spans = [];
    const rowRe = /\{\n    code: "(E000[12])",\n  \}/g;
    let match;
    while ((match = rowRe.exec(text)) !== null) {
      spans.push({ code: match[1], start: match.index, end: match.index + match[0].length, text: match[0] });
    }
    assert.equal(spans.length, 2, "fixture rows both parsed");
    assert.throws(() => resortRegistry(text, spans, new Map()), /refusing to re-sort/);
  });

  it("the registry gate classifies fresh / applied / mixed trees", () => {
    const codes = registryRows.map((r) => r.code);
    assert.equal(classifyState(codes, map.entries).state, "fresh");
    const newCodes = map.entries.map((e) => e.new);
    assert.equal(classifyState(newCodes, map.entries).state, "applied");
    // The applied state also admits the narrow split's added code.
    assert.equal(classifyState([...newCodes, "E0226"], map.entries, ["E0226"]).state, "applied");
    // Mixed: half-old, half-new (the renumbering's overlap makes a naive
    // hit-based gate useless; the set equality is what decides).
    const halfOld = codes.slice(0, 40);
    const halfNew = map.entries.slice(40).map((e) => e.new);
    assert.equal(classifyState([...halfOld, ...halfNew], map.entries).state, "mixed");
    assert.equal(classifyState(["E0999"], map.entries).state, "mixed");
  });
});

describe("the exclusion list", () => {
  it("excludes history, machinery and generated trees", () => {
    const root = mkdtempSync(join(tmpdir(), "renumber-excl-"));
    const touch = (rel) => {
      const abs = join(root, rel);
      mkdirSync(join(abs, ".."), { recursive: true });
      writeFileSync(abs, "E0200\n");
    };
    for (const dir of EXCLUDED_DIRS) touch(`${dir}/inside.txt`);
    for (const file of EXCLUDED_FILES) touch(file);
    touch("packages/compiler/src/keep.ts");
    touch("README.md");
    const files = listFiles(root);
    assert.ok(files.includes("packages/compiler/src/keep.ts"));
    assert.ok(files.includes("README.md"));
    for (const dir of EXCLUDED_DIRS) {
      assert.ok(!files.some((f) => f.startsWith(`${dir}/`)), `${dir}/ must be excluded`);
    }
    for (const file of EXCLUDED_FILES) {
      assert.ok(!files.includes(file), `${file} must be excluded`);
    }
  });

  it("the real tree's walk never returns excluded paths", () => {
    const files = listFiles(REPO_ROOT);
    assert.ok(!files.some((f) => f === "CHANGELOG.md" || f === "todo.md"));
    assert.ok(!files.some((f) => f.startsWith("lab/") || f.includes("/dist/") || f.startsWith(".git/")));
    assert.ok(!files.includes("tools/renumber-map.mjs"));
    assert.ok(!files.includes("tools/renumber-apply.mjs"));
    assert.ok(!files.includes("tools/renumber.test.mjs"));
  });

  it("the hand-pinned prose surfaces are count-only", () => {
    assert.deepEqual(COUNT_ONLY_FILES, [
      "spec/internals/diagnostics.md",
      "packages/site/src/spec/index.html",
    ]);
    const files = listFiles(REPO_ROOT);
    for (const f of COUNT_ONLY_FILES) assert.ok(files.includes(f), `${f} must be walkable (to count)`);
  });
});

describe("the registry parse (source-level, no build)", () => {
  it("parses all rows with their fields", () => {
    assert.equal(registryRows.length, 89);
    const e0206 = registryRows.find((r) => r.code === "E0206");
    assert.equal(e0206.name, "trait-impl-error");
    assert.equal(e0206.phase, "type checker");
    assert.equal(e0206.family, "traits, impls & methods");
    const w0217 = registryRows.find((r) => r.code === "W0217");
    assert.equal(w0217.phase, "type checker");
    const e0900 = registryRows.find((r) => r.code === "E0900");
    assert.equal(e0900.family, "RC balance tripwire");
  });

  it("parses the block table's current pointers", () => {
    const blocks = parseBlocks(registryText);
    const byPrefix = new Map(blocks.map((b) => [b.prefix, b]));
    assert.equal(byPrefix.get("E02").next, "E0257");
    assert.equal(byPrefix.get("E03").reserved, true, "E03xx is reserved today — the move un-reserves it");
    assert.equal(byPrefix.get("W02").next, "W0218");
  });

  it("rendering is byte-stable across recomputation (idempotence)", () => {
    const again = buildMapFromRegistry({});
    assert.equal(renderMapJson(again), renderMapJson(map));
    assert.equal(renderPreview(again), renderPreview(map));
  });
});
