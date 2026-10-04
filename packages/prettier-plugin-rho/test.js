// test.js — the plugin's acceptance law, without needing prettier
// itself installed: formatting through the EMBEDDED wasm module is
// byte-identical to `rho fmt` (the CLI), and the build path matches
// `rho build` byte-for-byte. Run: node test.js <repo-root>
//
// (With prettier installed, `npx prettier --plugin . fixture.rho`
// exercises the same wasm path through the plugin shape.)

'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(process.argv[2]
    || path.join(__dirname, '..', '..', '..'));
const RHO = path.join(ROOT, 'build', 'rho');
const { fmtSource, buildSource } = require('./rhowasm');

async function main() {
  const dirty = 'fn add(a: i32,b:i32)->i32 {return a+b;}\n'
      + 'fn main(){printf("hi\\n");}\n';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rho-plugin-test-'));
  const failures = [];
  try {
    const f = path.join(dir, 'f.rho');
    fs.writeFileSync(f, dirty);

    // 1) fmt byte-identity: wasm == CLI
    const cli = execFileSync(RHO, ['fmt', f], { encoding: 'utf8' });
    const wasm = await fmtSource(dirty, 'f.rho');
    if (wasm !== cli) {
      failures.push(`fmt diverges:\n wasm: ${JSON.stringify(wasm)}\n`
                    + ` cli:  ${JSON.stringify(cli)}`);
    }

    // 2) the fixpoint: fmt(fmt(x)) == fmt(x) through the wasm
    const wasm2 = await fmtSource(wasm, 'f.rho');
    if (wasm2 !== wasm) failures.push('wasm fmt is not at a fixed point');

    // 3) build byte-identity: wasm == the SAME compiler generation
    // (the self compiler through rho-self — the embedded module and
    // the CLI shim are one generation; cross-COMPILER byte identity
    // is not the law, behavior parity is)
    const stem = path.join(dir, 'f');
    const shim = path.join(ROOT, 'build', 'rho-self');
    execFileSync(shim, ['build', f]);   // cwd = repo root: the shim's request file resolves there
    const cliBytes = fs.readFileSync(stem + '.wasm');
    const wasmBytes = await buildSource(dirty, 'f.rho');
    if (!cliBytes.equals(wasmBytes)) {
      failures.push(`build diverges: ${cliBytes.length} vs`
                    + ` ${wasmBytes.length} bytes`);
    }

    // 4) a parse refusal refuses loudly (never a silent identity)
    let refused = false;
    try {
      await fmtSource('fn f( {', 'bad.rho');
    } catch {
      refused = true;
    }
    if (!refused) failures.push('bad source did not refuse');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  if (failures.length) {
    console.error('prettier-plugin-rho FAIL:\n' + failures.join('\n'));
    process.exit(1);
  }
  console.log('prettier-plugin-rho: fmt+build byte-identical to the CLI');
}

main().catch((e) => {
  console.error('prettier-plugin-rho FAIL:', e);
  process.exit(1);
});
