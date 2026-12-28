/**
 * The `rho_env` / `rho_process` wasmtime bridges' generation laws, pinned at
 * the unit level: the export name is the field exactly as the module
 * declares it (a qualified std spelling rides whole), the implementation is
 * the field's last `.`-segment, a signature follows the field's kind
 * (counts take no parameter, lengths one, byte reads two), and a field the
 * group does not serve is exported by nothing — wasmtime then refuses the
 * instantiation naming the pair, the loud refusal an unbound extern gets.
 *
 * The end-to-end parity (`rho run --wasmtime` answering the same env reads
 * the in-process engine answers) rides env.test.mjs behind a wasmtime-on-PATH
 * skip; these pins hold on every machine, because the generated text is the
 * bridge's contract with the engine.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const { envBridgeWat, processBridgeWat } = await import("../dist/envbridge.js");

const HERE = fileURLToPath(new URL(".", import.meta.url));

describe("envBridgeWat", () => {
  it("exports one forwarding function per served field, spelled exactly as declared", () => {
    const wat = envBridgeWat(["env.envArgCount"]);
    assert.match(wat, /\(func \(export "env\.envArgCount"\) \(result i32\) \(call \$envArgCount ?\)\)/);
    // The full qualified spelling rides the export name; the after-dot law
    // chose the implementation, visible in the same line.
    assert.equal(wat.split("(func (export ").length - 1, 1, "one field, one export");
  });

  it("a program's own plain declaration exports the plain name", () => {
    const wat = envBridgeWat(["envPairCount"]);
    assert.match(wat, /\(func \(export "envPairCount"\) \(result i32\) \(call \$envPairCount ?\)\)/);
  });

  it("length functions take one i32 and byte reads take two, counts take none", () => {
    const wat = envBridgeWat([
      "env.envArgLen",
      "env.envKeyByte",
      "env.envPairCount",
      "env.envValByte",
    ]);
    assert.match(wat, /\(func \(export "env\.envArgLen"\) \(param i32\) \(result i32\) \(call \$envArgLen \(local\.get 0\) ?\)\)/);
    assert.match(wat, /\(func \(export "env\.envKeyByte"\) \(param i32 i32\) \(result i32\) \(call \$envKeyByte \(local\.get 0\) \(local\.get 1\) ?\)\)/);
    assert.match(wat, /\(func \(export "env\.envValByte"\) \(param i32 i32\) \(result i32\) \(call \$envValByte \(local\.get 0\) \(local\.get 1\) ?\)\)/);
    assert.match(wat, /\(func \(export "env\.envPairCount"\) \(result i32\) \(call \$envPairCount ?\)\)/);
  });

  it("all eight group names generate, each exactly once", () => {
    const fields = [
      "env.envArgCount",
      "env.envArgLen",
      "env.envArgByte",
      "env.envPairCount",
      "env.envKeyLen",
      "env.envKeyByte",
      "env.envValLen",
      "env.envValByte",
    ];
    const wat = envBridgeWat(fields);
    for (const field of fields) {
      assert.equal(
        wat.split(`(export "${field}")`).length - 1,
        1,
        `${field} exports exactly once`,
      );
    }
    assert.equal(wat.split("(func (export ").length - 1, fields.length, "no other exports");
  });

  it("a field the group does not serve is exported by nothing", () => {
    // `env.add` strips to `add`, a name the group does not carry: the export
    // list skips it, and wasmtime refuses the instantiation naming the pair.
    const wat = envBridgeWat(["env.add", "env.envArgCount"]);
    assert.ok(!wat.includes('"env.add"'), "the unserved field exports nothing");
    assert.match(wat, /\(export "env\.envArgCount"\)/, "the served field still exports");
  });

  it("an empty field list yields the body alone, closed as a module", () => {
    const wat = envBridgeWat([]);
    assert.ok(!wat.includes("(func (export "), "no function exports without fields");
    assert.match(wat, /\(module/);
    assert.ok(wat.trimEnd().endsWith(")"), "the module text closes");
  });

  it("every generated module carries the WASI snapshot imports and one exported memory", () => {
    const wat = envBridgeWat(["env.envArgCount"]);
    assert.match(wat, /\(import "wasi_snapshot_preview1" "args_sizes_get"/);
    assert.match(wat, /\(import "wasi_snapshot_preview1" "environ_get"/);
    assert.match(wat, /\(memory \(export "memory"\) 1\)/);
  });
});

describe("processBridgeWat", () => {
  it("procExitHost forwards its status to the engine's proc_exit", () => {
    const wat = processBridgeWat(["process.procExitHost"]);
    assert.match(wat, /\(func \(export "process\.procExitHost"\) \(param i32\) \(call \$proc_exit \(local\.get 0\)\)\)/);
    assert.match(wat, /\(import "wasi_snapshot_preview1" "proc_exit"/);
  });

  it("cancelPoll answers 0: a wasmtime run is never cancelled", () => {
    const wat = processBridgeWat(["process.cancelPoll"]);
    assert.match(wat, /\(func \(export "process\.cancelPoll"\) \(result i32\) \(i32\.const 0\)\)/);
  });

  it("a field the process bridge does not serve exports nothing", () => {
    // armInterrupt is refused by the CLI before any spawn; a hand-spawned
    // engine answers the missing export at instantiate — either way the
    // bridge itself must not pretend to serve it.
    const wat = processBridgeWat(["process.armInterrupt", "process.cancelPoll"]);
    assert.ok(!wat.includes("armInterrupt"));
    assert.match(wat, /\(export "process\.cancelPoll"\)/);
  });

  it("an empty field list yields the body alone and the module closes", () => {
    const wat = processBridgeWat([]);
    assert.ok(!wat.includes("(func (export "), "no function exports; the memory export is not a function");
    assert.match(wat, /\(import "wasi_snapshot_preview1" "proc_exit"/);
    assert.ok(wat.trimEnd().endsWith(")"));
  });
});
