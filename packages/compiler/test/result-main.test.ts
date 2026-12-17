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
    assert.equal(check("fn main() -> Result[i32, string] { Result::Ok(1) }").ok, true);
    assert.equal(check("fn main() -> Result[i64, string] { Result::Ok(1) }").ok, true);
    assert.equal(check("fn main() -> Result[unit, string] { Result::Ok(()) }").ok, true);
  });

  it("rejects Result ok types outside the statuses main already admits", () => {
    const errs = errorsOf("fn main() -> Result[string, string] { Result::Ok(\"x\") }");
    assert.equal(errs.length, 1, errs.join("; "));
    assert.match(errs[0]!, /Result ok type must be i32, i64 or unit/);
    const errs2 = errorsOf("fn main() -> Result[Array[i32], string] { Result::Ok([1]) }");
    assert.match(errs2[0]!, /Result ok type must be i32, i64 or unit/);
  });

  it("rejects error types nothing can render", () => {
    const errs = errorsOf("fn main() -> Result[i32, Array[i32]] { Result::Err([1]) }");
    assert.equal(errs.length, 1, errs.join("; "));
    assert.match(errs[0]!, /Result error type must be a string, a printable scalar or an enum/);
    const errs2 = errorsOf(`fn main() -> Result[i32, Bytes] {
      Result::Err("x".intoBytes())
    }`);
    assert.match(errs2[0]!, /Result error type must be/);
  });

  it("accepts every printable scalar as the error type", () => {
    assert.equal(check("fn main() -> Result[i32, i64] { Result::Ok(1) }").ok, true);
    assert.equal(check("fn main() -> Result[i32, bool] { Result::Ok(1) }").ok, true);
    assert.equal(check("fn main() -> Result[unit, char] { Result::Ok(()) }").ok, true);
    assert.equal(check("fn main() -> Result[i32, f64] { Result::Ok(1) }").ok, true);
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
        if n > 0 { Result::Ok(n) } else { Result::Err("bad") }
      }
      fn main() -> Result[i32, string] {
        work(1)?;
        work(-1)
      }`).ok,
      true,
    );
  });
});

describe("Result main: the Ok path", () => {
  it("relays the scalar payload as main's value, leak-free", async () => {
    const { trapped, ret, stderr, stdout, liveObjects } = await run(
      `fn work(n: i64) -> Result[i64, string] {
        if n > 0 { Result::Ok(n * 2) } else { Result::Err("negative") }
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
        if n >= 0 { Result::Ok(()) } else { Result::Err("negative") }
      }
      fn main() -> Result[unit, string] {
        may(1)?;
        Result::Ok(())
      }`,
    );
    assert.equal(trapped, false);
    assert.equal(ret, undefined);
    assert.equal(stdout, "");
    assert.equal(liveObjects, 0);
  });

  it("an i32 Ok keeps the plain main's exit law (the value, mod 256, is the status)", async () => {
    const { ret } = await run("fn main() -> Result[i32, string] { Result::Ok(300) }");
    assert.equal(ret, 300);
  });
});

describe("Result main: the Err law", () => {
  it("prints one pointed stderr line and ends the run, stdout untouched", async () => {
    const { stderr, stdout, trapped } = await run(
      `fn work(n: i64) -> Result[i64, string] {
        if n > 0 { Result::Ok(n * 2) } else { Result::Err("negative") }
      }
      fn main() -> Result[i64, string] {
        work(-5)?;
        Result::Ok(0)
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
        return Result::Err("no input");
      }`,
    );
    assert.equal(stderr, "error: no input at test-result-main.rho:2:9\n");
  });

  it("an enum error renders the matched variant's name; the record names it for hosts", async () => {
    const { stderr, trapped } = await run(
      `enum Load { Fine, Over(i32) }
      fn main() -> Result[unit, Load] {
        Result::Err(Load::Over(3))
      }`,
    );
    assert.equal(trapped, true);
    assert.equal(stderr, "error: Over at test-result-main.rho:3:9\n");
  });

  it("the trap record carries kind 7, the payload string and the site offset", async () => {
    const compiled = compile(
      `fn main() -> Result[i32, string] {
        Result::Err("no input")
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
    const bytes = new Uint8Array(memory.buffer, ptr + 20, len);
    assert.equal(new TextDecoder().decode(bytes), "no input");
    assert.ok(dv.getInt32(TRAP_RECORD_ADDR + 12, true) > 0, "the record carries the site offset");
  });

  it("a scalar Err payload renders like print", async () => {
    const { stderr } = await run(
      `fn main() -> Result[unit, i64] {
        Result::Err(-42)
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
          return Result::Err("negative input");
        }
        if n == 0 {
          return Result::Err("zero input");
        }
        Result::Ok(n)
      }
      fn main() -> Result[i32, string] {
        pick(0)
      }`,
    );
    assert.equal(stderr, "error: zero input at test-result-main.rho:11:9\n");
  });
});
