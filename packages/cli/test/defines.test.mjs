/**
 * Black-box tests of the build-time constants and the build identity:
 * `rho build --set NAME=value`, the manifest's `[build.define]`
 * table, the `[build.comptime]` evaluation budgets, `--build-id
 * <none|content|hash|string>` into the module's `rho_abi`
 * section, and `rho run --build-info` printing it. Each run starts the built
 * CLI as a new process, exactly the way a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { installPackage, STD_PKG_ROOT } from "./std-fixture.mjs";
import { instantiateRho, readRhoAbi, sha256BytesHex } from "@play-rho/compiler";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run the CLI from inside `dir`, so manifest discovery sees that tree. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-defines-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A project scaffolded by hand: `[package]` with `name`, plus `extra` appended. */
function makeProject(dir, name, extra = "", main = PROGRAM) {
  const project = join(dir, name);
  mkdirSync(join(project, "src"), { recursive: true });
  // The std/test suites declare the standard library beside whatever the
  // leg's own manifest extra spells.
  writeFileSync(
    join(project, "rho.toml"),
    `[package]\nname = "${name}"\n${extra}\n[dependencies]\nstd = { package = "@play-rho/std", version = "^0.1.0" }\n`,
  );
  installPackage(project, "@play-rho/std", STD_PKG_ROOT);
  writeFileSync(join(project, "src", "main.rho"), main);
  return project;
}

const PROGRAM = [
  'const GIT_HASH: string = "dev";',
  'const SCALE: i32 = 1;',
  "fn main() -> i32 {",
  '  println("hash=${GIT_HASH} scale=${SCALE}");',
  "  0",
  "}",
].join("\n");

/** Run a compiled module in-process and capture its stdout. */
async function runWasm(wasmPath) {
  let stdout = "";
  const instance = await instantiateRho(readFileSync(wasmPath), (text) => {
    stdout += text;
  });
  instance.exports.main();
  return stdout;
}

describe("build --set and [build.define]", () => {
  it("[build.define] reaches the built module; --set overrides per key", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, "demo", '\n[build.define]\nGIT_HASH = "manifest-hash"\n');
      const out = join(project, "demo.wasm");
      const build = rhoIn(project, "build", "-o", out);
      assert.equal(build.status, 0, build.stderr);
      assert.match(await runWasm(out), /hash=manifest-hash scale=1/);
      const flagged = rhoIn(project, "build", "-o", out, "--set", "GIT_HASH=flag-hash", "--set", "SCALE=7");
      assert.equal(flagged.status, 0, flagged.stderr);
      assert.match(await runWasm(out), /hash=flag-hash scale=7/);
    });
  });

  it("the same inputs — --set included — build byte-identical modules; a different value differs", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, "demo");
      const a = join(project, "a.wasm");
      const b = join(project, "b.wasm");
      const c = join(project, "c.wasm");
      assert.equal(rhoIn(project, "build", "-o", a, "--set", "GIT_HASH=abc", "--set", "SCALE=2").status, 0);
      assert.equal(rhoIn(project, "build", "-o", b, "--set", "SCALE=2", "--set", "GIT_HASH=abc").status, 0);
      assert.equal(rhoIn(project, "build", "-o", c, "--set", "GIT_HASH=abc", "--set", "SCALE=3").status, 0);
      assert.deepEqual(readFileSync(a), readFileSync(b), "same inputs in a different flag order: identical");
      assert.notDeepEqual(readFileSync(a), readFileSync(c), "a different value changes the bytes");
    });
  });

  it("a mismatched --set value is a compile error naming both sides (E0235), exit 1", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, "demo");
      const run = rhoIn(project, "build", "--set", "SCALE=true");
      assert.equal(run.status, 1);
      assert.match(run.stderr, /E0235/);
      assert.match(run.stderr, /'SCALE'/);
      assert.match(run.stderr, /'true'/);
    });
  });

  it("an unknown --set name warns (W0204) and still builds", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, "demo");
      const run = rhoIn(project, "build", "--set", "NOT_A_CONST=1");
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stderr, /W0204/);
      assert.match(run.stderr, /'NOT_A_CONST'/);
    });
  });

  it("a malformed --set spelling is a usage error", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, "demo");
      const noEquals = rhoIn(project, "build", "--set", "GIT_HASH");
      assert.equal(noEquals.status, 2);
      assert.match(noEquals.stderr, /--set expects NAME=value/);
      const twice = rhoIn(project, "build", "--set", "GIT_HASH=a", "--set", "GIT_HASH=b");
      assert.equal(twice.status, 2);
      assert.match(twice.stderr, /names 'GIT_HASH' twice/);
    });
  });

  it("rho test sees the manifest's values", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, "demo", '\n[build.define]\nGIT_HASH = "manifest-hash"\n');
      mkdirSync(join(project, "tests"), { recursive: true });
      writeFileSync(
        join(project, "tests", "defines.test.rho"),
        [
          '// title: manifest defines reach the test build',
          "",
          'import "std/test";',
          "",
          'const GIT_HASH: string = "dev";',
          'const SCALE: i32 = 1;',
          "",
          "fn main() -> i32 {",
          "  let mut s = test.suite();",
          '  s.isTrue("hash from the manifest", GIT_HASH == "manifest-hash");',
          '  s.eqI32("scale default", 1, SCALE);',
          "  println(s.report());",
          "  s.exitCode()",
          "}",
        ].join("\n"),
      );
      const run = rhoIn(project, "test");
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.match(run.stdout, /1 passed/);
    });
  });
});

describe("[build.comptime] evaluation budgets", () => {
  // A comptime evaluation that outruns any budget: a recursion the step
  // counter blows through long before the call returns. Never spelled
  // without a max-steps ceiling well under the default.
  const SPIN = [
    "fn spin(n: i32) -> i32 {",
    "  if n <= 0 {",
    "    0",
    "  } else {",
    "    spin(n - 1) + 1",
    "  }",
    "}",
    "const T: i32 = comptime spin(100000);",
    "fn main() -> i32 { 0 }",
  ].join("\n");

  it("a max-steps ceiling the evaluation overruns refuses the build, naming the budget (E0236)", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, "capped", "\n[build.comptime]\nmax-steps = 1000\n", SPIN);
      const run = rhoIn(project, "build");
      assert.equal(run.status, 1);
      assert.match(run.stderr, /error\[E0236\]/);
      assert.match(run.stderr, /comptime evaluation of 'T' exceeded the step budget \(1000 steps/);
      assert.match(run.stderr, /raise \[build\.comptime\] max-steps or simplify the computation/);
    });
  });

  it("budgets the evaluation fits build and run clean", async () => {
    await inScratch(async (dir) => {
      const main = [
        "fn sq(n: i32) -> i32 { n * n }",
        "const T: i32 = comptime sq(6);",
        "fn main() -> i32 {",
        '  println("t=${T}");',
        "  0",
        "}",
      ].join("\n");
      const project = makeProject(dir, "fits", "\n[build.comptime]\nmax-steps = 1000000\nmax-depth = 64\n", main);
      const out = join(project, "fits.wasm");
      const build = rhoIn(project, "build", "-o", out);
      assert.equal(build.status, 0, build.stderr);
      assert.match(await runWasm(out), /t=36/);
    });
  });

  it("malformed [build.comptime] keys are manifest refusals naming the key and the constraint", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, "sick");
      const manifestPath = join(project, "rho.toml");
      const cases = [
        [
          "[build]\ncomptime = 3\n",
          `'comptime' must be a table ([build.comptime] with max-steps and max-depth), found integer`,
        ],
        ["[build.comptime]\nbogus = 1\n", `unknown '[build.comptime]' key 'bogus' — known keys: max-steps, max-depth`],
        ["[build.comptime]\nmax-steps = 0\n", `'[build.comptime] max-steps' must be a positive integer, found integer`],
        ['[build.comptime]\nmax-steps = "fast"\n', `'[build.comptime] max-steps' must be a positive integer, found string`],
      ];
      for (const [extra, message] of cases) {
        writeFileSync(manifestPath, `[package]\nname = "sick"\n${extra}`);
        const result = rhoIn(project, "build");
        assert.equal(result.status, 1, `build should fail on: ${extra}`);
        assert.equal(result.stderr, `error: rho.toml: ${message}\n`, `build on: ${extra}`);
      }
    });
  });
});

describe("--build-id and --build-info", () => {
  it("the default build records none; a literal --build-id is printed by rho run --build-info", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, "demo");
      const out = join(project, "demo.wasm");
      assert.equal(rhoIn(project, "build", "-o", out).status, 0);
      assert.equal(readRhoAbi(readFileSync(out)).buildId, "");
      const none = rhoIn(project, "run", "--build-info");
      assert.match(none.stdout, /^build-id: none$/m);
      const marked = rhoIn(project, "build", "-o", out, "--build-id=v2.3.1");
      assert.equal(marked.status, 0, marked.stderr);
      assert.equal(readRhoAbi(readFileSync(out)).buildId, "v2.3.1");
      // A run's own compile records it the same way, and --build-info prints it.
      const printed = rhoIn(project, "run", "--build-id=v2.3.1", "--build-info");
      assert.match(printed.stdout, /^build-id: v2\.3\.1$/m);
      // The section's other identity fields ride the same print.
      assert.match(printed.stdout, /^abi: \d+\.\d+, compiler: /m);
    });
  });

  it("the prebuilt module carries the answer: rho run <module.wasm> --build-info reads its own section", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, "demo");
      const out = join(project, "demo.wasm");
      assert.equal(rhoIn(project, "build", "-o", out, "--build-id=release-42").status, 0);
      const printed = rhoIn(project, "run", out, "--build-info");
      assert.match(printed.stdout, /^build-id: release-42$/m);
    });
  });

  it("the content mode digests source and defines; the same inputs give the same identity", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, "demo", '\n[build.define]\nGIT_HASH = "m1"\n');
      let first = "";
      for (const run of [1, 2]) {
        const info = rhoIn(project, "run", "--build-id=content", "--build-info");
        assert.equal(info.status, 0, info.stderr);
        const id = info.stdout.match(/^build-id: ([0-9a-f]{64})$/m)?.[1];
        assert.ok(id, `run ${run}: the identity is one SHA-256 hex string`);
        if (first === "") first = id;
        else assert.equal(id, first, "same inputs: same identity");
      }
      // A changed define (the --set override) changes the identity.
      const changed = rhoIn(project, "run", "--build-id=content", "--set", "GIT_HASH=m2", "--build-info");
      const id2 = changed.stdout.match(/^build-id: ([0-9a-f]{64})$/m)?.[1];
      assert.ok(id2 && id2 !== first, "a different define changes the identity");
    });
  });

  it("the hash mode changes the section and nothing else", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, "demo");
      const plainPath = join(project, "plain.wasm");
      const hashPath = join(project, "hash.wasm");
      assert.equal(rhoIn(project, "build", "-o", plainPath).status, 0);
      assert.equal(rhoIn(project, "build", "-o", hashPath, "--build-id=hash").status, 0);
      const plain = readFileSync(plainPath);
      const hashed = readFileSync(hashPath);
      assert.equal(readRhoAbi(hashed).buildId.length, 64);
      assert.notDeepEqual(plain, hashed, "the section carries the identity");
      // With the rho_abi sections stripped, the two modules are the same bytes.
      assert.deepEqual(stripRhoAbi(plain), stripRhoAbi(hashed), "only the section moved");
      // And the recorded digest is the hash of the plain module's prefix.
      assert.equal(readRhoAbi(hashed).buildId, sha256BytesHex(prefixBeforeAbi(plain)));
    });
  });

  it("a prebuilt module refuses --set and --build-id: they shape compilation", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, "demo");
      const out = join(project, "demo.wasm");
      assert.equal(rhoIn(project, "build", "-o", out).status, 0);
      const setRun = rhoIn(project, "run", out, "--set", "SCALE=2");
      assert.equal(setRun.status, 2);
      assert.match(setRun.stderr, /--set shapes compilation/);
      const idRun = rhoIn(project, "run", out, "--build-id=hash");
      assert.equal(idRun.status, 2);
      assert.match(idRun.stderr, /--build-id shapes compilation/);
    });
  });

  it("a bad --build-id spelling is a usage error", async () => {
    await inScratch(async (dir) => {
      const project = makeProject(dir, "demo");
      const run = rhoIn(project, "build", "--build-id=");
      assert.equal(run.status, 2);
      assert.match(run.stderr, /--build-id expects none, content, hash, or a literal/);
    });
  });
});

// --- the section helpers: walk the wasm sections by hand ---

function leb(data, at) {
  let result = 0;
  let shift = 0;
  let p = at;
  for (;;) {
    const byte = data[p++];
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
  }
  return { value: result >>> 0, next: p };
}

function sectionName(data, at) {
  const len = leb(data, at);
  return { name: new TextDecoder().decode(data.subarray(len.next, len.next + len.value)), next: len.next + len.value };
}

/** Every section's bytes except the custom section named rho_abi. */
function stripRhoAbi(wasm) {
  const chunks = [wasm.subarray(0, 8)];
  let p = 8;
  while (p < wasm.length) {
    const id = wasm[p++];
    const { value: size, next } = leb(wasm, p);
    const end = next + size;
    if (id === 0 && sectionName(wasm, next).name === "rho_abi") {
      p = end;
      continue;
    }
    chunks.push(wasm.subarray(p, end));
    p = end;
  }
  assert.equal(p, wasm.length, "the section walk covers the module");
  return Buffer.concat(chunks);
}

/** The module's bytes before its rho_abi custom section (the module-hash digest's input). */
function prefixBeforeAbi(wasm) {
  let p = 8;
  let prefixEnd = wasm.length;
  while (p < wasm.length) {
    const sectionStart = p;
    const id = wasm[p++];
    const { value: size, next } = leb(wasm, p);
    const end = next + size;
    if (id === 0 && sectionName(wasm, next).name === "rho_abi") {
      prefixEnd = sectionStart;
      break;
    }
    p = end;
  }
  return wasm.subarray(0, prefixEnd);
}
