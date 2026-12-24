/**
 * Black-box tests of the builtin `dynamic` surface (item 132) over the web
 * glue: a JavaScript value held opaque — the host hands any value over, the
 * module holds it as the [RC][ns][id] record (the same wire the extern
 * handles ride), and the synthesized `dynamic.*` doors (the runtime's own
 * bridge, never a user binding) carry get/has/index/set/call, the JSON
 * form the Show printer prints, and the iterator-protocol entry/step the
 * `for` streaming walk rides. Values come back to the host either through
 * the `observe` callback (a dynamic parameter decodes to the row's own JS
 * value, identity intact) or as an export's dynamic result. Every leg ends
 * leak-free: the bridge's shells are module objects, and each crossing's
 * release pays them back.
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
  "fn main() -> i32 { 0 }",
].join("\n");

/** A fresh host per leg: `load` answers the object, `observe` records the dynamic parameter. */
function freshHost() {
  const observed = [];
  const host = {
    user: { name: "Ada" },
    items: [10, 20, 30],
    calc: { add: (a, b) => a + b },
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
  return { host, observed, options };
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

  it("Show prints the JSON form: the printer and the json() door spell one text", async () => {
    await inScratch(async (dir) => {
      const { options } = freshHost();
      const { app, glueText } = await buildAndLoad(dir, SOURCE, options);
      const form = '{"user":{"name":"Ada"},"items":[10,20,30],"calc":{}}';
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
