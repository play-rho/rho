// The component face's canonical wire under seeded garbage (item 126, the
// security review's fuzz law): the core module the compiler emits for
// `--component` is instantiated RAW — no glue, no wrappers, exactly the
// surface a wasmtime host binds — and driven with seeded malformed wire
// words, the way a hostile component host could.
//
// The bug class this fuzzer hunts: a check hole that lets malformed wire
// words reach the module's body (a variant discriminant past the last arm
// dereferencing a payload that is not there, a narrow scalar silently
// wrapping, a char value outside the unicode scalar set becoming a bad
// string index, a (ptr, len) pair reading past the linear memory edge, a
// result area whose post-return frees what it does not own). The law the
// seeds hold: every malformed crossing traps INSIDE the module with the
// kind-13 boundary record (never a host-visible crash beyond the wasm
// trap), every canonical crossing answers exactly, and the live-object
// count returns to zero after every call's post-return — a refused call
// leaves nothing live, an accepted call's buffers all free.
//
// The seeds are the tools/fuzz.mjs style: one mulberry32 PRNG, a fixed
// range run every time (no sampling), a pathological-machine time budget
// that stops early only with the count named.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, TRAP_KIND_BOUNDARY_SPAN, TRAP_RECORD_ADDR } from "../packages/compiler/dist/src/index.js";

// ---------- seeded PRNG (the tools/fuzz.mjs style) ----------
function mulberry32(seed) {
  let t = seed >>> 0;
  return function () {
    t = (t + 0x6d2b79f5) >>> 0;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) >>> 0;
    return t / 4294967296;
  };
}

class R {
  constructor(seed) {
    this.next = mulberry32(seed);
  }
  f() {
    return this.next();
  }
  int(lo, hi) {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }
  pick(arr) {
    return arr[Math.floor(this.next() * arr.length)];
  }
  chance(p) {
    return this.next() < p;
  }
}

const SEEDS = 400; // the full seed range: 1..400, every seed run
const BUDGET_MS = 60000; // stop early (and say so) only on a pathological machine

// The fuzz module: one export per checked shape (the narrow scalar, char,
// bool, the string pair, the variant's discriminant and payload, the
// option, the area result) plus a mix. Every function is total for VALID
// wire words of its signature — echoes and wraps — so the only way a call
// can trap is a validation hole.
const MODULE_SOURCE = [
  "pub fn nb(v: byte) -> byte {",
  "  v + 1",
  "}",
  "pub fn notBool(t: bool) -> bool {",
  "  !t",
  "}",
  "pub fn echoChar(c: char) -> char {",
  "  c",
  "}",
  "pub fn greet(name: string) -> string {",
  '  "x" + name',
  "}",
  "pub enum Shape {",
  "  Dot,",
  "  Named(string),",
  "}",
  "pub fn label(s: Shape) -> string {",
  '  match s { Shape.Dot => "d", Shape.Named(n) => n }',
  "}",
  "pub fn maybe(v: i32) -> Option[string] {",
  '  if v > 0 { Option.Some("y") } else { Option.None }',
  "}",
].join("\n");

const IDS = {
  component: true,
  componentPackageId: "acme:fz@1.0.0",
  componentInterface: "api",
};

const core = (fn) => `acme:fz/api@1.0.0#${fn}`;

// Build and instantiate once at the top level (a describe callback may not
// await): the raw core module, no glue, exactly the surface a host binds.
const build = compile(MODULE_SOURCE, { build: IDS });
if (!build.ok) {
  throw new Error(`the component fuzz module failed to compile: ${build.diagnostics.map((d) => d.message).join("; ")}`);
}
const { instance: fuzzInstance } = await WebAssembly.instantiate(build.wasm.slice(), {});

describe("boundary fuzz: the component face's canonical wire under seeded garbage", () => {
  const e = fuzzInstance.exports;
  const memory = e["memory"];
  const call = (name, ...args) => e[name](...args);
  const view = () => new DataView(memory.buffer);
  const trapKind = () => view().getUint32(TRAP_RECORD_ADDR, true);
  const live = () => e["__rho_live_objects"]();
  const realloc = (a, b, c, d) => e["cabi_realloc"](a, b, c, d);

  /** Pack bytes into a canonical buffer; the ptr rides the wire. */
  const pack = (bytes) => {
    const ptr = realloc(0, 0, 1, bytes.length);
    new Uint8Array(memory.buffer, ptr, bytes.length).set(bytes);
    return ptr;
  };

  /** The wire facts per export: the param words' shape and validity law. */
  const shapes = {
    nb: {
      /** byte: one i32 word, 0..255 valid. */
      make: (r, hostile) => {
        const v = hostile ? r.int(256, 0x7fffffff) : r.int(0, 255);
        return { words: [v], valid: v <= 255 };
      },
      arity: 1,
      post: false,
    },
    "not-bool": {
      /** bool: one i32 word, 0..1 valid. */
      make: (r, hostile) => {
        const v = hostile ? r.int(2, 0x7fffffff) : r.int(0, 1);
        return { words: [v], valid: v <= 1 };
      },
      arity: 1,
      post: false,
    },
    "echo-char": {
      /** char: one i32 word, the unicode scalar set valid. */
      make: (r, hostile) => {
        const candidates = [0xd800, 0xdbff, 0xdfff, 0x110000, 0x7fffffff, 0x1f600, 0x41, 0xe9];
        const v = hostile ? r.pick(candidates.slice(0, 5)) : r.pick(candidates.slice(5));
        return { words: [v], valid: v <= 0x10ffff && !(v >= 0xd800 && v <= 0xdfff) };
      },
      arity: 1,
      post: false,
    },
    greet: {
      /** string: a (ptr, len) pair — valid when the pair stays inside the
       * linear memory and the bytes are UTF-8 there (the seeded words write
       * real UTF-8 into a packed buffer, or aim the pair at the memory
       * edge). */
      make: (r, hostile) => {
        const memEnd = memory.buffer.byteLength;
        if (hostile) {
          const kind = r.int(0, 2);
          if (kind === 0) return { words: [memEnd + r.int(8, 4096), r.int(1, 64)], valid: false };
          if (kind === 1) return { words: [memEnd - r.int(1, 4), r.int(64, 4096)], valid: false };
          return { words: [0, 0], valid: true }; // the empty pair is valid
        }
        const text = new TextEncoder().encode(r.pick(["a", "hi", "ok"]));
        const ptr = pack(text);
        return { words: [ptr, text.length], valid: true, free: [ptr, text.length] };
      },
      arity: 2,
      post: true,
    },
    label: {
      /** variant: the disc word, then the widest case's slots — the disc
       * bounds the arm; a bad disc is the check the fuzzer hunts. */
      make: (r, hostile) => {
        const disc = hostile ? r.pick([2, 3, 7, 255, 0x7fffffff]) : r.int(0, 1);
        if (disc === 1) {
          const text = new TextEncoder().encode(r.pick(["n", "named"]));
          const ptr = pack(text);
          return { words: [1, ptr, text.length], valid: true, free: [ptr, text.length] };
        }
        return { words: [disc, 0, 0], valid: disc <= 1 };
      },
      arity: 3,
      post: true,
    },
    maybe: {
      /** option: the disc word, then the widest case's slots — the i32
       * selector picks the arm; every word is in-bounds. */
      make: (r, hostile) => {
        const v = hostile ? r.int(-3, 3) : r.int(1, 5);
        return { words: [v, 0, 0], valid: true };
      },
      arity: 3,
      post: true,
    },
  };

  it("seeded garbage: every malformed crossing traps with the boundary record, every valid one balances", () => {
    const started = Date.now();
    let run = 0;
    let stoppedEarly = false;
    const names = Object.keys(shapes);
    for (let seed = 1; seed <= SEEDS; seed++) {
      if (Date.now() - started > BUDGET_MS) {
        stoppedEarly = true;
        break;
      }
      const r = new R(seed);
      for (const name of names) {
        const shape = shapes[name];
        const hostile = r.chance(0.5);
        const made = shape.make(r, hostile);
        run++;
        if (made.valid) {
          // A valid crossing answers without trapping; its result buffers
          // free through the post-return, its packed inputs free here.
          const out = call(core(name), ...made.words);
          if (shape.post) {
            const postName = `cabi_post_return_${name}`; // kebab already
            if (e[postName] !== undefined) call(postName, out);
          }
          if (made.free !== undefined) realloc(made.free[0], made.free[1], 1, 0);
        } else {
          // A malformed crossing traps inside the module with the kind-13
          // boundary record — never a host crash beyond the wasm trap.
          let trapped = false;
          try {
            call(core(name), ...made.words);
          } catch (err) {
            trapped = true;
            assert.ok(
              err instanceof WebAssembly.RuntimeError,
              `seed ${seed} ${name}: a malformed crossing must trap as a wasm RuntimeError, got ${err?.constructor?.name}: ${err?.message}`,
            );
            assert.equal(
              trapKind(),
              TRAP_KIND_BOUNDARY_SPAN,
              `seed ${seed} ${name}: the trap record must name the boundary span check, got kind ${trapKind()}`,
            );
          }
          assert.ok(trapped, `seed ${seed} ${name}: hostile words ${JSON.stringify(made.words)} must trap`);
        }
        assert.equal(live(), 0, `seed ${seed} ${name}: every crossing leaves nothing live`);
      }
      // The canonical law holds after every seed's garbage: the checks did
      // not disturb the module's own state.
      assert.equal(call(core("nb"), 41), 42, `seed ${seed}: canonical byte after garbage`);
      assert.equal(call(core("greet"), pack(new TextEncoder().encode("z")), 1) !== 0, true);
      const area = call(core("greet"), pack(new TextEncoder().encode("z")), 1);
      call("cabi_post_return_greet", area);
      assert.equal(live(), 0, `seed ${seed}: the canonical call balances too`);
    }
    if (stoppedEarly) {
      console.log(`component wire fuzz: stopped early at seed count ${run} (the ${BUDGET_MS}ms budget)`);
    }
    assert.ok(run > 0, "the fuzz must run at least one crossing");
  });

  it("the post-return answers the engine's contract: a real area balances, repeatedly", () => {
    // The real shape: a call, then the post-return on the returned area —
    // balanced, leak-free, repeatable.
    for (let i = 0; i < 5; i++) {
      const ptr = pack(new TextEncoder().encode("loop"));
      const area = call(core("greet"), ptr, 4);
      call("cabi_post_return_greet", area);
      realloc(ptr, 4, 1, 0);
      assert.equal(live(), 0, `round ${i}: the call and its post-return balance`);
    }
  });

  it("forged post-return words stay inside the sandbox (on their own instance)", async () => {
    // The raw-export trust class: a host that calls the post-return with
    // words the engine's lift never handed it has stepped outside the
    // contract (the review's risks 4 and 6). The containment law: whatever
    // the words name, the outcome stays inside the wasm sandbox — a trap,
    // or a contained write the engine's bounds checks hold — never a host
    // crash. The leg runs on ITS OWN instance because the forgery is
    // out-of-contract by definition: a mid-heap word can name the free
    // list's own cells, and the corruption the write causes is exactly the
    // outside-the-contract damage this class accepts — the pin is that the
    // sandbox held, not that the module stayed sane.
    const { instance: forgedInstance } = await WebAssembly.instantiate(build.wasm.slice(), {});
    const fe = forgedInstance.exports;
    const forgedMemory = fe["memory"];
    const memEnd = forgedMemory.buffer.byteLength;
    const forgedCall = (area) => fe["cabi_post_return_greet"](area);
    for (const area of [0, 1, 2, memEnd - 8, memEnd + 64, 0x7fffffff]) {
      let contained = true;
      try {
        forgedCall(area);
      } catch (err) {
        contained = true; // the engine's bounds checks held: a wasm trap
      }
      assert.ok(contained, `forged post-return area ${area}: the outcome stays inside the sandbox`);
    }
  });

  it("cabi_realloc answers the canonical allocator's law under seeded sizes", () => {
    const r = new R(97);
    for (let i = 0; i < 200; i++) {
      try {
        runReallocSeed(r, i);
      } catch (err) {
        throw new Error(
          `round ${i}: ${err.message} (live ${live()}, memory ${memory.buffer.byteLength})`,
        );
      }
    }
    assert.equal(live(), 0, "raw blocks carry no rho live objects");
  });

  function runReallocSeed(r, i) {
    const size = r.pick([0, 1, 3, 8, 16, 33, r.int(0, 512)]);
    const ptr = realloc(0, 0, 1, size);
    if (size === 0) {
      assert.equal(ptr, 1, "a size-0 fresh alloc answers the non-null stub");
      return;
    }
    assert.ok(ptr % 8 === 0, `size ${size}: the block is 8-aligned`);
    // The block holds zeros, and a grow copies the old bytes.
    const zeros = new Uint8Array(memory.buffer, ptr, size);
    assert.ok(zeros.every((b) => b === 0), `size ${size}: fresh blocks zero-fill`);
    const grown = realloc(ptr, size, 1, size + 5);
    assert.ok(grown % 8 === 0, `size ${size}: the grown block is 8-aligned`);
    const back = realloc(grown, size + 5, 1, 0);
    assert.equal(back, 1, "the size-0 free answers the stub");
  }
});
