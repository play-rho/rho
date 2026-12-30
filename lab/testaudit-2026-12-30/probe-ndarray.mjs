// testaudit probe 3: ndarray sumSequential over offset views and strided
// views — the fresh-array index law says cells are view-ordered from 0,
// but the sequential fold slices cells[a.offset..a.offset+n].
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

  // 1. The whole owning array (offset 0): the baseline both folds agree on.
  let a = match array.from[f64]([1.0, 2.0, 3.0, 4.0, 5.0], [5]) {
    Ok(v) => v,
    Err(e) => { println("build failed: \${storage.errText(e)}"); return 1; },
  };
  println("stage1");
  match numeric.sum(a) {
    Ok(v) => s.eq("sum whole", 15.0, v),
    Err(e) => s.isTrue("sum whole Ok", false),
  }
  println("stage2");
  match numeric.sumSequential(a) {
    Ok(v) => s.eq("sumSequential whole", 15.0, v),
    Err(e) => s.isTrue("sumSequential whole Ok", false),
  }

  // 2. A contiguous offset view: row 1 of a 2x3 matrix — rank 1, stride 1,
  //    offset 3.
  let m = match array.from[f64]([1.0, 2.0, 3.0, 4.0, 5.0, 6.0], [2, 3]) {
    Ok(v) => v,
    Err(e) => { println("build failed: \${storage.errText(e)}"); return 1; },
  };
  let row1 = match array.row(m, 1) {
    Ok(v) => v,
    Err(e) => { println("row failed: \${storage.errText(e)}"); return 1; },
  };
  println("stage3");
  match numeric.sum(row1) {
    Ok(v) => s.eq("sum row1", 15.0, v),
    Err(e) => s.isTrue("sum row1 Ok: \${storage.errText(e)}", false),
  }
  println("stage4");
  match numeric.sumSequential(row1) {
    Ok(v) => s.eq("sumSequential row1", 15.0, v),
    Err(e) => s.isTrue("sumSequential row1 Ok (err: \${storage.errText(e)})", false),
  }

  // 3. A strided (transposed) view.
  let t = array.transpose(m);
  println("stage5");
  match numeric.sum(t) {
    Ok(v) => s.eq("sum transposed", 21.0, v),
    Err(e) => s.isTrue("sum transposed Ok: \${storage.errText(e)}", false),
  }
  println("stage6");
  match numeric.sumSequential(t) {
    Ok(v) => s.eq("sumSequential transposed", 21.0, v),
    Err(e) => s.isTrue("sumSequential transposed Ok (err: \${storage.errText(e)})", false),
  }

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
    console.log("RUN THREW:", String(e.message || e).slice(0, 300));
  }
  console.log("stdout:\n" + out);
}
await main();
