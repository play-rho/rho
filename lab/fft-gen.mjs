/**
 * The FFT's algorithm-exact table generator: reads the inputs the
 * arbitrary-precision reference generator laid down
 * (lab/fft-refgen.py), drives the rho implementation through the real
 * pipeline once (compileProject + instantiate, the same shape the tools
 * legs use), and writes each table's *.exact.txt — the chosen
 * algorithm's own outputs, bit for bit — plus manifest.json, the hash
 * census the suite verifies and never regenerates.
 *
 * Run once at the landing: node lab/fft-gen.mjs
 */

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { repoDependencyTable } from "../tools/package-catalog.mjs";
import { diskResolver } from "../tools/import-resolver.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FIXTURES = join(ROOT, "tests", "ndarray", "fixtures", "fft");

// One f64 bit pattern -> the rho embedding spelling (the mathsimd
// fixtures' own: the i64 splat through the V128 bridges).
export function f64Embed(varName, bitsLine) {
  return `  let ${varName} = I64x2.splat(${bitsLine}).bits().asF64x2().lane(0);`;
}

export function f32Embed(varName, bitsLine) {
  return `  let ${varName} = I32x4.splat(${bitsLine}).bits().asF32x4().lane(0);`;
}

// One driver chunk: rows whose locals and prints fit a frame together.
export function complexDriver(width, rows) {
  const is64 = width === "f64";
  const ct = is64 ? "complex.Complex128" : "complex.Complex64";
  const planName = is64 ? "planC128" : "planC64";
  const transform = is64 ? "transformC128" : "transformC64";
  const lines = [];
  const embed = is64 ? f64Embed : f32Embed;
  let chunkIdx = 0;
  let chunk = [];
  const chunks = [];
  for (const row of rows) {
    const n = row.n;
    const block = [];
    block.push(`fn sweep${width}Row${row.index}() -> i32 {`);
    for (let i = 0; i < n; i++) {
      const [reLine, imLine] = row.inputs[i];
      block.push(embed(`re${i}`, reLine));
      block.push(embed(`im${i}`, imLine));
      block.push(`  let c${i} = ${ct} { re: re${i}, im: im${i} };`);
    }
    block.push(`  let mut data: Array[${ct}] = [${Array.from({ length: n }, (_, i) => `c${i}`).join(", ")}];`);
    block.push(`  let plan = match fft.${planName}(${n}, false) {`);
    block.push("    Ok(p) => p,");
    block.push('    Err(_) => { println("refused"); return 1; },');
    block.push("  };");
    block.push(`  fft.${transform}(plan, data);`);
    for (let i = 0; i < n; i++) {
      block.push(`  println(data[${i}].re.toBits());`);
      block.push(`  println(data[${i}].im.toBits());`);
    }
    block.push("  0");
    block.push("}");
    chunk.push(block);
    if (chunk.length >= 4 && n > 32) {
      chunks.push(chunk);
      chunk = [];
      chunkIdx += 1;
    } else if (chunk.length >= 8) {
      chunks.push(chunk);
      chunk = [];
      chunkIdx += 1;
    }
  }
  if (chunk.length > 0) chunks.push(chunk);
  const body = [];
  body.push('import "ndarray/fft";');
  body.push('import "std/complex";');
  body.push('import "std/simd/typed";');
  body.push("");
  for (const c of chunks) {
    for (const block of c) body.push(...block);
  }
  return body.join("\n");
}

export function realDriver(width, rows) {
  const is64 = width === "f64";
  const ft = is64 ? "f64" : "f32";
  const planName = is64 ? "planR64" : "planR32";
  const forward = is64 ? "forwardR64" : "forwardR32";
  const embed = is64 ? f64Embed : f32Embed;
  const lines = [];
  const chunks = [];
  let chunk = [];
  for (const row of rows) {
    const n = row.n;
    const block = [];
    block.push(`fn sweepReal${width}Row${row.index}() -> i32 {`);
    for (let i = 0; i < n; i++) {
      block.push(embed(`x${i}`, row.inputs[i]));
    }
    block.push(`  let mut data: Array[${ft}] = [${Array.from({ length: n }, (_, i) => `x${i}`).join(", ")}];`);
    block.push(`  let plan = match fft.${planName}(${n}, false) {`);
    block.push("    Ok(p) => p,");
    block.push('    Err(_) => { println("refused"); return 1; },');
    block.push("  };");
    block.push(`  match fft.${forward}(plan, data) {`);
    block.push("    Ok(out) => {");
    for (let i = 0; i < n / 2 + 1; i++) {
      block.push(`      println(out[${i}].re.toBits());`);
      block.push(`      println(out[${i}].im.toBits());`);
    }
    block.push("    },");
    block.push('    Err(_) => println("forward failed"),');
    block.push("  }");
    block.push("  0");
    block.push("}");
    chunk.push(block);
    if (chunk.length >= 4 && n > 32) {
      chunks.push(chunk);
      chunk = [];
    } else if (chunk.length >= 8) {
      chunks.push(chunk);
      chunk = [];
    }
  }
  if (chunk.length > 0) chunks.push(chunk);
  const body = [];
  body.push('import "ndarray/fft";');
  body.push('import "std/complex";');
  body.push('import "std/simd/typed";');
  body.push("");
  let idx = 0;
  for (const c of chunks) {
    for (const block of c) {
      body.push(...block);
      idx += 1;
    }
  }
  body.push("fn main() -> i32 {");
  for (let i = 0; i < idx; i++) {
    body.push(`  sweepReal${width}Row${i}();`);
  }
  body.push("  0");
  body.push("}");
  return body.join("\n");
}

// The main that calls every sweep function the driver declares.
function callAllComplex(width, rowCount) {
  const body = ["fn main() -> i32 {"];
  for (let i = 0; i < rowCount; i++) {
    body.push(`  sweep${width}Row${i}();`);
  }
  body.push("  0");
  body.push("}");
  return body.join("\n");
}

export async function runDriver(source, entryPath) {
  const compiled = compileProject(source, {
    path: entryPath,
    scopes: [{ dir: join(ROOT, "tools"), dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
  });
  if (compiled.result.ok !== true) {
    throw new Error(
      "compile failed:\n" + compiled.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n"),
    );
  }
  const stdout = { text: "" };
  const instance = await instantiateRho(compiled.result.wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  instance.exports.main();
  return stdout.text;
}

export async function generateExactTables() {
  const tables = [
    { name: "complex_f64", kind: "complex", width: "f64" },
    { name: "complex_f32", kind: "complex", width: "f32" },
    { name: "real_f64", kind: "real", width: "f64" },
    { name: "real_f32", kind: "real", width: "f32" },
  ];
  for (const t of tables) {
    const inputsText = readFileSync(join(FIXTURES, `${t.name}.inputs.txt`), "utf8");
    const rows = inputsText
      .split("\n")
      .filter((l) => l !== "")
      .map((line, index) => {
        const cells = line.split(" ");
        const n = Number(cells[0]);
        const values = cells.slice(1);
        const inputs =
          t.kind === "complex"
            ? Array.from({ length: n }, (_, i) => [values[2 * i], values[2 * i + 1]])
            : Array.from({ length: n }, (_, i) => [values[i]]);
        return { n, index, inputs };
      });
    const source =
      t.kind === "complex"
        ? complexDriver(t.width, rows) + "\n" + callAllComplex(t.width, rows.length)
        : realDriver(t.width, rows);
    const out = await runDriver(source, join(FIXTURES, `${t.name}_gen.rho`));
    const got = out.split("\n").filter((l) => l !== "");
    // Assemble the exact file: one row per input row, the cell bits.
    const exactRows = [];
    let cursor = 0;
    for (const row of rows) {
      const perCell = 2;
      const count = (t.kind === "complex" ? row.n : row.n / 2 + 1) * perCell;
      const slice = got.slice(cursor, cursor + count);
      if (slice.length !== count) throw new Error(`${t.name} row ${row.n}: short output`);
      exactRows.push(slice.join(" "));
      cursor += count;
    }
    writeFileSync(join(FIXTURES, `${t.name}.exact.txt`), exactRows.join("\n") + "\n");
    console.log(`${t.name}: ${rows.length} rows exact`);
  }

  // The manifest: every fixture file's sha256 and row count.
  const { readdirSync, statSync } = await import("node:fs");
  const manifest = {
    evaluator: "python3 stdlib decimal at 60 digits (Taylor trig, direct O(n^2) DFT), lab/fft-refgen.py",
    quick: false,
    bounds: { f64: 1e-12, f32: 1e-5 },
    norm: "max_k |got_k - ref_k| / max_k |ref_k|, the largest reference bin magnitude",
    exactWriter: "lab/fft-gen.mjs through the real pipeline (compileProject + instantiateRho)",
    notes: [
      "inputs: one seeded sequence per length, defined in lab/fft-refgen.py, embedded by bit pattern",
      "*.exact.txt carry the chosen algorithm's own outputs bit for bit; a drift is a bug, never a re-record",
      "*.ref.txt carry the decimal references, parsed as doubles (the parse error rides orders of magnitude under the bounds)",
      "the inverse transforms' exactness rides the forward tables and the conj-conj-scale identity; the record's real inverse round trip holds the same bound",
    ],
    tables: {},
  };
  for (const name of readdirSync(FIXTURES)) {
    if (!name.endsWith(".txt")) continue;
    const text = readFileSync(join(FIXTURES, name), "utf8");
    manifest.tables[name] = {
      sha256: createHash("sha256").update(text).digest("hex"),
      rows: text.split("\n").filter((l) => l !== "").length,
    };
  }
  writeFileSync(join(FIXTURES, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log("manifest written");
}

const invoked = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  await generateExactTables();
}

