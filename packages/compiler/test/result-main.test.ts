import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  instantiateRho,
  TRAP_RECORD_ADDR,
  TRAP_KIND_RESULT_ERR,
} from "../src/index.js";

function errorsOf(source: string): string[] {
  return check(source).diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
}

/** Compile with a display path and run main through the text host. */
async function run(source: string, path = "test-result-main.rho"): Promise<{
  stderr: string;
  stdout: string;
  trapped: boolean;
  ret: unknown;
  liveObjects: number;
}> {
  const compiled = compile(source, { path });
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  assert.equal(
    compiled.rcVerify?.ok,
    true,
    `RC balance failed: ${JSON.stringify(compiled.rcVerify?.diagnostics)}`,
  );
  let stderr = "";
  let stdout = "";
  let trapped = false;
  let ret: unknown;
  const instance = await instantiateRho(compiled.wasm.slice(), (text, fd) => {
    if (fd === 2) stderr += text;
    else stdout += text;
  });
  try {
    ret = (instance.exports.main as () => unknown)();
  } catch {
    trapped = true;
  }
  const live = instance.exports["__rho_live_objects"] as () => number;
  return { stderr, stdout, trapped, ret, liveObjects: live() };
}

describe("Result main: the checker's shape law", () => {
  it("admits Result over i32, i64 and unit", () => {
    assert.equal(check("fn main() -> Result[i32, string] { Ok(1) }").ok, true);
    assert.equal(check("fn main() -> Result[i64, string] { Ok(1) }").ok, true);
    assert.equal(check("fn main() -> Result[unit, string] { Ok(()) }").ok, true);
  });

  it("rejects Result ok types outside the statuses main already admits", () => {
    const errs = errorsOf("fn main() -> Result[string, string] { Ok(\"x\") }");
    assert.equal(errs.length, 1, errs.join("; "));
    assert.match(errs[0]!, /Result ok type must be i32, i64 or unit/);
    const errs2 = errorsOf("fn main() -> Result[Array[i32], string] { Ok([1]) }");
    assert.match(errs2[0]!, /Result ok type must be i32, i64 or unit/);
  });

  it("rejects error types nothing can render", () => {
    const errs = errorsOf("fn main() -> Result[i32, Array[i32]] { Err([1]) }");
    assert.equal(errs.length, 1, errs.join("; "));
    assert.match(errs[0]!, /Result error type must be a string, a printable scalar or an enum/);
    const errs2 = errorsOf(`fn main() -> Result[i32, Bytes] {
      Err("x".intoBytes())
    }`);
    assert.match(errs2[0]!, /Result error type must be/);
  });

  it("accepts every printable scalar as the error type", () => {
    assert.equal(check("fn main() -> Result[i32, i64] { Ok(1) }").ok, true);
    assert.equal(check("fn main() -> Result[i32, bool] { Ok(1) }").ok, true);
    assert.equal(check("fn main() -> Result[unit, char] { Ok(()) }").ok, true);
    assert.equal(check("fn main() -> Result[i32, f64] { Ok(1) }").ok, true);
  });

  it("the old law keeps its voice for non-Result shapes", () => {
    const errs = errorsOf("fn main() -> string { \"x\" }");
    assert.match(errs[0]!, /main must take no parameters and return i32, i64, unit or a Result over one of those/);
    assert.equal(
      check("fn main() -> i32 { 0 }").ok,
      true,
    );
    assert.equal(
      check("fn main() { }").ok,
      true,
    );
  });

  it("`?` inside a Result main propagates to the failure epilogue", () => {
    assert.equal(
      check(`fn work(n: i32) -> Result[i32, string] {
        if n > 0 { Ok(n) } else { Err("bad") }
      }
      fn main() -> Result[i32, string] {
        work(1)?;
        work(-1)
      }`).ok,
      true,
    );
  });

  it("an async main refuses with the no-driver law, at the name, E0252", () => {
    // The entry point has no driver for a future answer: the refusal names
    // the callback form the async extern's call spells, and points at the
    // `main` name itself.
    const result = check("async fn main() -> i32 { return 0; }");
    assert.equal(result.ok, false);
    const hit = result.diagnostics.find(
      (d) => d.message === "'main' cannot be 'async' — the entry point has no driver for a future answer: keep 'main' synchronous and start the chain through the callback form (the completion closure the async extern's call spells)",
    );
    assert.ok(hit !== undefined, JSON.stringify(result.diagnostics));
    assert.equal(hit.code, "E0252", "wrong code for the async-main refusal");
    assert.equal(hit.start, 9, "the span opens at 'main'");
    assert.equal(hit.end, 13, "the span closes after 'main'");
  });
});

describe("Result main: the Ok path", () => {
  it("relays the scalar payload as main's value, leak-free", async () => {
    const { trapped, ret, stderr, stdout, liveObjects } = await run(
      `fn work(n: i64) -> Result[i64, string] {
        if n > 0 { Ok(n * 2) } else { Err("negative") }
      }
      fn main() -> Result[i64, string] {
        work(2600)
      }`,
    );
    assert.equal(trapped, false);
    assert.equal(ret, 5200n);
    assert.equal(stderr, "");
    assert.equal(stdout, "");
    assert.equal(liveObjects, 0);
  });

  it("a unit Ok returns nothing and prints nothing", async () => {
    const { trapped, ret, stdout, liveObjects } = await run(
      `fn may(n: i32) -> Result[unit, string] {
        if n >= 0 { Ok(()) } else { Err("negative") }
      }
      fn main() -> Result[unit, string] {
        may(1)?;
        Ok(())
      }`,
    );
    assert.equal(trapped, false);
    assert.equal(ret, undefined);
    assert.equal(stdout, "");
    assert.equal(liveObjects, 0);
  });

  it("an i32 Ok keeps the plain main's exit law (the value, mod 256, is the status)", async () => {
    const { ret } = await run("fn main() -> Result[i32, string] { Ok(300) }");
    assert.equal(ret, 300);
  });
});

describe("Result main: the Err law", () => {
  it("prints one pointed stderr line and ends the run, stdout untouched", async () => {
    const { stderr, stdout, trapped } = await run(
      `fn work(n: i64) -> Result[i64, string] {
        if n > 0 { Ok(n * 2) } else { Err("negative") }
      }
      fn main() -> Result[i64, string] {
        work(-5)?;
        Ok(0)
      }`,
      "example.rho",
    );
    assert.equal(trapped, true);
    // The `?` site is the exit: line 5, column 9, where `work(-5)?` starts.
    assert.equal(stderr, "error: negative at example.rho:5:9\n");
    assert.equal(stdout, "");
  });

  it("an explicit return site points at the return keyword", async () => {
    const { stderr } = await run(
      `fn main() -> Result[i32, string] {
        return Err("no input");
      }`,
    );
    assert.equal(stderr, "error: no input at test-result-main.rho:2:9\n");
  });

  it("the unit-payload main's string Err rides the same epilogue: one stderr line, stdout untouched, trapped", async () => {
    // The composition the Ok-path and enum rows leave between them: a
    // `Result[unit, string]` main failing directly. The exit is the same
    // kind-7 trap with the payload rendered raw (a top-level string stays
    // unquoted), the position is the Err site, and the unit Ok answer's
    // no-print law stays true on the failure path too.
    const { stderr, stdout, trapped, liveObjects } = await run(
      `fn main() -> Result[unit, string] {
        Err("no input")
      }`,
    );
    assert.equal(trapped, true);
    assert.equal(stderr, "error: no input at test-result-main.rho:2:9\n");
    assert.equal(stdout, "");
    assert.equal(liveObjects, 0);
  });

  it("an enum error renders the payload in the Show source shape; the record stays address-free", async () => {
    const { stderr, trapped } = await run(
      `enum Load { Fine, Over(i32) }
      fn main() -> Result[unit, Load] {
        Err(Load.Over(3))
      }`,
    );
    assert.equal(trapped, true);
    // The single-scalar payload renders: `Over(3)`, exactly what `print`
    // gives the same value — not the bare variant name.
    assert.equal(stderr, "error: Over(3) at test-result-main.rho:3:9\n");
  });

  it("an enum error with a string payload renders it quoted, in Show's nested law", async () => {
    const { stderr, trapped } = await run(
      `enum Load { Lost(string) }
      fn main() -> Result[unit, Load] {
        Err(Load.Lost("gone"))
      }`,
    );
    assert.equal(trapped, true);
    // Quoted-nested: the string sits inside the variant's `Name(...)` shape,
    // the same rendering a print of the value gives; a TOP-LEVEL string
    // payload stays raw (the law's other arm, pinned above).
    assert.equal(stderr, 'error: Lost("gone") at test-result-main.rho:3:9\n');
  });

  it("a multi-payload variant renders every payload in the Show source shape", async () => {
    const { stderr, trapped } = await run(
      `enum Load { Bad(i32, string) }
      fn main() -> Result[unit, Load] {
        Err(Load.Bad(3, "x"))
      }`,
    );
    assert.equal(trapped, true);
    assert.equal(stderr, 'error: Bad(3, "x") at test-result-main.rho:3:9\n');
  });

  it("a payloadless variant keeps the bare variant name", async () => {
    const { stderr, trapped } = await run(
      `enum Load { Fine }
      fn main() -> Result[unit, Load] {
        Err(Load.Fine)
      }`,
    );
    assert.equal(trapped, true);
    assert.equal(stderr, "error: Fine at test-result-main.rho:3:9\n");
  });

  it("a struct payload rides the default printer recursively; a user impl wins", async () => {
    const wrapped = await run(
      `struct P { x: i32 }
      enum Load { Wrap(P) }
      fn main() -> Result[unit, Load] {
        Err(Load.Wrap(P { x: 1 }))
      }`,
    );
    assert.equal(wrapped.stderr, "error: Wrap(P { x: 1 }) at test-result-main.rho:4:9\n");
    const user = await run(
      `enum Load { Fine }
      impl Show for Load {
        fn show(self) -> string { "load refused" }
      }
      fn main() -> Result[unit, Load] {
        Err(Load.Fine)
      }`,
    );
    assert.equal(user.stderr, "error: load refused at test-result-main.rho:6:9\n");
  });

  it("an enum no printer can serve keeps the matched variant's name", async () => {
    // `unit` is no Show member, so the error enum has no default printer and
    // no user impl — the honest fallback renders the variant name alone
    // rather than pretending the payload is there.
    const { stderr, trapped } = await run(
      `enum Load { Done(unit) }
      fn main() -> Result[unit, Load] {
        Err(Load.Done(()))
      }`,
    );
    assert.equal(trapped, true);
    assert.equal(stderr, "error: Done at test-result-main.rho:3:9\n");
  });

  it("the trap record carries kind 7, the payload string and the site offset", async () => {
    const compiled = compile(
      `fn main() -> Result[i32, string] {
        Err("no input")
      }`,
      { path: "record.rho" },
    );
    assert.equal(compiled.ok, true);
    const instance = await instantiateRho(compiled.wasm!.slice(), () => {});
    let trapped = false;
    try {
      (instance.exports.main as () => unknown)();
    } catch {
      trapped = true;
    }
    assert.equal(trapped, true);
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const dv = new DataView(memory.buffer);
    assert.equal(dv.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_RESULT_ERR);
    const ptr = dv.getInt32(TRAP_RECORD_ADDR + 4, true);
    assert.ok(ptr > 0, "the record carries the payload string's address");
    const len = dv.getUint32(ptr + 12, true);
    const bytes = new Uint8Array(memory.buffer, ptr + 24, len);
    assert.equal(new TextDecoder().decode(bytes), "no input");
    assert.ok(dv.getInt32(TRAP_RECORD_ADDR + 12, true) > 0, "the record carries the site offset");
  });

  it("a scalar Err payload renders like print", async () => {
    const { stderr } = await run(
      `fn main() -> Result[unit, i64] {
        Err(-42)
      }`,
    );
    assert.equal(stderr, "error: -42 at test-result-main.rho:2:9\n");
  });

  it("the position names the site in main that exits, not where the value was built", async () => {
    // The Err is CONSTRUCTED at pick's line 6 but main's exit is its tail
    // `pick(0)` — line 11, column 9. The line names the exit; the payload
    // names the failure.
    const { stderr } = await run(
      `fn pick(n: i32) -> Result[i32, string] {
        if n < 0 {
          return Err("negative input");
        }
        if n == 0 {
          return Err("zero input");
        }
        Ok(n)
      }
      fn main() -> Result[i32, string] {
        pick(0)
      }`,
    );
    assert.equal(stderr, "error: zero input at test-result-main.rho:11:9\n");
  });
});

describe("Result main: error-type edges", () => {
  it("refuses a struct and a tuple error type, naming the law", () => {
    // Array and Bytes were pinned; the other two non-renderable composite
    // kinds complete the refusal set with the same pointed message.
    const errs = errorsOf(`struct Fail { code: i32 }
      fn main() -> Result[unit, Fail] { Err(Fail { code: 1 }) }`);
    assert.equal(errs.length, 1, errs.join("; "));
    assert.match(errs[0]!, /Result error type must be a string, a printable scalar or an enum, found 'Fail'/);
    const tuple = errorsOf("fn main() -> Result[unit, (i32, i32)] { Err((1, 2)) }");
    assert.match(tuple[0]!, /Result error type must be a string, a printable scalar or an enum, found '\(i32, i32\)'/);
  });

  it("every printable scalar renders like print: bool, char and f64 included", async () => {
    // The spec's rendering law: "<e> renders the way `print` renders a
    // value when E is a printable scalar". Only the i64 spelling ran at
    // runtime; the remaining scalars ride the same formatter.
    const b = await run(`fn main() -> Result[unit, bool] { Err(true) }`);
    assert.equal(b.stderr, "error: true at test-result-main.rho:1:35\n");
    const c = await run(`fn main() -> Result[unit, char] { Err('x') }`);
    assert.equal(c.stderr, "error: x at test-result-main.rho:1:35\n");
    const f = await run(`fn main() -> Result[unit, f64] { Err(-0.5) }`);
    assert.equal(f.stderr, "error: -0.5 at test-result-main.rho:1:34\n");
  });

  it("a builtin generic enum renders its payload too: Option[E] is an enum like any other", async () => {
    // The boundary of the "an enum" arm: Option[..] IS an enum (a builtin
    // instantiation), so the gate admits it and the rendering law gives the
    // payload in the Show source shape — `Some("deep")`, what a print of the
    // same value shows.
    const { stderr, trapped } = await run(
      `fn main() -> Result[unit, Option[string]] {
        Err(Some("deep"))
      }`,
    );
    assert.equal(trapped, true);
    assert.equal(stderr, 'error: Some("deep") at test-result-main.rho:2:9\n');
  });

  it("a generic enum error type renders through its per-instantiation printer", async () => {
    const { stderr, trapped } = await run(
      `enum Wrap[T] { Of(T) }
      fn main() -> Result[unit, Wrap[string]] {
        Err(Wrap.Of("boom"))
      }`,
    );
    assert.equal(trapped, true);
    assert.equal(stderr, 'error: Of("boom") at test-result-main.rho:3:9\n');
  });
});

describe("Result main: the epilogue's Show resolution (mainErrShow)", () => {
  it("resolves the synthesized default for an enum error type", () => {
    const result = check(
      `enum Load { Fine, Over(i32) }
      fn main() -> Result[unit, Load] { Err(Load.Over(3)) }`,
    );
    assert.equal(result.ok, true);
    assert.equal(result.mainErrShow, "Load__show");
    assert.ok(result.functions.has("Load__show"), "the printer is registered like any fn");
  });

  it("a user impl wins and is the resolved function", () => {
    const result = check(
      `enum Load { Fine }
      impl Show for Load {
        fn show(self) -> string { "load refused" }
      }
      fn main() -> Result[unit, Load] { Err(Load.Fine) }`,
    );
    assert.equal(result.ok, true);
    assert.equal(result.mainErrShow, "Load__show");
  });

  it("unset for the scalar and string error types (they render without Show)", () => {
    assert.equal(check(`fn main() -> Result[i32, string] { Err("x") }`).mainErrShow, undefined);
    assert.equal(check(`fn main() -> Result[i32, i32] { Err(1) }`).mainErrShow, undefined);
  });

  it("unset when the enum has no Show member (the fallback renders the variant name)", () => {
    const result = check(
      `enum Load { Done(unit) }
      fn main() -> Result[unit, Load] { Err(Load.Done(())) }`,
    );
    assert.equal(result.ok, true);
    assert.equal(result.mainErrShow, undefined);
  });

  it("unset for a library module without main", () => {
    const result = check(`enum Load { Fine }\nfn work() -> Result[unit, Load] { Err(Load.Fine) }`);
    assert.equal(result.ok, true);
    assert.equal(result.mainErrShow, undefined);
  });
});
