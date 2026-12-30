// The shape sources the compile-time probes share (memfoot-shapes.mjs runs
// them bare; memfoot-ct-probe.mjs heap-samples the same spells). SOURCES(n)
// answers the five shapes at one arm/statement count.
export function SOURCES(n) {
  const arms = (kind) => {
    let body = "";
    for (let k = 0; k < n; k++) {
      const readsCounter = k % 100 === 0;
      const pattern = kind === "i32" ? String(k) : JSON.stringify(String(k));
      const value = readsCounter && kind === "i32" ? "i" : k;
      body += `      ${pattern} => { let v${k} = ${value}; sink += v${k}; },\n`;
    }
    return body;
  };
  return {
    "while-i32": `fn main() -> i32 {
  let mut sink = 0;
  let x = 5;
  let mut i = 0;
  let len = 10;
  while i < len {
    match x {
${arms("i32")}      _ => { sink += 0; },
    }
    i += 1;
  }
  sink
}
`,
    "while-str": `fn main() -> i32 {
  let mut sink = 0;
  let nm = "item-3";
  let mut i = 0;
  let len = 10;
  while i < len {
    match nm {
${arms("str")}      _ => { sink += 0; },
    }
    i += 1;
  }
  sink
}
`,
    "for-i32": `fn main() -> i32 {
  let mut sink = 0;
  for i in 0..10 {
    match i {
${arms("i32")}      _ => { sink += 0; },
    }
  }
  sink
}
`,
    "for-str": `fn main() -> i32 {
  let mut sink = 0;
  for i in 0..10 {
    let name = "item-" + intToString(i);
    match name {
${arms("str")}      _ => { sink += 0; },
    }
  }
  sink
}
fn intToString(v: i32) -> string { "\${v}" }
`,
    seq: (() => {
      let body = "";
      for (let k = 0; k < n; k++) body += `  let v${k} = ${k};
  sink += v${k};
`;
      return `fn main() -> i32 {
  let mut sink = 0;
${body}  sink
}
`;
    })(),
  };
}
