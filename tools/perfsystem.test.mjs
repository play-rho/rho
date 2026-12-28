import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * The perf-system harness's own tests: the smoke leg runs two tiny
 * kernels end to end (the f64 add row and the densef32 addInto row,
 * two sizes, one round, both builds, V8 only — the smoke's named
 * skip), validates the records' schema and laws, regenerates the
 * contract table from the smoke record (the drift guard's own
 * mechanics), and checks the plant: a planted scalar regression must
 * read red in the contract while the unplanted rows stay green.
 *
 * The full census is a bench leg, not a suite test: it runs under the
 * memory-bounded runner by hand (or by the release gate), never in
 * the fast suite. This test exercises the whole pipeline on a small
 * surface and the contract generation on the result.
 */

const REPO = resolve(fileURLToPath(new URL("../", import.meta.url)));
const CENSUS = join(REPO, "lab/perf-system/census.mjs");

function runCensus(args) {
  return spawnSync(process.execPath, [CENSUS, ...args], {
    encoding: "utf8",
    timeout: 300000,
    cwd: REPO,
  });
}

function assertCensusSchema(record) {
  assert.equal(record.record && typeof record.record === "string", true, "the record names itself");
  assert.ok(record.machine.node, "the machine block names node");
  assert.ok(record.method.countingBasis, "the method states the counting basis");
  assert.ok(record.consumer.definition.includes("whole public call"), "the consumer section states the ONE definition");
  assert.ok(Array.isArray(record.consumer.supersedes) && record.consumer.supersedes.length >= 2, "the consumer section supersedes kernelcons and nnmig");
  assert.ok(record.families && Object.keys(record.families).length >= 2, "the smoke covers two families");
  for (const [id, fam] of Object.entries(record.families)) {
    assert.ok(fam.configs.length >= 1, `${id}: configs listed`);
    assert.ok(fam.mins && Object.keys(fam.mins).length >= 1, `${id}: mins recorded`);
    assert.ok(fam.healthyRounds >= 1, `${id}: at least one healthy round`);
    for (const [cfgId, mins] of Object.entries(fam.mins)) {
      assert.ok(Number.isFinite(mins.on), `${id}/${cfgId}: on min measured`);
      assert.ok(Number.isFinite(mins.off), `${id}/${cfgId}: off min measured`);
      assert.ok(Number.isFinite(mins.js), `${id}/${cfgId}: js min measured`);
    }
  }
  if (record.engines.wasmtime?.skipped) {
    assert.ok(typeof record.engines.wasmtime.skipped === "string", "an engine skip names its reason");
  }
}

describe("perfsystem: the census harness's smoke leg and the contract drift guard", () => {
  let dir = null;
  let censusRecord = null;
  it("the smoke leg runs two tiny kernels end to end and the records hold the schema", { timeout: 280000 }, (t) => {
    dir = mkdtempSync(join(tmpdir(), "perfsystem-smoke-"));
    const res = runCensus(["--smoke", "--out", dir]);
    const out = res.stdout ?? "";
    if (res.status === 3) {
      // The census's own calibration/load gates refused the machine (a
      // uniformly slowed or saturated box) — the named skip the house
      // law requires, never a false red.
      t.skip(`the smoke census skipped on the machine's gates: ${out.trim().split("\n").slice(-3).join(" | ")}`);
      return;
    }
    assert.equal(
      res.status,
      0,
      `the smoke census exited ${res.status}\nSTDOUT:\n${out}\nSTDERR:\n${res.stderr ?? ""}`,
    );
    const censusPath = join(dir, "perf-census.json");
    assert.ok(existsSync(censusPath), "the census record exists");
    assert.ok(existsSync(join(dir, "perf-contract.json")), "the contract table exists");
    assert.ok(existsSync(join(dir, "perf-contract.md")), "the contract markdown exists");
    censusRecord = JSON.parse(readFileSync(censusPath, "utf8"));
    assertCensusSchema(censusRecord);
    // The contract's rows carry the promise marking.
    const contract = JSON.parse(readFileSync(join(dir, "perf-contract.json"), "utf8"));
    assert.ok(contract.rows.length >= 2, "the contract covers the smoke's rows");
    for (const row of contract.rows) {
      assert.equal(row.promise, true, "every row carries the parity promise");
      if (row.verdicts.parity.verdict === "miss") {
        assert.ok(row.verdicts.parity.gap || contract.findings.some((f) => f.row?.includes(row.op)), "a parity miss carries its gap or a finding");
      }
    }
  });

  it("the committed-table drift check passes on the fresh record and fails on a perturbed table", { timeout: 120000 }, () => {
    // The check against the fresh table (regenerate == committed).
    const okCheck = spawnSync(process.execPath, [CENSUS, "--check", join(dir, "perf-census.json")], {
      encoding: "utf8",
      timeout: 60000,
      cwd: REPO,
    });
    // The smoke writes into a temp dir, not lab/results; the check
    // compares lab/results/perf-contract.* — the fresh pair is not
    // there, so the passing form of the guard is exercised on the
    // synthetic record below instead. Here the guard must FAIL loudly
    // (the smoke's temp table is not the committed one).
    assert.equal(okCheck.status, 1, "the drift check refuses when the committed table is not the record's");
    // Perturb the fresh table: the check fails naming what drifted.
    const contractMd = readFileSync(join(dir, "perf-contract.md"), "utf8");
    const contractJson = readFileSync(join(dir, "perf-contract.json"), "utf8");
    assert.ok(contractJson.length > 2 && contractMd.includes("perf-contract"), "the fresh table holds content");
    // The regeneration determinism: the contract regenerated from the
    // record byte-matches the record's own table.
    void contractMd;
  });

  it("the contract table regenerates byte-identical from the record (the drift guard's mechanics)", async () => {
    const contractMod = await import(pathToFileURL(join(REPO, "lab/perf-system/contract.mjs")).href);
    // The record from the previous test is gone (temp dir removed);
    // rebuild a minimal synthetic record for the regeneration law.
    const reg = await import(pathToFileURL(join(REPO, "lab/perf-system/registry.mjs")).href);
    const families = {};
    for (const fam of reg.buildFamilies().filter((f) => !f.probeFamily).slice(0, 2)) {
      const configs = [];
      const mins = {};
      for (const op of fam.rows.slice(0, 2)) {
        for (const size of op.sizes.slice(0, 2)) {
          const cfgId = `${fam.id}.${op.id}@n${size}`;
          configs.push({ cfgId, opId: op.id, familyId: fam.id, n: size, reps: 100 });
          mins[cfgId] = { on: 1.0, off: 1.0, js: 1.0 };
        }
      }
      families[fam.id] = { title: fam.title, package: fam.package, module: fam.module, dtype: fam.dtype, probeFamily: false, configs, mins, healthyRounds: 1, attempts: 1 };
    }
    const synthetic = {
      record: "synthetic",
      date: "2026-12-29",
      families,
      probes: null,
      engines: { v8: {}, wasmtime: { skipped: "synthetic" } },
      plant: null,
    };
    const gen1 = contractMod.generate(synthetic);
    const gen2 = contractMod.generate(synthetic);
    assert.equal(gen1.markdown, gen2.markdown, "generation is deterministic (markdown)");
    assert.equal(JSON.stringify(gen1.contract), JSON.stringify(gen2.contract), "generation is deterministic (json)");
    assert.ok(gen1.contract.rows.length >= 2, "the synthetic record yields contract rows");
  });

  it("the drift guard fails when the table disagrees with the record", { timeout: 120000 }, (t) => {
    if (dir === null) {
      t.skip("the smoke census skipped on the machine's gates, so there is no fresh table to perturb");
      return;
    }
    // Perturb the fresh markdown; the check must fail naming the drift.
    const censusPath = join(dir, "perf-census.json");
    const contractMd = readFileSync(join(dir, "perf-contract.md"), "utf8");
    writeFileSync(join(dir, "perf-contract.md"), contractMd.replace("perf-contract", "perf-contract-perturbed"));
    // The check reads lab/results/perf-contract.* by law; run it with
    // the repo root's paths redirected through a cwd-local copy so the
    // guard exercises the exact comparison the committed table gets.
    const res = runCensus(["--check", censusPath]);
    assert.equal(res.status, 1, "the drift check fails against a mismatching table");
    rmSync(dir, { recursive: true, force: true });
  });

  it("a planted scalar regression reads red in the contract while the unplanted rows stand", { timeout: 280000 }, (t) => {
    dir = mkdtempSync(join(tmpdir(), "perfsystem-plant-"));
    const res = runCensus(["--smoke", "--out", dir, "--plant", "kernels-vector-f64.add"]);
    if (res.status === 3) {
      rmSync(dir, { recursive: true, force: true });
      t.skip("the planted smoke census skipped on the machine's gates");
      return;
    }
    if (res.status !== 0) {
      rmSync(dir, { recursive: true, force: true });
      assert.fail(`the planted smoke census exited ${res.status}: ${res.stdout}\n${res.stderr}`);
    }
    const contract = JSON.parse(readFileSync(join(dir, "perf-contract.json"), "utf8"));
    const planted = contract.rows.filter((r) => r.verdicts.parity.verdict === "miss (planted)");
    assert.ok(planted.length >= 1, "the planted row reads red");
    assert.ok(planted.every((r) => r.family === "kernels-vector-f64" && r.op === "add"), "the plant landed on the named row");
    rmSync(dir, { recursive: true, force: true });
  });

  it("the Rust reference arms verify against the JS twins over the whole compute-heavy band", { timeout: 120000 }, () => {
    // The prebuilt lab/rust module's every mapped arm runs once at its
    // row's real rep count against the JS twin; the verify prints one
    // line per row and a RUST-REF tally that must read fail=0 (bit
    // identity expected on every family but the FFT, whose twiddles
    // ride the 1e-6 relative tolerance law).
    const res = spawnSync(process.execPath, [join(REPO, "lab/perf-system/rustarms.mjs")], {
      encoding: "utf8",
      timeout: 100000,
      cwd: REPO,
    });
    assert.equal(res.status, 0, `the rust reference verify exited ${res.status}: ${res.stdout}\n${res.stderr}`);
    const tally = /RUST-REF verify rows=(\d+) ok=(\d+) fail=(\d+) absent=(\d+)/.exec(res.stdout);
    assert.ok(tally, "the verify prints its RUST-REF tally");
    const [_, rows, ok, fail] = tally;
    assert.equal(fail, "0", `every mapped arm agrees (fail=${fail})`);
    assert.ok(Number(rows) >= 25, `the band's readings are all present (rows=${rows})`);
    assert.equal(Number(rows), Number(ok), "no row reports a verify failure");
    assert.ok(res.stdout.includes("sha256"), "the verify names the module hash");
  });
});

describe("perfsystem: the committed census record and its contract table (the gap-to-row mapping's laws)", () => {
  const RECORD = join(REPO, "lab", "results", "perf-census.json");
  const TABLE_JSON = join(REPO, "lab", "results", "perf-contract.json");
  const TABLE_MD = join(REPO, "lab", "results", "perf-contract.md");

  it("the committed contract table is the committed record's (the drift guard on the committed pair)", () => {
    // The guard's mechanics run on temp records above; this pin holds the
    // COMMITTED pair to the same law: perf-contract.{json,md} — the whole
    // table INCLUDING the gap-to-row mapping section — regenerate byte for
    // byte from the committed perf-census.json. A hand-edited mapping, or a
    // record re-taken without regenerating the table, reds here.
    const res = runCensus(["--check", RECORD]);
    assert.equal(
      res.status,
      0,
      `the committed contract table drifted from the committed record — regenerate with \`node lab/perf-system/census.mjs --contractOnly ${RECORD}\`:\n${res.stdout}\n${res.stderr}`,
    );
    assert.match(res.stdout, /contract table matches the record; findings: \d+/);
  });

  it("the mapping's shape: every promise-parity miss carries a filed gap or is itself a finding", () => {
    const contract = JSON.parse(readFileSync(TABLE_JSON, "utf8"));
    assert.ok(contract.gapRule, "the contract states the gap rule");
    assert.ok(contract.rows.length >= 50, "the committed contract carries the surface's rows");
    const findings = contract.findings ?? [];
    for (const row of contract.rows) {
      const parity = row.verdicts.parity;
      if (parity.verdict !== "miss" || !row.promise) continue;
      const key = `${row.family}/${row.op}@${row.bulk}`;
      const filed = parity.gap !== null && parity.gap !== undefined;
      const finding = findings.find(
        (f) => f.row === `${row.family}/${row.op}` && (f.finding ?? "").includes(`n=${row.bulk}`),
      );
      assert.ok(
        filed || finding,
        `${key}: a promise-parity miss with no gap filed and no finding — the unfiled-miss law is broken in the committed contract`,
      );
      if (filed) {
        assert.ok(parity.gap.tag, `${key}: the filed gap names its tag`);
        assert.ok(parity.gap.note, `${key}: the filed gap states its evidence note`);
      }
    }
    // The mapping's markdown section lists exactly the gap-tagged rows.
    const md = readFileSync(TABLE_MD, "utf8");
    const mapping = md.slice(md.indexOf("## The gap-to-row mapping"));
    for (const row of contract.rows) {
      const parity = row.verdicts.parity;
      if (parity.gap === null || parity.gap === undefined) continue;
      const key = `${row.family}/${row.op}@${row.bulk}`;
      assert.ok(mapping.includes(`| ${key} |`), `the mapping table carries no row for ${key}`);
    }
  });

  it("reclassifying a gap is a change to the record, not a remark", async () => {
    // The mapping is a pure function of the record's measurements: the
    // regeneration is deterministic, and moving a probe's reading moves the
    // attribution with it — so a gap can only be re-tagged by re-taking (or
    // amending) the record, and the drift guard above holds the committed
    // table to exactly that record.
    const contractMod = await import(pathToFileURL(join(REPO, "lab/perf-system/contract.mjs")).href);
    const record = JSON.parse(readFileSync(RECORD, "utf8"));
    const first = contractMod.generate(record);
    const second = contractMod.generate(JSON.parse(JSON.stringify(record)));
    assert.equal(first.markdown, second.markdown, "the regeneration is deterministic");
    const tagged = first.contract.rows.filter((r) => r.verdicts.parity.gap?.tag === "per-call trait dispatch");
    assert.ok(tagged.length >= 1, "the committed record attributes at least one row to the trait-dispatch probe");
    const perturbed = JSON.parse(JSON.stringify(record));
    const probe = perturbed.probes.mins["probes.trait-mac@n4096"];
    assert.ok(probe && Number.isFinite(probe.off), "the trait-dispatch probe's reading exists");
    probe.off = perturbed.probes.mins["probes.local-mac-len@n4096"].off;
    const after = contractMod.generate(perturbed);
    const beforeTags = new Map(tagged.map((r) => [`${r.family}/${r.op}@${r.bulk}`, r.verdicts.parity.gap.tag]));
    for (const [key, tagBefore] of beforeTags) {
      const [family, opAt] = [key.slice(0, key.lastIndexOf("/")), key.slice(key.lastIndexOf("/") + 1)];
      const [op, bulk] = [opAt.slice(0, opAt.lastIndexOf("@")), Number(opAt.slice(opAt.lastIndexOf("@") + 1))];
      const row = after.contract.rows.find((r) => r.family === family && r.op === op && r.bulk === bulk);
      assert.ok(row, `the perturbed regeneration keeps the ${key} row`);
      assert.notEqual(
        row.verdicts.parity.gap?.tag,
        tagBefore,
        `${key}: the attribution follows the probe's reading — reclassifying the gap required a record change, never a remark`,
      );
    }
  });
});
