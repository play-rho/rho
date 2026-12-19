import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { listExamples } from "./examples.mjs";

const README = fileURLToPath(new URL("../README.md", import.meta.url));
const markdown = readFileSync(README, "utf8");

/** Every fenced block with its info string, the code and what follows it. */
function fencedBlocks() {
  const blocks = [];
  const pattern = /```([a-z]*)\n([\s\S]*?)\n```/g;
  for (const match of markdown.matchAll(pattern)) {
    const rest = markdown.slice(match.index + match[0].length);
    const next = rest.search(/\n```|^## /m);
    blocks.push({ language: match[1], code: match[2], after: next === -1 ? rest : rest.slice(0, next) });
  }
  return blocks;
}

/** The markdown with fenced blocks and inline code removed, for prose-only scans. */
function proseOnly() {
  return markdown
    .replace(/```[a-z]*\n[\s\S]*?\n```/g, "")
    .replace(/`[^`\n]*`/g, "");
}

/**
 * The builtin `std` dependency every host registers: a README block that says
 * `import "std/json";` compiles exactly as it does under `rho run`, with the
 * repo's `std/` directory as the dependency root.
 */
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const STD_DIR = fileURLToPath(new URL("../std/", import.meta.url));

/**
 * The README blocks are in-memory: the root file ("<root>") has no directory
 * on disk, so a relative import has nothing to answer against. Only the std
 * dependency's rooted candidates and a std unit's own relative sibling
 * imports resolve — both straight out of the std directory.
 */
function readmeResolve(path, importingFile) {
  const target = path.startsWith(STD_DIR)
    ? path
    : importingFile.startsWith(STD_DIR)
      ? resolve(STD_DIR, path)
      : null;
  if (target === null) return null;
  try {
    return readFileSync(target, "utf8");
  } catch {
    return null;
  }
}

async function run(code) {
  const compiled = compile(code, {
    resolve: readmeResolve,
    scopes: [{ dir: REPO_ROOT, dependencies: [{ name: "std", root: STD_DIR }] }],
  });
  assert.equal(
    compiled.ok,
    true,
    `the README shows a program that does not compile:\n${compiled.diagnostics
      .map((d) => `${d.severity}: ${d.message}`)
      .join("\n")}\n---\n${code}`,
  );
  const stdout = { text: "" };
  const instance = await instantiateRho(compiled.wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  return {
    value: instance.exports.main ? String(instance.exports.main()) : undefined,
    liveObjects: instance.exports.__rho_live_objects(),
    stdout: stdout.text,
  };
}

describe("README", () => {
  const blocks = fencedBlocks();

  it("shows rho programs, so the checks below have something to check", () => {
    assert.ok(blocks.filter((block) => block.language === "rho").length >= 2);
  });

  // Comments are only comments: the README states every program's outcome
  // in its prose, so no machine-read annotation may ride after a fence.
  it("carries no machine-read result or prints annotations", () => {
    assert.ok(!/<!-- (result|prints):/.test(markdown), "a `<!-- result: -->` or `<!-- prints: -->` annotation is a machine expectation in a comment — state the value in the prose instead");
  });

  for (const [index, block] of blocks.entries()) {
    if (block.language !== "rho") continue;
    it(`rho block ${index + 1}: compiles, runs cleanly and leaks nothing`, async () => {
      const { liveObjects } = await run(block.code);
      assert.equal(liveObjects, 0, "the program left heap objects alive");
    });
  }

  it("opens with the first playground example, word for word", () => {
    const first = blocks.find((block) => block.language === "rho");
    const fibonacci = listExamples(fileURLToPath(new URL("../examples/", import.meta.url))).find(
      (example) => example.file === "01-fibonacci.rho",
    );
    assert.equal(first.code + "\n", fibonacci.program);
  });

  it("opens 'Get started' with the install-and-scaffold session the project tests cover", () => {
    assert.match(markdown, /npm install -g @play-rho\/cli\n```\n\n.*?\n\n```sh\nrho init hello\ncd hello\nrho run\n# hello, world\n```/s);
  });

  it("shows a checkout session whose two commands are covered by the CLI tests", () => {
    assert.match(
      markdown,
      /node packages\/cli\/dist\/cli\.js run examples\/01-fibonacci\.rho\n# 55\nnode packages\/cli\/dist\/cli\.js check examples\/03-result\.rho\n# examples\/03-result\.rho: ok\n/,
    );
  });

  it("spells the pre-registry tarball recipe in Packages: six packs, six tarballs, one npm install", () => {
    const block = blocks.find((b) => b.code.includes("pack-destination") && b.code.includes("npm install"));
    assert.ok(block, "no tarball recipe block in the Packages section");
    for (const stem of ["compiler", "cli", "vite-plugin", "lsp", "playground", "std"]) {
      assert.ok(
        block.code.includes(`play-rho-${stem}-<version>.tgz`),
        `the recipe's npm install names the ${stem} tarball`,
      );
    }
    assert.ok(
      markdown.includes("workspace:^"),
      "the recipe's prose says why pnpm packs (the workspace:^ rewrite npm pack leaves in place)",
    );
  });

  it("links only to files that exist in the repository", () => {
    const prose = proseOnly();
    let checked = 0;
    for (const [, label, target] of prose.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)) {
      if (/^(?:https?:|#)/.test(target)) continue;
      checked += 1;
      assert.ok(
        exists(new URL(target, `file://${README}`)),
        `the README links to '${target}' (${label}), which does not exist`,
      );
    }
    assert.ok(checked >= 3, "the README should link to files in the repository");
  });
});

function exists(url) {
  try {
    readFileSync(url);
    return true;
  } catch {
    return false;
  }
}
