/**
 * The planning documents' freshness pin: the errors-page pattern applied
 * to the roadmap and the versions policy. `spec/roadmap.md` keeps only
 * what has landed — the open work retired into todo.md — and every landed
 * statement it makes is anchored to the place that makes it true: the spec
 * chapter that states the law, the CLI help that spells the flag, the
 * package catalog that owns the package list, the lab record that carries
 * the numbers. This file ties each anchored sentence to its anchor, so a
 * change that moves the tree away from what the roadmap says (a flag
 * renamed, a unit moved out of std, a tier's codegen landing or a chapter
 * moving) fails here, and so does an edit that re-grows a remaining list
 * the roadmap retired.
 *
 * `spec/versions.md` pins two living numbers the same way: the ABI pair it
 * states must be the pair the compiler source declares, and the todo item
 * numbers it names as the working plan must be exactly todo.md's open
 * headings — landing an item means deleting it there and regenerating this
 * sentence in the same change.
 *
 * Deliberately out of scope: prose whose truth the test suite already pins
 * elsewhere (docs/status.md is the complete tested list; the capabilities
 * matrix and the errors page have their own pins). This file pins only the
 * two documents' own living sentences and their anchors.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { LIBRARIES, stdUnits } from "./package-catalog.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const read = (p) => readFileSync(`${REPO}/${p}`, "utf8");
const mustExist = (p) => assert.ok(existsSync(`${REPO}/${p}`), `${p} must exist`);
const states = (haystack, phrase) =>
  haystack.replace(/`/g, "").replace(/\s+/g, " ").includes(phrase.replace(/`/g, "").replace(/\s+/g, " "));

const roadmap = read("spec/roadmap.md");

describe("the roadmap's retirement law", () => {
  it("carries no remaining list — the open work points at todo.md", () => {
    assert.ok(!/^Remaining:/m.test(roadmap), "the roadmap's stage 'Remaining:' lists retired into todo.md");
    assert.ok(!/Not landed\./.test(roadmap), "the roadmap states what landed; 'Not landed' stages are todo.md's");
    const intro = roadmap.slice(roadmap.indexOf("## 4. The capability stages"));
    assert.ok(
      states(intro, "the open work lives in [todo.md](../todo.md)"),
      "the stage section's intro must point at todo.md for what remains",
    );
  });

  it("every stage subsection carries the todo.md pointer", () => {
    const stages = roadmap.split(/^### Stage /m).slice(1);
    assert.equal(stages.length, 11, "the roadmap carries the eleven stages");
    for (const stage of stages) {
      const name = stage.slice(0, stage.indexOf("\n"));
      assert.ok(stage.includes("todo.md"), `Stage ${name} must point its open work at todo.md`);
    }
  });
});

describe("the roadmap's anchored landed statements", () => {
  it("stage 1: the optional extern and the build identity ride the ABI chapter", () => {
    const abi = read("spec/abi.md");
    assert.ok(states(abi, 'extern "ns" optional fn'), "abi.md states the optional extern spelling");
    assert.ok(states(abi, "**The build identity**"), "abi.md carries the build identity record");
  });

  it("stage 2: the fn kind, the handle kind, the class law and the default record are abi.md's", () => {
    const abi = read("spec/abi.md");
    assert.ok(states(abi, "**The fn kind — closures crossing OUT.**"), "abi.md carries the fn kind");
    assert.ok(states(abi, "**The handle kind — instances crossing as held pointers.**"), "abi.md carries the handle kind");
    assert.ok(states(abi, "[Symbol.dispose]"), "abi.md carries the host-side release spelling");
    assert.ok(states(abi, "**A default record** (export parameters only)"), "abi.md carries the export default record");
    const help = read("packages/cli/src/help.ts");
    assert.ok(help.includes("#[export(worker)]") || help.includes("worker"), "the CLI help names the worker export surface");
  });

  it("stage 3: the why report, the opt levels and the entries law are in the tree", () => {
    const help = read("packages/cli/src/help.ts");
    assert.ok(help.includes("--report=why:<symbol>"), "the CLI help spells the why report");
    assert.ok(help.includes('"--opt <level>"'), "the CLI help spells the optimization levels");
    const abi = read("spec/abi.md");
    assert.ok(
      states(abi, "several loads compose against ONE core instance"),
      "abi.md chapter 9 carries the several-entries-over-one-runtime law",
    );
  });

  it("stage 5: comptime, the real-time mark, the reserved derive word and the panic hook are stated", () => {
    assert.ok(states(read("spec/reference/modules.md"), "= comptime f(args);"), "modules.md states the comptime call");
    assert.ok(read("spec/reference/realtime.md").includes("#[real_time]"), "realtime.md states the real-time mark");
    assert.ok(
      states(read("spec/reference/generics.md"), "a future #[derive] attribute"),
      "generics.md states the derive reservation (the attribute is not wired)",
    );
    assert.ok(read("spec/reference/builtins.md").includes("setPanicHook"), "builtins.md states the panic hook");
  });

  it("stage 6: the named std units exist, the count matches, the @rho-libs packages exist", () => {
    const units = stdUnits();
    assert.equal(units.length, 40, `the std tree carries 40 units, found ${units.length}`);
    const stated = /(\d+) units shipped in `@play-rho\/std`/.exec(roadmap);
    assert.ok(stated, "the roadmap states the std unit count");
    assert.equal(Number(stated[1]), units.length, "the roadmap's std unit count matches the std tree");
    for (const unit of ["atomic", "parallel", "securerandom", "log", "memory", "net", "env", "fs", "stream", "process", "clock"]) {
      assert.ok(units.includes(unit), `std/${unit} must exist — the roadmap names it`);
    }
    const byPkg = new Map(LIBRARIES.map((l) => [l.pkg, l]));
    for (const pkg of ["collections", "binary", "crypto", "decimal", "csv", "ini", "xml", "graphics", "audio", "web", "nn"]) {
      assert.ok(byPkg.has(pkg), `@rho-libs/${pkg} must exist — the roadmap names it`);
    }
    assert.ok(roadmap.includes("docs/ecosystem.md"), "the roadmap points at the ecosystem document for the package table");
    mustExist("docs/ecosystem.md");
  });

  it("stage 7: the threads tier, the real-time law and the engine matrix's tier rows are the tree's", () => {
    const atomics = read("spec/reference/atomics.md");
    assert.ok(states(atomics, '[build].features = ["threads"]'), "atomics.md states the threads tier's declaration");
    assert.ok(states(atomics, "**sequentially consistent**"), "atomics.md states the ordering law");
    const matrix = read("docs/engine-matrix.md");
    for (const tier of ["relaxed-simd", "tail-call", "memory64", "js-promise-integration"]) {
      assert.ok(new RegExp(`\\| \`${tier}\``).test(matrix), `the engine matrix carries the ${tier} tier row`);
      const row = matrix.split("\n").find((l) => l.includes(`\`${tier}\``));
      assert.ok(row && row.includes("Reserved"), `the ${tier} tier stays reserved — codegen landing must rewrite the roadmap's open list`);
    }
    mustExist("tools/enginematrix.test.mjs");
  });

  it("stage 8: the web package's extern groups and the real-hardware harness are the tree's", () => {
    const web = LIBRARIES.find((l) => l.pkg === "web");
    assert.ok(web, "@rho-libs/web must exist");
    assert.deepEqual(
      web.modules,
      ["canvas", "webaudio", "serial", "midi", "webgl", "webcodecs", "webgpu"],
      "the web package's modules are the host binding groups the roadmap names",
    );
    for (const group of ["rho_canvas", "rho_webaudio", "rho_serial", "rho_midi", "rho_webgl", "rho_webcodecs", "rho_webgpu"]) {
      // A unit is a file module (x.rho) or a directory module (x/mod.rho) —
      // the module law's two shapes.
      const stem = web.modules.find((m) => group.toLowerCase().includes(m));
      const unit = existsSync(`${REPO}/packages/rho-libs/web/${stem}.rho`)
        ? read(`packages/rho-libs/web/${stem}.rho`)
        : read(`packages/rho-libs/web/${stem}/mod.rho`);
      assert.ok(unit.includes(group), `the ${group} extern group is spelled in its unit`);
    }
    mustExist("packages/realhw/package.json");
  });

  it("stage 9: the build integrations and the publish gate exist", () => {
    for (const pkg of ["vite-plugin", "esbuild-plugin", "webpack-plugin", "register"]) {
      mustExist(`packages/${pkg}/package.json`);
    }
    mustExist("tools/publish.test.mjs");
  });

  it("stage 10: source maps are the CLI's flag and the ABI's chapter; the browser legs exist", () => {
    const help = read("packages/cli/src/help.ts");
    assert.ok(help.includes('"--sourcemap[=embedded|external]"'), "the CLI help spells the sourcemap flag");
    const abi = read("spec/abi.md");
    assert.match(abi, /^## Source maps \(optional\) \{#source-maps\}$/m, "abi.md carries the source-maps chapter");
    mustExist("tools/browser-contract-firefox.test.mjs");
  });

  it("stage 11: the matrix, the security review, the editions section and the security policy exist", () => {
    mustExist("docs/engine-matrix.md");
    mustExist("docs/security-review.md");
    mustExist("SECURITY.md");
    assert.match(read("spec/versions.md"), /^## Breaking after 0\.1\.0 — the minor slot, then editions$/m);
  });
});

describe("the versions policy's living numbers", () => {
  const versions = read("spec/versions.md");

  /** todo.md's open items: the `### NN.` headings, sorted. */
  function todoItems() {
    return [...read("todo.md").matchAll(/^### (\d+)\./gm)].map((m) => Number(m[1])).sort((a, b) => a - b);
  }

  /** The numbers a versions.md sentence names: `80–85, 96, 107–108, … and 132` */
  function expand(numbersText) {
    const out = [];
    for (const part of numbersText.replace(/\s+and\s+/g, ",").split(",").map((s) => s.trim())) {
      const range = /^(\d+)[–-](\d+)$/.exec(part);
      if (range) {
        for (let n = Number(range[1]); n <= Number(range[2]); n++) out.push(n);
      } else {
        out.push(Number(part));
      }
    }
    return out.sort((a, b) => a - b);
  }

  it("the ABI pair versions.md states is the pair the compiler declares", () => {
    const abiSource = read("packages/compiler/src/abi.ts");
    const major = /RHO_ABI_MAJOR = (\d+)/.exec(abiSource);
    const minor = /RHO_ABI_MINOR = (\d+)/.exec(abiSource);
    assert.ok(major && minor, "the compiler source declares the ABI pair");
    const stated = new RegExp(`ABI pair\\s+${major[1]}\\.${minor[1]} \\(`).exec(versions.replace(/\n/g, " "));
    assert.ok(
      stated,
      `versions.md must state the ABI pair the compiler declares (${major[1]}.${minor[1]}) — regenerate the sentence`,
    );
  });

  it("the todo items versions.md names are exactly todo.md's open headings", () => {
    const sentence = /the working\s+list is todo\.md, whose open items are ([^)]*)\)/.exec(versions);
    assert.ok(sentence, "versions.md carries the working-plan sentence with its item numbers");
    const named = expand(sentence[1]);
    const open = todoItems();
    assert.deepEqual(
      named,
      open,
      `versions.md's item list drifted from todo.md — the open items are ${open.join(", ")}; regenerate the sentence`,
    );
  });
});
