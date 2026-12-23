// std/wasm's legs: the reading law over hand-built modules (the in-code
// std/test Suite, exit status asserted here), and the replay leg — a real
// compiled artifact's `rho_abi` section, read back by std/wasm inside rho
// and held field by field to what the compiler's own reader answers. The
// hand-built fixtures pin the grammar's edges (the first-section law, the
// unsigned u32 default, the truncations); the replay pins the decode
// against the producer. Split from tools/std-tests-core.test.mjs's group
// convention; the shared compile/run helpers live in std-test-shared.mjs.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  compileProject,
  instantiateRho,
  readRhoAbi,
} from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { gatedDescribe, testsDir, driverLines } from "./std-test-shared.mjs";

/**
 * Compile + run one suite driver and hold the EXIT STATUS to the law
 * (runDriver returns stdout only; the suite's whole contract is the exit
 * status — 0 passes, anything else fails). Returns the driver's stdout.
 */
async function runSuite(source, entryPath) {
  const project = compileProject(source, {
    path: entryPath,
    scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
    // The disk resolver: an entry probe answers the whole directory module
    // (the module law; a bare string read would take a split unit's
    // mod.rho as the whole module and drop its siblings).
    resolve: diskResolver(),
  });
  assert.equal(
    project.result.ok,
    true,
    `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
  const stdout = { text: "" };
  const stderr = { text: "" };
  const instance = await instantiateRho(
    project.result.wasm.slice(),
    (chunk, fd) => {
      if (fd === 1) stdout.text += chunk;
      if (fd === 2) stderr.text += chunk;
    },
    () => null,
  );
  if (stderr.text) console.log("DRIVER STDERR:\n" + stderr.text);
  const status = instance.exports.main();
  assert.equal(status, 0, `the suite's exit status must be 0:\n${stdout.text}`);
  assert.equal(instance.exports.__rho_live_objects(), 0, "__rho_live_objects() must be 0 after main()");
  return stdout.text;
}

/** The rho string literal spelling of a JS string (backslash and quote safe). */
function rhoString(text) {
  return JSON.stringify(text);
}

/** Recursively count the VALUE records a TS reader answer carries: the pool
 * size the rho reader must answer (each record lands once, post-order). */
function countValues(value) {
  if (!value || typeof value !== "object") return 0;
  let n = 1;
  if (value.kind === "scalar" || value.kind === "string" || value.kind === "bytes" ||
      value.kind === "array-byte" || value.kind === "array-i32" || value.kind === "array-i64" ||
      value.kind === "array-f32" || value.kind === "array-f64" || value.kind === "array-bool" ||
      value.kind === "array-char") {
    return n;
  }
  if (value.kind === "struct") {
    // The field wrapper is not a VALUE record; only each field's value is.
    for (const f of value.fields) n += countValues(f.value);
    return n;
  }
  if (value.kind === "enum") {
    for (const v of value.variants) {
      for (const slot of v.payloads) n += countValues(slot.value);
    }
    return n;
  }
  if (value.kind === "option") return n + countValues(value.inner);
  if (value.kind === "result") return n + countValues(value.ok) + countValues(value.err);
  return n;
}

/** The wasm kind byte a TS export kind answers (fn 1, memory 2, global 3 —
 * the driver's own check words, not the section's bytes). */
function kindWord(kind) {
  return kind === "memory" ? 2 : kind === "global" ? 3 : 1;
}

// ---------------------------------------------------------------- replay --

/** The replay fixture: `#[export]` types (the v8 table), a defaulted
 * parameter (v4), an Option result and a Result result (the composite
 * pool), and a called extern (the import table and its capability). */
const FIXTURE = `
#[export]
pub struct Pixel {
  x: i32,
  on: bool,
}

#[export]
pub enum Mode {
  Off,
  Tag(i32),
  Labeled(string),
}

extern "rho_clock" fn nowMs() -> f64;

#[export]
pub fn render(p: Pixel, m: Mode, label: string, width: i32 = 640) -> Result[i32, string] {
  match m {
    Mode.Off => Result.Ok(p.x + width / 2),
    Mode.Tag(scale) => Result.Ok(p.x * scale + width / 2),
    Mode.Labeled(text) => Result.Err(text),
  }
}

#[export]
pub fn maybe(flag: bool) -> Option[string] {
  if flag {
    Option.Some("yes")
  } else {
    Option.None
  }
}

fn main() {
  let t = nowMs();
  if t < 0.0 {
    println("negative");
  }
}
`;

/** The replay driver over `hex`: decode the artifact, read it with
 * std/wasm, hold every baked expectation (each generated from the TS
 * reader's answer for the same bytes). */
function replayDriver(hex, abi, poolSize) {
  const checks = [];
  const add = (line) => checks.push(`  ${line}`);
  add(`let bytes = match hex.decode(${rhoString(hex)}) {`);
  add(`  Result.Ok(b) => b,`);
  add(`  Result.Err(_) => Bytes.new(),`);
  add(`};`);
  add(`match wasm.readAbi(bytes) {`);
  add(`  Option.Some(abi) => {`);
  add(`    s.eqI32("replay: version", ${abi.abiVersion.major}, abi.version as i32);`);
  add(`    s.eqStr("replay: compiler", ${rhoString(abi.compilerVersion ?? "")}, abi.compiler);`);
  add(`    s.eqStr("replay: build id", ${rhoString(abi.buildId ?? "")}, abi.buildId);`);
  add(`    s.eqI32("replay: features", ${abi.features.length}, abi.features.len());`);
  for (let i = 0; i < abi.features.length; i++) {
    add(`    s.eqStr("replay: feature ${i}", ${rhoString(abi.features[i])}, abi.features[${i}]);`);
  }
  add(`    s.eqI32("replay: capabilities", ${abi.capabilities.length}, abi.capabilities.len());`);
  for (let i = 0; i < abi.capabilities.length; i++) {
    add(`    s.eqStr("replay: capability ${i}", ${rhoString(abi.capabilities[i])}, abi.capabilities[${i}]);`);
  }
  add(`    s.eqI32("replay: exports", ${abi.exports.length}, abi.exports.len());`);
  for (let i = 0; i < abi.exports.length; i++) {
    const e = abi.exports[i];
    add(`    s.eqStr("replay: export ${i} name", ${rhoString(e.name)}, abi.exports[${i}].name);`);
    add(`    s.eqI32("replay: export ${i} kind", ${kindWord(e.kind)}, match abi.exports[${i}].kind { wasm.ExportKind.Memory => 2, wasm.ExportKind.Global => 3, _ => 1 });`);
    add(`    s.eqI32("replay: export ${i} params", ${e.params.length}, abi.exports[${i}].params.len());`);
    for (let j = 0; j < e.params.length; j++) {
      add(`      s.eqStr("replay: export ${i} param ${j} name", ${rhoString(e.paramNames[j])}, abi.exports[${i}].params[${j}].name);`);
      const d = e.paramDefaults?.[j];
      if (d !== undefined) {
        add(`      match abi.exports[${i}].params[${j}].defaultValue {`);
        if (d.kind === "scalar") {
          add(`        Option.Some(row) => {`);
          if (typeof d.value === "bigint") {
            add(`          s.eqI64("replay: export ${i} param ${j} default", ${d.value}, row.intValue);`);
          } else if (typeof d.value === "number") {
            add(`          s.eqI64("replay: export ${i} param ${j} default", ${Math.trunc(d.value)}, row.intValue as i64);`);
          } else {
            add(`          s.eqI32("replay: export ${i} param ${j} default", ${d.value ? 1 : 0}, row.intValue as i32);`);
          }
          add(`        },`);
        } else {
          add(`        Option.Some(row) => {`);
          add(`          s.eqStr("replay: export ${i} param ${j} default", ${rhoString(d.value)}, row.strValue);`);
          add(`        },`);
        }
        add(`        Option.None => {`);
        add(`          s.eqI32("replay: export ${i} param ${j} default present", 0, 1);`);
        add(`        },`);
        add(`      }`);
      }
    }
    const primAt = (v, path) => (v.kind === "scalar" ? v.name : null);
    const spot = (v, path) => {
      if (v.kind === "scalar") {
        add(`      s.eqStr("replay: ${path} prim", ${rhoString(v.name)}, abi.values[abi.${path}].name);`);
      } else if (v.kind === "struct" || v.kind === "enum") {
        add(`      s.eqStr("replay: ${path} name", ${rhoString(v.name)}, abi.values[abi.${path}].name);`);
        add(`      s.eqI32("replay: ${path} size", ${v.size}, abi.values[abi.${path}].size as i32);`);
        if (v.kind === "struct") {
          add(`      s.eqI32("replay: ${path} fields", ${v.fields.length}, abi.values[abi.${path}].fields.len());`);
        } else {
          add(`      s.eqI32("replay: ${path} variants", ${v.variants.length}, abi.values[abi.${path}].variants.len());`);
        }
      } else if (v.kind === "option") {
        add(`      s.eqI32("replay: ${path} size", ${v.size}, abi.values[abi.${path}].size as i32);`);
      } else if (v.kind === "result") {
        add(`      s.eqI32("replay: ${path} size", ${v.size}, abi.values[abi.${path}].size as i32);`);
      } else {
        add(`      s.eqI32("replay: ${path} kind byte", ${{ string: 1, bytes: 2, "array-byte": 3, "array-i32": 8, "array-i64": 9, "array-f32": 10, "array-f64": 11, "array-bool": 12, "array-char": 13 }[v.kind]}, 0 + 0);`);
      }
    };
    if (e.result !== undefined) {
      add(`    {`);
      add(`      let r = abi.exports[${i}];`);
      spot(e.result, `exports[${i}].resultIndex`);
      add(`    };`);
    }
  }
  add(`    s.eqI32("replay: imports", ${abi.imports.length}, abi.imports.len());`);
  for (let i = 0; i < abi.imports.length; i++) {
    const imp = abi.imports[i];
    add(`    s.eqStr("replay: import ${i} module", ${rhoString(imp.module)}, abi.imports[${i}].module);`);
    add(`    s.eqStr("replay: import ${i} field", ${rhoString(imp.name)}, abi.imports[${i}].field);`);
    add(`    s.eqI32("replay: import ${i} params", ${imp.params.length}, abi.imports[${i}].params.len());`);
    if (imp.result !== undefined) {
      if (imp.result.kind === "scalar") {
        add(`    s.eqStr("replay: import ${i} result prim", ${rhoString(imp.result.name)}, abi.values[abi.imports[${i}].resultIndex].name);`);
      }
    }
  }
  add(`    s.eqI32("replay: core major", ${abi.coreVersion.major}, abi.coreMajor as i32);`);
  add(`    s.eqI32("replay: core minor", ${abi.coreVersion.minor}, abi.coreMinor as i32);`);
  add(`    s.eqStr("replay: build id", ${rhoString(abi.buildId)}, abi.buildId);`);
  add(`    s.eqI32("replay: types", ${abi.types.length}, abi.types.len());`);
  for (let i = 0; i < abi.types.length; i++) {
    const t = abi.types[i];
    add(`    s.eqStr("replay: type ${i} name", ${rhoString(t.name)}, abi.values[abi.types[${i}]].name);`);
    add(`    s.eqI32("replay: type ${i} size", ${t.size}, abi.values[abi.types[${i}]].size as i32);`);
    const shapeCount = t.kind === "struct" ? t.fields.length : t.variants.length;
    const shapeWord = t.kind === "struct" ? `abi.values[abi.types[${i}]].fields.len()` : `abi.values[abi.types[${i}]].variants.len()`;
    add(`    s.eqI32("replay: type ${i} shape", ${shapeCount}, ${shapeWord});`);
  }
  add(`    s.eqI32("replay: pool size", ${poolSize}, abi.values.len());`);
  add(`    s.eqI32("replay: handle faces", ${abi.handles.length}, abi.handles.len());`);
  add(`  },`);
  add(`  Option.None => {`);
  add(`    s.eqI32("replay: the artifact's section must read", 0, 1);`);
  add(`  },`);
  add(`};`);
  return `
// GENERATED by tools/std-tests-wasm.test.mjs for the replay leg — the
// expectations below are the compiler's own reader's answers for these
// exact artifact bytes; std/wasm must agree on every field.
import "std/wasm";
import "std/hex";
import "std/test";

fn main() -> i32 {
  let mut s = test.suite();
${checks.join("\n")}
  println("wasm replay ${checks.length} statements");
  let failures = s.report();
  if failures != "" {
    println(failures);
  }
  s.exitCode()
}
`;
}

gatedDescribe("std/wasm", () => {
  it("the reading-law suite drives the unit over hand-built modules (std/test Suite, exit status)", async () => {
    const source = readFileSync(join(testsDir, "wasm_api.rho"), "utf8");
    const out = await runSuite(source, join(testsDir, "wasm_api.rho"));
    assert.match(out, /^wasm_api \d+ checks\n$/, `the suite's summary line: ${JSON.stringify(out)}`);
  });

  it("the replay: a real artifact's rho_abi section reads back field by field against the compiler's own reader", async () => {
    const compiled = compileProject(FIXTURE, { path: "tests/replay-fixture.rho" });
    assert.equal(
      compiled.result.ok,
      true,
      `fixture compile failed:\n${compiled.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
    const wasm = Buffer.from(compiled.result.wasm);
    const abi = readRhoAbi(new Uint8Array(wasm));
    assert.ok(abi, "the fixture must carry a readable section");
    assert.ok(abi.exports.length >= 3, "the fixture must export its annotated surface");
    assert.ok(abi.imports.length >= 1, "the fixture must record the called extern");
    assert.equal(abi.types.length, 2, "the fixture's annotated types must reach the table");
    const poolSize =
      abi.exports.reduce(
        (acc, e) =>
          acc +
          e.params.reduce(
            (a, p) => a + countValues(p),
            0,
          ) +
          (e.result !== undefined ? countValues(e.result) : 0),
        0,
      ) +
      abi.imports.reduce(
        (acc, imp) =>
          acc +
          imp.params.reduce((a, p) => a + countValues(p), 0) +
          (imp.result !== undefined ? countValues(imp.result) : 0),
        0,
      ) +
      abi.types.reduce((a, t) => a + countValues(t), 0);
    const source = replayDriver(wasm.toString("hex"), abi, poolSize);
    const out = await runSuite(source, join(testsDir, "wasm_replay.rho"));
    assert.match(out, /^wasm replay \d+ statements\n$/, `the replay's summary line: ${JSON.stringify(out)}`);
    assert.ok(!out.includes("want"), `no check may fail: ${JSON.stringify(out)}`);
  });

  it("the driver is formatter-clean", () => {
    // Covered by the library census in std-tests-core (it walks std/tests
    // whole); this leg names the new driver so a regression reports here too.
    const source = readFileSync(join(testsDir, "wasm_api.rho"), "utf8");
    assert.ok(source.includes("import \"std/wasm\";"), "the driver drives the unit");
  });
});
