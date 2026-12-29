/**
 * The planning documents' freshness pin: the errors-page pattern applied
 * to the roadmap and the versions policy. `spec/roadmap.md` states the
 * working direction, the capability stages and the validation scenarios
 * as present-tense law — it is not a landing history and not a remaining
 * list. The voice law here keeps it that way: no working-list pointer
 * (`todo.md`) may appear anywhere in the file, no stage may narrate its
 * open remainder, and every stage subsection must state its capability
 * set in the present tense — an edit that re-grows a landed-history
 * narration or an open-work pointer fails here.
 *
 * Every capability statement the roadmap makes is anchored to the place
 * that makes it true: the spec chapter that states the law, the CLI help
 * that spells the flag, the package catalog that owns the package list,
 * the lab record that carries the numbers. This file ties each anchored
 * sentence to its anchor, so a change that moves the tree away from what
 * the roadmap says (a flag renamed, a unit moved out of std, a tier's
 * codegen landing or a chapter moving) fails here.
 *
 * `spec/versions.md` pins one living number the same way: the ABI pair it
 * states must be the pair the compiler source declares. Its prose names
 * no working-list pointer and no working-list item — the policy states
 * the versioning law, and the tree's own tests are its enforcement.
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

describe("the roadmap's voice law", () => {
  it("carries no working-list pointer — direction, stages and scenarios are its whole subject", () => {
    assert.ok(!/todo\.md/.test(roadmap), "the roadmap names the working list nowhere — it states direction, not a division of open work");
    assert.ok(!/working list|working plan/i.test(roadmap), "no working-list narration in the roadmap");
  });

  it("states its capability sets in present tense, never as a landing history", () => {
    assert.ok(!/\bLanded:/.test(roadmap), "stage sections state capability sets as present law, not 'Landed:' narration");
    assert.ok(!/^Remaining:/m.test(roadmap), "the roadmap's stages carry no 'Remaining:' lists");
    assert.ok(!/Not landed\./.test(roadmap), "the roadmap states what the stages carry; 'Not landed' stages are not its register");
    assert.ok(!/landed\b/i.test(roadmap), "the landing verb has left the roadmap's voice");
    assert.ok(!/what remains open|open remainder|remains? open here|is owed/i.test(roadmap), "no stage narrates an open remainder");
  });

  it("every stage subsection states its capability set", () => {
    const stages = roadmap.split(/^### Stage /m).slice(1);
    assert.equal(stages.length, 11, "the roadmap carries the eleven stages");
    for (const stage of stages) {
      const name = stage.slice(0, stage.indexOf("\n"));
      assert.ok(stage.includes("The stage carries"), `Stage ${name} must state its capability set in the present tense`);
      assert.ok(!/todo/i.test(stage), `Stage ${name} must not cite the working list`);
    }
  });

  it("the stage section's intro states the present-law frame", () => {
    const intro = roadmap.slice(roadmap.indexOf("## 4. The capability stages"));
    assert.ok(
      states(intro, "Each subsection states the stage's capability set as present law"),
      "the stage section's intro must state the present-law frame",
    );
    assert.ok(
      states(intro, "everything named below is compiled and run by the test suite"),
      "the intro must keep the tested-tree anchor",
    );
  });
});

describe("the roadmap's anchored capability statements", () => {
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
    assert.equal(units.length, 44, `the std tree carries 44 units, found ${units.length}`);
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
    for (const tier of ["relaxed-simd", "memory64", "js-promise-integration"]) {
      assert.ok(new RegExp(`\\| \`${tier}\``).test(matrix), `the engine matrix carries the ${tier} tier row`);
      const row = matrix.split("\n").find((l) => l.includes(`\`${tier}\``));
      assert.ok(row && row.includes("Reserved"), `the ${tier} tier stays reserved — codegen landing must rewrite its row`);
    }
    const tailCallRow = matrix.split("\n").find((l) => l.startsWith("| Tail calls |") && l.includes("`tail-call`"));
    assert.ok(tailCallRow && tailCallRow.includes("return_call"), "the engine matrix carries the tail-call codegen tier row and its byte mark");
    assert.ok(!tailCallRow.includes("Reserved"), "the tail-call tier is a landed codegen tier, not a reserved row");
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
      const unit = existsSync(`${REPO}/packages/rho-libs/web/src/${stem}.rho`)
        ? read(`packages/rho-libs/web/src/${stem}.rho`)
        : read(`packages/rho-libs/web/src/${stem}/mod.rho`);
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
    mustExist("spec/internals/security-review.md");
    mustExist("SECURITY.md");
    assert.match(read("spec/versions.md"), /^## Breaking after 0\.1\.0 — the minor slot, then editions$/m);
  });
});

describe("the versions policy's living numbers", () => {
  const versions = read("spec/versions.md");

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

  it("versions.md states the versioning law without a working-list pointer", () => {
    assert.doesNotMatch(versions, /todo\.md/, "versions.md names no working-list pointer — the policy states the law, the tree's tests enforce it");
    assert.doesNotMatch(versions, /item \d+/, "no spec chapter cites a working-list item");
  });
});
