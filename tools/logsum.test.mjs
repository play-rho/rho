// showcase/logsum — the service-log summarizer, tested through the real
// pipeline the way its README states: the project's three suites judged by
// their exit status, and every fixture run's verdict — the healthy CSV run
// exits 0, the busy JSONL hour is unhealthy (exit 2), the refused inputs
// exit 1 naming their reason on stderr, the empty run answers the healthy
// zero report. The suite rode no gate for a while (imgkit and mathpaper
// have their own tools legs; logsum had none) and its whole-number rate
// pins rotted when the f64 rendering law settled — this leg is the gate
// that keeps the showcase's own suite honest.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureStdInstall } from "./std-install.mjs";

// The CLI legs compile the project through its declared routes; the
// installs ride the repo's node_modules.
ensureStdInstall(["std", "csv"]);

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = join(rootDir, "packages", "cli", "dist", "cli.js");

function runCli(args, input) {
  return spawnSync("node", [cliPath, ...args], { encoding: "utf8", input });
}

describe("showcase/logsum", () => {
  it("the project's own three suites pass (rho test showcase/logsum)", () => {
    const r = runCli(["test", "showcase/logsum"]);
    assert.equal(r.status, 0, `the suites refused:\n${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /3 passed, 0 failed/);
  });

  const fixtures = [
    { file: "app.csv", status: 0, what: "the healthy CSV run" },
    { file: "app.jsonl", status: 2, what: "the busy JSONL hour is unhealthy" },
    { file: "blanks.jsonl", status: 1, what: "the blank-lined JSONL input is refused" },
    { file: "broken.csv", status: 1, what: "the broken CSV is refused" },
    { file: "broken.jsonl", status: 1, what: "the broken JSONL is refused" },
    { file: "empty.jsonl", status: 0, what: "the empty run is healthy" },
  ];
  for (const { file, status, what } of fixtures) {
    it(`${what} (${file}: exit ${status})`, () => {
      const source = readFileSync(join(rootDir, "showcase", "logsum", "fixtures", file), "utf8");
      const r = runCli(["run", "showcase/logsum"], source);
      assert.equal(r.status, status, `exit status:\n${r.stderr}`);
      if (status === 1) {
        // A refusal says why on stderr and keeps stdout to the report stub.
        assert.notEqual(r.stderr.trim(), "", "the refusal names its reason on stderr");
      }
      if (status !== 1) {
        assert.ok(r.stdout.includes("%%json%%"), "the machine sentinel line is present");
      }
    });
  }
});
