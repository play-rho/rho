import { describe, it } from "node:test";
import { repoDependencyTable } from "./package-catalog.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { listExamples } from "./examples.mjs";
import { resolveCandidate } from "./import-resolver.mjs";

const README = fileURLToPath(new URL("../README.md", import.meta.url));
const markdown = readFileSync(README, "utf8");

/** Every fenced block with its info string, the code and what follows it. */
function fencedBlocks(text = markdown) {
  const blocks = [];
  const pattern = /```([a-z]*)\n([\s\S]*?)\n```/g;
  for (const match of text.matchAll(pattern)) {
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
 * `import "std/json";` compiles exactly as it does under `rho run`, with
 * @play-rho/std's canonical source root (packages/std/src) as the dependency
 * root.
 */
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const STD_DIR = fileURLToPath(new URL("../packages/std/src/", import.meta.url));

/**
 * The README blocks are in-memory: the root file ("<root>") has no directory
 * on disk, so a relative import has nothing to answer against. Only the std
 * dependency's rooted candidates resolve — a file module answers with a
 * located source, a directory module with its whole tree, and a unit's bare
 * sibling imports ride the package-root location's rooted spellings.
 * Answering a RELATIVE spelling out of the std root would hand the compiler
 * a different file than the one it probed, and the import would read as two
 * modules.
 */
function readmeResolve(path, importingFile) {
  return path.startsWith(STD_DIR) ? resolveCandidate(path, importingFile) : null;
}

async function run(code) {
  const project = compileProject(code, {
    resolve: readmeResolve,
    scopes: [{ dir: join(REPO_ROOT, "tools"), dependencies: repoDependencyTable() }],
  });
  const compiled = project.result;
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
  const returned = instance.exports.main ? instance.exports.main() : undefined;
  return {
    value: instance.exports.main
      ? returned === undefined
        ? "()" // the unit shape: main returns nothing, the run exits 0
        : String(returned)
      : undefined,
    liveObjects: instance.exports.__rho_live_objects(),
    stdout: stdout.text,
  };
}

/**
 * The results the README's prose states for its runnable blocks, pinned
 * against the real runs ("fib(10) answers 55", the printed average, …).
 * Each entry keys a block by a distinctive line of its source and carries
 * the documented main() value and, where the prose names printed lines, the
 * exact stdout. A block the table matches by nothing fails the coverage
 * check below, so a new runnable block must state — and here pin — its
 * result.
 */
const BLOCK_RESULTS = [
  {
    name: "the quick-start program",
    marker: '"${feed.len()} readings, average ${t:.1} C"',
    value: "()",
    stdout: "3 readings, average 12.3 C\n",
  },
  {
    name: "fib",
    marker: "fib(n - 1) + fib(n - 2)",
    value: "()",
    stdout: "fib(10) = 55\n",
  },
  {
    name: "divide, ? and format specs",
    marker: 'return Err("division by zero");',
    value: "()",
    stdout: "84 / 2 = 42\npi is about 3.14\n",
  },
];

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
    const pin = BLOCK_RESULTS.find((entry) => block.code.includes(entry.marker));
    it(`rho block ${index + 1}${pin ? ` (${pin.name})` : ""}: compiles, runs cleanly and leaks nothing`, async () => {
      const { value, liveObjects, stdout } = await run(block.code);
      assert.equal(liveObjects, 0, "the program left heap objects alive");
      if (pin) {
        assert.equal(
          value,
          pin.value,
          `the prose states the program answers ${pin.value}; main() returned ${value}`,
        );
        if (pin.stdout !== undefined) {
          assert.equal(
            stdout,
            pin.stdout,
            "the prose states printed lines the run did not produce",
          );
        }
      }
    });
  }

  it("pins a documented result for every runnable block that states one", () => {
    for (const pin of BLOCK_RESULTS) {
      assert.ok(
        blocks.some((block) => block.language === "rho" && block.code.includes(pin.marker)),
        `the result pin '${pin.name}' matches no README block — the block moved or changed; re-key the pin`,
      );
    }
    // The README is the landing page: every rho block it carries states its
    // result in the prose, so every runnable block must match a pin and the
    // prose result cannot drift silently.
    const mainBlocks = blocks.filter(
      (block) => block.language === "rho" && /\bfn main\(\)/.test(block.code),
    );
    for (const block of mainBlocks) {
      assert.ok(
        BLOCK_RESULTS.some((pin) => block.code.includes(pin.marker)),
        `a runnable README block states no pinned result:\n${block.code}`,
      );
    }
    assert.ok(
      mainBlocks.length >= BLOCK_RESULTS.length,
      "a result pin keyed a block without a main — re-key it to the program whose prose states the value",
    );
  });

  it("opens the language taste with the first playground example, word for word", () => {
    // The front door's first tour block is the playground's own opening
    // example, verbatim.
    const taste = markdown.slice(markdown.indexOf("## A taste of the language"));
    const first = fencedBlocks(taste).find((block) => block.language === "rho");
    const fibonacci = listExamples(fileURLToPath(new URL("../examples/", import.meta.url))).find(
      (example) => example.file === "fibonacci.rho",
    );
    assert.equal(first.code + "\n", fibonacci.program);
  });

  it("opens the front door with the install line and the single-file quick start", () => {
    // The install block tells the truth: the packages are not on a registry
    // yet, so the command builds the CLI from this repository, and the link
    // puts `rho` on PATH where npm scripts see it too (an alias does not
    // reach the shell npm spawns). The quick start is one file, one run
    // command, its printed line in the prose.
    assert.match(markdown, /```sh\npnpm install && pnpm build\ncd packages\/cli && npm link && cd \.\.\/\.\.\n```/);
    assert.ok(!markdown.includes("npm install -g @play-rho/cli"), "the registry's rho is somebody else's package — the front door must not recommend installing it");
    assert.ok(!markdown.includes("alias rho="), "a shell alias never reaches the shell npm scripts run — the front door teaches the link");
    assert.match(markdown, /```sh\nrho run temps\.rho\n# 3 readings, average 12\.3 C\n```/);
  });

  it("carries the library session from scaffold to TS consumer", () => {
    // The session the front door teaches is the one that runs: scaffold,
    // test, build, pack, install the tarball in a fresh directory, call it.
    assert.match(markdown, /```sh\nrho init --lib sample\ncd sample\nnpm test         # runs rho test: the suite passes before you write a line\nnpm run build    # rho build --lib: the artifact set lands in dist\/\nnpm run pack     # build, then npm pack: dist\/sample-0\.1\.0\.tgz\n```/);
    assert.match(markdown, /```sh\nmkdir \.\.\/consumer && cd \.\.\/consumer\nnpm init -y\nnpm install \.\.\/sample\/dist\/sample-0\.1\.0\.tgz\n```/);
    assert.match(markdown, /import sample, \{ loadSample, type SampleRhoModule \} from "sample";/);
  });

  it("shows the generated package.json projection the build writes", () => {
    // The front door shows the manifest the consumer's npm reads; the fence
    // must stay the shape `rho build --lib` really emits (identity from the
    // project's rho.toml, one entry point through the glue, the artifact
    // set as the files list, no toolchain marker).
    const [projection] = blocks.filter(
      (block) => block.language === "json" && block.code.includes('"sample.d.ts"'),
    );
    assert.ok(projection, "no generated package.json fence beside the library build");
    const parsed = JSON.parse(projection.code);
    assert.equal(parsed.name, "sample");
    assert.equal(parsed.version, "0.1.0");
    assert.deepEqual(parsed.exports["."], { types: "./sample.d.ts", default: "./sample.js" });
    assert.deepEqual(parsed.files, ["sample.wasm", "sample.js", "sample.d.ts", "sample.abi.json"]);
    assert.equal(parsed.sideEffects, false);
    assert.equal(parsed.rho, undefined, "the generated manifest carries no toolchain marker");
  });

  it("shows a checkout session whose two commands are covered by the CLI tests", () => {
    assert.match(
      markdown,
      /node packages\/cli\/dist\/cli\.js run examples\/fibonacci\.rho\n# fib\(10\) = 55\nnode packages\/cli\/dist\/cli\.js check examples\/result\.rho\n# examples\/result\.rho: ok\n/,
    );
  });

  it("spells the pre-registry tarball recipe in Packages: ten packs, ten tarballs, one npm install", () => {
    const block = blocks.find((b) => b.code.includes("pack-destination") && b.code.includes("npm install"));
    assert.ok(block, "no tarball recipe block in the Packages section");
    for (const stem of ["compiler", "cli", "vite-plugin", "register", "esbuild-plugin", "webpack-plugin", "lsp", "playground", "std", "prettier-plugin-rho"]) {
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
