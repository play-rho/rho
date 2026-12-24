/**
 * Black-box tests of the closures-out crossing (item 80): an extern
 * declaration's `fn` parameter hands the host a callable built over the
 * module's `rho_invoke` export, the module-side registration table keeps
 * the closure's environment alive past the call that handed it over, and
 * `release()` drops the registration — the count it answers is the pin.
 * A callable that lives across the host's turns (the microtask leg) is
 * the recorded-host shape the addEventListener acceptance spells: the
 * event fires later, the environment is still there.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { typedExternImports } from "@play-rho/compiler";
import { instantiateModule, wasiStreams } from "@play-rho/runtime";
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
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-web-closures-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Build `source` with --web (+ --dts) into `dir`, then import the glue. */
async function buildAndLoad(dir, source, loadOptions) {
  const rhoFile = join(dir, "mod.rho");
  writeFileSync(rhoFile, source);
  const build = rho("build", rhoFile, "-o", join(dir, "mod.wasm"), "--web", "--dts");
  assert.equal(build.status, 0, `build failed: ${build.stderr}`);
  const glue = await import(pathToFileURL(join(dir, "mod.js")));
  const wasm = readFileSync(join(dir, "mod.wasm"));
  const dts = readFileSync(join(dir, "mod.d.ts"), "utf8");
  return { app: await glue.loadMod(wasm, loadOptions), dts, mod: glue };
}

const LISTENER_SOURCE = [
  'extern "env" fn addEventListener(target: string, cb: (i32) -> string);',
  "",
  "pub fn run() -> i32 {",
  "  let mut hits = 0;",
  '  addEventListener("click", fn(code: i32) -> string {',
  "    hits = hits + code;",
  '    "handled"',
  "  });",
  "  hits",
  "}",
  "",
  "fn main() -> i32 { 0 }",
  "",
].join("\n");

/** A host group that binds the listener without recording it (the load-surface tests). */
function noopHost() {
  return { imports: { env: { addEventListener: () => {} } } };
}

describe("web glue: closures out", () => {
  it("a callable recorded by the host fires later and the environment stays alive", async () => {
    await inScratch(async (dir) => {
      const events = [];
      let app;
      {
        // The recorded-host shape: the host stores the callable and fires it
        // after `run` returned (addEventListener's own law — the event's
        // turn is never the registering call's turn).
        const stored = [];
        ({ app } = await buildAndLoad(dir, LISTENER_SOURCE, {
          imports: {
            env: {
              addEventListener: (target, cb) => {
                stored.push({ target, cb });
              },
            },
          },
        }));
        assert.equal(app.run(), 0, "the registering call runs before any event");
        for (const { target, cb } of stored) {
          events.push({ target, first: cb(4), second: cb(38) });
          events.push({ left: cb.release() });
        }
      }
      assert.deepEqual(events, [
        { target: "click", first: "handled", second: "handled" },
        { left: 0 },
      ]);
      // The environment accumulated 4 + 38 across two host turns; the
      // export answers the same count (run was called before the events,
      // so 0 is its own answer — the count lives in the closure).
      assert.equal(app.liveObjects(), 0, "the released closure and its boxed capture are reclaimed");
    });
  });

  it("release answers the table's remaining entries and is idempotent", async () => {
    await inScratch(async (dir) => {
      const calls = [];
      let app;
      {
        const stored = [];
        ({ app } = await buildAndLoad(dir, LISTENER_SOURCE, {
          imports: {
            env: {
              addEventListener: (_target, cb) => stored.push(cb),
            },
          },
        }));
        app.run();
        const cb = stored[0];
        calls.push(cb.release()); // the one registration drops
        calls.push(cb.release()); // an unknown env is a no-op: the count holds
      }
      assert.deepEqual(calls, [0, 0]);
    });
  });

  it("a closure's Bytes answer crosses as a keepable copy: the host holds it past the result block's free", async () => {
    await inScratch(async (dir) => {
      const source = [
        'extern "env" fn fetchChunk(cb: () -> Bytes);',
        "",
        "pub fn run() -> i32 {",
        "  fetchChunk(fn() -> Bytes {",
        "    let mut b: Bytes = Bytes.new();",
        "    b.push(4);",
        "    b.push(5);",
        "    b.push(6);",
        "    b",
        "  });",
        "  0",
        "}",
        "",
        "pub fn churn() -> i32 {",
        "  let mut t = 0;",
        "  let mut i = 0;",
        "  while i < 200 {",
        "    let a = [i, i + 1];",
        "    t += a[0];",
        "    i += 1;",
        "  }",
        "  return t;",
        "}",
        "",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n");
      const stored = [];
      const { app } = await buildAndLoad(dir, source, {
        imports: {
          env: {
            fetchChunk: (cb) => stored.push(cb),
          },
        },
      });
      assert.equal(app.run(), 0, "the registering call runs");
      assert.equal(stored.length, 1, "the host holds the callable");
      const answer = stored[0]();
      assert.ok(answer instanceof Uint8Array, "the Bytes answer crosses as a Uint8Array");
      // The wrapper freed the result block the moment the answer crossed;
      // churn re-tenants those bytes. The keepable-copy law: the held
      // answer still reads its own bytes — module memory never backs it.
      app.churn();
      assert.deepEqual([...answer], [4, 5, 6], "the held answer survives the result block's free and reuse");
      assert.equal(stored[0].release(), 0, "the release drops the callable's row");
      assert.equal(app.liveObjects(), 0, "the crossings reclaim cleanly");
    });
  });

  it("two registrations of the same closure take two rows; the count tracks each release", async () => {
    await inScratch(async (dir) => {
      const stored = [];
      const counts = [];
      let app;
      {
        ({ app } = await buildAndLoad(dir, LISTENER_SOURCE, {
          imports: {
            env: {
              addEventListener: (_target, cb) => stored.push(cb),
            },
          },
        }));
        // register twice: the export ran once — drive a second crossing by
        // calling run again (a fresh closure each call, so this pins the
        // per-crossing row, not a shared one) — then release both.
        app.run();
        app.run();
        assert.equal(stored.length, 2, "each crossing hands over one callable");
        const first = stored[0](0);
        counts.push(first, stored[0].release(), stored[1].release());
      }
      assert.deepEqual(counts, ["handled", 1, 0]);
    });
  });

  it("the declarations spell the callable's own signature", async () => {
    await inScratch(async (dir) => {
      const { dts } = await buildAndLoad(dir, LISTENER_SOURCE, noopHost());
      assert.match(dts, /"addEventListener"\(target: string, cb: \(p0: number\) => string\): void;/, dts);
    });
  });

  it("the capability list records fn-values and the doors stay off the declared API", async () => {
    await inScratch(async (dir) => {
      const { app, dts } = await buildAndLoad(dir, LISTENER_SOURCE, noopHost());
      // The protocol's own names are the module's doors, never the declared
      // API: the callable the host receives works through them (the first
      // pin fires it), and the surface carries neither the doors nor any
      // rho_* identifier (the .d.ts law).
      assert.equal(typeof app.rho_invoke, "undefined", "rho_invoke is a door, not an API method");
      assert.equal(typeof app.rho_js_release, "undefined", "rho_js_release is a door, not an API method");
      const declared = dts
        .split("\n")
        .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("/*") && !l.trim().startsWith("*"))
        .join("\n");
      assert.doesNotMatch(declared, /\brho_\w+/, "the declarations carry no rho_* identifier");
      // doc --capabilities names the policy (the same section the page documents)
      const doc = rho("doc", join(dir, "mod.rho"), "--capabilities");
      assert.equal(doc.status, 0, doc.stderr);
      assert.match(doc.stdout, /fn-values/, doc.stdout);
    });
  });
});

const REENTRY_SOURCE = [
  'extern "env" fn reenter(cb: (i32) -> i32, depth: i32);',
  "",
  // The recursive call is NOT in tail position (the `1 +` in front of it):
  // the constant-stack tail-call rewrite must not turn this into a loop,
  // or the budget would never charge and the pin would pin nothing.
  "pub fn recurseTo(depth: i32, n: i32) -> i32 {",
  "  if depth >= n { depth } else { 1 + recurseTo(depth + 1, n) }",
  "}",
  "",
  "pub fn run() -> i32 {",
  "  let mut sum = 0;",
  "  reenter(fn(x: i32) -> i32 {",
  "    sum = sum + x;",
  "    sum",
  "  }, 3);",
  "  sum",
  "}",
  "",
  "fn main() -> i32 { 0 }",
  "",
].join("\n");

describe("web glue: the re-entrancy law", () => {
  it("nested entries keep the outer frame's budget; the budget still bites after them", async () => {
    await inScratch(async (dir) => {
      // `pub fn` is the web glue's own export surface — recurseTo rides it
      // without an attribute (an explicit #[export] list would suppress the
      // other pub fns instead of adding this one).
      writeFileSync(join(dir, "mod.rho"), REENTRY_SOURCE);
      const build = rho("build", join(dir, "mod.rho"), "-o", join(dir, "mod.wasm"), "--web");
      assert.equal(build.status, 0, build.stderr);
      const glue = await import(pathToFileURL(join(dir, "mod.js")));
      const wasm = readFileSync(join(dir, "mod.wasm"));
      const seen = [];
      const app = await glue.loadMod(wasm, {
        imports: {
          env: {
            // A callback whose body re-enters: each nested rho_invoke runs
            // on the host's turn, and the OUTER frame's budget must come
            // back when the inner entry returns.
            reenter: (cb, _depth) => {
              seen.push(cb(1));
              seen.push(cb(2));
            },
          },
        },
      });
      assert.equal(app.run(), 3, "the nested entries answered inside the outer call");
      // recurseTo answers n + 1 (the +1 per frame) on a clean budget — the
      // same call the pin below drives to the overflow.
      assert.equal(app.recurseTo(0, 4), 8, "the deep recursion answers normally (n + 1 per frame on top of the base)");
      // The budget still bites a clean entry after the nested ones: deep
      // recursion overflows rho's own budget and traps with the kind-4
      // record — never the engine's bare stack. Under the pre-slice bug
      // the nested entries zeroed the outer frames' charge, the counter
      // went negative, and this call over-recursed into the ENGINE's
      // stack limit instead of rho's record: the KIND is the discriminating
      // pin (the release glue passes the wasm trap through raw, so the
      // record, not the message, is the surface).
      assert.throws(() => app.recurseTo(0, 5_000_000), Error, "deep recursion must trap");
      assert.equal(app.trapState().kind, 4, "the trap is rho's stack-budget record, not an engine overflow");
      // and the module is still usable after the trap: the entry law's
      // clean-up ran, so a fresh call answers normally.
      assert.equal(app.run(), 3);
    });
  });
});

const TYPED_SOURCE = [
  'extern "env" fn fire(cb: (i32) -> string, name: string);',
  "",
  "pub fn run() -> i32 {",
  "  let mut total = 0;",
  '  fire(fn(x: i32) -> string { total = total + x; "tick" }, "timer");',
  "  total",
  "}",
  "",
  "fn main() -> i32 { 0 }",
  "",
].join("\n");

describe("web glue: the convenience layer's callables (typedExternImports)", () => {
  it("instantiateRho's typed import layer hands the host the same callable shape", async () => {
    await inScratch(async (dir) => {
      writeFileSync(join(dir, "mod.rho"), TYPED_SOURCE);
      const build = rho("build", join(dir, "mod.rho"), "-o", join(dir, "mod.wasm"), "--dts");
      assert.equal(build.status, 0, build.stderr);
      const wasmBytes = readFileSync(join(dir, "mod.wasm"));
      const recorded = [];
      const typed = typedExternImports(wasmBytes, {
        env: {
          fire: (cb, name) => {
            recorded.push({ name, tick: cb(7), releaseType: typeof cb.release });
            recorded.push({ left: cb.release() });
          },
        },
      });
      // The raw module imports the exit door (proc_exit); the typed layer
      // covers only the declared externs, so the streams shim rides beside it.
      const wasi = wasiStreams({ write: () => {} });
      const instance = await instantiateModule(wasmBytes, {
        ...typed.imports,
        wasi_snapshot_preview1: wasi,
      });
      typed.attach(instance);
      const result = instance.exports.run();
      assert.deepEqual(recorded, [
        { name: "timer", tick: "tick", releaseType: "function" },
        { left: 0 },
      ]);
      assert.equal(result, 7);
      assert.equal(instance.exports.__rho_live_objects(), 0);
    });
  });
});

// The declaration polish acceptance (item 84's listener leg): the listener
// is a rho closure handed out through item 80's extern-fn door, and the
// event's typed shape is an exported struct the host's generated class
// carries — the host reads the field off the class face and the firing
// crosses it into the closure as the invoke-set value.
describe("web glue: the typed event listener (the declaration polish acceptance)", () => {
  it("a rho closure attaches as an event listener and fires with a typed event's field, clean heap", async () => {
    await inScratch(async (dir) => {
      const source = [
        "#[export]",
        "pub struct Event { key: i32, tag: string }",
        "",
        'extern "env" fn addEventListener(cb: (i32) -> string);',
        "",
        "#[export]",
        "pub fn install() -> i32 {",
        '  let prefix = "handled";',
        '  addEventListener(fn(key: i32) -> string {',
        '    prefix + ":" + "${key}"',
        "  });",
        "  0",
        "}",
        "",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n");
      const stored = [];
      let app;
      let dts;
      {
        ({ app, dts } = await buildAndLoad(dir, source, {
          imports: {
            env: {
              addEventListener: (cb) => {
                stored.push(cb);
              },
            },
          },
        }));
        assert.equal(app.install(), 0, "the registering call runs before any event");
      }
      // The typed event: the exported struct's generated constructor
      // surface (`Event.new`, the value face's class law) builds the
      // payload and its accessors read the fields the listener's
      // signature carries.
      assert.match(dts, /interface ModEventObj \{/, "the generated surface carries the type whole");
      assert.match(dts, /key: number;/, "the typed field's row");
      assert.match(dts, /Event: ModEventCtor;/, "the module surface carries the constructor");
      const ev = app.Event.new({ key: 42, tag: "click" });
      assert.equal(ev.key, 42, "the typed field reads off the instance");
      assert.equal(ev.tag, "click");
      // The firing: the listener's environment (the boxed capture) is alive
      // after install returned — the event's turn is never the registering
      // call's turn.
      const answers = stored.map((cb) => cb(ev.key));
      assert.deepEqual(answers, ["handled:42"], "the listener fires with the typed field");
      ev.free();
      for (const cb of stored) assert.equal(cb.release(), 0, "the registration drops");
      assert.equal(app.liveObjects(), 0, "the instance, the closure and its capture are reclaimed");
    });
  });
});
