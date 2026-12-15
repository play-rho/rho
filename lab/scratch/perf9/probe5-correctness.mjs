import { compile, instantiateRho } from "/private/tmp/rho-lane-perf9/packages/compiler/dist/src/index.js";

// Each case: a program whose copy/fill loops FIRE (post-elision unchecked)
// and whose expected result is computed by construction. Return value 0 = pass.
const cases = {
  // Overlap smear: dst window ABOVE src window, same object — the scalar's
  // own stores clobber its reads. buf has 0..9; loop: buf[i+2] = buf[i] for
  // i in 0..8 — the smear turns 0..9 into 0,0,0,1,2,3,4,5,6,7.
  overlapSmear: {
    src: `fn main() -> i32 {
  let buf = Bytes.new();
  let mut k = 0;
  while k < 10 {
    buf.push(k as byte);
    k += 1;
  }
  let mut i = 0;
  while i < 8 {
    buf[i + 2] = buf[i];
    i += 1;
  }
  // The ascending scalar twin propagates in place: buf[i + 2] <- buf[i]
  // rewrites the tail into 0,1,0,1,... — the helper's smear branch must
  // reproduce exactly this (memmove would give 0,1,0,1,2,3,4,5,6,7 instead).
  let mut bad = 0;
  let mut j = 0;
  while j < 10 {
    if buf[j] as i32 != j % 2 {
      bad += 1;
    }
    j += 1;
  }
  return bad;
}
`,
  },
  // Overlap memmove direction: dst BELOW src — buf[i] = buf[i + 2]: every
  // read sees the original; 0..9 becomes 2,3,4,5,6,7,8,9,8,9.
  overlapMemmove: {
    src: `fn main() -> i32 {
  let buf = Bytes.new();
  let mut k = 0;
  while k < 10 {
    buf.push(k as byte);
    k += 1;
  }
  let mut i = 0;
  while i < 8 {
    buf[i] = buf[i + 2];
    i += 1;
  }
  let mut bad = 0;
  let mut j = 0;
  while j < 10 {
    let want: i32 = if j < 8 { j + 2 } else { j };
    if buf[j] as i32 != want {
      bad += 1;
    }
    j += 1;
  }
  return bad;
}
`,
  },
  // Identical offsets: a self-copy window writes each byte onto itself.
  selfSame: {
    src: `fn main() -> i32 {
  let buf = Bytes.new();
  let mut k = 0;
  while k < 16 {
    buf.push((k * 3) as byte);
    k += 1;
  }
  let mut i = 2;
  while i < 12 {
    buf[i] = buf[i];
    i += 1;
  }
  let mut bad = 0;
  let mut j = 0;
  while j < 16 {
    if buf[j] as i32 != (j * 3) % 256 {
      bad += 1;
    }
    j += 1;
  }
  return bad;
}
`,
  },
  // Random-ish cross-object copy with offsets both sides: LCG bytes copied
  // into b[5..45) from a[3..43). The FIRING spelling writes b; a refused
  // twin spelling (`| 0` index — the opt/for-range-recognized refusal) writes
  // an expected buffer through the scalar loop; the two must agree bytewise.
  crossOffsets: {
    src: `fn main() -> i32 {
  let a = Bytes.new();
  let b = Bytes.new();
  let expected = Bytes.new();
  let mut s: i32 = 123456789;
  let mut k = 0;
  while k < 64 {
    s = s * 1664525 + 1013904223;
    a.push((s >> 16 & 255) as byte);
    b.push(255);
    expected.push(255);
    k += 1;
  }
  let mut i = 0;
  while i < 40 {
    b[i + 5] = a[i + 3];
    i += 1;
  }
  let mut i2 = 0;
  while i2 < 40 {
    expected[(i2 + 5) | 0] = a[(i2 + 3) | 0];
    i2 += 1;
  }
  let mut bad = 0;
  let mut j = 0;
  while j < 64 {
    if b[j] as i32 != expected[j] as i32 {
      bad += 1;
    }
    j += 1;
  }
  return bad;
}
`,
  },
  // Fill with non-constant value over Array[byte], value computed before the
  // loop; verify every slot.
  fillArrayByte: {
    src: `fn main() -> i32 {
  let a: Array[byte] = Array.new();
  let mut k = 0;
  while k < 32 {
    a.push(0);
    k += 1;
  }
  let v: i32 = 200;
  let mut i = 0;
  while i < 32 {
    a.set(i, v as byte);
    i += 1;
  }
  let mut bad = 0;
  let mut j = 0;
  while j < 32 {
    if a.get(j) as i32 != 200 {
      bad += 1;
    }
    j += 1;
  }
  return bad;
}
`,
  },
  // Zero-iteration copy and fill (bound 0) — must not trap, must not move.
  zeroIter: {
    src: `fn main() -> i32 {
  let a = Bytes.new();
  let b = Bytes.new();
  a.push(7);
  b.push(9);
  let mut i = 0;
  while i < 0 {
    b[i] = a[i];
    i += 1;
  }
  let mut j = 0;
  while j < 0 {
    a[j] = 1;
    j += 1;
  }
  return a[0] * 10 + b[0];
}
`,
    want: 79,
  },
  // Low-byte law: the fill value's high bits must be truncated (store8 law).
  fillLowBits: {
    src: `fn main() -> i32 {
  let b = Bytes.new();
  let mut k = 0;
  while k < 8 {
    b.push(0);
    k += 1;
  }
  let v: i32 = 511;
  let mut i = 0;
  while i < 8 {
    b[i] = v;
    i += 1;
  }
  return b[0] as i32;
}
`,
    want: 255,
  },
};

let failed = 0;
for (const [name, { src, want }] of Object.entries(cases)) {
  const r = compile(src);
  if (!r.ok) {
    console.log(`FAIL ${name}: compile: ${r.diagnostics[0]?.message}`);
    failed++;
    continue;
  }
  const calls = [];
  const walk = (instrs) => {
    for (const i of instrs) {
      if (i.k === "call") calls.push(i.func);
      if (i.k === "if") walk(i.then), walk(i.else);
      if (i.k === "while") walk(i.condInstrs), walk(i.body);
      if (i.k === "blockScope") walk(i.body);
    }
  };
  for (const fn of r.ir.funcs) walk(fn.body);
  const fired = calls.filter((c) => c === "__rho_bytes_copy" || c === "__rho_bytes_fill");
  const instance = await instantiateRho(r.wasm.slice(), () => {});
  let ret;
  try {
    ret = instance.exports.main();
  } catch (e) {
    console.log(`FAIL ${name}: TRAP ${e.message}`);
    failed++;
    continue;
  }
  const live = instance.exports.__rho_live_objects();
  const expect = want ?? 0;
  const ok = ret === expect && live === 0;
  if (!ok) failed++;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}: ret=${ret} want=${expect} live=${live} fired=[${fired.join(",")}]`);
}
console.log(failed === 0 ? "ALL CORRECTNESS PROBES GREEN" : `${failed} FAILURES`);
