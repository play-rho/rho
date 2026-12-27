import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The wide array literal. A literal `[e0, e1, ...]` of width N once lowered
 * to two fresh temporaries per element — a receiver dup plus the element
 * value — so the emitted `main` declared 2N+ wasm locals and carried one
 * capacity-check merge per element. The host's baseline compiler (V8
 * Liftoff) copies its whole cache state at every merge over every declared
 * local: first-call compile memory then grew with N squared, and the fuzz
 * stress draw at width 12,416 (seed 9000002103) crossed multi-GiB on the
 * first `main()` call while every compile-side phase stayed under 200 MB.
 *
 * The cure lowers the literal to ONE receiver/element local pair hoisted
 * above the push loop, re-initialized every element (the exact shape a
 * `while` body's `t = a; push(t, v)` spells, so rc-insert's re-init law
 * already owns the balance). The declared local count stops depending on
 * the width; the merge count stays linear and the host compiles any width
 * inside its normal budget.
 *
 * Three pins hold the law:
 * 1. the shape pin — `main`'s declared wasm locals must not depend on the
 *    width (compile-only, in-process; a regression to per-element temps
 *    fails this assert cheaply, no OOM risk anywhere near the host);
 * 2. the bounded child — the incident shape compiles AND runs in a child
 *    the repo's own watchdog script caps: on the pre-cure lowering the
 *    child dies under its cap (its first-call memory blows past it), the
 *    test reds, and the suite's process never feels it;
 * 3. the semantic pins — safe-width literals (well under the old first-call
 *    threshold) still return the oracle sum and end leak-free, so the cure
 *    never moved a value.
 */

/** The incident draw's width: fuzz stress kind 10, seed 9000002103. */
const INCIDENT_WIDTH = 12416;

/** A safe width for an in-process run: the pre-cure lowering peaked at
 * ~200 MB here, far under any budget the suite lives by. */
const SAFE_WIDTH = 1024;

/** The declared-local bound the cure buys: main carries its own handful of
 * locals plus the hoisted pair (and the loop's locals), independent of the
 * width. The pre-cure shape declared 2N + a handful — two orders past the
 * bound at the incident width. */
const MAIN_LOCALS_BOUND = 64;

/** The generated literal's program: element i is (i * 7) % 100, summed
 * modulo 97 — the stress draw's shape, its value computable in JS. */
function wideLiteralSource(width: number, typed: boolean): string {
  const elems: string[] = [];
  for (let i = 0; i < width; i++) elems.push(String((i * 7) % 100));
  const decl = typed ? `let a: Array[i32] = ` : `let a = `;
  return `fn main() -> i32 {\n  ${decl}[${elems.join(", ")}];\n  let mut acc = 0;\n  for v in a { acc += v; }\n  return acc % 97;\n}\n`;
}

/** The JS oracle of the generated program's return value. */
function oracleReturn(width: number): number {
  let acc = 0;
  for (let i = 0; i < width; i++) acc += (i * 7) % 100;
  return acc % 97;
}

/** main's declared wasm local count, read straight out of the emitted
 * module's code section (the LEB count/type pairs behind the body header).
 * The emitter's local declaration is what the host's baseline compiler
 * sizes its per-merge cache state from — the number the cure pins. main
 * resolves through the export and import sections: its code-section body
 * is its function index minus the imported-function count. */
function mainDeclaredLocals(wasm: Uint8Array): number {
  let p = 8; // magic + version
  const u32 = (): number => {
    let r = 0;
    let s = 0;
    for (;;) {
      const b = wasm[p++]!;
      r |= (b & 0x7f) << s;
      if (!(b & 0x80)) return r >>> 0;
      s += 7;
    }
  };
  const name = (bytes: Uint8Array): string => {
    let out = "";
    for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]!);
    return out;
  };
  let importedFuncs = 0;
  let mainFuncIndex = -1;
  let mainBody = -1;
  const u64 = (): bigint => {
    let r = 0n;
    let s = 0n;
    for (;;) {
      const b = wasm[p++]!;
      r |= BigInt(b & 0x7f) << s;
      if (!(b & 0x80)) return r;
      s += 7n;
    }
  };
  const limits = (): void => {
    const flags = wasm[p++]!;
    u64(); // min
    if (flags & 0x01) u64(); // max
  };
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const size = u32();
    const end = p + size;
    if (id === 2) {
      const count = u32();
      for (let i = 0; i < count; i++) {
        // Skip a length-prefixed name in two steps: u32() advances past the
        // length byte(s), the explicit += skips the bytes. `p += u32()` would
        // lose the length field's own advance (the += adds to the pre-call p).
        const modLen = u32();
        p += modLen;
        const importNameLen = u32();
        p += importNameLen;
        const kind = wasm[p++]!;
        if (kind === 0x00) {
          u32(); // the imported function's type index
          importedFuncs++;
        } else if (kind === 0x01) {
          p++; // the table's reference type
          limits();
        } else if (kind === 0x02) {
          limits();
        } else if (kind === 0x03) {
          p += 2; // the global's valtype + mutability
        } else if (kind === 0x04) {
          p++; // the tag's attribute
          u32(); // the tag's type index
        } else {
          throw new Error(`unexpected import kind ${kind}`);
        }
      }
    } else if (id === 7) {
      const count = u32();
      for (let i = 0; i < count; i++) {
        const nameLen = u32();
        const bytes = wasm.subarray(p, p + nameLen);
        p += nameLen;
        const kind = wasm[p++]!;
        const index = u32();
        if (kind === 0x00 && name(bytes) === "main") mainFuncIndex = index;
      }
    } else if (id === 10) {
      const count = u32();
      for (let i = 0; i < count; i++) {
        const bodySize = u32();
        if (i === mainFuncIndex - importedFuncs) mainBody = p;
        p += bodySize;
      }
    }
    p = end;
  }
  assert.ok(mainFuncIndex !== -1, "a main export expected");
  assert.ok(mainBody !== -1, "main's code body expected");
  p = mainBody;
  const groups = u32();
  let total = 0;
  for (let g = 0; g < groups; g++) {
    total += u32();
    p++; // the type byte
  }
  return total;
}

/** The repo root (the test walks up until the tools directory answers). */
function repoRoot(): string {
  let dir = fileURLToPath(new URL(".", import.meta.url));
  for (;;) {
    if (existsSync(dir + "tools/memwatch.py")) return dir;
    const parent = fileURLToPath(new URL("..", pathToFileURL(dir.endsWith("/") ? dir : dir + "/")));
    if (parent === dir) throw new Error("repo root with tools/memwatch.py not found");
    dir = parent;
  }
}

describe("wide array literals", () => {
  it("main's declared local count does not depend on the literal's width", () => {
    // Compile-only, in-process: the compile side never approached a budget
    // even on the pre-cure lowering (~90 MB here), so this pin reds a shape
    // regression cheaply and safely. The scalar source holds the constant
    // bound outright. The group-element source (an inline enum) holds a
    // half-width bound: its element slot zero-fill hoists everything the
    // literal itself allocates, but the variant construction's payload
    // argument still evaluates into one temp per payload-carrying element —
    // measured N/2 + a constant here (half the elements carry payloads). The
    // bound sits far above that residual and far below the pre-cure shape's
    // 2N + const, so a full regression to per-element temps still reds it.
    const enumLiteral = (width: number): string => {
      const elems: string[] = [];
      for (let i = 0; i < width; i++) elems.push(i % 2 === 0 ? `Opt2.Got(${i % 50})` : "Opt2.Empty");
      return `enum Opt2 { Got(i32), Empty }\nfn main() -> i32 {\n  let xs: Array[Opt2] = [${elems.join(", ")}];\n  let mut acc = 0;\n  for v in xs { match v { Opt2.Got(n) => { acc += n; } Opt2.Empty => { acc += 1; } } }\n  return acc % 97;\n}\n`;
    };
    for (const width of [INCIDENT_WIDTH, 30000]) {
      for (const [label, source, bound] of [
        ["i32", wideLiteralSource(width, true), MAIN_LOCALS_BOUND],
        ["inline-enum group", enumLiteral(width), width + MAIN_LOCALS_BOUND],
      ] as const) {
        const result = compile(source);
        assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
        assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
        const locals = mainDeclaredLocals(result.wasm!);
        assert.ok(
          locals <= bound,
          `main declares ${locals} wasm locals at width ${width} (${label}; bound ${bound}) — ` +
            `the width-proportional temporary shape is back (the host's baseline compiler ` +
            `squares merges x locals into first-call memory; the cure keeps one hoisted ` +
            `receiver/element pair, group slots zero-filled per element)`,
        );
      }
    }
  });

  it("the incident width compiles and runs inside a watchdog-capped child", () => {
    const root = repoRoot();
    const probe = spawnSync("python3", ["--version"], { encoding: "utf8" });
    if (probe.status !== 0) {
      console.log(`SKIP: python3 is not on PATH (status ${probe.status}); the wide-literal ` +
        `bounded-child pin needs the repo's tools/memwatch.py to cap the child`);
      return;
    }
    const compilerUrl = pathToFileURL(fileURLToPath(new URL("../src/index.js", import.meta.url))).href;
    // The child generates its own program (nothing width-sized rides argv,
    // the retention pin's transport lesson), compiles, instantiates, calls
    // main once, and prints the result line the parent asserts.
    const childScript = `
import { compile, instantiateRho } from ${JSON.stringify(compilerUrl)};
const width = ${INCIDENT_WIDTH};
const elems = [];
for (let i = 0; i < width; i++) elems.push(String((i * 7) % 100));
const src = "fn main() -> i32 {\\n  let a: Array[i32] = [" + elems.join(", ") + "];\\n  let mut acc = 0;\\n  for v in a { acc += v; }\\n  return acc % 97;\\n}\\n";
const result = compile(src);
if (!result.ok) {
  console.error("compile failed: " + result.diagnostics.map((d) => d.message).join("; "));
  process.exit(1);
}
if (!result.rcVerify.ok) {
  console.error("RC verify failed");
  process.exit(1);
}
const instance = await instantiateRho(result.wasm.slice(), () => {});
const ret = instance.exports.main();
const live = instance.exports.__rho_live_objects();
process.stdout.write("RESULT:" + JSON.stringify({ ret: Number(ret), live: Number(live) }));
process.exit(0);
`;
    // The cap: the cured child peaks near 200 MB and finishes in well under
    // a second of run; the pre-cure child's first call blew past 1.5 GB in
    // half a second, so the watchdog kills it inside the budget and the
    // failure lands here as a named assert, never as a dead test host.
    const run = spawnSync("python3", [
      root + "tools/memwatch.py", "run",
      "--process-mib", "1024",
      "--tree-mib", "2048",
      "--timeout", "120",
      "--quiet",
      "--", process.execPath, "--input-type=module", "-e", childScript,
    ], { encoding: "utf8", timeout: 180000 });
    assert.equal(
      run.status, 0,
      `the watchdog-capped child did not survive the incident-width literal ` +
        `(exit ${run.status}; a first-call memory breach means the per-element ` +
        `temporary shape is back)\nstdout: ${run.stdout}\nstderr: ${run.stderr}`,
    );
    const line = run.stdout.split("\n").find((l) => l.startsWith("RESULT:"));
    assert.ok(line, `child printed no result line\nstdout: ${run.stdout}\nstderr: ${run.stderr}`);
    const parsed = JSON.parse(line.slice("RESULT:".length)) as { ret: number; live: number };
    assert.equal(parsed.ret, oracleReturn(INCIDENT_WIDTH));
    assert.equal(parsed.live, 0, "the incident program must end leak-free");
  });

  it("safe-width literals still return the oracle sum and end leak-free", async () => {
    for (const typed of [true, false]) {
      const result = compile(wideLiteralSource(SAFE_WIDTH, typed));
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
      assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
      let out = "";
      const instance = await instantiateRho(result.wasm!.slice(), (t) => {
        out += t;
      });
      const main = instance.exports["main"] as () => number;
      const ret = main();
      assert.equal(ret, oracleReturn(SAFE_WIDTH), `typed=${typed}`);
      assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
      assert.equal(out, "");
    }
  });
});
