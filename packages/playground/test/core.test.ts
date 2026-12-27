import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import * as api from "@play-rho/compiler";
import {
  BOUND_HOST_GROUPS,
  compileProgram,
  executeProgram,
  formatValue,
  runProgram,
} from "../src/core.js";

describe("runProgram", () => {
  it("runs a program and reports its value, module size and heap state", async () => {
    const result = await runProgram(api, "fn main() -> i32 {\n  6 * 7\n}\n");
    assert.equal(result.ok, true);
    assert.equal(result.value, "42");
    assert.ok((result.wasmBytes ?? 0) > 0);
    assert.equal(result.liveObjects, 0);
    assert.ok((result.compileMs ?? Number.NaN) >= 0);
  });

  it("returns i64 values exactly, beyond what a JS number can hold", async () => {
    const result = await runProgram(api, "fn main() -> i64 {\n  9007199254740993i64\n}\n");
    assert.equal(result.value, "9007199254740993");
  });

  it("reports type errors with 1-based line and column", async () => {
    const source = "fn main() -> i32 {\n  let x: i32 = \"text\";\n  x\n}\n";
    const result = await runProgram(api, source);
    assert.equal(result.ok, false);
    assert.equal(result.diagnostics.length, 1);
    const diagnostic = result.diagnostics[0]!;
    assert.equal(diagnostic.severity, "error");
    assert.equal(diagnostic.line, 2);
    assert.ok(source.slice(diagnostic.start, diagnostic.end).includes('"text"'));
    assert.ok(diagnostic.message.includes("expected 'i32'"));
  });

  it("carries the compiler's family code on each diagnostic", async () => {
    // A checker family code (E0215: match patterns) and a parser code (E0100)
    // both ride through to the display layer, so the problems list can badge
    // them.
    const match = await runProgram(
      api,
      "enum E { A, B }\nfn pick(e: E) -> i32 {\n  match e {\n    E.A => 1,\n  }\n}\nfn main() -> i32 {\n  pick()\n}\n",
    );
    assert.equal(match.ok, false);
    const exhaustive = match.diagnostics.find((d) => d.message.includes("not exhaustive"));
    assert.equal(exhaustive?.code, "E0215");
    const parse = await runProgram(api, "fn main() -> i32 { let = 3; }\n");
    assert.equal(parse.ok, false);
    assert.equal(parse.diagnostics.some((d) => d.code === "E0100"), true);
  });

  it("points a deferred-binding read error at the read, on the right line", async () => {
    const source = "fn main() -> i32 {\n  let x: i32;\n  x\n}\n";
    const result = await runProgram(api, source);
    assert.equal(result.ok, false);
    const diagnostic = result.diagnostics.find((d) => d.message.includes("not assigned yet"));
    assert.ok(diagnostic !== undefined, `the use-before-assignment error surfaces: ${result.diagnostics.map((d) => d.message).join(" | ")}`);
    assert.equal(diagnostic.severity, "error");
    assert.equal(diagnostic.line, 3, "the error sits on the read, not the declaration");
    assert.equal(source.slice(diagnostic.start, diagnostic.end), "x");
  });

  it("points an ambiguous overload call at the whole call expression", async () => {
    const source = "fn f(a: i32) -> i32 { 1 }\nfn f(a: i64) -> i32 { 2 }\nfn main() -> i32 { f(1) }\n";
    const result = await runProgram(api, source);
    assert.equal(result.ok, false);
    const diagnostic = result.diagnostics.find((d) => d.message.includes("is ambiguous between"));
    assert.ok(diagnostic !== undefined, `the ambiguity error surfaces: ${result.diagnostics.map((d) => d.message).join(" | ")}`);
    assert.equal(diagnostic.line, 3);
    assert.equal(source.slice(diagnostic.start, diagnostic.end), "f(1)");
    assert.ok(diagnostic.message.includes("'f(i32) -> i32' and 'f(i64) -> i32'"));
  });

  it("reports a WebAssembly trap as a runtime error", async () => {
    const result = await runProgram(api, "fn main() -> i32 {\n  let zero = 0;\n  7 / zero\n}\n");
    assert.equal(result.ok, false);
    // The trap record decodes to the CLI's words, and the record's offset
    // resolves against the source this run compiled.
    assert.match(result.runtimeError ?? "", /integer division fault \(divisor 0\) at 3:3/);
    assert.equal(result.noMain, undefined);
  });

  it("explains when the program has no main function", async () => {
    const result = await runProgram(api, "fn helper() -> i32 {\n  1\n}\n");
    assert.equal(result.ok, false);
    assert.equal(result.noMain, true);
    assert.deepEqual(result.diagnostics, []);
  });

  it("leaves no object alive once collections go out of scope", async () => {
    const result = await runProgram(
      api,
      [
        "fn main() -> i32 {",
        "  let mut names: Array[string] = Array.new();",
        "  names.push(\"rho\");",
        "  let mut scores: Map[string, i32] = Map.new();",
        "  scores.set(\"rho\", 4);",
        "  names.len() + scores.len()",
        "}",
        "",
      ].join("\n"),
    );
    assert.equal(result.value, "2");
    assert.equal(result.liveObjects, 0);
  });
});

describe("formatValue", () => {
  it("prints bigint, unit, number and NaN readably", () => {
    assert.equal(formatValue(42n), "42");
    assert.equal(formatValue(undefined), "()");
    assert.equal(formatValue(1.5), "1.5");
    assert.equal(formatValue(Number.NaN), "NaN");
  });
});

describe("the built-in host clock on the page's run path", () => {
  it("a clock-reading program runs: the rho_clock externs bind without any flag", async () => {
    const source = `extern "rho_clock" fn monotonicMs() -> f64;
extern "rho_clock" fn wallEpochMs() -> f64;

fn main() -> i32 {
  let t0 = monotonicMs();
  let t1 = monotonicMs();
  println("\${t1 >= t0}");
  println("\${wallEpochMs() > 0.0}");
  0
}
`;
    const compiled = compileProgram(api, source);
    assert.equal(compiled.ok, true, compiled.diagnostics.map((d) => d.message).join("; "));
    const result = await executeProgram(compiled.wasm!, undefined, source);
    assert.equal(result.ok, true, result.runtimeError);
    assert.equal(result.printed, "true\ntrue\n");
    assert.equal(result.liveObjects, 0);
  });

  it("a rho_clock extern the default pair does not cover fails, naming the pair", async () => {
    const source = `extern "rho_clock" fn ticks() -> f64;

fn main() -> i32 {
  let t = ticks();
  0
}
`;
    const compiled = compileProgram(api, source);
    assert.equal(compiled.ok, true);
    const result = await executeProgram(compiled.wasm!, undefined, source);
    assert.equal(result.ok, false);
    assert.match(result.runtimeError!, /rho_clock/);
  });
});

describe("the std picker's capability marking law (BOUND_HOST_GROUPS)", () => {
  // The std picker badges every unit the browser playground cannot run,
  // against this constant (core.ts's BOUND_HOST_GROUPS — the set
  // hostRunOptions binds). The set's shape is pinned in the capabilities
  // tool's fast suite; these pins hold the RUN behavior to it over the real
  // std units: a bound group's unit runs through the page's own execute
  // path, an unbound group's unit refuses at instantiate naming the group —
  // exactly the failure the badge warns about before the click.
  const stdDir = fileURLToPath(new URL("../../../../packages/std/src/", import.meta.url));
  // The probe compiles outside the std package's own tree: a file under the
  // package's directory would meet the scope-root ambiguity guard (the
  // importing file's directory and the dependency root share a tree), and
  // the resolver answers a route only when the two stand apart.
  const probeDir = mkdtempSync(join(tmpdir(), "rho-pg-probe-"));
  const stdScopes = [
    {
      dir: probeDir,
      dependencies: [{ name: "std", root: stdDir }],
    },
  ];
  const stdProjectWasm = (source: string): Uint8Array => {
    const project = api.compileProject(source, {
      path: join(probeDir, "pg-binding-probe.rho"),
      resolve: (p, importingFile) => {
        // A rooted candidate (the dependency roots' spellings) reads as
        // itself; a relative one resolves against the importing file.
        const target = p.startsWith("/") ? p : join(dirname(importingFile), p);
        try {
          return readFileSync(target, "utf8");
        } catch {
          return null;
        }
      },
      scopes: stdScopes,
    });
    if (!project.result.ok || project.result.wasm === undefined) {
      throw new Error(`the probe does not compile: ${project.result.diagnostics.map((d) => d.message).join("; ")}`);
    }
    return project.result.wasm;
  };

  it("names exactly the groups a page-side run binds", () => {
    assert.deepEqual(
      [...BOUND_HOST_GROUPS].sort(),
      ["rho_canvas", "rho_clock", "rho_env", "rho_fetch", "rho_process", "rho_webaudio"],
    );
  });

  it("the recorded net answers an async fetch example's shape through the page run path", async () => {
    // The same program shape examples/async-timeout.rho runs: the
    // recorded group serves the greeting page, the delivery lands after
    // main's frame returned, and the run reports zero live objects.
    const wasm = stdProjectWasm(
      [
        'extern "rho_fetch" async fn fetch(url: string) -> string;',
        "",
        "fn main() -> i32 {",
        '  fetch("https://rho.example/greeting", fn(r: Result[string, JsError]) -> unit {',
        "    match r {",
        '      Ok(v) => println("got ${v}"),',
        '      Err(_) => println("err"),',
        "    }",
        "  });",
        "  0",
        "}",
      ].join("\n"),
    );
    const result = await executeProgram(new Uint8Array(wasm));
    assert.equal(result.ok, true, result.runtimeError);
    assert.equal(result.printed, "got hello from the recorded net\n");
    assert.equal(result.liveObjects, 0);
  });

  it("the awaited missing page's rejection arrives with the run's end sweep", async () => {
    // The `await` half of examples/async-timeout.rho's contract: the
    // unrecorded page's ticket stays pending through main's turns, the
    // run's end sweep settles it with a rejection, and the Err arm runs
    // then — the page run printing exactly the recorded contract's line.
    const wasm = stdProjectWasm(
      [
        'extern "rho_fetch" async fn fetch(url: string) -> string;',
        "",
        "async fn show(url: string) {",
        "  let r = await fetch(url);",
        "  match r {",
        '    Ok(v) => println("await: got ${v}"),',
        '    Err(_) => println("await: refused — no recorded page by that name"),',
        "  }",
        "}",
        "",
        "fn main() {",
        '  show("https://rho.example/missing");',
        "}",
      ].join("\n"),
    );
    const result = await executeProgram(new Uint8Array(wasm));
    assert.equal(result.ok, true, result.runtimeError);
    assert.equal(
      result.printed,
      "await: refused — no recorded page by that name\n",
    );
    assert.equal(result.liveObjects, 0, "the sweep leaves nothing alive");
  });

  it("a clock unit's run goes through: the group is bound", async () => {
    const wasm = stdProjectWasm(
      `import "std/clock";\nfn main() -> i32 {\n  let _ = clock.now();\n  0\n}\n`,
    );
    const result = await executeProgram(new Uint8Array(wasm));
    assert.equal(result.ok, true, result.runtimeError);
    assert.equal(result.value, "0");
    assert.equal(result.liveObjects, 0);
  });

  it("a securerandom unit's run refuses at instantiate, naming the unbound group", async () => {
    const wasm = stdProjectWasm(
      `import "std/securerandom";\nfn main() -> i32 {\n  let _ = securerandom.secureBytes(4);\n  0\n}\n`,
    );
    const result = await executeProgram(new Uint8Array(wasm));
    assert.equal(result.ok, false, "the unbound group must refuse, not run");
    assert.match(result.runtimeError!, /rho_securerandom/);
  });
});
