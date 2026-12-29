/**
 * The module law's negative and edge matrix: the
 * cross-feature resolution edges the per-feature landings each pinned only
 * one side of. Every pin here states WHAT IS through the real pipeline —
 * a project through the in-memory resolver the disk hosts mirror, with the
 * diagnostic's code asserted wherever a refusal has one:
 *
 * - import spellings: the alias collision's code (E0200), a cycle through
 *   the ROOT file, the root importing itself, an alias spelled over a
 *   core builtin's name (legal per the alias law — the builtin's plain
 *   call sites keep resolving, the module answers qualified);
 * - directory units: deep nesting (plain folders around a directory
 *   module, a sub-module tree inside it, the standalone deep sub-module
 *   speaking the enclosing namespace minus the enclosing entries), and the
 *   case law — the candidates are the probe spelling, the driver never
 *   folds case (an in-memory pin), and on a case-insensitive host the
 *   probe spelling answers a differently-cased file under that spelling
 *   (a real-disk leg, skipped where the host folds nothing);
 * - features x resolution: a cfg'd-out import's unit never resolves (the
 *   resolver is not consulted), its name's use names the variant and the
 *   --features fix; the cross-file variant law — opposite cfg variants of
 *   one shared name in two files of one module are one definition per
 *   build, co-selected duplicates still refuse (E0207), and the target-arm
 *   groups now cover the cross-file shape (E0303, the registry's code for
 *   the target-arm coverage family); contradictory feature values across
 *   two units answer one way per build;
 * - binary dependencies: a link dependency answers its EXACT bare name
 *   ahead of a same-stem local file and ahead of a manifest dependency
 *   (the qualified spelling routes the manifest), aliased spellings bind
 *   it, and bytes that carry no readable rho_abi section — corrupt,
 *   truncated, empty, absent — refuse E0204 instead of crashing.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compile,
  compileProject,
  instantiateRho,
  type ProjectOptions,
  type ProjectScope,
} from "../src/index.js";

/**
 * An in-memory resolver over a map of display path -> source, walking
 * directory modules the way a disk host enumerates them (the same law
 * multi-file.test.ts's helper implements, kept self-contained here).
 */
function files(map: Record<string, string>): NonNullable<ProjectOptions["resolve"]> {
  return (path) => {
    const name = path.replace(/^\.\//, "");
    const cut = name.lastIndexOf("/");
    if (cut === -1 || name.slice(cut + 1) !== "mod.rho") return map[name] ?? null;
    const dir = name.slice(0, cut + 1);
    const entry = map[`${dir}mod.rho`];
    if (entry === undefined) return map[name] ?? null;
    let top = dir;
    for (;;) {
      const trimmed = top.slice(0, -1);
      const parentCut = trimmed.lastIndexOf("/");
      if (parentCut <= 0) break;
      const parent = `${trimmed.slice(0, parentCut + 1)}`;
      if (map[`${parent}mod.rho`] === undefined) break;
      top = parent;
    }
    const above = (base: string): boolean => base !== dir && dir.startsWith(base);
    const out: Array<{ path: string; source: string }> = [
      { path: `${dir}mod.rho`, source: entry },
    ];
    const walk = (base: string): void => {
      const rels = new Set<string>();
      for (const key of Object.keys(map)) {
        if (!key.startsWith(base) || !key.endsWith(".rho") || key.endsWith(".test.rho")) continue;
        const rel = key.slice(base.length);
        if (rel === "") continue;
        rels.add(rel.includes("/") ? rel.slice(0, rel.indexOf("/") + 1) : rel);
      }
      for (const rel of [...rels].sort()) {
        if (rel.endsWith("/")) {
          if (map[`${base}${rel}mod.rho`] === undefined) continue;
          if (!above(`${base}${rel}`) && `${base}${rel}mod.rho` !== `${dir}mod.rho`) {
            out.push({ path: `${base}${rel}mod.rho`, source: map[`${base}${rel}mod.rho`]! });
          }
          walk(`${base}${rel}`);
        } else if (rel === "mod.rho") {
          // The walk's own directory entry: emitted above or excluded as an
          // enclosing entry.
        } else {
          out.push({ path: `${base}${rel}`, source: map[`${base}${rel}`]! });
        }
      }
    };
    walk(top);
    return { entry: `${dir}mod.rho`, files: out };
  };
}

/** Compile+run a project, asserting `main`'s result and a clean leak check. */
async function runProject(
  main: string,
  map: Record<string, string>,
  options: ProjectOptions = {},
  rootPath = "/p/src/main.rho",
): Promise<{ value: number | bigint; live: number }> {
  const project = compileProject(main, { path: rootPath, resolve: files(map), ...options });
  assert.equal(
    project.result.ok,
    true,
    `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
  );
  assert.ok(project.result.wasm, "expected wasm output");
  assert.ok(project.result.rcVerify?.ok, "RC verify failed");
  const instance = await instantiateRho(project.result.wasm.slice());
  const mainFn = instance.exports.main as () => number | bigint;
  const live = instance.exports.__rho_live_objects as () => number;
  const value = mainFn();
  return { value, live: live() };
}

/** Compile a project expected to fail; return the FIRST error diagnostic. */
function firstError(main: string, map: Record<string, string>, options: ProjectOptions = {}) {
  const project = compileProject(main, { path: "/p/src/main.rho", resolve: files(map), ...options });
  assert.equal(project.result.ok, false, "expected a compile error, got ok");
  const error = project.result.diagnostics.find((d) => d.severity === "error");
  assert.ok(error !== undefined, `expected an error: ${JSON.stringify(project.result.diagnostics)}`);
  return error;
}

/**
 * The real-disk resolver the two disk legs compile with: a candidate reads
 * beside the importing file (the as-written law), and the answer carries
 * the display path the host read — the probe's spelling, never a
 * canonicalized one.
 */
function diskResolver(): NonNullable<ProjectOptions["resolve"]> {
  return (candidate, importingFile) => {
    const base = importingFile === "<root>" ? process.cwd() : importingFile;
    const rooted =
      candidate.startsWith("/")
        ? candidate
        : join(base.slice(0, Math.max(base.lastIndexOf("/"), 0)), candidate.replace(/^\.\//, ""));
    try {
      return { source: readFileSync(rooted, "utf8"), display: rooted.split("\\").join("/") };
    } catch {
      return null;
    }
  };
}

describe("module law edges: import spellings", () => {
  it("two imports binding one alias refuse E0200 naming both lines and the as fix", () => {
    const main = 'import "a" as x;\nimport "b" as x;\nfn main() -> i32 { return 0; }';
    const error = firstError(main, {
      "main.rho": main,
      "a.rho": "pub fn f() -> i32 { return 1; }",
      "b.rho": "pub fn f() -> i32 { return 2; }",
    });
    assert.equal(error.code, "E0200");
    assert.match(error.message, /two imports of this file both bind the module name 'x' \(line 1 and line 2\)/);
    assert.match(error.message, /rename one with 'as', for example import "b" as x2;/);
  });

  it("a cycle through the root (main -> b -> main) refuses naming the whole chain", () => {
    const main = 'import "b";\nfn main() -> i32 { return b.g(); }';
    const error = firstError(main, {
      "main.rho": main,
      "b.rho": 'import "main";\npub fn g() -> i32 { return 1; }',
    });
    assert.equal(error.code, "E0200");
    assert.equal(error.message, "circular import: main -> b -> main");
  });

  it("the root importing itself refuses as the one-link cycle", () => {
    const main = 'import "main";\nfn main() -> i32 { return 0; }';
    const error = firstError(main, { "main.rho": main });
    assert.equal(error.code, "E0200");
    assert.equal(error.message, "circular import: main -> main");
  });

  it("an alias spelled over a core builtin's name is legal: the builtin's plain call keeps resolving, the module answers qualified", async () => {
    // `print` is a builtin, not a top-level item, so the alias law does not
    // refuse the binding; the builtin answers the file's plain call sites
    // (module heads only rewrite dotted paths) and the module spells its
    // own items qualified.
    const main = 'import "m" as print;\nfn main() -> i32 { print("hi"); return print.f(); }';
    const { value, live } = await runProject(main, {
      "main.rho": main,
      "m.rho": "pub fn f() -> i32 { return 6; }",
    });
    assert.equal(value, 6);
    assert.equal(live, 0);
  });

  it("a WASI shim's name binds as an alias the same way (the shim answers its own call sites)", () => {
    const main = 'import "m" as readLine;\nfn main() -> i32 { return readLine.f(); }';
    const project = compileProject(main, {
      path: "/p/src/main.rho",
      resolve: files({
        "main.rho": main,
        "m.rho": "pub fn f() -> i32 { return 1; }",
      }),
    });
    assert.equal(
      project.result.ok,
      true,
      `compile failed: ${JSON.stringify(project.result.diagnostics.map((d) => d.message))}`,
    );
  });
});

describe("module law edges: directory units", () => {
  it("deep nesting through plain folders: a directory module three segments down imports and runs", async () => {
    const { value, live } = await runProject(
      'import "a/a/a" as deep;\nfn main() -> i32 { return deep.f(); }',
      {
        "main.rho": 'import "a/a/a" as deep;\nfn main() -> i32 { return deep.f(); }',
        "a/a/a/mod.rho": "pub fn f() -> i32 { return 42; }",
      },
    );
    assert.equal(value, 42);
    assert.equal(live, 0);
  });

  it("a deep directory module's own sub-module joins its namespace (the cut-and-paste law at depth)", async () => {
    // The sub-module's FILES join the parent's one namespace: the entry
    // calls them bare, the split having moved no call site.
    const { value, live } = await runProject(
      'import "a/a/a" as deep;\nfn main() -> i32 { return deep.f(); }',
      {
        "main.rho": 'import "a/a/a" as deep;\nfn main() -> i32 { return deep.f(); }',
        "a/a/a/mod.rho": "pub fn f() -> i32 { return g() + 1; }",
        "a/a/a/sub/mod.rho": "pub fn g() -> i32 { return 41; }",
      },
    );
    assert.equal(value, 42);
    assert.equal(live, 0);
  });

  it("a standalone deep sub-module speaks the enclosing namespace minus the enclosing entries", () => {
    // a/mod.rho contains a/a/mod.rho contains a/a/a/mod.rho: importing the
    // innermost module standalone merges the whole enclosing tree EXCEPT
    // the entries above the probe — its files spell the enclosing siblings
    // bare (cut and paste), and the enclosing entries' own items stay out.
    const project = compileProject(
      'import "a/a/a" as deep;\nfn main() -> i32 { return deep.deep() + deep.side(); }',
      {
        path: "/p/src/main.rho",
        resolve: files({
          "main.rho": 'import "a/a/a" as deep;\nfn main() -> i32 { return deep.deep() + deep.side(); }',
          "a/mod.rho": "pub fn top() -> i32 { return 1000; }",
          "a/side.rho": "pub fn side() -> i32 { return 7; }",
          "a/a/mod.rho": "pub fn mid() -> i32 { return 100; }",
          "a/a/a/mod.rho": "pub fn deep() -> i32 { return side() + 1; }",
        }),
      },
    );
    assert.equal(
      project.result.ok,
      true,
      `compile failed: ${JSON.stringify(project.result.diagnostics.map((d) => `${d.code}: ${d.message}`))}`,
    );
    // The enclosing entry's own item stays out of the standalone module.
    const denied = compileProject(
      'import "a/a/a" as deep;\nfn main() -> i32 { return deep.mid(); }',
      {
        path: "/p/src/main.rho",
        resolve: files({
          "main.rho": 'import "a/a/a" as deep;\nfn main() -> i32 { return deep.mid(); }',
          "a/mod.rho": "pub fn top() -> i32 { return 1000; }",
          "a/a/mod.rho": "pub fn mid() -> i32 { return 100; }",
          "a/a/a/mod.rho": "pub fn deep() -> i32 { return 1; }",
        }),
      },
    );
    assert.equal(denied.result.ok, false);
    assert.ok(
      denied.result.diagnostics.some((d) => d.severity === "error" && d.message.includes("mid")),
      "the enclosing entry's item is not the standalone sub-module's",
    );
  });

  it("the candidates are the probe spelling: the driver never folds case, so a differently-cased in-memory unit does not answer", () => {
    const main = 'import "vec";\nfn main() -> i32 { return vec.f(); }';
    const error = firstError(main, {
      "main.rho": main,
      // The unit exists — under a different case. An in-memory host (and a
      // case-sensitive disk) folds nothing: the probes 'vec.rho' and
      // 'vec/mod.rho' both miss, and the refusal names the probe spellings.
      "Vec.rho": "pub fn f() -> i32 { return 1; }",
    });
    assert.equal(error.code, "E0201");
    assert.match(error.message, /cannot resolve import 'vec'; tried 'vec\.rho', 'vec\/mod\.rho'/);
  });

  it("on a case-insensitive host the probe spelling answers the differently-cased file, recorded under the probe's spelling", () => {
    // The resolution law on such a host IS the probe's: the driver builds
    // the candidate from the import's spelling, the host's directory
    // answers it, and the module's identity (diagnostics, the compile
    // cache's unit records) names the spelling the import probed — never
    // the directory's own case. Skipped, named, where the host folds
    // nothing (a case-sensitive volume): the law is the host's there.
    const dir = mkdtempSync(join(tmpdir(), "rho-case-"));
    try {
      const src = join(dir, "src");
      mkdirSync(src, { recursive: true });
      writeFileSync(join(src, "Vec.rho"), "pub fn f() -> i32 { return 41; }\n");
      const mainPath = join(src, "main.rho");
      const main = 'import "vec";\nfn main() -> i32 { return vec.f(); }';
      writeFileSync(mainPath, main);
      // The host folds case only when the differently-cased name reads.
      let folds = false;
      try {
        folds = readFileSync(join(src, "vec.rho"), "utf8") === "pub fn f() -> i32 { return 41; }\n";
      } catch {
        folds = false;
      }
      if (!folds) {
        return; // skipped: a case-sensitive host answers nothing here
      }
      const project = compileProject(main, { path: mainPath, resolve: diskResolver() });
      assert.equal(
        project.result.ok,
        true,
        `compile failed: ${JSON.stringify(project.result.diagnostics.map((d) => `${d.code}: ${d.message}`))}`,
      );
      assert.equal(project.modules[1]!.path, join(src, "vec.rho").split("\\").join("/"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("module law edges: features x resolution", () => {
  it("a cfg'd-out import's unit never resolves: the resolver is not consulted", () => {
    const main = '#[cfg(png)]\nimport "codec";\nfn main() -> i32 { return 0; }';
    const asked: string[] = [];
    const project = compileProject(main, {
      path: "/p/src/main.rho",
      resolve: (path) => {
        asked.push(path);
        return (path === "main.rho"
          ? main
          : null);
      },
      unitFeatures: { declared: ["png"], enabled: [] },
    });
    assert.equal(
      project.result.ok,
      true,
      `compile failed: ${JSON.stringify(project.result.diagnostics.map((d) => `${d.code}: ${d.message}`))}`,
    );
    assert.deepEqual(asked, [], "a cfg'd-out import resolves nothing — not even probed");
    // The alias name is in no module list either: the unit is not part of
    // this build. (The two embedded modules ride every project compile:
    // core.builtins eagerly, and the intrinsic module behind its import.)
    assert.equal(project.modules.length, 3, "root + the two embedded modules only");
  });

  it("a use of a cfg'd-out import's name is the dropped-variant error naming the --features fix", () => {
    const main = '#[cfg(png)]\nimport "codec";\nfn main() -> i32 { return codec.version(); }';
    const error = firstError(main, {
      "main.rho": main,
      "codec.rho": "pub fn version() -> i32 { return 1; }",
    }, { unitFeatures: { declared: ["png"], enabled: [] } });
    assert.equal(error.code, "E0207");
    assert.match(error.message, /declared only under #\[cfg\(png\)\], which this build does not select/);
    assert.match(error.message, /--features 'png' turns it on/);
  });

  it("the same import under an enabled feature resolves and runs", async () => {
    const main = '#[cfg(png)]\nimport "codec";\nfn main() -> i32 { return codec.version(); }';
    const { value, live } = await runProject(main, {
      "main.rho": main,
      "codec.rho": "pub fn version() -> i32 { return 12; }",
    }, { unitFeatures: { declared: ["png"], enabled: ["png"] } });
    assert.equal(value, 12);
    assert.equal(live, 0);
  });

  it("cross-file feature variants of one shared name are one definition per build", async () => {
    const main = 'import "pair";\nfn main() -> i32 { return pair.f(); }';
    const map = {
      "main.rho": main,
      "pair/mod.rho": "pub fn entry() -> i32 { return 0; }",
      "pair/a.rho": "#[cfg(png)]\npub fn f() -> i32 { return 1; }",
      "pair/b.rho": "#[cfg(not(png))]\npub fn f() -> i32 { return 2; }",
    };
    // Off: b's variant is the definition. On: a's is.
    const off = await runProject(main, map, { unitFeatures: { declared: ["png"], enabled: [] } });
    assert.equal(off.value, 2);
    const on = await runProject(main, map, { unitFeatures: { declared: ["png"], enabled: ["png"] } });
    assert.equal(on.value, 1);
  });

  it("two cross-file declarations the build keeps still refuse as the duplicate (E0207)", () => {
    const main = 'import "pair";\nfn main() -> i32 { return pair.f(); }';
    const error = firstError(main, {
      "main.rho": main,
      "pair/mod.rho": "pub fn entry() -> i32 { return 0; }",
      "pair/a.rho": "pub fn f() -> i32 { return 1; }",
      "pair/b.rho": "pub fn f() -> i32 { return 2; }",
    });
    assert.equal(error.code, "E0207");
    assert.match(error.message, /duplicate name 'f' in module 'pair'/);
    assert.match(error.message, /both declare it/);
  });

  it("cross-file target arms join one group: the hole refuses E0303, the served target compiles", async () => {
    const main = 'import "pair";\nfn main() -> i32 { return pair.f(); }';
    const map = {
      "main.rho": main,
      "pair/mod.rho": "pub fn entry() -> i32 { return 0; }",
      "pair/a.rho": "#[cfg(target(browser))]\npub fn f() -> i32 { return 1; }",
      "pair/b.rho": "#[cfg(target(node))]\npub fn f() -> i32 { return 2; }",
    };
    // The wasm build keeps no arm: the coverage refusal is the target-arm
    // coverage family's own code (E0303), naming both arms and the target.
    const hole = firstError(main, map, { build: { target: "wasm" } });
    assert.equal(hole.code, "E0303");
    assert.match(hole.message, /no arm of 'f' survives this build/);
    assert.match(hole.message, /target\(browser\), target\(node\)/);
    assert.match(hole.message, /the build's target is 'wasm'/);
    // The served target compiles and runs its arm.
    const served = await runProject(main, map, { build: { target: "node" } });
    assert.equal(served.value, 2);
  });

  it("two units stating contradictory feature values answer one way per build", async () => {
    // Unit on carries the threads build's shape (its whole contract);
    // unit off carries the opposite arm under the negative cfg. The
    // threads build compiles on's surface and drops off's variant whole
    // (the drop-to-nothing law); the plain build refuses on's contract by
    // name (E0300) and keeps off's item — no one program serves both.
    const threadsMain = 'import "on";\nimport "off";\nfn main() -> i32 { return on.make(); }';
    const threadsMap = {
      "main.rho": threadsMain,
      "on.rho": "#![requires(threads)]\npub fn make() -> i32 { return 30; }",
      "off.rho": "#[cfg(not(threads))]\npub fn fallback() -> i32 { return 12; }",
    };
    // The threads build: on's contract is met, off's whole unit compiles
    // to nothing (its item never reaches the module).
    const withThreads = await runProject(threadsMain, threadsMap, { build: { features: ["threads"] } });
    assert.equal(withThreads.value, 30);
    assert.equal(withThreads.live, 0);
    // A use of the dropped unit's name is the dropped-variant error.
    const droppedUse = firstError(
      'import "on";\nimport "off";\nfn main() -> i32 { return off.fallback(); }',
      { ...threadsMap, "main.rho": 'import "on";\nimport "off";\nfn main() -> i32 { return off.fallback(); }' },
      { build: { features: ["threads"] } },
    );
    assert.equal(droppedUse.code, "E0224");
    assert.match(droppedUse.message, /declared only under #\[cfg\(not\(threads\)\)\]/);

    // The plain build: on's contract refuses by name, naming the fix,
    // before anything type-checks.
    const plain = firstError(threadsMain, threadsMap, { build: { features: [] } });
    assert.equal(plain.code, "E0300");
    assert.match(plain.message, /this module states #!\[requires\(threads\)\] and this build does not provide it/);
    assert.match(plain.message, /add "threads" to the build's \[build\]\.features list/);
  });
});

describe("module law edges: binary dependencies", () => {
  /** A real library module whose rho_abi section carries the link record. */
  const lib = (() => {
    const result = compile("pub fn twice(x: i32) -> i32 {\n  x * 2\n}\n", {
      build: { library: true, dynamicCore: true },
    });
    assert.equal(result.ok, true, `the library build failed: ${result.diagnostics.map((d) => d.message).join("; ")}`);
    assert.ok(result.wasm, "expected library wasm");
    return result.wasm;
  })();

  /** The module's import list, as (module, name) pairs. */
  function importsOf(project: { result: { ok: boolean; wasm?: Uint8Array } }): string[] {
    assert.ok(project.result.ok && project.result.wasm);
    const mod = new WebAssembly.Module(project.result.wasm.slice().buffer as ArrayBuffer);
    return WebAssembly.Module.imports(mod).map((i) => `${i.module}/${i.name}`);
  }

  it("a link dependency answers its exact bare name ahead of a same-stem local file", () => {
    const main = 'import "util";\nfn main() -> i32 { return util.twice(4); }';
    const project = compileProject(main, {
      path: "/p/src/main.rho",
      resolve: files({
        "main.rho": main,
        "util.rho": "pub fn twice(x: i32) -> i32 { return x + 100; }",
      }),
      linkDeps: [{ name: "util", wasm: lib }],
    });
    assert.equal(
      project.result.ok,
      true,
      `compile failed: ${JSON.stringify(project.result.diagnostics.map((d) => `${d.code}: ${d.message}`))}`,
    );
    // The consumer binds the dependency's door, not the local file's body.
    assert.ok(
      importsOf(project).includes("rho.link.util/$twice"),
      `expected the door import, got: ${importsOf(project).join(", ")}`,
    );
    assert.ok(
      project.modules.some((m) => m.path === "<util link surface>"),
      "the synthesized surface is the loaded module",
    );
  });

  it("a link dependency and a manifest dependency sharing a name split by spelling: bare binds the doors, qualified routes the manifest", () => {
    const main = 'import "geom";\nimport "geom/vec" as v;\nfn main() -> i32 { return geom.twice(2) + v.f(); }';
    const scopes: ProjectScope[] = [{ dir: "/p", dependencies: [{ name: "geom", root: "/p/vendor/geom" }] }];
    const project = compileProject(main, {
      path: "/p/src/main.rho",
      resolve: files({
        "main.rho": main,
        "/p/vendor/geom/vec.rho": "pub fn f() -> i32 { return 9; }",
      }),
      linkDeps: [{ name: "geom", wasm: lib }],
      scopes,
    });
    assert.equal(
      project.result.ok,
      true,
      `compile failed: ${JSON.stringify(project.result.diagnostics.map((d) => `${d.code}: ${d.message}`))}`,
    );
    assert.ok(importsOf(project).some((i) => i.startsWith("rho.link.geom/")), "the bare spelling binds the doors");
    assert.ok(
      project.modules.some((m) => m.path === "/p/vendor/geom/vec.rho"),
      "the qualified spelling routes the manifest dependency's root",
    );
  });

  it("a link dependency named std answers the bare 'std' import; the qualified std/unit spelling routes the std dependency", () => {
    const main = 'import "std";\nimport "std/unit";\nfn main() -> i32 { return std.twice(3) + unit.f(); }';
    const scopes: ProjectScope[] = [{ dir: "/p", dependencies: [{ name: "std", root: "/p/vendor/std" }] }];
    const project = compileProject(main, {
      path: "/p/src/main.rho",
      resolve: files({
        "main.rho": main,
        "/p/vendor/std/unit.rho": "pub fn f() -> i32 { return 5; }",
      }),
      linkDeps: [{ name: "std", wasm: lib }],
      scopes,
    });
    assert.equal(
      project.result.ok,
      true,
      `compile failed: ${JSON.stringify(project.result.diagnostics.map((d) => `${d.code}: ${d.message}`))}`,
    );
    assert.ok(importsOf(project).some((i) => i.startsWith("rho.link.std/")));
    assert.ok(project.modules.some((m) => m.path === "/p/vendor/std/unit.rho"));
  });

  it("an aliased spelling binds the link dependency under the alias", () => {
    const main = 'import "geom" as g;\nfn main() -> i32 { return g.twice(3); }';
    const project = compileProject(main, {
      path: "/p/src/main.rho",
      resolve: files({ "main.rho": main }),
      linkDeps: [{ name: "geom", wasm: lib }],
    });
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics.map((d) => d.message)));
    assert.ok(importsOf(project).includes("rho.link.geom/$twice"));
  });

  const main = 'import "geom";\nfn main() -> i32 { return geom.twice(21); }';
  const refMap = { "main.rho": main };

  it("dependency bytes whose rho_abi section is corrupted refuse E0204 naming the rebuild", () => {
    // Smash the section payload in place: the name stays findable, the
    // record is unreadable.
    const bytes = Uint8Array.from(lib);
    const needle = [0x72, 0x68, 0x6f, 0x5f, 0x61, 0x62, 0x69]; // "rho_abi"
    outer: for (let i = 8; i < bytes.length - 8; i++) {
      for (let j = 0; j < needle.length; j++) {
        if (bytes[i + j] !== needle[j]) continue outer;
      }
      for (let k = i + needle.length; k < i + needle.length + 24 && k < bytes.length; k++) bytes[k] = 0xff;
      break;
    }
    const error = firstError(main, refMap, { linkDeps: [{ name: "geom", wasm: bytes }] });
    assert.equal(error.code, "E0204");
    assert.match(error.message, /carries no readable rho_abi section \(or no link record\)/);
    assert.match(error.message, /rebuild the package with 'rho build --lib'/);
  });

  it("dependency bytes that are not a module at all — truncated, empty, foreign — refuse E0204 the same way", () => {
    const shapes: Array<[string, Uint8Array]> = [
      ["truncated", lib.slice(0, lib.length - 6)],
      ["empty", new Uint8Array(0)],
      ["foreign", new TextEncoder().encode("hello world this is not wasm at all")],
    ];
    for (const [name, wasm] of shapes) {
      const error = firstError(main, refMap, { linkDeps: [{ name: "geom", wasm }] });
      assert.equal(error.code, "E0204", `${name}: expected E0204`);
      assert.match(error.message, /carries no readable rho_abi section/, `${name}`);
    }
  });

  it("a link dependency entry with no bytes at all refuses E0204 instead of crashing", () => {
    const error = firstError(main, refMap, {
      linkDeps: [{ name: "geom", wasm: undefined as unknown as Uint8Array }],
    });
    assert.equal(error.code, "E0204");
    assert.match(error.message, /carries no readable rho_abi section \(or no link record\)/);
  });
});

describe("module law edges: symlinked units (the display identity)", () => {
  it("a unit reached through a symlink resolves and records the LINK spelling as its identity", () => {
    // The display path the host read — the link spelling, not the target's
    // realpath — is the module's identity (diagnostics name it; the compile
    // cache's unit records re-read through it). Skipped where symlinks
    // cannot be made.
    const dir = mkdtempSync(join(tmpdir(), "rho-symlink-"));
    try {
      const outside = join(dir, "shared");
      mkdirSync(outside, { recursive: true });
      writeFileSync(join(outside, "lib.rho"), "pub fn twice(n: i32) -> i32 {\n  n * 2\n}\n");
      const project = join(dir, "app", "src");
      mkdirSync(project, { recursive: true });
      symlinkSync(join(outside, "lib.rho"), join(project, "lib.rho"), "file");
      if (!existsSync(join(project, "lib.rho"))) return; // skipped: no symlink support
      const main = 'import "lib" as l;\nfn main() -> i32 { return l.twice(21); }';
      const mainPath = join(project, "main.rho");
      writeFileSync(mainPath, main);
      const built = compileProject(main, { path: mainPath, resolve: diskResolver() });
      assert.equal(
        built.result.ok,
        true,
        `compile failed: ${JSON.stringify(built.result.diagnostics.map((d) => `${d.code}: ${d.message}`))}`,
      );
      // The identity is the LINK spelling — the display the host read.
      assert.equal(built.modules[1]!.path, join(project, "lib.rho").split("\\").join("/"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("module law edges: the impl collection's dependency-first order", () => {
  // The library shape that found the law: a unit's impl header instantiates
  // another unit's generic type at a concrete argument whose trait impl the
  // type's own unit registers — and the merged item order is the DFS's
  // PRE-order entry (an importer precedes its own imports there). The
  // collection sorts by the load's completion rank instead, so a dependency
  // unit's impls register before a dependent unit's headers check, whatever
  // import order the root spells.
  const traits = ["pub trait Cellish {", "  fn width(self) -> i32;", "}", ""].join("\n");
  const base = [
    'import "lib/traits";',
    "",
    "pub value struct P { x: i32 }",
    "",
    "// The type's own module carries the trait impl (the ownership law).",
    "impl traits.Cellish for P {",
    "  fn width(self) -> i32 { return self.x; }",
    "}",
    "",
    "pub value struct G[T: traits.Cellish] { v: T }",
    "",
  ].join("\n");
  const num = [
    'import "lib/base";',
    'import "lib/traits";',
    "",
    "// The header instantiates G at P: the bound check reads the impl",
    "// registry the unit that defines P owns — a unit this module's own",
    "// subtree loads AFTER it in the merged pre-order.",
    "impl Add[i32] for base.G[base.P] {",
    "  fn add(self, other: i32) -> base.G[base.P] {",
    "    return base.G[base.P] { v: base.P { x: self.v.width() + other } };",
    "  }",
    "}",
    "",
    "pub fn mk() -> i32 {",
    "  let g = base.G[base.P] { v: base.P { x: 7 } };",
    "  return g.add(3).v.width();",
    "}",
    "",
  ].join("\n");
  const project = (main: string) => ({
    path: "/p/src/main.rho",
    resolve: files({ "main.rho": main, "/p/vendor/lib/traits.rho": traits, "/p/vendor/lib/base.rho": base, "/p/vendor/lib/num.rho": num }),
    scopes: [{ dir: "/p", dependencies: [{ name: "lib", root: "/p/vendor/lib" }] }] as ProjectScope[],
  });

  it("the root importing only the dependent unit compiles and runs (the pre-order trap)", async () => {
    const main = 'import "lib/num";\nfn main() -> i32 { return num.mk(); }';
    const built = compileProject(main, project(main));
    assert.equal(
      built.result.ok,
      true,
      `compile failed: ${JSON.stringify(built.result.diagnostics, null, 2)}`,
    );
    assert.ok(built.result.wasm, "expected wasm output");
    const instance = await instantiateRho(built.result.wasm!.slice());
    const mainFn = instance.exports.main as () => number;
    assert.equal(mainFn(), 10);
    assert.equal((instance.exports.__rho_live_objects as () => number)(), 0);
  });

  it("the same project compiles whatever order the root spells the imports in", async () => {
    const main = 'import "lib/base";\nimport "lib/num";\nfn main() -> i32 { return num.mk(); }';
    const built = compileProject(main, project(main));
    assert.equal(built.result.ok, true, JSON.stringify(built.result.diagnostics));
    const instance = await instantiateRho(built.result.wasm!.slice());
    assert.equal((instance.exports.main as () => number)(), 10);
  });
});
