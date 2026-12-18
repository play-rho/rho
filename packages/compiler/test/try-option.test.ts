import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * `?` on `Option[T]` in an Option-returning function: the same-kind ride.
 * Some(v) unwraps to v, None early-returns None — the Result lowering's
 * twin with no From involvement and no cross-kind bridge: an Option in a
 * Result-returning function (and the reverse) stays refused, the message
 * naming both kinds.
 */

async function runMain(source: string): Promise<{ stdout: string; ret: unknown; liveObjects: number }> {
  const compiled = compile(source);
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  assert.ok(
    compiled.rcVerify?.ok,
    `RC balance failed: ${JSON.stringify(compiled.rcVerify?.diagnostics)}`,
  );
  let stdout = "";
  const instance = await instantiateRho(compiled.wasm.slice(), (text, fd) => {
    if (fd === 1) stdout += text;
  });
  const ret = (instance.exports.main as () => unknown)();
  const liveObjects = (instance.exports["__rho_live_objects"] as () => number)();
  return { stdout, ret, liveObjects };
}

function errorsOf(source: string): string[] {
  return check(source).diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
}

describe("? on Option: the same-kind ride", () => {
  it("Some unwraps to the payload, None early-returns None (scalar payload)", async () => {
    const { stdout, liveObjects } = await runMain(`
      fn find(xs: Array[i32], v: i32) -> Option[i32] {
        for i, x in xs {
          if x == v { return Some(i); }
        }
        Option::None
      }

      fn spell(xs: Array[i32]) -> Option[string] {
        let i = find(xs, 3)?;
        Some("at \${i}")
      }

      fn main() -> i32 {
        println(spell([1, 3, 5]).unwrapOr("no"));
        println(spell([1, 2, 4]).unwrapOr("no"));
        0
      }
    `);
    assert.equal(stdout, "at 1\nno\n");
    assert.equal(liveObjects, 0);
  });

  it("a heap payload moves through the ride with the ordinary RC discipline", async () => {
    const { stdout, liveObjects } = await runMain(`
      fn key(raw: Option[string]) -> Option[string] {
        let s = raw?;
        Some(s)
      }

      fn main() -> i32 {
        println(key(Some("alpha")).unwrapOr("none"));
        println(key(Option::None).unwrapOr("none"));
        0
      }
    `);
    assert.equal(stdout, "alpha\nnone\n");
    assert.equal(liveObjects, 0);
  });

  it("nested Option[Option[T]]: one ? peels exactly one layer", async () => {
    const { stdout, liveObjects } = await runMain(`
      fn peel(v: Option[Option[i32]]) -> Option[i32] {
        let inner = v?;
        inner
      }

      fn main() -> i32 {
        println("\${peel(Some(Some(7))).unwrapOr(-1)}");
        println("\${peel(Some(Option::None)).unwrapOr(-1)}");
        println("\${peel(Option::None).unwrapOr(-1)}");
        0
      }
    `);
    assert.equal(stdout, "7\n-1\n-1\n");
    assert.equal(liveObjects, 0);
  });

  it("rides beside Result's ? in different functions of one file", async () => {
    const { stdout, liveObjects } = await runMain(`
      fn half(v: i32) -> Result[i32, string] {
        if v % 2 != 0 { return Result::Err("odd"); }
        Result::Ok(v / 2)
      }

      fn first(ss: Array[Option[string]]) -> Option[string] {
        if ss.len() == 0 { return Option::None; }
        let s = ss[0]?;
        Some(s)
      }

      fn main() -> i32 {
        println(first([Some("alpha"), Option::None]).unwrapOr("none"));
        println(first([]).unwrapOr("none"));
        match half(8) {
          Result::Ok(v) => println("half \${v}"),
          Result::Err(e) => println("err \${e}"),
        }
        0
      }
    `);
    assert.equal(stdout, "alpha\nnone\nhalf 4\n");
    assert.equal(liveObjects, 0);
  });

  it("the None path's early return releases the operand's payload (leak-free at depth)", async () => {
    const { stdout, liveObjects } = await runMain(`
      fn gate(n: i32) -> Option[string] {
        let s = "payload-\${n}";
        if n < 0 { return Option::None; }
        let kept = Some(s)?;
        Some(kept)
      }

      fn main() -> i32 {
        println(gate(3).unwrapOr("none"));
        println(gate(-4).unwrapOr("none"));
        0
      }
    `);
    assert.equal(stdout, "payload-3\nnone\n");
    assert.equal(liveObjects, 0);
  });

  it("? on Option in a Result-returning function is refused, both kinds named", () => {
    assert.deepEqual(errorsOf(`
      fn f() -> Result[i32, string] {
        let v = Some(5)?;
        Result::Ok(v)
      }
      fn main() -> i32 { 0 }
    `), [
      "operator '?' on 'Option[i32]' needs a function returning Option[R] — this function returns 'Result[i32, string]'; '?' does not convert between Option and Result",
    ]);
  });

  it("? on Result in an Option-returning function is refused, both kinds named", () => {
    assert.deepEqual(errorsOf(`
      fn f() -> Option[i32] {
        let v = Result::Ok(5)?;
        Some(v)
      }
      fn main() -> i32 { 0 }
    `), [
      "operator '?' on 'Result[i32, i32]' needs a function returning Result[_, E] — this function returns 'Option[i32]'; '?' does not convert between Option and Result",
    ]);
  });

  it("? on Option outside any Option-returning function names what the function returns", () => {
    assert.deepEqual(
      errorsOf("fn main() -> i32 { let v = Some(5)?; v }"),
      ["operator '?' on 'Option[i32]' needs a function returning Option[R] — this function returns 'i32'"],
    );
  });

  it("an operand that is neither Result nor Option keeps the pointed operand message", () => {
    assert.deepEqual(
      errorsOf("fn main() -> i32 { let x = 5?; x }"),
      ["operator '?' requires a Result[T, E] or Option[T] value, found 'i32'"],
    );
  });
});
