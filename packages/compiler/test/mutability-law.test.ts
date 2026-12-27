import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, format, instantiateRho } from "../src/index.js";

/**
 * The one mutability law's pins: mutability is a property of the binding,
 * and every write through a binding — a builtin mutator (`push`, `pop`,
 * `set`, `setUnchecked`, `insert`, `removeAt`, `clear`, `truncate`, `add`,
 * `remove`, the SIMD `store*` windows, `Slice.setUnchecked`), an index
 * write (`a[i] = v` over Array, Bytes, a fixed array or a slice), or a
 * `mut self` call — requires the root binding to be mutable. Readers (`get`,
 * `len`, `keys`, `values`, `has`, snapshots, `for (k, v) in m`) stay free on
 * `let`. A parameter is a binding like any other (`mut xs: Array[T]`), and
 * so is a `for` element binding (`for mut x in xs`). The law crosses the
 * closure boundary too: a write through a CAPTURED binding needs the single
 * boxed cell only a `let mut` declaration creates, and a capture of a
 * borrowing view is refused outright — both pinned below in the refusal's
 * own exact voice.
 */

function errorsOf(source: string): { code: string; message: string }[] {
  return check(source)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}

/**
 * Assert the ONLY error carries `text` exactly, with `code`, and its span
 * covers the first occurrence of `spanText` (trimmed to `spanLength` bytes
 * when the refusal points at the written name inside a longer statement).
 */
function expectRefusalSpan(
  source: string,
  code: string,
  text: string,
  spanText: string,
  spanLength?: number,
): void {
  const diags = check(source).diagnostics.filter((d) => d.severity === "error");
  assert.ok(
    diags.length === 1 && diags[0]!.code === code && diags[0]!.message === text,
    `expected exactly one ${code} '${text}', got: ${JSON.stringify(diags)}`,
  );
  const at = source.indexOf(spanText);
  assert.ok(at >= 0, `the fixture must contain '${spanText}'`);
  assert.equal(diags[0]!.start, at, `wrong span start for '${text}'`);
  assert.equal(diags[0]!.end, at + (spanLength ?? spanText.length), `wrong span end for '${text}'`);
}

/** Assert the ONLY error is an E0216 whose message is exactly `text`. */
function expectE0218(source: string, text: string): void {
  const errs = errorsOf(source);
  assert.ok(
    errs.length === 1 && errs[0]!.code === "E0216" && errs[0]!.message === text,
    `expected exactly one E0216 '${text}', got: ${JSON.stringify(errs)}`,
  );
}

/**
 * Assert the ONLY error carries `text` and its span covers exactly the `let`
 * binding's name in its declaration. The immutable-`let` refusal's fix
 * ("change its declaration to 'let mut x'") lives at the declaration, so the
 * diagnostic points there, not at the write that tripped it.
 */
function expectRefusalAtDeclaration(source: string, code: string, text: string, name: string): void {
  const diags = check(source).diagnostics.filter((d) => d.severity === "error");
  const decl = source.indexOf(`let ${name}`);
  assert.ok(decl >= 0, `the fixture must declare 'let ${name}'`);
  const at = decl + "let ".length;
  assert.ok(
    diags.length === 1 &&
      diags[0]!.code === code &&
      diags[0]!.message === text &&
      diags[0]!.start === at &&
      diags[0]!.end === at + name.length,
    `expected exactly one ${code} '${text}' spanning the declaration name '${name}' at ${at}, got: ${JSON.stringify(diags)}`,
  );
}

/** Assert the ONLY error is one of `code` whose message is exactly `text`. */
function expectSingleError(source: string, code: string, text: string): void {
  const errs = errorsOf(source);
  assert.ok(
    errs.length === 1 && errs[0]!.code === code && errs[0]!.message === text,
    `expected exactly one ${code} '${text}', got: ${JSON.stringify(errs)}`,
  );
}

/** Compile (type-check) cleanly or fail with every diagnostic printed. */
function expectCompiles(source: string): void {
  const res = check(source);
  assert.equal(
    res.ok,
    true,
    `expected a clean check, got:\n${res.diagnostics.map((d) => `${d.code} ${d.message}`).join("\n")}`,
  );
}

/** Compile, run main, return its value and the leak count. */
async function run(source: string): Promise<{ ret: unknown; liveObjects: number }> {
  const compiled = compile(source);
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  const instance = await instantiateRho(compiled.wasm.slice(), () => undefined);
  const ret = (instance.exports.main as () => unknown)();
  const live = instance.exports["__rho_live_objects"] as () => number;
  return { ret, liveObjects: live() };
}

describe("one mutability law: builtin mutators refuse a `let` root", () => {
  const pushCase = "fn main() -> i32 { let xs = Array.new[i32](); xs.push(1); 0 }";
  it("Array.push on a let binding is E0216 with the method named", () => {
    expectE0218(
      pushCase,
      "receiver of a mut call must be a mutable place: 'xs' is immutable, and 'push' writes through the caller's object — change its declaration to 'let mut xs'",
    );
  });
  it("the same call on a let mut binding compiles and runs", async () => {
    const r = await run("fn main() -> i32 { let mut xs = Array.new[i32](); xs.push(41); xs.push(1); xs.len() }");
    assert.equal(r.ret, 2);
    assert.equal(r.liveObjects, 0);
  });

  it("Array mutators: pop, set, setUnchecked, insert, removeAt, clear, truncate refuse let", () => {
    const mutators: [string, string][] = [
      ["pop", "xs.pop()"],
      ["set", "xs.set(0, 1)"],
      ["setUnchecked", "xs.setUnchecked(0, 1)"],
      ["insert", "xs.insert(0, 1)"],
      ["removeAt", "xs.removeAt(0)"],
      ["clear", "xs.clear()"],
      ["truncate", "xs.truncate(0)"],
    ];
    for (const [name, call] of mutators) {
      const src = `fn main() -> i32 { let xs = [0]; ${call}; 0 }`;
      expectE0218(
        src,
        `receiver of a mut call must be a mutable place: 'xs' is immutable, and '${name}' writes through the caller's object — change its declaration to 'let mut xs'`,
      );
    }
  });

  it("the SIMD window stores refuse a let Array and a let Bytes", () => {
    expectE0218(
      "fn main() -> i32 { let xs = [0.0, 0.0, 0.0, 0.0]; xs.storeF32x4(0, (0.0f32).f32x4Splat().asF32x4()); 0 }",
      "receiver of a mut call must be a mutable place: 'xs' is immutable, and 'storeF32x4' writes through the caller's object — change its declaration to 'let mut xs'",
    );
    expectE0218(
      "fn main() -> i32 { let b = Bytes.new(16); b.storeI32x4(0, (0).i32x4Splat().asI32x4()); 0 }",
      "receiver of a mut call must be a mutable place: 'b' is immutable, and 'storeI32x4' writes through the caller's object — change its declaration to 'let mut b'",
    );
  });

  it("Bytes mutators: push, set, setUnchecked refuse let; let mut compiles", () => {
    for (const [name, call] of [["push", "b.push(1)"], ["set", "b.set(0, 1)"], ["setUnchecked", "b.setUnchecked(0, 1)"]] as const) {
      expectE0218(
        `fn main() -> i32 { let b = Bytes.new(4); ${call}; 0 }`,
        `receiver of a mut call must be a mutable place: 'b' is immutable, and '${name}' writes through the caller's object — change its declaration to 'let mut b'`,
      );
    }
    expectCompiles("fn main() -> i32 { let mut b = Bytes.new(4); b.push(1); b.set(0, 1); 0 }");
  });

  it("Map mutators: set and remove refuse let; readers stay free", () => {
    expectE0218(
      "fn main() -> i32 { let m = Map.new[i32, i32](); m.set(1, 2); 0 }",
      "receiver of a mut call must be a mutable place: 'm' is immutable, and 'set' writes through the caller's object — change its declaration to 'let mut m'",
    );
    expectE0218(
      "fn main() -> i32 { let m = Map.new[i32, i32](); m.remove(1); 0 }",
      "receiver of a mut call must be a mutable place: 'm' is immutable, and 'remove' writes through the caller's object — change its declaration to 'let mut m'",
    );
    expectCompiles("fn main() -> i32 { let mut m = Map.new[i32, i32](); m.set(1, 2); m.remove(1); 0 }");
  });

  it("Set mutators: add and remove refuse let; let mut compiles", () => {
    expectE0218(
      "fn main() -> i32 { let s = Set.new[i32](); s.add(1); 0 }",
      "receiver of a mut call must be a mutable place: 's' is immutable, and 'add' writes through the caller's object — change its declaration to 'let mut s'",
    );
    expectE0218(
      "fn main() -> i32 { let s = Set.new[i32](); s.remove(1); 0 }",
      "receiver of a mut call must be a mutable place: 's' is immutable, and 'remove' writes through the caller's object — change its declaration to 'let mut s'",
    );
    expectCompiles("fn main() -> i32 { let mut s = Set.new[i32](); s.add(1); s.remove(1); 0 }");
  });

  it("Slice.setUnchecked refuses a let slice root; a mut root compiles", () => {
    expectE0218(
      "fn first(xs: Array[i32]) -> i32 { let s = xs[0..1]; s.setUnchecked(0, 5); return s.getUnchecked(0); }\nfn main() -> i32 { first([0]) }",
      "receiver of a mut call must be a mutable place: 's' is immutable, and 'setUnchecked' writes through the caller's object — change its declaration to 'let mut s'",
    );
    expectCompiles(
      "fn bump(xs: Array[i32]) -> i32 { let mut s = xs[0..1]; s.setUnchecked(0, 5); return s.getUnchecked(0); }\nfn main() -> i32 { bump([0]) }",
    );
  });

  it("a field-chain receiver takes the root binding's mutability", () => {
    expectE0218(
      "struct Holder { xs: Array[i32] }\nfn main() -> i32 { let h = Holder { xs: Array.new() }; h.xs.push(1); 0 }",
      "receiver of a mut call must be a mutable place: 'h' is immutable, and 'push' writes through the caller's object — change its declaration to 'let mut h'",
    );
    expectCompiles(
      "struct Holder { xs: Array[i32] }\nfn main() -> i32 { let mut h = Holder { xs: Array.new() }; h.xs.push(1); 0 }",
    );
  });

  it("an index-step receiver takes the root binding's mutability", () => {
    expectE0218(
      "fn main() -> i32 { let grid: Array[Array[i32]] = Array.new(); grid[0].push(7); 0 }",
      "receiver of a mut call must be a mutable place: 'grid' is immutable, and 'push' writes through the caller's object — change its declaration to 'let mut grid'",
    );
    expectCompiles(
      "fn main() -> i32 { let mut grid: Array[Array[i32]] = Array.new(); grid.push([0]); grid[0].push(7); grid.len() }",
    );
  });

  it("a fresh temporary receiver refuses as the lost-write carrier", () => {
    expectE0218(
      "fn main() -> i32 { Array.new[i32]().push(1); 0 }",
      "receiver of a mut call must be a mutable place: the receiver is a fresh value whose only reference dies at the end of the statement, so 'push' would write into a value nobody observes — bind it first: 'let mut c = <receiver>; c.push(...);'",
    );
  });
});

describe("one mutability law: the immutable-let refusal points at the declaration", () => {
  it("a mutator call's E0216 spans the binding's declaration, not the call", () => {
    expectRefusalAtDeclaration(
      "fn main() -> i32 { let xs = Array.new[i32](); xs.push(1); 0 }",
      "E0216",
      "receiver of a mut call must be a mutable place: 'xs' is immutable, and 'push' writes through the caller's object — change its declaration to 'let mut xs'",
      "xs",
    );
  });

  it("a mut-self call's E0216 spans the binding's declaration, not the call", () => {
    expectRefusalAtDeclaration(
      "struct C { n: i32 }\nimpl C { fn bump(mut self) { self.n = self.n + 1; } }\nfn main() -> i32 { let c = C { n: 0 }; c.bump(); 0 }",
      "E0216",
      "receiver of a mut call must be a mutable place: 'c' is immutable, and the method writes through the caller's object — change its declaration to 'let mut c'",
      "c",
    );
  });

  it("a whole-binding assignment's refusal spans the declaration, not the assignment", () => {
    expectRefusalAtDeclaration(
      "fn main() -> i32 { let n = 0; n = 1; 0 }",
      "E0207",
      "cannot assign to immutable variable 'n'; change its declaration to 'let mut n'",
      "n",
    );
  });

  it("an index write's E0216 spans the declaration, not the write", () => {
    expectRefusalAtDeclaration(
      "fn main() -> i32 { let xs = [0]; xs[0] = 5; 0 }",
      "E0216",
      "receiver of an index write must be a mutable place: 'xs' is immutable, and an index write ('xs[i] = v') writes through the caller's object — change its declaration to 'let mut xs'",
      "xs",
    );
  });

  it("a field write's refusal spans the declaration, not the write", () => {
    expectRefusalAtDeclaration(
      "struct P { x: i32 }\nfn main() -> i32 { let p = P { x: 0 }; p.x = 5; 0 }",
      "E0207",
      "cannot assign to field of immutable variable 'p'; change its declaration to 'let mut p'",
      "p",
    );
  });

  it("the non-declaration carriers keep the call site: a temporary's refusal points at the mutator", () => {
    const source = "fn main() -> i32 { Array.new[i32]().push(1); 0 }";
    const res = check(source);
    const diags = res.diagnostics.filter((d) => d.severity === "error");
    const push = source.indexOf("push");
    assert.ok(
      diags.length === 1 &&
        diags[0]!.code === "E0216" &&
        diags[0]!.start === push &&
        diags[0]!.end === push + "push".length,
      `expected the temporary carrier's refusal at the mutator's own span, got: ${JSON.stringify(diags)}`,
    );
  });
});

describe("one mutability law: index writes refuse a `let` root", () => {
  it("an Array element write on let is E0216; on let mut it compiles", () => {
    expectE0218(
      "fn main() -> i32 { let xs = [0]; xs[0] = 5; 0 }",
      "receiver of an index write must be a mutable place: 'xs' is immutable, and an index write ('xs[i] = v') writes through the caller's object — change its declaration to 'let mut xs'",
    );
    expectCompiles("fn main() -> i32 { let mut xs = [0]; xs[0] = 5; xs.len() }");
  });

  it("a Bytes element write and its compound form refuse let", () => {
    expectE0218(
      "fn main() -> i32 { let b = Bytes.new(4); b[0] = 5; 0 }",
      "receiver of an index write must be a mutable place: 'b' is immutable, and an index write ('b[i] = v') writes through the caller's object — change its declaration to 'let mut b'",
    );
    expectE0218(
      "fn main() -> i32 { let b = Bytes.new(4); b[0] += 1; 0 }",
      "receiver of an index write must be a mutable place: 'b' is immutable, and an index write ('b[i] = v') writes through the caller's object — change its declaration to 'let mut b'",
    );
    expectCompiles("fn main() -> i32 { let mut b = Bytes.new(4); b[0] = 5; b[0] += 1; b.len() }");
  });

  it("a fixed-array element write joins the law", () => {
    expectE0218(
      "fn main() -> i32 { let fa = [1, 2]; fa[0] = 5; 0 }",
      "receiver of an index write must be a mutable place: 'fa' is immutable, and an index write ('fa[i] = v') writes through the caller's object — change its declaration to 'let mut fa'",
    );
    expectCompiles("fn main() -> i32 { let mut fa = [1, 2]; fa[0] = 5; fa[0] }");
  });

  it("a slice element write refuses let and compiles on let mut", () => {
    expectE0218(
      "fn bump(xs: Array[i32]) -> i32 { let s = xs[0..1]; s[0] = 5; return s.getUnchecked(0); }\nfn main() -> i32 { bump([0]) }",
      "receiver of an index write must be a mutable place: 's' is immutable, and an index write ('s[i] = v') writes through the caller's object — change its declaration to 'let mut s'",
    );
    expectCompiles(
      "fn bump(xs: Array[i32]) -> i32 { let mut s = xs[0..1]; s[0] = 5; return s.getUnchecked(0); }\nfn main() -> i32 { bump([0]) }",
    );
  });

  it("a field-chain index write takes the root binding's mutability", () => {
    expectE0218(
      "struct M { data: Array[i32] }\nfn main() -> i32 { let m = M { data: [0] }; m.data[0] = 5; 0 }",
      "receiver of an index write must be a mutable place: 'm' is immutable, and an index write ('m[i] = v') writes through the caller's object — change its declaration to 'let mut m'",
    );
  });
});

describe("one mutability law: readers stay free on `let`", () => {
  it("get, len, has, keys, values, getOr, contains, indexOf, first, last compile on let", () => {
    expectCompiles(
      "fn main() -> i32 {\n" +
        "  let xs = [0, 0];\n" +
        "  let m: Map[i32, i32] = Map.new();\n" +
        "  let s: Set[i32] = Set.new();\n" +
        "  let a = xs.get(0) + xs.len() + m.get(1).unwrapOr(0) + m.keys().len() + m.values().len();\n" +
        "  let b = xs.indexOf(0) + xs.first().unwrapOr(0) + xs.last().unwrapOr(0);\n" +
        "  if s.has(1) && xs.contains(0) { return b; }\n" +
        "  return a;\n" +
        "}",
    );
  });

  it("for (k, v) in m and m.get on a let map compile (iteration snapshots)", () => {
    expectCompiles(
      "fn main() -> i32 {\n" +
        "  let m: Map[i32, Array[i32]] = Map.new();\n" +
        "  let mut total = 0;\n" +
        "  for (k, v) in m { total += k + v.len(); }\n" +
        "  total\n" +
        "}",
    );
  });

  it("for x in a let array compiles; mutating through the loop var refuses", () => {
    expectCompiles(
      "fn main() -> i32 {\n" +
        "  let xs = [0, 0];\n" +
        "  let mut total = 0;\n" +
        "  for x in xs { total += x; }\n" +
        "  total\n" +
        "}",
    );
    expectE0218(
      "fn main() -> i32 {\n" +
        "  let rows: Array[Array[i32]] = Array.new();\n" +
        "  for r in rows { r.push(1); }\n" +
        "  0\n" +
        "}",
      "receiver of a mut call must be a mutable place: 'r' is immutable, and 'push' writes through the caller's object — declare the loop binding 'for mut r'",
    );
    expectCompiles(
      "fn main() -> i32 {\n" +
        "  let mut rows: Array[Array[i32]] = Array.new();\n" +
        "  rows.push([0]);\n" +
        "  for mut r in rows { r.set(0, 9); }\n" +
        "  rows[0].getUnchecked(0)\n" +
        "}",
    );
  });

  it("for mut (k, v) marks the destructured bindings mutable", () => {
    expectCompiles(
      "fn main() -> i32 {\n" +
        "  let mut pairs: Array[(i32, Array[i32])] = Array.new();\n" +
        "  pairs.push((1, [0]));\n" +
        "  for mut (k, v) in pairs { v.set(0, k); }\n" +
        "  pairs.len()\n" +
        "}",
    );
  });
});

describe("one mutability law: parameters are bindings", () => {
  it("a plain parameter the body mutates refuses with the `mut` fix", () => {
    expectE0218(
      "fn sum(xs: Array[i32]) -> i32 { xs.push(1); return xs.len(); }\nfn main() -> i32 { 0 }",
      "receiver of a mut call must be a mutable place: 'xs' is immutable, and 'push' writes through the caller's object — declare the parameter 'mut xs: ...' keeping its type",
    );
    expectE0218(
      "fn zero(xs: Array[i32]) -> i32 { xs[0] = 0; return 0; }\nfn main() -> i32 { 0 }",
      "receiver of an index write must be a mutable place: 'xs' is immutable, and an index write ('xs[i] = v') writes through the caller's object — declare the parameter 'mut xs: ...' keeping its type",
    );
  });

  it("a mut parameter compiles and the caller may pass a let binding", async () => {
    const src =
      "fn fill(mut xs: Array[i32], v: i32) -> i32 { xs.set(0, v); return xs.get(0); }\n" +
      "fn main() -> i32 { let xs = [0]; fill(xs, 7) }";
    expectCompiles(src);
    const r = await run(src);
    assert.equal(r.ret, 7);
    assert.equal(r.liveObjects, 0);
  });

  it("an index write through a mut parameter is a real write the caller sees", async () => {
    const src =
      "fn bump(mut xs: Array[i32]) { xs[0] = xs[0] + 1; }\n" +
      "fn main() -> i32 { let mut xs = [4]; bump(xs); xs[0] }";
    const r = await run(src);
    assert.equal(r.ret, 5);
    assert.equal(r.liveObjects, 0);
  });

  it("a closure parameter mutates only under `mut`", () => {
    expectE0218(
      "fn apply(f: (Map[i32, i32]) -> unit, m: Map[i32, i32]) { f(m); }\n" +
        "fn main() -> i32 { apply(fn(m: Map[i32, i32]) -> unit { m.set(1, 2); }, Map.new()); 0 }",
      "receiver of a mut call must be a mutable place: 'm' is immutable, and 'set' writes through the caller's object — declare the parameter 'mut m: ...' keeping its type",
    );
    expectCompiles(
      "fn apply(f: (Map[i32, i32]) -> unit, m: Map[i32, i32]) { f(m); }\n" +
        "fn main() -> i32 { apply(fn(mut m: Map[i32, i32]) -> unit { m.set(1, 2); }, Map.new()); 0 }",
    );
  });
});

describe("one mutability law: rebinding and scoping", () => {
  it("a shadow re-binding via `let` stays refused even when the outer is mut", () => {
    expectE0218(
      "fn main() -> i32 {\n" +
        "  let mut xs = [0];\n" +
        "  if true {\n" +
        "    let xs = [0];\n" +
        "    xs.push(1);\n" +
        "  }\n" +
        "  0\n" +
        "}",
      "receiver of a mut call must be a mutable place: 'xs' is immutable, and 'push' writes through the caller's object — change its declaration to 'let mut xs'",
    );
  });

  it("the law follows the nearest binding, so fixing the outer line is not enough", () => {
    // The same source with the OUTER declaration flipped still refuses: the
    // write goes through the shadow, whose own declaration is a plain `let`.
    expectE0218(
      "fn main() -> i32 {\n" +
        "  let xs = [0];\n" +
        "  if true {\n" +
        "    let xs = [0];\n" +
        "    xs.push(1);\n" +
        "  }\n" +
        "  xs.len()\n" +
        "}",
      "receiver of a mut call must be a mutable place: 'xs' is immutable, and 'push' writes through the caller's object — change its declaration to 'let mut xs'",
    );
  });
});

describe("one mutability law: field writes keep the assignment voice", () => {
  // The spec's own story: field writes through a `let` root were the
  // assignment law's refusal BEFORE the builtin mutators and index writes
  // joined it, so they keep the assignment diagnostic's voice (E0207) and
  // its exact wording — the same root-binding law under the older voice.
  it("a direct field write on a let struct is E0207 with the declaration fix", () => {
    expectSingleError(
      "struct P { x: i32 }\nfn main() -> i32 { let p = P { x: 1 }; p.x = 2; 0 }",
      "E0207",
      "cannot assign to field of immutable variable 'p'; change its declaration to 'let mut p'",
    );
  });

  it("a nested field chain and a compound write name the ROOT binding", () => {
    expectSingleError(
      "struct Q { n: i32 }\nstruct P { q: Q }\nfn main() -> i32 { let p = P { q: Q { n: 1 } }; p.q.n = 2; 0 }",
      "E0207",
      "cannot assign to field of immutable variable 'p'; change its declaration to 'let mut p'",
    );
    expectSingleError(
      "struct P { x: i32 }\nfn main() -> i32 { let p = P { x: 1 }; p.x += 1; 0 }",
      "E0207",
      "cannot assign to field of immutable variable 'p'; change its declaration to 'let mut p'",
    );
  });

  it("a field write through a let parameter carries the parameter fix", () => {
    expectSingleError(
      "struct P { x: i32 }\nfn f(p: P) -> i32 { p.x = 2; return p.x; }\nfn main() -> i32 { f(P { x: 1 }) }",
      "E0207",
      "cannot assign to field of immutable variable 'p'; parameters and 'for' variables are immutable — introduce a 'let mut' binding",
    );
  });

  it("the same write on let mut compiles", () => {
    expectCompiles("struct P { x: i32 }\nfn main() -> i32 { let mut p = P { x: 1 }; p.x = 2; p.x }");
  });
});

describe("one mutability law: the formatter round-trips the new spellings", () => {
  it("mut parameters and for mut print back unchanged, fmt∘fmt idempotent", () => {
    const src =
      "fn fill(mut xs: Array[i32], v: i32) -> i32 {\n" +
        "  for mut x in xs {\n" +
        "    x.set(0, v);\n" +
        "  }\n" +
        "  return xs.len();\n" +
        "}\n" +
        "\nfn main() -> i32 {\n  0\n}\n";
    const once = format(src);
    assert.equal(once, src, `formatter changed the source:\n${once}`);
    const twice = format(once);
    assert.equal(twice, src, "formatter is not idempotent");
  });
});

// The coverage-audit pins (2026-12-26): the capture side of the law whose
// exact refusal voices no other test held. A write through a captured
// binding needs the one boxed cell only a `let mut` DECLARATION creates —
// a `mut` parameter, a `for mut` element and a `let mut` destructure have
// no declaring let to box with, so the write would land in the closure's
// own copy and the mutation would be silently lost. An index write through
// a captured IMMUTABLE binding refuses with the capture voice. And a
// capture of a borrowing view refuses outright, in both view families'
// voices — every pin holds the whole message, the code and the span.
describe("one mutability law: writes through captured bindings", () => {
  it("a write through a captured mut parameter refuses: no cell can carry it", () => {
    expectRefusalSpan(
      "fn bump(mut n: i32) -> i32 {\n  let f = fn() -> i32 {\n    n += 1;\n    return n;\n  };\n  return f();\n}\nfn main() -> i32 { return bump(1); }",
      "E0216",
      "cannot write through captured variable 'n': the binding is mutable but no single cell can carry the mutation (only a 'let mut x' declaration boxes into one) — each closure would write its own copy and the mutation would be silently lost; bind the value to a plain 'let mut' first ('let mut v = n;')",
      "n += 1;",
      1,
    );
  });

  it("a write through a captured `for mut` element refuses the same way", () => {
    expectRefusalSpan(
      "fn main() -> i32 {\n  let xs = [1, 2];\n  let mut acc = 0;\n  for mut x in xs {\n    let f = fn() -> i32 {\n      x += 1;\n      return x;\n    };\n    acc += f();\n  }\n  return acc;\n}",
      "E0216",
      "cannot write through captured variable 'x': the binding is mutable but no single cell can carry the mutation (only a 'let mut x' declaration boxes into one) — each closure would write its own copy and the mutation would be silently lost; bind the value to a plain 'let mut' first ('let mut v = x;')",
      "x += 1;",
      1,
    );
  });

  it("a write through a captured `let mut` destructure element refuses: no declaring let to box", () => {
    expectRefusalSpan(
      "fn main() -> i32 {\n  let mut (a, b) = (1, 2);\n  let g = fn() -> i32 {\n    a = a + 1;\n    return a;\n  };\n  return g() + a;\n}",
      "E0216",
      "cannot write through captured variable 'a': the binding is mutable but no single cell can carry the mutation (only a 'let mut x' declaration boxes into one) — each closure would write its own copy and the mutation would be silently lost; bind the value to a plain 'let mut' first ('let mut v = a;')",
      "a = a + 1;",
      1,
    );
  });

  it("an index write through a captured immutable binding refuses with the capture voice", () => {
    expectRefusalSpan(
      "fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  let f = fn() -> i32 {\n    xs[0] = 7;\n    return 0;\n  };\n  return f();\n}",
      "E0216",
      "cannot write through captured variable 'xs' by index; captures are immutable",
      "xs[0] = 7;",
      "xs[0]".length,
    );
  });

  it("a slice capture refuses with the view's own voice, exactly", () => {
    expectRefusalSpan(
      "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  let s = xs[0..1];\n  let f = fn() -> i32 {\n    return s.len();\n  };\n  return f();\n}",
      "E0221",
      "cannot capture a 'Slice[i32]' value in a closure: a slice is a borrowing three-i32 view that never lives on the heap and the closure object may outlive the owner's scope, so the captured view would dangle; slice inside the closure, or pass the view as a closure parameter",
      "s.len();",
      1,
    );
  });

  it("a packed-struct view capture refuses exactly: two borrowed words, no owner", () => {
    expectRefusalSpan(
      '#[repr(packed)] struct V { a: byte }\nfn main() -> i32 {\n  let hdr = Bytes.new();\n  let v = V.view(hdr, 0);\n  let f = fn() -> i32 {\n    return v.a as i32;\n  };\n  return f();\n}',
      "E0221",
      "cannot capture a view 'View[V]' in a closure: the view's words are a borrowed address over the Bytes it was created from, and the closure may outlive that binding's frame — copy the fields out first ('let x = v.field;') and capture the copies, or pass the fields as closure parameters",
      "v.a as i32;",
      1,
    );
  });

  it("the legal contrasts: a read-only capture moves the value; a boxed capture shares the cell", async () => {
    // A `mut` parameter captured without a write is the ordinary value
    // capture: the closure sees the moved value, the run stays leak-free.
    const readonly =
      "fn give(mut n: i32) -> i32 {\n  let g = fn() -> i32 {\n    return n;\n  };\n  return g();\n}\nfn main() -> i32 { return give(7); }";
    expectCompiles(readonly);
    const read = await run(readonly);
    assert.equal(read.ret, 7);
    assert.equal(read.liveObjects, 0);
    // The declared `let mut` boxes: both closure and enclosing body write
    // the one shared cell, so every read sees the same mutation.
    const boxed =
      "fn main() -> i32 { let mut n = 0; let f = fn() -> i32 { n += 1; return n; }; let a = f() + f(); return a + n; }";
    expectCompiles(boxed);
    const shared = await run(boxed);
    assert.equal(shared.ret, 5);
    assert.equal(shared.liveObjects, 0);
  });
});
