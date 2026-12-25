/**
 * The `rho_debug` custom section's gate: only the instrumented build
 * (`debug = "full"`) emits it — the section the rho-dap adapter decodes,
 * carrying the step sites' frames, locals and statement spans. A build that
 * does not request it omits the section entirely: the default (no debug
 * key), the plain debug build (`debug = true` — the overflow checks and the
 * shadow call stack, no step hook and no section), and an ordinary release
 * profile (`--profile release` over a table that spells no debug) all ship
 * the release shape. The pins run the real CLI over manifest projects, so
 * the gate is pinned where a build actually requests it.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SCRATCH_ROOT } from "./scratch-root.mjs";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

async function inScratch(body) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-debug-section-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const SOURCE = "pub fn go() -> i32 {\n  let mut x = 1;\n  x = x + 1;\n  return x;\n}\n";

/** A one-file project whose manifest spells the given rows (no [build] when none). */
function writeProject(dir, buildRows = [], packageRows = ['name = "gated"', 'version = "0.1.0"']) {
  mkdirSync(join(dir, "src"), { recursive: true });
  const build = buildRows.length > 0 ? ["", "[build]", ...buildRows] : [];
  writeFileSync(join(dir, "rho.toml"), ["[package]", ...packageRows, ...build, "", ""].join("\n"));
  writeFileSync(join(dir, "src", "main.rho"), SOURCE);
}

/** True when the module carries a custom section of exactly that name. */
function hasCustomSection(wasm, wanted) {
  const dv = new DataView(wasm.buffer, wasm.byteOffset, wasm.byteLength);
  const readU32 = () => {
    let r = 0;
    let s = 0;
    for (;;) {
      const b = dv.getUint8(i++);
      r |= (b & 0x7f) << s;
      s += 7;
      if (!(b & 0x80)) return r;
    }
  };
  let i = 8;
  while (i < wasm.length) {
    const id = dv.getUint8(i++);
    const size = readU32();
    const end = i + size;
    if (id === 0) {
      const nameLen = readU32();
      const name = new TextDecoder().decode(wasm.subarray(i, i + nameLen));
      if (name === wanted) return true;
    }
    i = end;
  }
  return false;
}

describe("the rho_debug section: only debug = \"full\" emits it", () => {
  it("the default build omits the section — the release shape", () =>
    inScratch(async (dir) => {
      writeProject(dir);
      const build = rhoIn(dir, "build", "-o", "out.wasm");
      assert.equal(build.status, 0, build.stderr);
      assert.equal(hasCustomSection(readFileSync(join(dir, "out.wasm")), "rho_debug"), false, "no debug request, no section");
    }));

  it("debug = \"full\" in [build] emits the section", () =>
    inScratch(async (dir) => {
      writeProject(dir, ['debug = "full"']);
      const build = rhoIn(dir, "build", "-o", "out.wasm");
      assert.equal(build.status, 0, build.stderr);
      assert.equal(hasCustomSection(readFileSync(join(dir, "out.wasm")), "rho_debug"), true, "the instrumented build carries the section");
    }));

  it("the plain debug build (debug = true) omits the section — the instruments stop short of the step hook", () =>
    inScratch(async (dir) => {
      writeProject(dir, ["debug = true"]);
      const build = rhoIn(dir, "build", "-o", "out.wasm");
      assert.equal(build.status, 0, build.stderr);
      assert.equal(hasCustomSection(readFileSync(join(dir, "out.wasm")), "rho_debug"), false, "the plain debug build carries no section");
    }));

  it("an ordinary release profile omits the section — a profile that spells no debug stays release-shaped", () =>
    inScratch(async (dir) => {
      writeProject(dir, ['sourcemap = "external"'], ['name = "gated"', 'version = "0.1.0"', "", "[profiles.release]", "wasm-opt = false"]);
      const build = rhoIn(dir, "build", "--profile", "release", "-o", "out.wasm");
      assert.equal(build.status, 0, build.stderr);
      assert.match(build.stderr, /profile 'release'/, "the selection log names the profile");
      assert.equal(hasCustomSection(readFileSync(join(dir, "out.wasm")), "rho_debug"), false, "no debug key in the profile, no section");
    }));
});
