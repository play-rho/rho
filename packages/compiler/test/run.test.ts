/**
 * The one-call `run` helper: compile + instantiate + main() with the full
 * host, judged the way `rho run` is — exit status law, stdout/stderr
 * capture, stdin service, externs through `imports`, the clock bound without
 * a flag, the oom hook derived from the build options, and every failure
 * carrying its one-line reason (locations included).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { run } from "../src/index.js";

describe("run: the happy paths", () => {
  it("compiles, runs main and reports the truncated exit status", async () => {
    const ran = await run("fn main() -> i32 { 7 }");
    assert.equal(ran.ok, true);
    assert.equal(ran.exit, 7);
    assert.equal(ran.value, 7);
    assert.equal(ran.stdout, "");
    assert.equal(ran.stderr, "");
    assert.deepEqual(ran.diagnostics, []);
    assert.ok(ran.wasm instanceof Uint8Array);
    assert.ok(ran.instance instanceof WebAssembly.Instance);
    assert.equal(ran.error, undefined);
  });

  it("truncates to the low byte like proc_exit does, and hands the untruncated value", async () => {
    const ran = await run("fn main() -> i32 { 300 }");
    assert.equal(ran.exit, 44); // 300 & 255
    assert.equal(ran.value, 300);
    const negative = await run("fn main() -> i32 { -1 }");
    assert.equal(negative.exit, 255);
    assert.equal(negative.value, -1);
  });

  it("collects stdout and stderr by fd", async () => {
    const ran = await run(`
      fn main() -> i32 {
        println("out one");
        eprintln("err one");
        print("out two");
        0
      }
    `);
    assert.equal(ran.ok, true);
    assert.equal(ran.stdout, "out one\nout two");
    assert.equal(ran.stderr, "err one\n");
  });

  it("serves stdin as one chunk, line by line through readLine()", async () => {
    const ran = await run(
      `
      fn main() -> i32 {
        let first = match readLine() { Option.Some(t) => t, Option.None => "<none>" };
        let second = match readLine() { Option.Some(t) => t, Option.None => "<none>" };
        println("\${first}|\${second}");
        0
      }
    `,
      { stdin: "alpha\nbeta\n" },
    );
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.stdout, "alpha|beta\n");
  });

  it("reads an empty stdin as end of input (None), not a failed instantiation", async () => {
    const ran = await run(
      'fn main() -> i32 { match readLine() { Option.None => { println("end"); 0 }, Option.Some(s) => { println(s); 0 } } }',
    );
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.stdout, "end\n");
  });

  it("a unit main exits 0 with no value", async () => {
    const ran = await run("fn main() { println(\"hi\"); }");
    assert.equal(ran.ok, true);
    assert.equal(ran.exit, 0);
    assert.equal(ran.value, undefined);
    assert.equal(ran.stdout, "hi\n");
  });

  it("the write observer sees every chunk while stdout accumulates", async () => {
    const seen: string[] = [];
    const ran = await run(`fn main() -> i32 { print("a"); eprint("b"); print("c"); 0 }`, {
      write: (text, fd) => seen.push(`${fd}:${text}`),
    });
    assert.equal(ran.ok, true);
    assert.deepEqual(seen, ["1:a", "2:b", "1:c"]);
  });
});

describe("run: the host law", () => {
  it("binds externs through imports, keyed as the import section names them", async () => {
    const ran = await run(
      `
      extern "env" fn scale(n: i32) -> i32;
      fn main() -> i32 { scale(21) }
    `,
      { imports: { env: { scale: (n: number) => n * 2 } } },
    );
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.exit, 42);
  });

  it("a missing extern reports the named pairs, not the engine's loader text", async () => {
    // Only REACHED externs ride the import section, so both are called here.
    const ran = await run(
      `
      extern "env" fn scale(n: i32) -> i32;
      extern "env" fn tag(name: string) -> string;
      fn main() -> i32 {
        println(tag("x"));
        scale(1)
      }
    `,
    );
    assert.equal(ran.ok, false);
    assert.equal(ran.exit, 1);
    assert.ok(ran.error !== undefined);
    assert.match(ran.error, /env\.scale, env\.tag/);
    assert.match(ran.error, /imports option/);
  });

  it("binds the rho_clock clock with no imports at all", async () => {
    const ran = await run(
      `
      extern "rho_clock" fn monotonicMs() -> f64;
      fn main() -> i32 {
        let t = monotonicMs();
        if t < 0.0 { return 1; }
        0
      }
    `,
    );
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.exit, 0);
  });

  it("a rho_clock group in imports replaces the default wholesale", async () => {
    const ran = await run(
      `
      extern "rho_clock" fn monotonicMs() -> f64;
      fn main() -> i32 {
        let t = monotonicMs();
        if t != 1234.0 { return 1; }
        0
      }
    `,
      { imports: { rho_clock: { monotonicMs: () => 1234.0 } } },
    );
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.exit, 0);
  });

  it("binds the oom hook when the build asked for one", async () => {
    const ran = await run(`fn main() -> i32 { 5 }`, { build: { oom: "hook" } });
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.exit, 5);
  });

  it("runs a multi-file project through resolve", async () => {
    const ran = await run(
      `
      import "vector";
      fn main() -> i32 { vector.sum(3, 4) }
    `,
      {
        path: "main.rho",
        resolve(path) {
          return path === "vector.rho" ? "pub fn sum(a: i32, b: i32) -> i32 { a + b }\n" : null;
        },
      },
    );
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.exit, 7);
  });
});

describe("run: the failure law", () => {
  it("reports compile failures through diagnostics alone", async () => {
    const ran = await run("fn main() -> i32 { 1 + }");
    assert.equal(ran.ok, false);
    assert.equal(ran.exit, undefined);
    assert.equal(ran.stdout, "");
    assert.equal(ran.stderr, "");
    assert.ok(ran.diagnostics.some((d) => d.severity === "error"));
    assert.equal(ran.error, undefined);
    assert.equal(ran.wasm, undefined);
    assert.equal(ran.instance, undefined);
  });

  it("a module without main is a named failure, not a crash", async () => {
    const ran = await run("pub fn add(a: i32, b: i32) -> i32 { a + b }");
    assert.equal(ran.ok, false);
    assert.equal(ran.exit, 1);
    assert.match(ran.error!, /does not define a 'main' function/);
    assert.ok(ran.instance instanceof WebAssembly.Instance);
  });

  it("a checked trap carries its text and source location", async () => {
    const ran = await run(
      `
      fn main() -> i32 {
        let xs: Array[i32] = Array.new();
        xs.get(3)
      }
    `,
      { path: "demo.rho" },
    );
    assert.equal(ran.ok, false);
    assert.equal(ran.exit, 1);
    assert.match(ran.error!, /^index 3 out of bounds \(length 0\) at demo\.rho:\d+:\d+$/);
    assert.equal(ran.stdout, "");
    assert.ok(ran.instance instanceof WebAssembly.Instance);
  });

  it("a division fault names the divisor; the location resolves without a path", async () => {
    const ran = await run(
      `
      fn main() -> i32 {
        1 / 0
      }
    `,
    );
    assert.equal(ran.ok, false);
    assert.match(ran.error!, /^integer division fault \(divisor 0\) at \d+:\d+$/);
  });

  it("an assertion carries its message from the string pool", async () => {
    const ran = await run(
      `
      fn main() -> i32 {
        assert(false, "the impossible happened");
        0
      }
    `,
    );
    assert.equal(ran.ok, false);
    assert.match(ran.error!, /^assertion failed: the impossible happened at \d+:\d+$/);
  });

  it("a Result main's Err fails with the payload named and the printed line in stderr", async () => {
    const ran = await run(
      `
      fn main() -> Result[i32, string] {
        Result.Err("the file is missing")
      }
    `,
    );
    assert.equal(ran.ok, false);
    assert.equal(ran.exit, 1);
    assert.match(ran.error!, /main returned Err\('the file is missing'\)/);
    assert.ok(ran.stderr.includes("the file is missing"));
  });

  it("a Result main's Ok completes with the payload as the value", async () => {
    const ran = await run(
      `
      fn main() -> Result[i32, string] {
        Result.Ok(9)
      }
    `,
    );
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.exit, 9);
    assert.equal(ran.value, 9);
  });

  it("a multi-file trap's location resolves to the importing file", async () => {
    const ran = await run(
      `
      import "lib";
      fn main() -> i32 { lib.boom() }
    `,
      {
        path: "main.rho",
        resolve(path) {
          return path === "lib.rho"
            ? "pub fn boom() -> i32 { let xs: Array[i32] = Array.new(); xs.get(9) }\n"
            : null;
        },
      },
    );
    assert.equal(ran.ok, false);
    assert.match(ran.error!, /^index 9 out of bounds \(length 0\) at lib\.rho:\d+:\d+$/);
  });

  it("a compile warning rides a good run in diagnostics", async () => {
    // The naming lint (W0201): an underscore in a function name warns.
    const ran = await run("fn helper_one() -> i32 { 1 }\nfn main() -> i32 { helper_one() }");
    assert.equal(ran.ok, true, ran.error);
    assert.ok(ran.diagnostics.length > 0);
    assert.ok(ran.diagnostics.every((d) => d.severity === "warning"));
  });
});
