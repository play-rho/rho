import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, EnumDef, instantiateRho } from "../src/index.js";
import { inlineEnumGuardSlots, isGuardedInlineEnum } from "../src/types.js";

/**
 * The guarded inline enum's QUALIFICATION pins — the chosen-layout law the
 * audit demanded. Every other guarded file measures a CONSEQUENCE of the
 * lever (the ratio wall times it, the runtime probes exercise it); nothing
 * asserted the layout the qualifier CHOOSES, so a silent misqualification
 * (the lever's flagship tree boxing, or a family that must refuse stamped
 * inline) would hide behind green walls. These pins speak the choice:
 *
 * - the flagship json-tree (`Num(f64) / Word(string) / Kids(Array[N])`)
 *   rides the guarded inline layout — TWO variants declare the FIRST
 *   payload slot's handle word (the mask carries one bit per declaring
 *   variant; the guarded SLOT is one across the enum), the guarded group
 *   array shape mints, and the tree computes and drains leak-free;
 * - the refusal branches each hold their boxed answer (the mask cap, the
 *   slot index, the v128 lane class, the nested guarded group, the
 *   recursive spine, the machinery knob);
 * - the slot-less unit variant beside the handle variant copies and dies
 *   under the guard with no bit of its own.
 *
 * The introspection is the neighbors' (enum-tag-pack-probes): the compile
 * result's IR defs and `inlineEnumGuardSlots`' mask facts.
 */

const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

function enumByName(ir: { enums: EnumDef[] } | undefined, name: string): EnumDef {
  const def = ir?.enums.find((e) => e.name === name);
  assert.ok(def, `enum ${name} is registered in the IR`);
  return def!;
}

/** Compile a snippet and answer the named enum def (compile must succeed). */
function compiledEnum(source: string, name: string): EnumDef {
  const res = compile(source);
  assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  return enumByName(res.ir, name);
}

async function runMain<T = number | bigint>(source: string): Promise<{ value: T; liveObjects: number }> {
  const compiled = compile(source);
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  assert.equal(
    compiled.rcVerify?.ok,
    true,
    `RC balance verification failed: ${JSON.stringify(compiled.rcVerify?.diagnostics)}`,
  );
  const { instance } = await WebAssembly.instantiate(compiled.wasm.slice(), IMPORTS);
  const main = instance.exports["main"] as () => T;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  assert.equal(live(), 0, "the leak law: the probe ends at zero live objects");
  return { value, liveObjects: live() };
}

/** The ratio wall's guarded arm, spelled whole (guarded-enum-ratio.test.ts's source). */
const FLAGSHIP = `enum N {
  Num(f64),
  Word(string),
  Kids(Array[N]),
}
fn build(depth: i64) -> N {
  if depth <= 0 { N.Word("leaf") } else {
    let mut kids: Array[N] = Array.new();
    kids.push(build(depth - 1));
    kids.push(build(depth - 1));
    N.Kids(kids)
  }
}
fn weigh(n: N, acc: i64) -> i64 {
  match n {
    N.Num(x) => acc + (x as i64),
    N.Word(s) => acc + (s.len() as i64),
    N.Kids(a) => {
      let mut t = acc;
      for k in 0..a.len() { t = weigh(a[k], t); }
      t
    }
  }
}
fn main() -> i64 {
  let tree = build(10);
  weigh(tree, 0)
}`;

describe("guarded enum qualification: the flagship's chosen layout", () => {
  it("the json-tree rides the GUARDED inline layout: two declaring variants, one mask, the group-array shape", () => {
    const res = compile(FLAGSHIP);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    assert.ok(res.ir, "the compile answers its IR");
    const def = enumByName(res.ir, "N");
    // THE pin: the flagship qualifies inline. On the pre-cure qualifier the
    // second heap-declaring variant (Kids) refused on the single-variant
    // reading of the single-guarded-slot law and the whole tree boxed
    // silently — the ratio wall then timed boxed against boxed.
    assert.equal(def.inline, true, "the flagship tree qualifies for the guarded inline layout");
    // The guarded slot facts: ONE guarded slot (the first payload slot),
    // declared by Word (variant 1) and Kids (variant 2) — mask 0b110 — and
    // wide (Num's f64 wins the width union; the pointer rides the low word
    // and the word itself spells i64 for the guard ops).
    const guards = inlineEnumGuardSlots(def);
    assert.equal(guards.length, 1, "one guarded slot: the first payload slot");
    assert.equal(guards[0]!.slot, 0);
    assert.equal(guards[0]!.member, 1, "the handle is the group's member 1 (after the tag)");
    assert.equal(guards[0]!.mask, 0b110, "one mask bit per declaring variant: Word and Kids");
    assert.equal(guards[0]!.wide, true, "Num's f64 makes the guarded slot wide");
    // The per-variant slot heaps: the payloads the mask names.
    assert.equal(def.variants[0]!.slots[0]!.heap, false, "Num's f64 is raw scalar bits");
    assert.equal(def.variants[1]!.slots[0]!.heap, true, "Word's string is the handle");
    assert.equal(def.variants[2]!.slots[0]!.heap, true, "Kids' array is the handle");
    // The guarded group array's shape row minted (the disposal walk's
    // branch key): the element's tag word at 0, the guarded wide word at 8
    // (the i64 member 8-aligns: tag 4 + pad 4 + word 8 = stride 16), the
    // same mask.
    assert.equal(res.ir.guardedGroupArrays?.length, 1, "one guarded group array shape mints for Array[N]");
    const shape = res.ir.guardedGroupArrays![0]!;
    assert.equal(shape.stride, 16, "the wide slot's stride: tag 4 + pad 4 + word 8");
    assert.deepEqual(
      shape.guardMembers,
      [{ offset: 8, mask: 0b110, wide: true }],
      "the shape's guard facts match the def's",
    );
  });

  it("the flagship computes exactly and drains leak-free at depth 10", async () => {
    const { value } = await runMain(FLAGSHIP);
    // depth 10: 1024 leaves carry "leaf" (len 4), the inner nodes add
    // nothing — 4096.
    assert.equal(value, 4096n);
  });

  it("the ratio wall's boxed twin stays boxed: the second slot's heap payload refuses", () => {
    // guarded-enum-ratio.test.ts's twin: Pair(f64, string) carries its
    // heap payload in the SECOND slot — the slot-index refusal — so B
    // keeps the boxed layout and every node is a heap object. Pinning the
    // twin here names the wall's both arms: guarded-vs-boxed, not
    // boxed-vs-boxed.
    const source = `fn main() -> i64 { 0 }
enum B {
  Num(f64),
  Word(string),
  Pair(f64, string),
  Kids(Array[B]),
}`;
    const def = compiledEnum(source, "B");
    // The boxed face reads `inline: undefined` — the layout sweep DELETES
    // the flag when the qualification refuses (`def.inline !== true` is the
    // law every consumer's predicate consults).
    assert.equal(def.inline, undefined, "the twin's Pair(f64, string) refuses the guarded layout");
  });
});

describe("guarded enum qualification: the refusal table", () => {
  // One row per qualification branch: the source spells the family, the
  // expectation names the layout the law chooses. The branches:
  // (a) the 32-bit mask cap (one bit per variant index, heap payloads only),
  // (b) the slot-index law (every heap payload rides the FIRST payload slot),
  // (c) the width-class law (a handle never shares a position with a v128 lane),
  // (d) the nested-guard refusal (a value group whose words reach a guarded
  //     enum boxes; the heap-array path over the same inner stays guarded),
  // (e) the recursive spine (the flat member walk would not terminate),
  // (f) the machinery knob (Option/Result instances and generic instances
  //     stay boxed when the layout would guard).
  const rows: { name: string; source: string; enumName: string; inline: boolean; guarded?: boolean; law: string }[] = [
    {
      name: "33 variants with a heap payload spill the mask — boxed",
      source: `
        enum Big {
          H(string),
          ${Array.from({ length: 32 }, (_, i) => `V${i}(i32)`).join(",\n          ")},
        }
        fn main() -> i32 { 0 }`,
      enumName: "Big",
      inline: false,
      law: "the mask cap: one bit per variant index, 33 > 32",
    },
    {
      name: "32 variants with a heap payload fit the mask — guarded",
      source: `
        enum Fit {
          H(string),
          ${Array.from({ length: 31 }, (_, i) => `V${i}(i32)`).join(",\n          ")},
        }
        fn main() -> i32 { 0 }`,
      enumName: "Fit",
      inline: true,
      guarded: true,
      law: "the mask cap's edge: 32 bits fit",
    },
    {
      name: "40 scalar variants take no cap — plain inline",
      source: `
        enum Plain {
          ${Array.from({ length: 40 }, (_, i) => `V${i}(i32)`).join(",\n          ")},
        }
        fn main() -> i32 { 0 }`,
      enumName: "Plain",
      inline: true,
      guarded: false,
      law: "no heap payloads, no guard, no cap",
    },
    {
      name: "heap payload beyond the first slot — boxed",
      source: `
        enum Second { A(i32, string), B(i64) }
        fn main() -> i32 { 0 }`,
      enumName: "Second",
      inline: false,
      law: "the slot-index law: the guard masks the FIRST payload slot only",
    },
    {
      name: "a v128 lane before the handle — boxed",
      source: `
        enum Vec { A(V128), B(string) }
        fn main() -> i32 { 0 }`,
      enumName: "Vec",
      inline: false,
      law: "the width class: the handle word takes the scalar class, v128 came first",
    },
    {
      name: "the handle before a v128 lane — boxed",
      source: `
        enum Vec2 { A(string), B(V128) }
        fn main() -> i32 { 0 }`,
      enumName: "Vec2",
      inline: false,
      law: "the width class: v128 refuses a position the handle spelled scalar",
    },
    {
      name: "a value-struct payload reaching a guarded enum — boxed",
      source: `
        enum Inner { Str(string), Nil }
        value struct Wrap { i: Inner }
        enum Outer { W(Wrap), Empty }
        fn main() -> i32 { 0 }`,
      enumName: "Outer",
      inline: false,
      law: "the nested-guard refusal: Outer's own slots are pure values, but Wrap's words reach Inner's guarded handle (a HEAP struct payload is one pointer word and would qualify — the value flag is the law's gate)",
    },
    {
      name: "the heap-array path over the same inner stays guarded",
      source: `
        enum Inner { Str(string), Nil }
        enum Holder { Kids(Array[Inner]), None2 }
        fn main() -> i32 { 0 }`,
      enumName: "Holder",
      inline: true,
      guarded: true,
      law: "a heap payload is ONE guarded handle word — the nested refusal never fires",
    },
    {
      name: "Option over a guarded enum keeps the boxed wrapper",
      source: `
        enum Inner { Str(string), Nil }
        fn main() -> i32 { let o: Option[Inner] = None; match o { Some(_) => 1, None => 0 } }`,
      enumName: "Option[Inner]",
      inline: false,
      law: "the machinery knob: Option/Result instances stay boxed when the layout would guard",
    },
    {
      name: "the recursive spine — boxed",
      source: `
        enum List { Nil, Cons(i32, List) }
        fn main() -> i32 { 0 }`,
      enumName: "List",
      inline: false,
      law: "the flat payload walk would not terminate",
    },
    {
      name: "a boxed-enum payload rides slot 0 as the handle — guarded",
      source: `
        enum Boxed { A(i32, string) }
        enum User { B(Boxed), C }
        fn main() -> i32 { 0 }`,
      enumName: "User",
      inline: true,
      guarded: true,
      law: "a heap payload (the boxed enum's pointer) is the guarded handle word",
    },
  ];

  it("every branch answers its named layout", () => {
    const failures: string[] = [];
    for (const row of rows) {
      const def = compiledEnum(row.source, row.enumName);
      const got = def.inline === true;
      if (got !== row.inline) {
        failures.push(`${row.name}: expected inline=${row.inline}, got inline=${got} (${row.law})`);
        continue;
      }
      // The chosen layout rides the def's inline stamp (undefined when
      // boxed — the sweep deletes the flag). The consumer-facing predicate
      // names the GUARDED face; a plain inline row answers it false (no
      // heap payloads, no guard slots).
      assert.equal(def.inline === true, row.inline, `${row.name}: the chosen layout`);
      if (row.guarded !== undefined) {
        assert.equal(
          isGuardedInlineEnum({ kind: "enum", def } as never),
          row.guarded,
          `${row.name}: isGuardedInlineEnum answers the guarded face`,
        );
      }
      if (row.guarded === true) {
        const guards = inlineEnumGuardSlots(def);
        assert.ok(guards.length > 0, `${row.name}: the guarded layout carries guard facts`);
        for (const g of guards) {
          for (let vi = 0; vi < def.variants.length; vi++) {
            const slot = def.variants[vi]!.slots[g.slot];
            const bit = ((g.mask >>> vi) & 1) === 1;
            assert.equal(
              bit,
              slot !== undefined && slot.heap,
              `${row.name}: mask bit ${vi} ${bit ? "set" : "clear"} matches the variant's slot heap flag`,
            );
          }
        }
      }
    }
    assert.deepEqual(failures, [], `the refusal table holds:\n${failures.join("\n")}`);
  });

  it("the fixed-array-of-guarded-enum payload refuses at the type law, before qualification", () => {
    // `[Inner; 3]` as a payload never reaches the qualifier: the anonymous
    // fixed array's element law refuses a heap-handle element type outright
    // (E0219 — the value-struct element words would move without the
    // tag-guarded lifecycle), so the nested-guard branch's fixed-array face
    // is the type law's own voice, pinned here.
    const res = compile(`
      enum Inner { Str(string), Nil }
      enum Outer3 { Triple([Inner; 3]), Empty }
      fn main() -> i32 { 0 }
    `);
    assert.equal(res.ok, false, "the fixed array over a guarded enum refuses");
    assert.ok(
      res.diagnostics.some((d) => d.code === "E0219"),
      `the refusal names E0219, got: ${JSON.stringify(res.diagnostics.map((d) => `[${d.code}] ${d.message}`))}`,
    );
  });
});

describe("guarded enum qualification: the slot-less unit variant beside the handle", () => {
  it("End takes no mask bit; Node's string guards; the group-array facts follow", () => {
    const def = compiledEnum(
      `
      enum T { End, Node(string) }
      fn main() -> i32 { 0 }`,
      "T",
    );
    assert.equal(def.inline, true, "the pair qualifies: one heap payload, first slot");
    const guards = inlineEnumGuardSlots(def);
    assert.equal(guards.length, 1);
    assert.equal(guards[0]!.mask, 0b10, "one bit, variant 1 (Node): End carries no slot and no bit");
    assert.equal(guards[0]!.wide, false, "no wide scalar beside the handle: the slot spells i32");
    assert.equal(guards[0]!.offset, 4, "the handle word sits right after the tag");
  });

  it("End and Node mint, copy, overwrite and die under the guard — value-exact, leak-free", async () => {
    // The copy law: every guarded group copy guards the handle word on the
    // variant tag — a Node dups its string, an End copies raw bits with no
    // RC traffic. The death law: the release zeroes the word, so a later
    // variant's scalar write never meets a stale pointer. The sequence
    // below rides both laws through locals, params, returns, array
    // elements and overwrites.
    const { value } = await runMain(`
      enum T { End, Node(string) }
      fn describe(t: T) -> i64 {
        match t {
          T.End => -1,
          T.Node(s) => s.len() as i64,
        }
      }
      fn echo(t: T) -> T { t }
      fn main() -> i64 {
        let mut acc = 0i64;
        // mint both, copy through a call (the ABI's group ride)
        let a = T.Node("abcd");
        let b = T.End;
        acc += describe(a) * 10;      // 40
        acc += describe(b);           // -1
        // re-bind the same local: End's raw bits land where Node's handle
        // lived (the zeroing law keeps the stale pointer invisible)
        let mut x = a;
        x = T.End;
        acc += describe(x) + 2;       // 1
        x = echo(T.Node("xy"));
        acc += describe(x);           // 2
        // array elements: guarded group array, set-body release + overwrite
        let mut arr: Array[T] = Array.new();
        arr.push(T.End);
        arr.push(T.Node("hello"));
        arr[0] = T.Node("zz");        // releases nothing (End), mints a handle
        arr[1] = T.End;               // releases "hello" under the guard
        for v in arr { acc += describe(v) + 10; }  // (2+10) + (-1+10)
        acc
      }
    `);
    // 40 - 1 + 1 + 2 + (2+10) + (-1+10) = 63: describe(End) answers -1, so
    // the loop's second element adds 9, not 10.
    assert.equal(value, 40n - 1n + 1n + 2n + 12n + 9n);
  });
});
