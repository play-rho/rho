/**
 * Black-box tests of the builtin `dynamic` surface (item 132) over the web
 * glue: a JavaScript value held opaque — the host hands any value over, the
 * module holds it as the [RC][ns][id] record (the same wire the extern
 * handles ride), and the synthesized `dynamic.*` doors (the runtime's own
 * bridge, never a user binding) carry get/has/index/set/call, the JSON
 * form the Show printer prints, and the iterator-protocol entry/step the
 * `for` streaming walk rides. Values come back to the host either through
 * the `observe` callback (a dynamic parameter decodes to the row's own JS
 * value, identity intact) or as an export's dynamic result. The rich rho
 * values the module sends OUT through the doors (a set's value, a call's
 * arguments) and the values an export returns cross as KEEPABLE JS values —
 * the deep-copy law: module memory never backs them, so the host can hold
 * and iterate them past the call, under churn that re-tenants the blocks
 * they crossed from. Every leg ends leak-free: the bridge's shells are
 * module objects, and each crossing's release pays them back.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { SCRATCH_ROOT } from "./scratch-root.mjs";

const CLI = new URL("../dist/cli.js", import.meta.url).pathname;

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-web-dynamic-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Build `source` with --web (+ --dts) into `dir`, then import the glue. */
async function buildAndLoad(dir, source, loadOptions) {
  const rhoFile = join(dir, "dyn.rho");
  writeFileSync(rhoFile, source);
  const build = rho("build", rhoFile, "-o", join(dir, "dyn.wasm"), "--web", "--dts");
  assert.equal(build.status, 0, `build failed: ${build.stderr}`);
  const glue = await import(pathToFileURL(join(dir, "dyn.js")));
  const wasm = readFileSync(join(dir, "dyn.wasm"));
  const dts = readFileSync(join(dir, "dyn.d.ts"), "utf8");
  return { app: await glue.loadDyn(wasm, loadOptions), dts, glueText: readFileSync(join(dir, "dyn.js"), "utf8") };
}

const SOURCE = [
  'extern "host" fn load() -> dynamic;',
  'extern "host" fn observe(v: dynamic) -> i32;',
  "",
  "pub fn readNested() -> i32 {",
  '  let name = load().get("user").get("name");',
  "  return observe(name);",
  "}",
  "",
  "pub fn callMethod() -> i32 {",
  '  let sum = load().get("calc").call("add", 5, 7);',
  "  return observe(sum);",
  "}",
  "",
  "pub fn hasKey() -> bool {",
  '  return load().has("user");',
  "}",
  "",
  "pub fn hasMissing() -> bool {",
  '  return load().has("nope");',
  "}",
  "",
  "pub fn indexFirst() -> i32 {",
  '  let first = load().get("items").index(0);',
  "  return observe(first);",
  "}",
  "",
  "pub fn setThenGet() -> i32 {",
  "  let d = load();",
  '  d.set("tag", "rho");',
  "  let back = d.get(\"tag\");",
  "  return observe(back);",
  "}",
  "",
  "pub fn passThrough(v: dynamic) -> dynamic {",
  "  return v;",
  "}",
  "",
  "pub fn iterateItems() -> i32 {",
  "  let mut seen = 0;",
  '  for v in load().get("items") {',
  "    observe(v);",
  "    seen += 1;",
  "  }",
  "  return seen;",
  "}",
  "",
  "pub fn showForm() -> string {",
  "  return load().show();",
  "}",
  "",
  "pub fn jsonForm() -> string {",
  "  return load().json();",
  "}",
  "",
  "pub fn storeCollections(v: dynamic) -> i32 {",
  '  v.set("nums", [7, 8, 9]);',
  "  let mut b: Bytes = Bytes.new();",
  "  b.push(1);",
  "  b.push(2);",
  "  b.push(3);",
  '  v.set("bytes", b);',
  '  v.set("words", ["p", "q"]);',
  '  let m: Map[string, i64] = { "k": 3 };',
  '  v.set("map", m);',
  '  let s: Set[string] = { "sv", "sw" };',
  '  v.set("set", s);',
  '  v.set("text", "rho");',
  "  return 0;",
  "}",
  "",
  "pub fn callWithArray(v: dynamic) -> i32 {",
  '  let answer = v.call("takeArray", [4, 5, 6]);',
  "  return observe(answer);",
  "}",
  "",
  "pub fn churn() -> i32 {",
  "  let mut t = 0;",
  "  let mut i = 0;",
  "  while i < 200 {",
  "    let a = [i, i + 1, i + 2];",
  "    t += a[1];",
  "    i += 1;",
  "  }",
  "  return t;",
  "}",
  "",
  "pub fn giveI32Array() -> Array[i32] {",
  "  let a = [1, 2, 3];",
  "  return a;",
  "}",
  "",
  "pub fn giveStrArray() -> Array[string] {",
  '  let a = ["x", "y"];',
  "  return a;",
  "}",
  "",
  "pub fn giveBytes() -> Bytes {",
  "  let mut b: Bytes = Bytes.new();",
  "  b.push(9);",
  "  b.push(8);",
  "  b.push(7);",
  "  return b;",
  "}",
  "",
  "pub fn giveText() -> string {",
  '  return "he";',
  "}",
  "",
  "pub fn giveMap() -> Map[string, i64] {",
  '  let m: Map[string, i64] = { "a": 1, "b": 2 };',
  "  return m;",
  "}",
  "",
  "pub fn giveSet() -> Set[i32] {",
  "  let s: Set[i32] = { 5, 6 };",
  "  return s;",
  "}",
  "",
  "pub fn castLeaf() -> i32 {",
  "  let d = load();",
  '  let r = d.get("count") as? i32;',
  "  match r {",
  "    Result.Ok(v) => { d.set(\"seen\", v); return 1; }",
  "    Result.Err(e) => { d.set(\"seen\", e.message); return 2; }",
  "  }",
  "}",
  "",
  "pub fn castLoop() -> i32 {",
  "  let d = load();",
  "  let mut sum = 0;",
  "  let mut i = 0;",
  "  while i < 25 {",
  '    let r = d.get("count") as? i32;',
  "    match r {",
  "      Result.Ok(v) => { sum += v; }",
  "      Result.Err(_) => { sum -= 1; }",
  "    }",
  "    i += 1;",
  "  }",
  "  return sum;",
  "}",
  "",
  "fn main() -> i32 { 0 }",
].join("\n");

/** A fresh host per leg: `load` answers the object, `observe` records the dynamic parameter. */
function freshHost() {
  const observed = [];
  const taken = [];
  const host = {
    user: { name: "Ada" },
    items: [10, 20, 30],
    count: 7,
    calc: { add: (a, b) => a + b },
    takeArray: (a) => {
      taken.push(a);
      return 0;
    },
  };
  const options = {
    imports: {
      host: {
        load: () => host,
        observe: (v) => {
          observed.push(v);
          return 0;
        },
      },
    },
  };
  return { host, observed, taken, options };
}

describe("web glue: the builtin dynamic (item 132)", () => {
  it("a dynamic reads a nested host object and hands the leaf back by identity", async () => {
    await inScratch(async (dir) => {
      const { host, observed, options } = freshHost();
      const { app } = await buildAndLoad(dir, SOURCE, options);
      assert.equal(app.readNested(), 0, "the module runs the get chain and calls back");
      assert.equal(observed.length, 1, "one observation crossed");
      assert.equal(observed[0], host.user.name, "the leaf crosses as the host's own string, identity intact");
      assert.equal(app.liveObjects(), 0, "the read's shells release cleanly");
    });
  });

  it("a dynamic calls a host method with converted arguments", async () => {
    await inScratch(async (dir) => {
      const { observed, options } = freshHost();
      const { app } = await buildAndLoad(dir, SOURCE, options);
      assert.equal(app.callMethod(), 0);
      assert.deepEqual(observed, [12], "the method received 5 and 7 and its answer crossed back");
      assert.equal(app.liveObjects(), 0, "the call's shells release cleanly");
    });
  });

  it("has answers the host object's own keys", async () => {
    await inScratch(async (dir) => {
      const { observed, options } = freshHost();
      const { app } = await buildAndLoad(dir, SOURCE, options);
      assert.equal(app.hasKey(), true, "has reads the host object's own key");
      assert.equal(app.hasMissing(), false, "a missing key answers false");
      assert.deepEqual(observed, [], "has crosses no dynamic values");
      assert.equal(app.liveObjects(), 0, "the probes release cleanly");
    });
  });

  it("index and set round-trip through the same object table", async () => {
    await inScratch(async (dir) => {
      const { host, observed, options } = freshHost();
      const { app } = await buildAndLoad(dir, SOURCE, options);
      assert.equal(app.indexFirst(), 0);
      assert.deepEqual(observed, [10], "index(0) reads the host array's first element");
      assert.equal(app.setThenGet(), 0);
      assert.deepEqual(observed, [10, "rho"], "the set lands in the host object and get reads it back");
      assert.equal(host.tag, "rho", "the set wrote the host's own object");
      assert.equal(app.liveObjects(), 0, "the mixed sequence releases cleanly");
    });
  });

  it("a dynamic crosses INTO the module as a parameter and out again by identity", async () => {
    await inScratch(async (dir) => {
      const { observed, options } = freshHost();
      const { app } = await buildAndLoad(dir, SOURCE, options);
      assert.equal(app.passThrough("plain"), "plain", "a host string wraps, rides the table, and comes back");
      assert.equal(app.passThrough(42), 42, "a number round-trips unchanged");
      const obj = { n: 1 };
      assert.equal(app.passThrough(obj), obj, "an object crosses as itself, not a copy");
      assert.deepEqual(observed, [], "the pass-through crosses no callback");
      assert.equal(app.liveObjects(), 0, "the parameter crossings release cleanly");
    });
  });

  it("a dynamic iterates a host array through the streaming walk", async () => {
    await inScratch(async (dir) => {
      const { observed, options } = freshHost();
      const { app } = await buildAndLoad(dir, SOURCE, options);
      assert.equal(app.iterateItems(), 3, "the walk yielded the host array's three elements");
      assert.deepEqual(observed, [10, 20, 30], "each element crossed in order, identity intact");
      assert.equal(app.liveObjects(), 0, "the walk's iterator, wrappers and elements release cleanly");
    });
  });

  it("the doors hand rho values the host keeps: every iteration-law kind crosses as a JS iterable, intact past the call", async () => {
    await inScratch(async (dir) => {
      const { options } = freshHost();
      const { app, glueText } = await buildAndLoad(dir, SOURCE, options);
      const box = {};
      assert.equal(app.storeCollections(box), 0, "the module stores its collections through the set doors");
      // Reuse pressure: 200 array allocate/free rounds re-tenant the
      // blocks the stored values crossed from. A stored BORROW would read
      // freed memory here; the keepable copies read their own bytes.
      const churned = app.churn();
      assert.equal(typeof churned, "number", "the churn drive runs");
      assert.ok(ArrayBuffer.isView(box.nums) && box.nums instanceof Int32Array, "the i32 array crosses as the typed array class");
      assert.deepEqual([...box.nums], [7, 8, 9], "the array's elements read intact after the churn");
      assert.ok(box.bytes instanceof Uint8Array, "Bytes crosses as a Uint8Array");
      assert.deepEqual([...box.bytes], [1, 2, 3], "the buffer's bytes read intact after the churn");
      assert.deepEqual(box.words, ["p", "q"], "the string array crosses as a plain array, elements intact");
      assert.ok(box.map instanceof Map, "a Map crosses as the JS Map");
      assert.equal(box.map.get("k"), 3n, "the table's i64 value rides the bigint");
      assert.ok(box.set instanceof Set, "a Set crosses as the JS Set");
      assert.ok(box.set.has("sv") && box.set.has("sw"), "the set's members survive the churn");
      assert.equal(box.text, "rho", "the string crosses as itself");
      for (const name of ["nums", "bytes", "words", "map", "set", "text"]) {
        assert.equal(typeof box[name]?.[Symbol.iterator] === "function" || typeof box[name] === "string", true, `${name} iterates through JS's own protocol`);
      }
      assert.match(glueText, /"copy"\);/, "the door decodes spell the copy mode");
      assert.equal(app.liveObjects(), 0, "the stores release cleanly");
    });
  });

  it("a call argument crosses as a keepable copy: the method's stored answer outlives the call", async () => {
    await inScratch(async (dir) => {
      const { host, taken, options } = freshHost();
      const { app } = await buildAndLoad(dir, SOURCE, options);
      assert.equal(app.callWithArray(host), 0, "the method dispatches through the call door");
      assert.equal(taken.length, 1, "the method received one argument");
      app.churn();
      assert.ok(taken[0] instanceof Int32Array, "the argument crosses as the typed array class");
      assert.deepEqual([...taken[0]], [4, 5, 6], "the stored argument reads intact after the churn");
      assert.equal(app.liveObjects(), 0, "the call's crossings release cleanly");
    });
  });

  it("the leaf conversion reads a typed leaf off the host tree: the Ok arm crosses, the mismatch spells the Err arm's two facts", async () => {
    await inScratch(async (dir) => {
      const { host, options } = freshHost();
      const { app } = await buildAndLoad(dir, SOURCE, options);
      assert.equal(app.castLeaf(), 1, "the count leaf converts under the Ok arm");
      assert.equal(host.seen, 7, "the Ok arm's value crosses through the set door's keepable copy");
      assert.equal(app.liveObjects(), 0, "the conversion's Result tree releases cleanly");
      host.count = "not a number";
      assert.equal(app.castLeaf(), 2, "the mismatch rides the Err arm");
      assert.equal(
        host.seen,
        "rho_extern_js.dynamic.as.i32: parameter 'value' must be an i32 (integer in [-2147483648, 2147483647])",
        "the Err arm carries the boundary's own phrase — the two facts the throws law keeps",
      );
      assert.equal(app.liveObjects(), 0, "the Err tree releases cleanly");
    });
  });

  it("a loop of conversions builds and drops fifty Result trees and stays balanced", async () => {
    await inScratch(async (dir) => {
      const { options } = freshHost();
      const { app } = await buildAndLoad(dir, SOURCE, options);
      assert.equal(app.castLoop(), 175, "twenty-five Ok arms sum the leaf");
      assert.equal(app.liveObjects(), 0, "the loop's trees drop at each binding's scope end");
    });
  });

  it("an export result iterates: every iteration-law kind returned across the boundary is its JS iterable", async () => {
    await inScratch(async (dir) => {
      const { options } = freshHost();
      const { app } = await buildAndLoad(dir, SOURCE, options);
      const nums = app.giveI32Array();
      assert.ok(nums instanceof Int32Array, "Array[i32] crosses as the typed array");
      assert.deepEqual([...nums], [1, 2, 3]);
      const words = app.giveStrArray();
      assert.deepEqual(words, ["x", "y"], "Array[string] crosses as a plain array");
      const bytes = app.giveBytes();
      assert.ok(bytes instanceof Uint8Array, "Bytes crosses as a Uint8Array");
      assert.deepEqual([...bytes], [9, 8, 7]);
      assert.equal(app.giveText(), "he", "a string crosses as itself");
      const map = app.giveMap();
      assert.ok(map instanceof Map, "a Map crosses as the JS Map");
      assert.equal(map.get("a"), 1n);
      assert.equal(map.get("b"), 2n);
      const set = app.giveSet();
      assert.ok(set instanceof Set, "a Set crosses as the JS Set");
      assert.equal(set.size, 2, "the set carries both members");
      // The copies are keepable: churn re-tenants the blocks they crossed
      // from, and every held answer still reads its own values.
      app.churn();
      assert.deepEqual([...nums], [1, 2, 3], "the held array copy survives the churn");
      assert.deepEqual([...bytes], [9, 8, 7], "the held buffer copy survives the churn");
      assert.deepEqual(words, ["x", "y"], "the held string array survives the churn");
      assert.equal(app.liveObjects(), 0, "the exports release cleanly");
    });
  });

  it("Show prints the JSON form: the printer and the json() door spell one text", async () => {
    await inScratch(async (dir) => {
      const { options } = freshHost();
      const { app, glueText } = await buildAndLoad(dir, SOURCE, options);
      const form = '{"user":{"name":"Ada"},"items":[10,20,30],"count":7,"calc":{}}';
      assert.equal(app.showForm(), form, "the Show printer prints stringify's own face (a function-valued property drops, its object stays)");
      assert.equal(app.jsonForm(), form, "the json() door answers the same text");
      assert.match(glueText, /dynamicJsonOf/, "the glue binds the runtime's JSON spelling");
      assert.equal(app.liveObjects(), 0, "the reads release cleanly");
    });
  });

  it("the bridge doors are the runtime's own surface, never user bindings", async () => {
    await inScratch(async (dir) => {
      const { options } = freshHost();
      const { app, glueText, dts } = await buildAndLoad(dir, SOURCE, options);
      assert.equal(app.readNested(), 0, "the module loads with the doors bound beside the host's own import");
      assert.equal(app.liveObjects(), 0);
      assert.match(glueText, /DYNAMIC_BRIDGE/, "the generated glue carries the bridge table");
      assert.ok(!glueText.includes("dynamic.to."), "no leaf-conversion door ships in the bridge");
      assert.ok(!dts.includes("rho_extern_js"), "the declarations name no rho_extern_js host group");
    });
  });

  it("the declarations spell dynamic values unknown both ways", async () => {
    await inScratch(async (dir) => {
      const { options } = freshHost();
      const { dts } = await buildAndLoad(dir, SOURCE, options);
      assert.match(dts, /passThrough\(v: unknown\): unknown;/, "a dynamic parameter and result spell unknown");
      assert.match(dts, /"observe"\(v: unknown\): number;/, "the host interface spells the crossing parameter unknown");
      assert.match(dts, /readNested\(\): number;/, "the plain i32 result keeps its own spelling");
    });
  });
});
