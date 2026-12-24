import { describe, it } from "node:test";
import { repoDependencyTable } from "./package-catalog.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compile,
  compileProject,
  format,
  instantiateRho,
  rhoClockGroupFor,
  rhoEnvGroupFor,
  rhoProcessGroupFor,
} from "../packages/compiler/dist/src/index.js";
import { wasiByteImports } from "../packages/cli/dist/wasi.js";
import {
  entryPath,
  loadDependencyScopes,
  loadManifest,
} from "../packages/cli/dist/manifest.js";
import { listExamples, parseExample } from "./examples.mjs";
import { diskResolver } from "./import-resolver.mjs";

const EXAMPLES_DIR = fileURLToPath(new URL("../examples/", import.meta.url));
const STD_DIR = fileURLToPath(new URL("../std/", import.meta.url));
const CLI_PATH = fileURLToPath(new URL("../packages/cli/dist/cli.js", import.meta.url));
const playground = listExamples(EXAMPLES_DIR);
const bench = listExamples(fileURLToPath(new URL("../lab/kernels/bench/", import.meta.url)));

/**
 * The host-side extern tables, one function group per namespace, and the
 * per-file registry naming which showcased program declares which namespace
 * itself (rather than through a std unit). The registry is explicit harness
 * code — never a convention inside the example's comments. The rho_clock
 * pair is the same table the compiler ships as the default host clock —
 * `performance` and `Date` are web standards Node also exposes — so the
 * designated example instantiates exactly the way `rho run` would bind it.
 * A file named here whose wasm declares no import from the namespace fails
 * the run loudly, as does a namespace with no table below.
 */
const HOST_EXTERN_TABLES = {
  rho_clock: {
    monotonicMs: () => performance.now(),
    wallEpochMs: () => Date.now(),
  },
  // The recorded net's registry entry: the group itself builds inside
  // instantiate (the shims read the module's memory, which only exists
  // once the instance does) — this row just names the namespace served.
  rho_fetch: {},
};

const FILE_EXTERNS = new Map([
  ["62-extern-clock.rho", ["rho_clock"]],
  ["93-async-timeout.rho", ["rho_fetch", "rho_clock"]],
]);

/**
 * The recorded net the async examples race against (the playground's
 * `rho_fetch` group): a fixed table of url -> recorded response body. The
 * shim answers a recorded page on a LATER turn — queueMicrotask, never
 * re-entrantly inside the import call, the delivery law — and never
 * answers an unrecorded one, which is exactly how the timeout race's
 * second arm loses its operation and the clock wins.
 */
const RECORDED_FETCHES = {
  "https://rho.example/greeting": "hello from the recorded net",
};

/** The input file the fs-tier examples read, and the doc example's own
 * output pins rebuilt it from: two lines, the first carrying the pattern
 * `rho`, the second not — one hit for grep, two lines for wc, bytes for
 * cat. */
const EXAMPLE_FS_INPUT = "rho is a WebAssembly-first programming language.\nplain text below.\n";

/**
 * The harness plays the host: the built-in clock group binds exactly when a
 * program's wasm declares `rho_clock` (the pair std/clock wraps), the
 * per-file registry adds those groups from the tables above, and the
 * built-in program environment binds exactly when a program's wasm declares
 * `rho_env` (std/env's group, answered from the fixed snapshot below — the
 * example's own name leading, one argument and one variable behind it, so
 * an env-reading example runs deterministically exactly the way
 * `rho run examples/86-greet.rho Ada` would). Every other program
 * instantiates exactly as before.
 */
const ENV_SNAPSHOT_VARS = [["GREETING_NAME", "Grace"]];

async function instantiate(wasm, externs = undefined, file = undefined) {
  const stdout = { text: "" };
  const groups = {
    ...(rhoClockGroupFor(wasm) ?? {}),
    ...(rhoEnvGroupFor(wasm, {
      args: [file ?? "program.rho", "Ada"],
      vars: ENV_SNAPSHOT_VARS,
    }) ?? {}),
    // The process surface: the cancellation poll answers false (a host
    // that never sets it — the law the std/process examples state), exit
    // ends the run, the interrupt registration refuses by name.
    ...(rhoProcessGroupFor(wasm) ?? {}),
  };
  for (const ns of externs ?? []) {
    const table = HOST_EXTERN_TABLES[ns];
    assert.ok(table !== undefined, `no host table for extern namespace '${ns}' — add one to HOST_EXTERN_TABLES`);
    groups[ns] = { ...(groups[ns] ?? {}), ...table };
  }
  // The fs seam: a program whose wasm declares the preview1 file
  // functions runs against the CLI's own fs host over a fresh temp dir,
  // seeded with the input.txt the file tools read, removed when the run
  // ends — the same shim `rho run` binds, rooted where the program works.
  const wantsFs = WebAssembly.Module.imports(
    await WebAssembly.compile(wasm),
  ).some((imp) => imp.module === "wasi_snapshot_preview1");
  let fsDir = null;
  let fsHost = null;
  if (wantsFs) {
    fsDir = mkdtempSync(join(tmpdir(), "rho-example-fs-"));
    writeFileSync(join(fsDir, "input.txt"), EXAMPLE_FS_INPUT, "utf8");
    fsHost = wasiByteImports(
      (bytes, fd) => {
        // The fs seam's writer hands over BYTES (the byte host's law); the
        // helper's stdout is the decoded text the program printed.
        if (fd === 1) stdout.text += new TextDecoder().decode(bytes);
      },
      undefined,
      { root: fsDir },
    );
  }
  if (fsHost !== null) groups.wasi_snapshot_preview1 = fsHost.imports.wasi_snapshot_preview1;
  // The recorded net: instance-bound shims (the answers cross as strings
  // in the module's own memory), resolving on a later turn through the
  // resolve the asyncHosts wrap appends.
  let instanceRef = null;
  if ((externs ?? []).includes("rho_fetch")) {
    const view = () => new DataView(instanceRef.exports.memory.buffer);
    const readString = (ptr) => {
      const len = view().getUint32(ptr + 12, true);
      return new TextDecoder().decode(new Uint8Array(instanceRef.exports.memory.buffer, ptr + 24, len));
    };
    const writeString = (text) => {
      const bytes = new TextEncoder().encode(text);
      const alloc = instanceRef.exports.rho_abi_alloc;
      const ptr = alloc(bytes.length, 1);
      view().setUint32(ptr + 12, bytes.length, true);
      new Uint8Array(instanceRef.exports.memory.buffer, ptr + 24, bytes.length).set(bytes);
      return ptr;
    };
    const leftovers = [];
    const fetchGroup = {
      fetch: (urlPtr, _ticket, resolve) => {
        const body = RECORDED_FETCHES[readString(urlPtr)];
        if (body !== undefined) queueMicrotask(() => resolve(1, writeString(body)));
        else leftovers.push(resolve);
      },
      leftovers,
    };
    groups.rho_fetch = fetchGroup;
  }
  const opts =
    Object.keys(groups).length > 0 ? { imports: groups, asyncHosts: true } : { asyncHosts: true };
  const instance = await instantiateRho(
    wasm.slice(),
    (chunk, fd) => {
      if (fd === 1) stdout.text += chunk;
    },
    undefined,
    opts,
  );
  fsHost?.attach(instance);
  instanceRef = instance;
  const result = instance.exports.main();
  // An async program's deliveries land after main's frame returned (the
  // re-entrancy law): give the queued resolves and the clock's timer their
  // turns before the leak check reads — the poll ends at the deterministic
  // end state (every recorded example drains to zero) with a generous cap
  // for a loaded machine's timer lag. A program with no pending async face
  // reads zero on the first turn and answers exactly as before.
  for (let turn = 0; turn < 50; turn++) {
    await new Promise((r) => setTimeout(r, 5));
    if (instance.exports.__rho_live_objects() === 0) break;
  }
  // The recorded host's end-of-run sweep: the run has decided its races;
  // every ticket still pending settles with a rejection (the losing arm's
  // decided flag makes the turn a no-op), and one more turn lands it.
  for (const leftover of (groups.rho_fetch?.leftovers ?? [])) leftover(0);
  await new Promise((r) => setTimeout(r, 5));
  const live = instance.exports.__rho_live_objects();
  if (fsDir !== null) rmSync(fsDir, { recursive: true, force: true });
  return { result, live, stdout: stdout.text };
}

/**
 * The disk resolver the CLI compiles with (tools/import-resolver.mjs): the
 * module law's answer — a located source for a file module, the whole
 * directory module for an entry probe — resolved against the importing
 * file's directory, which also serves the std units importing each other by
 * bare name, since a dep-routed unit's display path sits under the std
 * root. The website resolves the very same paths against the units its
 * build copies beside the pages.
 */
const resolveExampleImport = diskResolver();

/**
 * The builtin `std` dependency every host registers: the harness plays the
 * CLI here, pointing `std` at the repo's `std/` directory, so an example's
 * `import "std/fmt";` routes there exactly as it does under `rho run`.
 */
function builtinStdScopes(projectDir) {
  // The whole repo table: the builtin std plus every @rho-libs package —
  // the resolver pulls only the modules an example actually imports.
  return [{ dir: projectDir, dependencies: repoDependencyTable() }];
}

async function run(text, file) {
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
  return { ...(await instantiate(compiled.wasm, FILE_EXTERNS.get(file), file)), wasmBytes: compiled.wasm.length };
}

describe("showcased examples (examples/)", () => {
  it("has playground examples and benchmark programs to show", () => {
    assert.ok(playground.length >= 5, "expected at least 5 playground examples");
    assert.ok(bench.length >= 3, "expected at least 3 benchmark programs");
  });

  for (const example of [...playground, ...bench]) {
    it(`${example.file}: compiles, runs cleanly, leaks nothing, is formatter-clean`, async () => {
      const { live } = await run(example.text, example.file);
      assert.equal(live, 0, "__rho_live_objects() must be 0 after main() returns");
      assert.equal(
        format(example.text),
        example.text,
        "showcased programs must already be in canonical format",
      );
    });
  }

  it("every example carries exactly the one `// title:` metadata line", () => {
    for (const example of [...playground, ...bench]) {
      const rest = example.text.slice(example.text.indexOf("\n") + 1);
      assert.doesNotMatch(
        rest,
        /^\/\/ [A-Za-z][\w-]*: /,
        `${example.file}: the title line is an example's only metadata comment — what the program computes is pinned by real tests in tests/examples/, never by a comment`,
      );
    }
  });

  it("the multi-unit chain example bridges through From with no mapErr (spec/style.md's Errors law)", () => {
    // An example chaining several units' errors through `?` carries a
    // small local enum — one variant per unit, a `From` bridge apiece —
    // so no crossing spells a `mapErr` and a failure reports through the
    // synthesized Show on main's one error line. 39 is the showcased
    // chain (csv, parse and json all refuse into main); a new multi-unit
    // chain takes the same shape and joins this pin.
    const ex = playground.find((e) => e.file === "39-csv-to-json.rho");
    assert.ok(ex, "the csv-to-json chain example is on the playground list");
    // The scan judges the code, not the prose: comment lines come out
    // first (the header may name mapErr to say the chain avoids it).
    const code = ex.text
      .split("\n")
      .filter((l) => !l.trimStart().startsWith("//"))
      .join("\n");
    assert.doesNotMatch(code, /\bmapErr\b/, "the multi-unit chain must not spell mapErr");
    assert.match(ex.text, /enum AppErr \{/, "the chain carries a local error enum");
    assert.match(ex.text, /fn main\(\) -> Result\[i32, AppErr\]/, "main answers the local error type");
    const bridges = [...ex.text.matchAll(/impl From\[(\w+)\.\w+Err\] for AppErr/g)].map((m) => m[1]);
    assert.deepEqual(bridges.sort(), ["csv", "json", "parse"], "one From bridge per unit the chain lifts");
  });
});

/**
 * The threads tier's showcased examples. The tier's declaration is the
 * build switch (`[build].features = ["threads"]`), so the pool legs run
 * each file's threads build through the real CLI pool on the prebuilt
 * module — `rho run --workers N` — while the default build's serial arm
 * is what the in-process leg above already compiles, runs and holds
 * leak-free. The examples are dual-arm (the threads arm under
 * `#[cfg(threads)]`, the baseline under `#[cfg(not(threads))]`), and
 * their headers state the law this leg pins: the serial, the one-worker
 * and the four-worker answers are byte-identical — the split and the
 * reduction order are the workload's own, never the scheduler's — and
 * the run's exit law is the leak check (a main that leaves heap objects
 * alive fails the run, so status 0 is the clean-and-leak-free verdict).
 * Three rounds per pool size: a flaky verdict says so.
 */
it("93-async-timeout.rho: the recorded fetch wins the first race, the clock wins the second", async () => {
  const example = playground.find((e) => e.file === "93-async-timeout.rho");
  assert.ok(example, "the async timeout example is on the playground list");
  const { stdout, live } = await run(example.text, example.file);
  assert.equal(stdout, "got hello from the recorded net\ntimed out\n");
  assert.equal(live, 0, "the losing deliveries cost nothing and the run leaks nothing");
});

describe("showcased threads examples (the pool legs)", () => {
  const THREAD_EXAMPLES = ["90-parallel-filter.rho", "91-ring-pipeline.rho", "100-atomic-ledger.rho"];

  for (const file of THREAD_EXAMPLES) {
    it(`${file}: the pool answers the serial arm's exact bytes at workers 1 and 4`, async () => {
      const example = playground.find((e) => e.file === file);
      assert.ok(example, `${file}: the threads example is on the playground list`);
      // The serial baseline: the default build's arm, in-process — the
      // stdout the pool runs must repeat byte for byte.
      const serial = compile(example.text, {
        path: join(EXAMPLES_DIR, file),
        resolve: resolveExampleImport,
        scopes: builtinStdScopes(EXAMPLES_DIR),
      });
      assert.equal(
        serial.ok,
        true,
        `serial compile failed:\n${serial.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
      );
      const serialRun = await instantiate(serial.wasm, FILE_EXTERNS.get(file), file);
      assert.equal(serialRun.result, 0, `${file}: the serial arm must pass`);
      assert.equal(serialRun.live, 0, "the serial arm must leak nothing");
      // The threads build: the pool legs need the tier's shared memory,
      // which the declaration switches on — and the RC balance verifier
      // runs over the threads arm's own borrow graph.
      const threads = compile(example.text, {
        path: join(EXAMPLES_DIR, file),
        resolve: resolveExampleImport,
        scopes: builtinStdScopes(EXAMPLES_DIR),
        build: { features: ["threads"] },
      });
      assert.equal(
        threads.ok,
        true,
        `threads compile failed:\n${threads.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
      );
      assert.equal(threads.rcVerify?.ok, true, "RC balance verification failed");
      const dir = mkdtempSync(join(tmpdir(), "rho-example-threads-"));
      try {
        const modulePath = join(dir, file.replace(/\.rho$/, ".wasm"));
        writeFileSync(modulePath, Buffer.from(threads.wasm));
        for (const workers of [1, 4]) {
          for (let round = 0; round < 3; round++) {
            const run = spawnSync(process.execPath, [CLI_PATH, "run", "--workers", String(workers), modulePath], {
              encoding: "utf8",
            });
            assert.equal(run.status, 0, `${file}: workers ${workers} round ${round} failed: ${run.stderr}`);
            assert.equal(
              run.stdout,
              serialRun.stdout,
              `${file}: workers ${workers} round ${round} must repeat the serial arm's exact bytes`,
            );
          }
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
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
    scopes[0].dependencies.push(...repoDependencyTable());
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

/** Every `*.test.rho` under `root`, recursively, sorted. */
function projectTestFiles(root) {
  return rhoFiles(root).filter((file) => file.endsWith(".test.rho"));
}

describe("showcased example projects (examples/projects/*/rho.toml)", () => {
  const projects = listProjects(fileURLToPath(new URL("../examples/projects/", import.meta.url)));

  it("has at least one multi-file example project to show", () => {
    assert.ok(projects.length >= 1, "expected at least one examples/projects/* project with a rho.toml");
  });

  for (const project of projects) {
    const label = `${project.name} (${project.entryLabel} and its imports)`;

    it(`${label}: builds through the manifest, runs cleanly, leaks nothing`, async () => {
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
      const { live } = await instantiate(compiled.result.wasm);
      assert.equal(live, 0, "__rho_live_objects() must be 0 after main() returns");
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

    // The project's in-code test suites (its own `src/*.test.rho`), built
    // with the project's manifest exactly the way `rho test` inside the
    // project directory builds them. A suite's `main` answers
    // `test.exitCode`: 0 when every check passed — the only green this
    // harness accepts.
    for (const testFile of projectTestFiles(project.dir)) {
      const label = `${project.name} ${relative(project.dir, testFile).split(sep).join("/")}`;
      it(`${label}: every check passes, leaks nothing`, async () => {
        const source = readFileSync(testFile, "utf8");
        const compiled = compileProject(source, {
          path: testFile,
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
        const { result, live } = await instantiate(compiled.result.wasm);
        assert.equal(result, 0, `${label}: test.exitCode must be 0 — a check failed`);
        assert.equal(live, 0, "__rho_live_objects() must be 0 after main() returns");
      });
    }
    it(`${project.name}: carries at least one in-code test suite`, () => {
      assert.ok(
        projectTestFiles(project.dir).length >= 1,
        `${project.dir}: an example project pins its behavior with src/*.test.rho suites`,
      );
    });
  }
});

/**
 * The boundary showcase projects: example projects whose host side is a
 * JavaScript driver — `host/driver.mjs` beside the sources — run against
 * the web glue the CLI generates for the project (`rho build --web
 * --dts`). The map is explicit harness code, like FILE_EXTERNS above: a
 * project not named here loses its host leg silently, so the guard below
 * refuses a directory that carries a driver the map does not name, and a
 * named project whose driver vanished fails loudly. The build runs in a
 * fresh scratch under the repo root — the generated glue imports
 * `@play-rho/runtime` by bare specifier, and a scratch inside the
 * workspace resolves it the way any consumer's project does — and the
 * driver's own run is held to the exit law: 0 only when every in-code
 * check passed, with the run's output printed under a failing line. The
 * rho-computable half of each project pins in its own `src/*.test.rho`
 * suite (the legs above); these legs hold the JavaScript side.
 */
const BOUNDARY_DRIVERS = [
  { name: "counter-handle", driver: "host/driver.mjs" },
  { name: "async-weather", driver: "host/driver.mjs" },
  { name: "parse-results", driver: "host/driver.mjs" },
  { name: "dyn-walk", driver: "host/driver.mjs" },
];

describe("the boundary showcase projects' JS drivers (examples/projects/*/host)", () => {
  const projectsRoot = fileURLToPath(new URL("../examples/projects/", import.meta.url));
  const scratchRoot = fileURLToPath(new URL("../.scratch/", import.meta.url));

  it("every project carrying a host driver is named in the map", () => {
    for (const entry of readdirSync(projectsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (existsSync(join(projectsRoot, entry.name, "host", "driver.mjs"))) {
        assert.ok(
          BOUNDARY_DRIVERS.some((project) => project.name === entry.name),
          `${entry.name}: a project with a host driver must ride the boundary map`,
        );
      }
    }
  });

  for (const { name, driver } of BOUNDARY_DRIVERS) {
    it(`${name}: builds with --web and the JS driver's checks pass`, async () => {
      const projectDir = join(projectsRoot, name);
      assert.equal(existsSync(join(projectDir, "rho.toml")), true, `${name}: the project must exist`);
      const driverPath = join(projectDir, driver);
      assert.equal(existsSync(driverPath), true, `${name}: the driver must exist`);
      mkdirSync(scratchRoot, { recursive: true });
      const scratch = mkdtempSync(join(scratchRoot, `rho-boundary-${name}-`));
      try {
        const build = spawnSync(
          process.execPath,
          [CLI_PATH, "build", "-o", join(scratch, `${name}.wasm`), "--web", "--dts"],
          { cwd: projectDir, encoding: "utf8" },
        );
        assert.equal(build.status, 0, `the web build failed:\n${build.stdout}${build.stderr}`);
        const run = spawnSync(process.execPath, [driverPath, scratch], { encoding: "utf8" });
        assert.equal(
          run.status,
          0,
          `${name}: the driver's checks must pass (exit 0):\n${run.stdout}${run.stderr}`,
        );
        assert.match(run.stdout, new RegExp(`^${name}: all checks passed$`, "m"), run.stdout);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    });
  }
});
