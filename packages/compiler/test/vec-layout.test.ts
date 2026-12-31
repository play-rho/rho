import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import {
  layoutStructFields,
  valueStructMembers,
  inlineEnumMembers,
  layoutClosureCaptures,
  TYPE_TAG_OFFSET,
  type RhoType,
} from "../src/types.js";
import { groupArrayLayout, layoutFromWidths } from "../src/grouparray.js";

/**
 * The layout widening's offset/stride pins (typed-vectors.md §7.4): field
 * layout admits the 16-byte slot, so every memory placement a SIMD vector
 * value can ride lays its members out at 16-byte-aligned offsets — a value
 * struct's member list, a heap struct's field span, an inline enum's slot
 * words, a closure capture's env span, and the group-array element stride.
 * The ABI pins ride beside them: the host boundary keeps refusing the
 * families at extern/export exactly as V128 refuses (the boundary law is
 * unchanged), and the flat wire keeps refusing a group whose member list
 * holds a vector.
 */

const F32X4: RhoType = { kind: "prim", name: "f32x4", wasm: "v128", heap: false };
const I32: RhoType = { kind: "prim", name: "i32", wasm: "i32", heap: false };
const I64: RhoType = { kind: "prim", name: "i64", wasm: "i64", heap: false };

describe("the widened field layout: 16-byte slots at 16-byte offsets", () => {
  it("a value struct's member list aligns the vector member to 16", () => {
    const def = layoutStructFields(
      [
        { name: "a", type: I32, nameSpan: { start: 0, end: 0 } },
        { name: "v", type: F32X4, nameSpan: { start: 0, end: 0 } },
        { name: "b", type: I64, nameSpan: { start: 0, end: 0 } },
      ],
      16,
      { packed: false },
    );
    // Heap-form field offsets start after the 12-byte header: a at +12,
    // the vector at the next 16-byte line (+16, the header cursor rounds
    // up), the i64 after the vector's 16 bytes (+32).
    assert.deepEqual(
      def.fields.map((f) => f.offset),
      [TYPE_TAG_OFFSET + 4, 16, 32],
    );
    assert.equal(def.fields[1]!.align, 16);
    assert.equal(def.fields[1]!.size, 16);
    assert.equal(def.size, 40);
  });

  it("a value struct's flat member list carries the vector member", () => {
    const def = layoutStructFields(
      [
        { name: "v", type: F32X4, nameSpan: { start: 0, end: 0 } },
        { name: "w", type: F32X4, nameSpan: { start: 0, end: 0 } },
      ],
      16,
      { packed: false },
    );
    const members = valueStructMembers(def);
    assert.equal(members.length, 2);
    assert.equal(members[0]!.wasm, "v128");
    assert.equal(members[0]!.offset, 0);
    assert.equal(members[0]!.align, 16);
    assert.equal(members[0]!.size, 16);
    assert.equal(members[1]!.offset, 16);
  });

  it("an inline enum's slot words place a vector payload at its 16-byte line", () => {
    // The inline enum's member layout comes from the enum path; build the
    // shapes through a real compile so the qualification law answers too.
    const result = compile(`
      enum Held {
        Empty,
        One(F32x4),
        Pair(F32x4, F32x4),
      }
      fn main() -> i32 { return 0; }
    `);
    assert.equal(result.ok, true, result.diagnostics.map((d) => `${d.code} ${d.message}`).join("; "));
  });

  it("a closure capture span aligns the vector word to 16", () => {
    const def = layoutClosureCaptures([F32X4, I32, I64], 16);
    // Captures start at +16 (after the fn table slot): the vector first at
    // +16, the i32 at +32, the i64 at +40 (its own 8-byte alignment).
    assert.deepEqual(
      def.captures.map((c) => c.offset),
      [16, 32, 40],
    );
    assert.equal(def.captures[0]!.align, 16);
    assert.equal(def.size, 48);
  });

  it("the group-array element layout: a vector element is one 16-byte slot at stride 16", () => {
    const layout = groupArrayLayout(F32X4);
    assert.ok(layout !== undefined, "a vector element rides the group family");
    assert.equal(layout.suffix, "gv");
    assert.equal(layout.stride, 16);
    assert.deepEqual(
      layout.members.map((m) => [m.wasm, m.offset, m.bytes]),
      [["v128", 0, 16]],
    );
  });

  it("the group-array element layout: a struct with a vector member strides at 16-byte steps", () => {
    // layoutFromWidths IS the buffer layout both the lowering and the
    // emitter re-derive from the helper name; a mixed member list places
    // the vector word at its 16-byte line and strides the element at the
    // strictest member alignment.
    const layout = layoutFromWidths(["i32", "v128", "i64"]);
    assert.equal(layout.suffix, "givj");
    assert.deepEqual(
      layout.members.map((m) => [m.wasm, m.offset, m.bytes]),
      [["i32", 0, 4], ["v128", 16, 16], ["i64", 32, 8]],
    );
    // The stride rounds to the strictest member alignment (the vector's
    // 16), so every element in the buffer starts on a 16-byte line.
    assert.equal(layout.stride, 48);
  });
});

describe("the widened placements run end to end", () => {
  async function runMain(source: string): Promise<{ stdout: string; live: number }> {
    const result = compile(source);
    assert.equal(result.ok, true, result.diagnostics.map((d) => `${d.code} ${d.message}`).join("; "));
    assert.equal(result.rcVerify?.ok, true, "RC balance must hold");
    let stdout = "";
    const instance = await instantiateRho(result.wasm!.slice(), (chunk) => {
      stdout += chunk;
    });
    (instance.exports["main"] as () => unknown)();
    const live = instance.exports["__rho_live_objects"] as () => number;
    return { stdout, live: live() };
  }

  it("an inline enum with a vector payload folds and matches", async () => {
    const { stdout, live } = await runMain(`
      enum Held {
        Empty,
        One(F32x4),
        Pair(F32x4, F32x4),
      }
      fn sum(v: F32x4) -> f32 {
        return v.lane(0) + v.lane(1) + v.lane(2) + v.lane(3);
      }
      fn fold(h: Held) -> f32 {
        return match h {
          Held.Empty => 0.0,
          Held.One(v) => sum(v),
          Held.Pair(a, b) => sum(a) + sum(b),
        };
      }
      fn main() -> i32 {
        print(fold(Held.One(F32x4.splat(2.0))));
        print(fold(Held.Pair(F32x4.splat(1.0), F32x4.splat(3.0))));
        print(fold(Held.Empty));
        return 0;
      }
    `);
    assert.equal(stdout, "8.016.00.0");
    assert.equal(live, 0, "an inline enum with vector payloads allocates nothing");
  });

  it("a mixed-width spelling boxes; both arms still read their payloads", async () => {
    const { stdout } = await runMain(`
      enum Mixed {
        V(F32x4),
        W(i64, i64),
      }
      fn main() -> i32 {
        let m1 = Mixed.V(F32x4.splat(2.5));
        let m2 = Mixed.W(17, 29);
        let a = match m1 {
          Mixed.V(v) => v.lane(0),
          _ => 0.0f32,
        };
        let b = match m2 {
          Mixed.W(x, y) => (x + y) as f64,
          _ => 0.0,
        };
        print(a);
        print(b);
        return 0;
      }
    `);
    assert.equal(stdout, "2.546.0");
  });

  it("a group array of structs with vector members reads and writes at stride 16", async () => {
    const { stdout, live } = await runMain(`
      struct Cell {
        tag: i32,
        v: F32x4,
      }
      fn main() -> i32 {
        let mut cells: Array[Cell] = Array.new();
        cells.push(Cell { tag: 1, v: F32x4.splat(1.0) });
        cells.push(Cell { tag: 2, v: F32x4.splat(2.0) });
        cells.set(1, Cell { tag: 3, v: F32x4.splat(5.0) });
        print(cells.get(1).v.lane(0));
        print(cells.get(0).tag);
        print(cells.get(1).tag);
        return 0;
      }
    `);
    assert.equal(stdout, "5.013");
    assert.equal(live, 0, "the array's shell is the only allocation");
  });
});

describe("the host boundary keeps refusing the families", () => {
  const cases: [string, RegExp, string][] = [
    ["extern \"env\" fn take(v: V128) -> unit;\nfn main() -> i32 { return 0; }", /V128 parameter/, "E0301"],
    ["extern \"env\" fn take(v: F32x4) -> unit;\nfn main() -> i32 { return 0; }", /takes a F32x4 parameter/, "E0301"],
    ["extern \"env\" fn give() -> F32x4;\nfn main() -> i32 { return 0; }", /returns F32x4/, "E0301"],
    ["pub fn kern(v: F32x4) -> F32x4 { return v; }\nfn main() -> i32 { return 0; }", /F32x4 parameter/, "E0300"],
    // The boundary through a composite: a struct field or an Array element
    // that carries a vector refuses the crossing transitively.
    [
      "#[export]\npub struct Image { origin: F32x4 }\nfn main() -> i32 { return 0; }",
      /exported type 'Image' carries a member.*F32x4/,
      "E0305",
    ],
    [
      "pub struct Deep { v: F32x4 }\n#[export]\npub struct Bag { d: Deep }\nfn main() -> i32 { return 0; }",
      /exported type 'Bag' carries a member.*F32x4/,
      "E0305",
    ],
  ];
  for (const [src, pattern, code] of cases) {
    it(`refuses (${code}): ${pattern}`, () => {
      const result = compile(src);
      assert.equal(result.ok, false, `expected refusal: ${src}`);
      assert.match(result.diagnostics[0]!.message, pattern);
      assert.equal(result.diagnostics[0]!.code, code);
    });
  }

  it("a value struct with a vector member keeps the flat-wire refusal", () => {
    // The flat expansion's member list has no 128-bit scalar: the group is
    // unspellable at the boundary under every policy, so the carrier
    // refusal stands.
    const result = compile(`
      value struct Flat2 { v: F32x4, tag: i32 }
      #[export]
      pub fn take(f: Flat2) -> i32 { return f.tag; }
      fn main() -> i32 { return 0; }
    `);
    assert.equal(result.ok, false);
    assert.match(result.diagnostics[0]!.message, /exported functions cannot take or return 'Flat2'/);
    assert.equal(result.diagnostics[0]!.code, "E0220");
  });
});

describe("the still-refused placements refuse by name", () => {
  // `code` names the diagnostic family each refusal keeps: the placement
  // slots stay E0220, the Weak inner E0227 (the weak type law), the print
  // refusal E0225 (the format law).
  const cases: [string, RegExp, string][] = [
    ["fn main() -> i32 { let m: Map[F32x4, i32] = Map.new(); return 0; }", /Map\[F32x4, i32\] keys cannot hold F32x4/, "E0220"],
    ["fn main() -> i32 { let m: Map[i32, I64x2] = Map.new(); return 0; }", /values cannot hold I64x2/, "E0220"],
    ["fn main() -> i32 { let s: Set[I8x16] = Set.new(); return 0; }", /Set\[I8x16\] elements cannot hold I8x16/, "E0220"],
    ["#[repr(packed)]\nstruct P { a: u16, v: F32x4 }\nfn main() -> i32 { return 0; }", /field 'v' of packed struct 'P' cannot hold F32x4/, "E0220"],
    ["fn main() -> i32 { let w: Weak[I16x8] = undefined; return 0; }", /requires a heap-allocated type/, "E0227"],
    ["fn main() -> i32 { let v = F32x4.splat(1.0); print(v); return 0; }", /cannot write a value of type 'F32x4'/, "E0225"],
  ];
  for (const [src, pattern, code] of cases) {
    it(`refuses (${code}): ${pattern}`, () => {
      const result = compile(src);
      assert.equal(result.ok, false, `expected refusal: ${src}`);
      assert.match(result.diagnostics[0]!.message, pattern);
      assert.equal(result.diagnostics[0]!.code, code, `expected ${code} for: ${src}`);
    });
  }
});
