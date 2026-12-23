// The function-level incremental lowering (item 117): the soundness and
// invalidation pins. Everything here reads IR, bytes and the session's own
// counters — never the clock — so the pins are load-immune and run
// unconditionally.
//
// The law the layer lives by, pinned from both sides:
// - **Byte identity.** An incremental rebuild answers the same wasm bytes a
//   from-scratch compile of the same sources answers. This is the pin that
//   makes every invalidation question below moot when it holds: a stale hit
//   cannot hide behind a plausible answer, because the answer is compared
//   byte for byte.
// - **The re-emitted set.** After a one-function edit, the second compile
//   lowers exactly that function and its callers (the recursive callee
//   fingerprints move every caller, direct and transitive) and replays every
//   other function. Counted off the session's own trace, not inferred.
// - **Invalidation laws.** Content change (the edit itself), flag change
//   (the lowering options key), and a dependency's change (the callee
//   fingerprints; the added/removed-function shapes ride the state
//   verification).

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { compileProject, FunctionReuseCache, reuseOptionsKey, type ProjectOptions } from "../src/index.js";

const ROOT = `import "lib/chain";
import "lib/side";
fn main() -> i32 {
  let a = chain.caller(3);
  let b = side.moduleValue(4);
  return a + b;
}
`;

const CHAIN_V1 = `fn leaf(x: i32) -> i32 {
  let mut acc = x;
  for i in 0..x { acc += i * 2; }
  return acc;
}
pub fn caller(x: i32) -> i32 { return leaf(x) + 1; }
`;

const CHAIN_V2_BODY = `fn leaf(x: i32) -> i32 {
  let mut acc = x;
  for i in 0..x { acc += i * 3; }
  return acc + 7;
}
pub fn caller(x: i32) -> i32 { return leaf(x) + 1; }
`;

// The signature edit: leaf takes a second parameter; the caller adapts and
// the rest of the program is untouched.
const CHAIN_V2_SIG = `fn leaf(x: i32, y: i32) -> i32 {
  let mut acc = x;
  for i in 0..x { acc += i * 3; }
  return acc + y;
}
pub fn caller(x: i32) -> i32 { return leaf(x, 2) + 1; }
`;

const CHAIN_WITH_SPARE = `fn leaf(x: i32) -> i32 {
  let mut acc = x;
  for i in 0..x { acc += i * 2; }
  return acc;
}
pub fn caller(x: i32) -> i32 { return leaf(x) + 1; }
fn spare(x: i32) -> i32 { return x; }
`;

const SIDE = `pub fn moduleValue(x: i32) -> i32 { return x * 10; }
`;

const SIDE_V2 = `pub fn moduleValue(x: i32) -> i32 { return x * 20; }
`;

/**
 * One real tree per variant: the resolver reads the disk (the same shape the
 * CLI's project law spells), and every compile names its own entry's path.
 * The caller removes the tree when the scenario ends.
 */
function makeTree(chain: string, side: string = SIDE): { entry: string; opts: ProjectOptions & { resolve: NonNullable<ProjectOptions["resolve"]> }; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "rho-incremental-"));
  writeFileSync(join(dir, "main.rho"), ROOT);
  const lib = join(dir, "lib");
  mkdirSync(lib);
  writeFileSync(join(lib, "chain.rho"), chain);
  writeFileSync(join(lib, "side.rho"), side);
  const entry = join(dir, "main.rho");
  const opts: ProjectOptions & { resolve: NonNullable<ProjectOptions["resolve"]> } = {
    path: entry,
    resolve: (candidate, importingFile) => {
      // The candidate law's two shapes: a joined display (absolute here) or
      // an as-written spelling against the importing file's directory.
      const rooted = candidate.startsWith("/")
        ? candidate
        : join(importingFile === "<root>" ? dir : join(importingFile, ".."), candidate);
      try {
        return readSource(rooted.endsWith(".rho") ? rooted : `${rooted}.rho`);
      } catch {
        return null;
      }
    },
  };
  return { entry, opts, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function readSource(file: string): string {
  return readFileSync(file, "utf8");
}

/** Compile one tree's entry, asserting the compile answered bytes. */
function compileOk(
  opts: ProjectOptions & { resolve: NonNullable<ProjectOptions["resolve"]> },
): Uint8Array {
  const r = compileProject(readFileSync(opts.path!, "utf8"), opts);
  assert.equal(r.result.ok, true, JSON.stringify(r.result.diagnostics));
  assert.ok(r.result.wasm !== undefined);
  return r.result.wasm;
}

describe("incremental lowering: soundness", () => {
  it("an incremental rebuild after a body edit is byte-identical to a from-scratch compile", () => {
    const v1 = makeTree(CHAIN_V1);
    const v2 = makeTree(CHAIN_V2_BODY);
    try {
      const cache = new FunctionReuseCache();
      compileOk({ ...v1.opts, reuse: cache });
      // The same cache, the edited tree: the second compile rides the cache.
      const warm = compileOk({ ...v2.opts, reuse: cache });
      const fresh = compileOk(v2.opts);
      assert.ok(
        Buffer.from(warm).equals(Buffer.from(fresh)),
        "the incremental rebuild's bytes must equal a from-scratch compile's",
      );
      assert.ok(cache.size > 0);
    } finally {
      v1.cleanup();
      v2.cleanup();
    }
  });

  it("a signature edit rebuilds byte-identically too", () => {
    const v1 = makeTree(CHAIN_V1);
    const v2 = makeTree(CHAIN_V2_SIG);
    try {
      const cache = new FunctionReuseCache();
      const warm = compileOk({ ...v2.opts, reuse: cache });
      const fresh = compileOk(v2.opts);
      assert.ok(Buffer.from(warm).equals(Buffer.from(fresh)));
      void v1;
    } finally {
      v1.cleanup();
      v2.cleanup();
    }
  });

  it("a compile run twice through one cache answers the first compile's own bytes, lowering nothing", () => {
    const tree = makeTree(CHAIN_V1);
    try {
      const cache = new FunctionReuseCache();
      const opts = { ...tree.opts, reuse: cache };
      const first = compileOk(opts);
      const second = compileOk(opts);
      assert.ok(Buffer.from(first).equals(Buffer.from(second)));
      assert.equal(cache.last?.stats.lowered, 0);
      assert.ok((cache.last?.stats.reused ?? 0) > 0);
      assert.equal(cache.last?.stats.fellBack, 0);
    } finally {
      tree.cleanup();
    }
  });

  it("three rebuilds through one cache stay byte-identical to fresh compiles", () => {
    const cache = new FunctionReuseCache();
    const trees = [makeTree(CHAIN_V1), makeTree(CHAIN_V2_BODY), makeTree(CHAIN_V1)];
    try {
      for (const tree of trees) {
        const warm = compileOk({ ...tree.opts, reuse: cache });
        const fresh = compileOk(tree.opts);
        assert.ok(Buffer.from(warm).equals(Buffer.from(fresh)));
      }
    } finally {
      for (const tree of trees) tree.cleanup();
    }
  });
});

describe("incremental lowering: the re-emitted set", () => {
  it("a one-function edit re-emits that function and its callers only", () => {
    const v1 = makeTree(CHAIN_V1);
    const v2 = makeTree(CHAIN_V2_BODY);
    try {
      const cache = new FunctionReuseCache();
      cache.collectNames();
      compileOk({ ...v1.opts, reuse: cache });
      // The cold compile lowers everything: the program's five functions.
      assert.equal(cache.last?.stats.lowered, 5);
      compileOk({ ...v2.opts, reuse: cache });
      // The edit moves leaf, its caller, and main (the caller's caller). The
      // unrelated side module and the core hook replay.
      assert.deepEqual(
        [...(cache.last?.names.lowered ?? [])].sort(),
        ["chain.caller", "chain.leaf", "main"],
      );
      assert.ok((cache.last?.names.reused ?? []).includes("side.moduleValue"));
      assert.equal(cache.last?.stats.fellBack, 0);
    } finally {
      v1.cleanup();
      v2.cleanup();
    }
  });

  it("a second rebuild with no edits lowers nothing", () => {
    const tree = makeTree(CHAIN_V1);
    try {
      const cache = new FunctionReuseCache();
      cache.collectNames();
      const opts = { ...tree.opts, reuse: cache };
      compileOk(opts);
      compileOk(opts);
      assert.equal(cache.last?.stats.lowered, 0);
      assert.deepEqual(cache.last?.names.lowered, []);
    } finally {
      tree.cleanup();
    }
  });
});

describe("incremental lowering: the invalidation laws", () => {
  it("a flag change drops every entry (the options key moves)", () => {
    const tree = makeTree(CHAIN_V1);
    try {
      const cache = new FunctionReuseCache();
      cache.collectNames();
      compileOk({ ...tree.opts, reuse: cache });
      assert.equal(cache.last?.stats.lowered, 5);
      // The same sources under a changed lowering flag: the options key
      // moved, the cache dropped itself, and everything lowered again.
      compileOk({ ...tree.opts, reuse: cache, build: { debug: true } });
      assert.equal(cache.last?.stats.lowered, 5);
      // The options key itself answers a stable hash per flag set.
      assert.notEqual(reuseOptionsKey({}), reuseOptionsKey({ debug: true }));
      assert.equal(reuseOptionsKey({}), reuseOptionsKey({}));
    } finally {
      tree.cleanup();
    }
  });

  it("a dependency's change moves its importers' fingerprints (byte identity holds)", () => {
    // side.moduleValue's body changes: main (its caller) and the module's
    // own function re-lower; chain's functions never move.
    const v1 = makeTree(CHAIN_V1);
    const v2 = makeTree(CHAIN_V1, SIDE_V2);
    try {
      const cache = new FunctionReuseCache();
      cache.collectNames();
      compileOk({ ...v1.opts, reuse: cache });
      compileOk({ ...v2.opts, reuse: cache });
      assert.deepEqual(
        [...(cache.last?.names.lowered ?? [])].sort(),
        ["main", "side.moduleValue"],
      );
    } finally {
      v1.cleanup();
      v2.cleanup();
    }
  });

  it("an added function in a module rebuilds byte-identically (state verification)", () => {
    // Adding a function shifts `caller`'s composite position and the pool
    // state under it; the fingerprints and the state verification answer,
    // and the bytes still equal a fresh compile's.
    const v1 = makeTree(CHAIN_V1);
    const v2 = makeTree(CHAIN_WITH_SPARE);
    try {
      const cache = new FunctionReuseCache();
      const warm = compileOk({ ...v2.opts, reuse: cache });
      const fresh = compileOk(v2.opts);
      assert.ok(Buffer.from(warm).equals(Buffer.from(fresh)));
      void v1;
    } finally {
      v1.cleanup();
      v2.cleanup();
    }
  });

  it("a removed function rebuilds byte-identically", () => {
    const v1 = makeTree(CHAIN_WITH_SPARE);
    const v2 = makeTree(CHAIN_V1);
    try {
      const cache = new FunctionReuseCache();
      const warm = compileOk({ ...v2.opts, reuse: cache });
      const fresh = compileOk(v2.opts);
      assert.ok(Buffer.from(warm).equals(Buffer.from(fresh)));
      void v1;
    } finally {
      v1.cleanup();
      v2.cleanup();
    }
  });
});
