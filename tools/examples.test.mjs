import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compile,
  compileProject,
  format,
  instantiateRho,
  rhoClockGroupFor,
} from "../packages/compiler/dist/src/index.js";
import {
  entryPath,
  loadDependencyScopes,
  loadManifest,
} from "../packages/cli/dist/manifest.js";
import { listExamples, parseExample } from "./examples.mjs";

const EXAMPLES_DIR = fileURLToPath(new URL("../examples/", import.meta.url));
const STD_DIR = fileURLToPath(new URL("../std/", import.meta.url));
const playground = listExamples(EXAMPLES_DIR);
const bench = listExamples(fileURLToPath(new URL("../lab/kernels/bench/", import.meta.url)));

/**
 * The host-side extern tables: one function group per namespace an example
 * may declare itself (`// externs: rho_clock`). The rho_clock pair is the
 * same table the compiler ships as the default host clock — `performance`
 * and `Date` are web standards Node also exposes — so a designated example
 * instantiates exactly the way `rho run` would bind it. A namespace named
 * in a header but missing here is a test-authoring error, not a silent
 * zero: the engine's own missing-import refusal is the honest answer, and
 * the loud error below points at the table instead.
 */
const HOST_EXTERN_TABLES = {
  rho_clock: {
    monotonicMs: () => performance.now(),
    wallEpochMs: () => Date.now(),
  },
};

/**
 * The harness plays the host: the built-in clock group binds exactly when a
 * program's wasm declares `rho_clock` (the pair std/clock wraps), a header
 * that names namespaces adds those groups from the tables above, and every
 * other program instantiates exactly as before.
 */
async function instantiate(wasm, externs = undefined) {
  const stdout = { text: "" };
  const groups = { ...(rhoClockGroupFor(wasm) ?? {}) };
  for (const ns of externs ?? []) {
    const table = HOST_EXTERN_TABLES[ns];
    assert.ok(table !== undefined, `no host table for extern namespace '${ns}' — add one to HOST_EXTERN_TABLES`);
    groups[ns] = { ...(groups[ns] ?? {}), ...table };
  }
  const imports = Object.keys(groups).length > 0 ? { imports: groups } : undefined;
  const instance = await instantiateRho(
    wasm.slice(),
    (chunk, fd) => {
      if (fd === 1) stdout.text += chunk;
    },
    undefined,
    imports,
  );
  const result = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  return { result, live, stdout: stdout.text };
}

/**
 * The disk resolver the CLI compiles with: an import path as written,
 * resolved against the importing file's directory — which also serves the
 * std units importing each other by bare name, since a dep-routed unit's
 * display path sits under the std root. The website resolves the very same
 * paths against the units its build copies beside the pages.
 */
function resolveExampleImport(path, importingFile) {
  try {
    return readFileSync(resolve(dirname(resolve(importingFile)), path), "utf8");
  } catch {
    return null;
  }
}

/**
 * The builtin `std` dependency every host registers: the harness plays the
 * CLI here, pointing `std` at the repo's `std/` directory, so an example's
 * `import "std/fmt";` routes there exactly as it does under `rho run`.
 */
function builtinStdScopes(projectDir) {
  return [{ dir: projectDir, dependencies: [{ name: "std", root: STD_DIR }] }];
}

async function run(text, file, externs) {
  const compiled = compile(text, {
    path: join(EXAMPLES_DIR, file),
    resolve: resolveExampleImport,
    scopes: builtinStdScopes(EXAMPLES_DIR),
  });
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.equal(compiled.rcVerify?.ok, true, "RC balance verification failed");
  return { ...(await instantiate(compiled.wasm, externs)), wasmBytes: compiled.wasm.length };
}

describe("showcased examples (examples/)", () => {
  it("has playground examples and benchmark programs to show", () => {
    assert.ok(playground.length >= 5, "expected at least 5 playground examples");
    assert.ok(bench.length >= 3, "expected at least 3 benchmark programs");
  });

  for (const example of [...playground, ...bench]) {
    it(`${example.file}: compiles, returns the documented value, leaks nothing, is formatter-clean`, async () => {
      const { result, live } = await run(example.text, example.file, example.externs);
      assert.equal(String(result), example.expect);
      assert.equal(live, 0, "__rho_live_objects() must be 0 after main() returns");
      assert.equal(
        format(example.text),
        example.text,
        "showcased programs must already be in canonical format",
      );
    });
    if (example.expectPrint !== undefined) {
      it(`${example.file}: prints exactly the lines in its // expect-print: header`, async () => {
        const { stdout } = await run(example.text, example.file, example.externs);
        assert.equal(stdout, example.expectPrint.join("\n") + "\n");
      });
    }
  }
});

/**
 * The example projects: directories under `examples/projects/` holding a
 * `rho.toml` manifest. A project is a multi-file program — an entry
 * file, local modules and possibly path dependencies — exactly the
 * shape `rho run` builds inside such a directory.
 */
function listProjects(projectsDir) {
  return readdirSync(projectsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(projectsDir, entry.name, "rho.toml"))
    .filter((manifestPath) => statSync(manifestPath, { throwIfNoEntry: false })?.isFile() === true)
    .sort()
    .map((manifestPath) => loadProject(manifestPath));
}

/**
 * One project, loaded and validated the way the CLI loads it: the
 * manifest parsed, its dependency graph walked (a dependency may carry
 * its own rho.toml; the walk errors on a bad one), the entry checked
 * to exist. The scope shape here is the compiler's `ProjectScope`,
 * which is what `compileProject` routes `name/…` imports with.
 */
function loadProject(manifestPath) {
  const dir = dirname(manifestPath);
  const display = (p) => p.split(sep).join("/");
  const manifest = loadManifest(manifestPath);
  const entry = entryPath(manifest);
  const scopes = loadDependencyScopes(manifest).map((scope) => ({
    dir: display(scope.dir),
    dependencies: scope.dependencies.map((dep) => ({ name: dep.name, root: display(dep.root) })),
  }));
  // The builtin `std` dependency, exactly as the CLI registers it: on the
  // root scope's table, unless the manifest declares a `std` of its own.
  if (!scopes[0].dependencies.some((dep) => dep.name === "std")) {
    scopes[0].dependencies.push({ name: "std", root: STD_DIR });
  }
  return {
    name: manifest.name,
    dir,
    entry,
    /** The entry for display: relative to the project's directory. */
    entryLabel: relative(dir, entry).split(sep).join("/"),
    scopes,
  };
}

/**
 * The disk resolver the CLI compiles with: an import path as written,
 * resolved against the importing file's directory; null when unread.
 */
function diskResolver() {
  return (path, importingFile) => {
    const baseDir = dirname(resolve(importingFile === "<root>" ? process.cwd() : importingFile));
    try {
      return readFileSync(resolve(baseDir, path), "utf8");
    } catch {
      return null;
    }
  };
}

/** Every `.rho` file under `root`, recursively, sorted. */
function rhoFiles(root) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "target") continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".rho")) found.push(full);
    }
  };
  walk(root);
  return found.sort();
}

describe("showcased example projects (examples/projects/*/rho.toml)", () => {
  const projects = listProjects(fileURLToPath(new URL("../examples/projects/", import.meta.url)));

  it("has at least one multi-file example project to show", () => {
    assert.ok(projects.length >= 1, "expected at least one examples/projects/* project with a rho.toml");
  });

  for (const project of projects) {
    const label = `${project.name} (${project.entryLabel} and its imports)`;

    it(`${label}: builds through the manifest, returns the documented value, leaks nothing`, async () => {
      const source = readFileSync(project.entry, "utf8");
      const compiled = compileProject(source, {
        path: project.entry,
        resolve: diskResolver(),
        scopes: project.scopes,
      });
      assert.equal(
        compiled.result.ok,
        true,
        `compile failed:\n${compiled.result.diagnostics
          .map((d) => `${d.severity}: ${d.message}`)
          .join("\n")}`,
      );
      assert.equal(compiled.result.rcVerify?.ok, true, "RC balance verification failed");
      const { result, live } = await instantiate(compiled.result.wasm);
      assert.equal(live, 0, "__rho_live_objects() must be 0 after main() returns");
      // The documented value lives in the entry file's header, read with
      // the same parser the single-file examples use.
      const example = parseExample(project.entry, source);
      assert.equal(String(result), example.expect);
    });

    it(`${label}: is formatter-clean in every source file`, () => {
      for (const file of rhoFiles(project.dir)) {
        const text = readFileSync(file, "utf8");
        assert.equal(
          format(text),
          text,
          `${file}: showcased projects must be in canonical format`,
        );
      }
    });

    it(`${label}: prints exactly the // expect-print: lines of its entry file`, async () => {
      const source = readFileSync(project.entry, "utf8");
      const example = parseExample(project.entry, source);
      if (example.expectPrint === undefined) return;
      const compiled = compileProject(source, {
        path: project.entry,
        resolve: diskResolver(),
        scopes: project.scopes,
      });
      assert.equal(compiled.result.ok, true, "compile failed");
      const { stdout } = await instantiate(compiled.result.wasm);
      assert.equal(stdout, example.expectPrint.join("\n") + "\n");
    });
  }
});
