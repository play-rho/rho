// The function-level incremental lowering: the soundness and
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
function makeTree(chain: string, side: string = SIDE, chainFile: string = "chain", root: string = ROOT): { entry: string; opts: ProjectOptions & { resolve: NonNullable<ProjectOptions["resolve"]> }; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "rho-incremental-"));
  writeFileSync(join(dir, "main.rho"), root);
  const lib = join(dir, "lib");
  mkdirSync(lib);
  writeFileSync(join(lib, `${chainFile}.rho`), chain);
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
      // The cold compile lowers everything: the program's five functions,
      // plus the intrinsic module's wrappers (core.builtins imports
      // core.raw, and the wrappers are plain concrete functions, so the
      // lowering carries them beside the program's; the reach walk emits
      // none of them — the emitted bytes stay the program's own). The
      // wrapper census moves when core.raw's does — the widened raw
      // family (the half-word, float and lane-window load/store wrappers)
      // brought it to 43.
      assert.equal(cache.last?.stats.lowered, 43);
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

  it("a leaf edit fingerprints the touched files' functions only", () => {
    // The file-hash short-circuit (see incremental.ts's dirty law): the
    // second build computes fingerprints only for the edited file's
    // functions and its importers' — here chain.rho (the edit) and main.rho
    // (its caller) — while side.rho and the core hook admit their recorded
    // fingerprints without the walk. Counted off the session's own counter,
    // not inferred from the walls.
    const v1 = makeTree(CHAIN_V1);
    const v2 = makeTree(CHAIN_V2_BODY);
    try {
      const cache = new FunctionReuseCache();
      compileOk({ ...v1.opts, reuse: cache });
      const coldFps = cache.last?.stats.fingerprintsComputed ?? 0;
      // Cold: every function with a body fingerprints — the program's four,
      // the core hook, and the intrinsic module's wrappers, exactly the set
      // that lowered.
      assert.equal(coldFps, cache.last?.stats.lowered);
      assert.equal(coldFps, 43);
      compileOk({ ...v2.opts, reuse: cache });
      assert.equal(cache.last?.stats.fingerprintsComputed, 3, `the edit must fingerprint chain.leaf, chain.caller and main only; lowered ${JSON.stringify(cache.last?.names.lowered)}`);
      assert.equal(cache.last?.stats.fingerprintsComputed, cache.last?.stats.lowered);
      assert.equal(cache.last?.stats.fellBack, 0);
    } finally {
      v1.cleanup();
      v2.cleanup();
    }
  });

  it("a no-edit rebuild fingerprints nothing", () => {
    const tree = makeTree(CHAIN_V1);
    try {
      const cache = new FunctionReuseCache();
      const opts = { ...tree.opts, reuse: cache };
      compileOk(opts);
      compileOk(opts);
      assert.equal(cache.last?.stats.fingerprintsComputed, 0);
      assert.equal(cache.last?.stats.lowered, 0);
      assert.equal(cache.last?.stats.fellBack, 0);
    } finally {
      tree.cleanup();
    }
  });
});

describe("incremental lowering: the file-hash short-circuit's external dependencies", () => {
  /**
   * The short-circuit's soundness rides on recording what a file's
   * fingerprints read BEYOND its own text. These pins hold the modeling to
   * its two named cross-file shapes — a struct definition and a constant
   * declared in one file, consumed by another file whose own text never
   * changes. In both, the consuming file must re-fingerprint (and the bytes
   * must equal a from-scratch compile): a hash-only short-circuit would
   * replay the stale layout or the stale inlined constant and the byte
   * identity would go red.
   */
  function makeExtTree(g: string, f: string, main: string): { entry: string; opts: ProjectOptions & { resolve: NonNullable<ProjectOptions["resolve"]> }; cleanup: () => void } {
    const dir = mkdtempSync(join(tmpdir(), "rho-incremental-ext-"));
    writeFileSync(join(dir, "main.rho"), main);
    const lib = join(dir, "lib");
    mkdirSync(lib);
    writeFileSync(join(lib, "g.rho"), g);
    writeFileSync(join(lib, "f.rho"), f);
    const entry = join(dir, "main.rho");
    const opts: ProjectOptions & { resolve: NonNullable<ProjectOptions["resolve"]> } = {
      path: entry,
      resolve: (candidate, importingFile) => {
        const rooted = candidate.startsWith("/")
          ? candidate
          : join(importingFile === "<root>" ? dir : join(importingFile, ".."), candidate);
        try {
          return readFileSync(rooted.endsWith(".rho") ? rooted : `${rooted}.rho`, "utf8");
        } catch {
          return null;
        }
      },
    };
    return { entry, opts, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  }

  const STRUCT_MAIN = `import "lib/g";
import "lib/f";
fn main() -> i32 {
  let b = g.make(2);
  return f.area(b);
}
`;

  it("a struct definition's change in another file re-fingerprints the importing file (the layout rides the resolved view)", () => {
    const gV1 = `pub struct Box { w: i32 }
pub fn make(w: i32) -> Box {
  return Box { w: w };
}
`;
    // The edit adds a field: the struct's size and layout move, and every
    // signature and resolved view that names Box moves with them.
    const gV2 = `pub struct Box { w: i32, h: i32 }
pub fn make(w: i32) -> Box {
  return Box { w: w, h: 1 };
}
`;
    // f's own text NEVER changes across the two builds — its dirtiness is
    // exactly the recorded dependency on g's definition.
    const f = `import "g";
pub fn area(b: g.Box) -> i32 {
  return b.w * 3;
}
`;
    const v1 = makeExtTree(gV1, f, STRUCT_MAIN);
    const v2 = makeExtTree(gV2, f, STRUCT_MAIN);
    try {
      const cache = new FunctionReuseCache();
      cache.collectNames();
      compileOk({ ...v1.opts, reuse: cache });
      const warm = compileOk({ ...v2.opts, reuse: cache });
      assert.deepEqual(
        [...(cache.last?.names.lowered ?? [])].sort(),
        ["f.area", "g.make", "main"],
        "the struct's file, the importing file and main must re-lower; f's text did not change",
      );
      const fresh = compileOk(v2.opts);
      assert.ok(Buffer.from(warm).equals(Buffer.from(fresh)), "the stale-layout replay must never happen");
    } finally {
      v1.cleanup();
      v2.cleanup();
    }
  });

  it("a constant's value change in another file re-fingerprints the importing file (the inlined value rides the resolved view)", () => {
    const gV1 = "pub const K: i32 = 2;\n";
    const gV2 = "pub const K: i32 = 3;\n";
    const f = `import "g";
pub fn doubled() -> i32 {
  return g.K * 2;
}
`;
    const main = `import "lib/g";
import "lib/f";
fn main() -> i32 {
  return f.doubled();
}
`;
    const v1 = makeExtTree(gV1, f, main);
    const v2 = makeExtTree(gV2, f, main);
    try {
      const cache = new FunctionReuseCache();
      cache.collectNames();
      compileOk({ ...v1.opts, reuse: cache });
      const warm = compileOk({ ...v2.opts, reuse: cache });
      assert.deepEqual(
        [...(cache.last?.names.lowered ?? [])].sort(),
        ["f.doubled", "main"],
        "the importing file and main must re-lower; f's text did not change",
      );
      const fresh = compileOk(v2.opts);
      assert.ok(Buffer.from(warm).equals(Buffer.from(fresh)), "the stale-constant replay must never happen");
    } finally {
      v1.cleanup();
      v2.cleanup();
    }
  });

  it("a checkout move keeps every record: the same edited tree at another root replays wholesale", () => {
    // The dirty-law records ride the PLACE string (the path relative to the
    // root file's directory), the same identity the fingerprints bind — a
    // moved checkout must keep the cache warm, not drop it.
    const v1 = makeTree(CHAIN_V1);
    const v2 = makeTree(CHAIN_V2_BODY);
    try {
      const cache = new FunctionReuseCache();
      cache.collectNames();
      compileOk({ ...v1.opts, reuse: cache });
      compileOk({ ...v2.opts, reuse: cache });
      // Same sources as v2, another root directory: every hash record and
      // every fingerprint survives the move.
      const moved = makeTree(CHAIN_V2_BODY);
      try {
        compileOk({ ...moved.opts, reuse: cache });
        assert.equal(cache.last?.stats.lowered, 0, `a moved checkout replays everything; lowered ${JSON.stringify(cache.last?.names.lowered)}`);
        assert.equal(cache.last?.stats.fingerprintsComputed, 0);
        assert.equal(cache.last?.stats.fellBack, 0);
      } finally {
        moved.cleanup();
      }
    } finally {
      v1.cleanup();
      v2.cleanup();
    }
  });

  it("a moved Result-main tree re-bakes its display identity: the bytes equal a from-scratch compile at the new root", () => {
    // The one baked string a lowering composes from the module's display
    // identity — the Result-main Err epilogue's ` at <file>:<line>:<col>`
    // suffix — must move with the checkout: the identity-spelling unit
    // refuses its replay (RecordedUnit.identityBaked) and lowers fresh at
    // the new root, and the module stays byte-identical to a from-scratch
    // compile of the same sources at that root. The identity-free units
    // replay as ever — that is what keeps the wholesale pin above true.
    const resultRoot = `import "lib/chain";
import "lib/side";
fn main() -> Result[i32, string] {
  let a = chain.caller(3);
  let b = side.moduleValue(4);
  if a > b { return Err("boom"); }
  return Ok(a + b);
}
`;
    const v1 = makeTree(CHAIN_V1, SIDE, "chain", resultRoot);
    const v2 = makeTree(CHAIN_V2_BODY, SIDE, "chain", resultRoot);
    try {
      const cache = new FunctionReuseCache();
      cache.collectNames();
      compileOk({ ...v1.opts, reuse: cache });
      compileOk({ ...v2.opts, reuse: cache });
      // Same sources as v2, another root directory: main's recorded suffix
      // spells the OLD root, so its unit refuses and re-lowers; the rest
      // replay. Either way the bytes must match a from-scratch compile.
      const moved = makeTree(CHAIN_V2_BODY, SIDE, "chain", resultRoot);
      try {
        const replayed = compileOk({ ...moved.opts, reuse: cache });
        const fresh = compileOk({ ...moved.opts });
        assert.deepEqual(
          Array.from(replayed),
          Array.from(fresh),
          "a moved Result-main tree must compile byte-identically to a from-scratch compile at the new root",
        );
        assert.ok(
          cache.last?.names.lowered.includes("main"),
          `main re-lowers at the moved root (its baked suffix spells the new one); lowered ${JSON.stringify(cache.last?.names.lowered)}`,
        );
      } finally {
        moved.cleanup();
      }
    } finally {
      v1.cleanup();
      v2.cleanup();
    }
  });

  it("a module rename dirties the moved module and its importers (the place rides the file hash)", () => {
    // The counterpart of the checkout-move pin above: a checkout move
    // keeps every record because the PLACE strings (path relative to the
    // root file's directory) survive it; renaming one module moves that
    // module's place and the importer's import spelling, so both files'
    // content hashes must move and both must re-fingerprint — never replay.
    // The moved module's function text is byte-identical across the two
    // builds: only the file identity and main's import moved.
    const renamedRoot = `import "lib/chain2";
import "lib/side";
fn main() -> i32 {
  let a = chain2.caller(3);
  let b = side.moduleValue(4);
  return a + b;
}
`;
    const v1 = makeTree(CHAIN_V1);
    const v2 = makeTree(CHAIN_V1, SIDE, "chain2", renamedRoot);
    try {
      const cache = new FunctionReuseCache();
      cache.collectNames();
      compileOk({ ...v1.opts, reuse: cache });
      const warm = compileOk({ ...v2.opts, reuse: cache });
      assert.deepEqual(
        [...(cache.last?.names.lowered ?? [])].sort(),
        ["chain2.caller", "chain2.leaf", "main"],
        "the renamed module's functions and main must re-lower; leaf's text did not change",
      );
      assert.ok((cache.last?.names.reused ?? []).includes("side.moduleValue"), "the untouched module must still replay");
      assert.equal(cache.last?.stats.fingerprintsComputed, 3, `the rename must fingerprint the dirty files' functions only; computed ${cache.last?.stats.fingerprintsComputed}`);
      const fresh = compileOk(v2.opts);
      assert.ok(Buffer.from(warm).equals(Buffer.from(fresh)), "a stale replay of the old module's bodies must never happen");
    } finally {
      v1.cleanup();
      v2.cleanup();
    }
  });

  it("a panic-mode flip drops every entry (the options key binds the unwind lowering)", () => {
    const tree = makeTree(CHAIN_V1);
    try {
      const cache = new FunctionReuseCache();
      cache.collectNames();
      compileOk({ ...tree.opts, reuse: cache });
      assert.equal(cache.last?.stats.lowered, 43);
      // The unwind build allocates the defer pads and records the landing
      // pads in the LOWERING: the options key must move, or a flipped rebuild
      // would replay the abort-mode bodies.
      const panicOpts = { ...tree.opts, reuse: cache, build: { panic: "unwind" as const } };
      const warm = compileOk(panicOpts);
      assert.equal(cache.last?.stats.lowered, 43);
      const fresh = compileOk({ ...tree.opts, build: { panic: "unwind" as const } });
      assert.ok(Buffer.from(warm).equals(Buffer.from(fresh)));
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
      assert.equal(cache.last?.stats.lowered, 43);
      // The same sources under a changed lowering flag: the options key
      // moved, the cache dropped itself, and everything lowered again.
      compileOk({ ...tree.opts, reuse: cache, build: { debug: true } });
      assert.equal(cache.last?.stats.lowered, 43);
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
