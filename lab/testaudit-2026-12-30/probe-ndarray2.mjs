// testaudit probe 4b: the remaining bug-class members (no trapping calls).
import { compileProject, instantiateRho } from "../../packages/compiler/dist/src/index.js";
import { diskResolver } from "../../tools/import-resolver.mjs";
import { repoDependencyTable } from "../../tools/package-catalog.mjs";
import { testsDir } from "../../tools/std-test-shared.mjs";
import { join } from "node:path";

const SOURCE = `import "ndarray/array";
import "ndarray/numeric";
import "ndarray/storage";
import "std/test";

fn main() -> i32 {
  let mut s = test.suite();

  // The i16 row's slot width 2: the offset-0 whole array. flatWindow's
  // zero-copy arm answers the whole 2n-slot byte buffer; the fold slices
  // [0..n] — half the bytes.
  let w = match array.fromElements[i16]([1, 2, 3, 4], [4]) {
    Ok(v) => v,
    Err(e) => { println("i16 build failed: \${storage.errText(e)}"); return 1; },
  };
  println("i16 sumSequential");
  match numeric.sumSequential(w) {
    Ok(v) => s.eq("i16 sumSequential whole", 10, v),
    Err(e) => s.isTrue("i16 sumSequential Ok (err: \${storage.errText(e)})", false),
  }

  // The strided bool mask: any/all/countTrue read the raw buffer with
  // absolute offsets.
  let x = match array.from[f64]([0.0, 0.0, 0.0, 7.0, 0.0, 0.0], [2, 3]) {
    Ok(v) => v,
    Err(e) => { println("x build failed: \${storage.errText(e)}"); return 1; },
  };
  let zero = match array.from[f64]([0.0, 0.0, 0.0, 0.0, 0.0, 0.0], [2, 3]) {
    Ok(v) => v,
    Err(e) => { println("zero build failed: \${storage.errText(e)}"); return 1; },
  };
  let maskBuf = match numeric.neMask(x, zero) {
    Ok(v) => v,
    Err(e) => { println("mask build failed: \${storage.errText(e)}"); return 1; },
  };
  let maskT = array.transpose(maskBuf);
  println("mask family");
  s.isTrue("any transposed (want true)", numeric.any(maskT));
  s.isTrue("all transposed (want false)", !numeric.all(maskT));
  s.eq("countTrue transposed (want 1)", 1, numeric.countTrue(maskT));
  s.eq("countTrue whole (want 1)", 1, numeric.countTrue(maskBuf));
  // The strided rank-1 view: col 0 of the mask (stride 3, offset 0).
  let maskCol = match array.col(maskBuf, 0) {
    Ok(v) => v,
    Err(e) => { println("col failed: \${storage.errText(e)}"); return 1; },
  };
  println("mask col view");
  s.eq("countTrue col view (want 1: only cell (1,0) holds)", 1, numeric.countTrue(maskCol));
  s.isTrue("any col view (want true)", numeric.any(maskCol));
  s.isTrue("all col view (want false)", !numeric.all(maskCol));

  let code = s.exitCode();
  if code != 0 {
    println(s.report());
  }
  println("exit=\${code}");
  return code;
}
`;

async function main() {
  const project = compileProject(SOURCE, {
    path: join(testsDir, "audit_seq_probe.rho"),
    scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
  });
  const r = project.result;
  if (!r.ok) {
    console.log("compile refused:", r.diagnostics.map((d) => `${d.code} ${d.message}`).join("\n").slice(0, 800));
    return;
  }
  let out = "";
  try {
    const instance = await instantiateRho(r.wasm.slice(), (t) => { out += t; });
    const status = instance.exports.main();
    console.log(`status=${status}`);
  } catch (e) {
    console.log("RUN THREW:", String(e.message || e).slice(0, 200));
  }
  console.log("stdout:\n" + out);
}
await main();
