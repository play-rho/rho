// test.js — the vite plugin's acceptance law without vite installed:
// the transform emits the same artifact bytes `rho build` produces.
// Run: node test.js <repo-root>
'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(process.argv[2]
    || path.join(__dirname, '..', '..', '..'));
const RHO = path.join(ROOT, 'build', 'rho');
const { buildSource } = require('../prettier-plugin-rho/rhowasm');

async function main() {
  const src = 'fn main() { printf("vite\\n"); }\n';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rho-vite-test-'));
  try {
    const f = path.join(dir, 'mod.rho');
    fs.writeFileSync(f, src);
    const shim = path.join(ROOT, 'build', 'rho-self');
    execFileSync(shim, ['build', f]);   // cwd = repo root: the shim's request file resolves there
    const cliBytes = fs.readFileSync(path.join(dir, 'mod.wasm'));
    const wasmBytes = await buildSource(src, 'mod.rho');
    if (!cliBytes.equals(wasmBytes)) {
      console.error('vite-plugin-rho FAIL: artifact diverges from CLI');
      process.exit(1);
    }
    console.log('vite-plugin-rho: compiled artifact byte-identical to CLI');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error('vite-plugin-rho FAIL:', e);
  process.exit(1);
});
