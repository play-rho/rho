/**
 * `rho externs from` (item 85): the TypeScript → rho declaration generator.
 * Each test starts the built CLI the way a user does, against a recorded
 * `.d.ts` in a scratch directory.
 *
 * Pinned here: the generated declarations compile and the members round-trip
 * against the item-80 test host (the typed externs layer instantiates the
 * compiled module, the binding implements the doors the generated file
 * spells — constructor, methods, accessors, a static, a callback crossing
 * in, handles crossing both ways, leak-free); a member the boundary mapping
 * cannot carry is skipped and named; the selection (`-- members`) takes
 * exactly the named declarations and refuses an unknown one; the generated
 * file is in the formatter's own shape; the namespace and the destination
 * follow the documented defaults.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI from inside `dir`. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-externs-from-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The recorded .d.ts the acceptance reads: a DOM-like host whose members
 * cover every door shape the boundary mapping carries — a constructor, an
 * Option/handle result, methods (one taking a callback, the fn kind), the
 * accessor pair, a readonly property, a static, a top-level function —
 * plus one member outside the boundary set (a Promise result), which the
 * generator must skip and name.
 */
const DEMO_DTS = `export declare class Window {
  constructor(title: string);
  open(title: string, w: number, h: number): Pane;
  peek(): Window | null;
  resize(w: number, h: number): boolean;
  onResize(cb: (w: number, h: number) => number): void;
  get title(): string;
  set title(value: string);
  readonly area: number;
  close(): void;
  fetch(url: string): Promise<string>;
  static defaultTitle(): string;
}
export declare class Pane {
  measure(text: string): number;
}
export declare function spawnWindow(title: string): Window;
`;

/** The project scaffold the default destination (src/externs/) rides. */
function scaffoldProject(dir) {
  writeFileSync(
    join(dir, "rho.toml"),
    `[package]\nname = "extdemo"\nversion = "0.1.0"\n\n[build]\n`,
  );
  mkdirSync(join(dir, "src"), { recursive: true });
}

describe("rho externs from", () => {
  it("generates the doors, skips the unsupported member, and writes a formatted file in a project's src/externs", () =>
    inScratch((dir) => {
      scaffoldProject(dir);
      writeFileSync(join(dir, "demo.d.ts"), DEMO_DTS);
      const gen = rhoIn(dir, "externs", "from", "demo.d.ts", "--ns", "demo");
      assert.equal(gen.status, 0, gen.stderr);
      assert.match(gen.stdout, /wrote src\/externs\/demo\.rho/);
      // The unsupported member is named, with the type that refused.
      assert.match(gen.stdout, /skipped Window\.fetch/);
      assert.match(gen.stdout, /Promise<string>/);
      const text = readFileSync(join(dir, "src", "externs", "demo.rho"), "utf8");
      // Every mapped door is present, in the class body the doors spell.
      assert.match(text, /extern "demo" class Window \{/);
      assert.match(text, /new\(title: string\);/);
      assert.match(text, /fn open\(self, title: string, w: f64, h: f64\) -> Pane;/);
      assert.match(gen.stdout, /skipped Window\.peek/);
      assert.match(gen.stdout, /an Option result is parameter-side only/);
      assert.match(text, /fn resize\(self, w: f64, h: f64\) -> bool;/);
      assert.match(text, /fn onResize\(self, cb: \(f64, f64\) -> f64\);/);
      assert.match(text, /get title\(\) -> string;/);
      assert.match(text, /set title\(value: string\);/);
      assert.match(text, /get area\(\) -> f64;/);
      assert.equal(/set area/.test(text), false, "a readonly property maps as the getter only");
      assert.match(text, /fn close\(self\);/);
      assert.match(text, /static fn defaultTitle\(\) -> string;/);
      assert.match(text, /extern "demo" class Pane \{/);
      assert.match(text, /fn measure\(self, text: string\) -> f64;/);
      assert.match(text, /extern "demo" class Demo \{/);
      assert.match(text, /extern "demo" class Demo \{/);
      assert.match(text, /static fn spawnWindow\(title: string\) -> Window;/);
      assert.equal(/fetch/.test(text), false, "the skipped member generates nothing");
      // The generated file is in the formatter's own shape: fmt --check holds.
      const fmt = rhoIn(dir, "fmt", "--check", "src/externs/demo.rho");
      assert.equal(fmt.status, 0, `fmt --check refused the generated file:\n${fmt.stdout}\n${fmt.stderr}`);
    }));

  it("the generated declarations compile and the members round-trip against the item-80 test host, leak-free", async () =>
    inScratch(async (dir) => {
      scaffoldProject(dir);
      writeFileSync(join(dir, "demo.d.ts"), DEMO_DTS);
      const gen = rhoIn(dir, "externs", "from", "demo.d.ts", "--ns", "demo");
      assert.equal(gen.status, 0, gen.stderr);
      const generated = readFileSync(join(dir, "src", "externs", "demo.rho"), "utf8");
      // The driving program: every door the file spells is called, each
      // result held against the value the host binding answered.
      const program = `${generated}
fn main() -> i32 {
  let mut w = Window.new("main");
  if w.title != "main" { return 1; }
  let pane = w.open("child", 320.0, 240.0);
  if pane.measure("hello") != 5.0 { return 2; }
  if w.resize(800.0, 600.0) != true { return 3; }
  w.onResize(fn(cw: f64, ch: f64) -> f64 { cw + ch });
  if w.area != 480000.0 { return 4; }
  w.title = "renamed";
  if w.title != "renamed" { return 5; }
  if Window.defaultTitle() != "untitled" { return 6; }
  let spawned = Demo.spawnWindow("spawned");
  if spawned.title != "spawned" { return 7; }
  w.close();
  spawned.close();
  0
}
`;
      const { compile, run } = await import("@play-rho/compiler");
      const compiled = compile(program);
      assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
      // The test host (item 80's): the objects live in a Map, the binding
      // implements exactly the doors the generated file spells, and the
      // typed externs layer marshals every crossing. The host-side callback
      // invocations record what the rho side answered.
      const fired = [];
      // The object table itself is the typed externs layer's (its ids ride
      // the module-side handles); the host hands the layer plain objects.
      const keep = (obj) => obj;
      class HostWindow {
        constructor(title) {
          this.title = title;
          this.w = 0;
          this.h = 0;
        }
        open(t, ww, hh) {
          const pane = new HostPane();
          pane.title = t;
          pane.w = ww;
          pane.h = hh;
          return keep(pane);
        }
        resize(w, h) {
          this.w = w;
          this.h = h;
          return this.w * this.h === 480000.0;
        }
        onResize(cb) {
          fired.push(cb(this.w, this.h));
          // The callable's release drops the module-side registration —
          // the host contract every fn crossing carries.
          cb.release();
        }
        close() {}
        static defaultTitle() {
          return "untitled";
        }
      }
      class HostPane {
        constructor() {
          this.title = "";
          this.w = 0;
          this.h = 0;
        }
        measure(text) {
          return text.length;
        }
      }
      const host = {
        "rho_extern_demo": {
          "Window.new": (title) => keep(new HostWindow(title)),
          "Window.open": (self, t, w, h) => self.open(t, w, h),
          "Window.resize": (self, w, h) => self.resize(w, h),
          "Window.onResize": (self, cb) => self.onResize(cb),
          // The accessors' door fields carry the plain property name (the
          // read and the write are two fields in one namespace).
          "Window.title": (self) => self.title,
          "Window.set_title": (self, v) => {
            self.title = v;
          },
          "Window.area": (self) => self.w * self.h,
          "Window.close": (self) => self.close(),
          "Window.defaultTitle": () => HostWindow.defaultTitle(),
          "Pane.measure": (self, text) => self.measure(text),
          "Pane.close": (self) => self.close(),
          "Demo.spawnWindow": (title) => keep(new HostWindow(title)),
        },
      };
      const ran = await run(program, { typedImports: host });
      assert.equal(ran.ok, true, ran.error);
      assert.equal(ran.value, 0, `the program's checks all hold (exit ${ran.value})`);
      // The host callback ran during onResize and carried the pair.
      assert.deepEqual(fired, [1400.0], "the callback crossed IN and answered the pair's sum");
      // The handles are back: the host table holds no live entries.
      const live = (ran.instance.exports["__rho_live_objects"])();
      assert.equal(live, 0, `leak-free: ${live} live objects after the drive`);
    }));

  it("-- members selects exactly the named declarations; an unknown name refuses", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "demo.d.ts"), DEMO_DTS);
      const gen = rhoIn(dir, "externs", "from", "demo.d.ts", "--ns", "demo", "--", "Window", "Pane");
      assert.equal(gen.status, 0, gen.stderr);
      const text = readFileSync(join(dir, "demo.rho"), "utf8");
      assert.match(text, /class Window \{/);
      assert.match(text, /class Pane \{/);
      assert.equal(/spawnWindow/.test(text), false, "an unselected function generates nothing");
      const missing = rhoIn(dir, "externs", "from", "demo.d.ts", "--ns", "demo", "--", "NoSuch");
      assert.equal(missing.status, 2, missing.stderr);
      assert.match(missing.stderr, /'NoSuch' names no exported/);
    }));

  it("outside a project the file lands beside the cwd; --out moves it; a bad package refuses with exit 1", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "demo.d.ts"), DEMO_DTS);
      const gen = rhoIn(dir, "externs", "from", "demo.d.ts", "--ns", "demo");
      assert.equal(gen.status, 0, gen.stderr);
      assert.match(gen.stdout, /wrote demo\.rho/);
      assert.ok((()=>{ try { return readFileSync(join(dir, "demo.rho"), "utf8").length > 0; } catch { return false; } })(), "the default file exists");
      const moved = rhoIn(dir, "externs", "from", "demo.d.ts", "--ns", "demo", "--out", join(dir, "sub", "out.rho"));
      assert.equal(moved.status, 0, moved.stderr);
      assert.match(moved.stdout, /wrote .*sub\/out\.rho/);
      const bad = rhoIn(dir, "externs", "from", "./nothing-here.d.ts");
      assert.equal(bad.status, 1, bad.stderr);
      assert.match(bad.stderr, /no such file/);
      const form = rhoIn(dir, "externs", "demo.d.ts");
      assert.equal(form.status, 2, form.stderr);
      assert.match(form.stderr, /the form is 'rho externs from <pkg>/);
    }));
});
