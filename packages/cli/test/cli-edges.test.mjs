/**
 * Edge paths of the CLI that neither cli.test nor cli-negative reach (2026
 * audit): `rho test`'s in-process engine failing on missing host imports and
 * on a trapped main, the `[web]` manifest and glue validation messages end
 * to end (including the successful build's module-name header), and `rho
 * init`'s package-name derivation refusals. Each run starts the built CLI as
 * a new process, exactly the way a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run the CLI from inside `dir`. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-cli-edges-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const BUFFER_EXPORT =
  "pub fn kernel(buf: Bytes) -> Bytes { buf }\npub fn echo(c: char) -> char { c }\n";

describe("rho test: the in-process engine's failure kinds", () => {
  it("a test file with an extern call fails with the missing-import reason", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "host.test.rho"),
        'extern "env" fn add(a: i32, b: i32) -> i32;\nfn main() -> i32 { add(1, 2) }\n',
      );
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 1);
      assert.match(result.stdout, /✘ host\.test\.rho/);
      assert.match(
        result.stdout,
        /needs host imports \(env\.add\) — 'rho run' provides none; instantiate the module with an import object that supplies them/,
      );
      assert.match(result.stdout, /0 passed, 1 failed/);
    }));

  it("a test file whose main traps fails with the trap's own message", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "boom.test.rho"),
        "fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1);\n  xs.get(5)\n}\n",
      );
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 1);
      assert.equal(
        result.stdout.split("\n")[0],
        "✘ boom.test.rho — index 5 out of bounds (length 1) at boom.test.rho:4:3",
      );
      assert.match(result.stdout, /0 passed, 1 failed/);
    }));

  it("a test file whose main returns non-zero with no expect header passes — the run's value is not a failure", () =>
    inScratch((dir) => {
      // Without `// expect:` the run's return value is unobserved: the test
      // passes, the summary is green and `rho test` exits 0 — the process
      // exit code reports test outcomes, never main()'s own value.
      writeFileSync(
        join(dir, "value.test.rho"),
        'fn main() -> i32 {\n  println("starting");\n  3\n}\n',
      );
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 0);
      assert.equal(
        result.stdout,
        "✔ value.test.rho\n1 passed, 0 failed\n",
        JSON.stringify(result.stdout),
      );
    }));

  it("a non-zero return against the file's expect header fails naming both values", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "want.test.rho"),
        "// expect: 0\nfn main() -> i32 {\n  3\n}\n",
      );
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 1);
      assert.equal(
        result.stdout.split("\n")[0],
        "✘ want.test.rho — main() returned 3, expected 0",
      );
      assert.match(result.stdout, /0 passed, 1 failed/);
    }));
});

describe("rho build --web: the [web] section end to end", () => {
  /** A project whose exports are one Bytes buffer kernel and one char echo. */
  function webProject(dir) {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "lib.rho"), BUFFER_EXPORT);
  }

  const HEAD = '[package]\nname = "webby"\nversion = "0.1.0"\nentry = "src/lib.rho"\n';

  it("refuses an unknown [web] key, naming the known keys", () =>
    inScratch((dir) => {
      webProject(dir);
      writeFileSync(join(dir, "rho.toml"), `${HEAD}\n[web]\ndecoy = true\n`);
      const result = rhoIn(dir, "build", "--web");
      assert.equal(result.status, 1);
      // The path is spelled through realpath (macOS /var -> /private/var).
      assert.match(
        result.stderr,
        /error: .*rho\.toml: unknown '\[web\]' key 'decoy' — known keys: views, chars\n$/,
      );
    }));

  it("refuses a view spec that is neither true nor a table", () =>
    inScratch((dir) => {
      webProject(dir);
      writeFileSync(
        join(dir, "rho.toml"),
        `${HEAD}\n[web.views]\nkernel = "nope"\n`,
      );
      const result = rhoIn(dir, "build", "--web");
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /error: .*rho\.toml: 'web\.views\.kernel' must be true or a table keyed arg0\.\.\.\/result, found string\n$/,
      );
    }));

  it("refuses a view table whose value is not true", () =>
    inScratch((dir) => {
      webProject(dir);
      writeFileSync(
        join(dir, "rho.toml"),
        `${HEAD}\n[web.views.kernel]\narg0 = "yes"\n`,
      );
      const result = rhoIn(dir, "build", "--web");
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /'web\.views\.kernel\.arg0' must be true — list only the values that cross as views, found string/,
      );
    }));

  it("refuses a chars mapping that is not the quoted string \"string\", in both ways", () =>
    inScratch((dir) => {
      webProject(dir);
      writeFileSync(join(dir, "rho.toml"), `${HEAD}\n[web.chars]\necho = "int"\n`);
      const result = rhoIn(dir, "build", "--web");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /invalid 'web\.chars\.echo' 'int' — use "string"/);

      writeFileSync(join(dir, "rho.toml"), `${HEAD}\n[web.chars]\necho = 5\n`);
      const result2 = rhoIn(dir, "build", "--web");
      assert.equal(result2.status, 1);
      assert.match(result2.stderr, /'web\.chars\.echo' must be the quoted string "string", found integer/);
    }));

  it("refuses a view naming a non-buffer result, at the glue layer", () =>
    inScratch((dir) => {
      webProject(dir);
      writeFileSync(
        join(dir, "src", "lib.rho"),
        "pub fn scalar(x: i32) -> i32 { x }\n",
      );
      writeFileSync(
        join(dir, "rho.toml"),
        `${HEAD}\n[web.views]\nscalar = true\n\n[web.views.scalar]\nresult = true\n`,
      );
      const result = rhoIn(dir, "build", "--web");
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /error: web\.views\.scalar\.result: the export's result is not a value that crosses as a view \(Bytes\/Array\[byte\] and the typed scalar arrays except bool\)/,
      );
    }));

  it("refuses a view naming a non-buffer parameter, at the glue layer", () =>
    inScratch((dir) => {
      webProject(dir);
      writeFileSync(
        join(dir, "src", "lib.rho"),
        "pub fn scalar(x: i32) -> i32 { x }\n",
      );
      writeFileSync(
        join(dir, "rho.toml"),
        `${HEAD}\n[web.views]\nscalar = true\n\n[web.views.scalar]\narg0 = true\n`,
      );
      const result = rhoIn(dir, "build", "--web");
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /error: web\.views\.scalar\.arg0: parameter 0 is not a value that crosses as a view \(Bytes\/Array\[byte\] and the typed scalar arrays except bool\)/,
      );
    }));

  it("refuses a view naming a parameter the export does not take", () =>
    inScratch((dir) => {
      webProject(dir);
      writeFileSync(
        join(dir, "rho.toml"),
        `${HEAD}\n[web.views]\nkernel = true\n\n[web.views.kernel]\narg7 = true\n`,
      );
      const result = rhoIn(dir, "build", "--web");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /error: web\.views\.kernel\.arg7: the export has 1 parameter/);
    }));

  it("a valid build writes the glue, the module-name header and the view machinery", () =>
    inScratch((dir) => {
      webProject(dir);
      writeFileSync(
        join(dir, "rho.toml"),
        `${HEAD}\n[build]\nmodule-name = "mymod"\n\n[web.views]\nkernel = true\n\n[web.views.kernel]\nresult = true\n\n[web.chars]\necho = "string"\n`,
      );
      const result = rhoIn(dir, "build", "--web");
      assert.equal(result.status, 0, result.stderr);
      const out = join(dir, "target", "webby");
      assert.ok(existsSync(join(out, "webby.wasm")));
      assert.ok(existsSync(join(out, "webby.js")));
      // The declared surface names the manifest's module-name.
      const dts = readFileSync(join(out, "webby.d.ts"), "utf8");
      assert.match(dts, /^\/\/ Module: mymod\.$/m);
      // The chars mapping exists only for the export that asked for one.
      assert.match(readFileSync(join(out, "webby.js"), "utf8"), /char/);
    }));
});

describe("rho init: package-name derivation refusals", () => {
  it("refuses a directory whose name cannot become a package name", () =>
    inScratch((dir) => {
      const result = rhoIn(dir, "init", "????");
      assert.equal(result.status, 1);
      assert.equal(
        result.stderr,
        "error: cannot derive a package name from '????' — pass a project directory whose name works as a package name\n",
      );
      assert.equal(existsSync(join(dir, "????")), false, "nothing was scaffolded");
    }));

  it("refuses a non-empty directory without --force, and keeps scaffold files with it", () =>
    inScratch((dir) => {
      const project = join(dir, "keeper");
      mkdirSync(join(project, "src"), { recursive: true });
      // An existing scaffold file is the visitor's work: --force never rewrites.
      writeFileSync(join(project, "src", "main.rho"), "fn main() -> i32 { 42 }\n");
      const refused = rhoIn(dir, "init", "keeper");
      assert.equal(refused.status, 1);
      assert.match(
        refused.stderr,
        /error: refusing to scaffold into non-empty '.*keeper' — pass --force to add only the missing scaffold files\n$/,
      );
      assert.equal(readFileSync(join(project, "src", "main.rho"), "utf8"), "fn main() -> i32 { 42 }\n");

      const forced = rhoIn(dir, "init", "keeper", "--force");
      assert.equal(forced.status, 0, forced.stderr);
      assert.match(forced.stdout, /kept .*src[/\\]main\.rho/);
      assert.match(forced.stdout, /created .*rho\.toml/);
      // The scaffolded manifest derived the directory's name.
      assert.match(readFileSync(join(project, "rho.toml"), "utf8"), /name = "keeper"/);
    }));
});
