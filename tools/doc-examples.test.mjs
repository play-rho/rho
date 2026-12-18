/**
 * The tested-examples law: every fenced rho block inside a `///` doc run of
 * every shipped std unit and every showcased example must COMPILE, and a
 * block carrying `// expect-print:` lines must RUN and print exactly those
 * lines, leak-free — the same bar `examples/*.rho` are held to
 * (tools/examples.test.mjs), applied to the code examples the docs show.
 *
 * The compile plan (a block documents a module's usage, so a block in
 * `std/<unit>.rho` compiles as a driver importing `std/<unit>.rho`; a block
 * in an example's doc run compiles standalone) and the scan come from
 * tools/doc-examples.mjs; the conventions themselves are the compiler's
 * `doc-text` module, pinned in its own suite. This file also proves the
 * check has teeth: a deliberately broken block in a fixture below must
 * fail.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compile,
  instantiateRho,
  rhoClockGroupFor,
} from "../packages/compiler/dist/src/index.js";
import { docBlocksOf, docCompilePlan } from "./doc-examples.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const STD_DIR = join(ROOT, "std");
const EXAMPLES_DIR = join(ROOT, "examples");

/** The disk resolver the CLI compiles with: an import path as written, resolved against the importing file's directory. */
function resolveImport(path, importingFile) {
  try {
    return readFileSync(resolve(dirname(importingFile), path), "utf8");
  } catch {
    return null;
  }
}

/** The std units the reference pages document (top-level sources only; std/tests are drivers, not docs). */
const STD_UNITS = readdirSync(STD_DIR).filter((f) => f.endsWith(".rho")).sort().map((f) => f.replace(/\.rho$/, ""));

/** The showcased examples, exactly the set tools/examples.test.mjs compiles. */
const EXAMPLE_FILES = [
  ...readdirSync(EXAMPLES_DIR).filter((f) => f.endsWith(".rho")).sort().map((f) => join("examples", f)),
  ...readdirSync(join(ROOT, "lab", "kernels", "bench"))
    .filter((f) => f.endsWith(".rho"))
    .sort()
    .map((f) => join("lab", "kernels", "bench", f)),
];

/** One compile+run of a doc block, exactly the bar the example harness holds. */
async function runDocBlock(file, block) {
  const plan = docCompilePlan(block, file);
  const compiled = compile(plan.source, { path: plan.path, resolve: resolveImport, scopes: plan.scopes });
  const diagnostics = compiled.ok
    ? []
    : compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`);
  assert.equal(
    compiled.ok,
    true,
    `a doc block (${file.label}, section ${block.section ?? "(summary)"}) must compile — it documents usage:\n` +
      `${plan.source}\n---\n${diagnostics.join("\n")}`,
  );
  assert.equal(compiled.rcVerify?.ok, true, "RC balance verification failed for a doc block");
  if (block.expectPrint.length === 0) {
    return { stdout: "", compiled };
  }
  const stdout = { text: "" };
  const groups = { ...(rhoClockGroupFor(compiled.wasm) ?? {}) };
  const imports = Object.keys(groups).length > 0 ? { imports: groups } : undefined;
  const instance = await instantiateRho(
    compiled.wasm.slice(),
    (chunk, fd) => {
      if (fd === 1) stdout.text += chunk;
    },
    undefined,
    imports,
  );
  instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  assert.equal(live, 0, `a doc block's driver must end leak-free (${file.label}, section ${block.section ?? "(summary)"})`);
  return { stdout: stdout.text, compiled };
}

describe("doc examples compile (std)", () => {
  for (const unit of STD_UNITS) {
    const source = readFileSync(join(STD_DIR, `${unit}.rho`), "utf8");
    const blocks = docBlocksOf(source);
    if (blocks.length === 0) continue;
    const file = { kind: "std", unit, stdDir: STD_DIR, label: `std/${unit}.rho` };
    for (const [at, block] of blocks.entries()) {
      const name = `${file.label} #${at + 1} (${block.section ?? "summary"})`;
      if (block.expectPrint.length > 0) {
        it(`${name}: compiles, runs, prints its // expect-print: lines`, async () => {
          const { stdout } = await runDocBlock(file, block);
          assert.equal(
            stdout,
            block.expectPrint.join("\n") + "\n",
            `the doc block's printed output must equal its // expect-print: lines (${name})`,
          );
        });
      } else {
        it(`${name}: compiles as a driver importing std/${unit}.rho`, async () => {
          await runDocBlock(file, block);
        });
      }
    }
  }

  it("every std unit carries example blocks at all (the law needs something to check)", () => {
    const carrying = STD_UNITS.filter((unit) => {
      const source = readFileSync(join(STD_DIR, `${unit}.rho`), "utf8");
      return docBlocksOf(source).length > 0;
    });
    assert.deepEqual(carrying, STD_UNITS);
  });
});

describe("doc examples compile (examples/ and the lab bench kernels)", () => {
  for (const rel of EXAMPLE_FILES) {
    const source = readFileSync(join(ROOT, rel), "utf8");
    const blocks = docBlocksOf(source);
    if (blocks.length === 0) continue;
    const file = {
      kind: "example",
      dir: join(ROOT, rel, ".."),
      path: join(ROOT, rel),
      stdDir: STD_DIR,
      label: rel,
    };
    for (const [at, block] of blocks.entries()) {
      const name = `${file.label} #${at + 1} (${block.section ?? "summary"})`;
      if (block.expectPrint.length > 0) {
        it(`${name}: compiles, runs, prints its // expect-print: lines`, async () => {
          const { stdout } = await runDocBlock(file, block);
          assert.equal(stdout, block.expectPrint.join("\n") + "\n", `the doc block's output must match (${name})`);
        });
      } else {
        it(`${name}: compiles standalone`, async () => {
          await runDocBlock(file, block);
        });
      }
    }
  }
});

describe("the check has teeth", () => {
  it("a deliberately broken doc block fails to compile", () => {
    // A run whose fenced block calls an undefined function with a wrong
    // signature: the law must catch it, with a diagnostic naming the truth.
    const source = [
      "/// A module whose docs lie.",
      "///",
      "/// # Example",
      "///",
      "/// ```rho",
      "/// fn main() -> i32 {",
      "///   noSuchFn(1)",
      "/// }",
      "/// ```",
      "pub fn real() -> i32 {",
      "  1",
      "}",
    ].join("\n");
    const blocks = docBlocksOf(source);
    assert.equal(blocks.length, 1, "the fixture's one fenced block is found");
    const plan = docCompilePlan(blocks[0], { kind: "std", unit: "fixture", stdDir: STD_DIR, label: "fixture" });
    const compiled = compile(plan.source, { path: plan.path, resolve: resolveImport, scopes: plan.scopes });
    assert.equal(compiled.ok, false, "the broken block must not compile");
    assert.ok(
      compiled.diagnostics.some((d) => d.severity === "error" && /noSuchFn/.test(d.message)),
      `an error must name the block's lie, got: ${compiled.diagnostics.map((d) => d.message).join("; ")}`,
    );
  });

  it("a non-rho fenced block is documentation, not a code example — it is not compiled", () => {
    const source = [
      "/// Output, not code:",
      "///",
      "/// ```text",
      "/// fn ThisIsNotCompiled(even: if it looks like rho) {}",
      "/// ```",
      "pub fn real() -> i32 {",
      "  1",
      "}",
    ].join("\n");
    assert.deepEqual(docBlocksOf(source), [], "a ```text block is not a code example");
  });
});
