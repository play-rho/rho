/**
 * The fast leg of the engine start-up split (tools/engine-startup.mjs):
 * runs the tool end-to-end with V8 present (node is the harness, so it
 * always is) over a short spawn plan, and pins the committed record's
 * shape — the engine rows (status ok | skip | error, skip carries its
 * named reason), the kernel table with the golden checksums, the boot and
 * driver-wall columns, and per engine per kernel the full
 * module/instance/first/steady split with the churn verdict.
 *
 * The leg is value-only, like the tool itself: it asserts the record's
 * shape and the checksum law (every engine's printed line equals the
 * harness golden), never a wall-clock number — under machine load the
 * timings move and the churn flags flip, and both are recorded, not
 * judged. Engines other than node are asserted only when their status is
 * ok: a machine without jsc/bun/SpiderMonkey keeps this leg green with the
 * skip rows present, the same skip-cleanly pattern the browser legs use.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findEngines } from "./engine-startup.mjs";

const TOOL = fileURLToPath(new URL("./engine-startup.mjs", import.meta.url));
const REPO = fileURLToPath(new URL("..", import.meta.url));

describe("wasm engine start-up split (fast leg)", () => {
  it("the engine probes answer: node always, the others with a named status", () => {
    const engines = findEngines();
    const byName = new Map(engines.map((e) => [e.engine, e]));
    assert.equal(byName.get("node").status, "ok", "node is the harness engine and must always answer");
    for (const name of ["jsc", "bun", "spidermonkey"]) {
      const engine = byName.get(name);
      assert.ok(engine !== undefined, `${name} must be probed`);
      assert.ok(
        ["ok", "skip", "error"].includes(engine.status),
        `${name}: status must be ok | skip | error, got ${engine.status}`,
      );
      if (engine.status === "skip") {
        assert.match(engine.reason, /not found|no runnable/, `${name}'s skip must name what was probed`);
      }
    }
    // The JSC family: a found jsc/bun must report a real binary.
    for (const name of ["jsc", "bun"]) {
      const engine = byName.get(name);
      if (engine.status === "ok") {
        assert.ok(engine.bin !== null && engine.bin !== undefined, `${name} carries its binary path`);
      }
    }
  });

  it("the tool runs end-to-end and the record carries the split shape", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-engine-startup-test-"));
    const outPath = join(dir, "engine-startup.json");
    try {
      const proc = spawnSync(
        process.execPath,
        [TOOL, "--out", outPath, "--rounds", "1", "--churn-rounds", "1", "--steady", "3", "--churn", "1"],
        { encoding: "utf8", timeout: 600000, cwd: REPO },
      );
      assert.equal(proc.status, 0, `the tool must exit 0 (engines absent are SKIP rows): ${proc.stderr?.slice(0, 400)}`);
      const record = JSON.parse(readFileSync(outPath, "utf8"));

      // The record's top shape: machine, method, engines, kernels, boot,
      // driver walls, results.
      for (const key of ["date", "machine", "method", "load_note", "engines", "kernels", "boot_ms", "driver_wall_ms", "results"]) {
        assert.ok(record[key] !== undefined, `the record must carry ${key}`);
      }
      assert.match(record.machine.load_1m_end, /^\d+\.\d\d$/, "loadavg rides the record");

      // The engine rows: node ok, others whatever this machine answers —
      // but every row names its status and a skip names its probes.
      assert.equal(record.engines.node.status, "ok");
      for (const [name, engine] of Object.entries(record.engines)) {
        assert.ok(["ok", "skip", "error"].includes(engine.status), `${name}: engine status`);
        assert.ok(engine.family !== undefined, `${name}: family`);
        if (engine.status !== "ok") {
          assert.ok(engine.reason !== undefined && engine.reason.length > 0, `${name}: a non-ok row names its reason`);
        }
      }

      // The kernel table: the four committed lab kernels with checksums.
      for (const kernel of ["mandel", "fft", "resize", "json"]) {
        const info = record.kernels[kernel];
        assert.ok(info !== undefined, `the kernel table must carry ${kernel}`);
        assert.match(info.checksum, /^-?\d+$/, `${kernel}'s golden checksum`);
        assert.ok(info.bytes > 0, `${kernel} module bytes`);
        assert.match(info.params, /\S/, `${kernel} params line`);
      }

      // node's results: the full split for every kernel, values only.
      const nodeResults = record.results.node;
      assert.ok(nodeResults !== undefined, "node (V8) must have results");
      for (const kernel of Object.keys(record.kernels)) {
        const r = nodeResults[kernel];
        assert.ok(r !== undefined, `node must measure ${kernel}`);
        for (const metric of ["module_ms", "instance_ms", "first_ms", "steady_ms", "re_min_ms"]) {
          assert.equal(typeof r[metric], "number", `${kernel}.${metric} is a number`);
          assert.ok(r[metric] >= 0, `${kernel}.${metric} >= 0`);
        }
        assert.equal(typeof r.churn_ok, "boolean", `${kernel}.churn_ok is a boolean`);
        assert.equal(r.checksum, record.kernels[kernel].checksum, `${kernel}: the engine printed the golden line`);
        assert.ok(r.rounds >= 1, `${kernel}: at least one round recorded`);
        assert.ok(Array.isArray(r.per_round) && r.per_round.length === r.rounds, `${kernel}: per-round rows ride along`);
      }
      assert.ok(record.boot_ms.node > 0, "node boot wall recorded");
      assert.ok(record.driver_wall_ms.node > 0, "node driver wall recorded");

      // Every other ok engine has the same shape and the same checksums.
      for (const [name, engine] of Object.entries(record.engines)) {
        if (engine.status !== "ok" || name === "node") continue;
        const results = record.results[name];
        assert.ok(results !== undefined, `${name} has a results table`);
        for (const kernel of Object.keys(record.kernels)) {
          const r = results[kernel];
          if (r === undefined) continue; // a mid-run engine error is an ERROR line, not a lie
          assert.equal(r.checksum, record.kernels[kernel].checksum, `${name}/${kernel}: the golden line`);
          assert.equal(typeof r.steady_ms, "number", `${name}/${kernel}: steady is a number`);
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
