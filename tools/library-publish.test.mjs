/**
 * The third-party library's publish proof — the offline round trip the
 * runbook describes (docs/release-gates.md, "Runbook 4 — a third-party rho
 * library: the npm package"):
 *
 * `npm publish` runs against a tiny local registry fixture — a loopback
 * HTTP server that speaks enough of the registry protocol (the PUT of the
 * publish document with its tarball attachment, the GET of the packument,
 * the GET of the tarball) to accept a real publish and serve the published
 * package back out. Then an empty consumer installs the library FROM that
 * registry — the declared runtime dependency resolving through the same
 * fixture — and the program runs with pinned values and a clean
 * environment.
 *
 * This is the honest offline stand-in for the registry: npm's real publish
 * path (the auth header, the packument PUT, the attachment bytes) and
 * npm's real install path (version resolution, dependency resolution,
 * tarball fetch) both run unmodified; only the far end is a fixture. What
 * it proves: a filled rho library package is publishable AS IS — the
 * manifest npm validates, the tarball npm builds, the dependency graph npm
 * resolves. Publishing itself stays the owner's step; no gate or test ever
 * touches the real registry.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadGateSkip } from "./load-gate.mjs";
import {
  LIB_NAME,
  LIB_VERSION,
  PINNED_OUTPUT,
  buildSampleLibrary,
  cleanEnv,
  compilerVersion,
  makeScratch,
  resolvableInConsumer,
  runEnv,
  tail,
  writeConsumer,
} from "./sample-library.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const TSC = join(ROOT, "node_modules", ".bin", "tsc");

// The load gate (tools/load-gate.mjs): the npm spawn storm skips with a
// named line on a saturated machine instead of piling onto the runner that
// dies there.
const loadSkip = loadGateSkip();

/**
 * The local registry fixture. It stores what publish PUTs (the packument,
 * minus the attachment table, plus the attachment bytes) and serves the
 * two GETs an install needs. One route answers what the fixture stored, so
 * the test can pin the publish's content.
 */
function startRegistry() {
  /** name -> packument (attachments stripped); "<file>.tgz" -> bytes. */
  const docs = new Map();
  const attachments = new Map();
  const published = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const put = /^\/([^/?]+)(\?write=true)?$/.exec(req.url);
      if (req.method === "PUT" && put) {
        const name = decodeURIComponent(put[1]);
        const doc = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        for (const [file, att] of Object.entries(doc._attachments ?? {})) {
          attachments.set(file, Buffer.from(att.data, "base64"));
        }
        delete doc._attachments;
        docs.set(name, doc);
        published.push({ name, version: doc.versions?.[doc["dist-tags"]?.latest]?.version });
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      const tgz = /^\/(.+)\/-\/(.+\.tgz)$/.exec(req.url);
      if (req.method === "GET" && tgz) {
        const att = attachments.get(tgz[2]);
        if (att) {
          res.writeHead(200, { "content-type": "application/octet-stream" });
          res.end(att);
        } else {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "not found" }));
        }
        return;
      }
      const doc = docs.get(decodeURIComponent(req.url.slice(1).split("?")[0]));
      if (req.method === "GET" && doc) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(doc));
      } else {
        // A missing package is a 404 — npm reads that as "new".
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}/`,
        close: () => new Promise((done) => server.close(done)),
        published: () => published,
      });
    });
  });
}

if (loadSkip) {
  describe("the library publish proof", () => {
    it("skips its npm spawn storm on a saturated machine", (t) => {
      t.skip(loadSkip);
    });
  });
} else {
  run();
}

function run() {
  describe("the library publish proof: npm publish and install against a local registry", () => {
    let scratch;
    let registry;
    let filledDir;
    let consumer;

    /**
     * Run npm ASYNC — the law this file pays for: the fixture serves from
     * this process's event loop, and a synchronous spawn would block that
     * loop with npm's own registry requests unanswered (a deadlock both
     * sides wait on). Every npm invocation here awaits.
     */
    function runNpm(args, cwd, cacheDir) {
      return new Promise((resolve) => {
        const child = spawn("npm", args, { cwd, encoding: "utf8", env: cleanEnv(cacheDir) });
        let out = "";
        child.stdout.on("data", (c) => (out += c));
        child.stderr.on("data", (c) => (out += c));
        child.on("close", (status) => resolve({ status, stdout: out, stderr: "" }));
      });
    }

    /** The auth npmrc the fixture requires (npm refuses to publish without a token). */
    function writeAuthNpmrc() {
      const npmrc = join(scratch, "auth.npmrc");
      writeFileSync(
        npmrc,
        `registry=${registry.url}\n//127.0.0.1:${new URL(registry.url).port}/:_authToken=local-proof-token\n`,
      );
      return npmrc;
    }

    before(async () => {
      scratch = makeScratch("rho-library-publish-");
      registry = await startRegistry();
      const { filledTgz, runtimeTgz } = await buildSampleLibrary(scratch);

      // Publish the filled library and its declared runtime dependency to
      // the local fixture — the userconfig carries the fixture's token,
      // the same --access public a real publish uses.
      const npmrc = writeAuthNpmrc();
      for (const tgz of [runtimeTgz, filledTgz]) {
        const published = await runNpm(
          [
            "publish", "--userconfig", npmrc, "--registry", registry.url,
            "--access", "public", "--loglevel=error", tgz,
          ],
          scratch,
          join(scratch, "npm-cache-publish"),
        );
        assert.equal(published.status, 0, `npm publish of ${tgz} failed:\n${tail(published)}`);
      }
      filledDir = join(scratch, "filled");
    });

    after(async () => {
      await registry?.close();
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    });

    it("npm publish accepted both packages into the local registry", () => {
      const names = registry.published().map((p) => `${p.name}@${p.version}`).sort();
      assert.deepEqual(
        names,
        [`@play-rho/runtime@${compilerVersion()}`, `${LIB_NAME}@${LIB_VERSION}`],
        "the fixture must have received the library and its declared runtime",
      );
    });

    it("npm publish --dry-run reports the publishable tarball", () => {
      // The runbook's quick check: dry-run packs the artifact directory,
      // prints the tarball details and touches no registry (no server
      // involved, so a synchronous spawn cannot deadlock). The details are
      // notice-level output — the default log level, not error.
      const dry = spawnSync("npm", ["publish", "--dry-run"], {
        cwd: filledDir,
        encoding: "utf8",
        env: cleanEnv(join(scratch, "npm-cache-dry")),
      });
      assert.equal(dry.status, 0, `npm publish --dry-run failed:\n${tail(dry)}`);
      const out = `${dry.stdout}\n${dry.stderr}`;
      assert.match(out, new RegExp(`${LIB_NAME}@${LIB_VERSION}`), "the dry-run names the package and version");
      assert.match(out, /Tarball Details/, "the dry-run reports the tarball details");
      assert.match(out, /package\.json/, "the dry-run lists the manifest among the packed files");
    });

    it("an empty consumer installs the library FROM the local registry, runtime dependency included", async () => {
      // The consumer is an empty directory outside the repository: no
      // package.json, no tarball paths — npm must resolve the library and
      // its declared @play-rho/runtime dependency through the fixture
      // alone.
      consumer = mkdtempSync(join(tmpdir(), "rho-registry-consumer-"));
      assert.ok(!consumer.startsWith(ROOT), "the consumer must live outside the repository");
      const installed = await runNpm(
        [
          "install", "--no-audit", "--no-fund", "--loglevel=error",
          "--registry", registry.url, `${LIB_NAME}@${LIB_VERSION}`,
        ],
        consumer,
        join(scratch, "npm-cache-install"),
      );
      assert.equal(installed.status, 0, `npm install from the registry failed:\n${tail(installed)}`);
      assert.ok(resolvableInConsumer(LIB_NAME, consumer), "the library came from the registry");
      assert.ok(resolvableInConsumer("@play-rho/runtime", consumer), "the declared runtime resolved from the registry");
      // The strict program and the app's core provisioning land with the
      // install, so the typecheck and run legs that follow consume the
      // registry-installed package the way a real project would.
      writeConsumer(consumer, needsCoreFrom(scratch), join(scratch, "core-provider.wasm"));
    });

    it("tsc --strict accepts a program against the registry-installed package", () => {
      const app = spawnSync(TSC, ["-p", "."], {
        cwd: consumer,
        encoding: "utf8",
        env: runEnv(),
      });
      assert.equal(app.status, 0, `tsc rejected the strict app:\n${app.stdout}\n${app.stderr}`);
    });

    it("the registry-installed package runs with pinned values", () => {
      const run = spawnSync(process.execPath, ["--no-warnings", "app.ts"], {
        cwd: consumer,
        encoding: "utf8",
        env: runEnv(),
      });
      assert.equal(run.status, 0, `the consumer program failed:\n${tail(run)}`);
      assert.equal(run.stdout, PINNED_OUTPUT, "the registry-installed library computes the pinned values");
    });

    after(() => {
      if (consumer) rmSync(consumer, { recursive: true, force: true });
    });

    it("the runbook pins this proof and the rules the packages followed", () => {
      const doc = readFileSync(join(ROOT, "docs", "release-gates.md"), "utf8");
      const section = /### Runbook 4 — a third-party rho library: the npm package([\s\S]*?)(\n### |\n## )/.exec(doc);
      assert.ok(section, "docs/release-gates.md must carry Runbook 4");
      const text = section[1];
      // The author rules this file's filled package follows.
      assert.match(text, /@play-rho\/runtime/, "the runbook names the runtime dependency");
      assert.match(text, /npm pack/, "the runbook's pack step is npm pack");
      assert.match(text, /npm publish --dry-run/, "the runbook's local publish proof includes the dry-run");
      assert.match(text, /tools\/library-publish\.test\.mjs/, "the runbook names this proof as its pin");
      assert.match(text, /tools\/isolated-consumer\.test\.mjs/, "the runbook names the consumer gate as the install proof");
      assert.match(text, /owner/, "publishing itself is stated as the owner's step");
    });
  });
}

/** The shape's core marker, read from the scratch's built package. */
function needsCoreFrom(scratch) {
  const dts = readFileSync(join(scratch, LIB_NAME, "dist", `${LIB_NAME}.d.ts`), "utf8");
  return /^\s+core\s*:/m.test(dts);
}
