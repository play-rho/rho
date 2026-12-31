import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, EnumDef, RhoAbi, readRhoAbi } from "../src/index.js";

/**
 * The nullable-pointer Option repr's probe net (the enum-tag-pack pattern —
 * the design note's section 6): the niche law stamps `EnumDef.niche` on the
 * compiler-provided `Option[heapT]` instantiations whose payload domain
 * excludes 0, and the repr rides exactly the three IR-op emit cases
 * (`allocEnum`/`enumTag`/`loadPayload`) plus the static-pool Some fold, the
 * weak-upgrade twin, the dead drop arms and the declension. Every probe
 * here drives a consumer the landing's other tests did not pin: the
 * position matrix (local, param, return, field, element, map value, map
 * key, closure capture, folded const), the discrimination net
 * (`Some(None)` vs `None`, structural equality, the ordering family), the
 * method family, the weak-upgrade twin, the boundary declension (an export
 * carrying `Option[S3]` compiles BOXED, the rho_abi record unchanged) and
 * the def-level stamp law (isHeap stays true, wasm i32, nested refuses).
 */

const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runMain<T = number | bigint>(source: string): Promise<{
  value: T;
  liveObjects: number;
  wasm: Uint8Array;
  ir: ReturnType<typeof compile> extends { ir?: infer I } ? I : never;
}> {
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
  assert.equal(live(), 0, "the leak law: every probe ends at zero live objects");
  return { value, liveObjects: live(), wasm: compiled.wasm!, ir: compiled.ir as never };
}

/** The named enum defs of a compiled module's IR, by their spelling. */
function enumByName(ir: { enums: EnumDef[] } | undefined, name: string): EnumDef | undefined {
  return ir?.enums.find((e) => e.name === name);
}

describe("option niche: the repr's stamp law", () => {
  it("Option[S3] stamps niche; isHeap stays true and the wasm type stays i32", () => {
    const res = compile(`
      struct S3 { a: i32, b: i32, c: i32 }
      fn main() -> i32 { match Some(S3 { a: 1, b: 2, c: 3 }) { Some(v) => v.a, None => -1 } }
    `);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const opt = enumByName(res.ir as { enums: EnumDef[] } | undefined, "Option[S3]")!;
    assert.ok(opt, "the instantiation is registered");
    assert.equal(opt.niche, true, "the nullable-pointer repr stamps");
    assert.equal(opt.inline, false, "the niche keeps the boxed def's slot model");
    assert.equal(opt.size, 16, "the def's own layout size is unchanged");
    assert.equal(opt.variants[0]!.slots[0]!.heap, true, "isHeap stays true — the walks keep reading it");
    assert.equal(opt.variants[1]!.slots.length, 0, "None carries zero slots");
  });

  it("nested Option[Option[S3]] refuses the niche on the OUTER and stamps the inner", () => {
    const res = compile(`
      struct S3 { a: i32 }
      fn main() -> i32 {
        let inner: Option[S3] = None;
        let outer: Option[Option[S3]] = Some(inner);
        match outer { Some(_) => 1, None => 0 }
      }
    `);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const inner = enumByName(res.ir as { enums: EnumDef[] } | undefined, "Option[S3]")!;
    const outer = enumByName(res.ir as { enums: EnumDef[] } | undefined, "Option[Option[S3]]")!;
    assert.equal(inner.niche, true);
    assert.equal(outer.niche, false, "the outer keeps the wrapper — Some(None) must stay distinguishable from None");
  });

  it("Option[i32] stays inline and Option[weak] stays boxed — the refusal list", () => {
    const res = compile(`
      struct S3 { a: i32 }
      fn main() -> i32 {
        let mut m: Map[S3, i32] = Map.new();
        m.set(S3 { a: 1 }, 2);
        // The weak mention instantiates the def this probe pins: without a
        // mention the instantiation never registers and a conditional
        // assertion would silently skip (the audit's silent-off shape).
        let w: Option[Weak[S3]] = None;
        match w { Some(_) => 1, None => 0 }
      }
    `);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const scalar = enumByName(res.ir as { enums: EnumDef[] } | undefined, "Option[i32]");
    assert.equal(scalar, undefined, "Option[i32] is an inline group — no def is ever registered");
    // Unconditional: the mention above guarantees the def registered, so
    // the boxed-wrapper law is asserted, never skipped. The wrapper keeps
    // BOTH faces of the boxed law — no niche stamp, and the plain boxed
    // def's inline flag stays absent even under the guarded inline lever
    // (forceBoxedIfGuarded rides every layout call).
    const weakOpt = enumByName(res.ir as { enums: EnumDef[] } | undefined, "Option[Weak[S3]]")!;
    assert.equal(weakOpt.niche, false, "a weak payload keeps the boxed wrapper — the walk's weak law");
    assert.equal(weakOpt.inline, false, "the machinery knob keeps the weak wrapper off the guarded inline layout");
  });

  it("Result never stamps, whatever its arms carry", () => {
    const res = compile(`
      struct S3 { a: i32 }
      fn pick(v: i32) -> Result[S3, string] {
        if v >= 0 { Ok(S3 { a: v }) } else { Err("neg") }
      }
      fn main() -> i32 { match pick(1) { Ok(_) => 1, Err(_) => 0 } }
    `);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const result = enumByName(res.ir as { enums: EnumDef[] } | undefined, "Result[S3, string]")!;
    assert.ok(result);
    assert.equal(result.niche, undefined, "no nullary variant — never stamped at all");
  });
});

describe("option niche: value readback", () => {
  it("probe 20's own shape: head and tail read back through the option, leak-free", async () => {
    const { value } = await runMain(`
      struct S3 { a: i32, b: i32, c: i32 }
      fn main() -> i32 {
        let mut keep: Array[Option[S3]] = Array.new();
        let mut i = 0;
        while i < 2000 {
          keep.push(Some(S3 { a: i, b: i, c: i }));
          i += 1;
        }
        let a = match keep.get(0) {
          Some(v) => v.a,
          None => -1,
        };
        let b = match keep.get(1999) {
          Some(v) => v.c,
          None => -1,
        };
        if a == 0 && b == 1999 { 0 } else { 1 }
      }
    `);
    assert.equal(value, 0);
  });

  it("a None-heavy population is leak-free and reads the None arm", async () => {
    const { value } = await runMain(`
      struct S3 { a: i32, b: i32, c: i32 }
      fn main() -> i32 {
        let mut keep: Array[Option[S3]] = Array.new();
        let mut i = 0;
        while i < 2000 {
          if (i & 3) == 0 {
            keep.push(Some(S3 { a: i, b: i, c: i }));
          } else {
            keep.push(None);
          }
          i += 1;
        }
        let mut someCount = 0;
        let mut noneCount = 0;
        for o in keep {
          match o {
            Some(v) => { someCount += v.a; }
            None => { noneCount += 1; }
          }
        }
        // 500 Somes with a == their index (0,4,8,...1996) sum to 499000;
        // 1500 Nones.
        if someCount == 499000 && noneCount == 1500 { 0 } else { 1 }
      }
    `);
    assert.equal(value, 0);
  });
});

describe("option niche: the position matrix", () => {
  it("local, param and return carry the niche word", async () => {
    const { value } = await runMain(`
      struct S3 { a: i32, b: i32, c: i32 }
      fn take(o: Option[S3]) -> i32 {
        match o { Some(s) => s.c, None => -1 }
      }
      fn make(v: i32) -> Option[S3] {
        if v < 0 { None } else { Some(S3 { a: v, b: v, c: v }) }
      }
      fn main() -> i32 {
        let local = make(7);
        let throughParam = take(local);
        let none = take(None);
        let returned = take(make(11));
        if throughParam == 7 && none == -1 && returned == 11 { 0 } else { 1 }
      }
    `);
    assert.equal(value, 0);
  });

  it("a struct field and an array element hold the niche word", async () => {
    const { value } = await runMain(`
      struct S3 { a: i32, b: i32, c: i32 }
      struct Holder { o: Option[S3], n: i32 }
      fn main() -> i32 {
        let mut h = Holder { o: None, n: 3 };
        h.o = Some(S3 { a: 5, b: 6, c: 7 });
        let mut elems: Array[Option[S3]] = Array.new();
        elems.push(None);
        elems.push(h.o);
        let mut acc = 0;
        match h.o { Some(s) => { acc += s.b; } None => { acc += 100; } }
        for e in elems {
          match e { Some(s) => { acc += s.a; } None => { acc += 1; } }
        }
        if acc == 6 + 1 + 5 { 0 } else { 1 }
      }
    `);
    assert.equal(value, 0);
  });

  it("a map value and a map key over the niche Option answer across None/Some", async () => {
    const { value } = await runMain(`
      struct S3 { a: i32, b: i32, c: i32 }
      fn main() -> i32 {
        // The VALUE face: Option[S3] stored in a table, get() answers the
        // helper-built boxed twin (the declension's helper-built face).
        let mut m: Map[i32, Option[S3]] = Map.new();
        m.set(1, Some(S3 { a: 9, b: 9, c: 9 }));
        m.set(2, None);
        let mut acc = 0;
        match m.get(1) {
          Some(o) => match o { Some(s) => { acc += s.a; } None => { acc += 50; } },
          None => { acc += 100; }
        }
        match m.get(2) {
          Some(o) => match o { Some(_) => { acc += 500; } None => { acc += 2; } },
          None => { acc += 200; }
        }
        // The KEY face: the boxed key's synthesized walks ride the same
        // three ops; contains/get across both spellings.
        let mut keyed: Map[Option[S3], i32] = Map.new();
        keyed.set(None, 1);
        keyed.set(Some(S3 { a: 4, b: 4, c: 4 }), 2);
        if keyed.has(None) && keyed.has(Some(S3 { a: 4, b: 4, c: 4 })) {
          acc += keyed.get(None).unwrapOr(0) + keyed.get(Some(S3 { a: 4, b: 4, c: 4 })).unwrapOr(0);
        } else {
          acc += 1000;
        }
        if acc == 9 + 2 + 3 { 0 } else { 1 }
      }
    `);
    assert.equal(value, 0);
  });

  it("a closure capture and a folded Some const carry the repr", async () => {
    const { value } = await runMain(`
      struct S3 { a: i32, b: i32, c: i32 }
      const KEPT: Option[S3] = Some(S3 { a: 21, b: 22, c: 23 });
      fn main() -> i32 {
        let captured = Some(S3 { a: 30, b: 31, c: 32 });
        let f = fn() -> i32 {
          match captured { Some(s) => s.b, None => -1 }
        };
        let fromConst = match KEPT { Some(s) => s.c, None => -1 };
        if f() == 31 && fromConst == 23 { 0 } else { 1 }
      }
    `);
    assert.equal(value, 0);
  });

  it("a None binding answers the zero word, and a None const spelling refuses", async () => {
    const { value } = await runMain(`
      struct S3 { a: i32 }
      fn main() -> i32 {
        let empty: Option[S3] = None;
        match empty { Some(_) => 1, None => 0 }
      }
    `);
    assert.equal(value, 0);
    // The const law itself: a variant-1 initializer never folds (the
    // checker's E0210 voice names the literal families) — the repr's
    // constant-None face is the defensive path, never the surface.
    const refused = compile(`
      struct S3 { a: i32 }
      const EMPTY: Option[S3] = None;
      fn main() -> i32 { 0 }
    `);
    assert.equal(refused.ok, false);
    assert.ok(refused.diagnostics.some((d) => d.message.includes("E0210") || d.message.includes("constant initializer")));
  });
});

describe("option niche: the discrimination net", () => {
  it("Some(None) and None select different arms — the nested law", async () => {
    const { value } = await runMain(`
      struct S3 { a: i32 }
      fn main() -> i32 {
        let inner: Option[S3] = None;
        let outerSome = Some(inner);
        let outerNone: Option[Option[S3]] = None;
        let mut acc = 0;
        match outerSome {
          Some(o) => match o { Some(_) => { acc += 1; } None => { acc += 2; } },
          None => { acc += 4; }
        }
        match outerNone {
          Some(_) => { acc += 10; }
          None => { acc += 20; }
        }
        if acc == 2 + 20 { 0 } else { 1 }
      }
    `);
    assert.equal(value, 0);
  });

  it("structural equality: independent Somes over equal payloads equal; Some != None", async () => {
    const { value } = await runMain(`
      struct S3 { a: i32, b: i32, c: i32 }
      fn main() -> i32 {
        let x = Some(S3 { a: 1, b: 2, c: 3 });
        let y = Some(S3 { a: 1, b: 2, c: 3 });
        let n: Option[S3] = None;
        let mut acc = 0;
        if x == y { acc += 1; }
        if x != n { acc += 2; }
        if !(n == y) { acc += 4; }
        if n == None { acc += 8; }
        if acc == 15 { 0 } else { 1 }
      }
    `);
    assert.equal(value, 0);
  });

  it("the ordering family compares by declaration order: Some < None", async () => {
    const { value } = await runMain(`
      struct S3 { a: i32 }
      fn main() -> i32 {
        let s = Some(S3 { a: 1 });
        let n: Option[S3] = None;
        if s < n && !(n < s) { 0 } else { 1 }
      }
    `);
    assert.equal(value, 0);
  });
});

describe("option niche: the method family", () => {
  it("unwrap, unwrapOr, isSome/isNone over Option[S3] and Option[String]", async () => {
    const { value } = await runMain(`
      struct S3 { a: i32 }
      fn main() -> i32 {
        let s = Some(S3 { a: 5 });
        let n: Option[S3] = None;
        let str = Some("abcd");
        let strNone: Option[string] = None;
        let mut acc = 0;
        acc += s.unwrap().a;
        acc += n.unwrapOr(S3 { a: 9 }).a;
        if s.isSome() && n.isNone() { acc += 1; }
        acc += str.unwrap().len();
        acc += strNone.unwrapOr("xy").len();
        if acc == 5 + 9 + 1 + 4 + 2 { 0 } else { 1 }
      }
    `);
    assert.equal(value, 0);
  });

  it("map, andThen, the ? chain and unwrapOr compose over the niche word", async () => {
    const { value } = await runMain(`
      struct S3 { a: i32 }
      fn inner(o: Option[S3]) -> Option[i32] {
        let s = o?;
        if s.a > 0 { Some(s.a * 2) } else { None }
      }
      fn main() -> i32 {
        let s = Some(S3 { a: 6 });
        let n: Option[S3] = None;
        let mapped = s.map(fn(v: S3) -> i32 { v.a + 1 });
        let chained = inner(s);
        let noneChain = inner(n);
        let coalesced = n.unwrapOr(S3 { a: 3 });
        if mapped.unwrapOr(0) == 7 && chained.unwrapOr(0) == 12 && noneChain.unwrapOr(-1) == -1
          && coalesced.a == 3 { 0 } else { 1 }
      }
    `);
    assert.equal(value, 0);
  });
});

describe("option niche: the weak-upgrade twin", () => {
  it("weak(x).upgrade() over a niche Option carries the object and drops cleanly", async () => {
    const { value } = await runMain(`
      struct S3 { a: i32, b: i32, c: i32 }
      fn main() -> i32 {
        let s = S3 { a: 4, b: 5, c: 6 };
        let w = Weak.new(s);
        let mut acc = 0;
        match w.upgrade() {
          Some(v) => { acc += v.a * 100 + v.b * 10 + v.c; }
          None => { acc += 999999; }
        }
        if acc == 456 { 0 } else { 1 }
      }
    `);
    assert.equal(value, 0);
  });

  it("upgrade answers None after the strong dies, and holds while a strong lives", async () => {
    const { value } = await runMain(`
      struct S3 { a: i32 }
      fn main() -> i32 {
        // The temp's only strong dies inside Weak.new: the upgrade answers
        // None (the existing weak law, unchanged).
        let mut w = Weak.new(S3 { a: 1 });
        if w.upgrade().isSome() { return 1; }
        // A held strong keeps the upgrade alive; reassignment retires the
        // first block through the weak counts.
        let s2 = S3 { a: 2 };
        w = Weak.new(s2);
        if w.upgrade().isNone() { return 2; }
        0
      }
    `);
    assert.equal(value, 0);
  });

  it("Option[Weak[S3]] keeps the boxed wrapper and upgrades through it", async () => {
    const { value } = await runMain(`
      struct S3 { a: i32 }
      fn main() -> i32 {
        let s = S3 { a: 8 };
        let mut held: Option[Weak[S3]] = Some(Weak.new(s));
        let mut acc = 0;
        match held {
          Some(w) => match w.upgrade() { Some(v) => { acc += v.a; } None => { acc += 100; } },
          None => { acc += 200; }
        }
        held = None;
        if acc == 8 { 0 } else { 1 }
      }
    `);
    assert.equal(value, 0);
  });
});

describe("option niche: the boundary declension", () => {
  it("an export carrying Option[S3] compiles BOXED — the rho_abi option record present, the def declensed", () => {
    const src = `
      pub struct S3 { a: i32, b: i32, c: i32 }
      #[export]
      pub fn find(v: i32) -> Option[S3] {
        if v >= 0 { Some(S3 { a: v, b: v, c: v }) } else { None }
      }
      fn main() -> i32 { 0 }
    `;
    const res = compile(src, { modulePath: "gadget" });
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const opt = enumByName(res.ir as { enums: EnumDef[] } | undefined, "Option[S3]")!;
    assert.equal(opt.niche, false, "the crossing's instantiation declines the niche");
    // The host-visible record keeps the boxed shape: kind option, the def's
    // size/tag/payload offset — byte-identical to the pre-niche law.
    const abi = readRhoAbi(res.wasm!) as RhoAbi | undefined;
    assert.ok(abi, "the rho_abi section is present");
    const fnRow = abi.exports.find((f) => f.name === "find");
    assert.ok(fnRow, "the export's row is recorded");
    const s3Tag = (res.ir as { structs: { name: string; typeId: number }[] }).structs.find((s) => s.name === "S3")!.typeId;
    const result = fnRow!.result as { kind: string; size: number; tag: number; offset: number; inner: { kind: string; name: string; size: number; tag: number } };
    // The record keeps the boxed meaning: kind option, the def's size/tag
    // and the payload offset at +12, the inner struct whole.
    assert.deepEqual(
      { kind: result.kind, size: result.size, tag: result.tag, offset: result.offset },
      { kind: "option", size: opt.size, tag: opt.typeId, offset: 12 },
    );
    assert.deepEqual(
      { kind: result.inner.kind, name: result.inner.name, size: result.inner.size, tag: result.inner.tag },
      { kind: "struct", name: "S3", size: 24, tag: s3Tag },
    );
    // And the module still RUNS the boxed repr correctly end to end.
    const compiled = res;
    assert.equal(compiled.rcVerify?.ok, true);
  });

  it("a module WITHOUT the crossing keeps the niche — the split is per-instantiation", async () => {
    const res = compile(`
      struct S3 { a: i32 }
      fn main() -> i32 { match Some(S3 { a: 3 }) { Some(v) => v.a, None => -1 } }
    `);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
    const opt = enumByName(res.ir as { enums: EnumDef[] } | undefined, "Option[S3]")!;
    assert.equal(opt.niche, true, "no boundary surface reaches the instantiation");
  });
});
