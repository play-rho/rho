// The declarations pass's parallel leg (item 117): `rho dts --project` over
// a tree big enough for the worker pool compiles through the SAME
// `.rho-cache/` on worker threads and prints the serial pass's exact output
// — the per-file "wrote" lines in file order, the same tally — so the
// parallel pass is an honest drop-in for the bundler plugins' build-start
// pass. Pinned black-box, the CLI spawned the way a user runs it:
//
// - the parallel run and the `RHO_DTS_SERIAL=1` run answer identical stdout
//   over identical fresh trees;
// - a second parallel run over the warm tree prints no "wrote" lines (the
//   cache answers the compiles, the `.d.ts` files stand) and the same tally.
//
// The spawn-heavy legs skip with a named line on a saturated machine
// (tools/load-gate.mjs): the failure there is a dead runner, not a red pin.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { loadGateSkip } from "../../../tools/load-gate.mjs";

const loadSkip = loadGateSkip();
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const FILE_COUNT = 12; // >= 8: the pool threshold the pass spells

function moduleSource(i) {
  return `fn helper_${i}(x: i32) -> i32 {
  let mut acc = x + ${i};
  for j in 0..x { if j % 2 == 0 { acc += j; } }
  return acc;
}
pub fn entry_${i}(x: i32) -> i32 { return helper_${i}(x) + 1; }
`;
}

function rootSource() {
  const imports = Array.from({ length: FILE_COUNT }, (_, i) => `import "lib/mod${i}";`).join("\n");
  const calls = Array.from({ length: FILE_COUNT }, (_, i) => `  total += mod${i}.entry_${i}(i);`).join("\n");
  return `${imports}

fn main() -> i32 {
  let mut total = 0;
  for i in 0..${FILE_COUNT} {
${calls}
  }
  return total;
}
`;
}

/** A fresh tree; the caller removes it. */
function makeTree(tag) {
  const dir = mkdtempSync(join(tmpdir(), `rho-dts-parallel-${tag}-`));
  writeFileSync(join(dir, "rho.toml"), '[package]\nname = "app"\n');
  writeFileSync(join(dir, "main.rho"), rootSource());
  mkdirSync(join(dir, "lib"));
  for (let i = 0; i < FILE_COUNT; i++) writeFileSync(join(dir, "lib", `mod${i}.rho`), moduleSource(i));
  return dir;
}

function rhoIn(dir, args, env) {
  const proc = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    cwd: dir,
    env: env === undefined ? process.env : { ...process.env, ...env },
  });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

describe("rho dts: the parallel pass over the compile cache", { skip: loadSkip }, () => {
  it("the parallel pass and the serial pass answer identical output over identical trees", () => {
    const parallelDir = makeTree("par");
    const serialDir = makeTree("ser");
    try {
      const parallel = rhoIn(parallelDir, ["dts", "--project", "."]);
      const serial = rhoIn(serialDir, ["dts", "--project", "."], { RHO_DTS_SERIAL: "1" });
      assert.equal(parallel.status, 0, parallel.stderr);
      assert.equal(serial.status, 0, serial.stderr);
      // The tally line names the pass's own tree; strip it so the two runs'
      // lines compare exactly.
      const strip = (out, dir) => out.split(dir).join("<tree>");
      assert.equal(
        strip(parallel.stdout, parallelDir),
        strip(serial.stdout, serialDir),
        "the parallel pass must print the serial pass's exact lines, in order",
      );
      for (const dir of [parallelDir, serialDir]) {
        assert.ok(existsSync(join(dir, "main.rho.d.ts")));
        for (let i = 0; i < FILE_COUNT; i++) {
          assert.ok(existsSync(join(dir, "lib", `mod${i}.rho.d.ts`)), `mod${i}.rho.d.ts should exist`);
        }
      }
      // The tally line and every fresh "wrote" line, spelled as the serial
      // pass always spelled them.
      assert.ok(parallel.stdout.includes(`${FILE_COUNT + 1} declarations under`), parallel.stdout);
      for (let i = 0; i < FILE_COUNT; i++) {
        assert.ok(parallel.stdout.includes(`wrote ${join("lib", `mod${i}.rho`)}.d.ts`) || parallel.stdout.includes(`mod${i}.rho.d.ts`), parallel.stdout);
      }
    } finally {
      rmSync(parallelDir, { recursive: true, force: true, maxRetries: 5 });
      rmSync(serialDir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("a warm second pass prints the tally with no fresh lines (the cache answers)", () => {
    const dir = makeTree("warm");
    try {
      const first = rhoIn(dir, ["dts", "--project", "."]);
      assert.equal(first.status, 0, first.stderr);
      const wroteLines = first.stdout.split("\n").filter((line) => line.startsWith("wrote ")).length;
      assert.ok(wroteLines > 0, "the first pass writes declarations");
      const second = rhoIn(dir, ["dts", "--project", "."]);
      assert.equal(second.status, 0, second.stderr);
      assert.equal(second.stdout.split("\n").filter((line) => line.startsWith("wrote ")).length, 0, second.stdout);
      assert.ok(second.stdout.includes(`${FILE_COUNT + 1} declarations under`), second.stdout);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
