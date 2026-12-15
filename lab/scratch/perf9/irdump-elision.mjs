// PERF9 probe: dump the IR calls inside a loop after elideBoundsChecks, to see
// which shapes get their bytes get/set renamed to `_unchecked` today.
// Usage: node lab/scratch/perf9/irdump-elision.mjs
import { check, lowerModule, eliminateTailRecursion, inlineFunctions, elideBoundsChecks } from "../../../packages/compiler/dist/src/index.js";

const shapes = {
  // equal-offset copy, bound = plain local
  copyPlainBound: `fn copy(dst: Bytes, src: Bytes, n: i32) -> i32 {
  let mut i = 0;
  while i < n {
    dst.set(i, src.get(i));
    i += 1;
  }
  return n;
}
fn main() -> i32 {
  let a = Bytes.new();
  let b = Bytes.new();
  let mut k = 0;
  while k < 64 {
    a.push(k as byte);
    b.push(0);
    k += 1;
  }
  copy(b, a, 64);
  return b[10] as i32 + b[63] as i32;
}
`,
  // copy with bound from a length call on the receiver
  copyLenBound: `fn copy(dst: Bytes, src: Bytes) -> i32 {
  let n = src.len();
  let mut i = 0;
  while i < n {
    dst.set(i, src.get(i));
    i += 1;
  }
  return n;
}
fn main() -> i32 {
  let a = Bytes.new();
  let b = Bytes.new();
  let mut k = 0;
  while k < 64 {
    a.push(k as byte);
    b.push(0);
    k += 1;
  }
  copy(b, a);
  return b[10] as i32;
}
`,
  // std/image-shaped affine copy (dst offset 0, src offset rowStart + 1 + x)
  copyAffine: `fn main() -> i32 {
  let inflated = Bytes.new();
  let mut k = 0;
  while k < 100 {
    inflated.push(k as byte);
    k += 1;
  }
  let cur = Bytes.new();
  let mut f = 0;
  while f < 50 {
    cur.push(0);
    f += 1;
  }
  let rowBytesI = 50;
  let rowStart = 0;
  let mut x = 0;
  while x < rowBytesI {
    cur[x] = inflated[rowStart + 1 + x];
    x += 1;
  }
  return cur[3] as i32;
}
`,
  // non-constant fill
  fillNonConst: `fn fill(dst: Bytes, v: i32, n: i32) -> i32 {
  let mut i = 0;
  while i < n {
    dst.set(i, v as byte);
    i += 1;
  }
  return n;
}
fn main() -> i32 {
  let b = Bytes.new();
  let mut k = 0;
  while k < 32 {
    b.push(0);
    k += 1;
  }
  fill(b, 7, 32);
  return b[5] as i32;
}
`,
  // constant fill (set loop, not push — bulkfill does not cover this)
  fillConst: `fn fill(dst: Bytes, n: i32) -> i32 {
  let mut i = 0;
  while i < n {
    dst.set(i, 3);
    i += 1;
  }
  return n;
}
fn main() -> i32 {
  let b = Bytes.new();
  let mut k = 0;
  while k < 32 {
    b.push(0);
    k += 1;
  }
  fill(b, 32);
  return b[5] as i32;
}
`,
};

for (const [name, src] of Object.entries(shapes)) {
  const checked = check(src);
  if (!checked.ok) {
    console.log(`== ${name}: CHECK FAIL ${checked.diagnostics[0]?.message}`);
    continue;
  }
  const ir = lowerModule(checked);
  eliminateTailRecursion(ir);
  inlineFunctions(ir);
  elideBoundsChecks(ir);
  console.log(`== ${name}:`);
  for (const fn of ir.funcs) {
    const walk = (instrs, indent) => {
      for (const instr of instrs) {
        if (instr.k === "call") console.log(`${indent}call ${instr.func} dst=${instr.dst} args=[${instr.args}]`);
        else if (instr.k === "while") {
          console.log(`${indent}while cond=[${instr.condInstrs.map((c) => `${c.k}:${c.src ?? c.dst ?? c.op}`).join(" ")}]`);
          walk(instr.condInstrs, indent + "  ");
          walk(instr.body, indent + "  ");
        } else if (instr.k === "declareLocal") console.log(`${indent}declare l${instr.local} = ${instr.init}`);
        else if (instr.k === "storeLocal") console.log(`${indent}store l${instr.dst} <- l${instr.src}`);
        else if (instr.k === "const") console.log(`${indent}const l${instr.dst} = ${instr.value}`);
        else if (instr.k === "binop") console.log(`${indent}binop ${instr.op} l${instr.dst} = l${instr.lhs},l${instr.rhs} (${instr.wasm})`);
        else if (instr.k === "loadLocal") console.log(`${indent}load l${instr.dst} <- l${instr.src}`);
        else if (instr.k === "convert") console.log(`${indent}convert l${instr.dst} <- l${instr.src} (${instr.wasm})`);
        else if (instr.k === "return") console.log(`${indent}return l${instr.src}`);
        else console.log(`${indent}${instr.k}`);
        if (instr.k === "if") walk(instr.then, indent + "  "), walk(instr.else, indent + "  ");
        if (instr.k === "blockScope") walk(instr.body, indent + "  ");
      }
    };
    walk(fn.body, "  ");
  }
}
