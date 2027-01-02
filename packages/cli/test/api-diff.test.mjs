// `rho api diff <from.wasm> <to.wasm>`: the API stability tool
// spec/versions.md's "tooling tomorrow" section calls for. The fixtures are
// real modules built by the real compiler — a base library and three
// variants, each isolating one classification class of the versioning
// policy:
//
// - breaking  — an export removed, an export's signature changed, an
//               exported type reshaped, an import added (the host's
//               obligations grow): exit 1, one breaking line each,
//               the tally names them;
// - additive  — an export added, an exported type added: exit 0;
// - patch     — a trailing parameter's default value changed: exit 0.
//
// The combined pair pins the summary tally and the exit law end to end:
// exit 0 only additive/patch, exit 1 breaking. The usage refusals ride the
// global exit-code law: 2 for an unknown flag, a missing or extra module,
// an unreadable file — against 1 for the command's own refusals (a module
// without a readable section) and the breaking verdict. Each run starts
// the built CLI as a new process, exactly the way a release checklist
// would run it.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadGateSkip } from "../../../tools/load-gate.mjs";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

const BASE = `#[export]
pub struct Point {
  x: i32,
  y: i32,
}

extern "env" fn tickMs() -> i32;

#[export]
pub fn greet(name: string, times: i32 = 2) -> string {
  let mut out = "";
  for i in 0..times { out = out + name + " "; }
  return out;
}

#[export]
pub fn dist(p: Point) -> i32 {
  return p.x * p.x + p.y * p.y;
}

fn main() -> i32 {
  let s = greet("rho");
  return s.len() + dist(Point { x: 1, y: 2 }) + tickMs() * 0;
}
`;

// Breaking: `dist` removed, `greet`'s signature changed, `Point` reshaped,
// and the module's import table grows by one extern.
const BREAKING = `#[export]
pub struct Point {
  x: i32,
  y: i32,
  z: i32,
}

extern "env" fn tickMs() -> i32;
extern "env" fn seedMs() -> i32;

#[export]
pub fn greet(name: string, times: i32 = 2) -> i32 {
  return times * name.len();
}

fn main() -> i32 {
  return greet("rho") + tickMs() * 0 + seedMs() * 0 + Point { x: 1, y: 2, z: 3 }.z;
}
`;

// Additive: a new export and a new exported type; every existing row keeps
// its shape.
const ADDITIVE = `#[export]
pub struct Point {
  x: i32,
  y: i32,
}

#[export]
pub struct Size {
  w: i32,
  h: i32,
}

extern "env" fn tickMs() -> i32;

#[export]
pub fn greet(name: string, times: i32 = 2) -> string {
  let mut out = "";
  for i in 0..times { out = out + name + " "; }
  return out;
}

#[export]
pub fn dist(p: Point) -> i32 {
  return p.x * p.x + p.y * p.y;
}

#[export]
pub fn hi() -> string {
  return "hi";
}

fn main() -> i32 {
  let s = greet("rho");
  return s.len() + dist(Point { x: 1, y: 2 }) + tickMs() * 0 + hi().len() + Size { w: 1, h: 2 }.w;
}
`;

// Patch: greet's default count changes from 2 to 3 — the parameter stays
// optional with the same type; the glue fills a different spelled constant.
const PATCH = `#[export]
pub struct Point {
  x: i32,
  y: i32,
}

extern "env" fn tickMs() -> i32;

#[export]
pub fn greet(name: string, times: i32 = 3) -> string {
  let mut out = "";
  for i in 0..times { out = out + name + " "; }
  return out;
}

#[export]
pub fn dist(p: Point) -> i32 {
  return p.x * p.x + p.y * p.y;
}

fn main() -> i32 {
  let s = greet("rho");
  return s.len() + dist(Point { x: 1, y: 2 }) + tickMs() * 0;
}
`;

/** Build one fixture module with the built CLI; answers the wasm path. */
function build(dir, name, source) {
  const file = join(dir, `${name}.rho`);
  writeFileSync(file, source);
  const out = join(dir, `${name}.wasm`);
  const proc = spawnSync(process.execPath, [CLI, "build", file, "-o", out], { encoding: "utf8" });
  if (proc.status !== 0) {
    throw new Error(`fixture '${name}' failed to build: ${proc.stdout}\n${proc.stderr}`);
  }
  return out;
}

async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-apidiff-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

describe("rho api diff: the versioning policy's classes", { skip: loadGateSkip() }, () => {
  it("a removed export, a changed signature, a reshaped type and a new import are breaking (exit 1)", async () => {
    await inScratch((dir) => {
      const from = build(dir, "base", BASE);
      const to = build(dir, "breaking", BREAKING);
      const run = spawnSync(process.execPath, [CLI, "api", "diff", from, to], { encoding: "utf8" });
      assert.equal(run.status, 1, `exit 1 expected, got ${run.status}\n${run.stdout}${run.stderr}`);
      const lines = run.stdout.split("\n");
      assert.ok(lines.some((l) => l.startsWith("breaking: export 'dist' removed")), run.stdout);
      assert.ok(lines.some((l) => l.startsWith("breaking: export 'greet' signature changed")), run.stdout);
      assert.ok(lines.some((l) => l.startsWith("breaking: exported type 'Point' shape changed")), run.stdout);
      assert.ok(lines.some((l) => l.startsWith("breaking: import 'env.seedMs' added")), run.stdout);
      assert.ok(lines.some((l) => l.startsWith("summary: 4 breaking")), run.stdout);
      assert.ok(!lines.some((l) => l.startsWith("additive:") || l.startsWith("patch:")), run.stdout);
    });
  });

  it("a new export and a new exported type are additive (exit 0)", async () => {
    await inScratch((dir) => {
      const from = build(dir, "base", BASE);
      const to = build(dir, "additive", ADDITIVE);
      const run = spawnSync(process.execPath, [CLI, "api", "diff", from, to], { encoding: "utf8" });
      assert.equal(run.status, 0, `exit 0 expected, got ${run.status}\n${run.stdout}${run.stderr}`);
      const lines = run.stdout.split("\n");
      assert.ok(lines.some((l) => l.startsWith("additive: export 'hi' added (fn (()) -> string)") || l.startsWith("additive: export 'hi' added")), run.stdout);
      assert.ok(lines.some((l) => l.startsWith("additive: exported type 'Size' added")), run.stdout);
      assert.ok(lines.some((l) => l.startsWith("summary: 0 breaking, 2 additive, 0 patch")), run.stdout);
      assert.ok(!lines.some((l) => l.startsWith("breaking:")), run.stdout);
    });
  });

  it("a changed parameter default is patch (exit 0)", async () => {
    await inScratch((dir) => {
      const from = build(dir, "base", BASE);
      const to = build(dir, "patch", PATCH);
      const run = spawnSync(process.execPath, [CLI, "api", "diff", from, to], { encoding: "utf8" });
      assert.equal(run.status, 0, `exit 0 expected, got ${run.status}\n${run.stdout}${run.stderr}`);
      const lines = run.stdout.split("\n");
      assert.ok(lines.some((l) => l.startsWith("patch: export 'greet' parameter defaults changed")), run.stdout);
      assert.ok(lines.some((l) => l.startsWith("summary: 0 breaking, 0 additive, 1 patch")), run.stdout);
      assert.ok(!lines.some((l) => l.startsWith("breaking:") || l.startsWith("additive:")), run.stdout);
    });
  });

  it("a rename reads as remove + add: both lines, exit 1", async () => {
    await inScratch((dir) => {
      const from = build(dir, "base", BASE);
      const to = build(dir, "renamed", BASE.replace("pub fn dist(p: Point)", "pub fn distance(p: Point)").replace("dist(Point { x: 1, y: 2 })", "distance(Point { x: 1, y: 2 })"));
      const run = spawnSync(process.execPath, [CLI, "api", "diff", from, to], { encoding: "utf8" });
      assert.equal(run.status, 1, `exit 1 expected, got ${run.status}\n${run.stdout}${run.stderr}`);
      const lines = run.stdout.split("\n");
      assert.ok(lines.some((l) => l.startsWith("breaking: export 'dist' removed")), run.stdout);
      assert.ok(lines.some((l) => l.startsWith("additive: export 'distance' added")), run.stdout);
    });
  });

  it("identical modules answer no changes and exit 0", async () => {
    await inScratch((dir) => {
      const from = build(dir, "base", BASE);
      const to = build(dir, "same", BASE);
      const run = spawnSync(process.execPath, [CLI, "api", "diff", from, to], { encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
      assert.ok(run.stdout.includes("summary: 0 breaking, 0 additive, 0 patch"), run.stdout);
    });
  });

  it("a module without a readable section refuses, exit 1", async () => {
    await inScratch((dir) => {
      const from = build(dir, "base", BASE);
      const junk = join(dir, "junk.wasm");
      writeFileSync(junk, Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
      const run = spawnSync(process.execPath, [CLI, "api", "diff", from, junk], { encoding: "utf8" });
      assert.equal(run.status, 1);
      assert.ok(run.stderr.includes("no readable rho_abi section"), run.stderr);
      // A bare no-section refusal keeps the producer cure; it does not
      // repeat the head's own words in a parenthetical.
      assert.ok(run.stderr.includes("'rho build' writes the section"), run.stderr);
      assert.ok(!run.stderr.includes("(the module carries no rho_abi section)"), run.stderr);
    });
  });

  it("a source file named on either side refuses with the build-first cure, exit 2", async () => {
    await inScratch((dir) => {
      const from = build(dir, "base", BASE);
      writeFileSync(join(dir, "src.rho"), "fn main() -> i32 { 0 }\n");
      const left = spawnSync(process.execPath, [CLI, "api", "diff", join(dir, "src.rho"), from], { encoding: "utf8" });
      assert.equal(left.status, 2);
      assert.ok(
        left.stderr.startsWith(
          `error: '${join(dir, "src.rho")}' is a source file, not a built module — 'rho api diff' reads the rho_abi section a build writes; build first ('rho build'), then pass the module`,
        ),
        left.stderr,
      );
      const right = spawnSync(process.execPath, [CLI, "api", "diff", from, join(dir, "src.rho")], { encoding: "utf8" });
      assert.equal(right.status, 2);
      assert.ok(right.stderr.includes("is a source file, not a built module"), right.stderr);
    });
  });

  it("a usage refusal — an unknown flag, missing or extra modules, a module that does not resolve — exits 2", async () => {
    await inScratch((dir) => {
      const from = build(dir, "base", BASE);
      const to = build(dir, "same", BASE);
      const flag = spawnSync(process.execPath, [CLI, "api", "--verbose"], { encoding: "utf8" });
      assert.equal(flag.status, 2, `exit 2 expected, got ${flag.status}\n${flag.stdout}${flag.stderr}`);
      assert.ok(flag.stderr.startsWith("error: unknown flag '--verbose' for 'rho api'"), flag.stderr);
      assert.ok(flag.stderr.includes("run 'rho help api' for this command's manual"), flag.stderr);

      const bare = spawnSync(process.execPath, [CLI, "api"], { encoding: "utf8" });
      assert.equal(bare.status, 2, `exit 2 expected, got ${bare.status}\n${bare.stdout}${bare.stderr}`);
      assert.ok(bare.stderr.includes("spells one subcommand"), bare.stderr);

      const lone = spawnSync(process.execPath, [CLI, "api", "diff", from], { encoding: "utf8" });
      assert.equal(lone.status, 2, `exit 2 expected, got ${lone.status}\n${lone.stdout}${lone.stderr}`);
      assert.ok(lone.stderr.includes("needs two modules"), lone.stderr);

      const extra = spawnSync(process.execPath, [CLI, "api", "diff", from, to, from], { encoding: "utf8" });
      assert.equal(extra.status, 2, `exit 2 expected, got ${extra.status}\n${extra.stdout}${extra.stderr}`);
      assert.ok(extra.stderr.includes("unexpected argument"), extra.stderr);

      const missing = spawnSync(process.execPath, [CLI, "api", "diff", from, join(dir, "no-such.wasm")], { encoding: "utf8" });
      assert.equal(missing.status, 2, `exit 2 expected, got ${missing.status}\n${missing.stdout}${missing.stderr}`);
      assert.ok(missing.stderr.startsWith(`error: '${join(dir, "no-such.wasm")}' does not exist`), missing.stderr);
    });
  });
});
