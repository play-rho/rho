// Probe OTHER recursive paths for the same depth crash (task item 5):
// 1. a tail-recursive fn containing a deep match (tailrec's transformList /
//    listTerminates / paramCapturedByClosure recurse per if nesting level)
// 2. a deep else-if chain (lowerIf recurses per else link)
// 3. a deeply nested variant pattern (parser/emitPatternTests recursion)
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";

async function attempt(label, src, run) {
  const t0 = Date.now();
  try {
    const c = compile(src);
    if (!c.ok) {
      console.log(`${label}: COMPILE-REJECT ${c.diagnostics[0]?.message?.slice(0, 80)}`);
      return;
    }
    if (run) {
      const inst = await instantiateRho(c.wasm.slice(), () => {});
      console.log(`${label}: OK in ${Date.now() - t0}ms main()=${inst.exports.main()}`);
    } else {
      console.log(`${label}: OK in ${Date.now() - t0}ms (compile only)`);
    }
  } catch (e) {
    console.log(`${label}: CRASH ${e.constructor.name}: ${String(e.message).slice(0, 60)} after ${Date.now() - t0}ms`);
  }
}

// 1. tail-recursive fn with a deep literal match (2000 arms, tail call in wildcard)
{
  const n = 2000;
  let src = "fn deep(n: i32, acc: i32) -> i32 {\n  match n {\n";
  for (let k = 0; k < n; k++) src += `    ${k} => deep(n - 1, acc + 1),\n`;
  src += "    _ => acc,\n  }\n}\nfn main() -> i32 { deep(0, 0) }\n";
  await attempt("tco+deep-match-2000", src, true);
}

// 2. deep else-if chain (2000 links)
{
  const n = 2000;
  let src = "fn main() -> i32 {\n  let x = 5;\n";
  src += "  if x == 0 { return 1; }\n";
  for (let k = 1; k < n; k++) src += `  else if x == ${k} { return ${k}; }\n`;
  src += "  else { return -1; }\n}\n";
  await attempt("else-if-chain-2000", src, true);
}

// 3. deeply nested variant pattern (500 levels)
{
  const depth = 500;
  let types = "";
  for (let k = 0; k < depth; k++) types += `enum L${k} { V(L${k + 1}), N }\n`;
  types += `enum L${depth} { V(i32), N }\n`;
  let value = "5";
  let pattern = `L${depth}::V(x)`;
  for (let k = depth; k >= 0; k--) {
    value = `L${k}::V(${value})`;
  }
  for (let k = depth - 1; k >= 0; k--) {
    pattern = `L${k}::V(${pattern})`;
  }
  const src = `${types}fn main() -> i32 {\n  let v = ${value};\n  match v {\n    ${pattern} => x,\n    _ => -1,\n  }\n}\n`;
  await attempt("nested-pattern-500", src, true);
}

// 4. tail-recursive fn with a 5000-arm literal match (tailrec walk depth)
{
  const n = 5000;
  let src = "fn deep(n: i32, acc: i32) -> i32 {\n  match n {\n";
  for (let k = 0; k < n; k++) src += `    ${k} => deep(n - 1, acc + 1),\n`;
  src += "    _ => acc,\n  }\n}\nfn main() -> i32 { deep(0, 0) }\n";
  await attempt("tco+deep-match-5000", src, true);
}
