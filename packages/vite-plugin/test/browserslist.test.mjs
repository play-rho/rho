/**
 * Tests of the vite plugin's browserslist auto-config: when the user has
 * NOT configured the plugin's compile features, the plugin reads the
 * project's browserslist (a `.browserslistrc` file or a package.json
 * `browserslist` field, walking up from the vite root) and maps it onto the
 * SIMD feature gate. Explicit configuration always wins; a config that can
 * select engines without wasm SIMD turns the surface off with an INFO log;
 * a query the plugin cannot parse is an honest build error.
 *
 * The unit tests pin the decision table; the build tests run real `vite
 * build`s over a SIMD-using fixture and a captured logger, so the INFO
 * lines and the E0213 diagnostics are the ones a user would see.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { build } from "vite";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { rhoPlugin, browserslistSimdDecision, browserslistFeatureDecision, browserslistForRoot } from "../dist/index.js";
import { SCRATCH_ROOT } from "../../../packages/cli/test/scratch-root.mjs";

const SIMD_FIXTURE = fileURLToPath(new URL("./fixture-simd", import.meta.url));

/** A vite Logger that records every message instead of printing it. */
function captureLogger() {
  const lines = [];
  return Object.assign(
    (msg) => lines.push(msg),
    {
      lines,
      info(msg) { lines.push(msg); },
      warn(msg) { lines.push(msg); },
      warnOnce(msg) { lines.push(msg); },
      error(msg) { lines.push(msg); },
      clearScreen() {},
      hasErrorLogged() { return false; },
    },
  );
}

/** The messages a build's logger captured, as one string. */
function captured(logger) {
  return logger.lines.join("\n");
}

/** Build one of the suite's fixtures; the captured logger comes back (or is the one passed in). */
async function buildFixture(root, pluginOptions, logger = captureLogger()) {
  await build({
    root,
    customLogger: logger,
    plugins: [rhoPlugin(pluginOptions ?? {})],
    build: {
      outDir: join(root, "out"),
      emptyOutDir: true,
      target: "es2022",
      rollupOptions: {
        input: join(root, "index.ts"),
        output: { entryFileNames: "[name].js" },
        preserveEntrySignatures: "strict",
      },
    },
  });
  return logger;
}

/** A scratch project with the given files written in. */
function makeApp(extraFiles = {}, source = null) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-bl-"));
  writeFileSync(
    join(dir, "app.rho"),
    source ??
      [
        "fn main() -> i32 {",
        "  let v = 1.0f32.f32x4Splat();",
        "  if v.f32x4ExtractLane(0) == 1.0 { 0 } else { 1 }",
        "}",
      ].join("\n"),
  );
  writeFileSync(
    join(dir, "index.ts"),
    'import { main } from "./app.rho";\nexport const status = await main();\n',
  );
  for (const [name, text] of Object.entries(extraFiles)) {
    const path = join(dir, name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
  }
  return dir;
}

describe("browserslist decision table", () => {
  it("modern queries keep the SIMD surface on", () => {
    for (const queries of [
      ["defaults"],
      ["last 2 versions"],
      ["chrome 91"],
      ["chrome >= 91"],
      ["firefox 100"],
      ["safari 16.4"],
      ["ios_saf 16.4"],
      ["ios 16.4"],
      ["node 16.4"],
      ["node 18"],
      ["not dead"],
      ["defaults", "not dead"],
      ["firefox esr"],
      ["since 2024"],
      ["last 2 chrome versions"],
      ["chrome 91-120"],
      ["unreleased versions"],
    ]) {
      const decision = browserslistSimdDecision(queries);
      assert.equal(decision.simd, true, `${JSON.stringify(queries)} must keep simd on: ${decision.reason}`);
    }
  });

  it("queries that can select pre-SIMD engines turn the surface off, naming why", () => {
    for (const [queries, pattern] of [
      [["chrome 88"], /before Chrome 91/],
      [["safari < 16.4"], /before Safari 16\.4/],
      [["ios 15"], /before iOS Safari 16\.4/],
      [["node 16"], /before Node\.js 16\.4/],
      [["ie 11"], /never shipped wasm SIMD/],
      [["op_mini all"], /never shipped/],
      [["dead"], /dead engines/],
      [["last 30 versions"], /Safari versions before 16\.4/],
      [["since 2022"], /before 16\.4/],
      [["> 0.5%"], /usage/],
      [["not chrome >= 91"], /unbounded complement/],
    ]) {
      const decision = browserslistSimdDecision(queries);
      assert.equal(decision.simd, false, `${JSON.stringify(queries)} must turn simd off`);
      assert.match(decision.reason, pattern, `${JSON.stringify(queries)} must name the reason`);
    }
  });

  it("one mixed query among capable ones still turns the surface off (conservative)", () => {
    const decision = browserslistSimdDecision(["chrome 120", "> 0.5%", "firefox 130"]);
    assert.equal(decision.simd, false);
    assert.match(decision.reason, /usage/);
  });

  it("the per-feature mapping answers simd through the table and never auto-enables a reserved tier", () => {
    // The simd row rides the same votes the SIMD question always asked.
    const capable = browserslistFeatureDecision(["defaults"], ["simd"]);
    assert.equal(capable.length, 1);
    assert.equal(capable[0].feature, "simd");
    assert.equal(capable[0].enabled, true);
    const disabling = browserslistFeatureDecision(["safari < 16.4"], ["simd"]);
    assert.equal(disabling[0].enabled, false);
    assert.match(disabling[0].reason, /before Safari 16\.4/);
    // A reserved tier has no pinned availability data: no config can prove
    // it, so auto mode never declares one — the explicit `features` option
    // is the only spelling that does.
    const reserved = browserslistFeatureDecision(["defaults", "not dead"], ["threads"]);
    assert.equal(reserved[0].enabled, false);
    assert.match(reserved[0].reason, /tier is reserved and this plugin carries no availability data/);
    // Two features, one answer each, in the requested order.
    const mixed = browserslistFeatureDecision(["chrome 120"], ["simd", "threads"]);
    assert.deepEqual(mixed.map((d) => d.feature), ["simd", "threads"]);
    assert.equal(mixed[0].enabled, true);
    assert.equal(mixed[1].enabled, false);
  });

  it("a query the plugin cannot parse is an honest error, not a guess", () => {
    assert.throws(
      () => browserslistSimdDecision(["chrome 91 and last 2 versions"]),
      /unsupported browserslist query 'chrome 91 and last 2 versions'/,
    );
    assert.throws(
      () => browserslistSimdDecision(["chrome 91", "92"]),
      /unsupported browserslist query '92'/,
      "the bare-version continuation shorthand is out of the subset",
    );
  });
});

describe("browserslist discovery", () => {
  it("finds the package.json browserslist field and the .browserslistrc file, walking up", () => {
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-bl-find-"));
    try {
      assert.equal(browserslistForRoot(dir), null, "no config anywhere up the tree");
      writeFileSync(join(dir, ".browserslistrc"), "chrome 88\n");
      const rc = browserslistForRoot(dir);
      assert.ok(rc, ".browserslistrc found");
      assert.deepEqual(rc.queries, ["chrome 88"]);
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", browserslist: ["safari < 16.4"] }));
      const pkg = browserslistForRoot(dir);
      assert.ok(pkg, "package.json found");
      assert.deepEqual(pkg.queries, ["safari < 16.4"], "the package.json field wins over .browserslistrc");
      // A comma-separated string field splits like the file does.
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", browserslist: "defaults, not dead" }));
      const str = browserslistForRoot(dir);
      assert.deepEqual(str.queries, ["defaults", "not dead"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("comments and blank lines do not become queries", () => {
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-bl-cmt-"));
    try {
      writeFileSync(join(dir, ".browserslistrc"), "# targets\n\nchrome 88 # pinned for the test rig\n");
      const rc = browserslistForRoot(dir);
      assert.deepEqual(rc.queries, ["chrome 88"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("browserslist auto-config in a vite build", () => {
  it("a modern browserslist keeps the SIMD surface and the fixture builds and runs", async () => {
    const dir = makeApp({ ".browserslistrc": "chrome 91\n" });
    try {
      const logger = await buildFixture(dir);
      assert.doesNotMatch(captured(logger), /SIMD builtin surface off/);
      const out = await import(new URL(`file://${join(dir, "out", "index.js")}`).href);
      assert.equal(out.status, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a pre-SIMD browserslist disables the surface: the SIMD fixture fails with E0213, and the INFO log says so", async () => {
    const dir = makeApp({ ".browserslistrc": "safari < 16.4\n" });
    try {
      const logger = captureLogger();
      await assert.rejects(
        () => buildFixture(dir, {}, logger),
        /E0213.*SIMD method 'f32x4Splat' is disabled by this build/,
        "the build must fail at the SIMD call site",
      );
      assert.match(captured(logger), /selected engines without the wasm 'simd' tier/);
      assert.match(captured(logger), /'safari < 16\.4' includes versions before Safari 16\.4/);
      assert.match(captured(logger), /rhoPlugin\(\{ features: \[\.\.\.\] \}\) overrides/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a pre-SIMD browserslist outranks the manifest's own [build] features list", async () => {
    // The precedence law the plugin's doc comment spells: explicit plugin
    // configuration wins, then the project's browserslist (the run target's
    // own statement), then the manifest's [build] features, then the
    // compiler's default. A manifest that spells ["simd"] under a
    // pre-SIMD browserslist still compiles the scalar build.
    const dir = makeApp({
      ".browserslistrc": "chrome 88\n",
      "rho.toml": ['[package]', 'name = "app"', "[build]", 'features = ["simd"]', ""].join("\n"),
    });
    try {
      const logger = captureLogger();
      await assert.rejects(
        () => buildFixture(dir, {}, logger),
        /E0213/,
        "the browserslist's off decision beats the manifest's spelled tier",
      );
      assert.match(captured(logger), /'chrome 88' includes versions before Chrome 91/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the INFO log fires even when the program carries no SIMD call (the gate, not the program, is logged)", async () => {
    const dir = makeApp(
      { ".browserslistrc": "chrome 88\n" },
      "fn main() -> i32 {\n  0\n}\n",
    );
    try {
      const logger = await buildFixture(dir);
      assert.match(captured(logger), /selected engines without the wasm 'simd' tier/);
      assert.match(captured(logger), /'chrome 88' includes versions before Chrome 91/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("explicit features win over a disabling browserslist, with the override logged", async () => {
    const dir = makeApp({ ".browserslistrc": "safari < 16.4\n" });
    try {
      const logger = await buildFixture(dir, { features: ["simd"] });
      assert.match(captured(logger), /the explicit feature list overrides the project's browserslist/);
      const out = await import(new URL(`file://${join(dir, "out", "index.js")}`).href);
      assert.equal(out.status, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the removed simd option is refused with the cure named", async () => {
    const dir = makeApp({ ".browserslistrc": "safari < 16.4\n" });
    try {
      await assert.rejects(
        () => buildFixture(dir, { simd: true }),
        /unknown rhoPlugin option 'simd' — removed: it was the deprecated spelling of 'features'/,
        "the refusal precedes any browserslist decision",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const noBrowserslist = makeApp();
    try {
      await assert.rejects(
        () => buildFixture(noBrowserslist, { simd: false }),
        /simd: false is features: \[\], simd: true is features: \["simd"\]/,
        "the refusal spells both mappings of the old value",
      );
    } finally {
      rmSync(noBrowserslist, { recursive: true, force: true });
    }
  });

  it("explicit features: [] turns the surface off without any browserslist in play", async () => {
    const dir = makeApp();
    try {
      const logger = captureLogger();
      await assert.rejects(
        () => buildFixture(dir, { features: [] }, logger),
        /E0213/,
        "the explicit gate must reject the SIMD call",
      );
      assert.doesNotMatch(captured(logger), /browserslist/, "no config exists, so no browserslist talk");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the package.json browserslist field drives the gate the same way", async () => {
    const dir = makeApp({ "package.json": JSON.stringify({ name: "app", browserslist: ["chrome 88"] }) });
    try {
      const logger = captureLogger();
      await assert.rejects(() => buildFixture(dir, {}, logger), /E0213/);
      assert.match(captured(logger), /package\.json.*selected engines without the wasm 'simd' tier/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an unsupported browserslist query is an honest build error", async () => {
    const dir = makeApp({ ".browserslistrc": "chrome 91 and last 2 versions\n" });
    try {
      const logger = captureLogger();
      // The query error is thrown from configResolved itself — it reaches
      // the build as the failure, naming the query and the escape hatch.
      await assert.rejects(
        () => buildFixture(dir, {}, logger),
        (err) => {
          assert.match(err.message, /unsupported browserslist query 'chrome 91 and last 2 versions'/);
          assert.match(err.message, /rhoPlugin\(\{ features: \.\.\. \}\)/, "the error names the escape hatch");
          return true;
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("without any browserslist anywhere the default (simd on) applies, silently", async () => {
    const dir = makeApp();
    try {
      const logger = await buildFixture(dir);
      assert.doesNotMatch(captured(logger), /browserslist/);
      assert.doesNotMatch(captured(logger), /SIMD/);
      const out = await import(new URL(`file://${join(dir, "out", "index.js")}`).href);
      assert.equal(out.status, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the committed simd fixture builds clean under the default gate (and its wasm carries v128)", async () => {
    const logger = await buildFixture(SIMD_FIXTURE);
    assert.doesNotMatch(captured(logger), /SIMD builtin surface off/);
    const out = await import(new URL(`file://${join(SIMD_FIXTURE, "out", "index.js")}`).href);
    assert.equal(out.status, 0);
    rmSync(join(SIMD_FIXTURE, "out"), { recursive: true, force: true });
  });
});
