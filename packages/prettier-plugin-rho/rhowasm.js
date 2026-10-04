// rhowasm.js — the embedded compiler generation: one wasm module
// (rho.wasm, the self-hosted compiler built by boot — the mirror),
// run under Node's WASI. This is the ONLY place that touches the
// module; the plugins above it are thin clients, never second
// implementations.
//
// The module is a wasm32-wasi command with _start: it reads its
// request from `build/selfcli.txt` inside the preopen root (the
// language has no argv) — verb on line 1, paths after, FLAGS:/SET:
// lines interleaved — writes the fmt verb's canonical text to
// stdout, and the build verb's artifact beside the staged source.
// Every call stages a fresh directory: no state leaks between runs.

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WASI } = require('node:wasi');

const MODULE = path.join(__dirname, 'rho.wasm');

// Run the embedded compiler over a staged tree. `files` maps staged
// paths to contents; `lines` is the request body; `keep` lists staged
// paths to read back BEFORE the staging dir is removed. Returns
// { exit, stdout, kept } — kept maps each path to its Buffer.
async function run(files, lines, keep = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rho-wasi-'));
  const outfd = fs.openSync(path.join(dir, '__stdout'), 'w');
  try {
    for (const [p, c] of Object.entries(files)) {
      fs.mkdirSync(path.join(dir, path.dirname(p)), { recursive: true });
      fs.writeFileSync(path.join(dir, p), c);
    }
    fs.mkdirSync(path.join(dir, 'build'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'build', 'selfcli.txt'),
                     lines.join('\n') + '\n');
    const wasi = new WASI({
      version: 'preview1',
      preopens: { '/work': dir },
      stdout: outfd,
      returnOnExit: true,
    });
    const bytes = fs.readFileSync(MODULE);
    const mod = await WebAssembly.compile(bytes);
    const proc = await WebAssembly.instantiate(mod, wasi.getImportObject());
    const exit = wasi.start(proc);
    fs.closeSync(outfd);
    const stdout = fs.readFileSync(path.join(dir, '__stdout'), 'utf8');
    const kept = {};
    for (const p of keep) {
      kept[p] = fs.readFileSync(path.join(dir, p));
    }
    return { exit, stdout, kept };
  } finally {
    try { fs.closeSync(outfd); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// fmt one source text; the canonical text comes back on stdout.
async function fmtSource(text, name) {
  const r = await run({ [name || 'input.rho']: text },
                      ['fmt', name || 'input.rho']);
  if (r.exit !== 0) {
    throw new Error(`rho.wasm fmt exited ${r.exit}:\n${r.stdout}`);
  }
  return r.stdout;
}

// build one source text; the wasm artifact bytes come back.
async function buildSource(text, name) {
  const stem = (name || 'input.rho').replace(/\.rho$/, '');
  const artifact = stem + '.wasm';
  const r = await run({ [name || 'input.rho']: text },
                      ['build', name || 'input.rho'], [artifact]);
  if (r.exit !== 0) {
    throw new Error(`rho.wasm build exited ${r.exit}`);
  }
  return r.kept[artifact];
}

module.exports = { run, fmtSource, buildSource };
