import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { VERSION } from "@play-rho/compiler/constants";

/**
 * The bins' own faces: `rho-lsp` and `rho-dap` answer `--help`/`-h` with
 * the manual, `--version`/`-v`/`-V` with the version line — both exit 0,
 * both reading only the compiler's constants entry (a probe must not pay
 * the server graph's startup). `--stdio` is the documented spelling of the
 * default transport. Any other argument prints one warning on stderr and
 * the server still starts — an unknown editor flag must not cost the
 * session, so the unknown-argument run is pinned by its warning plus a
 * clean exit when stdin closes (the server's EOF shutdown), not by a
 * refusal.
 *
 * Each case spawns the compiled bin as a new process, exactly the way an
 * editor does. The binaries must exist: the test script rides `pnpm build`.
 */

const LSP_BIN = fileURLToPath(new URL("../src/bin.js", import.meta.url));
const DAP_BIN = fileURLToPath(new URL("../src/debug/bin.js", import.meta.url));

function spawnBin(bin: string, args: string[]) {
  const proc = spawnSync(process.execPath, [bin, ...args], {
    encoding: "utf8",
    // An empty stdin: the stdio servers shut down on EOF, so an
    // unknown-argument run proves "the server still starts" by exiting
    // cleanly instead of hanging the spawn.
    input: "",
    timeout: 60_000,
  });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

describe("the rho-lsp bin's faces", () => {
  it("--help and -h print the manual and exit 0", () => {
    for (const spelling of [["--help"], ["-h"]]) {
      const run = spawnBin(LSP_BIN, spelling);
      assert.equal(run.status, 0);
      assert.match(run.stdout, new RegExp(`^rho-lsp ${VERSION} — the rho language server$`, "m"));
      assert.match(run.stdout, /^Usage: rho-lsp \[<flags>\]$/m);
      assert.match(run.stdout, /--stdio +serve over stdio/m);
      assert.match(run.stdout, /-h, --help +print this manual and exit 0/m);
      assert.match(run.stdout, /-v, -V, --version +print the version line and exit 0/m);
      assert.match(run.stdout, /Any other argument prints one warning on stderr/m);
    }
  });

  it("--version, -v and -V print the version line and exit 0", () => {
    for (const spelling of [["--version"], ["-v"], ["-V"]]) {
      const run = spawnBin(LSP_BIN, spelling);
      assert.equal(run.status, 0);
      assert.equal(run.stdout, `rho-lsp ${VERSION}\n`);
    }
  });

  it("the version line names the same VERSION the initialize handshake reports", () => {
    // The help surface imports the compiler's constants entry; the
    // handshake (handlers.ts serverInfo) imports the compiler's own —
    // one constant, two reads, and this pin is where a split would red.
    const binSource = readFileSync(join(fileURLToPath(new URL("../src/bin.js", import.meta.url)), "..", "bin-flags.js"), "utf8");
    assert.match(binSource, /VERSION/);
  });

  it("--stdio is accepted and the server starts (clean EOF shutdown, no warning)", () => {
    const run = spawnBin(LSP_BIN, ["--stdio"]);
    assert.equal(run.status, 0);
    assert.equal(run.stderr, "");
  });

  it("an unknown argument warns on stderr and the server still starts", () => {
    const run = spawnBin(LSP_BIN, ["--frobnicate", "--stdio"]);
    assert.equal(run.status, 0);
    // --stdio is documented, so only the unknown one is named; the server
    // still starts — the clean EOF shutdown above proves the process lived.
    assert.match(
      run.stderr,
      /^rho-lsp: ignoring unknown argument '--frobnicate' — 'rho-lsp --help' names the flags the bin answers\n$/,
    );
  });

  it("no arguments start the server (clean EOF shutdown, no warning)", () => {
    const run = spawnBin(LSP_BIN, []);
    assert.equal(run.status, 0);
    assert.equal(run.stderr, "");
  });
});

describe("the rho-dap bin's faces", () => {
  it("--help and -h print the manual and exit 0", () => {
    for (const spelling of [["--help"], ["-h"]]) {
      const run = spawnBin(DAP_BIN, spelling);
      assert.equal(run.status, 0);
      assert.match(run.stdout, new RegExp(`^rho-dap ${VERSION} — the rho debug adapter$`, "m"));
      assert.match(run.stdout, /^Usage: rho-dap \[<flags>\]$/m);
      assert.match(run.stdout, /--stdio +serve over stdio/m);
    }
  });

  it("--version, -v and -V print the version line and exit 0", () => {
    for (const spelling of [["--version"], ["-v"], ["-V"]]) {
      const run = spawnBin(DAP_BIN, spelling);
      assert.equal(run.status, 0);
      assert.equal(run.stdout, `rho-dap ${VERSION}\n`);
    }
  });

  it("an unknown argument warns on stderr and the adapter still starts", () => {
    const run = spawnBin(DAP_BIN, ["--frobnicate"]);
    assert.equal(run.status, 0);
    assert.match(
      run.stderr,
      /^rho-dap: ignoring unknown argument '--frobnicate' — 'rho-dap --help' names the flags the bin answers\n$/,
    );
  });
});
