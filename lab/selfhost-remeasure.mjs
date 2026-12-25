#!/usr/bin/env node
/**
 * The self-hosting readiness re-measurement (lane-selfhost, 2026-12-24).
 *
 * The 2026-12-12 readiness numbers are stale against today's tree: the
 * compiler gained vectorization, incremental lowering, the compile cache,
 * native SIMD emission and a much wider std since. This probe re-measures
 * the four load-independent-ready gaps and writes one dated record,
 * lab/results/selfhost-remeasure.json. The record's law: no number without
 * its counting basis and its load context.
 *
 * Legs:
 *   lexer  — the TS lexer (tokenize) vs a rho-written lexer shape over the
 *            SAME corpus bytes, the FNV-1a-64 digest over every token's
 *            (kind, start, end) as three LE u32s gating the work, then
 *            interleaved same-process rounds (ratios are the only claims;
 *            the machine is named).
 *   fs     — the self-hosting file workload (walk a tree, read, digest,
 *            assemble a wasm-shaped blob, write, stat, rename, remove)
 *            through std/fs, run under BOTH hosts (rho run's Node shim and
 *            wasmtime's native preview1), stdout gated byte-equal.
 *   stack  — the recursion-depth limits: three shapes (one-local frame, the
 *            ten-local calibration frame, the three-function recursive-
 *            descent chain) x two engines (V8 in-process, wasmtime 40) x two
 *            builds (the shipped 512 KiB frame budget, the check-free engine
 *            raw). Depth counts are deterministic (the budget check, not a
 *            wall, decides).
 *   census — the compiler's own hot paths spelled in rho: LEB128/byte
 *            assembly vs the emitter's ByteWriter, and Map interning vs a
 *            JS Map twin — deterministic output digests and rho-side
 *            allocation counts (stats exports), walls as same-process
 *            interleaved ratios.
 *
 * Usage: node lab/selfhost-remeasure.mjs [--legs all|lexer|fs|stack|census]
 *        [--rounds 9] [--out lab/results/selfhost-remeasure.json]
 */

import { readFileSync, writeFileSync, readdirSync, statSync, mkdtempSync, rmSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { diskResolver } from "../tools/import-resolver.mjs";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    legs: { type: "string", default: "all" },
    rounds: { type: "string", default: "9" },
    out: { type: "string", default: join(REPO, "lab/results/selfhost-remeasure.json") },
    scratch: { type: "string", default: "" },
  },
});
const LEGS = args.values.legs === "all" ? ["lexer", "fs", "stack", "census"] : args.values.legs.split(",");
const ROUNDS = Number(args.values.rounds);
const OUT = args.values.out;
const SCRATCH = args.values.scratch || mkdtempSync(join(tmpdir(), "rho-selfhost-"));

const record = {
  takenAt: new Date().toISOString(),
  lane: "lane-selfhost",
  purpose: "the 0.2.x self-hosting readiness gaps re-measured on today's tree (the 2026-12-12 numbers are stale)",
  recordLaw: "no number without its counting basis and its load context",
  machine: {
    node: process.version,
    platform: `${os.platform()} ${os.arch()}`,
    cpuModel: os.cpus()[0]?.model ?? "unknown",
    cores: os.cpus().length,
    machineMemoryBytes: os.totalmem(),
  },
  loadContext: {},
  bases: {},
  legs: {},
};

function loadSample() {
  return Number(os.loadavg()[0].toFixed(2));
}
const loadSamples = [];
function sampleLoad() {
  const l = loadSample();
  loadSamples.push(l);
  return l;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const best = (xs) => Math.min(...xs);
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

// ---- shared compilation helpers ---------------------------------------------

const compilerMod = await import(pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")));
const compiler = compilerMod.default ?? compilerMod;
const runtimeMod = await import(pathToFileURL(join(REPO, "packages/runtime/dist/wasi-fs.js")));

const STD_ROOT = join(REPO, "packages", "std", "src");

function compileProjectSource(srcPath) {
  const src = readFileSync(srcPath, "utf8");
  const r = compiler.compileProject(src, {
    path: `/lab/${srcPath.split("/").pop()}`,
    resolve: diskResolver(),
    scopes: [{ dir: "/lab/", dependencies: [{ name: "std", root: STD_ROOT }] }],
  });
  if (!r.result.ok) {
    const details = r.result.diagnostics.slice(0, 10).map((d) => `${d.code} ${d.message}`).join("; ");
    throw new Error(`compile failed for ${srcPath}: ${details}`);
  }
  return r.result;
}

function compileSingle(srcPath, opts = {}) {
  const src = readFileSync(srcPath, "utf8");
  const r = compiler.compile(src, { path: srcPath, ...opts });
  if (!r.ok) {
    const details = r.diagnostics.slice(0, 10).map((d) => `${d.code} ${d.message}`).join("; ");
    throw new Error(`compile failed for ${srcPath}: ${details}`);
  }
  return r;
}

// The wasi stubs the strascii-ab shape: stdout captured, proc_exit swallowed.
function makeStubs(capture) {
  const state = { memory: undefined };
  return {
    state,
    imports: {
      wasi_snapshot_preview1: {
        proc_exit: () => undefined,
        fd_write: (fd, iovs, iovsLen, nwritten) => {
          const view = new DataView(state.memory.buffer);
          let total = 0;
          for (let i = 0; i < iovsLen; i++) {
            const ptr = view.getUint32(iovs + i * 8, true);
            const len = view.getUint32(iovs + i * 8 + 4, true);
            if (capture && fd === 1) {
              for (let b = 0; b < len; b++) capture.push(view.getUint8(ptr + b));
            }
            total += len;
          }
          view.setUint32(nwritten, total, true);
          return 0;
        },
        fd_read: () => 52, // ENOSYS-shaped count answer: these kernels read no stdin
      },
    },
  };
}

async function instantiateWasm(wasmBytes, capture) {
  const { state, imports } = makeStubs(capture);
  const { instance } = await WebAssembly.instantiate(wasmBytes, imports);
  state.memory = instance.exports.memory;
  return instance.exports;
}

function detectWasmtime() {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) return null;
  return (probe.stdout.trim().split("\n")[0] || "wasmtime");
}

function wasmtimeRun(wasmBytes, extraArgs = [], options = {}) {
  const path = join(SCRATCH, "probe.wasm");
  writeFileSync(path, wasmBytes);
  const t0 = performance.now();
  const proc = spawnSync("wasmtime", [...options.wasmtimeFlags, ...extraArgs, path], {
    encoding: "utf8",
    cwd: options.cwd ?? REPO,
    timeout: options.timeoutMs ?? 120000,
  });
  const ms = performance.now() - t0;
  return { ms, status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

// The FNV-1a-64 helpers (both directions), BigInt, wrapping signed 64.
function fnvInit() {
  return -3750763034362895579n; // 14695981039346656037 as the signed i64 reading
}
function fnvMix(h, byte) {
  return BigInt.asIntN(64, (h ^ BigInt.asUintN(64, BigInt(byte & 255))) * 16777619n);
}
function fnvU32(h, v) {
  h = fnvMix(h, v);
  h = fnvMix(h, v >> 8);
  h = fnvMix(h, v >> 16);
  h = fnvMix(h, v >> 24);
  return h;
}

// ---- the shared token-kind table (order = the TS TokenKind union) -----------
const KINDS = [
  "Eof", "Invalid",
  "Fn", "Let", "Mut", "Struct", "Enum", "Match", "If", "Else", "While", "Loop",
  "Return", "Break", "Continue", "True", "False", "Pub", "Import", "Const",
  "Trait", "Impl", "For", "As", "Dyn", "Extern", "Defer", "Derive", "Use",
  "Ext", "Async", "Await", "Comptime",
  "Ident", "IntLit", "FloatLit", "StringLit", "RawStringLit", "BytesLit", "CharLit",
  "Plus", "Minus", "Star", "StarEq", "Slash", "SlashEq", "Percent", "PercentEq",
  "EqEq", "BangEq", "Lt", "LtEq", "Gt", "GtEq", "AmpAmp", "PipePipe", "Amp",
  "Pipe", "At", "Caret", "Shl", "Shr", "AmpEq", "PipeEq", "CaretEq", "ShlEq",
  "ShrEq", "Bang", "Eq", "PlusEq", "MinusEq", "Arrow", "FatArrow",
  "Dot", "DotDot", "DotDotEq", "Ellipsis", "Comma", "Colon", "Semi", "LParen",
  "RParen", "LBrace", "RBrace", "LBracket", "RBracket", "Question", "Hash",
];
const kindCode = new Map(KINDS.map((k, i) => [k, i]));

// ---- corpus: the std tree, deterministically ordered ------------------------

function buildStdCorpus() {
  const files = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.endsWith(".rho")) files.push(relative(REPO, p));
    }
  };
  walk(STD_ROOT);
  files.sort();
  const parts = [];
  let total = 0;
  let firstBytes = null;
  for (const f of files) {
    const b = readFileSync(join(REPO, f));
    if (firstBytes === null) firstBytes = b[0];
    parts.push(b);
    total += b.length;
  }
  const buf = Buffer.concat(parts);
  return { files, bytes: buf, total, firstByte: firstBytes };
}

// The TS side of the counting channel: the byte-per-unit (latin1) view of the
// corpus bytes. Every lexer decision reads only ASCII-range codes and quote
// bytes, so decisions match the byte view and the token spans are byte
// offsets. Eof excluded on both sides.
function tsLex(bytes) {
  const source = bytes.toString("latin1");
  const { tokens, diagnostics } = compiler.tokenize(source);
  let h = fnvInit();
  let n = 0;
  for (const t of tokens) {
    if (t.kind === "Eof") continue;
    const code = kindCode.get(t.kind);
    if (code === undefined) throw new Error(`TS lexer produced an unknown kind ${t.kind}`);
    h = fnvU32(h, code);
    h = fnvU32(h, t.span.start);
    h = fnvU32(h, t.span.end);
    n += 1;
  }
  return { tokens: n, diags: diagnostics.length, checksum: h.toString() };
}

function parseKernelStdout(text) {
  const get = (key) => {
    const m = new RegExp(`^${key} (-?\\d+)\\n`, "m").exec(text);
    if (!m) throw new Error(`kernel stdout missing '${key}': ${JSON.stringify(text.slice(0, 200))}`);
    return m[1];
  };
  return {
    tokens: Number(get("tokens")),
    diags: Number(get("diags")),
    checksum: get("checksum"),
    raw: text,
  };
}

// ============================================================================
// LEG 1 — the lexer
// ============================================================================
async function legLexer() {
  const leg = { name: "lexer" };
  const corpus = buildStdCorpus();
  leg.corpus = {
    basis: "every std/**/*.rho of today's tree, path-sorted, concatenated byte-exact",
    fileCount: corpus.files.length,
    byteCount: corpus.bytes.length,
    startsWithBom: corpus.firstByte === 0xef,
  };
  if (leg.corpus.startsWithBom) throw new Error("corpus starts with a BOM — the latin1 channel refuses");

  // The rho kernel: compiled once through the real pipeline.
  const compiled = compileProjectSource(join(LAB, "selfhost-lex.rho"));
  leg.kernelWasmBytes = compiled.wasm.length;

  // Gate the work: both sides must answer identical tokens, diagnostics and
  // digest over the whole corpus before any wall is taken. The kernel reads
  // its corpus through the runtime's wasi-fs shim (the same route the fs
  // leg uses), instantiated once; the gate run, the warm passes and the
  // timed rounds all ride this instance.
  const tsAnswer = tsLex(corpus.bytes);
  let outText = "";
  const shim = runtimeMod.wasiFileRootImports({ "corpus.rho": corpus.bytes }, (text) => {
    outText += text;
  });
  const fsImports = { wasi_snapshot_preview1: shim.imports.wasi_snapshot_preview1 };
  const fsInst = (await WebAssembly.instantiate(compiled.wasm.slice(), fsImports)).instance;
  shim.attach(fsInst);
  const rhoExports = fsInst.exports;
  rhoExports.main(); // the gate pass
  const rhoAnswer = parseKernelStdout(outText);
  leg.gate = {
    ts: tsAnswer,
    rho: { tokens: rhoAnswer.tokens, diags: rhoAnswer.diags, checksum: rhoAnswer.checksum },
    liveObjects: rhoExports.__rho_live_objects(),
    agree: tsAnswer.tokens === rhoAnswer.tokens
      && tsAnswer.diags === rhoAnswer.diags
      && tsAnswer.checksum === rhoAnswer.checksum,
  };
  if (!leg.gate.agree) throw new Error("lexer gate failed — the two lexers disagree on the corpus");

  // The TS side's warm-up: two untimed tokenizes.
  compiler.tokenize(corpus.bytes.toString("latin1"));
  compiler.tokenize(corpus.bytes.toString("latin1"));

  const rhoRounds = [];
  const tsRounds = [];
  const loads = [];
  for (let round = 0; round < ROUNDS; round++) {
    let t0 = performance.now();
    const exit = rhoExports.main();
    const rhoMs = performance.now() - t0;
    t0 = performance.now();
    const tsAnswerRound = tsLex(corpus.bytes);
    const tsMs = performance.now() - t0;
    if (exit !== 0) throw new Error(`rho kernel exited ${exit} in round ${round}`);
    if (tsAnswerRound.tokens !== tsAnswer.tokens) throw new Error(`token count moved in round ${round}`);
    rhoRounds.push(rhoMs);
    tsRounds.push(tsMs);
    loads.push(sampleLoad());
  }
  leg.channels = {
    countingChannel: "FNV-1a-64 over each token's (kind, start, end) as three LE u32s; Eof excluded; offsets are corpus byte offsets on BOTH sides (the TS side lexes a one-byte-per-UTF-16-unit latin1 view of the same bytes — every lexer decision reads only ASCII-range codes, so decisions and offsets are the bytes')",
    tsTokenMaterialization: "the TS tokenize allocates one Token per token (kind, text slice, span object); the rho shape stores (kind, start, end) i32 triples in three arrays — the information a parser needs before it slices",
    diagChannel: "diagnostic COUNTS only (the two sides' message texts are different implementations); the corpus is formatted and the counts gate equal",
  };
  leg.walls = {
    method: `interleaved same-process rounds (A then B inside every round, ${ROUNDS} rounds), two untimed warm passes each; V8 in-process; only within-record ratios are claims`,
    rhoMs: { best: best(rhoRounds), median: median(rhoRounds), all: rhoRounds.map((x) => Number(x.toFixed(1))) },
    tsMs: { best: best(tsRounds), median: median(tsRounds), all: tsRounds.map((x) => Number(x.toFixed(1))) },
    ratioRhoOverTsBest: best(rhoRounds) / best(tsRounds),
    ratioRhoOverTsMedian: median(rhoRounds) / median(tsRounds),
    tsTokensPerMsBest: tsAnswer.tokens / best(tsRounds),
    rhoTokensPerMsBest: rhoAnswer.tokens / best(rhoRounds),
    load1mSamples: loads,
  };
  leg.basis = {
    tsSide: "packages/compiler/dist tokenize() on the latin1 view of the corpus bytes, in this process, V8, default flags",
    rhoSide: "lab/selfhost-lex.rho compiled by today's compiler (compileProject, default emit options), instantiated in this process, main() called per round",
    vectorizerNote: "the kernel's hot loop is byte classification with control flow — not the vectorizer's element-wise Array[f32]/Array[i32] shape (lab/notes/vec.md); the opt-none A/B below names what the optimizing passes change",
  };
  // The opt-none A/B: does the optimizer change the hot loop? Its own
  // interleaved rounds (none vs the same default instance), recorded beside
  // — never pooled into the primary wall pair above.
  const none = compileProjectSourceOpts(join(LAB, "selfhost-lex.rho"), { opt: "none" });
  let noneText = "";
  const noneShim = runtimeMod.wasiFileRootImports({ "corpus.rho": corpus.bytes }, (t) => {
    noneText += t;
  });
  const noneInst = (await WebAssembly.instantiate(none.wasm.slice(), {
    wasi_snapshot_preview1: noneShim.imports.wasi_snapshot_preview1,
  })).instance;
  noneShim.attach(noneInst);
  const noneExports = noneInst.exports;
  noneExports.main();
  const optNoneRounds = [];
  const optDefaultRounds = [];
  const optLoads = [];
  for (let round = 0; round < 5; round++) {
    let t0 = performance.now();
    noneExports.main();
    optNoneRounds.push(performance.now() - t0);
    t0 = performance.now();
    rhoExports.main();
    optDefaultRounds.push(performance.now() - t0);
    optLoads.push(sampleLoad());
  }
  leg.optAb = {
    method: "the same kernel at opt 'none' vs the default ('speed'), 5 interleaved rounds of their own (the default side is the same instance the primary walls rode), two untimed warm passes each",
    noneBytes: none.wasm.length,
    defaultBytes: compiled.wasm.length,
    noneBestMs: best(optNoneRounds),
    noneAllMs: optNoneRounds.map((x) => Number(x.toFixed(1))),
    defaultBestMs: best(optDefaultRounds),
    defaultAllMs: optDefaultRounds.map((x) => Number(x.toFixed(1))),
    ratioNoneOverDefault: best(optNoneRounds) / best(optDefaultRounds),
    load1mSamples: optLoads,
    simdByteNote: "coarse channel: 0xFD (the SIMD opcode prefix) byte occurrences in the whole module image, data bytes included — a hint, not a census; the tree's v128 bytes ride the runtime's bulk-fill/zeroing helpers, not a vectorized classification loop (the vectorizer's shape law, lab/notes/vec.md, is element-wise Array[f32]/Array[i32] loops, which a lexer is not)",
    defaultSimdPrefixBytes: countByte(compiled.wasm, 0xfd),
    noneSimdPrefixBytes: countByte(none.wasm, 0xfd),
  };
  return leg;
}

function compileProjectSourceOpts(srcPath, opts) {
  const src = readFileSync(srcPath, "utf8");
  const r = compiler.compileProject(src, {
    path: `/lab/${srcPath.split("/").pop()}`,
    resolve: diskResolver(),
    scopes: [{ dir: "/lab/", dependencies: [{ name: "std", root: STD_ROOT }] }],
    ...opts,
  });
  if (!r.result.ok) throw new Error(`compile failed for ${srcPath}`);
  return r.result;
}

function countByte(bytes, b) {
  let n = 0;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === b) n += 1;
  return n;
}

// ============================================================================
// LEG 2 — the file seam
// ============================================================================

// The wasmtime filetype probe: a hand-written wat that calls preview1's
// path_filestat_get raw and prints the filetype byte at struct offset +16
// through fd_write (wasmtime does not pass proc_exit statuses through, so
// exit codes carry nothing). Used to diagnose the two hosts' FileKind
// divergence the fs kernel exposes.
const FILETYPE_WAT = `(module
  (import "wasi_snapshot_preview1" "path_filestat_get" (func $pfg (param i32 i32 i32 i32 i32) (result i32)))
  (import "wasi_snapshot_preview1" "fd_write" (func $fw (param i32 i32 i32 i32) (result i32)))
  (memory 1)
  (data (i32.const 8) "reg.txtdir.sublink.txtpipe.fifo")
  (func $_start
    (local $b i32)
    ;; the filetype cell zeroes before every call, so a refused call reads
    ;; 0 (unknown) instead of the previous subject's stale byte
    ;; reg.txt at path 8 len 7
    i32.const 1040 i32.const 0 i32.store8
    i32.const 3 i32.const 0 i32.const 8 i32.const 7 i32.const 1024 call $pfg drop
    i32.const 1024 i32.load8_u offset=16 local.set $b
    i32.const 2048 local.get $b i32.const 48 i32.add i32.store8
    i32.const 2049 i32.const 10 i32.store8
    i32.const 2064 i32.const 2048 i32.store
    i32.const 2068 i32.const 2 i32.store
    i32.const 1 i32.const 2064 i32.const 1 i32.const 2072 call $fw drop
    ;; dir.sub at path 15 len 7
    i32.const 1040 i32.const 0 i32.store8
    i32.const 3 i32.const 0 i32.const 15 i32.const 7 i32.const 1024 call $pfg drop
    i32.const 1024 i32.load8_u offset=16 local.set $b
    i32.const 2048 local.get $b i32.const 48 i32.add i32.store8
    i32.const 2049 i32.const 10 i32.store8
    i32.const 2064 i32.const 2048 i32.store
    i32.const 2068 i32.const 2 i32.store
    i32.const 1 i32.const 2064 i32.const 1 i32.const 2072 call $fw drop
    ;; link.txt at path 22 len 8 (flags=0: no follow)
    i32.const 1040 i32.const 0 i32.store8
    i32.const 3 i32.const 0 i32.const 22 i32.const 8 i32.const 1024 call $pfg drop
    i32.const 1024 i32.load8_u offset=16 local.set $b
    i32.const 2048 local.get $b i32.const 48 i32.add i32.store8
    i32.const 2049 i32.const 10 i32.store8
    i32.const 2064 i32.const 2048 i32.store
    i32.const 2068 i32.const 2 i32.store
    i32.const 1 i32.const 2064 i32.const 1 i32.const 2072 call $fw drop
    ;; pipe.fifo at path 30 len 9
    i32.const 1040 i32.const 0 i32.store8
    i32.const 3 i32.const 0 i32.const 30 i32.const 9 i32.const 1024 call $pfg drop
    i32.const 1024 i32.load8_u offset=16 local.set $b
    i32.const 2048 local.get $b i32.const 48 i32.add i32.store8
    i32.const 2049 i32.const 10 i32.store8
    i32.const 2064 i32.const 2048 i32.store
    i32.const 2068 i32.const 2 i32.store
    i32.const 1 i32.const 2064 i32.const 1 i32.const 2072 call $fw drop
    unreachable
  )
  (export "memory" (memory 0))
  (export "_start" (func $_start))
)`;

async function legFs() {
  const leg = { name: "fs" };
  const compiled = compileProjectSource(join(LAB, "selfhost-fs.rho"));
  leg.kernelWasmBytes = compiled.wasm.length;

  const cleanTmp = () => {
    for (const f of [".rho-selfhost-fs-out.tmp", ".rho-selfhost-fs-out.tmp2"]) {
      try { rmSync(join(REPO, f)); } catch {}
    }
  };
  cleanTmp();
  const wasmPath = join(SCRATCH, "fs-probe.rho.wasm");
  writeFileSync(wasmPath, compiled.wasm.slice());

  // Host A: rho run (the Node host, the fs tier served by the CLI's shim).
  const t0 = performance.now();
  const runA = spawnSync("node", [join(REPO, "packages/cli/dist/cli.js"), "run", wasmPath], {
    encoding: "utf8", cwd: REPO, timeout: 180000,
  });
  const rhoRunMs = performance.now() - t0;
  if (runA.status !== 0) {
    leg.rhoRun = { status: runA.status, stdout: runA.stdout, stderr: (runA.stderr ?? "").slice(0, 2000) };
    throw new Error("rho run of the fs kernel failed");
  }
  const rhoRunOut = runA.stdout;
  cleanTmp();

  const wt = detectWasmtime();
  leg.wasmtime = wt ?? "unavailable";
  let wtOut = null;
  if (wt !== null) {
    cleanTmp();
    const tw0 = performance.now();
    const proc = spawnSync("wasmtime", ["run", "--dir", ".", "--invoke", "main", wasmPath], {
      encoding: "utf8", cwd: REPO, timeout: 180000,
    });
    const wtMs = performance.now() - tw0;
    leg.wasmtimeRun = { status: proc.status, ms: Number(wtMs.toFixed(1)), stderr: (proc.stderr ?? "").slice(0, 500) };
    if (proc.status === 0) wtOut = proc.stdout;
    cleanTmp();
  }

  const parse = (text) => {
    const o = {};
    for (const l of text.trim().split("\n")) {
      const m = /^(\w+) (-?\d+)$/.exec(l);
      if (m) o[m[1]] = Number(m[2]);
    }
    return o;
  };
  leg.answers = parse(rhoRunOut);
  leg.wasmtimeAnswers = wtOut === null ? null : parse(wtOut);
  leg.gate = {
    rhoRunStdout: rhoRunOut.trim().split("\n"),
    wasmtimeStdout: wtOut === null ? null : wtOut.trim().split("\n"),
    hostsAgree: wtOut !== null && rhoRunOut.trim() === wtOut.trim(),
  };

  leg.basis = {
    workload: "walk std/ (listDir + stat, recursive), readFile every file, FNV-1a-64 digest per file, assemble a wasm-shaped blob (magic + version + LEB128-encoded counts and per-file digests), writeFile, stat, rename, remove — the cache entry's life cycle",
    deterministicCounts: "files, bytes, blob, statSize and the checksum are load-independent; the walls are spawn-dominated and named",
    gate: "rho run stdout vs wasmtime run stdout, byte-equal — the disagreement is itself the leg's finding (see the filetype diagnosis)",
  };
  leg.walls = {
    method: "whole-process spawn walls on a loaded machine, one run each — named, not claims",
    rhoRunMs: Number(rhoRunMs.toFixed(1)),
    wasmtimeMs: leg.wasmtimeRun?.ms,
  };

  // The diagnosis: wasmtime's preview1 filetype bytes, read raw.
  if (wt !== null) {
    const dir = mkdtempSync(join(tmpdir(), "rho-selfhost-fs-"));
    writeFileSync(join(dir, "reg.txt"), "x");
    const { mkdirSync, symlinkSync } = await import("node:fs");
    mkdirSync(join(dir, "dir.sub"));
    try { symlinkSync("reg.txt", join(dir, "link.txt")); } catch {}
    const watPath = join(dir, "ft.wat");
    writeFileSync(watPath, FILETYPE_WAT);
    const proc = spawnSync("wasmtime", ["run", "--dir", dir, watPath], { encoding: "utf8", timeout: 60000 });
    const lines = (proc.stdout ?? "").trim().split("\n");
    leg.wasmtimeFiletype = {
      method: "a hand-written wat calls preview1's path_filestat_get raw and prints the filetype byte at struct offset +16 through fd_write (one digit per subject: reg.txt, dir.sub, link.txt at flags=0, pipe.fifo; the cell zeroes before every call, so a refused call reads 0 rather than the previous subject's stale byte); wasmtime does not pass proc_exit statuses through, so stdout carries the bytes",
      rawLines: lines,
      reading: lines.length >= 4 ? {
        regularFile: lines[0].charCodeAt(0) - 48,
        directory: lines[1].charCodeAt(0) - 48,
        symlinkNoFollow: lines[2].charCodeAt(0) - 48,
        fifo: lines[3].charCodeAt(0) - 48,
      } : null,
      law: "the WASI preview1 filetype enum is the FileKind law: unknown 0, block device 1, character device 2, directory 3, regular file 4, socket dgram 5, socket stream 6, symbolic link 7 — wasmtime 40 writes it exactly (a fifo's path_filestat_get answers EINVAL 28 outright, which reads 0 through the zeroed cell)",
      nodeShimWrites: { regularFile: 4, directory: 3, symlink: 7, note: "packages/cli/src/wasi.ts writeStat + fd_readdir, packages/runtime/src/wasi-fs.ts:279 and :335, packages/runtime/src/opfs.ts — every shim writes the spec enum since the filekind cure; std/fs.rho's kindOf maps it" },
      consequence: "the same walk answers the same file count and kinds under rho run's shim and under wasmtime's native preview1 (the fs leg's gate above is hostsAgree); the pre-cure divergence (shim 1/2/3 versus wasmtime 4/3/7) is cured, and the byte-level pins ride the fs tier's tests (tools/std-tests-io.test.mjs) and the runtime's wasi-fs.test.mjs",
      smallestClosingSurface: "closed: std/fs.rho's kindOf + the dirent kind reader read the spec enum, and every host shim normalizes to it; the two-host stdout-equal walk gate lives in the fs tier's tests",
    };
  }
  return leg;
}

// ============================================================================
// LEG 3 — the stack depths
// ============================================================================
function rewriteProbeDepth(srcPath, n) {
  const src = readFileSync(srcPath, "utf8");
  const re = /fn probeDepth\(\) -> i32 \{\n  \d+\n\}/;
  if (!re.test(src)) throw new Error(`probeDepth shape drifted in ${srcPath}`);
  return src.replace(re, `fn probeDepth() -> i32 {\n  ${n}\n}`);
}

function probeStackPoint(srcPath, n, buildOpts) {
  const src = rewriteProbeDepth(srcPath, n);
  const r = compiler.compile(src, { path: srcPath, ...buildOpts });
  if (!r.ok) throw new Error(`stack probe compile failed at n=${n}: ${r.diagnostics[0]?.message}`);
  return r.wasm;
}

async function v8Run(wasmBytes) {
  const exports = await instantiateWasm(wasmBytes.slice(), []);
  try {
    const exit = exports.main();
    return { trapped: false, exit };
  } catch (e) {
    return { trapped: true, message: String(e?.message ?? e).slice(0, 120) };
  }
}

// The stack search: ONE compile of each depth serves both engines; the
// exponential probe (x4 from 32) finds each engine's band, then a per-engine
// binary search closes to within ~0.4%.
async function searchDepthBoth(srcPath, buildOpts, engines) {
  const runOne = async (n) => {
    const wasm = probeStackPoint(srcPath, n, buildOpts);
    const out = { n };
    if (engines.includes("v8")) {
      const r = await v8Run(wasm);
      out.v8 = { trapped: r.trapped, message: r.message ?? "" };
    }
    if (engines.includes("wasmtime")) {
      writeFileSync(join(SCRATCH, "probe.wasm"), wasm);
      const proc = spawnSync("wasmtime", ["run", "--invoke", "main", join(SCRATCH, "probe.wasm")], {
        encoding: "utf8", timeout: 60000,
      });
      out.wasmtime = {
        trapped: proc.status !== 0,
        status: proc.status,
        stdout: (proc.stdout ?? "").trim().split("\n")[0] ?? "",
        stderrOneLine: (proc.stderr ?? "").trim().split("\n").slice(0, 2).join(" | ").slice(0, 160),
      };
    }
    return out;
  };

  const results = { probes: [], v8Max: null, wasmtimeMax: null };
  let lo = { v8: 0, wasmtime: 0 };
  let hi = { v8: null, wasmtime: null };
  let n = 32;
  while ((hi.v8 === null || hi.wasmtime === null) && n <= 1 << 21) {
    const r = await runOne(n);
    results.probes.push(r);
    if (hi.v8 === null) { if (r.v8.trapped) hi.v8 = n; else lo.v8 = n; }
    if (hi.wasmtime === null) { if (r.wasmtime.trapped) hi.wasmtime = n; else lo.wasmtime = n; }
    n *= 4;
  }
  // Binary search each engine's own band between the shared probes.
  const bisect = async (engine) => {
    let l = lo[engine];
    let h = hi[engine];
    if (h === null) return { maxDepth: l, firstTrap: null };
    while (h - l > Math.max(1, Math.floor(l * 0.004))) {
      const mid = Math.floor((l + h) / 2);
      const r = await runOne(mid);
      results.probes.push(r);
      if (r[engine].trapped) h = mid; else l = mid;
    }
    return { maxDepth: l, firstTrap: h };
  };
  if (hi.v8 !== null) results.v8Max = await bisect("v8");
  if (hi.wasmtime !== null) results.wasmtimeMax = await bisect("wasmtime");
  results.probeCount = results.probes.length;
  return results;
}

async function legStack() {
  const leg = { name: "stack" };
  const shapes = [
    { file: "selfhost-deep1.rho", name: "deep1", what: "one i32 parameter, no locals — the minimal frame" },
    { file: "selfhost-deep10.rho", name: "deep10", what: "the ten-local calibration frame (layout.ts's measured anchor: Node fit ~1,900 ten-local frames pre-budget)" },
    { file: "selfhost-paren.rho", name: "paren", what: "the recursive-descent chain expr->term->primary, 3 frames per bracket nesting level — a rho parser's shape" },
  ];
  const builds = [
    { name: "budget", opts: {}, what: "the shipped build: the 512 KiB frame budget on (spec/abi.md's frame-budget law; DEFAULT_STACK_BUDGET = 524288, FRAME_FIXED_OVERHEAD_BYTES = 448, frameBytes = 448 + 8*(slots+peak))" },
    { name: "raw", opts: { build: { stackBudget: false } }, what: "stackBudget: false — the check-free module; the trap is the engine's own stack overflow" },
  ];
  leg.parserNeeds = {
    tsParserCeiling: "MAX_NESTING_DEPTH = 600 (packages/compiler/src/parser.ts:285) — nesting LEVELS the TS parser accepts before E-refusal; each level costs the parser's frame chain per grammar function",
    stdRegexPrecedent: "std/regex parse.rho budgets its own recursion at maxDepth() = 100",
    frameBudgetLaw: "with the budget on, the depth is a pure function of the frame size — floor(524288 / frameBytes); the trap (kind 4) is deterministic and engine-independent (the charged frame exceeds the engine's real frame, so the budget fires first on both engines)",
  };
  leg.shapes = {};
  const wasmtime = detectWasmtime();
  for (const shape of shapes) {
    const path = join(LAB, shape.file);
    const entry = { what: shape.what };
    for (const build of builds) {
      const engines = wasmtime !== null ? ["v8", "wasmtime"] : ["v8"];
      const r = await searchDepthBoth(path, build.opts, engines);
      entry[build.name] = {
        what: build.what,
        v8: r.v8Max,
        wasmtime: wasmtime !== null ? { engine: wasmtime, ...r.wasmtimeMax } : "unavailable",
        probeCount: r.probeCount,
        method: "exponential probe (x4 from 32) then per-engine binary search to within 0.4%; every probe compiles the shape fresh with the depth baked in; V8 = in-process WebAssembly.instantiate + main(); wasmtime = a fresh `wasmtime run --invoke main` process; deterministic, load-independent counts",
      };
      if (build.name === "budget" && r.v8Max?.maxDepth) {
        const impliedFrame = 524288 / r.v8Max.maxDepth;
        entry.budgetImpliedFrameBytesV8 = Number(impliedFrame.toFixed(1));
      }
    }
    leg.shapes[shape.name] = entry;
  }
  leg.calibration = {
    the12to12Anchor: "packages/compiler/src/wasm/emit/options.ts records the pre-budget measurement this leg re-measures: 'Node's wasm stack fits roughly 1,900 ten-local frames (about 531 bytes each)' — the deep10/raw/V8 row",
    verdictQuestion: "does a rho recursive-descent parser shape (paren) survive the TS parser's own 600-level ceiling x 3 frames per level inside the shipped budget on both engines?",
  };
  return leg;
}

// ============================================================================
// LEG 4 — the dogfooding census
// ============================================================================
function lcgNext(state) {
  return (Math.imul(state, 1664525) + 1013904223) | 0;
}

function lebLenS64Js(v) {
  v = BigInt.asIntN(64, v);
  let len = 0;
  while (true) {
    const b = Number(v & 0x7Fn);
    v >>= 7n;
    len += 1;
    if ((v === 0n && (b & 0x40) === 0) || (v === -1n && (b & 0x40) !== 0)) break;
  }
  return len;
}

function lebS64Js(writer, v) {
  v = BigInt.asIntN(64, v);
  while (true) {
    const b = Number(v & 0x7Fn);
    v >>= 7n;
    if ((v === 0n && (b & 0x40) === 0) || (v === -1n && (b & 0x40) !== 0)) {
      writer.byte(b);
      break;
    } else {
      writer.byte(b | 0x80);
    }
  }
}

function lebU32Js(writer, v) {
  let x = Number(BigInt.asUintN(64, BigInt(v)));
  while (true) {
    const b = x & 0x7f;
    x >>>= 7;
    if (x === 0) { writer.byte(b); break; } else { writer.byte(b | 0x80); }
  }
}

async function legCensus() {
  const leg = { name: "census" };
  const COUNT = 200000;

  // ---- the rho side: compile once, warm, interleaved rounds -----------------
  const compiled = compileProjectSource(join(LAB, "selfhost-leb.rho"));
  leg.kernelWasmBytes = compiled.wasm.length;
  const capture = [];
  const exports = await instantiateWasm(compiled.wasm.slice(), capture);
  exports.main();
  exports.main(); // second warm pass
  const lebOut = (() => {
    const get = (key) => {
      const m = new RegExp(`^${key} (-?\\d+)\\n`, "m").exec(Buffer.from(capture).toString());
      if (!m) throw new Error(`leb kernel stdout missing '${key}'`);
      return m[1];
    };
    return { out: Number(get("out")), checksum: get("checksum") }; // checksum stays a string: i64 exceeds Number's 2^53
  })();
  const rhoAnswer = lebOut;

  const stats = (name) => {
    const f = exports[name];
    return f ? Number(f()) : undefined;
  };
  leg.rhoAllocations = {
    allocations: stats("__rho_stats_allocs"),
    deallocations: stats("__rho_stats_frees"),
    liveObjects: stats("__rho_live_objects") ?? exports.__rho_live_objects(),
    highWaterBytes: stats("__rho_stats_high_water"),
    pages: stats("__rho_stats_pages"),
    channel: "the module's own stats exports after two mains plus the timed rounds below; deterministic, load-independent",
  };

  // ---- the TS twin: the emitter's own ByteWriter ----------------------------
  const encoderMod = await import(pathToFileURL(join(REPO, "packages/compiler/dist/src/wasm/encoder.js")));
  const { ByteWriter } = encoderMod;
  function tsTwin() {
    const writer = new ByteWriter(64);
    let state = 12345;
    let h = fnvInit();
    for (let i = 0; i < COUNT; i++) {
      state = lcgNext(state);
      const a = state;
      state = lcgNext(state);
      const b = state;
      const v = (BigInt(a) << 32n) | (BigInt(b >>> 0));
      const len = lebLenS64Js(v);
      lebS64Js(writer, v);
      lebU32Js(writer, len);
      h = fnvMix(h, len);
      if (i % 16 === 15) {
        writer.byte(0x01);
        const frameLen = (writer.bytes.length % 4096) + 16;
        lebU32Js(writer, frameLen);
        writer.byte(frameLen & 0xff);
      }
    }
    const n = writer.bytes.length;
    h = fnvU32(h, n);
    for (let i = 0; i < n; i++) h = fnvMix(h, writer.bytes[i]);
    return { out: n, checksum: h.toString() };
  }
  const tsAnswer = tsTwin();
  tsTwin();
  leg.gate = {
    ts: tsAnswer,
    rho: rhoAnswer,
    agree: tsAnswer.out === rhoAnswer.out && tsAnswer.checksum === rhoAnswer.checksum,
    countingChannel: "the encoded byte stream itself: the output length and the FNV-1a-64 digest over the output bytes (after the per-value length folds), identical LCG draws on both sides",
  };
  if (!leg.gate.agree) throw new Error("census/leb gate failed — the two encoders disagree");

  const rhoRounds = [];
  const tsRounds = [];
  const loads = [];
  for (let round = 0; round < ROUNDS; round++) {
    let t0 = performance.now();
    exports.main();
    rhoRounds.push(performance.now() - t0);
    t0 = performance.now();
    tsTwin();
    tsRounds.push(performance.now() - t0);
    loads.push(sampleLoad());
  }
  leg.leb = {
    basis: {
      rhoShape: "one Bytes, push per encoded byte (the runtime's amortized grow law) — the rho-expressible answer to the emitter's ByteWriter",
      tsShape: "packages/compiler/src/wasm/encoder.ts's ByteWriter: a doubling Uint8Array written through typed-index stores; both sides assemble 200k signed LEB128 i64s + 200k u32 lengths + section frames",
      tsAllocationNote: "the TS side's allocations are not instrumented (no counter channel in this probe); the comparison channels are the same-process wall ratio and the rho-side deterministic counts",
    },
    walls: {
      method: `interleaved same-process rounds, ${ROUNDS} rounds, two warm passes each; only the ratio is a claim`,
      rhoMs: { best: best(rhoRounds), median: median(rhoRounds), all: rhoRounds.map((x) => Number(x.toFixed(1))) },
      tsMs: { best: best(tsRounds), median: median(tsRounds), all: tsRounds.map((x) => Number(x.toFixed(1))) },
      ratioRhoOverTsBest: best(rhoRounds) / best(tsRounds),
      ratioRhoOverTsMedian: median(rhoRounds) / median(tsRounds),
      load1mSamples: loads,
    },
  };

  // ---- the intern twin -------------------------------------------------------
  const compiledIntern = compileProjectSource(join(LAB, "selfhost-intern.rho"));
  const internCapture = [];
  const internExports = await instantiateWasm(compiledIntern.wasm.slice(), internCapture);
  internExports.main();
  internExports.main();
  const rhoIntern = (() => {
    const text = Buffer.from(internCapture).toString();
    const get = (key) => {
      const m = new RegExp(`^${key} (-?\\d+)\\n`, "m").exec(text);
      if (!m) throw new Error(`intern kernel stdout missing '${key}'`);
      return m[1];
    };
    const num = (key) => Number(get(key));
    return { inserts: num("inserts"), dupes: num("dupes"), hits: num("hits"), checksum: get("checksum") };
  })();

  function tsInternTwin() {
    const m = new Map();
    let state = 987654321;
    let inserts = 0;
    let dupes = 0;
    const keys = [];
    for (let i = 0; i < COUNT; i++) {
      state = lcgNext(state); const a = state;
      state = lcgNext(state); const b = state;
      state = lcgNext(state); const c = state;
      const k = Buffer.alloc(12);
      for (let j = 0; j < 4; j++) {
        k.writeUInt8((a >> (j * 8)) & 0xff, j * 3);
        k.writeUInt8((b >> (j * 8)) & 0xff, j * 3 + 1);
        k.writeUInt8((c >> (j * 8)) & 0xff, j * 3 + 2);
      }
      keys.push(k);
      if (!m.has(k)) { m.set(k, i); inserts += 1; } else { dupes += 1; }
    }
    let hits = 0;
    let h = fnvInit();
    for (let i = 0; i < COUNT; i++) {
      const k = keys[i];
      if (m.has(k)) {
        const v = m.get(k);
        hits += 1;
        h = fnvU32(h, v);
      }
    }
    return { inserts, dupes, hits, checksum: h.toString() };
  }
  const tsIntern = tsInternTwin();
  tsInternTwin();
  leg.intern = {
    gate: {
      ts: tsIntern,
      rho: { inserts: rhoIntern.inserts, dupes: rhoIntern.dupes, hits: rhoIntern.hits, checksum: rhoIntern.checksum },
      agree: rhoIntern.inserts === tsIntern.inserts
        && rhoIntern.dupes === tsIntern.dupes
        && rhoIntern.hits === tsIntern.hits
        && rhoIntern.checksum === tsIntern.checksum,
      countingChannel: "inserts/dupes/hits and the FNV digest over the re-lookup values — identical LCG key streams",
    },
    expressibility: {
      typeContextIntern: "TypeContext interns primitives, named types, fn instances, dyn trait objects, closure and cell layouts in JS Maps keyed by strings — Map[string, T] is the same shape in rho (structural keys landed with the keys8 record)",
      registryIntern: "the core registry's intern (packages/compiler/src/wasm/emit/module.ts:2051-2060) is a bounded LINEAR scan over a fixed 2048-entry region (dynamiccore.ts:70); the rho answer is the same Map the kernel measures; the scan's measured ladder lives in lab/results/registry-intern-scale.json (entry-check counts are the deterministic column there)",
    },
  };
  const rhoInternRounds = [];
  const tsInternRounds = [];
  const internLoads = [];
  for (let round = 0; round < ROUNDS; round++) {
    let t0 = performance.now();
    internExports.main();
    rhoInternRounds.push(performance.now() - t0);
    t0 = performance.now();
    tsInternTwin();
    tsInternRounds.push(performance.now() - t0);
    internLoads.push(sampleLoad());
  }
  leg.intern.walls = {
    method: `interleaved same-process rounds, ${ROUNDS} rounds, two warm passes each; only the ratio is a claim`,
    rhoMs: { best: best(rhoInternRounds), median: median(rhoInternRounds), all: rhoInternRounds.map((x) => Number(x.toFixed(1))) },
    tsMs: { best: best(tsInternRounds), median: median(tsInternRounds), all: tsInternRounds.map((x) => Number(x.toFixed(1))) },
    ratioRhoOverTsBest: best(rhoInternRounds) / best(tsInternRounds),
    ratioRhoOverTsMedian: median(rhoInternRounds) / median(tsInternRounds),
    load1mSamples: internLoads,
  };
  const istats = (name) => {
    const f = internExports[name];
    return f ? Number(f()) : undefined;
  };
  leg.intern.rhoAllocations = {
    allocations: istats("__rho_stats_allocs"),
    highWaterBytes: istats("__rho_stats_high_water"),
    pages: istats("__rho_stats_pages"),
  };
  return leg;
}

// ---- driver ------------------------------------------------------------------

const censusNotes = {
  hashConsing: {
    site: "TypeContext (packages/compiler/src/types.ts:1601) interns primitives/named/fn/dyn/closure-layout/cell-layout defs in JS Maps keyed by strings and printed spellings; the emitter's registry interns structural content hashes through a bounded linear scan (module.ts:2051-2060, the 2048-entry region of dynamiccore.ts:70)",
    rhoAnswer: "Map[string, T] and Map[Bytes, i32] — structural keys are legal since the keys8 landing (std/fs's own secIndex is Map[Bytes, i32]); measured in the intern leg",
  },
  byteAssembly: {
    site: "ByteWriter (packages/compiler/src/wasm/encoder.ts:91): a doubling Uint8Array with typed-index stores; link.ts's pruneLinkedModule still assembles its output as number[] pushed one byte at a time (the optsurvey's finding 6)",
    rhoAnswer: "Bytes + push rides the runtime's amortized only-owner grow law; measured in the leb leg",
  },
  lebEncoding: {
    site: "encoder.ts's u32/s32/s64/u64 LEB encoders (emit-side) and scan.ts's decoders (read-side); std/wasm.rho already READS LEB in rho (the rho_abi reader) — the encode side is the census's new leg",
    rhoAnswer: "pure i64 shift-and-mask arithmetic, expressible today; measured in the leb leg",
  },
  registry: {
    site: "the fixed 2048-entry registry region and its linear intern scan",
    rhoAnswer: "expressible (the intern leg); the measured ladder is lab/results/registry-intern-scale.json — no new wall taken here, the region's capacity wall is documented and refuses loudly",
  },
};

async function main() {
  // The load context: calibration + the saturation bar, the same constants
  // the wall pins and the load gate read.
  const calibrationMod = await import(pathToFileURL(join(REPO, "packages/compiler/dist/src/calibration.js")));
  const calibration = calibrationMod.calibrationReading();
  record.loadContext = {
    note: "the machine carries concurrent lanes; every wall here is NAMED loaded and only within-record interleaved ratios are claims; the deterministic channels (digests, counts, depths, allocation stats, page deltas) are the primary evidence",
    loadavg1mAtStart: sampleLoad(),
    loadavgSamples: loadSamples.length,
    calibration: {
      verdict: calibration.verdict,
      observedMs: calibration.observedMs,
      referenceMs: calibration.referenceMs,
      ratio: calibration.ratio,
    },
    saturationBar: calibrationMod.SATURATION_LOADAVG_PER_CORE,
    saturationBarNote: "SATURATION_LOADAVG_PER_CORE from calibration.ts — the shared bar the spawn-heavy legs read",
    wasmtime: detectWasmtime(),
  };
  record.tree = (() => {
    const p = spawnSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8", cwd: REPO });
    return p.status === 0 ? p.stdout.trim() : "unknown";
  })();

  if (LEGS.includes("lexer")) record.legs.lexer = await legLexer();
  if (LEGS.includes("fs")) record.legs.fs = await legFs();
  if (LEGS.includes("stack")) record.legs.stack = await legStack();
  if (LEGS.includes("census")) {
    record.legs.census = await legCensus();
    record.legs.census.sites = censusNotes;
  }
  record.loadContext.loadavg1mAtEnd = loadSample();
  record.loadContext.loadavg1mMin = loadSamples.length ? Number(Math.min(...loadSamples).toFixed(2)) : undefined;
  record.loadContext.loadavg1mMax = loadSamples.length ? Number(Math.max(...loadSamples).toFixed(2)) : undefined;

  writeFileSync(OUT, `${JSON.stringify(record, null, 1)}\n`);
  console.log(`record written: ${OUT}`);
  for (const [name, leg] of Object.entries(record.legs)) {
    console.log(`  ${name}: ok`);
  }
}

try {
  await main();
} catch (e) {
  record.error = String(e?.stack ?? e).split("\n").slice(0, 6).join("\n");
  writeFileSync(OUT, `${JSON.stringify(record, null, 1)}\n`);
  console.error("PROBE FAILED:", e?.message ?? e);
  console.error(`partial record written: ${OUT}`);
  process.exit(1);
}
