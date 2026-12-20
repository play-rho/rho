/**
 * Parse a synthetic ~1 MiB JSON document and walk the parsed tree to a
 * checksum — the JavaScript reference implementation.
 *
 * The generator mirrors `json.rho` draw for draw (same LCG, same derived
 * strings, same whitespace), so both sides parse byte-identical documents:
 * a root array of nested objects ("m0".."m5" keys — distinct per object,
 * because a duplicate key collapses to one member under std/json's dedup
 * law), arrays, integers, floats, ASCII strings, booleans and null, with
 * whitespace sprinkled after separators. The float spellings denote exactly
 * representable dyadic values (k/2^d as "q.fff", "MMMe-d", or "n.0"), and
 * the expected f64 comes from an exact power-of-two multiply, so neither
 * side trusts the other's decimal converter — the parse must land on the
 * same correctly-rounded double on both sides or the checksums diverge.
 *
 * The parser here is a straightforward recursive descent over the same
 * bytes (the rho side parses through std/json); each run then walks its
 * tree with an explicit stack and holds the total against the generator's
 * own tally, the way the rho side's assert does. Thrown errors enforce it
 * inside the timed unit, exactly like the rho traps.
 *
 * Checksum: the walk total, an exact integer. rho accumulates one wrapping
 * i64; JavaScript keeps the float bit patterns in two exact 32-bit halves
 * (everything else is a small exact number), reassembles the 64-bit sum as
 * a BigInt — the same modular value.
 */

const DV = new DataView(new ArrayBuffer(8));
const TWO_32 = 4294967296;

// One byte, growing the buffer when the document overshoots the target
// (rho's Bytes grows on push; a fixed Uint8Array would drop the tail).
function put(g, byte) {
  if (g.docLen >= g.doc.length) {
    const bigger = new Uint8Array(g.doc.length * 2 + 1024);
    bigger.set(g.doc);
    g.doc = bigger;
  }
  g.doc[g.docLen] = byte;
  g.docLen += 1;
}

function writeAscii(g, s) {
  for (let i = 0; i < s.length; i++) {
    put(g, s.charCodeAt(i));
  }
}

function nextU(g) {
  g.state = (Math.imul(g.state, 1664525) + 1013904223) | 0;
  return (g.state >> 8) & 16777215;
}

function emitWs(g) {
  const w = nextU(g);
  if (w % 4 === 0) {
    if (w % 8 === 0) {
      put(g, 32);
    } else {
      put(g, 10);
    }
  }
}

function emitInt(g) {
  const n = (nextU(g) % 16777216) - 8388608;
  writeAscii(g, String(n));
  g.exp.intSum += n;
  g.exp.count += 1;
}

function emitFloat(g) {
  const k = (nextU(g) % 8191) + 1;
  const d = (nextU(g) % 3) + 1;
  const q = k >> d;
  const r = k & ((1 << d) - 1);
  const p10 = d === 1 ? 10 : (d === 2 ? 100 : 1000);
  const fs = (r * p10) >> d;
  const style = nextU(g) % 3;
  const neg = nextU(g) % 2 === 0;
  if (neg) {
    put(g, 45);
  }
  if (style === 0) {
    writeAscii(g, `${q}.${fs}`);
  } else if (style === 1) {
    writeAscii(g, `${q * p10 + fs}e-${d}`);
  } else {
    writeAscii(g, `${k}.0`);
  }
  const scale = d === 1 ? 0.5 : (d === 2 ? 0.25 : 0.125);
  let v = style === 2 ? k : k * scale;
  if (neg) {
    v = 0.0 - v;
  }
  DV.setFloat64(0, v, true);
  g.exp.floatLo += DV.getUint32(0, true);
  g.exp.floatHi += DV.getUint32(4, true);
  if (g.exp.floatLo >= TWO_32) {
    g.exp.floatLo -= TWO_32;
    g.exp.floatHi += 1;
  }
  if (g.exp.floatHi >= TWO_32) {
    g.exp.floatHi -= TWO_32;
  }
  g.exp.count += 1;
}

function emitString(g) {
  const len = nextU(g) % 17;
  put(g, 34);
  for (let i = 0; i < len; i++) {
    const code = 35 + (nextU(g) % 91);
    put(g, code >= 92 ? code + 1 : code);
  }
  put(g, 34);
  g.exp.strLenSum += len;
  g.exp.count += 1;
}

// The member's key spells its position: "m0".."m5" — distinct per object
// (a duplicate key collapses to one member under std/json's dedup law,
// which would make the parsed tree smaller than the tally).
function emitKey(g, idx) {
  writeAscii(g, `"m${idx}"`);
  g.exp.keyLenSum += 2;
}

function emitScalar(g) {
  const roll = nextU(g) % 16;
  if (roll <= 6) {
    emitInt(g);
  } else if (roll <= 9) {
    emitFloat(g);
  } else if (roll <= 12) {
    emitString(g);
  } else if (roll === 13) {
    const b = nextU(g) % 2 === 0;
    writeAscii(g, b ? "true" : "false");
    if (b) {
      g.exp.boolSum += 1;
    }
    g.exp.count += 1;
  } else if (roll === 14) {
    writeAscii(g, "null");
    g.exp.count += 1;
  } else {
    emitInt(g);
  }
}

function emitValue(g, depth) {
  const roll = nextU(g) % 10;
  if (depth < 12 && roll <= 2) {
    emitObject(g, depth + 1);
  } else if (depth < 12 && roll <= 5) {
    emitArray(g, depth + 1);
  } else {
    emitScalar(g);
  }
}

function emitArray(g, depth) {
  put(g, 91);
  const n = (nextU(g) % 6) + 1;
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      put(g, 44);
      emitWs(g);
    }
    emitValue(g, depth);
  }
  put(g, 93);
  g.exp.count += 1;
}

function emitObject(g, depth) {
  put(g, 123);
  const n = (nextU(g) % 6) + 1;
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      put(g, 44);
      emitWs(g);
    }
    emitKey(g, i);
    put(g, 58);
    emitWs(g);
    emitValue(g, depth);
  }
  put(g, 125);
  g.exp.count += 1;
}

// ------------------------------------------------------------- parsing --

function skipWs(b, pos) {
  while (pos < b.length) {
    const c = b[pos];
    if (c === 0x20 || c === 0x0a || c === 0x09 || c === 0x0d) {
      pos += 1;
    } else {
      break;
    }
  }
  return pos;
}

// Values: integers as { t: 0, v }, floats as { t: 1, v }, objects as
// { t: 2, members } (members an array of [keyLen, value] pairs), arrays as
// plain arrays, strings as byte lengths, booleans and null as themselves.
function parseValue(b, pos) {
  const c = b[pos];
  if (c === 0x7b) {
    pos = skipWs(b, pos + 1);
    const members = [];
    if (b[pos] === 0x7d) {
      return [{ t: 2, members }, pos + 1];
    }
    for (;;) {
      pos = skipWs(b, pos);
      if (b[pos] !== 0x22) {
        throw new Error(`json twin: expected a key at ${pos}`);
      }
      pos += 1;
      const keyStart = pos;
      while (b[pos] !== 0x22) {
        pos += 1;
      }
      const keyLen = pos - keyStart;
      pos += 1;
      pos = skipWs(b, pos);
      if (b[pos] !== 0x3a) {
        throw new Error(`json twin: expected ':' at ${pos}`);
      }
      pos = skipWs(b, pos + 1);
      let v;
      [v, pos] = parseValue(b, pos);
      members.push([keyLen, v]);
      pos = skipWs(b, pos);
      if (b[pos] === 0x2c) {
        pos += 1;
        continue;
      }
      if (b[pos] === 0x7d) {
        return [{ t: 2, members }, pos + 1];
      }
      throw new Error(`json twin: expected ',' or '}' at ${pos}`);
    }
  }
  if (c === 0x5b) {
    pos = skipWs(b, pos + 1);
    const items = [];
    if (b[pos] === 0x5d) {
      return [items, pos + 1];
    }
    for (;;) {
      pos = skipWs(b, pos);
      let v;
      [v, pos] = parseValue(b, pos);
      items.push(v);
      pos = skipWs(b, pos);
      if (b[pos] === 0x2c) {
        pos += 1;
        continue;
      }
      if (b[pos] === 0x5d) {
        return [items, pos + 1];
      }
      throw new Error(`json twin: expected ',' or ']' at ${pos}`);
    }
  }
  if (c === 0x22) {
    pos += 1;
    const start = pos;
    while (b[pos] !== 0x22) {
      pos += 1;
    }
    return [pos - start, pos + 1];
  }
  if (c === 0x74) {
    return [true, pos + 4];
  }
  if (c === 0x66) {
    return [false, pos + 5];
  }
  if (c === 0x6e) {
    return [null, pos + 4];
  }
  // A number: scan [-]digits[.digits][eE[+-]digits], convert with Number.
  const start = pos;
  pos += 1;
  for (;;) {
    const c2 = b[pos];
    if ((c2 >= 0x30 && c2 <= 0x39) || c2 === 0x2b || c2 === 0x2d || c2 === 0x2e || c2 === 0x45 || c2 === 0x65) {
      pos += 1;
    } else {
      break;
    }
  }
  let text = "";
  for (let i = start; i < pos; i++) {
    text += String.fromCharCode(b[i]);
  }
  const x = Number(text);
  if (Number.isNaN(x)) {
    throw new Error(`json twin: not a number at ${start}: '${text}'`);
  }
  if (text.indexOf(".") >= 0 || text.indexOf("e") >= 0 || text.indexOf("E") >= 0) {
    return [{ t: 1, v: x }, pos];
  }
  return [{ t: 0, v: x }, pos];
}

function parseDoc(b) {
  const [v, pos] = parseValue(b, 0);
  const end = skipWs(b, pos);
  if (end !== b.length) {
    throw new Error(`json twin: trailing bytes after the document at ${end}`);
  }
  return v;
}

// ------------------------------------------------------------- walking --

function walkSum(root) {
  const work = [root];
  let intW = 0;
  let floatLo = 0;
  let floatHi = 0;
  let strLenW = 0;
  let keyLenW = 0;
  let countW = 0;
  let boolW = 0;
  while (work.length > 0) {
    const t = work.pop();
    if (t === null || typeof t === "boolean") {
      countW += 1;
      if (t === true) {
        boolW += 1;
      }
      continue;
    }
    if (typeof t === "number") {
      // A string: the parser stores its byte length.
      countW += 1;
      strLenW += t;
      continue;
    }
    if (Array.isArray(t)) {
      countW += 1;
      for (const item of t) {
        work.push(item);
      }
      continue;
    }
    countW += 1;
    if (t.t === 0) {
      intW += t.v;
    } else if (t.t === 1) {
      DV.setFloat64(0, t.v, true);
      floatLo += DV.getUint32(0, true);
      floatHi += DV.getUint32(4, true);
      if (floatLo >= TWO_32) {
        floatLo -= TWO_32;
        floatHi += 1;
      }
      if (floatHi >= TWO_32) {
        floatHi -= TWO_32;
      }
    } else {
      // An object: every member's key bytes and its value.
      for (const [keyLen, v] of t.members) {
        keyLenW += keyLen;
        work.push(v);
      }
    }
  }
  return { intW, floatLo, floatHi, strLenW, keyLenW, countW, boolW };
}

// ------------------------------------------------------------- kernel --

function foldComponents(r) {
  // The rho side sums one wrapping i64 in walk order; modular addition
  // commutes, so the components fold into the same 64-bit value. `rest`
  // (and the walk's int sum) can be negative: floor-division keeps the
  // decomposition exact with a non-negative remainder, where the `%`
  // operator's sign would lose a carry.
  let lo = r.floatLo;
  let hi = r.floatHi;
  const rest = r.intW + r.strLenW + r.keyLenW + r.countW + r.boolW;
  const restHi = Math.floor(rest / TWO_32);
  const restLo = rest - restHi * TWO_32;
  lo += restLo;
  hi += restHi;
  if (lo >= TWO_32) {
    lo -= TWO_32;
    hi += 1;
  }
  hi = ((hi % TWO_32) + TWO_32) % TWO_32;
  return BigInt(hi) * BigInt(TWO_32) + BigInt(lo);
}

export function checksum(bytesTarget) {
  const g = {
    state: 424242421 | 0,
    doc: new Uint8Array(bytesTarget + 4096),
    docLen: 0,
    exp: { intSum: 0, floatLo: 0, floatHi: 0, strLenSum: 0, keyLenSum: 0, count: 0, boolSum: 0 },
    target: bytesTarget,
  };
  emitValueRoot(g);
  // The root array is a value too — the walk counts it.
  g.exp.count += 1;
  const root = parseDoc(g.doc.subarray(0, g.docLen));
  const w = walkSum(root);
  const expected = foldComponents({
    floatLo: g.exp.floatLo,
    floatHi: g.exp.floatHi,
    intW: g.exp.intSum,
    strLenW: g.exp.strLenSum,
    keyLenW: g.exp.keyLenSum,
    countW: g.exp.count,
    boolW: g.exp.boolSum,
  });
  const walked = foldComponents(w);
  if (walked !== expected) {
    throw new Error(`json twin: the walked checksum disagrees with the generator's tally (${walked} vs ${expected})`);
  }
  return walked;
}

function emitValueRoot(g) {
  put(g, 91);
  let first = true;
  while (g.docLen < g.target) {
    if (!first) {
      put(g, 44);
      emitWs(g);
    }
    first = false;
    emitValue(g, 1);
  }
  put(g, 93);
}

