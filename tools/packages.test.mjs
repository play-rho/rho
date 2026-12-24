/**
 * The packages law's own proof: every shipped unit lives in
 * exactly one package of the catalog (tools/package-catalog.mjs), the
 * manifests agree with the table (a package's rho.toml routes its own
 * imports' dependencies; package.json declares the same npm packages, so
 * `npm install @rho-libs/graphics` pulls std and binary and nothing else),
 * and the layout laws hold where a program can see them:
 *
 * 1. @play-rho/std's source root resolves a unit's bare sibling imports
 *    (`import "text";` beside src/json.rho) — the packaged spelling of
 *    every module directory the package carries — and the CLI's shipped
 *    copies carry the same trees the catalog pins (the copy script's
 *    freshness);
 * 2. a manifest project that depends on nothing but std compiles and runs
 *    arrays, a map, clock and log — the default, implicit set;
 * 3. @rho-libs/graphics' dependency metadata names std and binary alone —
 *    the install footprint the acceptance pins.
 *
 * The compile legs run the real pipeline (multi-file projects through the
 * catalog's dependency table, wasm instantiate, the leak gate) exactly as
 * the std tests do.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileProject,
  instantiateRho,
  rhoClockGroupFor,
} from "../packages/compiler/dist/src/index.js";
import { diskResolver, resolveCandidate } from "./import-resolver.mjs";
import { LIBRARIES, STD_ROOT, libPackageDir, libRoot, repoDependencyTable, unitNames } from "./package-catalog.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const STD_PKG = join(ROOT, "packages", "std");

/** Every .rho file under `dir`, as its path relative to `dir`, sorted. */
function walkRho(dir) {
  const found = [];
  const walk = (base, prefix) => {
    for (const item of readdirSync(base, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.isDirectory()) walk(join(base, item.name), `${prefix}${item.name}/`);
      else if (item.name.endsWith(".rho")) found.push(`${prefix}${item.name}`);
    }
  };
  walk(dir, "");
  return found;
}

describe("the packages law: every unit in exactly one package", () => {
  it("the disk answers the catalog, set-equal both ways", () => {
    // The std source root: every unit stem the catalog's std side carries.
    // The catalog spells the std set as @play-rho/std's src/ (the tree the
    // toolchain bundles and npm ships), so this leg pins the root's own
    // shape: units at the top level, the drivers under the repo's std/tests
    // never counted.
    const onDisk = unitNames(STD_ROOT);
    assert.ok(onDisk.length >= 29, `expected the std tree's units, found ${onDisk.length}`);
    // A unit moved out of a package must not leave a copy behind: every
    // .rho under a @rho-libs source root lives in exactly one package, and
    // no package's module set repeats another's.
    const seen = new Map();
    for (const lib of LIBRARIES) {
      const dir = libRoot(lib.pkg);
      const modules = unitNames(dir);
      assert.deepEqual(
        modules.map((m) => m.replace(/\.rho$/, "")).sort(),
        [...lib.modules].sort(),
        `@rho-libs/${lib.pkg}: the disk must answer the catalog's module set`,
      );
      for (const mod of modules) {
        assert.ok(!seen.has(`${lib.pkg}/${mod}`), `duplicate module ${lib.pkg}/${mod}`);
        seen.set(`${lib.pkg}/${mod}`, lib.pkg);
      }
    }
    // The copies the CLI ships answer the same catalog: the build's copy
    // step (packages/cli/scripts/copy-std.mjs) feeds them from these source
    // roots, and a stale bundle would answer an import beside its
    // replacement. Both module shapes count, exactly as a resolution sees
    // them.
    const cliStd = join(ROOT, "packages", "cli", "std");
    const cliUnits = unitNames(cliStd);
    assert.deepEqual(cliUnits, onDisk, "the CLI's shipped std must carry the source root's unit set");
    for (const unit of onDisk) {
      const file = join(cliStd, `${unit}.rho`);
      const source = existsSync(file) ? file : join(cliStd, unit, "mod.rho");
      const origin = existsSync(join(STD_ROOT, `${unit}.rho`))
        ? join(STD_ROOT, `${unit}.rho`)
        : join(STD_ROOT, unit, "mod.rho");
      assert.equal(
        readFileSync(source, "utf8"),
        readFileSync(origin, "utf8"),
        `std/${unit}: the CLI's shipped copy drifted from the source root`,
      );
    }
    for (const lib of LIBRARIES) {
      const cliDir = join(ROOT, "packages", "cli", "rho-libs", lib.pkg);
      assert.deepEqual(
        unitNames(cliDir),
        unitNames(libRoot(lib.pkg)),
        `@rho-libs/${lib.pkg}: the CLI's shipped copy drifted from the source root`,
      );
    }
  });

  it("the split units' files stay under the ~800-line reading bound", () => {
    // The split law: the units the lane split — std's json,
    // text, regex and iter, the libraries' inflate, geom, image (its
    // sub-modules included), linalg (its sub-modules included), svg and
    // nn — read piecewise, every file of their trees under about 800
    // lines. A file that drifts past the bound again is a split that
    // silently re-merged.
    const BOUND = 800;
    const splitTrees = [
      join(STD_ROOT, "json"),
      join(STD_ROOT, "text"),
      join(STD_ROOT, "regex"),
      join(STD_ROOT, "iter"),
      libRoot("binary") + "/inflate",
      libRoot("graphics") + "/geom",
      libRoot("graphics") + "/image",
      libRoot("graphics") + "/linalg",
      libRoot("graphics") + "/svg",
      libRoot("nn") + "/nn",
    ];
    const walk = (dir) => {
      const files = [];
      for (const item of readdirSync(dir, { withFileTypes: true })) {
        if (item.isDirectory()) files.push(...walk(join(dir, item.name)));
        else if (item.name.endsWith(".rho") && !item.name.endsWith(".test.rho")) files.push(join(dir, item.name));
      }
      return files;
    };
    for (const tree of splitTrees) {
      assert.ok(existsSync(tree), `the split unit's directory is missing: ${tree}`);
      for (const file of walk(tree)) {
        const lines = readFileSync(file, "utf8").split("\n").length;
        assert.ok(
          lines <= BOUND,
          `${file} carries ${lines} lines — past the ~${BOUND}-line bound the split law states`,
        );
      }
    }
  });

  it("every package's rho.toml routes exactly its catalog dependencies", () => {
    for (const lib of LIBRARIES) {
      const manifest = readFileSync(join(libPackageDir(lib.pkg), "rho.toml"), "utf8");
      // The route/package grammar: the std dependency every package names,
      // its npm identity spelled out; graphics adds binary (inflate). No
      // other dependency may appear — the catalog is the whole graph.
      const expected = [
        'std = { package = "@play-rho/std", version = "^0.1.0" }',
      ];
      if (lib.pkg === "graphics") {
        expected.push('binary = { package = "@rho-libs/binary", version = "^0.1.0" }');
      }
      const depsBlock = /\[dependencies\]\n([\s\S]*)$/.exec(manifest)?.[1] ?? "";
      const lines = depsBlock.split("\n").filter((l) => l.trim() !== "");
      assert.deepEqual(
        lines,
        expected,
        `@rho-libs/${lib.pkg}: the rho.toml dependency table must be the catalog's`,
      );
    }
  });

  it("the npm metadata installs std and binary and nothing else for graphics", () => {
    // The acceptance's install-footprint law: `npm install
    // @rho-libs/graphics` resolves through package.json's dependencies —
    // exactly @play-rho/std and @rho-libs/binary for graphics, exactly
    // @play-rho/std for every other package.
    for (const lib of LIBRARIES) {
      const manifest = JSON.parse(readFileSync(join(libPackageDir(lib.pkg), "package.json"), "utf8"));
      const expected = { "@play-rho/std": "workspace:^" };
      if (lib.pkg === "graphics") expected["@rho-libs/binary"] = "workspace:^";
      assert.deepEqual(
        manifest.dependencies,
        expected,
        `@rho-libs/${lib.pkg}: the npm dependency metadata must be the catalog's`,
      );
    }
  });
});

describe("the packaged std layout resolves its units", () => {
  it("import \"std/text\" resolves into the source root, and a unit's bare siblings resolve beside it", () => {
    // Every std unit compiles as the module it ships as, from the packaged
    // source root: the probe imports the unit ROUTED (`import "std/<unit>";`
    // — the spelling a consumer's dependency answers), and the unit's own
    // bare sibling imports (`import "text";` beside src/json.rho) resolve
    // under the source root — one module directory per package, every
    // unit's closure inside it.
    const units = unitNames(STD_ROOT);
    assert.ok(units.length >= 29, "the source root's units must be present");
    for (const unit of units) {
      const stem = unit.replace(/\.rho$/, "");
      const root = { path: join(STD_PKG, ".rho-probe.rho"), source: `import "std/${stem}";` };
      const project = compileProject(root.source, {
        path: root.path,
        scopes: [{ dir: STD_PKG, dependencies: [{ name: "std", root: STD_ROOT, builtin: true }] }],
        // The module law's answer, nothing else: a located source for a file
        // module, the whole directory module for an entry probe. The probe
        // root sits inside the package, so every location's probes (the
        // source root's included) arrive rooted and resolveCandidate reads
        // exactly the probed path — a fallback that answered a relative
        // spelling out of the source root would hand the compiler a
        // different file than the one it asked for, and the import would
        // read as two modules.
        resolve: resolveCandidate,
      });
      assert.equal(
        project.result.ok,
        true,
        `std/${stem} does not compile from the packaged tree:\n${project.result.diagnostics
          .map((d) => `${d.severity}: ${d.message}`)
          .join("\n")}`,
      );
    }
  });
});

describe("the acceptance projects", () => {
  it("a project depending on nothing but std runs arrays, a map, the ordered map, clock and log", async () => {
    // The manifest names the std dependency alone (the route/package
    // grammar — the route the imports spell, the npm identity spelled
    // out); the program touches the five surfaces the acceptance names:
    // arrays (construction and mapping), the builtin Map (a key walk), the
    // ordered map (std/omap — the std-only project imports it with no
    // extra dependency), the clock (the host group) and log (the sink).
    const scratch = mkdtempSync(join(tmpdir(), "rho-pkg-std-only-"));
    try {
      writeFileSync(
        join(scratch, "rho.toml"),
        [
          "[package]",
          'name = "std-only"',
          'version = "0.1.0"',
          "",
          "[dependencies]",
          'std = { package = "@play-rho/std", version = "^0.1.0" }',
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(scratch, "main.rho"),
        [
          'import "std/arrays";',
          'import "std/clock";',
          'import "std/iter";',
          'import "std/log";',
          'import "std/omap";',
          "",
          "fn main() -> i32 {",
          "  let xs = arrays.range(0, 5, 1);",
          '  let mut prices: Map[string, i64] = Map.new();',
          '  prices.set("sku-1", 250i64);',
          '  prices.set("sku-2", 140i64);',
          "  let total = iter.sumI64(prices.values()) + iter.sum(xs) as i64;",
          "  if total != 400i64 {",
          "    return 1;",
          "  }",
          "  // The ordered map: the report's totals in key order without a",
          "  // second dependency — the std-only project's whole point.",
          "  let mut totals = omap.omapNew(0i64, fn(a: i64, b: i64) -> bool {",
          "    a < b",
          "  });",
          "  totals = omap.omapInsert(totals, 7i64, 30i64);",
          "  totals = omap.omapInsert(totals, 2i64, 10i64);",
          "  totals = omap.omapInsert(totals, 5i64, 20i64);",
          "  let first = omap.omapMin(totals);",
          "  match first {",
          "    Option.Some((k, v)) => {",
          "      if k != 2i64 || v != 10i64 {",
          "        return 2;",
          "      }",
          "    },",
          "    Option.None => return 3,",
          "  }",
          "  // The log surface with a rho-sink logger: the line lands in the",
          "  // caller's sink, no host group needed — the default set runs on",
          "  // any host, the clock's group the only host-facing one here.",
          '  let mut seen = "";',
          "  let mut logger = log.newLogger();",
          "  logger.setSink(fn(level: i32, msg: string) -> unit {",
          '    seen += "[${level}] ${msg};";',
          "  });",
          '  logger.info("total: ${total} at ${clock.epochMs()}");',
          "  println(seen);",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const source = readFileSync(join(scratch, "main.rho"), "utf8");
      const entry = join(scratch, "main.rho");
      const project = compileProject(source, {
        path: entry,
        scopes: [{ dir: scratch, dependencies: repoDependencyTable() }],
        resolve: diskResolver(),
      });
      assert.equal(
        project.result.ok,
        true,
        `the std-only project must compile:\n${project.result.diagnostics
          .map((d) => `${d.severity}: ${d.message}`)
          .join("\n")}`,
      );
      // The clock group binds when the manifest's build declares nothing
      // and the module reads rho_clock — the same host merge a run does.
      const opts = rhoClockGroupFor(project.result.wasm);
      const out = { text: "" };
      const errOut = { text: "" };
      const instance = await instantiateRho(
        project.result.wasm.slice(),
        (chunk, fd) => {
          if (fd === 1) out.text += chunk;
          if (fd === 2) errOut.text += chunk;
        },
        undefined,
        opts ? { imports: opts } : undefined,
      );
      assert.equal(instance.exports.main(), 0, "the program must answer 0");
      assert.match(out.text, /\[2\] total: 400 at \d+;/, "the log line must carry the rank, the sum and the clock");
      assert.equal(instance.exports.__rho_live_objects(), 0, "leak-free");
      // The acceptance's placement law: the dependency set the
      // compile actually walks is std alone — no host binding's sources
      // (@rho-libs/web's among them) load into a std-only project.
      const loaded = project.modules.filter((m) => m.path.includes("/packages/rho-libs/")).map((m) => m.path);
      assert.deepEqual(
        loaded,
        [],
        `a std-only project must install no host binding's sources, loaded: ${loaded.join(", ")}`,
      );
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("the web package's source root holds its units, and a web program loads web and std alone", async () => {
    // The source-root law (the acceptance's): the web package's src/ holds
    // every unit the catalog gives it — the three host bindings (webgl,
    // webcodecs, webgpu) beside canvas, webaudio and serial — so an
    // install lays down exactly the modules the imports spell (the files
    // list riding them is the publication test's law). The compile leg
    // mirrors the graphics one: a program importing web/webgl rides the
    // web scope, and the dependency set the compile walks is std + web,
    // nothing else — the moved bindings compile from their own package,
    // not from a std tree that no longer carries them.
    const webRoot = libRoot("web");
    const catalog = LIBRARIES.find((lib) => lib.pkg === "web").modules;
    // A file module lays down as `<mod>.rho`; a directory module lays
    // down its whole folder — every .rho under `<mod>/`, the module
    // directory's own layout (web/midi's smf sibling rides beside
    // midi/mod.rho exactly as the imports resolve it).
    const expected = [...catalog]
      .sort()
      .flatMap((mod) => {
        if (existsSync(join(webRoot, `${mod}.rho`))) return [`${mod}.rho`];
        return walkRho(join(webRoot, mod)).map((file) => `${mod}/${file}`);
      })
      .sort();
    const onDisk = walkRho(webRoot).sort();
    assert.deepEqual(
      onDisk,
      expected,
      "@rho-libs/web's source root must hold exactly the catalog's modules",
    );
    const source = [
      'import "web/webgl";',
      "",
      "fn main() -> i32 {",
      "  // The recorded surface reads its facts; the compile needs no host",
      "  // group bound — the run answers per the host's own binding set.",
      "  0",
      "}",
      "",
    ].join("\n");
    const entry = join(webRoot, ".rho-probe-webgl.rho");
    writeFileSync(entry, source);
    try {
      const project = compileProject(source, {
        path: entry,
        scopes: [{ dir: webRoot, dependencies: repoDependencyTable() }],
        resolve: diskResolver(),
      });
      assert.equal(
        project.result.ok,
        true,
        `the web/webgl program must compile through the catalog's graph:\n${project.result.diagnostics
          .map((d) => `${d.severity}: ${d.message}`)
          .join("\n")}`,
      );
      const loaded = new Set(
        project.modules
          .map((m) => m.path)
          .filter((p) => p.includes("/packages/rho-libs/"))
          .map((p) => p.split("/packages/rho-libs/")[1].split("/")[0]),
      );
      assert.deepEqual(
        [...loaded].sort(),
        ["web"],
        `a web program must load web alone beside std, loaded: ${[...loaded].join(", ")}`,
      );
    } finally {
      rmSync(entry, { force: true });
    }
  });

  it("a graphics program compiles through std and binary alone", async () => {
    // The acceptance's footprint law, compiled: a program that imports
    // graphics/image rides the graphics scope (whose own table routes its
    // std and binary imports — the manifest law the rho.toml pins
    // above), and the dependency set the compile actually walks is std +
    // binary + graphics, nothing else.
    const source = readFileSync(join(ROOT, "showcase", "imgkit", "tests", "golden_png.rho"), "utf8");
    const entry = join(ROOT, "showcase", "imgkit", "tests", "golden_png.rho");
    const project = compileProject(source, {
      path: entry,
      scopes: [{ dir: dirname(entry), dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
    assert.equal(
      project.result.ok,
      true,
      `the graphics driver must compile through the catalog's graph:\n${project.result.diagnostics
        .map((d) => `${d.severity}: ${d.message}`)
        .join("\n")}`,
    );
    // The modules the compile loaded: their display paths name their
    // packages — std's tree, graphics' and binary's, no other package.
    const loaded = new Set(
      project.modules
        .map((m) => m.path)
        .filter((p) => p.includes("/packages/rho-libs/"))
        .map((p) => p.split("/packages/rho-libs/")[1].split("/")[0]),
    );
    assert.deepEqual(
      [...loaded].sort(),
      ["binary", "graphics"],
      `a graphics program must load graphics and binary only, loaded: ${[...loaded].join(", ")}`,
    );
  });
});
