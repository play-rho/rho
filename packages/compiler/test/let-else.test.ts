import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, formatResult, parse } from "../src/index.js";

// A compiled module with a `main` imports `proc_exit` for its generated
// `_start` wrapper; these tests call `main` directly, so the shim never runs.
const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runMain<T = number | bigint>(source: string): Promise<{
  value: T;
  liveObjects: number;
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
  const liveObjects = live();
  return { value, liveObjects };
}

function errorsOf(source: string): string[] {
  return check(source).diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
}

describe("let else: parsing", () => {
  it("parses the statement form with its trailing semicolon", () => {
    const src = `fn pick(o: Option[i32]) -> i32 {
      let Some(v) = o else { return -1; };
      v
    }`;
    const parsed = parse(src);
    assert.equal(parsed.diagnostics.length, 0, parsed.diagnostics.map((d) => d.message).join("; "));
    assert.equal(check(src).ok, true, errorsOf(src).join("; "));
  });

  it("parses every refutable pattern head (variant, path, struct, slice, or, at)", () => {
    const src = `struct Pt { x: i32, y: i32 }
    enum E { A(i32), B }
    fn f(o: Option[i32], e: E, p: Option[Pt], xs: Array[i32]) -> i32 {
      let Some(a) = o else { return 1; };
      let E.A(c) = e else { return 2; };
      let Some(Pt { x, y }) = p else { return 3; };
      let [h, t] = xs else { return 4; };
      let Some(w) = o else { return 7; };
      let u @ Some(_) = o else { return 8; };
      let Some(1) | Some(2) = Option.Some(1) else { return 9; };
      a + c + x + y + h + t + w + u.unwrapOr(0)
    }`;
    assert.equal(check(src).ok, true, errorsOf(src).join("; "));
  });

  it("keeps the binding-name refusal for a literal head (one diagnostic)", () => {
    const source = "fn main() -> i32 {\n  let 5 = 3;\n  0\n}";
    const result = compile(source);
    assert.equal(result.ok, false);
    const syntax = result.diagnostics.filter((d) => d.code === "E0100");
    assert.equal(syntax.length, 1, JSON.stringify(result.diagnostics));
    assert.equal(syntax[0]!.message, "expected variable name, found '5'");
  });

  it("reads `let mut PATTERN` and keeps the plain let and destructure spellings working", () => {
    const src = `fn f(o: Option[i32]) -> i32 {
      let mut Some(v) = o else { return 1; };
      v += 1;
      let x = 2;
      let (a, b) = (3, 4);
      v + x + a + b
    }`;
    assert.equal(check(src).ok, true, errorsOf(src).join("; "));
  });

  it("refuses a bare-name or destructuring let with an else (the irrefutable spellings)", () => {
    const bare = errorsOf(`fn f() -> i32 { let x = 1 else { return 0; }; x }`);
    assert.ok(bare.some((m) => m.includes("refutable pattern") && m.includes("drop the 'else'")), bare.join("; "));
    const destructure = errorsOf(`fn f() -> i32 { let (a, b) = (1, 2) else { return 0; }; a + b }`);
    assert.ok(destructure.some((m) => m.includes("refutable pattern")), destructure.join("; "));
  });

  it("refuses a pattern the coverage law proves irrefutable, naming the honest spelling", () => {
    const errs = errorsOf(`fn f(o: Option[i32]) -> i32 {
      let Some(_) | None = o else { return 0; };
      1
    }`);
    assert.ok(errs.some((m) => m.includes("irrefutable") && m.includes("bind with 'let' instead")), errs.join("; "));
  });

  it("refuses a non-matchable scrutinee (a slice view)", () => {
    const errs = errorsOf(`fn f(xs: Array[i32]) -> i32 {
      let Some(v) = xs[0..1] else { return 0; };
      v
    }`);
    assert.ok(errs.some((m) => m.includes("requires an enum scrutinee")), errs.join("; "));
  });
});

describe("let else: the always-leaves law", () => {
  it("accepts return, break, continue, a trap, a break-less loop and a diverging pair", () => {
    const src = `enum E { A(i32), B }
    fn ret(o: Option[i32]) -> i32 {
      let Some(v) = o else { return -1; };
      v
    }
    fn brk() -> i32 {
      loop {
        let Some(_) = Option.None else { break; };
      }
      0
    }
    fn cont() -> i32 {
      for i in 0..3 {
        let Some(_) = Option.None else { continue; };
      }
      0
    }
    fn trap(o: Option[i32]) -> i32 {
      let Some(v) = o else { unreachable("no input reaches a Some here"); };
      v
    }
    fn spins() -> i32 {
      let Some(v) = Option.Some(1) else { loop {} };
      v
    }
    fn pair(o: Option[i32]) -> i32 {
      let Some(v) = o else {
        if 1 > 2 {
          return -1;
        } else {
          return -2;
        }
      };
      v
    }
    fn main() -> i32 {
      ret(Some(1)) + brk() + cont() + trap(Some(2)) + spins() + pair(Some(3))
    }`;
    assert.equal(check(src).ok, true, errorsOf(src).join("; "));
    assert.ok(errorsOf(src).length === 0);
  });

  it("refuses normal completion of the else block", () => {
    const errs = errorsOf(`fn f(o: Option[i32]) -> i32 {
      let Some(v) = o else {
        0
      };
      v
    }`);
    assert.ok(
      errs.some((m) => m.includes("'else' block of a 'let ... else' must always leave") && m.includes("unreachable")),
      errs.join("; "),
    );
  });

  it("refuses a call to a user fn that always returns — the analysis is local", () => {
    const errs = errorsOf(`fn die() -> i32 { return -9; }
    fn f(o: Option[i32]) -> i32 {
      let Some(v) = o else { die() };
      v
    }`);
    assert.ok(errs.some((m) => m.includes("must always leave")), errs.join("; "));
  });

  it("refuses an else block whose tail is a value, even under the divergence error", () => {
    const errs = errorsOf(`fn f(o: Option[i32]) -> i32 {
      let Some(v) = o else { 7 };
      v
    }`);
    assert.ok(errs.some((m) => m.includes("must always leave")), errs.join("; "));
  });
});

describe("let else: scoping", () => {
  it("binds into the enclosing block and refuses the names inside the else", () => {
    const errs = errorsOf(`fn f(o: Option[i32]) -> i32 {
      let Some(v) = o else {
        let ghost = v;
        return -1;
      };
      v + 1
    }`);
    assert.equal(errs.length, 1, errs.join("; "));
    assert.ok(errs[0]!.includes("undefined variable 'v'"), errs.join("; "));
  });

  it("keeps the bindings usable in every following statement", async () => {
    const { value, liveObjects } = await runMain(`fn main() -> i32 {
      let Some(a) = Some(5) else { return 1; };
      let b = a * 2;
      let mut c = 0;
      c = a + b;
      c
    }`);
    assert.equal(value, 15);
    assert.equal(liveObjects, 0);
  });

  it("evaluates the expression exactly once", async () => {
    const { value } = await runMain(`fn main() -> i32 {
      let mut made = 0;
      let f = fn() -> Option[i32] {
        made += 1;
        Some(9)
      };
      let Some(v) = f() else { return -1; };
      v + made * 100
    }`);
    assert.equal(value, 109);
  });
});

describe("let else: running", () => {
  it("covers Option, Result and a custom generic enum on both paths", async () => {
    const { value, liveObjects } = await runMain(`enum Course[T] {
      Held(T),
      Cancelled,
    }
    fn opt(o: Option[i32]) -> i32 {
      let Some(v) = o else { return -1; };
      v * 2
    }
    fn res(r: Result[i32, string]) -> i32 {
      let Result.Ok(n) = r else { return -2; };
      n + 1
    }
    fn course(c: Course[string]) -> i32 {
      let Course.Held(t) = c else { return -3; };
      t.len() as i32
    }
    fn main() -> i32 {
      let miss = opt(None) + res(Result.Err("x")) + course(Course.Cancelled);
      let hit = opt(Some(21)) + res(Result.Ok(5)) + course(Course.Held("held"));
      hit * 1000 + miss
    }`);
    assert.equal(value, 52 * 1000 - 6);
    assert.equal(liveObjects, 0);
  });

  it("binds a multi-name pattern and a nested pattern completely", async () => {
    const { value, liveObjects } = await runMain(`enum Wrap[T] { Held(T), Free }
    fn main() -> i32 {
      let Some((a, b)) = Some((3, 4)) else { return 1; };
      let w: Option[Wrap[i32]] = Option.Some(Wrap.Held(10));
      let Some(Wrap.Held(inner)) = w else { return 2; };
      a + b + inner
    }`);
    assert.equal(value, 17);
    assert.equal(liveObjects, 0);
  });

  it("keeps RC balances exact on both paths from inside a loop, with moved payloads", async () => {
    const { value, liveObjects } = await runMain(`fn main() -> i32 {
      let mut total = 0;
      let mut rounds = 0;
      let mut last = "";
      while rounds < 4 {
        let Some(c) = "ab".charAt(rounds) else { break; };
        let s = c as string;
        last = s;
        total += s.len() as i32;
        rounds += 1;
      }
      total * 100 + rounds + last.len() as i32
    }`);
    // charAt answers Some at 0 and 1, None from 2 on: total = 1 + 1 = 2,
    // rounds = 2, last = "b".
    assert.equal(value, 2 * 100 + 2 + 1);
    assert.equal(liveObjects, 0);
  });

  it("drops the match path's bindings once per execution, both paths, in a loop", async () => {
    const { value, liveObjects } = await runMain(`fn main() -> i32 {
      let mut seen = 0;
      let mut hits = 0;
      let mut i = 0;
      while i < 5 {
        let Some(s) = if i % 2 == 0 { Option.Some("x") } else { Option.None } else { i += 1; continue; };
        seen += s.len() as i32;
        hits += 1;
        i += 1;
      }
      seen * 10 + hits
    }`);
    assert.equal(value, 33);
    assert.equal(liveObjects, 0);
  });
});

describe("let else: mutability and move law", () => {
  it("lets mut ride the statement into every bound name", async () => {
    const { value, liveObjects } = await runMain(`fn main() -> i32 {
      let mut Some(v) = Some(9) else { return 1; };
      v += 1;
      v
    }`);
    assert.equal(value, 10);
    assert.equal(liveObjects, 0);
  });

  it("refuses a write to an immutable pattern binding", () => {
    const errs = errorsOf(`fn f() -> i32 {
      let Some(v) = Some(1) else { return 0; };
      v = 2;
      v
    }`);
    assert.ok(errs.some((m) => m.includes("immutable")), errs.join("; "));
  });

  it("refuses reading a binding an aggregate capture moved — the ordinary let's law", () => {
    const errs = errorsOf(`fn f() -> i32 {
      let Some(p) = Some((1, 2)) else { return 0; };
      let g = fn() -> (i32, i32) { p };
      p.0 + g().1
    }`);
    assert.ok(errs.some((m) => m.includes("moved into a closure")), errs.join("; "));
  });

  it("refuses a fall-out else even after the block assigns an outer binding", () => {
    const errs = errorsOf(`fn f(o: Option[i32]) -> i32 {
      let mut acc = 0;
      let Some(v) = o else {
        acc = 9;
      };
      acc + v
    }`);
    assert.ok(errs.some((m) => m.includes("must always leave")), errs.join("; "));
  });
});

describe("let else: the formatter", () => {
  it("round-trips the canonical one-line shape", () => {
    const src = `fn f(o: Option[i32]) -> i32 {
  let Some(v) = o else { return -1; };
  v
}
`;
    const once = formatResult(src);
    assert.equal(once.text, src, JSON.stringify(once.text));
    const twice = formatResult(once.text);
    assert.equal(twice.text, src);
  });

  it("keeps a multi-line else block and its comments in place", () => {
    const src = `fn f(o: Option[i32]) -> i32 {
  let Some(v) = o else {
    // The no-input branch: leave loudly.
    return -1;
  };
  v
}
`;
    const once = formatResult(src);
    assert.equal(once.text, src, JSON.stringify(once.text));
    const twice = formatResult(once.text);
    assert.equal(twice.text, src);
  });

  it("never merges a form the author wrote across lines", () => {
    const src = `fn f(o: Option[i32]) -> i32 {
  let Some(v) = o else {
    return -1;
  };
  v
}
`;
    const once = formatResult(src);
    assert.equal(once.text, src);
  });
});
