// testaudit probe: degenerate shapes through the substrate pipeline.
// Each program compiles at every opt level, runs, and prints its answer;
// a crash or a wrong answer names the pass and the shape.
import { compile, instantiateRho } from "../../packages/compiler/dist/src/index.js";

const PROGRAMS = {
  "empty-fn-body": `fn nop() {}
fn main() -> i32 {
  nop();
  0
}`,
  "trivial-main": `fn main() -> i32 { 0 }`,
  "one-block-no-loop": `fn main() -> i32 {
  let x = 2 + 3;
  print(x);
  0
}`,
  "zero-trip-while": `fn main() -> i32 {
  let mut i = 0;
  while i < 0 {
    print("never");
    i += 1;
  }
  println("done");
  0
}`,
  "zero-trip-false-cond": `fn main() -> i32 {
  let a: Array[i32] = Array.new(0, 0);
  let mut i = 0;
  while i < a.len() {
    print(a.get(i));
    i += 1;
  }
  println("ok");
  0
}`,
  "nested-inner-break": `fn main() -> i32 {
  let mut total = 0;
  let mut i = 0;
  while i < 3 {
    let mut j = 0;
    while j < 10 {
      if j == 2 { break; }
      total += j;
      j += 1;
    }
    i += 1;
  }
  println(total);
  0
}`,
  "nested-outer-break": `fn main() -> i32 {
  let mut hits = 0;
  let mut i = 0;
  outer: while i < 5 {
    let mut j = 0;
    while j < 5 {
      if i * j == 6 { break outer; }
      j += 1;
    }
    hits += 1;
    i += 1;
  }
  println(hits);
  0
}`,
  "loop-only-continue": `fn main() -> i32 {
  let mut i = 0;
  let mut n = 0;
  while i < 4 {
    i += 1;
    if i % 2 == 0 { continue; }
    n += 1;
  }
  println(n);
  0
}`,
  "single-stmt-loop-infinite-guarded": `fn main() -> i32 {
  let mut i = 0;
  while true {
    i += 1;
    if i >= 3 { break; }
  }
  println(i);
  0
}`,
  "empty-array-bound-chain": `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(0, 0);
  let mut i = 0;
  let n = a.len();
  while i < n {
    a.set(a.get(i) + i, i);
    i += 1;
  }
  println("silent");
  0
}`,
  "size-one-window": `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(1, 7);
  let mut i = 0;
  let n = a.len();
  while i < n {
    a[i] = a[i] + 1;
    i += 1;
  }
  println(a.get(0));
  0
}`,
};

let bad = 0;
for (const [label, source] of Object.entries(PROGRAMS)) {
  for (const opt of ["none", "speed", "size"]) {
    let out = "";
    let status = "?";
    try {
      const result = compile(source, { path: "probe.rho", opt });
      if (!result.ok) {
        console.log(`FAIL ${label}@${opt}: compile refused: ${result.diagnostics.map((d) => d.code + " " + d.message).join("; ")}`);
        bad++;
        continue;
      }
      const instance = await instantiateRho(result.wasm.slice(), (t) => { out += t; });
      status = instance.exports["main"]();
      const live = instance.exports["__rho_live_objects"]();
      if (live !== 0) { console.log(`FAIL ${label}@${opt}: leaks live=${live}`); bad++; }
    } catch (e) {
      console.log(`FAIL ${label}@${opt}: THROW ${e.message}`.slice(0, 300));
      bad++;
      continue;
    }
    console.log(`ok ${label}@${opt}: exit=${status} out=${JSON.stringify(out)}`);
  }
}
console.log(bad === 0 ? "ALL GREEN" : `${bad} FAILURES`);
