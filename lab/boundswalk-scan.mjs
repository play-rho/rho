#!/usr/bin/env node
/**
 * boundswalk scan: which rho-libs functions keep per-element bounds checks
 * inside their loops on the current tree. Each candidate op is driven once
 * at a bulk shape through the real pipeline (the repo dependency table, the
 * default speed build), and the compiled module's final IR is walked per
 * function: every `rho_*_get/set` family call counts as checked (the
 * per-element compare+trap still rides the access) or `_unchecked` (the
 * elision pass renamed it), with the loop depth it sits at.
 *
 * Measurement only. The output names the functions whose loops still carry
 * checked accesses — the boundswalk lane's cure candidates — ranked beside
 * the census heat the numerics operation table recorded.
 *
 *   python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 --timeout 600 -- node lab/boundswalk-scan.mjs
 */

import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const LAB = dirname(fileURLToPath(import.meta.url));
const ROOT = join(LAB, "..");

const compiler = await import(join(ROOT, "packages/compiler/dist/src/index.js"));
const { repoDependencyTable } = await import(join(ROOT, "tools/package-catalog.mjs"));
const { diskResolver } = await import(join(ROOT, "tools/import-resolver.mjs"));

const SCOPES = [{ dir: join(ROOT, "tools"), dependencies: repoDependencyTable() }];
const RESOLVE = diskResolver();

// The checked access names (oir/bounds.ts's PLAIN_ACCESSES plus the
// value-struct group doors — the complex rows' carriers, which the bounds
// pass never renames): a call to one of these still carries its
// per-element compare+trap in the emitted wasm.
const CHECKED = new Set([
  "rho_array_get",
  "rho_array_set",
  "rho_array_get8",
  "rho_array_get8f",
  "rho_array_get1",
  "rho_array_get2",
  "rho_array_set8",
  "rho_array_set8f",
  "rho_array_set1",
  "rho_array_set2",
  "rho_bytes_get",
  "rho_bytes_set",
  "rho_array_getgdd",
  "rho_array_setgdd",
  "rho_array_getgjj",
  "rho_array_setgjj",
  "rho_array_getgff",
  "rho_array_setgff",
  "rho_array_getgii",
  "rho_array_setgii",
]);

// Walk one function body tree: for every call instruction record
// (name, loopDepth). `while`/`if`/`blockScope` nest structured bodies.
function walkInstrs(instrs, depth, inLoop, out) {
  for (const ins of instrs) {
    if (ins.k === "call" && typeof ins.func === "string") {
      out.push({ func: ins.func, loop: inLoop, depth });
    } else if (ins.k === "while") {
      walkInstrs(ins.condInstrs ?? [], depth + 1, inLoop, out);
      walkInstrs(ins.body, depth + 1, true, out);
    } else if (ins.k === "if") {
      walkInstrs(ins.then, depth + 1, inLoop, out);
      walkInstrs(ins.else, depth + 1, inLoop, out);
    } else if (ins.k === "blockScope") {
      walkInstrs(ins.body, depth + 1, inLoop, out);
    }
  }
}

// ------------------------------------------------------------- drivers --
// One driver per candidate family, each at its census bulk shape. The
// checksum keeps every arm's loop live and the answers comparable.
const drivers = [];

function driver(name, source) {
  drivers.push({ name, source });
}

driver(
  "vector.zipMap-f64",
  `import "kernels/vector";

fn addv(u: f64, v: f64) -> f64 { u + v }

fn main() -> i32 {
  let n = 4096;
  let a = Array.new(n, 1.5);
  let b = Array.new(n, 2.5);
  let mut ck: f64 = 0.0;
  let mut r = 0;
  while r < 200 {
    let z = match vector.zipMap(a, b, addv) { Ok(m) => m, Err(_) => return 1 };
    ck = ck + z[0];
    r += 1;
  }
  if ck == 0.0 { return 1; }
  0
}
`,
);

driver(
  "vector.map-f64",
  `import "kernels/vector";

fn negv(v: f64) -> f64 { 0.0 - v }

fn main() -> i32 {
  let n = 4096;
  let a = Array.new(n, 1.5);
  let mut ck: f64 = 0.0;
  let mut r = 0;
  while r < 200 {
    let z = vector.map(a, negv);
    ck = ck + z[0];
    r += 1;
  }
  if ck == 0.0 { return 1; }
  0
}
`,
);

driver(
  "vector.addInto-f64",
  `import "kernels/vector";

fn main() -> i32 {
  let n = 4096;
  let mut z = Array.new(n, 0.0);
  let a = Array.new(n, 1.5);
  let b = Array.new(n, 2.5);
  let mut r = 0;
  while r < 200 {
    match vector.addInto(z, a, b) { Ok(_) => {}, Err(_) => return 1 };
    r += 1;
  }
  if z[0] == 0.0 { return 1; }
  0
}
`,
);

driver(
  "vectorf32.zipMap-f32",
  `import "kernels/vectorf32";

fn addv(u: f32, v: f32) -> f32 { u + v }

fn main() -> i32 {
  let n = 4096;
  let a = Array.new(n, 1.5f32);
  let b = Array.new(n, 2.5f32);
  let mut ck: f32 = 0.0;
  let mut r = 0;
  while r < 200 {
    let z = match vectorf32.zipMap(a, b, addv) { Ok(m) => m, Err(_) => return 1 };
    ck = ck + z[0];
    r += 1;
  }
  if ck == 0.0 { return 1; }
  0
}
`,
);

driver(
  "intvector.divScalarInto-i32",
  `import "kernels/intvector";

fn main() -> i32 {
  let n = 4096;
  let mut z = Array.new(n, 0);
  let a = Array.new(n, 1234);
  let mut r = 0;
  while r < 200 {
    match intvector.divScalarInto(z, a, 3) { Ok(_) => {}, Err(_) => return 1 };
    r += 1;
  }
  if z[0] == 0 { return 1; }
  0
}
`,
);

driver(
  "intvector.addInto-i32",
  `import "kernels/intvector";

fn main() -> i32 {
  let n = 4096;
  let mut z = Array.new(n, 0);
  let a = Array.new(n, 1234);
  let b = Array.new(n, 21);
  let mut r = 0;
  while r < 200 {
    match intvector.addInto(z, a, b) { Ok(_) => {}, Err(_) => return 1 };
    r += 1;
  }
  if z[0] == 0 { return 1; }
  0
}
`,
);

driver(
  "intvector.dot-i32",
  `import "kernels/intvector";

fn main() -> i32 {
  let n = 4096;
  let a = Array.new(n, 3);
  let b = Array.new(n, 7);
  let mut ck: i64 = 0;
  let mut r = 0;
  while r < 200 {
    let z = match intvector.dot(a, b) { Ok(m) => m, Err(_) => return 1 };
    ck = ck + z;
    r += 1;
  }
  if ck == 0 { return 1; }
  0
}
`,
);

driver(
  "cmath.phaseC128-f64",
  `import "kernels/cmath";
import "std/complex";

fn seed(n: i32) -> Array[complex.Complex128] {
  let mut out: Array[complex.Complex128] = Array.new(n, complex.Complex128 { re: 0.0, im: 0.0 });
  let mut i = 0;
  while i < n {
    out[i] = complex.Complex128 { re: 1.0 + i as f64 / 8.0, im: 0.75 - i as f64 / 16.0 };
    i += 1;
  }
  out
}

fn main() -> i32 {
  let n = 2048;
  let a = seed(n);
  let av = a[0..n];
  let mut ck: f64 = 0.0;
  let mut r = 0;
  while r < 200 {
    let z = match cmath.phaseC128(av) { Ok(m) => m, Err(_) => return 1 };
    ck = ck + z[0];
    r += 1;
  }
  if ck == 0.0 { return 1; }
  0
}
`,
);

driver(
  "cmath.mulC128-f64",
  `import "kernels/cmath";
import "std/complex";

fn seed(n: i32) -> Array[complex.Complex128] {
  let mut out: Array[complex.Complex128] = Array.new(n, complex.Complex128 { re: 0.0, im: 0.0 });
  let mut i = 0;
  while i < n {
    out[i] = complex.Complex128 { re: 1.0 + i as f64 / 8.0, im: 0.75 - i as f64 / 16.0 };
    i += 1;
  }
  out
}

fn main() -> i32 {
  let n = 2048;
  let a = seed(n);
  let b = seed(n);
  let av = a[0..n];
  let bv = b[0..n];
  let mut ck: f64 = 0.0;
  let mut r = 0;
  while r < 200 {
    let z = match cmath.mulC128(av, bv) { Ok(m) => m, Err(_) => return 1 };
    ck = ck + z[0].re + z[0].im;
    r += 1;
  }
  if ck == 0.0 { return 1; }
  0
}
`,
);

driver(
  "cmath.macC64-f32",
  `import "kernels/cmath";
import "std/complex";

fn seed64(n: i32) -> Array[complex.Complex64] {
  let mut out: Array[complex.Complex64] = Array.new(n, complex.Complex64 { re: 0.0f32, im: 0.0f32 });
  let mut i = 0;
  while i < n {
    out[i] = complex.Complex64 { re: (1.0 + i as f64 / 8.0) as f32, im: (0.75 - i as f64 / 16.0) as f32 };
    i += 1;
  }
  out
}

fn main() -> i32 {
  let n = 2048;
  let a = seed64(n);
  let b = seed64(n);
  let av = a[0..n];
  let bv = b[0..n];
  let mut ck: f64 = 0.0;
  let mut r = 0;
  while r < 200 {
    let z = match cmath.macC64(av, bv) { Ok(m) => m, Err(_) => return 1 };
    ck = ck + z[0].re as f64 + z[0].im as f64;
    r += 1;
  }
  if ck == 0.0 { return 1; }
  0
}
`,
);

driver(
  "reduce.sum-f64",
  `import "kernels/reduce";

fn main() -> i32 {
  let n = 4096;
  let a = Array.new(n, 1.5);
  let av = a[0..n];
  let mut ck: f64 = 0.0;
  let mut r = 0;
  while r < 200 {
    let z = match reduce.sum[f64](av) { Ok(m) => m, Err(_) => return 1 };
    ck = ck + z;
    r += 1;
  }
  if ck == 0.0 { return 1; }
  0
}
`,
);

driver(
  "ndarray.sum-f64",
  `import "ndarray/numeric";
import "ndarray/array";
import "kernels/protocol";

fn main() -> i32 {
  let n = 4096;
  let mut data: Array[f64] = Array.new(n, 0.0);
  let mut i = 0;
  while i < n {
    data[i] = 1.5 + (i % 7) as f64 / 4.0;
    i += 1;
  }
  let a = match array.fromElements[f64](data, [n]) { Ok(m) => m, Err(_) => return 1 };
  let mut ck: f64 = 0.0;
  let mut r = 0;
  while r < 200 {
    let z = match numeric.sum(a) { Ok(m) => m, Err(_) => return 1 };
    ck = ck + z;
    r += 1;
  }
  if ck == 0.0 { return 1; }
  0
}
`,
);

driver(
  "ndarray.mulAddInto-f32",
  `import "ndarray/numeric";
import "ndarray/array";
import "kernels/protocol";

fn main() -> i32 {
  let n = 4096;
  let mut da: Array[f32] = Array.new(n, 0.0);
  let mut db: Array[f32] = Array.new(n, 0.0);
  let mut dc: Array[f32] = Array.new(n, 0.0);
  let mut i = 0;
  while i < n {
    da[i] = 1.5;
    db[i] = 2.5;
    dc[i] = 0.25;
    i += 1;
  }
  let a = match array.fromElements[f32](da, [n]) { Ok(m) => m, Err(_) => return 1 };
  let b = match array.fromElements[f32](db, [n]) { Ok(m) => m, Err(_) => return 1 };
  let c = match array.fromElements[f32](dc, [n]) { Ok(m) => m, Err(_) => return 1 };
  let z = match array.zeros[f32]([n]) { Ok(m) => m, Err(_) => return 1 };
  let mut r = 0;
  while r < 200 {
    match numeric.mulAddInto(z, a, b, c) { Ok(_) => {}, Err(_) => return 1 };
    r += 1;
  }
  let zc = match array.toArray(z) { Ok(m) => m, Err(_) => return 1 };
  if zc[0] == 0.0 { return 1; }
  0
}
`,
);

driver(
  "linalg.lu-solve-64",
  `import "ndarray/linalggeneric";
import "ndarray/array";

fn main() -> i32 {
  let n = 64;
  let mut data: Array[f64] = Array.new(n * n, 0.0);
  let mut i = 0;
  while i < n {
    let mut j = 0;
    while j < n {
      data[i * n + j] = if i == j { 4.0 } else { 0.1 };
      j += 1;
    }
    i += 1;
  }
  let a = match array.fromElements[f64](data, [n, n]) { Ok(m) => m, Err(_) => return 1 };
  let b = match array.fromElements[f64](Array.new(n, 1.0), [n]) { Ok(m) => m, Err(_) => return 1 };
  let mut ck: f64 = 0.0;
  let mut r = 0;
  while r < 20 {
    let f = match linalggeneric.lu(a) { Ok(m) => m, Err(_) => return 1 };
    let x = match linalggeneric.luSolve(f, b) { Ok(m) => m, Err(_) => return 1 };
    let xc = match array.toArray(x) { Ok(m) => m, Err(_) => return 1 };
    ck = ck + xc[0];
    r += 1;
  }
  if ck == 0.0 { return 1; }
  0
}
`,
);

driver(
  "linalg.qr-64",
  `import "ndarray/linalggeneric";
import "ndarray/array";

fn main() -> i32 {
  let n = 64;
  let mut data: Array[f64] = Array.new(n * n, 0.0);
  let mut i = 0;
  while i < n {
    let mut j = 0;
    while j < n {
      data[i * n + j] = if i == j { 4.0 } else { 0.1 };
      j += 1;
    }
    i += 1;
  }
  let a = match array.fromElements[f64](data, [n, n]) { Ok(m) => m, Err(_) => return 1 };
  let mut ck: f64 = 0.0;
  let mut r = 0;
  while r < 20 {
    let f = match linalggeneric.qr(a) { Ok(m) => m, Err(_) => return 1 };
    let q = match linalggeneric.qrQ(f) { Ok(m) => m, Err(_) => return 1 };
    let qc = match array.toArray(q) { Ok(m) => m, Err(_) => return 1 };
    ck = ck + qc[0];
    r += 1;
  }
  if ck == 0.0 { return 1; }
  0
}
`,
);

driver(
  "fft.transformC128-4096",
  `import "ndarray/fft";
import "std/complex";

fn seed(n: i32) -> Array[complex.Complex128] {
  let mut out: Array[complex.Complex128] = Array.new(n, complex.Complex128 { re: 0.0, im: 0.0 });
  let mut i = 0;
  while i < n {
    out[i] = complex.Complex128 { re: 1.0 + (i * 7 % 17) as f64, im: (i % 5) as f64 / 4.0 };
    i += 1;
  }
  out
}

fn main() -> i32 {
  let n = 4096;
  let mut ck: f64 = 0.0;
  let mut r = 0;
  while r < 20 {
    let plan = match fft.planC128(n, false) { Ok(m) => m, Err(_) => return 1 };
    let data = seed(n);
    match fft.transformC128(plan, data) { Ok(_) => {}, Err(_) => return 1 };
    ck = ck + data[0].re;
    r += 1;
  }
  if ck == 0.0 { return 1; }
  0
}
`,
);

driver(
  "nn.matmul-64",
  `import "nn/nn";

fn main() -> i32 {
  let n = 64;
  let mut data: Array[f32] = Array.new(n * n, 0.0);
  let mut i = 0;
  while i < n {
    let mut j = 0;
    while j < n {
      data[i * n + j] = if i == j { 1.0 } else { 0.01 };
      j += 1;
    }
    i += 1;
  }
  let a = match nn.ofShape(n, n, data) { Ok(m) => m, Err(_) => return 1 };
  let b = match nn.ofShape(n, n, data) { Ok(m) => m, Err(_) => return 1 };
  let mut ck: f32 = 0.0;
  let mut r = 0;
  while r < 50 {
    let z = match a.matmul(b) { Ok(m) => m, Err(_) => return 1 };
    let v = match z.at(0, 0) { Ok(m) => m, Err(_) => return 1 };
    ck = ck + v;
    r += 1;
  }
  if ck == 0.0 { return 1; }
  0
}
`,
);

driver(
  "nn.softmax-loss-64",
  `import "nn/nn";

fn main() -> i32 {
  let n = 64;
  let mut data: Array[f32] = Array.new(n * n, 0.0);
  let mut i = 0;
  while i < n {
    let mut j = 0;
    while j < n {
      data[i * n + j] = if i == j { 2.0 } else { 0.01 };
      j += 1;
    }
    i += 1;
  }
  let a = match nn.ofShape(n, n, data) { Ok(m) => m, Err(_) => return 1 };
  let t = match nn.ofShape(n, n, data) { Ok(m) => m, Err(_) => return 1 };
  let mut ck: f32 = 0.0;
  let mut r = 0;
  while r < 50 {
    let s = a.softmax();
    let l = match s.softmaxCrossEntropy(t) { Ok(m) => m, Err(_) => return 1 };
    ck = ck + l;
    r += 1;
  }
  if ck == 0.0 { return 1; }
  0
}
`,
);

driver(
  "tensors.roundtrip-f32-4096",
  `import "tensors/tensors";
import "ndarray/array";
import "kernels/protocol";

fn main() -> i32 {
  let n = 4096;
  let mut cells: Array[f32] = Array.new(n, 0.0);
  let mut i = 0;
  while i < n {
    cells[i] = (1.5 + (i % 9) as f64 / 3.0) as f32;
    i += 1;
  }
  let a = match array.fromElements[f32](cells, [n]) { Ok(m) => m, Err(_) => return 1 };
  let mut ck: i64 = 0;
  let mut r = 0;
  while r < 50 {
    let data = match tensors.writeTensor(a) { Ok(m) => m, Err(_) => return 1 };
    let back = match tensors.readTensor[f32](data) { Ok(m) => m, Err(_) => return 1 };
    let bc = match array.cellsOf[f32](back) { Ok(m) => m, Err(_) => return 1 };
    ck = ck + bc[0].toBits() as i64;
    r += 1;
  }
  if ck == 0 { return 1; }
  0
}
`,
);

// --------------------------------------------------------------- scan --
const records = {};
let failures = 0;

for (const d of drivers) {
  let project;
  try {
    project = compiler.compileProject(d.source, {
      path: `/boundswalk/${d.name}.rho`,
      scopes: SCOPES,
      resolve: RESOLVE,
    });
  } catch (e) {
    console.log(`COMPILE-THROW ${d.name}: ${e.message}`);
    failures++;
    continue;
  }
  const result = project.result;
  if (!result.ok || !result.ir) {
    const details = (result.diagnostics ?? [])
      .map((x) => `${x.severity}: ${x.message}`)
      .join("; ");
    console.log(`COMPILE-FAIL ${d.name}: ${details}`);
    failures++;
    continue;
  }
  const perFn = new Map();
  const nameCount = new Map();
  for (const f of result.ir.funcs) {
    if (f.extern !== undefined) continue;
    nameCount.set(f.name, (nameCount.get(f.name) ?? 0) + 1);
    const calls = [];
    walkInstrs(f.body, 0, false, calls);
    let checked = 0;
    let checkedInLoop = 0;
    let unchecked = 0;
    for (const c of calls) {
      let nm = c.func;
      if (nm.endsWith("_b")) nm = nm.slice(0, -2);
      if (nm.endsWith("_unchecked")) {
        nm = nm.slice(0, -"_unchecked".length);
        unchecked++;
      } else if (CHECKED.has(nm)) {
        checked++;
        if (c.loop) checkedInLoop++;
      }
    }
    if (checked > 0 || unchecked > 0) {
      const prev = perFn.get(f.name) ?? { checked: 0, checkedInLoop: 0, unchecked: 0 };
      perFn.set(f.name, {
        checked: prev.checked + checked,
        checkedInLoop: prev.checkedInLoop + checkedInLoop,
        unchecked: prev.unchecked + unchecked,
      });
    }
  }
  const rows = [...perFn.entries()]
    .sort((a, b) => b[1].checkedInLoop - a[1].checkedInLoop || b[1].checked - a[1].checked)
    .map(([name, v]) => ({ fn: name, irCopies: nameCount.get(name) ?? 1, ...v }));
  records[d.name] = rows;
  const hot = rows.filter((r) => r.checkedInLoop > 0);
  console.log(`\n== ${d.name}: ${rows.length} fn(s) with accesses, ${hot.length} with CHECKED-in-loop`);
  for (const r of rows.slice(0, 12)) {
    const tag = r.checkedInLoop > 0 ? "CHECKED-IN-LOOP" : r.checked > 0 ? "checked(cold)" : "unchecked";
    console.log(
      `   ${tag.padEnd(16)} checked=${String(r.checked).padStart(4)} (loop ${String(r.checkedInLoop).padStart(4)})  unchecked=${String(r.unchecked).padStart(5)}  ${r.fn}`,
    );
  }
}

writeFileSync(
  join(ROOT, "lab/results/boundswalk-scan.json"),
  JSON.stringify(
    {
      schema: "rho-boundswalk-scan/1",
      record: "boundswalk-scan",
      date: new Date().toISOString(),
      method:
        "per candidate driver: compileProject through the repo dependency table at the default speed build, then per final-IR function every rho_*_get/set-family call counted checked (the per-element compare+trap present) or _unchecked (renamed), with loop depth (structured while bodies)",
      drivers: records,
    },
    null,
    1,
  ),
);
console.log(`\nscan complete: ${drivers.length - failures}/${drivers.length} drivers compiled; record at lab/results/boundswalk-scan.json`);
