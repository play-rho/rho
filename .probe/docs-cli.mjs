// CLI-level claim probes: exit codes, wasmtime, rho test contract, stdin,
// depth limits, OOM. Uses the real CLI from packages/cli/dist and real wasmtime.
import { spawnSync, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const CLI = join(ROOT, "packages/cli/dist/cli.js");
let ok = 0, fail = 0;
function pass(name, extra = "") { ok++; console.log("OK   " + name + (extra ? "  [" + extra + "]" : "")); }
function bad(name, detail) { fail++; console.log("FAIL " + name + " — " + detail); }

function cli(args, opts = {}) {
  return spawnSync("node", [CLI, ...args], { encoding: "utf8", timeout: 120000, input: opts.input ?? "", cwd: opts.cwd ?? ROOT });
}

function scratch() {
  return mkdtempSync(join(tmpdir(), "rho-docs-"));
}

// ---- rho run exit codes ----
{
  const d = scratch();
  const f = join(d, "ret300.rho");
  writeFileSync(f, "fn main() -> i32 { return 300; }\n");
  const p = cli(["run", f]);
  (p.status === 44 ? pass : bad)("run/exit = ret & 255 (300 -> 44)", "status=" + p.status);
  const g = join(d, "retminus.rho");
  writeFileSync(g, "fn main() -> i32 { return -1; }\n");
  const q = cli(["run", g]);
  (q.status === 255 ? pass : bad)("run/exit = ret & 255 (-1 -> 255)", "status=" + q.status);
  const h = join(d, "reti64.rho");
  writeFileSync(h, "fn main() -> i64 { return 4294967297i64; }\n");
  const r = cli(["run", h]);
  (r.status === 1 ? pass : bad)("run/i64 main exit = low byte (4294967297 -> 1)", "status=" + r.status);
  const u = join(d, "unitmain.rho");
  writeFileSync(u, "fn main() { }\n");
  const s = cli(["run", u]);
  (s.status === 0 ? pass : bad)("run/unit main exits 0", "status=" + s.status);
  const pr = join(d, "printret.rho");
  writeFileSync(pr, "fn main() -> i32 { println(\"hi\"); return 7; }\n");
  const t = cli(["run", pr]);
  (t.stdout === "hi\n" ? pass : bad)("run/program stdout relayed", JSON.stringify(t.stdout));
  const fib = join(ROOT, "examples/01-fibonacci.rho");
  const w = cli(["run", fib]);
  (w.status === 55 && w.stdout.trim() === "55" ? pass : bad)("run/fibonacci prints 55, exits 55", "status=" + w.status + " out=" + JSON.stringify(w.stdout));
  rmSync(d, { recursive: true, force: true });
}

// ---- wasmtime ----
{
  const fib = join(ROOT, "examples/01-fibonacci.rho");
  const p = cli(["run", fib, "--wasmtime"]);
  (p.status === 55 ? pass : bad)("wasmtime/fibonacci exits 55 via _start", "status=" + p.status + " err=" + p.stderr.slice(0, 80));
  const d = scratch();
  const f = join(d, "ret200.rho");
  writeFileSync(f, "fn main() -> i32 { return 200; }\n");
  const q = cli(["run", f, "--wasmtime"]);
  (q.status !== 200 ? pass : bad)("wasmtime/refuses 126..255 statuses", "status=" + q.status + " err=" + q.stderr.slice(0, 100));
  const g = join(d, "ret44.rho");
  writeFileSync(g, "fn main() -> i32 { return 44; }\n");
  const r = cli(["run", g, "--wasmtime"]);
  (r.status === 44 ? pass : bad)("wasmtime/low status relayed (44)", "status=" + r.status);
  rmSync(d, { recursive: true, force: true });
}

// ---- stack depth claims ----
{
  const d = scratch();
  const mk = (n) => { const f = join(d, `count${n}.rho`); writeFileSync(f, `fn down(n: i32) -> i32 {\n  if n == 0 { return 0; }\n  return 1 + down(n - 1);\n}\nfn main() -> i32 { return down(${n}); }\n`); return f; };
  // Node depth: "overflows near 5,000 frames"
  const near = cli(["run", mk(4900)]);
  const over = cli(["run", mk(5100)]);
  (near.status === (4900 & 255) && over.stderr.length === 0 ? pass("depth/Node depth probe 4900/5100", `4900->${near.status}, 5100->${over.status} (${over.stderr.split("\n")[0].slice(0, 60)})`)
    : bad("depth/Node depth probe 4900/5100", `4900->${near.status}, 5100->${over.status} err=${over.stderr.slice(0, 80)}`));
  // Wasmtime: "aborts at 32,756"
  const wok = cli(["run", mk(32700), "--wasmtime"]);
  const wover = cli(["run", mk(32800), "--wasmtime"]);
  (wok.status === (32700 & 255) && wover.stderr.length > 0 ? pass("depth/wasmtime depth probe 32700/32800", `32700->${wok.status}, 32800->${wover.status} (${wover.stderr.split("\n").find(l => l) || ""})`.slice(0, 140))
    : bad("depth/wasmtime depth probe 32700/32800", `32700->${wok.status}, 32800->${wover.status} err=${wover.stderr.slice(0, 100)}`));
  rmSync(d, { recursive: true, force: true });
}

// ---- stdin / read_line ----
{
  const d = scratch();
  const f = join(d, "echo.rho");
  writeFileSync(f, "fn main() -> i32 {\n  let a = read_line();\n  let b = read_line();\n  println(a + \"/\" + b);\n  return 0;\n}\n");
  const p = cli(["run", f], { input: "abc\ndef\n" });
  (p.stdout === "abc/def\n" ? pass("stdin/two lines read", JSON.stringify(p.stdout)) : bad("stdin/two lines read", JSON.stringify(p.stdout)));
  const q = cli(["run", f], { input: "abc\r\ndef\r\n" });
  (q.stdout === "abc/def\n" ? pass("stdin/CR stripped before LF", JSON.stringify(q.stdout)) : bad("stdin/CR stripped before LF", JSON.stringify(q.stdout)));
  const r = cli(["run", f], { input: "" });
  (r.stdout === "/\n" ? pass("stdin/empty string at end of input", JSON.stringify(r.stdout)) : bad("stdin/empty string at end of input", JSON.stringify(r.stdout)));
  rmSync(d, { recursive: true, force: true });
}

// ---- rho test contract ----
{
  const d = scratch();
  mkdirSync(join(d, "sub"));
  mkdirSync(join(d, "node_modules/junk"), { recursive: true });
  mkdirSync(join(d, "build"));
  mkdirSync(join(d, "dist"));
  mkdirSync(join(d, ".hidden"));
  writeFileSync(join(d, "alpha.test.rho"), "// title: Alpha holds\n// expect: 2\n// expect-print: one\n\nfn main() -> i32 {\n  println(\"one\");\n  1 + 1\n}\n");
  writeFileSync(join(d, "beta.test.rho"), "// expect: 3\n\nfn main() -> i32 { return 3; }\n");
  writeFileSync(join(d, "broken.test.rho"), "// title: Broken\n// expect: 9\n\nfn main() -> i32 { return 4; }\n");
  writeFileSync(join(d, "trap.test.rho"), "fn main() -> i32 { return 1 / 0; }\n");
  writeFileSync(join(d, "badcompile.test.rho"), "fn main() -> i32 { return nosuchfn(1); }\n");
  writeFileSync(join(d, "noheader.test.rho"), "fn main() -> i32 { return 0; }\n");
  writeFileSync(join(d, "sub/nested.test.rho"), "// title: Nested\n// expect: 1\n\nfn main() -> i32 { return 1; }\n");
  writeFileSync(join(d, "node_modules/junk/junk.test.rho"), "fn main() -> i32 { return 99; }\n");
  writeFileSync(join(d, "build/b.test.rho"), "fn main() -> i32 { return 99; }\n");
  writeFileSync(join(d, "dist/d.test.rho"), "fn main() -> i32 { return 99; }\n");
  writeFileSync(join(d, ".hidden/h.test.rho"), "fn main() -> i32 { return 99; }\n");
  writeFileSync(join(d, "notatest.rho"), "fn main() -> i32 { return 5; }\n");

  const list = cli(["test", "--list"], { cwd: d });
  const listed = list.stdout.trim().split("\n").sort();
  const wantList = ["alpha.test.rho", "beta.test.rho", "broken.test.rho", "trap.test.rho", "badcompile.test.rho", "noheader.test.rho", join("sub", "nested.test.rho")].sort();
  (list.status === 0 && JSON.stringify(listed) === JSON.stringify(wantList) ? pass("test/--list names found files, skips node_modules/build/dist/hidden, ignores non-test .rho", JSON.stringify(listed))
    : bad("test/--list names found files, skips node_modules/build/dist/hidden, ignores non-test .rho", "status=" + list.status + " " + JSON.stringify(listed)));

  const run = cli(["test"], { cwd: d });
  const lines = run.stdout.trim().split("\n");
  const summary = lines[lines.length - 1];
  (run.status === 1 && summary === "4 passed, 3 failed" ? pass("test/run: names, summary, exit 1 on failures", JSON.stringify(lines))
    : bad("test/run: names, summary, exit 1 on failures", "status=" + run.status + " out=" + JSON.stringify(run.stdout) + " err=" + JSON.stringify(run.stderr.slice(0, 200))));
  const hasAlpha = lines.some((l) => l === "✔ Alpha holds");
  const hasBeta = lines.some((l) => l === "✔ beta.test.rho");
  (hasAlpha && hasBeta ? pass("test/name = // title:, else path relative to cwd", "") : bad("test/name = // title:, else path relative to cwd", JSON.stringify(lines)));
  const brokenLine = lines.find((l) => l.startsWith("✘"));
  (brokenLine !== undefined && /expected 9/.test(brokenLine) ? pass("test/expect mismatch reason", brokenLine) : bad("test/expect mismatch reason", JSON.stringify(lines)));
  const compileFail = lines.find((l) => l.startsWith("✘ badcompile.test.rho"));
  (compileFail !== undefined && /failed to compile/.test(compileFail) ? pass("test/compile error is a failed test", compileFail) : bad("test/compile error is a failed test", JSON.stringify(lines)));
  (run.stderr.includes("badcompile") || run.stderr.includes("undefined") ? pass("test/compile diagnostic printed to stderr", "") : bad("test/compile diagnostic printed to stderr", JSON.stringify(run.stderr.slice(0, 200))));
  const trapLine = lines.find((l) => l.startsWith("✘ trap.test.rho"));
  (trapLine !== undefined ? pass("test/trap is a failed test", trapLine) : bad("test/trap is a failed test", JSON.stringify(lines)));

  // single file path + directory path args
  const two = cli(["test", "alpha.test.rho", "sub"], { cwd: d });
  const twoLines = two.stdout.trim().split("\n");
  (two.status === 0 && twoLines[twoLines.length - 1] === "2 passed, 0 failed" ? pass("test/path args: one file + one directory", JSON.stringify(twoLines)) : bad("test/path args: one file + one directory", "status=" + two.status + " " + JSON.stringify(twoLines)));

  // nothing found -> exit 1
  const empty = scratch();
  const none = cli(["test"], { cwd: empty });
  (none.status === 1 ? pass("test/nothing found exits 1", "status=" + none.status) : bad("test/nothing found exits 1", "status=" + none.status));
  rmSync(d, { recursive: true, force: true });
  rmSync(empty, { recursive: true, force: true });
}

// ---- rho test --wasmtime (expect header checked against wasmtime exit status) ----
{
  const d = scratch();
  writeFileSync(join(d, "ok.test.rho"), "// expect: 7\n\nfn main() -> i32 { return 7; }\n");
  const p = cli(["test", "--wasmtime", "ok.test.rho"], { cwd: d });
  (p.status === 0 && p.stdout.includes("✔ ok.test.rho") ? pass("test/--wasmtime low-byte expect passes", JSON.stringify(p.stdout.trim())) : bad("test/--wasmtime low-byte expect passes", "status=" + p.status + " " + JSON.stringify(p.stdout + p.stderr)));
  writeFileSync(join(d, "high.test.rho"), "// expect: 300\n\nfn main() -> i32 { return 300; }\n");
  const q = cli(["test", "--wasmtime", "high.test.rho"], { cwd: d });
  (q.status === 1 ? pass("test/--wasmtime out-of-low-byte expect fails cleanly", JSON.stringify(q.stdout.trim())) : bad("test/--wasmtime out-of-low-byte expect fails cleanly", "status=" + q.status));
  rmSync(d, { recursive: true, force: true });
}

// ---- rho build / check / fmt details ----
{
  const d = scratch();
  const lib = join(d, "mylib.rho");
  writeFileSync(lib, "fn helper() -> i32 { return 1; }\n");
  const out = join(d, "newdir/deep/out.wasm");
  const p = cli(["build", lib, "-o", out]);
  (p.status === 0 && p.stdout.includes("wrote " + out) ? pass("build/creates output directory, prints wrote line", JSON.stringify(p.stdout)) : bad("build/creates output directory, prints wrote line", "status=" + p.status + " " + JSON.stringify(p.stdout + p.stderr)));
  const q = cli(["build", lib, "--out", "x.wasm"]);
  (q.status === 1 && /unknown flag '--out'/.test(q.stderr) ? pass("build/unknown flag rejected naming accepted flags", JSON.stringify(q.stderr.trim().split("\n")[0])) : bad("build/unknown flag rejected naming accepted flags", "status=" + q.status + " " + JSON.stringify(q.stderr.slice(0, 120))));
  const chk = cli(["check", join(ROOT, "examples/03-result.rho")]);
  (chk.status === 0 && chk.stdout.trim() === "examples/03-result.rho: ok" ? pass("check/examples/03-result prints ok line", JSON.stringify(chk.stdout)) : bad("check/examples/03-result prints ok line", JSON.stringify(chk.stdout + chk.stderr)));
  // fmt syntax error reported
  const badsrc = join(d, "bad.rho");
  writeFileSync(badsrc, "fn main( -> i32 { return 0; }\n");
  const f = cli(["fmt", badsrc]);
  (f.status === 1 && f.stderr.trim().length > 0 ? pass("fmt/syntax error reported, exit 1", JSON.stringify(f.stderr.trim().split("\n")[0])) : bad("fmt/syntax error reported, exit 1", "status=" + f.status + " " + JSON.stringify(f.stderr.slice(0, 100))));
  // fmt --check on a formatted example exits 0
  const fc = cli(["fmt", "--check", join(ROOT, "examples/01-fibonacci.rho")]);
  (fc.status === 0 ? pass("fmt/--check formatted example exits 0", "status=" + fc.status) : bad("fmt/--check formatted example exits 0", JSON.stringify(fc.stderr)));
  // unplaced comment: file left alone
  const tricky = join(d, "tricky.rho");
  const src = "fn main() -> i32 {\n  let x = 1 + /* inside */ 2;\n  return x;\n}\n";
  writeFileSync(tricky, src);
  const ft = cli(["fmt", tricky]);
  const after = readFileSync(tricky, "utf8");
  (after === src ? pass("fmt/unplaced comment leaves file untouched", JSON.stringify(after.slice(0, 60))) : bad("fmt/unplaced comment leaves file untouched", "changed to " + JSON.stringify(after.slice(0, 80))));
  rmSync(d, { recursive: true, force: true });
}

// ---- module size: "modules of a few kilobytes" ----
{
  const d = scratch();
  const f = join(d, "small.rho");
  writeFileSync(f, "fn main() -> i32 { return 42; }\n");
  const p = cli(["build", f, "-o", join(d, "small.wasm")]);
  const size = readFileSync(join(d, "small.wasm")).length;
  (p.status === 0 && size < 8192 ? pass("build/hello-size module is a few KB", size + " bytes") : bad("build/hello-size module is a few KB", size + " bytes"));
  rmSync(d, { recursive: true, force: true });
}

console.log("\nOK=" + ok + " FAIL=" + fail);
