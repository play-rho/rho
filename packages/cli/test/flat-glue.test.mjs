/**
 * The canonical-flat boundary through the generated web glue: a project
 * built with `[abi] canonical = "flat"` marshals its composite crossings as
 * the flat wire — a flat scalar struct as one JS value per field (the plain
 * object law unchanged), a boxed enum's scalar slots as the tag plus the
 * payload values — with the module's thunk door validating tags, ranges and
 * rich parameters' spans in wasm (the kind-13 record) before the body runs.
 * The declarations stay the shape spellings (the JS API is the shapes; the
 * WIRE is what flattened), a JS-side validation failure never reaches the
 * module, and the default ("off") generates the heap-form glue untouched.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { rhoTsPrefix } from "@play-rho/compiler";
import { SCRATCH_ROOT } from "./scratch-root.mjs";

const CLI = new URL("../dist/cli.js", import.meta.url).pathname;

/** Run the CLI from a working directory (project mode finds rho.toml there). */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-flat-glue-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const SOURCE = `pub struct Point { x: i32, y: i64 }
pub enum Big { A, B(i64, i64, i64) }
#[export]
pub fn make(x: i32, y: i64) -> Point {
  Point { x: x, y: y }
}
#[export]
pub fn swapx(p: Point) -> i64 {
  p.y + p.x as i64
}
#[export]
pub fn area(r: Big) -> i64 {
  match r {
    Big.A => 0,
    Big.B(a, b, c) => a + b * 10 + c * 100,
  }
}
#[export]
pub fn pick(tag: i32) -> Big {
  match tag {
    0 => Big.A,
    _ => Big.B(1, 2, 3),
  }
}
fn main() -> i32 { 0 }`;

/** Build `source` with the given manifest and load the generated glue. */
async function load(dir, toml, source = SOURCE) {
  writeFileSync(join(dir, "rho.toml"), toml);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "main.rho"), source);
  const build = rhoIn(dir, "build", "-o", "out.wasm", "--web");
  assert.equal(build.status, 0, `build failed: ${build.stderr}`);
  const glue = await import(pathToFileURL(join(dir, "out.js")));
  const m = await glue[`load${rhoTsPrefix("out")}`](readFileSync(join(dir, "out.wasm")));
  return { m, dts: readFileSync(join(dir, "out.d.ts"), "utf8") };
}

const FLAT_TOML = `[package]\nname = "flatwire"\nversion = "0.1.0"\n\n[abi]\ncanonical = "flat"\n`;

describe("the canonical-flat wire in the web glue", () => {
  it("a flat struct crosses as the plain object both ways; a boxed enum as tag plus slots", async () =>
    inScratch(async (dir) => {
      const { m } = await load(dir, FLAT_TOML);
      // The struct: the JS object law is the shapes'; the WIRE carries slots.
      assert.deepEqual(m.make(3, 40n), { x: 3, y: 40n });
      assert.equal(m.swapx({ x: 3, y: 40n }), 43n);
      // The enum: a payload-less variant as its name; a payload variant as
      // the tagged object; the wire carries the tag plus the slots.
      assert.equal(m.area("A"), 0n);
      assert.equal(m.area({ tag: "B", f0: 2n, f1: 3n, f2: 4n }), 432n);
      assert.equal(m.pick(0), "A");
      assert.deepEqual(m.pick(1), { tag: "B", f0: 1n, f1: 2n, f2: 3n });
      // The instance stays clean across the round trips.
      assert.equal(m.liveObjects(), 0);
    }));

  it("a JS-side violation refuses in the glue and nothing crosses", async () =>
    inScratch(async (dir) => {
      const { m } = await load(dir, FLAT_TOML);
      // An unknown variant: the TypeError names the export and the parameter.
      assert.throws(
        () => m.area({ tag: "C", f0: 1n, f1: 0n, f2: 0n }),
        (err) => err instanceof TypeError && err.message.includes("area"),
      );
      // A missing field: the same refusal path.
      assert.throws(() => m.swapx({ x: 3 }), TypeError);
      // Nothing crossed: the trap record is clear and the heap is clean.
      assert.deepEqual(m.trapState(), { kind: 0, leaked: 0 });
      assert.equal(m.liveObjects(), 0);
    }));

  it("the declarations stay the shape spellings: the flat wire changes nothing on the JS surface", async () =>
    inScratch(async (dir) => {
      const { dts } = await load(dir, FLAT_TOML);
      assert.ok(dts.includes("swapx(p: OutPoint)"), "the struct parameter keeps its shape");
      assert.ok(dts.includes("area(r: OutBig)"), "the enum parameter keeps its shape");
      assert.ok(dts.includes("make(x: number, y: bigint | number): OutPoint"), "the struct result keeps its shape");
    }));

  it("the default builds the heap-form glue: no flat marshaling anywhere", async () =>
    inScratch(async (dir) => {
      const heapToml = `[package]\nname = "flatwire"\nversion = "0.1.0"\n`;
      const { m } = await load(dir, heapToml);
      // The heap wire: the composite crosses by pointer (the host builds it,
      // the module consumes it) and the JS object law is identical — the
      // same calls answer the same values.
      assert.deepEqual(m.make(3, 40n), { x: 3, y: 40n });
      assert.equal(m.swapx({ x: 3, y: 40n }), 43n);
      assert.equal(m.area("A"), 0n);
      assert.equal(m.liveObjects(), 0);
    }));

  it("an invalid `[abi]` table refuses at the manifest, naming the key and the values", async () =>
    inScratch(async (dir) => {
      writeFileSync(join(dir, "rho.toml"), `${FLAT_TOML.replace('"flat"', '"slim"')}`);
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "main.rho"), SOURCE);
      const build = rhoIn(dir, "build", "-o", "out.wasm");
      assert.equal(build.status, 1);
      assert.ok(build.stderr.includes("canonical"), "the refusal names the key");
      assert.ok(build.stderr.includes("must be \"off\" or \"flat\""), "the refusal names the two spellings");
      await inScratch(async (dir2) => {
        writeFileSync(join(dir2, "rho.toml"), `[package]\nname = "flatwire"\nversion = "0.1.0"\n\n[abi]\nwire = "flat"\n`);
        mkdirSync(join(dir2, "src"), { recursive: true });
        writeFileSync(join(dir2, "src", "main.rho"), SOURCE);
        const unknown = rhoIn(dir2, "build", "-o", "out.wasm");
        assert.equal(unknown.status, 1);
        assert.ok(unknown.stderr.includes("known keys: canonical"), "the refusal names the table's keys");
      });
    }));
});
