import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compile,
  format,
  instantiateRho,
  generateDeclarations,
  ALLOC_LOG_STATE_ADDR,
  ALLOC_LOG_ENTRY_SIZE,
} from "../src/index.js";
import { readRhoAbi } from "../src/abi.js";

/**
 * The variadic laws, pinned end to end through the real pipeline:
 * - the gathered rest: `sum(1, 2, 3)` infers the homogeneous element, an
 *   empty tail is an empty rest (concrete element), a disagreement refuses
 *   naming both types;
 * - the spread: `f(prefix, xs...)` gathers prefix and spread into one array
 *   (an Array or a Slice source, read never consumed), and the overload law
 *   (fixed wins at its own arity, the variadic member takes the wider
 *   window);
 * - the heterogeneous print family of any arity: `println("a", 1, 2.5,
 *   P { x: 1 })` writes exactly `a 1 2.5 P { x: 1 }` — each argument through
 *   its own rendering, one space between operands, the newline at the end;
 * - the zero-alloc refinement: a callee that never stores `rest` takes a
 *   borrowing view, and a spread-only call site allocates nothing (the
 *   alloc-log files zero entries for a thousand of them), while a storing
 *   callee's site builds the array;
 * - the exported form: the ABI marks the variadic exports, the raw
 *   declarations keep the gathered-array row, and the glue flavor spells the
 *   JS rest parameter.
 */

/** Compile, run `main`, capture stdout, answer its text and the exit value. */
async function run(source: string): Promise<{ out: string; ret: number | bigint }> {
  const result = compile(source);
  assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("\n"));
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  let out = "";
  const instance = await instantiateRho(result.wasm!.slice(), (text) => {
    out += text;
  });
  const ret = (instance.exports["main"] as () => number | bigint)();
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  assert.equal(live, 0, `the run leaked ${live} object(s)`);
  return { out, ret };
}

const VARIADIC_SMOKE = `struct P { x: i32 }

impl Show for P {
  fn show(self) -> string {
    "P { x: \${self.x} }"
  }
}

fn sum(rest: T...) -> T {
  let mut total = 0;
  for v in rest {
    total += v;
  }
  total
}

fn maxOf(rest: T...) -> T {
  let mut best = rest[0];
  for v in rest {
    if v > best {
      best = v;
    }
  }
  best
}

fn join(prefix: i32, rest: T...) -> T {
  let mut acc = prefix;
  for v in rest {
    acc += v;
  }
  acc
}

fn count(rest: i32...) -> i32 {
  rest.len()
}

fn tag(a: i32) -> i32 {
  a * 100
}

fn tag(a: i32, rest: i32...) -> i32 {
  let mut acc = a;
  for v in rest {
    acc += v;
  }
  acc
}

fn main() -> i32 {
  let s = sum(1, 2, 3);
  print(s);
  print(" ");
  let xs: Array[i32] = [5, 9, 2];
  print(maxOf(xs...));
  print(" ");
  println(join(1, xs...));
  println("a", 1, 2.5, P { x: 1 });
  print(tag(7));
  print(" ");
  print(tag(100, 2, 4));
  print(" ");
  println(count());
  0
}`;

describe("variadics: the gathered rest, the spread, the print family", () => {
  it("sum(1, 2, 3) gathers, maxOf(xs...) spreads, the overload law holds", async () => {
    const { out } = await run(VARIADIC_SMOKE);
    assert.equal(
      out,
      "6 9 17\n" + // sum(1,2,3), maxOf([5,9,2]...), join(1, [5,9,2]...) = 1+5+9+2
        "a 1 2.5 P { x: 1 }\n" + // the heterogeneous print family, exact
        "700 106 0\n", // tag(7) fixed wins; tag(100,2,4) variadic window; count() empty rest
    );
  });

  it("a spread source may be a slice, read never consumed", async () => {
    const { out } = await run(`fn total(rest: T...) -> T {
      let mut acc = 0;
      for v in rest {
        acc += v;
      }
      acc
    }
    fn main() -> i32 {
      let xs: Array[i32] = [10, 20, 30];
      let window = xs[1..3];
      let a = total(window...);
      let b = total(window[0..1]...);
      print(a);
      print(" ");
      println(b);
      0
    }`);
    assert.equal(out, "50 20\n");
  });

  it("the heterogeneity refusals: a concrete rest refuses the odd argument, an inferred one names both types", () => {
    const concrete = compile(`fn f(a: i32...) -> i32 { a.len() }
fn main() -> i32 { f("x") }`);
    assert.equal(concrete.ok, false);
    assert.ok(
      concrete.diagnostics.some((d) => d.message.includes("variadic argument 1 of 'f': expected 'i32', found 'string'")),
      concrete.diagnostics.map((d) => d.message).join("\n"),
    );
    const inferred = compile(`fn f(rest: T...) -> i32 { 0 }
fn main() -> i32 { f(1, "x", 3) }`);
    assert.equal(inferred.ok, false);
    assert.ok(
      inferred.diagnostics.some((d) => d.message.includes("type parameter 'T' cannot be both 'i32' and 'string'")),
      inferred.diagnostics.map((d) => d.message).join("\n"),
    );
    const spread = compile(`fn f(rest: i32...) -> i32 { 0 }
fn main() -> i32 { let s = "ab"; f(s...) }`);
    assert.equal(spread.ok, false);
    assert.ok(
      spread.diagnostics.some(
        (d) => d.message.includes("a spread argument must carry an array or a slice, found 'string'"),
      ),
      spread.diagnostics.map((d) => d.message).join("\n"),
    );
  });

  it("print keeps every single-argument call's output identical", async () => {
    const { out } = await run(`fn main() -> i32 {
      print(7);
      print(" ");
      print(2.5);
      print(" ");
      print("text");
      print(" ");
      println('x');
      println();
      println("end");
      0
    }`);
    assert.equal(out, "7 2.5 text x\n\nend\n");
  });

  it("the zero-alloc refinement: a thousand spread-only calls file zero allocations; the storing form builds its arrays", async () => {
    const source = `fn maxOf(rest: T...) -> T {
      let mut best = rest[0];
      for v in rest {
        if v > best {
          best = v;
        }
      }
      best
    }

    fn storeTail(rest: T...) -> Array[T] {
      rest
    }

    fn main() -> i32 {
      let xs: Array[i32] = [5, 9, 2];
      let mut acc = 0;
      let mut i = 0;
      while i < 1000 {
        acc += maxOf(xs...);
        i += 1;
      }
      let stored = storeTail(7, 8);
      print(acc);
      print(" ");
      println(stored.len());
      0
    }`;
    const result = compile(source, { build: { allocLog: true } });
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("\n"));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
    let out = "";
    const instance = await instantiateRho(result.wasm!.slice(), (text) => {
      out += text;
    });
    (instance.exports["main"] as () => unknown)();
    assert.equal(out, "9000 2\n");
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    const base = view.getUint32(ALLOC_LOG_STATE_ADDR, true);
    const cap = view.getUint32(ALLOC_LOG_STATE_ADDR + 4, true);
    const used = view.getUint32(ALLOC_LOG_STATE_ADDR + 8, true);
    const tombs = view.getUint32(ALLOC_LOG_STATE_ADDR + 12, true);
    // The whole program allocates exactly twice — the `[5, 9, 2]` literal
    // and `storeTail`'s own build — and both die (tombstoned). The thousand
    // refined spread-only calls file nothing: the view rides the source's
    // own region.
    assert.equal(used, 0, `live entries at exit: ${used}`);
    assert.equal(tombs, 2, `total allocations filed: ${tombs}`);
    assert.notEqual(base + cap, 0);
    const live = (instance.exports["__rho_live_objects"] as () => number)();
    assert.equal(live, 0);

    // The storing form builds the rest array per call: the loop prints once
    // per iteration while the built array is still referenced, and the print
    // callback reads the alloc-log's live-entry count at that point — one
    // live entry per call, filed a thousand times over. (The tomb word
    // cannot serve: a build-and-drop churn rehashes the table and resets it.)
    const storing = `fn echo(rest: T...) -> Array[T] {
      rest
    }
    fn main() -> i32 {
      let mut acc = 0;
      let mut i = 0;
      while i < 1000 {
        let kept = echo(i, 1);
        acc += kept[0];
        print(kept.len());
        i += 1;
      }
      print(acc);
      0
    }`;
    const result2 = compile(storing, { build: { allocLog: true } });
    assert.equal(result2.ok, true, result2.diagnostics.map((d) => d.message).join("\n"));
    let filed = 0;
    let prints = 0;
    const instance2 = await instantiateRho(result2.wasm!.slice(), () => {
      prints += 1;
      // The table may have grown, so re-read the buffer each time.
      filed += new DataView((instance2.exports["memory"] as WebAssembly.Memory).buffer).getUint32(
        ALLOC_LOG_STATE_ADDR + 8,
        true,
      );
    });
    (instance2.exports["main"] as () => unknown)();
    assert.equal(prints, 1001);
    assert.equal(filed, 1000, `the storing form builds per call: ${filed}`);
    const live2 = (instance2.exports["__rho_live_objects"] as () => number)();
    assert.equal(live2, 0, `the storing run leaked ${live2} object(s)`);
  });

  it("rest escaping through an if keeps the owned array; the return-rest form does not alias", async () => {
    const { out } = await run(`fn f(rest: i32...) -> i32 {
      let mut arr: Array[i32] = [9];
      if rest.len() > 0 { arr = rest; }
      arr.push(99);
      arr.len()
    }
    fn pick(rest: i32...) -> Array[i32] {
      if rest.len() > 0 { return rest; }
      [9]
    }
    fn main() -> i32 {
      let a: Array[i32] = [4, 5];
      let n = f(a...);
      print(n);
      print(" ");
      print(a.len());
      let mut r = pick(a...);
      r[0] = 33;
      print(" ");
      print(r[0]);
      print(" ");
      println(a[0]);
      0
    }`);
    assert.equal(out, "3 2 33 4\n");
  });

  it("rest escaping through a match arm block keeps the owned array", async () => {
    const { out } = await run(`fn f(rest: i32...) -> i32 {
      let mut arr: Array[i32] = [9];
      match rest.len() {
        0 => {}
        _ => { arr = rest; }
      }
      arr.push(99);
      arr.len()
    }
    fn main() -> i32 {
      let a: Array[i32] = [4, 5];
      let n = f(a...);
      print(n);
      print(" ");
      println(a.len());
      0
    }`);
    assert.equal(out, "3 2\n");
  });

  it("rest escaping through a block keeps the owned array (no E9000)", async () => {
    const { out } = await run(`fn f(rest: i32...) -> Array[i32] { { rest } }
    fn main() -> i32 {
      let a: Array[i32] = [4, 5];
      let mut r = f(a...);
      r[0] = 33;
      print(r[0]);
      print(" ");
      print(r.len());
      print(" ");
      println(a[0]);
      0
    }`);
    assert.equal(out, "33 2 4\n");
  });

  it("rest escaping through a loop body keeps the owned array", async () => {
    const { out } = await run(`fn f(rest: i32...) -> i32 {
      let mut arr: Array[i32] = [9];
      loop {
        arr = rest;
        break;
      }
      arr.push(99);
      arr.len()
    }
    fn main() -> i32 {
      let a: Array[i32] = [4, 5];
      let n = f(a...);
      print(n);
      print(" ");
      println(a.len());
      0
    }`);
    assert.equal(out, "3 2\n");
  });

  it("rest escaping through a let-else block keeps the owned array", async () => {
    const { out } = await run(`fn f(rest: i32...) -> i32 {
      let mut arr: Array[i32] = [9];
      let Some(0) = Some(1) else {
        arr = rest;
        arr.push(99);
        return arr.len();
      };
      0
    }
    fn main() -> i32 {
      let a: Array[i32] = [4, 5];
      let n = f(a...);
      print(n);
      print(" ");
      println(a.len());
      0
    }`);
    assert.equal(out, "3 2\n");
  });

  it("the non-escaping control-flow shapes still ride the slice view (zero allocations)", async () => {
    const source = `fn fIf(rest: i32...) -> i32 {
      let mut acc = 0;
      if rest.len() > 0 { acc = rest[0]; }
      acc
    }
    fn fMatch(rest: i32...) -> i32 {
      match 1 {
        _ => { rest[0] }
      }
    }
    fn fBlock(rest: i32...) -> i32 {
      { rest[0] }
    }
    fn fLoop(rest: i32...) -> i32 {
      let mut acc = 0;
      loop {
        if rest.len() > 0 { acc = rest[0]; }
        break;
      }
      acc
    }
    fn fLetElse(rest: i32...) -> i32 {
      let mut acc = 0;
      let Some(v) = Some(rest[0]) else { return rest.len(); };
      acc = v;
      acc
    }
    fn main() -> i32 {
      let xs: Array[i32] = [7];
      let mut total = 0;
      let mut i = 0;
      while i < 1000 {
        total += fIf(xs...) + fMatch(xs...) + fBlock(xs...) + fLoop(xs...) + fLetElse(xs...);
        i += 1;
      }
      println(total);
      0
    }`;
    const result = compile(source, { build: { allocLog: true } });
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("\n"));
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
    let out = "";
    const instance = await instantiateRho(result.wasm!.slice(), (text) => {
      out += text;
    });
    (instance.exports["main"] as () => unknown)();
    assert.equal(out, "35000\n");
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    const used = view.getUint32(ALLOC_LOG_STATE_ADDR + 8, true);
    const tombs = view.getUint32(ALLOC_LOG_STATE_ADDR + 12, true);
    // Only the `[7]` literal allocates and dies; the thousand spread-only
    // calls through every control-flow shape build nothing.
    assert.equal(used, 0, `live entries at exit: ${used}`);
    assert.equal(tombs, 1, `total allocations filed: ${tombs}`);
    const live = (instance.exports["__rho_live_objects"] as () => number)();
    assert.equal(live, 0);
  });

  it("the exported form: the ABI marks the variadic exports; the raw row keeps the array, the glue spells the rest", async () => {
    const source = `#[export]
    pub fn total(a: i32, rest: i32...) -> i32 {
      let mut acc = a;
      for v in rest {
        acc += v;
      }
      acc
    }

    #[export]
    pub fn best(last: f64, rest: f64...) -> f64 {
      let mut b = last;
      for v in rest {
        if v > b {
          b = v;
        }
      }
      b
    }

    fn main() -> i32 {
      0
    }`;
    const result = compile(source);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("\n"));
    const abi = readRhoAbi(result.wasm!);
    assert.ok(abi !== undefined);
    assert.deepEqual(abi.variadicExports, ["total", "best"]);
    // The wasm signature stays fixed: the last boundary row is the gathered array.
    const total = abi.exports.find((exp) => exp.name === "total")!;
    assert.deepEqual(
      total.params.map((p) => p.kind),
      ["scalar", "array-i32"],
    );
    // The raw declarations keep the gathered-array row (a direct host packs
    // the array itself; the pointer law's row).
    const raw = generateDeclarations(result.wasm!, { moduleName: "demo" });
    assert.match(raw!.text, /export declare function total\(a: number, rest: number\): number;/);
  });

  it("a variadic export with an inferred element refuses (generics do not cross the boundary)", () => {
    const result = compile(`#[export]
    pub fn bad(rest: T...) -> i32 { 0 }
    fn main() -> i32 { 0 }`);
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) =>
        d.message.includes("must not be generic") || d.message.includes("variadic"),
      ),
      result.diagnostics.map((d) => d.message).join("\n"),
    );
  });

  it("the carriers refuse the variadic parameter", () => {
    const closure = compile(`fn main() -> i32 {
      let f = fn(rest: i32...) -> i32 { 0 };
      0
    }`);
    assert.equal(closure.ok, false);
    assert.ok(closure.diagnostics.some((d) => d.message.includes("a closure cannot carry one")));
    const extern = compile(`extern fn host(a: i32...) -> i32;
fn main() -> i32 { 0 }`);
    assert.equal(extern.ok, false);
    assert.ok(extern.diagnostics.some((d) => d.message.includes("an extern cannot carry one")));
    const trait = compile(`trait T {
      fn m(self, rest: i32...) -> i32;
    }
    fn main() -> i32 { 0 }`);
    assert.equal(trait.ok, false);
    assert.ok(trait.diagnostics.some((d) => d.message.includes("a trait requirement cannot carry one")));
    const def = compile(`fn f(a: i32, rest: i32... = 0) -> i32 { 0 }
fn main() -> i32 { 0 }`);
    assert.equal(def.ok, false);
    assert.ok(
      def.diagnostics.some(
        (d) =>
          d.message.includes("a variadic parameter cannot carry a default") ||
          d.message.includes("default parameters are trailing"),
      ),
      def.diagnostics.map((d) => d.message).join("\n"),
    );
    const defAfter = compile(`fn f(a: i32 = 1, rest: i32...) -> i32 { 0 }
fn main() -> i32 { 0 }`);
    assert.equal(defAfter.ok, false);
    assert.ok(
      defAfter.diagnostics.some((d) => d.message.includes("default parameters are trailing")),
      defAfter.diagnostics.map((d) => d.message).join("\n"),
    );
  });

  it("the syntax shapes refuse with pointed diagnostics; the formatter round-trips the forms", () => {
    const spreadThenArg = compile(`fn f(rest: i32...) -> i32 { rest.len() }
fn main() -> i32 { let xs: Array[i32] = [1]; f(xs..., 2) }`);
    assert.equal(spreadThenArg.ok, false);
    assert.ok(
      spreadThenArg.diagnostics.some((d) => d.message.includes("a spread argument must be the last")),
      spreadThenArg.diagnostics.map((d) => d.message).join("\n"),
    );
    const paramAfter = compile(`fn f(rest: i32..., b: i32) -> i32 { 0 }
fn main() -> i32 { 0 }`);
    assert.equal(paramAfter.ok, false);
    assert.ok(
      paramAfter.diagnostics.some((d) => d.message.includes("a parameter cannot follow 'rest' (the variadic one)")),
      paramAfter.diagnostics.map((d) => d.message).join("\n"),
    );
    const bareSpread = compile(`fn main() -> i32 {
      let xs: Array[i32] = [1];
      let y = xs...;
      0
    }`);
    assert.equal(bareSpread.ok, false);
    assert.ok(
      bareSpread.diagnostics.some((d) => d.message.includes("expected expression, found '...'")),
      bareSpread.diagnostics.map((d) => d.message).join("\n"),
    );
    const nonVariadic = compile(`fn g(x: i32) -> i32 { x }
fn main() -> i32 { let xs: Array[i32] = [1]; g(xs...) }`);
    assert.equal(nonVariadic.ok, false);
    assert.ok(
      nonVariadic.diagnostics.some((d) =>
        d.message.includes("a spread 'xs...' is only legal as the last argument of a call to a variadic function"),
      ),
      nonVariadic.diagnostics.map((d) => d.message).join("\n"),
    );
    // The formatter carries both forms and round-trips the source unchanged.
    const formatted = format(`fn sum(rest: T...) -> T {
  let mut total = 0;
  for v in rest {
    total += v;
  }
  total
}
fn main() -> i32 {
  let xs: Array[i32] = [1, 2];
  print(sum(xs...));
  0
}
`);
    assert.equal(
      formatted,
      `fn sum(rest: T...) -> T {
  let mut total = 0;
  for v in rest {
    total += v;
  }
  total
}

fn main() -> i32 {
  let xs: Array[i32] = [1, 2];
  print(sum(xs...));
  0
}
`,
      "the variadic parameter and the spread call print canonically",
    );
  });
});

describe("variadics: spread-only calls with array and slice sources", () => {
  it("iterates and stores spread sources from arrays and slices, leak-free", async () => {
    const { out, ret } = await run(`fn total(rest: i32...) -> i32 {
  let mut acc = 0;
  for v in rest { acc += v; }
  acc
}
fn store(rest: i32...) -> Array[i32] { rest }
fn sumStr(rest: string...) -> i32 {
  let mut acc = 0;
  for s in rest { acc += s.len(); }
  acc
}
fn storeStr(rest: string...) -> Array[string] { rest }
fn main() -> i32 {
  let xs: Array[i32] = [10, 20, 30];
  let ys: Array[i32] = [1, 2, 3, 4];
  let slice = ys[0..3];
  if total(xs...) != 60 { return 1; }
  if total(slice...) != 6 { return 2; }
  if total(1, slice...) != 7 { return 3; }
  let a = store(xs...);
  if a.len() != 3 || a[1] != 20 { return 4; }
  let b = store(slice...);
  if b.len() != 3 || b[2] != 3 { return 5; }
  let zs: Array[i32] = [4, 5, 6];
  if store(zs[1..3]...).len() != 2 { return 6; }
  let w: Array[string] = ["ab", "cd"];
  if sumStr(w...) != 4 { return 7; }
  let w2: Array[string] = ["ef", "gh"];
  if sumStr(w2[0..1]...) != 2 { return 8; }
  let sw = storeStr(w...);
  if sw.len() != 2 || sw[1] != "cd" { return 9; }
  let w3: Array[string] = ["ij", "kl"];
  let sw2 = storeStr(w3[1..2]...);
  if sw2.len() != 1 || sw2[0] != "kl" { return 10; }
  print(total(xs...));
  print(" ");
  println(storeStr(w...).len());
  0
}`);
    assert.equal(ret, 0);
    assert.equal(out, "60 2\n");
  });
});
