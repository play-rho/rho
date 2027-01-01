/**
 * Black-box tests of the whole-heap reset's web-glue surface: a project
 * built with `[build] heap-reset = true` exports `rho_abi_reset`, and the
 * `--web` glue answers it with a `reset()` method — it drops every heap
 * object (each Drop hook exactly once), rewinds the allocator, and answers
 * the objects dropped. The view law is the glue's to enforce: a reset frees
 * the very memory every view the glue handed out wraps, so one live view
 * refuses the call by name (`release(view)` first); after the release the
 * call goes through and the leak counter lands at zero. A build without the
 * flag — plain, or cycle-collector only — has no `reset()` on the object
 * and no `reset()` line in the declarations.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { rhoTsPrefix } from "@play-rho/compiler";
import { RhoError } from "@play-rho/runtime";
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
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-glue-reset-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const SOURCE = `struct Node { peer: Option[Node] }
pub fn pair() -> i32 {
  let mut a = Node { peer: None };
  let mut b = Node { peer: None };
  a.peer = Some(b);
  b.peer = Some(a);
  2
}
pub fn blob() -> Bytes {
  let mut b: Bytes = Bytes.new(4);
  b.push(65);
  b
}
fn main() -> i32 { 0 }`;

/**
 * Build `source` as a project with the given `[build]` lines plus a view
 * over `blob`'s result, then load the generated glue.
 */
async function load(dir, buildLines) {
  const toml = `[package]\nname = "resetglue"\nversion = "0.1.0"\n\n[build]\n${buildLines.join("\n")}\n\n[web.views]\n[web.views.blob]\nresult = true\n`;
  writeFileSync(join(dir, "rho.toml"), toml);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "main.rho"), SOURCE);
  const build = rhoIn(dir, "build", "-o", "out.wasm", "--web");
  assert.equal(build.status, 0, `build failed: ${build.stderr}`);
  const glue = await import(pathToFileURL(join(dir, "out.js")));
  const m = await glue[`load${rhoTsPrefix("out")}`](readFileSync(join(dir, "out.wasm")));
  return { m, dts: readFileSync(join(dir, "out.d.ts"), "utf8") };
}

describe("the whole-heap reset in the web glue", () => {
  it("reset() refuses while a view is live, then answers the leak and zeroes it", async () =>
    inScratch(async (dir) => {
      const { m } = await load(dir, ["heap-reset = true"]);
      // The view-mode result: a live Uint8Array over module memory the host
      // owns until release(view).
      const view = m.blob();
      assert.ok(view instanceof Uint8Array, "the blob result is a live view");
      assert.equal(view.byteLength, 1);
      assert.equal(view[0], 65);
      // The pair() ring leaks by design (2 Nodes — the Option payload rides
      // the niche repr, so no wrapper boxes); the held blob adds one more
      // live object.
      assert.equal(m.pair(), 2);
      assert.equal(m.liveObjects(), 3);
      assert.throws(
        () => m.reset(),
        (err) => {
          assert.ok(err instanceof TypeError, `expected TypeError, got ${err?.constructor?.name}: ${err?.message}`);
          assert.ok(err.message.includes("reset"), `the refusal names reset: ${err.message}`);
          assert.ok(err.message.includes("release(view)"), `the refusal names the way out: ${err.message}`);
          return true;
        },
      );
      // Released, the reset goes through: the ring drops (the counter reads
      // zero) and the answer is the exact dropped count.
      m.release(view);
      assert.equal(m.reset(), 2);
      assert.equal(m.liveObjects(), 0);
      // A rewound allocator keeps working: the leak rebuilds and the next
      // reset answers it again.
      assert.equal(m.pair(), 2);
      assert.equal(m.liveObjects(), 2);
      assert.equal(m.reset(), 2);
      assert.equal(m.liveObjects(), 0);
    }));

  it("the declarations carry reset() with the view law when the flag is on", async () =>
    inScratch(async (dir) => {
      const { dts } = await load(dir, ["heap-reset = true"]);
      assert.ok(dts.includes("reset(): number;"), "the d.ts declares reset(): number");
      assert.ok(dts.includes("release(view)"), "the d.ts states the view law");
      // The outstanding-trap law rides the same declaration: the reset is
      // illegal while a pending trap's survivors are unread.
      assert.ok(dts.includes("trapState()"), "the d.ts names the trap-state read");
    }));

  it("reset() refuses while a trapped call's survivors are outstanding, then goes through after a clean call", async () =>
    inScratch(async (dir) => {
      // The same source, plus an allocating export whose fixed-memory run
      // traps: the trap's survivors (an Array object and its buffer) are
      // the outstanding count the reset must respect.
      const toml = `[package]\nname = "resetglue"\nversion = "0.1.0"\n\n[build]\nheap-reset = true\nfixed-memory = true\n\n[web.views]\n[web.views.blob]\nresult = true\n`;
      writeFileSync(join(dir, "rho.toml"), toml);
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(
        join(dir, "src", "main.rho"),
        `${SOURCE}\npub fn grow() -> i32 {\n  let mut b: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < 100000000 { b.push(i); i = i + 1; }\n  0\n}`,
      );
      const build = rhoIn(dir, "build", "-o", "out.wasm", "--web");
      assert.equal(build.status, 0, `build failed: ${build.stderr}`);
      const glue = await import(pathToFileURL(join(dir, "out.js")));
      const m = await glue[`load${rhoTsPrefix("out")}`](readFileSync(join(dir, "out.wasm")));
      // The trap leaves survivors; the pair is pending.
      assert.throws(() => m.grow(), RhoError);
      const state = m.trapState();
      assert.equal(state.kind, 2);
      assert.ok(state.leaked >= 1, `the trapped call left its array behind (${state.leaked})`);
      // The wrapper refuses by name before the module is ever asked.
      assert.throws(
        () => m.reset(),
        (err) => {
          assert.ok(err instanceof TypeError, `expected TypeError, got ${err?.constructor?.name}: ${err?.message}`);
          assert.ok(err.message.includes("outstanding object(s)"), `the refusal names the survivors: ${err.message}`);
          assert.ok(err.message.includes("trapState()"), `the refusal names the read: ${err.message}`);
          return true;
        },
      );
      assert.equal(m.liveObjects(), state.leaked, "the survivors are untouched");
      // A clean export call clears the record at its door (its own net
      // allocation is zero); the reset then goes through and drops the
      // survivors with the rewind.
      assert.equal(m.pair(), 2);
      assert.deepEqual(m.trapState(), { kind: 0, leaked: 0 });
      assert.equal(m.reset(), state.leaked + 2, "the reset drops the trap's survivors and pair()'s ring");
      assert.equal(m.liveObjects(), 0);
    }));

  it("a build without heap-reset has no reset() on the object or in the d.ts", async () => {
    await inScratch(async (dir) => {
      const plain = await load(dir, []);
      assert.equal(plain.m.reset, undefined);
      assert.ok(!plain.dts.includes("reset()"), "the plain d.ts declares no reset");
    });
    // The cycle collector alone does not carry it either: the glue surface
    // follows the exports, and rho_gc_collect is not rho_abi_reset.
    await inScratch(async (dir) => {
      const collector = await load(dir, ["cycle-collector = true"]);
      assert.equal(collector.m.reset, undefined);
      assert.ok(!collector.dts.includes("reset()"), "the collector d.ts declares no reset");
    });
  });
});
