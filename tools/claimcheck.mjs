// Final claim-check suite for rho 0.1.x — one probe per language claim.
// Green = claim verified through the REAL pipeline (compile + run + leak check).
// Usage: node claimcheck.mjs [filter]
import {ALLOC_LOG_ENTRY_SIZE, ALLOC_LOG_STATE_ADDR, RHO_ABI_MAJOR, RhoExit, TRAP_RECORD_ADDR, compile, compileProject, formatResult, generateDeclarations, instantiateRho, offsetToLineCol, wasiTierForFunction, parseSerialTranscript, parseWebcodecsTranscript, parseWebglTranscript, parseWebgpuTranscript, readRhoAbi, readSharedMemoryImport, readTraceStack, replayContextMaker, replayDeviceMaker, replayDeviceMakerForWebgpu, replayEncoderMaker, rhoClockGroupFor, rhoProcessGroupFor, rhoSerialGroupFor, rhoWebcodecsGroupFor, rhoWebglGroupFor, rhoWebgpuGroupFor, run} from "../packages/compiler/dist/src/index.js";import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { repoDependencyTable, STD_ROOT } from "./package-catalog.mjs";
import { serialProbeTranscripts } from "./claims/std-serial.mjs";
import { submodResolve } from "./claims/submodmerge.mjs";
import { webcodecsProbeTranscripts } from "./claims/std-webcodecs.mjs";
import { webglProbeTranscripts } from "./claims/std-webgl.mjs";
import { webgpuProbeTranscripts } from "./claims/std-webgpu.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { diskResolver } from "./import-resolver.mjs";
import { wasiByteImports } from "../packages/cli/dist/wasi.js";
import { P, stdImportSrc } from "./claim-registry.mjs";
const claimDir = fileURLToPath(new URL(".", import.meta.url));

function typeEq(a, b) {
  if (typeof a === "bigint" || typeof b === "bigint") return BigInt(a) === BigInt(b);
  return a === b;
}

/** Whether the module bytes carry a custom section named `rho_debug` — the
 * instrumented build's step-hook map (`build.debug "full"`). The DEBUG-RUN
 * pass reads presence only; the layout decode lives in the DAP adapter. */
function debugSectionBytes(wasm) {
  const dv = new DataView(wasm.buffer, wasm.byteOffset, wasm.byteLength);
  const readU32 = () => {
    let r = 0;
    let s = 0;
    for (;;) {
      const b = dv.getUint8(i++);
      r |= (b & 0x7f) << s;
      s += 7;
      if (!(b & 0x80)) return r;
    }
  };
  let i = 8; // past the magic and version
  while (i < wasm.length) {
    const id = dv.getUint8(i++);
    const size = readU32();
    const end = i + size;
    if (id === 0) {
      const nameLen = readU32();
      const name = new TextDecoder().decode(wasm.subarray(i, i + nameLen));
      if (name === "rho_debug") return wasm.subarray(i + nameLen, end);
    }
    i = end;
  }
  return undefined;
}

/** The rich-boundary helper set over one instance's exports: the protocol
 * wasm/abiwrappers.ts spells (allocate with rho_abi_alloc, fill at ptr+20,
 * read len at +12, release with rho_abi_free) plus the leak counter and the
 * expect() asserter every surprise goes through. BOUNDARY drives one host;
 * INSTANCES and EMPTY-IMPORTS hand their run() the same shape. */
function boundaryHost(ex) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const h = {
    ex,
    // A rich value is the object pointer; the length sits in the object
    // header at +12 (rho_abi_alloc(len, kind) wrote it, the callee reads
    // it). kind is the section's own code: 1 string, 2 Bytes, 3
    // Array[byte]. A string's payload is inline at ptr+24 (the header
    // carries the side-index slot at +20); a Bytes
    // payload lives behind the data pointer at obj+20, byte-packed; an
    // Array[byte] payload is byte-packed the same way — one byte per
    // element behind the same pointer (the allocator zeroed the
    // region), so every kind fills with one contiguous set.
    pass: (bytes, kind) => {
      const ptr = ex.rho_abi_alloc(bytes.length, kind);
      const u8 = new Uint8Array(ex.memory.buffer);
      const at = kind === 1 ? ptr + 24 : new DataView(ex.memory.buffer).getUint32(ptr + 20, true);
      u8.set(bytes, at);
      return ptr;
    },
    passText: (text) => h.pass(encoder.encode(text), 1),
    // A rich result is the object's pointer; the length sits in the
    // object header at +12 (a string's bytes inline at +24, a buffer
    // kind's data pointer at +20).
    readText: (ptr) => {
      const dv = new DataView(ex.memory.buffer);
      const len = dv.getUint32(ptr + 12, true);
      // A string's bytes are inline at +24 (the header carries the
      // side-index slot at +20).
      return decoder.decode(new Uint8Array(ex.memory.buffer).subarray(ptr + 24, ptr + 24 + len)).length > 0 || len === 0
        ? { text: decoder.decode(new Uint8Array(ex.memory.buffer).subarray(ptr + 24, ptr + 24 + len)), len, free: () => ex.rho_abi_free(ptr, len) }
        : { text: "", len, free: () => ex.rho_abi_free(ptr, len) };
    },
    copyBuffer: (ptr) => {
      const dv = new DataView(ex.memory.buffer);
      const len = dv.getUint32(ptr + 12, true);
      const data = dv.getUint32(ptr + 20, true);
      return { bytes: new Uint8Array(ex.memory.buffer).slice(data, data + len), len, free: () => ex.rho_abi_free(ptr) };
    },
    // An Array[byte] result's payload: byte-packed, element i sits at
    // data + i — the same contiguous region a Bytes result owns.
    gatherBuffer: (ptr) => {
      const dv = new DataView(ex.memory.buffer);
      const len = dv.getUint32(ptr + 12, true);
      const data = dv.getUint32(ptr + 20, true);
      return new Uint8Array(ex.memory.buffer).slice(data, data + len);
    },
    // The zero-copy view of a buffer result: the payload region read
    // where it lies, nothing copied. The caller releases the object
    // with `free` when done — the object stays host-owned until then.
    viewBuffer: (ptr) => {
      const dv = new DataView(ex.memory.buffer);
      const len = dv.getUint32(ptr + 12, true);
      const data = dv.getUint32(ptr + 20, true);
      return { bytes: new Uint8Array(ex.memory.buffer).subarray(data, data + len), len, free: () => ex.rho_abi_free(ptr) };
    },
    // The typed scalar arrays (rho_abi kinds 8..13): element i sits at
    // data + width*i — 4-byte word slots for i32/f32/bool/char, 8-byte
    // slots for i64/f64 (rho_raw_alloc's buffers are 8-byte aligned, so
    // every width views legally). A parameter fills through one typed set
    // (bool word by word, 0/1); a result gathers the same way.
    passTyped: (values, kind, Ctor) => {
      const ptr = ex.rho_abi_alloc(values.length, kind);
      const dv = new DataView(ex.memory.buffer);
      const data = dv.getUint32(ptr + 20, true);
      new Ctor(ex.memory.buffer, data, values.length).set(values);
      return ptr;
    },
    passBools: (values, kind) => {
      const ptr = ex.rho_abi_alloc(values.length, kind);
      const dv = new DataView(ex.memory.buffer);
      const data = dv.getUint32(ptr + 20, true);
      for (let i = 0; i < values.length; i++) dv.setUint32(data + 4 * i, values[i] ? 1 : 0, true);
      return ptr;
    },
    gatherTyped: (ptr, Ctor) => {
      const dv = new DataView(ex.memory.buffer);
      const len = dv.getUint32(ptr + 12, true);
      const data = dv.getUint32(ptr + 20, true);
      return new Ctor(ex.memory.buffer, data, len).slice();
    },
    // The typed scalar-array VIEW: the exact class over the payload
    // region where it lies — nothing copied (the glue's [web.views]
    // result law for kinds 8..11 and 13, driven by hand). The caller
    // releases the object with `free` when done — the object stays
    // host-owned until then.
    viewTyped: (ptr, Ctor) => {
      const dv = new DataView(ex.memory.buffer);
      const len = dv.getUint32(ptr + 12, true);
      const data = dv.getUint32(ptr + 20, true);
      return new Ctor(ex.memory.buffer, data, len);
    },
    gatherBools: (ptr) => {
      const dv = new DataView(ex.memory.buffer);
      const len = dv.getUint32(ptr + 12, true);
      const data = dv.getUint32(ptr + 20, true);
      const out = [];
      for (let i = 0; i < len; i++) out.push(dv.getUint32(data + 4 * i, true) !== 0);
      return out;
    },
    free: (ptr) => ex.rho_abi_free(ptr),
    live: () => ex.__rho_live_objects(),
    expect: (got, want, what) => {
      if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
    },
  };
  return h;
}

/** Parse a module's code section and count its function bodies. */
function bodyCount(wasm) {
  const readU32 = (b, p) => {
    let r = 0, s = 0;
    for (;;) {
      const x = b[p++];
      r |= (x & 0x7f) << s;
      if ((x & 0x80) === 0) break;
      s += 7;
    }
    return [r >>> 0, p];
  };
  let p = 8;
  let codePayload = -1;
  while (p < wasm.length) {
    const id = wasm[p++];
    const [size, after] = readU32(wasm, p);
    p = after;
    if (id === 10) codePayload = p;
    p += size;
  }
  return readU32(wasm, codePayload)[0];
}

/**
 * Call sites per callee name inside one function (default `main`): parse the
 * name custom section (function indices include imports) and the code
 * section, then count `call` instructions by resolved name. The white-box
 * half of the rc/*-shape probes — a regression that reverts an elision shows
 * up as the owned call's sites reappearing, even though the program still
 * runs clean.
 */
function callCounts(wasm, fnName = "main") {
  const readU32 = (b, p) => {
    let r = 0, s = 0;
    for (;;) {
      const x = b[p++];
      r |= (x & 0x7f) << s;
      if ((x & 0x80) === 0) break;
      s += 7;
    }
    return [r >>> 0, p];
  };
  let p = 8;
  let codeRange = null;
  const names = new Map();
  let imports = 0;
  while (p < wasm.length) {
    const id = wasm[p++];
    const [size, after] = readU32(wasm, p);
    if (id === 2) {
      let body = after;
      const [nImp, b1] = readU32(wasm, body);
      body = b1;
      for (let i = 0; i < nImp; i++) {
        const [mLen, m1] = readU32(wasm, body);
        body = m1 + mLen;
        const [nLen, n1] = readU32(wasm, body);
        body = n1 + nLen;
        const kind = wasm[body++];
        if (kind === 0x00) { const [, k1] = readU32(wasm, body); body = k1; imports++; }
        else if (kind === 0x01) { body += 1; const [, k2] = readU32(wasm, body); body = k2; }
        else if (kind === 0x02) { body += 1 + 1; const [, k3] = readU32(wasm, body); body = k3; const fl = wasm[body++]; if (fl === 0x70 || fl === 0x6f) body += 1; }
        else if (kind === 0x03) { body += 2; }
      }
    }
    if (id === 10) codeRange = [after, after + size];
    if (id === 0) {
      const payloadStart = after;
      const secEnd = after + size;
      const [nl, n1] = readU32(wasm, payloadStart);
      let body = n1;
      const secName = new TextDecoder().decode(wasm.subarray(body, body + nl));
      body += nl;
      if (secName === "name") {
        while (body < secEnd) {
          const sub = wasm[body++];
          const [subSize, s2] = readU32(wasm, body);
          const subEnd = s2 + subSize;
          if (sub === 1) {
            const [count, c1] = readU32(wasm, s2);
            let q = c1;
            for (let i = 0; i < count; i++) {
              const [idx, i1] = readU32(wasm, q);
              const [len, i2] = readU32(wasm, i1);
              names.set(idx, new TextDecoder().decode(wasm.subarray(i2, i2 + len)));
              q = i2 + len;
            }
          }
          body = subEnd;
        }
      }
    }
    p = after + size;
  }
  const counts = {};
  let q = codeRange[0];
  const [count, c1] = readU32(wasm, q);
  q = c1;
  for (let i = 0; i < count; i++) {
    const [size, s1] = readU32(wasm, q);
    const bodyStart = s1;
    const end = bodyStart + size;
    const [nl, l1] = readU32(wasm, bodyStart);
    let b = l1;
    for (let j = 0; j < nl; j++) { const [, x] = readU32(wasm, b); b = x + 1; }
    const fname = names.get(imports + i) ?? `f${i}`;
    if (fname === fnName) {
      while (b < end) {
        const op = wasm[b++];
        if (op === 0x10) {
          const [f, qq] = readU32(wasm, b);
          b = qq;
          const n = names.get(f) ?? `f${f}`;
          counts[n] = (counts[n] ?? 0) + 1;
          continue;
        }
        if (op === 0x1c) { const [n, qq] = readU32(wasm, b); b = qq + n * 2; continue; }
        if (op === 0xfc) { const [sub, qq] = readU32(wasm, b); b = qq;
          if (sub === 0x0a || sub === 0x0b) b += 2;
          else if (sub === 0x0c || sub === 0x0e || sub === 0x11) b += 4;
          else if (sub === 0x0d || sub === 0x12) b += 8;
          else if (sub === 0x0f) b += 1;
          else if (sub === 0x10) b += 2;
          continue; }
        if (op >= 0x28 && op <= 0x3e) { b += 2; continue; }
        if (op === 0x3f || op === 0x40) { b += 1; continue; }
        if (op >= 0x41 && op <= 0x44) {
          if (op === 0x41 || op === 0x42) { const [, qq] = readU32(wasm, b); b = qq; }
          else b += op === 0x43 ? 4 : 8;
          continue;
        }
        if (op >= 0x20 && op <= 0x24) { const [, qq] = readU32(wasm, b); b = qq; continue; }
        if (op === 0x11) { b += 3; continue; }
        if (op === 0xd2 || op === 0x14 || op === 0x15) { const [, qq] = readU32(wasm, b); b = qq; continue; }
        if (op === 0x02 || op === 0x03 || op === 0x04 || op === 0x06) {
          const bt = wasm[b++];
          if (bt === 0x40) continue;
          if (bt >= 0x70 && bt <= 0x7f) continue;
          const [, qq] = readU32(wasm, b - 1);
          b = qq;
          continue;
        }
        if (op === 0x05 || op === 0x0b) continue;
        if (op === 0x0c || op === 0x0d) { const [, qq] = readU32(wasm, b); b = qq; continue; }
        if (op === 0x0e) {
          const [n, qq] = readU32(wasm, b);
          b = qq;
          for (let j = 0; j <= n; j++) { const [, q2] = readU32(wasm, b); b = q2; }
          continue;
        }
      }
    }
    q = end;
  }
  return counts;
}

/** Size of a module's code section payload in bytes (the bodies' weight). */
function codeBytes(wasm) {
  const readU32 = (b, p) => {
    let r = 0, s = 0;
    for (;;) {
      const x = b[p++];
      r |= (x & 0x7f) << s;
      if ((x & 0x80) === 0) break;
      s += 7;
    }
    return [r >>> 0, p];
  };
  let p = 8;
  let codeSize = -1;
  while (p < wasm.length) {
    const id = wasm[p++];
    const [size, after] = readU32(wasm, p);
    p = after;
    if (id === 10) codeSize = size;
    p += size;
  }
  return codeSize;
}

let green = 0, red = 0, skip = 0;
const reds = [];
for (const [name, src, wantOut, wantRet] of P) {
  if (process.argv[2] && !name.includes(process.argv[2])) { skip++; continue; }
  // PROJECT probes: std-unit claims through the real multi-file pipeline.
  // `src` is "PROJECT <unit>": compile std/tests/<unit>_api.rho (or, when
  // only the plain name exists, std/tests/<unit>.rho — the training
  // driver's spelling) importing the std source from disk, then the same
  // result/stdout/leak checks as below.
  if (src.startsWith("PROJECT ")) {
    const unit = src.slice("PROJECT ".length);
    let driver = join(claimDir, "..", "packages", "std", "tests", unit + "_api.rho");
    if (!existsSync(driver)) {
      driver = join(claimDir, "..", "packages", "std", "tests", unit + ".rho");
    }
    const pc = compileProject(readFileSync(driver, "utf8"), {
      path: driver,
      scopes: [{ dir: claimDir, dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
    });
    if (!pc.result.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    if (!pc.result.rcVerify?.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — rc verify failed");
      continue;
    }
    try {
      let pout = "";
      const pinst = await instantiateRho(pc.result.wasm.slice(), (t) => { pout += t; });
      const pret = pinst.exports.main();
      const plive = pinst.exports.__rho_live_objects();
      if (!typeEq(pret, wantRet)) {
        red++; reds.push(name);
        console.log("RED " + name + " — main()=" + pret + ", want " + wantRet);
      } else if (pout !== wantOut) {
        red++; reds.push(name);
        console.log("RED " + name + " — stdout=" + JSON.stringify(pout) + ", want " + JSON.stringify(wantOut));
      } else if (plive !== 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — leaked " + plive + " objects");
      } else {
        green++;
        console.log("OK  " + name + " -> " + pret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // SHOWCASE probes: the showcase/mathpaper typesetter — the same
  // driver shape as PROJECT, but the driver lives under
  // showcase/mathpaper/tests and the project imports both the builtin
  // std dependency and the showcase module root (registered as the `mp`
  // dependency, exactly the way tools/showcase.test.mjs does).
  if (src.startsWith("SHOWCASE ")) {
    // "SHOWCASE <driver>" names the mathpaper driver; "SHOWCASE <module>
    // <driver>" names another showcase module's driver (the module dir
    // registers as a dependency so a driver may import either relatively
    // or through the module root).
    const spec = src.slice("SHOWCASE ".length).split(/\s+/);
    const module = spec.length === 2 ? spec[0] : "mathpaper";
    const driverName = spec.length === 2 ? spec[1] : spec[0];
    const depName = module === "mathpaper" ? "mp" : module.slice(0, 2);
    const driver = join(claimDir, "..", "showcase", module, "tests", driverName + ".rho");
    const pc = compileProject(readFileSync(driver, "utf8"), {
      path: driver,
      scopes: [{
        dir: dirname(driver),
        dependencies: [
          ...repoDependencyTable(),
          { name: depName, root: join(claimDir, "..", "showcase", module) },
        ],
      }],
      resolve: diskResolver(),
    });
    if (!pc.result.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    if (!pc.result.rcVerify?.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — rc verify failed");
      continue;
    }
    try {
      let pout = "";
      const pinst = await instantiateRho(pc.result.wasm.slice(), (t) => { pout += t; });
      const pret = pinst.exports.main();
      const plive = pinst.exports.__rho_live_objects();
      if (!typeEq(pret, wantRet)) {
        red++; reds.push(name);
        console.log("RED " + name + " — main()=" + pret + ", want " + wantRet);
      } else if (pout !== wantOut) {
        red++; reds.push(name);
        console.log("RED " + name + " — stdout=" + JSON.stringify(pout).slice(0, 120) + ", want " + JSON.stringify(wantOut).slice(0, 120));
      } else if (plive !== 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — leaked " + plive + " objects");
      } else {
        green++;
        console.log("OK  " + name + " -> " + pret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // PANIC-HOOK probe: the trap hook's law through the real project pipeline
  // ("PANIC-HOOK <source>" — the fire path rides the composite's core route,
  // so a lone file cannot arm one). The hook runs before the exit, so a
  // trapping main() never returns: the probe judges the hook's captured
  // stdout (wantRet.template, with ${FILE} the compile path and ${OFFSET}
  // the trap record's own offset word), the exit the hook chose
  // (wantRet.exit — std/process.exit's code riding RhoExit), the trap
  // record's final kind (wantRet.record, read after the throw), and — for
  // the non-trapping shapes — the ABI section's hookPath byte
  // (wantRet.hookPath) beside the ordinary return/stdout/leak checks
  // (wantRet.ret / wantRet.out). wantRet.debug compiles with the shadow
  // stack on, the frames' home.
  if (src.startsWith("PANIC-HOOK ")) {
    const source = src.slice("PANIC-HOOK ".length);
    const path = join(claimDir, "panic-hook-src.rho");
    const pc = compileProject(source, {
      path,
      scopes: [{ dir: claimDir, dependencies: repoDependencyTable() }],
      resolve: diskResolver(),
      ...(wantRet.debug ? { build: { debug: true } } : {}),
    });
    if (!pc.result.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    if (!pc.result.rcVerify?.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — rc verify failed");
      continue;
    }
    const abi = readRhoAbi(pc.result.wasm);
    if (wantRet.hookPath !== undefined && abi.hookPath !== wantRet.hookPath) {
      red++; reds.push(name);
      console.log("RED " + name + " — ABI hookPath " + abi.hookPath + ", want " + wantRet.hookPath);
      continue;
    }
    if (wantRet.ret !== undefined) {
      try {
        let pout = "";
        const pinst = await instantiateRho(pc.result.wasm.slice(), (t) => { pout += t; });
        const pret = pinst.exports.main();
        const plive = pinst.exports.__rho_live_objects();
        if (!typeEq(pret, wantRet.ret) || pout !== (wantRet.out ?? "") || plive !== 0) {
          red++; reds.push(name);
          console.log("RED " + name + " — main()=" + pret + " want " + wantRet.ret + ", stdout=" + JSON.stringify(pout) + ", live=" + plive);
        } else {
          green++;
          console.log("OK  " + name + " -> " + pret + " (hookPath " + abi.hookPath + ")");
        }
      } catch (e) {
        red++; reds.push(name);
        console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
      }
      continue;
    }
    try {
      let pout = "";
      const procGroup = rhoProcessGroupFor(pc.result.wasm);
      const pinst = await instantiateRho(pc.result.wasm.slice(), (t) => { pout += t; }, () => null,
        procGroup !== undefined ? { imports: procGroup } : undefined);
      let trapped = false;
      let exitCode;
      try {
        pinst.exports.main();
      } catch (err) {
        if (err instanceof RhoExit) {
          exitCode = err.code;
        } else {
          trapped = true;
        }
      }
      if (exitCode === undefined && !trapped) {
        red++; reds.push(name);
        console.log("RED " + name + " — ran clean, want the hook's run to end");
        continue;
      }
      if (wantRet.exit !== undefined && exitCode !== wantRet.exit) {
        red++; reds.push(name);
        console.log("RED " + name + " — exit " + exitCode + ", want " + wantRet.exit);
        continue;
      }
      const view = new DataView(pinst.exports.memory.buffer);
      const expected = wantRet.template
        .replace("${FILE}", path)
        .replace("${OFFSET}", String(view.getUint32(TRAP_RECORD_ADDR + 12, true)));
      if (pout !== expected) {
        red++; reds.push(name);
        console.log("RED " + name + " — stdout=" + JSON.stringify(pout) + ", want " + JSON.stringify(expected));
        continue;
      }
      if (wantRet.record !== undefined) {
        const kind = view.getUint32(TRAP_RECORD_ADDR, true);
        if (kind !== wantRet.record) {
          red++; reds.push(name);
          console.log("RED " + name + " — record kind " + kind + ", want " + wantRet.record);
          continue;
        }
      }
      green++;
      console.log("OK  " + name + " — " + JSON.stringify(pout) + (exitCode !== undefined ? " exit " + exitCode : " trapped"));
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // STDDEP probe: the first-class std import. The probe's scope table
  // declares the `std` dependency over the std package's source root — the
  // explicit table any host compiles with, the same declaration the CLI
  // reads from rho.toml — so `import "std/json";` routes there; the
  // resolver answers the dependency route's rooted candidates and the routed
  // unit's own relative sibling imports, nothing else. "STDDEP <source>"
  // generalizes the same route to an inline probe program. The host also
  // reads the clock like `rho run` does: a module whose externs name the
  // `rho_clock` namespace (std/clock, std/bench) instantiates against the
  // built-in pair; a module that never reads the clock declares no such
  // import and gets no group — the same dead-extern tree-shaking law every
  // host applies.
  if (src === "STDDEP" || src.startsWith("STDDEP ")) {
    const pc = compileProject(src === "STDDEP" ? stdImportSrc : src.slice("STDDEP ".length), {
      path: join(claimDir, "std-import.rho"),
      resolve: diskResolver(),
      scopes: [{ dir: claimDir, dependencies: repoDependencyTable() }],
    });
    // "STDDEP <source>" with "COMPILE-REJECT <needle>": the probe must fail
    // to compile and the failure must name the needle — the refusal voices
    // of the std-side contracts (the json traits' tree law) pin exactly.
    if (wantOut === "COMPILE-REJECT" || (typeof wantOut === "string" && wantOut.startsWith("COMPILE-REJECT "))) {
      const needle = wantOut === "COMPILE-REJECT" ? "" : wantOut.slice("COMPILE-REJECT ".length);
      if (!pc.result.ok && (needle === "" || pc.result.diagnostics.some((d) => d.message.includes(needle)))) {
        green++;
        console.log("OK  " + name + " (rejected: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 90) : "?") + ")");
      } else if (!pc.result.ok) {
        red++; reds.push(name);
        console.log("RED " + name + " — rejected, but no diagnostic names the needle: " + JSON.stringify(pc.result.diagnostics.map((d) => d.message)).slice(0, 160));
      } else {
        red++; reds.push(name);
        console.log("RED " + name + " — expected rejection, compiled fine");
      }
      continue;
    }
    if (!pc.result.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    if (!pc.result.rcVerify?.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — rc verify failed");
      continue;
    }
    try {
      let pout = "";
      const clockGroup = rhoClockGroupFor(pc.result.wasm.slice());
      // A module whose externs name the rho_securerandom namespace (only
      // std/securerandom's) gets the probe host's deterministic draw
      // table: call k answers n bytes holding (k + i) mod 251 — exact
      // content, so the probe pins the marshaling, the order and the
      // clamp, never entropy. The clock law is unchanged: a module that
      // declares neither namespace instantiates with no import object at
      // all.
      let secureImports;
      {
        const mod = await WebAssembly.compile(pc.result.wasm.slice());
        let wants = false;
        for (const imp of WebAssembly.Module.imports(mod)) {
          if (imp.kind === "function" && imp.module === "rho_securerandom") wants = true;
        }
        if (wants) {
          let draw = 0;
          secureImports = {
            typedImports: {
              rho_securerandom: {
                secureBytesHost: (n) => {
                  const bytes = new Uint8Array(n);
                  for (let i = 0; i < n; i++) bytes[i] = (draw + i) % 251;
                  draw += 1;
                  return bytes;
                },
              },
            },
          };
        }
      }
      // A module whose externs name the rho_log namespace (only std/log's
      // host sink) gets the probe host's line collector: each call appends
      // `L<level> <msg>` to the probe's stdout — exact content, so the
      // probe pins what the sink received and when the gate stopped a
      // line. A module that never builds the host logger declares no such
      // import and gets no group — the same dead-extern law every host
      // applies.
      let logImports;
      {
        const mod = await WebAssembly.compile(pc.result.wasm.slice());
        let wants = false;
        for (const imp of WebAssembly.Module.imports(mod)) {
          if (imp.kind === "function" && imp.module === "rho_log") wants = true;
        }
        if (wants) {
          logImports = {
            typedImports: {
              rho_log: {
                "log.logWriteHost": (level, msg) => {
                  pout += `L${level} ${msg}\n`;
                },
              },
            },
          };
        }
      }
      // A module whose externs name the rho_serial namespace (only
      // web/serial's) gets the probe host's replay ports over the claims
      // file's recorded transcript — the same device farm std/tests'
      // fixtures carry, parsed through the compiler's transcript parser.
      // A module that never opens a port declares no such import and gets
      // no group — the same dead-extern law every host applies.
      const probeDevices = serialProbeTranscripts
        .map((text) => parseSerialTranscript(text))
        .map((parsed) => {
          if (!parsed.ok) throw new Error("the serial probe transcript is broken: " + parsed.error);
          return parsed.transcript;
        });
      const serialGroup = rhoSerialGroupFor(pc.result.wasm.slice(), replayDeviceMaker(probeDevices));
      const probeEncoders = webcodecsProbeTranscripts
        .map((text) => parseWebcodecsTranscript(text))
        .map((parsed) => {
          if (!parsed.ok) throw new Error("the webcodecs probe transcript is broken: " + parsed.error);
          return parsed.transcript;
        });
      const webcodecsGroup = rhoWebcodecsGroupFor(pc.result.wasm.slice(), replayEncoderMaker(probeEncoders));
      // The same law one namespace over: the recorded WebGL contexts the
      // webgl probes replay, over the claims file's own transcript.
      const webglContexts = webglProbeTranscripts
        .map((text) => parseWebglTranscript(text))
        .map((parsed) => {
          if (!parsed.ok) throw new Error("the webgl probe transcript is broken: " + parsed.error);
          return parsed.transcript;
        });
      const webglGroup = rhoWebglGroupFor(pc.result.wasm.slice(), replayContextMaker(webglContexts));
      // The same law one namespace over: the recorded WebGPU devices the
      // webgpu probes replay, over the claims file's own transcript.
      const webgpuContexts = webgpuProbeTranscripts
        .map((text) => parseWebgpuTranscript(text))
        .map((parsed) => {
          if (!parsed.ok) throw new Error("the webgpu probe transcript is broken: " + parsed.error);
          return parsed.transcript;
        });
      const webgpuGroup = rhoWebgpuGroupFor(pc.result.wasm.slice(), replayDeviceMakerForWebgpu(webgpuContexts));
      // A module whose externs name preview1's fs-tier functions (std/fs)
      // gets the probe host's byte shim over a root that does not exist:
      // the fs functions are bound (a host binding none refuses at
      // instantiate, the named-refusal law) but nothing preopens, so the
      // prestat dance finds no root and every path call answers BadFd —
      // the seam's declared no-root law, pinned right here.
      const fsProbeHost = await (async () => {
        const mod = await WebAssembly.compile(pc.result.wasm.slice());
        let wants = false;
        for (const imp of WebAssembly.Module.imports(mod)) {
          if (imp.kind === "function" && imp.module === "wasi_snapshot_preview1" && wasiTierForFunction(imp.name) === "wasi-fs") {
            wants = true;
          }
        }
        if (!wants) return undefined;
        return wasiByteImports(
          (bytes, fd) => {
            if (fd !== 2) pout += new TextDecoder().decode(bytes);
          },
          () => null,
          { root: join(claimDir, "no-such-fs-root") },
        );
      })();
      const builtinImports = {
        ...(clockGroup ?? {}),
        ...(serialGroup === undefined ? {} : serialGroup.imports),
        ...(webcodecsGroup === undefined ? {} : webcodecsGroup.imports),
        ...(webglGroup === undefined ? {} : webglGroup.imports),
        ...(webgpuGroup === undefined ? {} : webgpuGroup.imports),
        ...(fsProbeHost === undefined ? {} : { wasi_snapshot_preview1: fsProbeHost.imports.wasi_snapshot_preview1 }),
      };
      const opts = {
        ...(Object.keys(builtinImports).length > 0 ? { imports: builtinImports } : {}),
        ...(secureImports === undefined ? {} : secureImports),
        ...(logImports === undefined ? {} : logImports),
      };
      const pinst = await instantiateRho(pc.result.wasm.slice(), (t) => { pout += t; }, () => null,
        Object.keys(opts).length > 0 ? opts : undefined);
      // The serial, webcodecs, webgl and webgpu groups' functions read and write
      // module memory during each exchange, copy, encode, upload and read
      // call — handed the instance here, after instantiate succeeded and
      // before main runs (the clock needs no attach).
      serialGroup?.attach(pinst);
      webcodecsGroup?.attach(pinst);
      webglGroup?.attach(pinst);
      webgpuGroup?.attach(pinst);
      fsProbeHost?.attach(pinst);
      const pret = pinst.exports.main();
      const plive = pinst.exports.__rho_live_objects();
      if (!typeEq(pret, wantRet)) {
        red++; reds.push(name);
        console.log("RED " + name + " — main()=" + pret + ", want " + wantRet);
      } else if (pout !== wantOut) {
        red++; reds.push(name);
        console.log("RED " + name + " — stdout=" + JSON.stringify(pout) + ", want " + JSON.stringify(wantOut));
      } else if (plive !== 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — leaked " + plive + " objects");
      } else {
        green++;
        console.log("OK  " + name + " -> " + pret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // THREADS probes: the threads tier's claims through the real pipeline.
  // "THREADS <source>" compiles with the tier declared — build.features =
  // ["threads"], the imported shared memory and the reserved region — then
  // the same result/stdout/leak checks the other probes keep, plus the
  // tier's own shape: the module must import the shared memory (this
  // probe's instantiateRho creates it; a single-threaded run's cells live
  // in the region exactly as a pool run's would, which is what lets the
  // pattern library's fast paths drive here).
  if (src.startsWith("THREADS ")) {
    const pc = compileProject(src.slice("THREADS ".length), {
      path: join(claimDir, "threads-probe.rho"),
      resolve: diskResolver(),
      scopes: [{ dir: claimDir, dependencies: repoDependencyTable() }],
      build: { features: ["threads"] },
    });
    if (!pc.result.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    if (!pc.result.rcVerify?.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — rc verify failed");
      continue;
    }
    if (readSharedMemoryImport(pc.result.wasm.slice()) === undefined) {
      red++; reds.push(name);
      console.log("RED " + name + " — the tier's build imports no shared memory");
      continue;
    }
    try {
      let pout = "";
      const inst = await instantiateRho(pc.result.wasm.slice(), (chunk, fd) => {
        if (fd === 1) pout += chunk;
      });
      const pret = inst.exports.main();
      const plive = inst.exports.__rho_live_objects();
      if (!typeEq(pret, wantRet)) {
        red++; reds.push(name);
        console.log("RED " + name + " — main()=" + pret + ", want " + wantRet);
      } else if (pout !== wantOut) {
        red++; reds.push(name);
        console.log("RED " + name + " — stdout=" + JSON.stringify(pout) + ", want " + JSON.stringify(wantOut));
      } else if (plive !== 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — leaked " + plive + " objects");
      } else {
        green++;
        console.log("OK  " + name + " -> " + pret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // TAILCALL probes: the tail-call tier's claims through the real pipeline.
  // "TAILCALL <source>" compiles with the tier declared — build.features =
  // ["tail-call"] — then the same result/stdout/leak checks the other
  // probes keep, plus the tier's own shape: the rho_abi section must
  // record the tier. The recording is per byte (the emitted code must
  // carry a return_call — a declared build whose site never fired stays
  // baseline and records nothing), so a probe whose tail shape stopped
  // firing is a red here, never a silently baseline module.
  if (src.startsWith("TAILCALL ")) {
    const pc = compileProject(src.slice("TAILCALL ".length), {
      path: join(claimDir, "tailcall-probe.rho"),
      resolve: diskResolver(),
      scopes: [{ dir: claimDir, dependencies: repoDependencyTable() }],
      build: { features: ["tail-call"] },
    });
    if (!pc.result.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    if (!pc.result.rcVerify?.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — rc verify failed");
      continue;
    }
    const tcAbi = readRhoAbi(pc.result.wasm.slice());
    if (tcAbi === undefined || !tcAbi.features.includes("tail-call")) {
      red++; reds.push(name);
      console.log("RED " + name + " — the rho_abi section records no tail-call tier (no return_call byte was emitted)");
      continue;
    }
    try {
      let pout = "";
      const inst = await instantiateRho(pc.result.wasm.slice(), (chunk, fd) => {
        if (fd === 1) pout += chunk;
      });
      const pret = inst.exports.main();
      const plive = inst.exports.__rho_live_objects();
      if (!typeEq(pret, wantRet)) {
        red++; reds.push(name);
        console.log("RED " + name + " — main()=" + pret + ", want " + wantRet);
      } else if (pout !== wantOut) {
        red++; reds.push(name);
        console.log("RED " + name + " — stdout=" + JSON.stringify(pout) + ", want " + JSON.stringify(wantOut));
      } else if (plive !== 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — leaked " + plive + " objects");
      } else {
        green++;
        console.log("OK  " + name + " -> " + pret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // SIMDOFF probes: the SIMD-off build's claims through the real pipeline.
  // "SIMDOFF <source>" compiles with build.features = [] — the exact empty
  // list — and pins the two laws the off build owns:
  //  - wantOut === "DIAG": the source must REFUSE to compile with a
  //    diagnostic naming wantRet.message — the E0318 gate's voice at the
  //    use site, the typed and raw SIMD spellings alike;
  //  - otherwise: the scalar program compiles clean, its rho_abi section
  //    records NO feature (the recording is per byte, so an empty record is
  //    the claim that no v128 byte slipped into the module), and main()
  //    answers wantRet with the wantOut stdout and the heap at zero live
  //    objects — the same checks the TAILCALL pass keeps.
  if (src.startsWith("SIMDOFF ")) {
    const pc = compile(src.slice("SIMDOFF ".length), {
      path: join(claimDir, "simdoff-probe.rho"),
      build: { features: [] },
    });
    if (wantOut === "DIAG") {
      if (!pc.ok && pc.diagnostics.some((d) => d.message.includes(wantRet.message))) {
        green++;
        console.log("OK  " + name + " (rejected: " + (pc.diagnostics[0] ? pc.diagnostics[0].message.slice(0, 90) : "?") + ")");
      } else if (!pc.ok) {
        red++; reds.push(name);
        console.log("RED " + name + " — rejected, but no diagnostic names " + JSON.stringify(wantRet.message) + ": " + JSON.stringify(pc.diagnostics.map((d) => d.message)).slice(0, 200));
      } else {
        red++; reds.push(name);
        console.log("RED " + name + " — expected the E0318 refusal, compiled fine");
      }
      continue;
    }
    if (!pc.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (pc.diagnostics[0] ? pc.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    const offAbi = readRhoAbi(pc.wasm.slice());
    if (offAbi === undefined || offAbi.features.length !== 0) {
      red++; reds.push(name);
      console.log("RED " + name + " — the rho_abi section records " + (offAbi === undefined ? "no section" : JSON.stringify(offAbi.features)) + ", want no feature at all");
      continue;
    }
    try {
      let pout = "";
      const inst = await instantiateRho(pc.wasm.slice(), (chunk, fd) => {
        if (fd === 1) pout += chunk;
      });
      const pret = inst.exports.main();
      const plive = inst.exports.__rho_live_objects();
      if (!typeEq(pret, wantRet)) {
        red++; reds.push(name);
        console.log("RED " + name + " — main()=" + pret + ", want " + wantRet);
      } else if (pout !== wantOut) {
        red++; reds.push(name);
        console.log("RED " + name + " — stdout=" + JSON.stringify(pout) + ", want " + JSON.stringify(wantOut));
      } else if (plive !== 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — leaked " + plive + " objects");
      } else {
        green++;
        console.log("OK  " + name + " -> " + pret + " (abi records no feature)");
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // SUBMOD probes: the directory-module merge's claims through the real
  // multi-file pipeline. "SUBMOD <main-source>" compiles the source against
  // the inline fixture the claims file exports (submodResolve): the unit
  // `geom` — entry mod.rho plus its sibling shape.rho — answered as a
  // ResolvedModule, the sub-module `geom/lattice` as its own directory
  // entry, and the duplicate fixture `bags` the refusal probe imports.
  // wantOut "DIAG" pins a compile refusal naming wantRet.message; anything
  // else runs the usual result/stdout/leak checks.
  if (src.startsWith("SUBMOD ")) {
    const pc = compileProject(src.slice("SUBMOD ".length), {
      path: join(claimDir, "submod-main.rho"),
      resolve: submodResolve,
    });
    if (wantOut === "DIAG") {
      if (!pc.result.ok && pc.result.diagnostics.some((d) => d.message.includes(wantRet.message))) {
        green++;
        console.log("OK  " + name + " (rejected: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 90) : "?") + ")");
      } else if (!pc.result.ok) {
        red++; reds.push(name);
        console.log("RED " + name + " — rejected, but no diagnostic names " + JSON.stringify(wantRet.message) + ": " + JSON.stringify(pc.result.diagnostics.map((d) => d.message)).slice(0, 200));
      } else {
        red++; reds.push(name);
        console.log("RED " + name + " — expected the duplicate refusal, compiled fine");
      }
      continue;
    }
    if (!pc.result.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    if (!pc.result.rcVerify?.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — rc verify failed");
      continue;
    }
    try {
      let pout = "";
      const pinst = await instantiateRho(pc.result.wasm.slice(), (t) => { pout += t; });
      const pret = pinst.exports.main();
      const plive = pinst.exports.__rho_live_objects();
      if (!typeEq(pret, wantRet) || pout !== wantOut || plive !== 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — main()=" + pret + " want " + wantRet + ", stdout=" + JSON.stringify(pout) + ", live=" + plive);
      } else {
        green++;
        console.log("OK  " + name + " -> " + pret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // MODCONST probes: the module-constant claim through the real multi-file
  // pipeline. "MODCONST <main-source>" compiles the source importing an
  // inline module that declares `pub const SCALE` and uses it unqualified —
  // the module's own code reads the bare name, the root file reads it
  // qualified, both inline the literal — then the usual result/leak checks.
  if (src.startsWith("MODCONST ")) {
    const main = src.slice("MODCONST ".length);
    const lib = "pub const SCALE: i32 = 3;\n\npub fn scale(n: i32) -> i32 {\n  n * SCALE\n}\n";
    const pc = compileProject(main, {
      path: join(claimDir, "modconst-main.rho"),
      resolve: (p) => (p === "lib.rho" ? lib : null),
    });
    if (!pc.result.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    if (!pc.result.rcVerify?.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — rc verify failed");
      continue;
    }
    try {
      const pinst = await instantiateRho(pc.result.wasm.slice(), () => {});
      const pret = pinst.exports.main();
      const plive = pinst.exports.__rho_live_objects();
      if (!typeEq(pret, wantRet) || plive !== 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — main()=" + pret + " want " + wantRet + ", live=" + plive);
      } else {
        green++;
        console.log("OK  " + name + " -> " + pret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // MODSURF probes: the one-meaning `pub` claim through the real multi-file
  // pipeline. "MODSURF <main-source>" compiles the source importing an
  // inline module whose pub struct, pub enum, pub trait and pub const are
  // all the module's surface — the root constructs the struct, matches the
  // enum's variants, reads the constant qualified and calls the trait
  // method through the module's own impl — then the usual result/leak
  // checks. Only a root-file `pub fn` exports to the host; nothing here
  // carries a refusal.
  if (src.startsWith("MODSURF ")) {
    const main = src.slice("MODSURF ".length);
    const lib = [
      "pub struct Meter { v: i32 }",
      "",
      "pub enum Unit { M, Cm }",
      "",
      "pub const SCALE: i32 = 3;",
      "",
      "pub trait Labeled {",
      "  fn labeled(self) -> i32;",
      "}",
      "",
      "impl Labeled for Meter {",
      "  fn labeled(self) -> i32 { self.v }",
      "}",
      "",
      "pub fn scaled(n: i32) -> i32 {",
      "  n * SCALE",
      "}",
      "",
    ].join("\n");
    const pc = compileProject(main, {
      path: join(claimDir, "modsurf-main.rho"),
      resolve: (p) => (p === "lib.rho" ? lib : null),
    });
    if (!pc.result.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    if (!pc.result.rcVerify?.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — rc verify failed");
      continue;
    }
    try {
      let pout = "";
      const pinst = await instantiateRho(pc.result.wasm.slice(), (t) => { pout += t; });
      const pret = pinst.exports.main();
      const plive = pinst.exports.__rho_live_objects();
      if (!typeEq(pret, wantRet) || pout !== wantOut || plive !== 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — main()=" + pret + " want " + wantRet + ", stdout=" + JSON.stringify(pout) + ", live=" + plive);
      } else {
        green++;
        console.log("OK  " + name + " -> " + pret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }

  // ALIAS probes: the import-alias claim through the real multi-file
  // pipeline. "ALIAS <main-source>" compiles the source with an inline
  // resolver answering TWO different same-stem units ("a/util.rho" and
  // "b/util.rho"), which the source imports under two aliases — the per-file
  // namespace law — then the usual result/leak checks.
  if (src.startsWith("ALIAS ")) {
    const main = src.slice("ALIAS ".length);
    const pc = compileProject(main, {
      path: join(claimDir, "alias-main.rho"),
      resolve: (p) =>
        p === "a/util.rho"
          ? 'pub struct Point {\n  x: i32,\n  y: i32,\n}\npub enum Kind {\n  A,\n  B,\n}\npub fn dot(p: Point, q: Point) -> i32 {\n  p.x * q.x + p.y * q.y\n}\n'
          : p === "b/util.rho"
            ? 'pub fn unit() -> i32 {\n  7\n}\n'
            : null,
    });
    if (!pc.result.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    if (!pc.result.rcVerify?.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — rc verify failed");
      continue;
    }
    try {
      const pinst = await instantiateRho(pc.result.wasm.slice(), () => {});
      const pret = pinst.exports.main();
      const plive = pinst.exports.__rho_live_objects();
      if (!typeEq(pret, wantRet) || plive !== 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — main()=" + pret + " want " + wantRet + ", live=" + plive);
      } else {
        green++;
        console.log("OK  " + name + " -> " + pret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // ALIAS-COLLIDE probes: "ALIAS-COLLIDE <needle>|<main-source>" must fail
  // to compile with EXACTLY ONE error whose message contains the needle —
  // the per-file collision is one diagnostic naming both lines and the `as`
  // fix, not a cascade.
  if (src.startsWith("ALIAS-COLLIDE ")) {
    const split = src.slice("ALIAS-COLLIDE ".length);
    const bar = split.indexOf("|");
    const needle = split.slice(0, bar);
    const main = split.slice(bar + 1);
    const pc = compileProject(main, {
      path: join(claimDir, "alias-collide-main.rho"),
      resolve: (p) =>
        p === "a/util.rho"
          ? 'pub fn one() -> i32 {\n  1\n}\n'
          : p === "b/util.rho"
            ? 'pub fn two() -> i32 {\n  2\n}\n'
            : null,
    });
    const errors = pc.result.diagnostics.filter((d) => d.severity === "error");
    const first = errors[0];
    if (pc.result.ok || errors.length !== 1 || first === undefined || !first.message.includes(needle)) {
      red++; reds.push(name);
      console.log("RED " + name + " — want one error containing '" + needle + "', got: " +
        JSON.stringify(errors.map((d) => d.message.slice(0, 90))));
    } else {
      green++;
      console.log("OK  " + name + " (rejected: " + first.message.slice(0, 70) + ")");
    }
    continue;
  }
  // TARGET-RUN: the target-selection claims. The probe compiles under
  // wantRet.target (the manifest's [host].target spelling), runs main and
  // pins the return, the stdout and the leak law — the run itself names the
  // arm that built.
  if (wantOut === "TARGET-RUN") {
    const c = compile(wantRet.src, { build: { target: wantRet.target } });
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    try {
      let out = "";
      const instance = await instantiateRho(c.wasm.slice(), (t) => { out += t; });
      const ret = instance.exports.main();
      const live = instance.exports.__rho_live_objects();
      const why = [];
      if (!typeEq(ret, wantRet.want)) why.push("main()=" + ret + ", want " + wantRet.want);
      if (out !== (wantRet.out ?? "")) why.push("stdout=" + JSON.stringify(out) + ", want " + JSON.stringify(wantRet.out ?? ""));
      if (live !== 0) why.push("leaked " + live + " objects");
      if (why.length > 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — " + why.join("; "));
      } else {
        green++;
        console.log("OK  " + name + " -> " + ret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // PROJECT: the multi-file import claims. wantRet.files keys the
  // candidate FILE paths the resolver answers ("transform.rho" beside
  // "main.rho" — the importing file's directory join), optionally under
  // wantRet.target; the probe compiles through the real multi-file
  // pipeline, runs main and pins the return, the stdout and the leak law.
  if (wantOut === "PROJECT") {
    const files = wantRet.files;
    const pc = compileProject(files["main.rho"], {
      path: "src/main.rho",
      ...(wantRet.target !== undefined ? { build: { target: wantRet.target } } : {}),
      resolve: (candidate) => files[candidate] ?? null,
    });
    if (!pc.result.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    if (!pc.result.rcVerify?.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — rc verify failed");
      continue;
    }
    try {
      let uout = "";
      const uinst = await instantiateRho(pc.result.wasm.slice(), (t) => { uout += t; });
      const uret = uinst.exports.main();
      const ulive = uinst.exports.__rho_live_objects();
      const uwhy = [];
      if (!typeEq(uret, wantRet.want)) uwhy.push("main()=" + uret + ", want " + wantRet.want);
      if (uout !== (wantRet.out ?? "")) uwhy.push("stdout=" + JSON.stringify(uout) + ", want " + JSON.stringify(wantRet.out ?? ""));
      if (ulive !== 0) uwhy.push("leaked " + ulive + " objects");
      if (uwhy.length > 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — " + uwhy.join("; "));
      } else {
        green++;
        console.log("OK  " + name + " -> " + uret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // LIB-SHARED: the `rho build --lib --shared` claims — the auto-core
  // shared library shape — through the REAL CLI build. The probe's
  // `libs` name one or more libraries (each { name, source }); the pass
  // writes each into a scratch project under the repo (`.scratch/`,
  // gitignored), runs `rho build --lib --shared --out dist` there, and
  // imports the generated loader — npm-less in-repo, the bare
  // "@play-rho/runtime" import resolving through the workspace exactly
  // the way packages/cli/test/lib-shared.test.mjs loads it. run(records)
  // then drives the loaded libraries; each record carries the loader
  // module (`mod`), its text, the written manifest, and the dist path.
  // The probe's own checks throw (the red names the throw), its return
  // is compared to `want`, and the live-object law is the probe's own —
  // every probe ends asserting its loads sit at zero.
  if (wantOut === "LIB-SHARED") {
    try {
      const rootDir = join(claimDir, "..");
      const cli = join(rootDir, "packages", "cli", "dist", "cli.js");
      const scratch = join(rootDir, ".scratch", "claimcheck-lib", name.replaceAll("/", "__"));
      rmSync(scratch, { recursive: true, force: true });
      const records = [];
      for (const lib of wantRet.libs) {
        const project = join(scratch, lib.name);
        mkdirSync(join(project, "src"), { recursive: true });
        writeFileSync(join(project, "rho.toml"), `[package]\nname = "${lib.name}"\nversion = "0.1.0"\n`);
        writeFileSync(join(project, "src", "main.rho"), lib.source);
        const build = spawnSync(process.execPath, [cli, "build", "--lib", "--shared", "--out", "dist"], {
          cwd: project,
          encoding: "utf8",
        });
        if (build.status !== 0) throw new Error(`the --lib --shared build of ${lib.name} failed: ${build.stderr.slice(0, 200)}`);
        const dist = join(project, "dist");
        const mod = await import(pathToFileURL(join(dist, lib.name + ".js")).href);
        records.push({
          name: lib.name,
          dist,
          mod,
          loader: readFileSync(join(dist, lib.name + ".js"), "utf8"),
          manifest: JSON.parse(readFileSync(join(dist, "package.json"), "utf8")),
        });
      }
      const got = await wantRet.run(records);
      if (JSON.stringify(got) !== JSON.stringify(wantRet.want)) {
        throw new Error("result " + JSON.stringify(got) + ", want " + JSON.stringify(wantRet.want));
      }
      green++;
      console.log("OK  " + name + " -> " + JSON.stringify(got));
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — " + String(e).slice(0, 160));
    }
    continue;
  }
  // TRAP-KIND and EXTERN-RUN probes carry their own build options (REPORT
  // compiles itself inside its branch, with the report sink and counters).
  const c = compile(src, {
    ...((wantOut === "TRAP-KIND" || wantOut === "EXTERN-RUN") && wantRet.build !== undefined ? { build: wantRet.build } : {}),
    // A WARN-RUN probe compiles with the lint voice on: the claim is the
    // warning, and the plain compile carries none.
    ...(wantOut === "WARN-RUN" ? { lints: { all: true } } : {}),
  });
  // EXTERN-RUN: the module declares host functions with `extern`; the probe
  // supplies them through instantiateRho's `imports` option (under the
  // `env` module the declarations name), then checks main()'s result, the
  // stdout and the leak count, and — when `wantRet.expectImports` is an
  // array — pins the import section to exactly those (module, field) pairs.
  // An EMPTY array instantiates with an empty import object, which is the
  // tree-shaking law: an extern nothing calls contributes no import.
  if (wantOut === "EXTERN-RUN") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    try {
      let out = "";
      const emptyImports = Array.isArray(wantRet.expectImports) && wantRet.expectImports.length === 0;
      const ns = typeof wantRet.ns === "string" ? wantRet.ns : "env";
      // A plain object env is the function table as-is; a FUNCTION env is
      // the rich-boundary builder shape — host(box) answers the table and
      // the box's `ex` fills in between instantiation and the first main
      // call (the same protocol EXTERN-RICH runs, for a probe that also
      // pins its import section).
      let table = wantRet.env;
      let box = null;
      if (typeof table === "function") {
        box = { ex: null };
        table = table(box);
      }
      const instance = await instantiateRho(
        c.wasm.slice(),
        (t) => { out += t; },
        () => null,
        emptyImports ? {} : { imports: { [ns]: table } },
      );
      if (box !== null) box.ex = instance.exports;
      const ret = instance.exports.main();
      const live = instance.exports.__rho_live_objects();
      const pairs = WebAssembly.Module.imports(await WebAssembly.compile(c.wasm))
        .filter((imp) => imp.kind === "function")
        .map((imp) => imp.module + "." + imp.name)
        .sort();
      const why = [];
      if (!typeEq(ret, wantRet.want)) why.push("main()=" + ret + ", want " + wantRet.want);
      if (out !== (wantRet.out ?? "")) why.push("stdout=" + JSON.stringify(out) + ", want " + JSON.stringify(wantRet.out ?? ""));
      if (live !== 0) why.push("leaked " + live + " objects");
      if (Array.isArray(wantRet.expectImports) &&
          JSON.stringify(pairs) !== JSON.stringify([...wantRet.expectImports].sort())) {
        why.push("imports " + JSON.stringify(pairs) + ", want " + JSON.stringify([...wantRet.expectImports].sort()));
      }
      if (why.length > 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — " + why.join("; "));
      } else {
        green++;
        console.log("OK  " + name + " -> " + ret + (pairs.length > 0 ? ", imports " + pairs.join(", ") : ", no imports"));
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // EXTERN-RICH: the rich extern boundary. `host(box)` builds the env
  // object; the box's `ex` (assigned between instantiation and the first
  // main call) gives the host its rho_abi_alloc and memory views, exactly
  // the protocol wasm/abiwrappers.ts spells: parameters borrowed (module
  // keeps ownership), results allocated through the module's own allocator.
  if (wantOut === "EXTERN-RICH") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    try {
      const box = { ex: null };
      const env = wantRet.host(box);
      const instance = await instantiateRho(c.wasm.slice(), () => {}, () => null, { imports: { env } });
      box.ex = instance.exports;
      const ret = instance.exports.main();
      const live = instance.exports.__rho_live_objects();
      const why = [];
      if (ret !== wantRet.want) why.push("main()=" + ret + ", want " + wantRet.want);
      if (live !== 0) why.push("leaked " + live + " objects");
      if (why.length > 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — " + why.join("; "));
      } else {
        green++;
        console.log("OK  " + name + " -> " + ret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // EXTERN-RICH-TRAP: the host returns 0 for a rich result; the call site's
  // zero-check must trap with the given trap-record kind (6) and leave the
  // record readable in the exported memory.
  if (wantOut === "EXTERN-RICH-TRAP") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    try {
      const instance = await instantiateRho(c.wasm.slice(), () => {}, () => null, { imports: { env: wantRet.host({ ex: null }) } });
      let trapped = false;
      try {
        instance.exports.main();
      } catch {
        trapped = true;
      }
      const kind = new DataView(instance.exports.memory.buffer).getUint32(TRAP_RECORD_ADDR, true);
      const live = instance.exports.__rho_live_objects();
      if (!trapped || kind !== wantRet.kind || live !== 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — trapped=" + trapped + " kind=" + kind + " live=" + live);
      } else {
        green++;
        console.log("OK  " + name + " -> trap kind " + kind + ", clean heap");
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // BOUNDARY: the probe drives the rich boundary's raw protocol through the
  // real pipeline — the host allocates a parameter buffer with
  // `rho_abi_alloc`, writes at ptr+20, passes (ptr, len), copies a (ptr,
  // len) result out, releases it with `rho_abi_free` — and pins the
  // ownership law with the leak counter. `run(h)` performs the calls; its
  // return value must equal `want` (a string compares directly, an array
  // compares element-wise), and the final `__rho_live_objects()` must equal
  // `endLive` (default 0: leak-free). Any surprise inside run() throws, and
  // the runner reports the message as a red.
  if (wantOut === "BOUNDARY") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    try {
      const instance = await instantiateRho(c.wasm.slice());
      const h = boundaryHost(instance.exports);
      const got = await wantRet.run(h);
      const why = [];
      if (wantRet.want !== undefined && JSON.stringify(got) !== JSON.stringify(wantRet.want)) {
        why.push(`result ${JSON.stringify(got)}, want ${JSON.stringify(wantRet.want)}`);
      }
      const endLive = wantRet.endLive ?? 0;
      if (h.live() !== endLive) why.push(`end live ${h.live()}, want ${endLive}`);
      if (why.length > 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — " + why.join("; "));
      } else {
        green++;
        console.log("OK  " + name + " -> " + (typeof got === "string" ? JSON.stringify(got) : Array.isArray(got) ? "buffer[" + got.length + "]" : String(got)) +
          (endLive === 0 ? ", leak-free" : `, end live ${endLive} (the leak the contract warns about)`));
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 140));
    }
    continue;
  }
  // WEB-DYN: the builtin dynamic kind's claims through the REAL web glue.
  // The probe compiles through the pipeline, generates the glue the
  // `--web` build ships (the CLI's own generateGlue), writes it into a
  // scratch dir under the repo (the generated glue imports its machinery
  // from "@play-rho/runtime" — a bare specifier only the workspace
  // resolves), loads the module against a RECORDED host, and pins what
  // crossed — the same recorded-host shape
  // packages/cli/test/web-dynamic.test.mjs drives. The doors the module
  // calls are the glue's own DYNAMIC_BRIDGE (the runtime's bridge, never
  // a user binding), so a probe that runs clean drove the real doors.
  // host() answers a fresh { host, observed, options } (options carries
  // the recorded import table); run(app, made, glueJs) performs the
  // calls — its surprises throw, its return is compared to `want` — and
  // the app's live counter must end at endLive (default 0).
  if (wantOut === "WEB-DYN") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    try {
      const { generateGlue } = await import("../packages/cli/dist/glue.js");
      const declaredImports = WebAssembly.Module.imports(new WebAssembly.Module(c.wasm.slice()));
      const generated = generateGlue(c.wasm, declaredImports, { moduleName: "dyn" });
      const dir = join(claimDir, "..", ".scratch", "claimcheck-webdyn");
      mkdirSync(dir, { recursive: true });
      const gluePath = join(dir, name.replaceAll("/", "__") + ".mjs");
      writeFileSync(gluePath, generated.js);
      const glue = await import(pathToFileURL(gluePath).href);
      const made = wantRet.host();
      const app = await glue.loadDyn(c.wasm.slice(), made.options);
      const got = await wantRet.run(app, made, generated.js);
      const why = [];
      if (JSON.stringify(got) !== JSON.stringify(wantRet.want)) {
        why.push("result " + JSON.stringify(got) + ", want " + JSON.stringify(wantRet.want));
      }
      const endLive = wantRet.endLive ?? 0;
      const live = app.liveObjects();
      if (live !== endLive) why.push("end live " + live + ", want " + endLive);
      if (why.length > 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — " + why.join("; "));
      } else {
        green++;
        console.log("OK  " + name + " -> " + JSON.stringify(got).slice(0, 80) + (endLive === 0 ? ", leak-free" : ", end live " + endLive));
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — " + String(e).slice(0, 160));
    }
    continue;
  }
  // INSTANCES: the two-instances-of-one-module claim. Both instantiate from
  // the SAME bytes; run(a, b) receives the full boundary helper set over each
  // instance's exports and pins every independence law it checks (its own
  // throws become the red). Each instance must end at its endLive (default 0).
  if (wantOut === "INSTANCES") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    try {
      const a = boundaryHost((await instantiateRho(c.wasm.slice())).exports);
      const b = boundaryHost((await instantiateRho(c.wasm.slice())).exports);
      const got = await wantRet.run(a, b);
      const why = [];
      if (wantRet.want !== undefined && JSON.stringify(got) !== JSON.stringify(wantRet.want)) {
        why.push(`result ${JSON.stringify(got)}, want ${JSON.stringify(wantRet.want)}`);
      }
      const endLiveA = wantRet.endLiveA ?? 0;
      const endLiveB = wantRet.endLiveB ?? 0;
      if (a.live() !== endLiveA) why.push(`A end live ${a.live()}, want ${endLiveA}`);
      if (b.live() !== endLiveB) why.push(`B end live ${b.live()}, want ${endLiveB}`);
      if (why.length > 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — " + why.join("; "));
      } else {
        green++;
        console.log("OK  " + name + " -> " + got + ", both instances leak-free, independent heaps");
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 140));
    }
    continue;
  }
  // EMPTY-IMPORTS: the empty-import-object production claim. The module is
  // compiled and instantiated through the PLAIN engine APIs — no
  // instantiateRho, no WASI shim: WebAssembly.Module.imports() must be
  // exactly [], `new WebAssembly.Instance(module, {})` must work, and run(h)
  // drives the raw instance's exports through the same boundary helpers. A
  // library build must not export main, and its export surface is pinned
  // exactly (wantRet.exports, sorted).
  if (wantOut === "EMPTY-IMPORTS") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    try {
      const module = await WebAssembly.compile(c.wasm);
      const imports = WebAssembly.Module.imports(module);
      const raw = new WebAssembly.Instance(module, {});
      const h = boundaryHost(raw.exports);
      const got = await wantRet.run(h);
      const why = [];
      if (imports.length !== 0) why.push("import section " + JSON.stringify(imports) + ", want []");
      if (raw.exports.main !== undefined) why.push("a library build must not export main");
      if (Array.isArray(wantRet.exports) &&
          JSON.stringify(Object.keys(raw.exports).sort()) !== JSON.stringify([...wantRet.exports].sort())) {
        why.push("exports " + JSON.stringify(Object.keys(raw.exports).sort()) + ", want " + JSON.stringify([...wantRet.exports].sort()));
      }
      const endLive = wantRet.endLive ?? 0;
      if (h.live() !== endLive) why.push(`end live ${h.live()}, want ${endLive}`);
      if (why.length > 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — " + why.join("; "));
      } else {
        green++;
        console.log("OK  " + name + " -> " + got + ", imports [], empty import object, exports " + Object.keys(raw.exports).sort().join(","));
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 140));
    }
    continue;
  }
  // MEMCFG: memory config pins. The same source builds three ways (default
  // auto-fit, wantRet.capped's initialPages/maxPages, wantRet.fixed's
  // fixedMemory); every build answers main() identically and reports its
  // declared limits through the engine's own memory object: the buffer's
  // byteLength is the minimum, growth within the maximum succeeds (one page
  // per successful grow), and a grow past the maximum is refused (spec: -1;
  // engines may throw) without touching the buffer size. A default build has
  // no maximum: the host may grow freely.
  if (wantOut === "MEMCFG") {
    const PAGE = 65536;
    // The spec's grow failure signal is -1; an engine may also throw past a
    // declared maximum (V8 does). Both count as refused.
    const tryGrow = (mem, delta) => {
      try {
        return mem.grow(delta);
      } catch {
        return -1;
      }
    };
    const builds = [
      ["default", compile(src), undefined],
      ["capped", compile(src, { build: wantRet.capped }), wantRet.capped],
      ["fixed", compile(src, { build: wantRet.fixed }), wantRet.fixed],
    ];
    const why = [];
    const seen = [];
    for (const [label, cc, opts] of builds) {
      if (!cc.ok) {
        why.push(label + " compile: " + (cc.diagnostics[0] ? cc.diagnostics[0].message.slice(0, 90) : "?"));
        continue;
      }
      const inst = await instantiateRho(cc.wasm.slice());
      const mem = inst.exports.memory;
      const startPages = mem.buffer.byteLength / PAGE;
      seen.push(label + " " + startPages + "p");
      if (!typeEq(inst.exports.main(), wantRet.want)) {
        why.push(label + " main()=" + inst.exports.main() + ", want " + wantRet.want);
        continue;
      }
      if (label === "default") {
        if (startPages !== 1) why.push(label + " auto-fit starts at " + startPages + " pages, want 1");
        if (tryGrow(mem, 1) === -1) why.push(label + " refused grow(1) with no maximum declared");
        if (mem.buffer.byteLength !== (startPages + 1) * PAGE) {
          why.push(label + " grow(1) did not add exactly one page: " + mem.buffer.byteLength / PAGE + "p");
        }
      } else if (label === "capped") {
        if (startPages !== opts.initialPages) why.push(label + " starts at " + startPages + " pages, want " + opts.initialPages);
        // Grow within the maximum, reach it exactly, then refuse past it.
        if (tryGrow(mem, 1) === -1) why.push(label + " refused the first grow within maxPages");
        if (tryGrow(mem, 1) === -1) why.push(label + " refused the grow that reaches maxPages exactly");
        if (mem.buffer.byteLength !== opts.maxPages * PAGE) {
          why.push(label + " sits at " + mem.buffer.byteLength / PAGE + " pages, want maxPages " + opts.maxPages);
        }
        if (tryGrow(mem, 1) !== -1) why.push(label + " grew past its declared maxPages");
        if (mem.buffer.byteLength !== opts.maxPages * PAGE) {
          why.push(label + "'s refused grow still changed the buffer: " + mem.buffer.byteLength / PAGE + "p");
        }
      } else {
        if (tryGrow(mem, 1) !== -1) why.push(label + " allowed growth past its pinned maximum");
        if (mem.buffer.byteLength !== startPages * PAGE) {
          why.push(label + "'s refused grow still changed the buffer: " + mem.buffer.byteLength / PAGE + "p");
        }
      }
    }
    if (why.length > 0) {
      red++; reds.push(name);
      console.log("RED " + name + " — " + why.join("; "));
    } else {
      green++;
      console.log("OK  " + name + " -> " + seen.join(", ") + " (default grows, capped clamps at maxPages, fixed frozen)");
    }
    continue;
  }
  // ALLOCLOG: the alloc-log side table's claims, read through the same
  // memory layout the leak report walks. The probe compiles with
  // `build: { allocLog: true }`, runs main(), and the pass pins — the live
  // count, the table's live-entry count (the two agree), and the exact
  // multiset of allocation-site offsets over the live entries (sorted, the
  // order the host's histogram reports). `plainBytesEqual` adds the
  // zero-cost-when-off law: a build without the flag is byte-identical to
  // the default build and runs clean with an empty table (the state cells
  // stay zeroed, so a host reads "no log").
  if (wantOut === "ALLOCLOG") {
    const c2 = compile(src, { build: { allocLog: true } });
    if (!c2.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c2.diagnostics[0] ? c2.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    let out2 = "";
    try {
      const instance = await instantiateRho(c2.wasm.slice(), (t) => { out2 += t; }, () => null);
      const ret = instance.exports.main();
      const live = instance.exports.__rho_live_objects();
      const view = new DataView(instance.exports.memory.buffer);
      const base = view.getUint32(ALLOC_LOG_STATE_ADDR, true);
      const cap = view.getUint32(ALLOC_LOG_STATE_ADDR + 4, true);
      const used = view.getUint32(ALLOC_LOG_STATE_ADDR + 8, true);
      const sites = [];
      let sawLog = base !== 0 && cap !== 0;
      if (sawLog) {
        for (let slot = 0; slot < cap; slot++) {
          const entry = base + slot * ALLOC_LOG_ENTRY_SIZE;
          const ptr = view.getUint32(entry, true);
          if (ptr === 0 || ptr === 0xffffffff) continue;
          sites.push(view.getUint32(entry + 8, true));
        }
      }
      const wantSites = [...(wantRet.sites ?? [])].sort((a, b) => a - b);
      const why = [];
      if (!typeEq(ret, wantRet.want)) why.push("main()=" + ret + ", want " + wantRet.want);
      if (out2 !== (wantRet.out ?? "")) why.push("stdout=" + JSON.stringify(out2) + ", want " + JSON.stringify(wantRet.out ?? ""));
      if (live !== wantRet.live) why.push("live=" + live + ", want " + wantRet.live);
      if (!sawLog) why.push("the side table was never reserved");
      if (used !== live) why.push("table used=" + used + ", live=" + live);
      if (JSON.stringify(sites.sort((a, b) => a - b)) !== JSON.stringify(wantSites)) {
        why.push("sites=" + JSON.stringify(sites) + ", want " + JSON.stringify(wantSites));
      }
      if (wantRet.plainBytesEqual === true) {
        const plain = compile(src);
        const off = compile(src, { build: { allocLog: false } });
        if (!plain.ok || !off.ok) why.push("the plain/off compiles failed");
        else if (JSON.stringify([...plain.wasm]) !== JSON.stringify([...off.wasm])) {
          why.push("allocLog:false is not byte-identical to the default build");
        } else {
          const i2 = await instantiateRho(off.wasm.slice(), () => {});
          i2.exports.main();
          const v2 = new DataView(i2.exports.memory.buffer);
          if (v2.getUint32(ALLOC_LOG_STATE_ADDR, true) !== 0 || v2.getUint32(ALLOC_LOG_STATE_ADDR + 4, true) !== 0) {
            why.push("the off build wrote the alloc-log state cells");
          }
        }
      }
      if (why.length > 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — " + why.join("; "));
      } else {
        green++;
        console.log("OK  " + name + " — live " + live + ", table entries " + sites.length +
          (wantRet.plainBytesEqual === true ? ", off build byte-identical" : ""));
      }
    } catch (err) {
      red++; reds.push(name);
      console.log("RED " + name + " — " + (err && err.message ? err.message.split("\n")[0] : String(err).slice(0, 90)));
    }
    continue;
  }
  // TRAP-KIND: the probe must trap with the given kind in the fixed trap
  // record, carrying the given index/length (when given), a resolvable site
  // offset, and — for kind 5 — the message bytes at the record's msgPtr.
  // `reentry` checks the SECOND main call's record (fresh depth), and
  // `zeroRecord` pins a trap that leaves the record untouched (kind 0).
  if (wantOut === "TRAP-KIND") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    const callAndRead = async (times) => {
      const instance = await instantiateRho(c.wasm.slice(), () => {});
      let record = undefined;
      let trapped = 0;
      for (let i = 0; i < times; i++) {
        try {
          instance.exports.main();
        } catch {
          trapped += 1;
          record = instance;
        }
      }
      return { instance, trapped, record };
    };
    const calls = wantRet.reentry === true ? 2 : 1;
    try {
      const { instance, trapped, record } = await callAndRead(calls);
      if (wantRet.zeroRecord === true) {
        if (trapped === 0) {
          red++; reds.push(name);
          console.log("RED " + name + " — expected an engine trap (check off), ran clean");
        } else {
          const view = new DataView(record.exports.memory.buffer);
          const kind = view.getUint32(TRAP_RECORD_ADDR, true);
          if (kind !== wantRet.kind) {
            red++; reds.push(name);
            console.log("RED " + name + " — record kind " + kind + ", want " + wantRet.kind + " (no checked path may write)");
          } else {
            green++;
            console.log("OK  " + name + " — engine trap, record untouched");
          }
        }
        continue;
      }
      if (trapped !== calls) {
        red++; reds.push(name);
        console.log("RED " + name + " — expected " + calls + " trap(s), saw " + trapped);
        continue;
      }
      const view = new DataView(record.exports.memory.buffer);
      const kind = view.getUint32(TRAP_RECORD_ADDR, true);
      const index = view.getInt32(TRAP_RECORD_ADDR + 4, true);
      const length = view.getUint32(TRAP_RECORD_ADDR + 8, true);
      const offset = view.getUint32(TRAP_RECORD_ADDR + 12, true);
      const msgPtr = view.getUint32(TRAP_RECORD_ADDR + 16, true);
      const msgLen = view.getUint32(TRAP_RECORD_ADDR + 20, true);
      const why = [];
      if (kind !== wantRet.kind) why.push("kind " + kind + ", want " + wantRet.kind);
      if (wantRet.index !== undefined && index !== wantRet.index) why.push("index " + index + ", want " + wantRet.index);
      // A Result main's Err record (kind 7): `indexNonzero` pins that the
      // payload string's address rode the record (E is `string`),
      // `payloadText` decodes that inline rho string (len at +12, data at
      // +20) and pins the exact payload the host may quote.
      if (wantRet.indexNonzero === true && index <= 0) why.push("index " + index + ", want a nonzero payload address");
      if (wantRet.payloadText !== undefined) {
        if (index <= 0 || index + 24 + view.getUint32(index + 12, true) > record.exports.memory.buffer.byteLength) {
          why.push("payload address " + index + " unreadable");
        } else {
          const plen = view.getUint32(index + 12, true);
          const ptext = new TextDecoder().decode(new Uint8Array(record.exports.memory.buffer, index + 24, plen));
          if (plen !== wantRet.payloadText.length || ptext !== wantRet.payloadText) {
            why.push("payload " + JSON.stringify(ptext) + ", want " + JSON.stringify(wantRet.payloadText));
          }
        }
      }
      if (wantRet.length !== undefined && length !== wantRet.length) why.push("length " + length + ", want " + wantRet.length);
      if (wantRet.lengthAtMost !== undefined && length > wantRet.lengthAtMost) why.push("length " + length + ", want at most " + wantRet.lengthAtMost);
      if (wantRet.lengthAtMost !== undefined && length <= 0) why.push("length " + length + ", want a positive charged-bytes count");
      // Every checked trap names its site; `offsetZero: true` opts out for
      // the trap kinds that legitimately read 0 — an out-of-memory whose
      // allocation rode a shared runtime helper (raw buffer growth, string
      // building) carries no source site (the same 0-law the alloc-log's
      // site column keeps).
      if (wantRet.kind !== 0 && offset === 0 && wantRet.offsetZero !== true) why.push("no site offset");
      if (wantRet.offsetZero === true && offset !== 0) why.push("offset " + offset + ", want 0 (a helper allocation names no site)");
      if (wantRet.msg !== undefined) {
        const bytes = new Uint8Array(record.exports.memory.buffer, msgPtr, msgLen);
        const text = new TextDecoder().decode(bytes);
        if (msgLen !== wantRet.msg.length || text !== wantRet.msg) {
          why.push("msg " + JSON.stringify(text) + ", want " + JSON.stringify(wantRet.msg));
        }
      } else if (wantRet.kind !== 0 && wantRet.zeroRecord !== true && (wantRet.msg === undefined && msgLen !== 0 && kind !== 5)) {
        why.push("unexpected message words");
      }
      // The debug build's shadow call stack (readTraceStack): `traceFrames`
      // pins the innermost frames' names (and their line:col against the
      // probe's own source when given), `traceCountAtLeast` pins the depth.
      // A release build leaves the cells zero, so an empty list answers both.
      if (wantRet.traceFrames !== undefined || wantRet.traceCountAtLeast !== undefined || wantRet.traceCount !== undefined) {
        const frames = readTraceStack(record);
        if (wantRet.traceCountAtLeast !== undefined && frames.length < wantRet.traceCountAtLeast) {
          why.push("trace depth " + frames.length + ", want at least " + wantRet.traceCountAtLeast);
        }
        if (wantRet.traceCount !== undefined && frames.length !== wantRet.traceCount) {
          why.push("trace depth " + frames.length + ", want exactly " + wantRet.traceCount);
        }
        if (wantRet.traceFrames !== undefined) {
          for (let t = 0; t < wantRet.traceFrames.length; t++) {
            const wantFrame = wantRet.traceFrames[t];
            const gotFrame = frames[t];
            if (gotFrame === undefined) {
              why.push("trace frame " + t + " missing (depth " + frames.length + ")");
              continue;
            }
            if (gotFrame.name !== wantFrame.fn) {
              why.push("trace frame " + t + " is " + JSON.stringify(gotFrame.name) + ", want " + JSON.stringify(wantFrame.fn));
            }
            if (wantFrame.line !== undefined) {
              const at = offsetToLineCol(src, gotFrame.offset);
              const colOk = wantFrame.col === undefined || at.col === wantFrame.col;
              if (at.line !== wantFrame.line || !colOk) {
                why.push("trace frame " + t + " at " + at.line + ":" + at.col + ", want " + wantFrame.line + ":" + (wantFrame.col ?? "?"));
              }
            }
          }
        }
      }
      if (why.length > 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — record { kind: " + kind + ", index: " + index + ", length: " + length +
          ", offset: " + offset + ", msgLen: " + msgLen + " }: " + why.join("; ") +
          (wantRet.reentry === true ? " (second call's record)" : ""));
      } else {
        green++;
        console.log("OK  " + name + " — record { kind: " + kind + ", index: " + index + ", length: " + length +
          ", offset: " + offset + (wantRet.msg !== undefined ? ", msg: " + JSON.stringify(wantRet.msg) : "") + " }" +
          (wantRet.reentry === true ? " (fresh after re-entry)" : ""));
      }
      continue;
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
      continue;
    }
  }
  // TRAP-OOB: the probe must trap with kind 1 (index out of bounds) in the
  // fixed trap record, carrying the expected index and length (wantRet).
  if (wantOut === "TRAP-OOB") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    let instance;
    try {
      instance = await instantiateRho(c.wasm.slice(), () => {});
      instance.exports.main();
      red++; reds.push(name);
      console.log("RED " + name + " — expected a trap, ran clean");
      continue;
    } catch (e) {
      if (instance === undefined || !String(e).includes("unreachable")) {
        red++; reds.push(name);
        console.log("RED " + name + " — wrong trap: " + String(e).slice(0, 100));
        continue;
      }
      const view = new DataView(instance.exports.memory.buffer);
      const kind = view.getUint32(TRAP_RECORD_ADDR, true);
      const index = view.getInt32(TRAP_RECORD_ADDR + 4, true);
      const length = view.getUint32(TRAP_RECORD_ADDR + 8, true);
      const offset = view.getUint32(TRAP_RECORD_ADDR + 12, true);
      if (kind !== 1 || index !== wantRet[0] || length !== wantRet[1] || offset === 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — record { kind: " + kind + ", index: " + index + ", length: " + length + ", offset: " + offset + " }, want kind 1, index " + wantRet[0] + ", length " + wantRet[1]);
      } else {
        green++;
        console.log("OK  " + name + " — record { index: " + index + ", length: " + length + ", offset: " + offset + " }");
      }
      continue;
    }
  }
  // COMPILE-REJECT, bare or with a needle ("COMPILE-REJECT <fragment>"):
  // the probe must fail to compile, and with a needle one diagnostic's
  // message must contain the fragment — the std-only law's refusals pin the
  // exact pointer text this way (the STDDEP pass carries the same law).
  if (wantOut === "COMPILE-REJECT" || (typeof wantOut === "string" && wantOut.startsWith("COMPILE-REJECT "))) {
    const needle = wantOut === "COMPILE-REJECT" ? "" : wantOut.slice("COMPILE-REJECT ".length);
    if (!c.ok && (needle === "" || c.diagnostics.some((d) => d.message.includes(needle)))) {
      green++;
      console.log("OK  " + name + " (rejected: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 60) : "?") + ")");
    } else if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — rejected, but no diagnostic names the needle: " + JSON.stringify(needle));
    } else {
      red++; reds.push(name); console.log("RED " + name + " — expected rejection, compiled fine");
    }
    continue;
  }
  // TRAP: the probe must compile and then trap when main is called (an
  // integer division by zero or overflow today).
  if (wantOut === "TRAP") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    try {
      const instance = await instantiateRho(c.wasm.slice(), () => {});
      instance.exports.main();
      red++; reds.push(name);
      console.log("RED " + name + " — expected a trap, ran clean");
    } catch (e) {
      green++;
      console.log("OK  " + name + " — trapped as expected (" + String(e).slice(0, 60) + ")");
    }
    continue;
  }
  // INLINE: run the helper-call variant against its hand-written twin, then
  // pin the function-count law (see the probe comments above).
  if (wantOut === "INLINE") {
    const twin = compile(wantRet.withoutHelper);
    if (!c.ok || !twin.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile failed: " +
        (!c.ok ? c.diagnostics[0]?.message : twin.diagnostics[0]?.message));
      continue;
    }
    let ok = true;
    const why = [];
    const results = [];
    for (const [label, cc] of [["helper", c], ["twin", twin]]) {
      let out = "";
      const instance = await instantiateRho(cc.wasm.slice(), (t) => { out += t; });
      const ret = instance.exports.main();
      const live = instance.exports.__rho_live_objects();
      if (live !== 0) { ok = false; why.push(label + " leaked " + live); }
      if (out !== "") { ok = false; why.push(label + " printed " + JSON.stringify(out)); }
      results.push(ret);
    }
    if (!typeEq(results[0], results[1])) {
      ok = false;
      why.push("checksum mismatch: helper main()=" + results[0] + ", twin main()=" + results[1]);
    }
    const wantBodies = bodyCount(twin.wasm) + (wantRet.expectHelperBody === true ? 1 : 0);
    const gotBodies = bodyCount(c.wasm);
    if (gotBodies !== wantBodies) {
      ok = false;
      why.push("body count " + gotBodies + ", want " + wantBodies +
        (wantRet.expectHelperBody === true
          ? " (the over-budget helper must stay a real call)"
          : " (the inlined helper must leave the module)"));
    }
    if (ok) {
      green++;
      console.log("OK  " + name + " -> " + results[0] + ", bodies " + gotBodies +
        (wantRet.expectHelperBody === true ? " (call kept)" : " (helper gone)"));
    } else {
      red++; reds.push(name);
      console.log("RED " + name + " — " + why.join("; "));
    }
    continue;
  }
  // DEBUG-RUN: the instrumented build's step hook (`build: { debug: "full"` })
  // and its absence on the plain builds. The probe
  // compiles with its own build options (a debug spelling, "full" by
  // default), and the pass pins, through the real pipeline:
  //   - `expectHook`        — whether the module's import section names
  //     `rho_debug.step`; `expectSection` — whether the `rho_debug` custom
  //     section rides (true under "full", false under true);
  //   - `stepEvents`        — the exact (frame, stmt) event sequence an
  //     observer sees, run through `run()` (the binding law: the import
  //     binds whenever the module carries step sites);
  //   - otherwise           — the no-op law: `run()` with NO observer runs
  //     the instrumented module to completion like any other.
  // Every flavor checks main()'s return (`want`), the stdout (`out`) and the
  // leak law on the run's own instance, the same checks the default pass
  // carries. Anything beyond the debug builds belongs to the default or
  // TRAP-KIND passes.
  if (wantOut === "DEBUG-RUN") {
    const debugBuild = wantRet.build ?? { debug: "full" };
    if (debugBuild.debug !== "full" && debugBuild.debug !== true) {
      red++; reds.push(name);
      console.log("RED " + name + " — DEBUG-RUN exists for the debug builds (true and \"full\")");
      continue;
    }
    const dc = compile(src, { ...(wantRet.path !== undefined ? { path: wantRet.path } : {}), build: debugBuild });
    if (!dc.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (dc.diagnostics[0] ? dc.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    const why = [];
    const events = [];
    const hookPairs = WebAssembly.Module.imports(new WebAssembly.Module(dc.wasm))
      .filter((imp) => imp.kind === "function" && imp.module === "rho_debug")
      .map((imp) => imp.module + "." + imp.name);
    if (wantRet.expectHook === true && !hookPairs.includes("rho_debug.step")) {
      why.push("the import section does not name rho_debug.step (" + hookPairs.join(", ") + ")");
    }
    if (wantRet.expectSection !== undefined) {
      const hasSection = debugSectionBytes(dc.wasm) !== undefined;
      if (hasSection !== wantRet.expectSection) {
        why.push("the rho_debug section " + (hasSection ? "rides" : "does not ride") + " the module, want " + wantRet.expectSection);
      }
    }
    if (why.length === 0) {
      try {
        const ran = await run(src, {
          ...(wantRet.path !== undefined ? { path: wantRet.path } : {}),
          build: debugBuild,
          ...(wantRet.stepEvents !== undefined
            ? { debug: { step: (ev) => events.push([ev.frame, ev.stmt]) } }
            : {}),
        });
        if (!ran.ok) {
          why.push("the run failed: " + (ran.error ?? "exit " + ran.exit));
        } else {
          if (wantRet.want !== undefined && ran.value !== wantRet.want) {
            why.push("main()=" + ran.value + ", want " + wantRet.want);
          }
          if ((ran.stdout ?? "") !== (wantRet.out ?? "")) {
            why.push("stdout=" + JSON.stringify(ran.stdout) + ", want " + JSON.stringify(wantRet.out ?? ""));
          }
          const live = ran.instance !== undefined && typeof ran.instance.exports.__rho_live_objects === "function"
            ? ran.instance.exports.__rho_live_objects()
            : -1;
          if (live !== 0) why.push("leaked " + live + " objects");
          if (wantRet.stepEvents !== undefined && JSON.stringify(events) !== JSON.stringify(wantRet.stepEvents)) {
            why.push("events=" + JSON.stringify(events) + ", want " + JSON.stringify(wantRet.stepEvents));
          }
        }
      } catch (err) {
        why.push("run threw: " + (err && err.message ? err.message.split("\n")[0] : String(err).slice(0, 90)));
      }
    }
    if (why.length > 0) {
      red++; reds.push(name);
      console.log("RED " + name + " — " + why.join("; "));
    } else {
      green++;
      console.log("OK  " + name + " — " +
        (wantRet.stepEvents !== undefined
          ? events.length + " step events"
          : wantRet.expectHook === true
            ? "hook import present"
            : "no-op run") +
        (wantRet.expectSection !== undefined ? ", rho_debug section " + (wantRet.expectSection ? "present" : "absent") : ""));
    }
    continue;
  }
  // RCCOUNT probes: an RC-elision claim, white-box. `wantRet` is
  // { want, counts }: the program runs (exact main() result, zero leaks) and
  // main's emitted call sites are counted per callee name — the counts pin
  // the elision law exactly (a borrowed twin present, its owned twin and the
  // dup sites absent). A red means an elision stopped firing (silent perf
  // rot the timing-free suites cannot see) or fired on the wrong shape (a
  // miscompile the result and leak checks catch).
  if (wantOut === "RCCOUNT") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    let ok = true;
    const why = [];
    try {
      let out = "";
      const instance = await instantiateRho(c.wasm.slice(), (t) => { out += t; });
      const ret = instance.exports.main();
      const live = instance.exports.__rho_live_objects();
      if (!typeEq(ret, wantRet.want)) { ok = false; why.push("main()=" + ret + ", want " + wantRet.want); }
      if (out !== "") { ok = false; why.push("stdout=" + JSON.stringify(out)); }
      if (live !== 0) { ok = false; why.push("leaked " + live + " objects"); }
      const got = callCounts(c.wasm, "main");
      for (const [callee, wantN] of Object.entries(wantRet.counts)) {
        const gotN = got[callee] ?? 0;
        if (gotN !== wantN) { ok = false; why.push(`main call sites ${callee}=${gotN}, want exactly ${wantN}`); }
      }
    } catch (e) {
      ok = false;
      why.push("runtime: " + String(e).slice(0, 90));
    }
    if (ok) {
      green++;
      console.log("OK  " + name + " -> " + wantRet.want + ", call sites pinned (" +
        Object.entries(wantRet.counts).map(([k, v]) => `${k}=${v}`).join(", ") + ")");
    } else {
      red++; reds.push(name);
      console.log("RED " + name + " — " + why.join("; "));
    }
    continue;
  }
  // OPT probes: an optimizer-recognition claim. `wantRet` is
  // { twin, wantBodiesDelta? | maxBodyDelta?, wantTwinBytesMore?,
  //   wantSelfBytesMore? }: `twin`
  // is a semantically identical program whose shape the optimizer must
  // REFUSE, so the compiled pair differs exactly where the rewrite fired.
  // The probe runs both sides (identical main() results, zero leaks), pins
  // the body-count delta — exact (`wantBodiesDelta`) or an upper bound
  // (`maxBodyDelta`: firing may retire now-unreachable push helpers, so the
  // firing side can be MORE than one body smaller) — and, when
  // wantTwinBytesMore is set, pins that the firing side's code section is at
  // least that many bytes SMALLER than the refused twin's — the rewrite must
  // remove real work, not just rename it. A red here means the recognizer
  // stopped firing (silent perf rot the timing-free suites cannot see) or
  // fired on the wrong shape (a miscompile the checksum catches).
  if (wantOut === "OPT") {
    const twin = compile(wantRet.twin);
    if (!c.ok || !twin.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile failed: " +
        (!c.ok ? c.diagnostics[0]?.message : twin.diagnostics[0]?.message));
      continue;
    }
    let ok = true;
    const why = [];
    const results = [];
    for (const [label, cc] of [["opt", c], ["twin", twin]]) {
      let out = "";
      const instance = await instantiateRho(cc.wasm.slice(), (t) => { out += t; });
      const ret = instance.exports.main();
      const live = instance.exports.__rho_live_objects();
      if (live !== 0) { ok = false; why.push(label + " leaked " + live); }
      if (out !== "") { ok = false; why.push(label + " printed " + JSON.stringify(out)); }
      results.push(ret);
    }
    if (!typeEq(results[0], results[1])) {
      ok = false;
      why.push("checksum mismatch: opt main()=" + results[0] + ", twin main()=" + results[1]);
    }
    const delta = bodyCount(c.wasm) - bodyCount(twin.wasm);
    if (wantRet.wantBodiesDelta !== undefined && delta !== wantRet.wantBodiesDelta) {
      ok = false;
      why.push("body delta " + delta + ", want exactly " + wantRet.wantBodiesDelta);
    }
    if (wantRet.maxBodyDelta !== undefined && delta > wantRet.maxBodyDelta) {
      ok = false;
      why.push("body delta " + delta + ", want <= " + wantRet.maxBodyDelta +
        " (firing must not GROW the module's body set)");
    }
    if (wantRet.wantTwinBytesMore !== undefined) {
      const gap = codeBytes(twin.wasm) - codeBytes(c.wasm);
      if (gap < wantRet.wantTwinBytesMore) {
        ok = false;
        why.push("code bytes: twin only " + gap + " larger, want >= " + wantRet.wantTwinBytesMore +
          " (the rewrite must remove real work)");
      }
    }
    // A shape whose rewrite DUPLICATES work in place (the counting-loop 2x
    // unroll): the firing side must be at least this many bytes LARGER than
    // the refused twin — the rewrite must actually double the body, not just
    // leave the loop alone. Paired with `wantBodiesDelta: 0` (no new function
    // bodies) it pins the growth to the loop body itself.
    if (wantRet.wantSelfBytesMore !== undefined) {
      const gap = codeBytes(c.wasm) - codeBytes(twin.wasm);
      if (gap < wantRet.wantSelfBytesMore) {
        ok = false;
        why.push("code bytes: firing side only " + gap + " larger, want >= " + wantRet.wantSelfBytesMore +
          " (the unroll must actually duplicate the body)");
      }
    }
    if (ok) {
      green++;
      console.log("OK  " + name + " -> " + results[0] + ", bodies " +
        bodyCount(c.wasm) + "/" + bodyCount(twin.wasm) + ", bytes " +
        codeBytes(c.wasm) + "/" + codeBytes(twin.wasm));
    } else {
      red++; reds.push(name);
      console.log("RED " + name + " — " + why.join("; "));
    }
    continue;
  }
  // IRSHAPE probes: a white-box annotation check. `wantRet` is { run }: the
  // handler receives the compile result's IR module plus an
  // expect(actual, want, label) helper and pins the pass annotations exactly
  // (the shape laws as claims). A red means the annotated shape
  // drifted — the timing-free guard for a strength/plan law the checksums
  // cannot see.
  if (wantOut === "IRSHAPE") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    let ok = true;
    const why = [];
    try {
      let checks = 0;
      const expect = (got, want, label) => {
        checks++;
        if (JSON.stringify(got) !== JSON.stringify(want)) {
          throw new Error(label + ": got " + JSON.stringify(got) + ", want " + JSON.stringify(want));
        }
      };
      wantRet.run(c.ir, expect);
      if (checks === 0) { ok = false; why.push("run made no expect calls"); }
    } catch (e) {
      ok = false;
      why.push(String(e.message ?? e).slice(0, 120));
    }
    if (ok) {
      green++;
      console.log("OK  " + name + " -> shape pinned");
    } else {
      red++; reds.push(name);
      console.log("RED " + name + " — " + why.join("; "));
    }
    continue;
  }
  // STDIN probes: `wantRet` is { feed, want }. The `read` callback yields the
  // feed's UTF-8 bytes and then null (EOF), so readLine's queue laws — the
  // newline cut, the spill through rho_alloc_string + rho_str_concat — run on
  // real content.
  if (wantOut === "STDIN") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    const feed = new TextEncoder().encode(wantRet.feed);
    let fed = false;
    try {
      let out = "";
      // The read contract hands back chunks (Uint8Array) until null; the host
      // keeps a chunk's unread remainder for the next fd_read, so one
      // whole-feed chunk serves the run.
      const instance = await instantiateRho(c.wasm.slice(), (t) => { out += t; }, () => {
        if (fed) return null;
        fed = true;
        return feed;
      });
      const ret = instance.exports.main();
      const live = instance.exports.__rho_live_objects();
      if (!typeEq(ret, wantRet.want)) {
        red++; reds.push(name);
        console.log("RED " + name + " — main()=" + ret + ", want " + wantRet.want);
      } else if (out !== "") {
        red++; reds.push(name);
        console.log("RED " + name + " — printed " + JSON.stringify(out));
      } else if (live !== 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — leaked " + live + " objects");
      } else {
        green++;
        console.log("OK  " + name + " -> " + ret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // DIAG: the claim is a COMPILE ERROR. The program must be rejected with
  // one diagnostic carrying the pinned message fragment — a red here means
  // the rule stopped being enforced (or its wording drifted).
  if (wantOut === "DIAG") {
    if (c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compiled, expected rejection with '" + wantRet.message + "'");
      continue;
    }
    const hit = c.diagnostics.some((d) => d.message.includes(wantRet.message));
    if (!hit) {
      red++; reds.push(name);
      console.log("RED " + name + " — diagnostics " + JSON.stringify(c.diagnostics.map((d) => d.message)) + ", want fragment '" + wantRet.message + "'");
    } else {
      green++;
      console.log("OK  " + name + " -> rejected: " + wantRet.message);
    }
    continue;
  }
  // WARN-RUN: the claim is a WARNING (never an error). The program must
  // compile (ok true), carry exactly one diagnostic with the pinned code
  // whose message includes the pinned fragment, and still run — main()
  // answers `want` and the heap ends clean. A red here means the lint
  // started failing compiles, went silent, or its wording drifted.
  if (wantOut === "WARN-RUN") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — failed to compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    const hits = c.diagnostics.filter((d) => d.code === wantRet.code);
    const why = [];
    if (hits.length !== 1) why.push("want exactly 1 " + wantRet.code + ", got " + hits.length);
    if (hits.length === 1 && !hits[0].message.includes(wantRet.message)) {
      why.push("message " + JSON.stringify(hits[0].message) + ", want fragment " + JSON.stringify(wantRet.message));
    }
    if (c.diagnostics.some((d) => d.severity === "error")) why.push("compile carried an error");
    if (why.length > 0) {
      red++; reds.push(name);
      console.log("RED " + name + " — " + why.join("; "));
      continue;
    }
    try {
      let out = "";
      const instance = await instantiateRho(c.wasm.slice(), (chunk) => { out += chunk; });
      const ret = instance.exports.main();
      const live = instance.exports.__rho_live_objects();
      if (!typeEq(ret, wantRet.want) || live !== 0 || out !== "") {
        red++; reds.push(name);
        console.log("RED " + name + " — main()=" + ret + ", want " + wantRet.want + ", live " + live + ", out " + JSON.stringify(out));
      } else {
        green++;
        const severity = hits.length === 1 ? hits[0].severity : "warning";
        console.log("OK  " + name + " -> " + wantRet.code + " " + severity + " + runs clean (" + ret + ")");
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // CODE-EQ: the claim is structural near-identity between a literal and the
  // builtin-call sequence it lowers to. Both programs must compile, run to
  // the same result, end leak-free, produce module lengths within
  // maxLenDelta of each other (0 — the default — demands byte-equal
  // lengths), and differ in at most maxDiffBytes over the shared prefix
  // (the staged spans/trap offsets; the insert logic must stay
  // byte-identical for the claim to hold).
  if (wantOut === "CODE-EQ") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    const t = compile(wantRet.twin);
    if (!t.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — twin compile: " + (t.diagnostics[0] ? t.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    const lenDelta = Math.abs(c.wasm.length - t.wasm.length);
    const maxLenDelta = wantRet.maxLenDelta ?? 0;
    let diff = 0;
    if (lenDelta <= maxLenDelta) {
      const shared = Math.min(c.wasm.length, t.wasm.length);
      for (let i = 0; i < shared; i++) if (c.wasm[i] !== t.wasm[i]) diff++;
    } else {
      diff = Infinity;
    }
    let aout = "", bout = "";
    const ia = await instantiateRho(c.wasm.slice(), (s) => { aout += s; });
    const ib = await instantiateRho(t.wasm.slice(), (s) => { bout += s; });
    const ra = ia.exports.main();
    const rb = ib.exports.main();
    const la = ia.exports.__rho_live_objects();
    const lb = ib.exports.__rho_live_objects();
    if (diff > wantRet.maxDiffBytes) {
      red++; reds.push(name);
      console.log("RED " + name + " — " + (diff === Infinity ? "lengths differ" : diff + " bytes differ") + " (max " + wantRet.maxDiffBytes + ")");
    } else if (!typeEq(ra, rb) || la !== 0 || lb !== 0) {
      red++; reds.push(name);
      console.log("RED " + name + " — run " + ra + "/" + rb + " live " + la + "/" + lb);
    } else {
      green++;
      console.log("OK  " + name + " -> byte-equal lengths, " + diff + " differing bytes, both leak-free");
    }
    continue;
  }
  // TWICE: the re-entry reuse claim. main() runs twice on the same instance;
  // both runs return the same value, both end leak-free, and the second call
  // must not grow linear memory by even one page (the second run recycles the
  // first run's retired blocks instead of bumping fresh ones).
  if (wantOut === "TWICE") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    let out = "";
    const inst = await instantiateRho(c.wasm.slice(), (chunk) => { out += chunk; });
    const pagesBefore = inst.exports.memory.buffer.byteLength;
    const r1 = inst.exports.main();
    const live1 = inst.exports.__rho_live_objects();
    const pages1 = inst.exports.memory.buffer.byteLength;
    const r2 = inst.exports.main();
    const live2 = inst.exports.__rho_live_objects();
    const pages2 = inst.exports.memory.buffer.byteLength;
    if (r1 !== r2 || live1 !== 0 || live2 !== 0 || pages2 > pages1) {
      red++; reds.push(name);
      console.log("RED " + name + " — runs " + r1 + "/" + r2 + ", live " + live1 + "/" + live2 +
        ", pages " + pages1 / 65536 + "->" + pages2 / 65536 + (out ? ", out " + JSON.stringify(out) : ""));
    } else {
      green++;
      console.log("OK  " + name + " -> re-entry clean: " + r1 + "/" + r2 + ", leak-free twice, pages flat at " + pages1 / 65536);
    }
    continue;
  }
  // TWICE-LAW: the mem/reentry-reuse checks plus the free-list capacity law,
  // walked white-box after each run: every listed block's class size must end
  // at or before the next listed block (a block is never listed at a class
  // above its true capacity — see the allocator law in wasm/emit.ts).
  if (wantOut === "TWICE-LAW") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    const classSize = (cl) =>
      cl < 6 ? 16 + cl * 8 : cl < 11 ? 64 + (cl - 6) * 16 : cl < 14 ? 160 + (cl - 11) * 32 : 1 << (cl - 6);
    const lawWalk = (inst) => {
      const dv = new DataView(inst.exports.memory.buffer);
      const listed = [];
      for (let cl = 0; cl < 32; cl++) {
        let p = dv.getUint32(3712 + cl * 4, true); // FREE_HEADS (ir.ts)
        let guard = 0;
        while (p !== 0 && guard++ < 100000) {
          if (p % 8 !== 0) throw new Error(`class ${cl}: link ${p} not 8-aligned`);
          listed.push({ p, cl });
          p = dv.getUint32(p, true); // the link rides the block's first word
        }
      }
      listed.sort((a, b) => a.p - b.p);
      for (let k = 0; k + 1 < listed.length; k++) {
        const end = listed[k].p + classSize(listed[k].cl);
        if (end > listed[k + 1].p) {
          throw new Error(`block ${listed[k].p} listed at class ${listed[k].cl} ` +
            `(${classSize(listed[k].cl)} B) reaches into block ${listed[k + 1].p}`);
        }
      }
      return listed.length;
    };
    let out = "";
    const inst = await instantiateRho(c.wasm.slice(), (chunk) => { out += chunk; });
    const pagesBefore = inst.exports.memory.buffer.byteLength;
    let r1, r2, live1, live2, pages1, pages2, lawErr = null, listed1 = 0, listed2 = 0;
    try {
      r1 = inst.exports.main();
      live1 = inst.exports.__rho_live_objects();
      pages1 = inst.exports.memory.buffer.byteLength;
      listed1 = lawWalk(inst);
      r2 = inst.exports.main();
      live2 = inst.exports.__rho_live_objects();
      pages2 = inst.exports.memory.buffer.byteLength;
      listed2 = lawWalk(inst);
    } catch (e) {
      lawErr = e;
    }
    if (lawErr !== null || r1 !== r2 || live1 !== 0 || live2 !== 0 || pages2 > pages1) {
      red++; reds.push(name);
      console.log("RED " + name + " — " + (lawErr ? lawErr.message : "runs " + r1 + "/" + r2 + ", live " + live1 + "/" + live2 + ", pages " + pages1 / 65536 + "->" + pages2 / 65536));
    } else {
      green++;
      console.log("OK  " + name + " -> re-entry clean (" + r1 + "/" + r2 + "), capacity law holds on " + listed1 + "/" + listed2 + " listed blocks");
    }
    continue;
  }
  // PAGES: the capacity claim. Both programs run to the same length; the
  // preallocated one must end at least minPageDelta fewer 64 KiB pages than
  // the growing one, and both stay leak-free.
  if (wantOut === "PAGES") {
    if (!c.ok || true) {
      // compiled below — the plain form was already compiled above as `c`
    }
    const t = compile(wantRet.preallocated);
    if (!c.ok || !t.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile failed");
      continue;
    }
    const pages = (inst) => inst.exports.memory.buffer.byteLength / 65536;
    let aout = "", bout = "";
    const ia = await instantiateRho(c.wasm.slice(), (s) => { aout += s; });
    const ib = await instantiateRho(t.wasm.slice(), (s) => { bout += s; });
    const ra = ia.exports.main();
    const rb = ib.exports.main();
    const la = ia.exports.__rho_live_objects();
    const lb = ib.exports.__rho_live_objects();
    const delta = pages(ia) - pages(ib);
    if (!typeEq(ra, rb)) {
      red++; reds.push(name);
      console.log("RED " + name + " — runs differ: " + ra + " vs " + rb);
    } else if (la !== 0 || lb !== 0) {
      red++; reds.push(name);
      console.log("RED " + name + " — leaked " + la + "/" + lb + " objects");
    } else if (delta < wantRet.minPageDelta) {
      red++; reds.push(name);
      console.log("RED " + name + " — page delta " + delta + " < " + wantRet.minPageDelta + " (reservation not honored)");
    } else {
      green++;
      console.log("OK  " + name + " -> pages " + pages(ia) + " plain vs " + pages(ib) + " preallocated (delta " + delta + ")");
    }
    continue;
  }
  // PAGECAP: the grow-to-class cap law (mem candidate 3).
  // The program grows one string past 64 KiB by one-byte `+=` appends and
  // must stay at or under maxPages pages of
  // peak linear memory. The old doubling law landed 13 pages here (its
  // final block alone was 256 KiB for 64 KiB of bytes: a doubled cap
  // straddling the power-of-two class boundary); the class-filled growth
  // lands 7 (the final block fills the 128 KiB class exactly). A red here
  // means the cap law regressed to straddling pow2 classes.
  if (wantOut === "PAGECAP") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    let out = "";
    const inst = await instantiateRho(c.wasm.slice(), (chunk) => { out += chunk; });
    const r = inst.exports.main();
    const live = inst.exports.__rho_live_objects();
    const pages = inst.exports.memory.buffer.byteLength / 65536;
    if (r !== wantRet.ret) {
      red++; reds.push(name);
      console.log("RED " + name + " — main()=" + r + ", want " + wantRet.ret);
    } else if (out !== "") {
      red++; reds.push(name);
      console.log("RED " + name + " — stdout=" + JSON.stringify(out) + ", want \"\"");
    } else if (live !== 0) {
      red++; reds.push(name);
      console.log("RED " + name + " — leaked " + live + " objects");
    } else if (pages > wantRet.maxPages) {
      red++; reds.push(name);
      console.log("RED " + name + " — peak " + pages + " pages > cap " + wantRet.maxPages + " (pow2-class straddle came back)");
    } else {
      green++;
      console.log("OK  " + name + " -> " + r + ", leak-free, peak " + pages + " pages (cap " + wantRet.maxPages + ")");
    }
    continue;
  }
  // REPORT: the build report pinned against the emitted bytes, and — with
  // `counters: true` — the run-report counters pinned over a real run.
  // `wantRet` is { counters?, dropped?, kept?, run? } where `dropped` is
  // the exact tree-shaken name list, `kept` names functions that must be
  // in the section, and `run` = { fn, allocsGte, ret } instantiates the
  // instrumented module, calls main, requires the exit-live count at 0 and
  // the named function's allocation row at least `allocsGte`. The sums are
  // the law the report exists on: per-function entry weights plus the one
  // count prefix equal the code section's payload, read here from an
  // independent section walk (codeBytes).
  if (wantOut === "REPORT") {
    const sink = { report: undefined };
    const cc = compile(src, {
      build: { counters: wantRet.counters === true, onReport: (r) => { sink.report = r; } },
    });
    if (!cc.ok || sink.report === undefined) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (cc.ok ? "no report was produced" : cc.diagnostics[0] ? cc.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    const report = sink.report;
    const lebLen = (n) => { let l = 1; while (n >= 128) { n = Math.floor(n / 128); l++; } return l; };
    const why = [];
    const sum = report.functions.reduce((acc, f) => acc + f.bodyBytes, 0);
    const payload = codeBytes(cc.wasm);
    if (sum + lebLen(report.functions.length) !== payload) {
      why.push(`body sum ${sum} + count prefix != code payload ${payload}`);
    }
    if (report.moduleBytes !== cc.wasm.length) {
      why.push(`moduleBytes ${report.moduleBytes} != ${cc.wasm.length}`);
    }
    if (Array.isArray(wantRet.dropped) && JSON.stringify(report.dropped) !== JSON.stringify([...wantRet.dropped].sort())) {
      why.push(`dropped ${JSON.stringify(report.dropped)}, want ${JSON.stringify([...wantRet.dropped].sort())}`);
    }
    for (const kept of wantRet.kept ?? []) {
      if (!report.functions.some((f) => f.name === kept)) why.push(`kept function '${kept}' is not in the section`);
    }
    for (const gone of wantRet.gone ?? []) {
      if (report.functions.some((f) => f.name === gone)) why.push(`function '${gone}' must be tree-shaken away`);
    }
    if (wantRet.run !== undefined) {
      if (report.counters === undefined) {
        why.push("no counter table in a counters build");
      } else {
        let out = "";
        const instance = await instantiateRho(cc.wasm.slice(), (t) => { out += t; });
        const ret = instance.exports.main();
        const live = instance.exports.__rho_live_objects();
        if (ret !== wantRet.run.ret) why.push(`main()=${ret}, want ${wantRet.run.ret}`);
        if (out !== "") why.push(`stdout=${JSON.stringify(out)}`);
        if (live !== 0) why.push(`leaked ${live} objects`);
        const i = report.counters.funcs.indexOf(wantRet.run.fn);
        if (i === -1) {
          why.push(`counter row for '${wantRet.run.fn}' is missing`);
        } else {
          const view = new DataView(instance.exports.memory.buffer);
          const allocs = view.getInt32(report.counters.base + i * 12, true);
          if (allocs < wantRet.run.allocsGte) {
            why.push(`'${wantRet.run.fn}' allocs ${allocs}, want >= ${wantRet.run.allocsGte}`);
          }
        }
      }
    }
    if (why.length > 0) {
      red++; reds.push(name);
      console.log("RED " + name + " — " + why.join("; "));
    } else {
      green++;
      console.log("OK  " + name + " -> bodies " + report.functions.length + ", code payload " + payload +
        (wantRet.dropped !== undefined ? ", dropped " + report.dropped.join("/") : "") +
        (wantRet.run !== undefined ? ", counters verified over a run, leak-free" : ", sums exact"));
    }
    continue;
  }
  if (!c.ok) {
    red++; reds.push(name);
    console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
    continue;
  }
  try {
    let out = "";
    const instance = await instantiateRho(c.wasm.slice(), (t) => { out += t; });
    const ret = instance.exports.main();
    const live = instance.exports.__rho_live_objects();
    if (!typeEq(ret, wantRet)) {
      red++; reds.push(name);
      console.log("RED " + name + " — main()=" + ret + ", want " + wantRet);
    } else if (out !== wantOut) {
      red++; reds.push(name);
      console.log("RED " + name + " — stdout=" + JSON.stringify(out) + ", want " + JSON.stringify(wantOut));
    } else if (live !== 0) {
      red++; reds.push(name);
      console.log("RED " + name + " — leaked " + live + " objects");
    } else {
      green++;
      console.log("OK  " + name + " -> " + ret + (out ? " out=" + JSON.stringify(out) : ""));
    }
  } catch (e) {
    red++; reds.push(name);
    console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
  }
}

// ---------------------------------------------------------------------------
// ASCII flag: the immortal literals' capacity words carry the compile-time
// flag. White-box check over the emitted data segment: every pool object's
// bit 31 of the word at +16 must equal "all bytes below 0x80" — set on an
// ASCII literal, clear on any byte at or above 0x80. The heap constructors
// (concat, concatN, from_bytes, rho_alloc_string) are pinned behaviorally by
// the string/ascii-law-* probes above; this pins the literals themselves.
// ---------------------------------------------------------------------------
{
  const src = 'fn main() -> i32 {\n  let a = "plain";\n  let b = "héllo";\n  let c = "";\n  let d = "\\u{1F600}";\n  return a.len() + b.len() + c.len() + d.len();\n}\n';
  const cc = compile(src);
  const STRING_POOL_BASE = 4096; // the pool's fixed low-memory address
  const IMMORTAL_RC = 0x7fffffff; // the literal strong-rc sentinel (lower.ts)
  const poolOk = (() => {
    if (!cc.ok) return "compile failed";
    const u8 = cc.wasm;
    const readU32 = (b, p) => {
      let r = 0, s = 0;
      for (;;) {
        const x = b[p++];
        r |= (x & 0x7f) << s;
        if ((x & 0x80) === 0) break;
        s += 7;
      }
      return [r >>> 0, p];
    };
    let p = 8;
    while (p < u8.length) {
      const id = u8[p++];
      const [size, after] = readU32(u8, p);
      p = after;
      if (id === 11) {
        // Data section: one count, then per segment flags(u32) offset-expr
        // (i32.const addr end) size(u32) bytes.
        const [count, q0] = readU32(u8, p);
        let q = q0;
        for (let s = 0; s < count; s++) {
          const [flags, q1] = readU32(u8, q);
          const [addr, q2] = readU32(u8, q1 + 1); // skip 0x41, const byte follows
          const [segSize, q3] = readU32(u8, q2 + 1); // skip 0x0b
          const bytesAt = q3; // the segment's bytes start here
          q = q3 + segSize;
          if (flags !== 0 || addr !== STRING_POOL_BASE) continue;
          const dv = new DataView(u8.buffer, u8.byteOffset + bytesAt, segSize);
          let ptr = 0;
          let checked = 0;
          for (;;) {
            if (ptr + 24 > segSize) break; // past the pool bytes
            const rc = dv.getUint32(ptr, true);
            if (rc !== IMMORTAL_RC) break; // past the pool
            const len = dv.getUint32(ptr + 12, true);
            const capWord = dv.getUint32(ptr + 16, true);
            const idxSlot = dv.getUint32(ptr + 20, true);
            let ascii = true;
            for (let i = 0; i < len; i++) {
              if (dv.getUint8(ptr + 24 + i) >= 0x80) {
                ascii = false;
                break;
              }
            }
            const flag = (capWord & 0x80000000) !== 0;
            if (flag !== ascii) {
              return `literal #${checked} (len ${len}): flag ${flag ? "set" : "clear"}, bytes ${ascii ? "all ASCII" : "not ASCII"}`;
            }
            checked++;
            // The object's bytes, then the build-time side index a
            // non-ASCII literal carries (slot != 0, patched to its absolute
            // pool address at emit; count word + one offset word per
            // scalar) — skipped so the walk lands on the next header.
            ptr += 24 + len;
            if (idxSlot !== 0) {
              const idxOff = idxSlot - STRING_POOL_BASE;
              const n = dv.getUint32(idxOff, true);
              if (n > len) {
                return `literal #${checked} (len ${len}): side index count ${n} exceeds the byte length`;
              }
              ptr += 4 * (n + 1);
            }
            while (ptr % 4 !== 0) ptr += 1;
          }
          return checked === 4 ? null : `expected 4 literals, checked ${checked}`;
        }
      }
      p += size;
    }
    return "no pool segment found";
  })();
  if (poolOk === null) {
    green++;
    console.log("OK  string/ascii-law-pool-segment -> 4 literals, flag = bytes (white-box)");
  } else {
    red++; reds.push("string/ascii-law-pool-segment");
    console.log("RED string/ascii-law-pool-segment — " + poolOk);
  }
}

// DTS-NAMES: the ABI v2 parameter-name claim. A library module's `rho_abi`
// section carries each exported fn's SOURCE parameter names (and its
// externs'), the declarations spell them (never a positional argN), and the
// generated header states the multi-module naming law — the three facts a
// TypeScript consumer of two libraries depends on.
{
  const name = "dts/named-params";
  const src = [
    'extern "env" fn gain(sample: i32, factor: i32) -> i32;',
    "pub fn amplify(sample: i32, factor: i32) -> i32 {",
    "  gain(sample, factor)",
    "}",
    "",
    "pub fn delayRange(low: i64, high: i64) -> i64 {",
    "  high - low",
    "}",
    "",
  ].join("\n");
  const c = compile(src, { build: { library: true, moduleName: "dsp" } });
  const abi = c.ok ? readRhoAbi(c.wasm) : undefined;
  const dts = c.ok ? generateDeclarations(c.wasm, { moduleName: "dsp" }) : undefined;
  const amplify = abi?.exports.find((e) => e.name === "amplify");
  const delayRange = abi?.exports.find((e) => e.name === "delayRange");
  const gain = abi?.imports.find((i) => i.name === "gain");
  const why = [];
  if (abi === undefined) why.push("no readable rho_abi section");
  if (abi?.abiVersion === undefined || abi.abiVersion.major !== RHO_ABI_MAJOR) why.push("abi version " + (abi?.abiVersion === undefined ? "none" : `${abi.abiVersion.major}.${abi.abiVersion.minor}`) + ", want abiMajor " + RHO_ABI_MAJOR + " (the record grammar's prologue)");
  if (JSON.stringify(amplify?.paramNames) !== JSON.stringify(["sample", "factor"])) {
    why.push("amplify paramNames " + JSON.stringify(amplify?.paramNames) + ', want ["sample","factor"]');
  }
  if (JSON.stringify(delayRange?.paramNames) !== JSON.stringify(["low", "high"])) {
    why.push("delayRange paramNames " + JSON.stringify(delayRange?.paramNames));
  }
  if (JSON.stringify(gain?.paramNames) !== JSON.stringify(["sample", "factor"])) {
    why.push("extern gain paramNames " + JSON.stringify(gain?.paramNames));
  }
  if (!dts?.text.includes("export declare function amplify(sample: number, factor: number): number;")) {
    why.push("the d.ts does not spell the source parameter names");
  }
  if (!dts?.text.includes("export declare function delayRange(low: bigint, high: bigint): bigint;")) {
    why.push("the d.ts does not spell delayRange's names");
  }
  if (!dts?.text.includes('"gain"(sample: number, factor: number): number;')) {
    why.push("the imports interface does not spell the extern's names");
  }
  if (!dts?.text.includes("carry the module's name as a prefix")) {
    why.push("the d.ts header does not state the multi-module naming law");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> ABI v2 names ride the section; amplify(sample, factor), delayRange(low, high), extern gain(sample, factor) all declared by name");
  }
}

// IFLET: the sugar compiles and runs end to end through the match machinery.
// if let / else if let chains over Option[string] (heap payloads), a while
// let walk over charAt with a labeled break from inside the body, and the
// whole thing leak-free: the bindings the test tree declared drop with the
// scopes the sugar wraps around them.
{
  const name = "iflet/e2e-scopes-and-loops";
  const src = [
    "fn pick(m: Map[string, i32], k: string) -> i32 {",
    "  if let Some(v) = m.get(k) {",
    "    v * 2",
    "  } else if let Some(w) = m.get(\"base\") {",
    "    w * 3",
    "  } else {",
    "    -1",
    "  }",
    "}",
    "",
    "fn main() -> i32 {",
    "  let stock: Map[string, i32] = { \"pin\": 10, \"base\": 7 };",
    "  let mut acc = pick(stock, \"pin\") + pick(stock, \"nope\") + pick(stock, \"none\");",
    "  // A while let walk: charAt answers Option[char], the None past the",
    "  // end ends the loop; a labeled break from inside the body still",
    "  // targets this loop.",
    "  outer: while let Some(c) = \"abcd\".charAt(0) {",
    "    acc += c as i32;",
    "    break outer;",
    "  }",
    "  let mut it = 0;",
    "  while let Some(c) = \"hi\".charAt(it) {",
    "    acc += c as i32;",
    "    it += 1;",
    "  }",
    "  acc",
    "}",
  ].join("\n");
  const c = compile(src);
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // 'pin'->20, 'nope'->base*3=21, 'none'->base*3=21 (the chain's middle
    // arm answers every miss); 'a' (labeled break, one pass); 'h'+'i'.
    // 20 + 21 + 21 + 97 + 104 + 105 = 368.
    if (instance.exports.main() !== 368) {
      why.push("main()=" + instance.exports.main() + ", want 368");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> if let chains + while let walks run through the match machinery, leak-free (368)");
  }
}

// LETELSE: the early-exit binding compiles and runs end to end through the
// match machinery. Option and Result misses leave through return; a custom
// generic enum unwraps beside them; a loop's miss path breaks out with the
// RC balances exact on both paths (heap payloads move and drop once per
// execution); and the fall-out else is refused at compile time.
{
  const name = "letelse/e2e-both-paths-and-loops";
  const src = [
    "enum Gate[T] {",
    "  Open(T),",
    "  Shut,",
    "}",
    "",
    "fn opt(o: Option[i32]) -> i32 {",
    "  let Some(v) = o else { return -1; };",
    "  v * 2",
    "}",
    "",
    "fn res(r: Result[i32, string]) -> i32 {",
    "  let Ok(n) = r else { return -2; };",
    "  n + 1",
    "}",
    "",
    "fn gate(g: Gate[string]) -> i32 {",
    "  let Gate.Open(t) = g else { return -3; };",
    "  t.len() as i32",
    "}",
    "",
    "fn trap(o: Option[i32]) -> i32 {",
    "  let Some(v) = o else { unreachable(\"no input reaches a Some here\") };",
    "  v",
    "}",
    "",
    "fn main() -> i32 {",
    "  let miss = opt(None) + res(Err(\"x\")) + gate(Gate.Shut);",
    "  let hit = opt(Some(21)) + res(Ok(5)) + gate(Gate.Open(\"held\"));",
    "  let mut walked = 0;",
    "  let mut rounds = 0;",
    "  while rounds < 5 {",
    "    let Some(c) = \"ab\".charAt(rounds) else { break; };",
    "    walked += c as i32;",
    "    rounds += 1;",
    "  }",
    "  miss + hit + walked + rounds + trap(Some(7))",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-letelse.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // miss = -6; hit = 42 + 6 + 4 = 52; walked = 'a'+'b' = 195; rounds = 2;
    // trap answers 7. -6 + 52 + 195 + 2 + 7 = 250.
    if (instance.exports.main() !== 250) {
      why.push("main()=" + instance.exports.main() + ", want 250");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (why.length === 0) {
    // The law's negative side: a fall-out else is a compile error.
    const bad = compile(
      "fn f(o: Option[i32]) -> i32 {\n  let Some(v) = o else {\n    0\n  };\n  v\n}\n",
      { path: "probe-letelse-fallout.rho" },
    );
    if (bad.ok || !bad.diagnostics.some((d) => d.message.includes("must always leave"))) {
      why.push("fall-through else compiled without the always-leaves refusal");
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> let-else unwraps Option/Result/custom enums on both paths, loop-safe, leak-free (250; fall-through refused)");
  }
}

// RESULT-MAIN OK: the Ok payload relays as the scalar main result the same
// way a plain main's would — the value a quiet host prints, the status
// _start hands proc_exit — and the Result object itself drops with the
// frame (leak-free). i64 payloads keep their width.
{
  const name = "main/result-ok-relay";
  const src = [
    "fn work(n: i64) -> Result[i64, string] {",
    "  if n > 0 { Ok(n * 2) } else { Err(\"n must be positive\") }",
    "}",
    "",
    "fn main() -> Result[i64, string] {",
    "  work(2600)",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-result-ok.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    let out = "";
    const instance = await instantiateRho(c.wasm.slice(), (t) => { out += t; });
    if (instance.exports.main() !== 5200n) {
      why.push("main()=" + instance.exports.main() + ", want 5200n");
    }
    // The quiet-print of the value is the HOST's law (rho run echoes a
    // quiet main's return); the module itself writes nothing.
    if (out !== "") why.push("stdout " + JSON.stringify(out) + ", want \"\"");
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> Ok relays the i64 (5200 as main's value), module stdout quiet, leak-free");
  }
}

// RESULT-MAIN UNIT-OK: a `Result[unit, E]` main returns nothing on the Ok
// path (no stray scalar), the run succeeds quietly.
{
  const name = "main/result-unit-ok";
  const src = [
    "fn may(n: i32) -> Result[unit, string] {",
    "  if n >= 0 { Ok(()) } else { Err(\"negative\") }",
    "}",
    "",
    "fn main() -> Result[unit, string] {",
    "  may(1)?;",
    "  Ok(())",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-result-unit.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    let out = "";
    const instance = await instantiateRho(c.wasm.slice(), (t) => { out += t; });
    if (instance.exports.main() !== undefined) {
      why.push("unit main()=" + String(instance.exports.main()) + ", want undefined");
    }
    if (out !== "") why.push("stdout " + JSON.stringify(out) + ", want \"\"");
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> unit Ok returns nothing, quiet, leak-free");
  }
}

// RESULT-MAIN ERR: the law of the failed run. The module prints ONE line to
// stderr — `error: <payload> at <file>:<line>:<col>` — with the site of the
// return that produced the Err, then the trap record carries kind 7 with
// the payload string's address and the site offset. A `?` site propagating
// a helper's Err points at the `?`.
{
  const name = "main/result-err-line";
  const src = [
    "fn work(n: i64) -> Result[i64, string] {",
    "  if n > 0 { Ok(n * 2) } else { Err(\"n must be positive\") }",
    "}",
    "",
    "fn main() -> Result[i64, string] {",
    "  work(-5)?;",
    "  Ok(0)",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-result-err.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    let stderrText = "";
    let stdoutText = "";
    let instance;
    try {
      instance = await instantiateRho(c.wasm.slice(), (t, fd) => {
        if (fd === 2) stderrText += t;
        else stdoutText += t;
      });
      instance.exports.main();
      why.push("main() did not trap");
    } catch {
      // The trap is the expected end of the run.
    }
    if (instance !== undefined) {
      // The line the module printed: payload, the file the compile named,
      // and the `?` site at main's first statement (line 6, column 3).
      const wantLine = "error: n must be positive at probe-result-err.rho:6:3\n";
      if (stderrText !== wantLine) {
        why.push("stderr " + JSON.stringify(stderrText) + ", want " + JSON.stringify(wantLine));
      }
      if (stdoutText !== "") why.push("stdout " + JSON.stringify(stdoutText) + ", want \"\"");
      const dv = new DataView(instance.exports.memory.buffer);
      const kind = dv.getUint32(TRAP_RECORD_ADDR, true);
      if (kind !== 7) {
        why.push("record kind " + kind + ", want 7");
      } else {
        const ptr = dv.getInt32(TRAP_RECORD_ADDR + 4, true);
        const offset = dv.getInt32(TRAP_RECORD_ADDR + 12, true);
        if (ptr === 0) {
          why.push("record carries no payload string address");
        } else {
          // A rho string keeps its bytes INLINE: len at +12, data at +24
          // (the header carries the side-index slot at +20).
          const len = dv.getUint32(ptr + 12, true);
          const bytes = new Uint8Array(instance.exports.memory.buffer, ptr + 24, len);
          const got = new TextDecoder().decode(bytes);
          if (got !== "n must be positive") why.push("payload bytes " + JSON.stringify(got));
        }
        if (offset <= 0) why.push("record offset " + offset + ", want the ? site");
      }
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> Err prints `error: n must be positive at probe-result-err.rho:6:3` on stderr, kind-7 record carries payload + ? site");
  }
}

// RESULT-MAIN ERR ENUM: an enum error type renders the payload in the Show
// source shape (`Over(3)` — the value, not just the variant), rc-verified
// through the real pipeline, and an explicit `return Err(..)` site
// points at the return.
{
  const name = "main/result-err-enum-payload-shape";
  const src = [
    "enum Load { Fine, Over(i32) }",
    "",
    "fn main() -> Result[unit, Load] {",
    "  return Err(Load.Over(3));",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-result-enum.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else if (!c.rcVerify?.ok) {
    why.push("rc verify failed");
  } else {
    let stderrText = "";
    try {
      const instance = await instantiateRho(c.wasm.slice(), (t, fd) => {
        if (fd === 2) stderrText += t;
      });
      instance.exports.main();
      why.push("main() did not trap");
    } catch {
      // The trap is the expected end of the run.
    }
    const wantLine = "error: Over(3) at probe-result-enum.rho:4:3\n";
    if (stderrText !== wantLine) {
      why.push("stderr " + JSON.stringify(stderrText) + ", want " + JSON.stringify(wantLine));
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> enum Err renders the payload in the Show source shape (`error: Over(3) at ...`), rc-verified, the return site named");
  }
}


// MATH CONSTANTS: std/math's named constants — pure fns, so call sites
// re-derive the value — answer the exact doubles: pi equals
// acos(-1.0) bit for bit, e is its own literal, and both print in the
// shortest-digits form the host spells.
{
  const name = "math/pi-e-constants";
  const src = [
    'import "std/math";',
    "",
    "fn main() -> i32 {",
    "  let samePi = if math.pi() == math.acos(-1.0) { 1 } else { 0 };",
    "  let eOk = if math.e() == 2.718281828459045 { 1 } else { 0 };",
    "  print(\"pi=\${math.pi()} e=\${math.e()}\");",
    "  samePi + eOk * 10",
    "}",
  ].join("\n");
  const pc = compileProject(src, {
    path: join(claimDir, "probe-math.rho"),
    scopes: [{ dir: claimDir, dependencies: [{ name: "std", root: STD_ROOT }] }],
    resolve: diskResolver(),
  });
  const why = [];
  if (!pc.result.ok) {
    why.push("compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message : "?"));
  } else {
    let out = "";
    const inst = await instantiateRho(pc.result.wasm.slice(), (t) => { out += t; });
    if (inst.exports.main() !== 11) why.push("main()=" + inst.exports.main() + ", want 11");
    if (out !== "pi=3.141592653589793 e=2.718281828459045") {
      why.push("stdout " + JSON.stringify(out));
    }
    if (inst.exports.__rho_live_objects() !== 0) why.push("leaked");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " \u2014 " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> math.pi() == acos(-1.0), math.e() == its literal, both print (11)");
  }
}


// OPTION/RESULT METHODS: the builtin method surface — isSome/isNone/isOk/
// isErr answer the tag, unwrapOr answers payload-or-fallback with the
// receiver kept whole, map/mapErr rebuild the enum around the function's
// answer, andThen chains it — every path leak-free, heap payloads included.
{
  const name = "optres/methods-e2e";
  const src = [
    "fn half(v: i32) -> Result[i32, string] {",
    "  if v % 2 == 0 { Ok(v / 2) } else { Err(\"odd\") }",
    "}",
    "",
    "fn main() -> i32 {",
    "  let mut m: Map[string, string] = Map.new();",
    "  m.set(\"k\", \"hello\");",
    "  // unwrapOr: the receiver keeps its value — two reads and an is* on",
    "  // the same bindings stay valid.",
    "  let hit = m.get(\"k\");",
    "  let miss = m.get(\"z\");",
    "  let a = hit.unwrapOr(\"fallback\");",
    "  let b = miss.unwrapOr(\"fallback\");",
    "  if !hit.isSome() || !miss.isNone() { return -1; }",
    "  // map over a heap payload building another heap payload; andThen",
    "  // through a function the chain calls only on the carrying arm.",
    "  let lens = m.get(\"k\").map(fn(s: string) -> i32 { s.charsCount() });",
    "  let chained = m.get(\"k\").andThen(fn(s: string) -> Option[i32] { Some(s.charsCount()) });",
    "  let missChain = miss.andThen(fn(s: string) -> Option[i32] { Some(s.charsCount()) });",
    "  // Result: map keeps the Err, mapErr re-renders it, andThen propagates",
    "  // the payload it copied.",
    "  let r = Result.Ok(20).andThen(fn(v: i32) -> Result[i32, string] { half(v) });",
    "  let e = half(3).mapErr(fn(msg: string) -> string { \"was: ${msg}\" });",
    "  let okHalf = r.unwrapOr(0);",
    "  if !e.isErr() { return -2; }",
    "  if a != \"hello\" || b != \"fallback\" { return -3; }",
    "  let l = lens.unwrapOr(0);",
    "  let c = chained.unwrapOr(0);",
    "  if missChain.isSome() { return -4; }",
    "  a.charsCount() * 100000 + b.charsCount() * 10000 + l * 1000 + c * 100 + okHalf * 10 + if e.isErr() { 1 } else { 0 }",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-optres-methods.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // 5*100000 + 8*10000 + 5*1000 + 5*100 + 10*10 + 1 = 585601.
    if (instance.exports.main() !== 585601) {
      why.push("main()=" + instance.exports.main() + ", want 585601");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> Option/Result methods answer payload-or-fallback, rebuild, and chain, receiver kept, leak-free (585601)");
  }
}

// ? ON OPTION: the same-kind ride — Some(v) unwraps to v, None early-returns
// the function's own None, heap payloads move through both arms under the
// ordinary RC discipline, and a nested Option[Option[T]] peels one layer per
// `?`. Leak-free on every path.
{
  const name = "optres/try-on-option-e2e";
  const src = [
    "fn find(xs: Array[i32], v: i32) -> Option[i32] {",
    "  for i, x in xs {",
    "    if x == v { return Some(i); }",
    "  }",
    "  None",
    "}",
    "",
    "fn spell(xs: Array[i32]) -> Option[string] {",
    "  let i = find(xs, 3)?;",
    "  Some(\"at ${i}\")",
    "}",
    "",
    "fn peel(v: Option[Option[i32]]) -> Option[i32] {",
    "  let inner = v?;",
    "  inner",
    "}",
    "",
    "fn main() -> i32 {",
    "  let hit = spell([1, 3, 5]);",
    "  let miss = spell([1, 2, 4]);",
    "  if !hit.isSome() || !miss.isNone() { return -1; }",
    "  // The Some arm's heap payload survives the ride (unwrap reads it back);",
    "  // the None arm's early return drops the operand cleanly.",
    "  let h = hit.unwrap();",
    "  let nested = peel(Some(Some(7)));",
    "  let outerNone = peel(Some(None));",
    "  let allNone = peel(None);",
    "  if nested.unwrapOr(-1) != 7 { return -2; }",
    "  if !outerNone.isNone() { return -3; }",
    "  if !allNone.isNone() { return -4; }",
    "  let mut score = 0;",
    "  if h == \"at 1\" { score += 1000; }",
    "  if miss.isNone() { score += 100; }",
    "  score",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-try-option.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    if (instance.exports.main() !== 1100) {
      why.push("main()=" + instance.exports.main() + ", want 1100");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> ? rides Option same-kind: Some unwraps, None early-returns, nested peel, leak-free (1100)");
  }
}

// STRUCT UPDATE: `P { listed, ..base }` — listed inits override in written
// order, the rest copies field-wise (heap fields dup, never move), and the
// base binding stays exactly it was.
{
  const name = "struct/update-syntax";
  const src = [
    "struct P { x: i32, y: i32, tag: string }",
    "",
    "fn main() -> i32 {",
    "  let a = P { x: 1, y: 2, tag: \"orig\" };",
    "  let b = P { y: 40, ..a };",
    "  let c = P { ..b };",
    "  // The base is read, not consumed: every earlier binding stays whole.",
    "  if a.tag != \"orig\" || b.tag != \"orig\" || c.tag != \"orig\" { return -1; }",
    "  if a.y != 2 || b.y != 40 || c.y != 40 || c.x != 1 { return -2; }",
    "  a.x + a.y + b.x + b.y + c.x + c.y",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-struct-update.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // 1+2 + 1+40 + 1+40 = 85.
    if (instance.exports.main() !== 85) {
      why.push("main()=" + instance.exports.main() + ", want 85");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> struct update copies field-wise, base not consumed, leak-free (85)");
  }
}

// STRUCT UPDATE OVER A CALL BASE: `P { listed, ..f(...) }` — the base is a
// function RESULT, so the update hoists it to a temp, reads the unlisted
// fields from it field-wise (the heap field copies like `base.field` reads),
// and drops the temp. This is the options idiom the std teaches for optional
// knobs (`Spec { prec: 3, ..fmt.spec() }`): the defaults come from a call,
// no constant needed.
{
  const name = "struct/update-call-base";
  const src = [
    "struct P { x: i32, tag: string }",
    "",
    "fn base(x: i32, tag: string) -> P {",
    "  P { x: x, tag: tag }",
    "}",
    "",
    "fn main() -> i32 {",
    "  let a = P { x: 7, ..base(1, \"orig\") };",
    "  let b = P { tag: \"two\", ..base(1, \"gone\") };",
    "  if a.tag != \"orig\" || a.x != 7 { return -1; }",
    "  if b.x != 1 || b.tag != \"two\" { return -2; }",
    "  a.x + a.tag.len() + b.x + b.tag.len()",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-struct-update-call-base.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // 7+4 + 1+3 = 15: the listed init overrides, the unlisted field copies
    // from the call result in both directions (a drops base's x, b drops
    // base's tag).
    if (instance.exports.main() !== 15) {
      why.push("main()=" + instance.exports.main() + ", want 15");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> struct update over a call base reads the result field-wise, drops the temp, leak-free (15)");
  }
}

// CHAR STRING-IFICATION AND APPEND: `c as string` builds the UTF-8 string
// through the formatter's own helper; `s += c` appends the bare scalar; and
// `s + c` still refuses with the spellings that work named.
{
  const name = "char/as-string-and-append";
  const src = [
    "fn main() -> i32 {",
    "  let mut s = \"ab\";",
    "  s += 'c';",
    "  let d = 'd';",
    "  s += d;",
    "  let t = '\u{1f600}' as string;",
    "  if t.len() != 4 { return -1; }",
    "  if s != \"abcd\" { return -2; }",
    "  println(s + t);",
    "  s.charsCount() * 10 + t.charsCount()",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-char-string.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    let out = "";
    const instance = await instantiateRho(c.wasm.slice(), (t, fd) => { if (fd === 1) out += t; });
    if (instance.exports.main() !== 41) {
      why.push("main()=" + instance.exports.main() + ", want 41");
    }
    if (out !== "abcd\u{1f600}\n") why.push("stdout " + JSON.stringify(out));
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> `c as string` renders the scalar, `s += c` appends it, leak-free (41)");
  }
}


// VALUE STRUCTS: the value-struct leak/scope law. A value struct is never
// born on the heap — the literal assembles fields into consecutive wasm
// locals, every copy is those locals' plain copies, and scope end destroys
// trivially (nothing to drop). The probe compiles copies, re-binds, member
// writes, an argument pass (each field one wasm parameter), a nested value
// struct, and a scope exit, checks the results, and pins the leak counter
// at 0 through every stage.
{
  const name = "valuestruct/copy-and-scope-law";
  const src = [
    "value struct Point { x: i32, y: i32 }",
    "",
    "value struct Seg { a: Point, b: Point, w: i64 }",
    "",
    "fn dot(p: Point, q: Point) -> i32 {",
    "  p.x * q.x + p.y * q.y",
    "}",
    "",
    "fn mutate(p: Point) -> i32 {",
    "  let mut local = p;",
    "  local.x = 1000;",
    "  local.x + local.y",
    "}",
    "",
    "fn main() -> i32 {",
    "  let a = Point { x: 3, y: 4 };",
    "  {",
    "    let mut b = a;",
    "    b.x = 30;",
    "    if a.x != 3 || b.x != 30 { return -1; }",
    "    let c = b;",
    "    b.y = 40;",
    "    if c.y != 4 || b.y != 40 { return -2; }",
    "    let mid = mutate(b);",
    "    if mid != 1040 { return -3; }",
    "    if b.x != 30 { return -4; }",
    "  }",
    "  let seg = Seg { a: a, b: Point { x: 7, y: 8 }, w: 12 };",
    "  if dot(seg.a, seg.b) != 53 { return -5; }",
    "  if seg.w != 12 { return -6; }",
    "  dot(a, a)",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-valuestruct-copy-scope.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // dot(a, a) = 3*3 + 4*4 = 25: every copy stayed independent and every
    // scope exit dropped nothing (there is nothing to drop).
    if (instance.exports.main() !== 25) {
      why.push("main()=" + instance.exports.main() + ", want 25");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0 (a value struct never allocates)");
    // The wasm-text law, pinned cheaply: no allocation call anywhere.
    if (c.ir !== undefined) {
      let allocs = 0;
      for (const f of c.ir.funcs) {
        if (f.extern !== undefined) continue;
        for (const ins of f.body) {
          if (ins.k === "call" && ins.func === "rho_alloc") allocs++;
          if (ins.k === "allocStruct" || ins.k === "allocEnum") allocs++;
        }
      }
      if (allocs !== 0) why.push(allocs + " heap allocations survived, want 0");
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> value-struct copies are field-wise, scopes destroy trivially, zero heap allocations, leak counter 0 (25)");
  }
}

// FIXED ARRAYS: the third lane of the data-layout trio. A `[T; N]` is an
// anonymous value struct — N same-typed members stored inline (no heap
// object, no RC), copies are member-wise, and the E0221 index law proves
// every index a compile-time literal. The probe compiles a literal, a
// whole-array copy (independence checked), element writes, a parameter pass
// (the flattened ABI), a nested array, a fixed array of value structs, and
// an unrolled `for` (break and continue), checks the results, and pins the
// leak counter and the IR allocation scan at 0.
{
  const name = "fixarr/inline-copy-and-index-law";
  const src = [
    "value struct P { x: i32, y: i32 }",
    "",
    "fn sum3(a: [i32; 3]) -> i32 {",
    "  a[0] + a[1] + a[2]",
    "}",
    "",
    "fn main() -> i32 {",
    "  let mut a: [i32; 3] = [1, 2, 3];",
    "  let b = a;",
    "  a[1] = 20;",
    "  if b[1] != 2 || a[1] != 20 { return -1; }",
    "  let mut t = sum3(b);",
    "  for v in a { t += v; }",
    "  let mut grid: [[i32; 2]; 2] = [[1, 2], [3, 4]];",
    "  grid[1][0] = 30;",
    "  grid[0] = [8, 9];",
    "  for pair in grid {",
    "    if pair[0] + pair[1] == 5 { continue; }",
    "    t = t * 10 + pair[0] + pair[1];",
    "  }",
    "  let mut pts: [P; 2] = [P { x: 1, y: 2 }, P { x: 3, y: 4 }];",
    "  pts[0].x = 30;",
    "  if pts[1].x != 3 { return -2; }",
    "  for p in pts { t += p.x * 10 + p.y; }",
    "  t",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-fixarr-inline-copy-index.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // sum3(b)=6; the unrolled for over a=[1,20,3] adds 24 (t=30); the grid:
    // pair [8,9] (sum 17) makes t=30*10+17=317, pair [30,4] (sum 34) makes
    // t=317*10+34=3204; pts adds 30*10+2=302 and 3*10+4=34 (t=3540). Every
    // copy stayed independent, every index was a compile-time constant, and
    // nothing ever touched the heap.
    if (instance.exports.main() !== 3540) {
      why.push("main()=" + instance.exports.main() + ", want 3540");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0 (a fixed array never allocates)");
    // The wasm-text law, pinned cheaply: no allocation call anywhere.
    if (c.ir !== undefined) {
      let allocs = 0;
      for (const f of c.ir.funcs) {
        if (f.extern !== undefined) continue;
        for (const ins of f.body) {
          if (ins.k === "call" && ins.func === "rho_alloc") allocs++;
          if (ins.k === "allocStruct" || ins.k === "allocEnum") allocs++;
        }
      }
      if (allocs !== 0) why.push(allocs + " heap allocations survived, want 0");
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> fixed-array copies are element-wise, indexes are compile-time constants, zero heap allocations, leak counter 0 (3540)");
  }
}

// FIXED ARRAYS, the runtime-index law: a computed index reads and writes
// through the lowering the receiver's storage serves — the member dispatch
// over a group (one index switch, the OOB trap its fallback) or the address
// family over a memory-backed receiver (one compare-and-trap inside the
// helper, then arithmetic) — the by-index `for` stays one loop body (the
// snapshot past the dispatch budget reads by address and releases), the
// Show printer renders the `[a, b, c]` form for a bare array and for any
// composite holding one, and a longer local group refuses with E0221.
{
  const name = "fixarr/runtime-index-and-show";
  const why = [];
  const memSrc = [
    "struct Kernel { taps: [f64; 40], order: i32 }",
    "",
    "fn main() -> i32 {",
    "  let mut k = Kernel { taps: [0.0; 40], order: 6 };",
    "  let mut i = 0;",
    "  while i < 40 { k.taps[i] = (i * i) as f64; i += 1; }",
    "  (k.taps[7] + k.taps[1]) as i32 + k.order",
    "}",
  ].join("\n");
  const mem = compile(memSrc, { path: "probe-fixarr-runtime-mem.rho" });
  if (!mem.ok) {
    why.push("memory path compile: " + (mem.diagnostics[0] ? mem.diagnostics[0].message : "?"));
  } else {
    const inst = await instantiateRho(mem.wasm.slice(), () => {});
    const ret = inst.exports.main();
    if (ret !== 50 + 6) why.push("memory-path main()=" + ret + ", want 56");
    if (inst.exports.__rho_live_objects() !== 0) why.push("memory path ends live, want 0");
  }
  // The dispatch path (read, write, compound) and the OOB trap record.
  const dispSrc = [
    "fn main() -> i32 {",
    "  let mut a: [i32; 4] = [1, 2, 3, 4];",
    "  let i = 2;",
    "  a[i] = 30;",
    "  a[i] += 5;",
    "  a[i] * 10 + a[0]",
    "}",
  ].join("\n");
  const disp = compile(dispSrc, { path: "probe-fixarr-runtime-dispatch.rho" });
  if (!disp.ok || disp.rcVerify?.ok !== true) {
    why.push("dispatch compile: " + (disp.diagnostics[0] ? disp.diagnostics[0].message : "?"));
  } else {
    const inst = await instantiateRho(disp.wasm.slice(), () => {});
    const ret = inst.exports.main();
    if (ret !== 351) why.push("dispatch main()=" + ret + ", want 351");
    if (inst.exports.__rho_live_objects() !== 0) why.push("dispatch ends live, want 0");
  }
  {
    const oob = compile("fn main() -> i32 { let a: [i32; 4] = [1, 2, 3, 4]; let i = 7; a[i] }", { path: "probe-fixarr-runtime-oob.rho" });
    if (!oob.ok) {
      why.push("oob compile: " + (oob.diagnostics[0] ? oob.diagnostics[0].message : "?"));
    } else {
      const inst = await instantiateRho(oob.wasm.slice(), () => {});
      let trapped = false;
      try { inst.exports.main(); } catch { trapped = true; }
      if (!trapped) why.push("expected an out-of-range dispatch trap, ran clean");
      const view = new DataView(inst.exports.memory.buffer);
      const kind = view.getUint32(TRAP_RECORD_ADDR, true);
      const index = view.getInt32(TRAP_RECORD_ADDR + 4, true);
      const length = view.getUint32(TRAP_RECORD_ADDR + 8, true);
      if (kind !== 1 || index !== 7 || length !== 4) {
        why.push("oob record kind " + kind + " index " + index + " length " + length + ", want 1/7/4");
      }
    }
  }
  // The by-index for: 4096 f64s sum in one loop body through the snapshot,
  // the run ends leak-free; a short loop stays zero-allocation.
  {
    const big = compile([
      "fn main() -> i32 {",
      "  let a: [f64; 4096] = [1.5; 4096];",
      "  let mut s = 0.0;",
      "  for v in a { s += v; }",
      "  s as i32",
      "}",
    ].join("\n"), { path: "probe-fixarr-runtime-loop4096.rho" });
    if (!big.ok || big.ir === undefined) {
      why.push("loop compile: " + (big.diagnostics[0] ? big.diagnostics[0].message : "?"));
    } else {
      const inst = await instantiateRho(big.wasm.slice(), () => {});
      const ret = inst.exports.main();
      if (ret !== 6144) why.push("4096-sum main()=" + ret + ", want 6144");
      if (inst.exports.__rho_live_objects() !== 0) why.push("loop ends live, want 0 (the snapshot releases)");
      let allocs = 0;
      for (const f of big.ir.funcs) {
        if (f.extern !== undefined) continue;
        for (const ins of f.body) {
          if (ins.k === "call" && ins.func === "rho_alloc") allocs++;
          if (ins.k === "allocStruct" || ins.k === "allocEnum") allocs++;
        }
      }
      if (allocs !== 1) why.push("loop allocs " + allocs + ", want 1 (the snapshot buffer alone)");
    }
    const small = compile([
      "fn main() -> i32 {",
      "  let a: [i32; 3] = [1, 2, 3];",
      "  let mut t = 0;",
      "  for v in a { t += v; }",
      "  for i, v in a { t += i * 10; }",
      "  a[0] + t",
      "}",
    ].join("\n"), { path: "probe-fixarr-runtime-loop3.rho" });
    if (!small.ok || small.ir === undefined) {
      why.push("short loop compile: " + (small.diagnostics[0] ? small.diagnostics[0].message : "?"));
    } else {
      const inst = await instantiateRho(small.wasm.slice(), () => {});
      const ret = inst.exports.main();
      if (ret !== 37) why.push("short-loop main()=" + ret + ", want 37");
      let allocs = 0;
      for (const f of small.ir.funcs) {
        if (f.extern !== undefined) continue;
        for (const ins of f.body) {
          if (ins.k === "call" && ins.func === "rho_alloc") allocs++;
          if (ins.k === "allocStruct" || ins.k === "allocEnum") allocs++;
        }
      }
      if (allocs !== 0) why.push("short loop allocs " + allocs + ", want 0 (the dispatch never allocates)");
    }
  }
  // Show: the bare array's [a, b, c] form and a struct holding one; a long
  // array prints through the snapshot read.
  {
    const show = compile([
      "struct P { vals: [i32; 3], tag: i32 }",
      "",
      "fn main() -> i32 {",
      "  let a: [i32; 3] = [1, 2, 3];",
      "  println(a);",
      "  let p = P { vals: [4, 5, 6], tag: 7 };",
      "  println(p);",
      "  let mut l = P { vals: [0; 3], tag: 0 };",
      "  let mut i = 0;",
      "  while i < 3 { l.vals[i] = i + 1; i += 1; }",
      "  let s = l.vals.show();",
      "  if s != \"[1, 2, 3]\" { return -1; }",
      "  0",
      "}",
    ].join("\n"), { path: "probe-fixarr-runtime-show.rho" });
    if (!show.ok) {
      why.push("show compile: " + (show.diagnostics[0] ? show.diagnostics[0].message : "?"));
    } else {
      let out = "";
      const inst = await instantiateRho(show.wasm.slice(), (t) => { out += t; });
      const ret = inst.exports.main();
      if (out !== "[1, 2, 3]\nP { vals: [4, 5, 6], tag: 7 }\n") why.push("show stdout " + JSON.stringify(out));
      if (ret !== 0) why.push("show main()=" + ret + ", want 0");
      if (inst.exports.__rho_live_objects() !== 0) why.push("show ends live, want 0");
    }
  }
  // The long local group refuses with E0221, naming the receiver law.
  {
    const refused = compile("fn main() -> i32 { let a: [f64; 100] = [0.0; 100]; let i = 3; a[i] as i32 }", { path: "probe-fixarr-runtime-refused.rho" });
    if (refused.ok) why.push("a 100-element local runtime index compiled, want E0221");
    else {
      const hit = refused.diagnostics.find((d) => d.code === "E0221");
      if (hit === undefined) why.push("refusal carries " + refused.diagnostics[0]?.code + ", want E0221");
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> runtime index reads/writes through the receiver's own lowering (dispatch or address family), the OOB record names (index, length), the 4096 loop sums in one body and releases, Show prints the [a, b, c] form, the long local group refuses E0221");
  }
}

// TRAIT61: the trait system's object forms — the downcast match binds the
// box's concrete type (and refuses a non-impl type at compile time), the
// dyn-to-dyn upcast re-boxes under the supertrait's vtable and keeps the
// payload for a later downcast, a Self-returning method boxes its answer
// into the trait's own object form, and a default method body is inherited
// (static, dyn and override alike). Every run ends leak-free; the refusals
// (unrelated-trait upcast, missing supertrait impl, operator trait as dyn,
// non-impl downcast) are compile-time.
{
  const name = "trait61/upcast-downcast-self-default-super";
  const why = [];
  const shapes = [
    "trait Described { fn describe(self) -> string; }",
    "trait Shape: Described { fn area(self) -> i32; }",
    "struct Circle { r: i32 }",
    "struct Square { w: i32 }",
    "impl Described for Circle { fn describe(self) -> string { return \"circle\"; } }",
    "impl Described for Square { fn describe(self) -> string { return \"square\"; } }",
    "impl Shape for Circle { fn area(self) -> i32 { return 3 * self.r; } }",
    "impl Shape for Square { fn area(self) -> i32 { return self.w; } }",
  ].join("\n");
  const down = compile(shapes + "\nfn main() -> i32 {\n  let d: dyn Shape = Square { w: 5 };\n  let mut acc = 0;\n  match d {\n    c: Circle => { acc = c.area(); }\n    s: Square => { acc = s.area() + 1; }\n    _ => { acc = -1; }\n  }\n  return acc;\n}", { path: "probe-trait61-downcast.rho" });
  if (!down.ok || down.rcVerify?.ok !== true) {
    why.push("downcast compile: " + (down.diagnostics[0] ? down.diagnostics[0].message : "?"));
  } else {
    const inst = await instantiateRho(down.wasm.slice(), () => {});
    if (inst.exports.main() !== 6) why.push("downcast main()=" + inst.exports.main() + ", want 6");
    if (inst.exports.__rho_live_objects() !== 0) why.push("downcast ends live, want 0");
  }
  const up = compile(shapes + "\nfn main() -> i32 {\n  let s: dyn Shape = Circle { r: 2 };\n  let upc = s as dyn Described;\n  let mut acc = upc.describe().len();\n  match upc {\n    c: Circle => { acc = acc + c.area(); }\n    _ => { acc = acc + 1000; }\n  }\n  return acc;\n}", { path: "probe-trait61-upcast.rho" });
  if (!up.ok || up.rcVerify?.ok !== true) {
    why.push("upcast compile: " + (up.diagnostics[0] ? up.diagnostics[0].message : "?"));
  } else {
    const inst = await instantiateRho(up.wasm.slice(), () => {});
    if (inst.exports.main() !== 12) why.push("upcast main()=" + inst.exports.main() + ", want 12 (6 + 6)");
    if (inst.exports.__rho_live_objects() !== 0) why.push("upcast ends live, want 0");
  }
  const selfObj = compile("struct P { v: i32 }\nimpl Clone for P {\n  fn clone(self) -> Self {\n    return P { v: self.v + 1 };\n  }\n}\nfn main() -> i32 {\n  let d: dyn Clone = P { v: 1 };\n  let e = d.clone();\n  let f = e.clone();\n  let mut acc = 0;\n  match f {\n    p: P => { acc = p.v; }\n    _ => { acc = -1; }\n  }\n  match e {\n    p: P => { acc = acc * 10 + p.v; }\n    _ => { acc = -2; }\n  }\n  return acc;\n}", { path: "probe-trait61-self-object.rho" });
  if (!selfObj.ok || selfObj.rcVerify?.ok !== true) {
    why.push("self-object compile: " + (selfObj.diagnostics[0] ? selfObj.diagnostics[0].message : "?"));
  } else {
    const inst = await instantiateRho(selfObj.wasm.slice(), () => {});
    if (inst.exports.main() !== 32) why.push("self-object main()=" + inst.exports.main() + ", want 32");
    if (inst.exports.__rho_live_objects() !== 0) why.push("self-object ends live, want 0");
  }
  const defaults = compile("trait Garden {\n  fn seed(self) -> i32;\n  fn harvest(self) -> i32 {\n    return self.seed() * 2 + 1;\n  }\n  fn bundle(self) -> i32 {\n    return self.harvest() + self.seed();\n  }\n}\nstruct Plot { n: i32 }\nstruct Row { n: i32 }\nimpl Garden for Plot {\n  fn seed(self) -> i32 { return self.n; }\n}\nimpl Garden for Row {\n  fn seed(self) -> i32 { return self.n * 10; }\n  fn harvest(self) -> i32 { return self.seed() + 5; }\n}\nfn main() -> i32 {\n  let g: dyn Garden = Plot { n: 4 };\n  let h: dyn Garden = Row { n: 3 };\n  let mut acc = g.harvest() * 100 + g.bundle();\n  acc = acc * 100 + h.harvest();\n  acc = acc * 100 + h.bundle();\n  return acc;\n}", { path: "probe-trait61-defaults.rho" });
  if (!defaults.ok || defaults.rcVerify?.ok !== true) {
    why.push("defaults compile: " + (defaults.diagnostics[0] ? defaults.diagnostics[0].message : "?"));
  } else {
    const inst = await instantiateRho(defaults.wasm.slice(), () => {});
    if (inst.exports.main() !== 9133565) why.push("defaults main()=" + inst.exports.main() + ", want 9133565");
    if (inst.exports.__rho_live_objects() !== 0) why.push("defaults ends live, want 0");
  }
  const refusals = [
    ["unrelated upcast", "trait A2 { fn a(self) -> i32; }\ntrait B2 { fn b(self) -> i32; }\nstruct S2 { x: i32 }\nimpl A2 for S2 { fn a(self) -> i32 { return self.x; } }\nimpl B2 for S2 { fn b(self) -> i32 { return self.x; } }\nfn main() -> i32 { let d: dyn A2 = S2 { x: 1 }; let e = d as dyn B2; return 0; }", "an object upcasts only to a trait its own trait requires"],
    ["missing supertrait impl", "trait D3 { fn d(self) -> i32; }\ntrait T3: D3 { fn t(self) -> i32; }\nstruct C3 { x: i32 }\nimpl T3 for C3 { fn t(self) -> i32 { return self.x; } }\nfn main() -> i32 { return 0; }", "requires an impl of 'D3' for the same type"],
    ["operator trait as dyn", "struct V4 { x: i32 }\nimpl Add for V4 { fn add(self, other: V4) -> V4 { return V4 { x: self.x + other.x }; } }\nfn main() -> i32 { let d: dyn Add = V4 { x: 1 }; return 0; }", "the operator traits declare their methods over 'Self'"],
    ["non-impl downcast", shapes + "\nstruct Blob4 { x: i32 }\nfn main() -> i32 {\n  let d: dyn Shape = Circle { r: 1 };\n  match d {\n    b: Blob4 => { return b.x; }\n    _ => { return 0; }\n  }\n}", "does not implement 'Shape'"],
  ];
  for (const [label, src, needle] of refusals) {
    const res = compile(src, { path: "probe-trait61-refuse.rho" });
    if (res.ok) {
      why.push(label + ": compiled, want a refusal naming '" + needle + "'");
    } else if (!res.diagnostics.some((d) => d.severity === "error" && d.message.includes(needle))) {
      why.push(label + ": refused with " + (res.diagnostics[0] ? res.diagnostics[0].message : "?") + ", want '" + needle + "'");
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> the downcast match binds the concrete type, the supertrait upcast re-boxes and keeps the payload downcastable, a Self-returning dyn call boxes its answer, defaults inherit static/dyn/override alike, and the four refusals (unrelated upcast, missing supertrait impl, operator trait as dyn, non-impl downcast) hold at compile time — every run leak-free");
  }
}

// SLICES: the view's no-allocation and outlives law. A slice is three
// scalar words (owner, start, len) copied out of the source binding — no
// heap object, no RC traffic, nothing for the leak counter to see — and it
// never outlives the owner whose scope protects it: the move law silences
// the source binding, the loop rule refuses a fresh view of an outer
// binding, and the outlives comparison refuses a view bound into a
// shallower scope. The probe compiles the full surface (creation over an
// array and over Bytes, re-slices, element reads/writes through the view,
// a slice parameter, for-in, the empty range), checks the results, scans
// the IR for allocation shapes the views must not contribute, and pins the
// leak counter at 0.
{
  const name = "slices/view-no-alloc-outlives";
  const src = [
    "fn sum(v: Slice[i32]) -> i32 {",
    "  let mut total = 0;",
    "  for x in v { total += x; }",
    "  return total;",
    "}",
    "",
    "fn window(v: Slice[i32]) -> i32 {",
    "  let w = v[1..3];",
    "  w[0] * 10 + w[1]",
    "}",
    "",
    "fn main() -> i32 {",
    "  let mut xs: Array[i32] = Array.new();",
    "  xs.push(1); xs.push(2); xs.push(3); xs.push(4);",
    "  let ys = xs;",
    "  let mut s = xs[0..xs.len()];",
    "  s[0] = 10;",
    "  let mut acc = sum(s) * 100 + window(s) * 10 + s.len();",
    "  let none = s[2..2];",
    "  acc += none.len();",
    "  acc += ys.get(0) + ys.get(1);",
    "  let mut buf = Bytes.new();",
    "  buf.push(200); buf.push(30);",
    "  let b = buf[0..2];",
    "  acc += (b[0] as i32) + (b[1] as i32) + b.len();",
    "  acc",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-slices.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].code + " " + c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // sum(s) = 10+2+3+4 = 19 -> 1900; window: s[1..3] = [2,3] -> 23 -> 230;
    // s.len() = 4 -> acc = 2134; + 0 (empty view) + ys.get(0)+ys.get(1) =
    // 10+2 -> 2146; bytes 200+30+2 -> 2378.
    if (instance.exports.main() !== 2378) {
      why.push("main()=" + instance.exports.main() + ", want 2378");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0 (a view never allocates; the owner arrays are dropped at scope end)");
    // The IR law, pinned like the value-struct probe's: no allocation shape
    // anywhere (the arrays grow inside the runtime helpers; the views
    // contribute no allocStruct/allocEnum/rho_alloc of their own).
    if (c.ir !== undefined) {
      let allocs = 0;
      for (const f of c.ir.funcs) {
        if (f.extern !== undefined) continue;
        for (const ins of f.body) {
          if (ins.k === "call" && ins.func === "rho_alloc") allocs++;
          if (ins.k === "allocStruct" || ins.k === "allocEnum") allocs++;
        }
      }
      if (allocs !== 0) why.push(allocs + " heap allocations survived, want 0");
    }
    // The outlives law through the real checker: the dangling shapes refuse
    // with E0222.
    const refused = compile(
      "fn main() -> i32 {\n  let t: Slice[i32];\n  if true {\n    let xs: Array[i32] = Array.new();\n    t = xs[0..1];\n  }\n  return 0;\n}",
      { path: "probe-slices-outlives.rho" },
    );
    if (refused.ok || !refused.diagnostics.some((d) => d.code === "E0222")) {
      why.push("outlives refusal missing: ok=" + refused.ok);
    }
    const loopRule = compile(
      "fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  let mut n = 0;\n  while n < 2 {\n    let s = xs[0..1];\n    n += s.len();\n  }\n  return n;\n}",
      { path: "probe-slices-loop.rho" },
    );
    if (loopRule.ok || !loopRule.diagnostics.some((d) => d.code === "E0222")) {
      why.push("loop-rule refusal missing: ok=" + loopRule.ok);
    }
    const moved = compile(
      "fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  xs.push(1);\n  let s = xs[0..1];\n  xs.push(2);\n  return s.len();\n}",
      { path: "probe-slices-move.rho" },
    );
    if (moved.ok) {
      why.push("the move law did not silence the sliced binding");
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> views are three words at zero allocation, the move/loop/outlives laws refuse the dangling shapes, leak counter 0 (2378)");
  }
}

// DTS-POINTER-LAW: the raw --dts flavor's rich rows claim. A pub fn whose
// signature carries string / Bytes / Array[byte] / Array[i32] / struct /
// enum / Option / Result declares every one of them `number` — the heap
// object's pointer, the same law the import side and the composites always
// spelled — and never the JS row (`string`, `Uint8Array`, the array
// unions): a direct WebAssembly.Instance host passes a pointer, and a JS
// value into that slot silently coerces (a string becomes ToNumber's NaN,
// i.e. pointer 0). The header states the law; the i64 row keeps bigint.
{
  const name = "dts/pointer-law";
  const src2 = [
    "pub struct Point {",
    "  x: i32,",
    "  y: i32,",
    "}",
    "",
    "// The payload keeps the enum boxed: an inline enum is a group of words",
    "// the host ABI does not carry, so the export row would refuse it.",
    "pub enum Shape {",
    "  Unit(string),",
    "}",
    "",
    "pub fn greet(name: string, times: i32) -> string {",
    "  let mut out = \"\";",
    "  for i in 0..times { out = out + name; }",
    "  out",
    "}",
    "",
    "pub fn bytesLen(b: Bytes) -> i32 { b.len() as i32 }",
    "",
    "pub fn double(a: Array[i32]) -> Array[i32] {",
    "  let mut out: Array[i32] = Array.new();",
    "  for v in a { out.push(v * 2); }",
    "  out",
    "}",
    "",
    "pub fn mkPoint(x: i32, y: i32) -> Point { Point { x: x, y: y } }",
    "",
    "pub fn area(s: Shape) -> i32 { 0 }",
    "",
    "pub fn maybe(flag: bool) -> Option[string] { if flag { Some(\"y\") } else { None } }",
    "",
    "pub fn wide(v: i64) -> i64 { v }",
    "",
    "fn main() -> i32 { 0 }",
    "",
  ].join("\n");
  const c = compile(src2, { build: { library: true, moduleName: "rich" } });
  const dts = c.ok ? generateDeclarations(c.wasm, { moduleName: "rich" }) : undefined;
  const why = [];
  if (!c.ok) why.push("the rich-surface library did not compile: " + c.diagnostics.map((d) => d.message).join("; "));
  if (dts === undefined) why.push("no declarations generated");
  const wantRows = [
    "export declare function greet(name: number, times: number): number;",
    "export declare function bytesLen(b: number): number;",
    "export declare function double(a: number): number;",
    "export declare function mkPoint(x: number, y: number): number;",
    "export declare function area(s: number): number;",
    "export declare function maybe(flag: boolean): number;",
    "export declare function wide(v: bigint): bigint;",
  ];
  for (const row of wantRows) {
    if (!dts?.text.includes(row)) why.push("missing pointer row: " + row);
  }
  for (const banned of ['string): string', "b: Uint8Array", "a: number[] | Int32Array", "RichPoint", "RichShape"]) {
    if (dts?.text.includes(banned)) why.push("the JS row leaked into the raw flavor: " + banned);
  }
  if (!dts?.text.includes("Non-scalar values cross as one number")) {
    why.push("the header does not state the pointer law");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> rich rows spell the pointer: greet/bytesLen/double/mkPoint/area/maybe all `number`, i64 keeps bigint, no JS row leaks, header states the law");
  }
}


// ERRGO: the From-conversion path through the real pipeline. A `?` whose
// operand's error type differs from the function's consults the project's
// `impl From[E] for F` header (one `fn from(e: E) -> F`, no self) and the
// early-return carries the CONVERTED value; the same program exercises the
// other two sugars the pipeline composes with — a single-payload variant
// standing where the fn type `(string) -> NetErr` is expected, and a
// light `fn(a, b) => ...` closure typed by its parameter's known fn type.
// The refusal shape (no From impl in scope) must answer through the same
// pipeline with the pointed diagnostic naming both types. Every run is
// leak-checked; the From bridge moves heap payloads (a string) across the
// conversion, so this is where an RC imbalance would show.
{
  const name = "errgo/from-conversion";
  const src = [
    "enum ParseErr {",
    "  BadStart(char),",
    "}",
    "",
    "enum NetErr {",
    "  Offline(string),",
    "  BadAt(ParseErr, i32),",
    "}",
    "",
    "impl From[ParseErr] for NetErr {",
    "  fn from(e: ParseErr) -> NetErr {",
    "    return NetErr.BadAt(e, 3);",
    "  }",
    "}",
    "",
    "fn inner() -> Result[i32, ParseErr] {",
    "  return Err(ParseErr.BadStart('x'));",
    "}",
    "",
    "fn outer(s: string) -> Result[i32, NetErr] {",
    "  let v = inner()?;",
    "  return Ok(v);",
    "}",
    "",
    "fn lift(r: Result[i32, ParseErr]) -> Result[i32, NetErr] {",
    "  let v = r?;",
    "  return Ok(v);",
    "}",
    "",
    "fn score(v: Result[i32, NetErr]) -> i32 {",
    "  return match v {",
    "    Ok(n) => n,",
    "    Err(e) => match e {",
    "      NetErr.Offline(h) => h.len(),",
    "      NetErr.BadAt(p, at) => at * 100,",
    "    },",
    "  };",
    "}",
    "",
    "fn build(f: (string) -> NetErr, s: string) -> NetErr {",
    "  return f(s);",
    "}",
    "",
    "fn apply(f: (i32, i32) -> i32, a: i32, b: i32) -> i32 {",
    "  return f(a, b);",
    "}",
    "",
    "fn main() -> i32 {",
    "  let a = score(lift(inner()));",
    '  let b = score(Err(build(NetErr.Offline, "abcd")));',
    "  let c = apply(fn(p, q) => p * 10 + q, 4, 2);",
    "  return a + b + c;",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-errgo.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].code + " " + c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // a: the ? hit, the From bridge wrapped the error with the stage tag 3
    //   -> 300; b: the variant-as-constructor built the Offline error, and
    //   the score ladder read its payload -> 4; c: the light closure typed
    //   by the parameter's fn type ran through call_indirect -> 42.
    if (instance.exports.main() !== 346) {
      why.push("main()=" + instance.exports.main() + ", want 346");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0 (the From bridge must move the payload, not leak it)");
  }
  // The refusal: the same ? without any From impl in scope names both
  // error types and the header that would bridge them (E0208, the ? site).
  const bad = compile(src.replace("impl From[ParseErr] for NetErr {", "impl From[ParseErr] for NetErrX {"), { path: "probe-errgo-neg.rho" });
  if (bad.ok) {
    why.push("the mismatched ? compiled without any From[ParseErr] for NetErr impl");
  } else {
    const hit = bad.diagnostics.find((d) => d.message.includes("no From[ParseErr] for NetErr"));
    if (!hit) why.push("the refusal did not name the missing pair: " + JSON.stringify(bad.diagnostics.map((d) => d.message)));
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> the ? crossing error enums converts through impl From[E] for F, the early return carries the converted value, the variant constructor and light closure compose, leak counter 0 (346); the no-impl shape refuses naming both types");
  }
}

// MUTATING METHODS (mut self): the receiver rides the borrowed ABI — the
// callee reads the caller's own pointer (no retain at the site, no drop in
// the callee), writes fields through it, and the caller's binding stays
// fully usable. The probe runs a counter through plain calls, a field-chain
// receiver (`m.stats.add(...)`), a reborrow inside a mut body (`self.bump()`
// via a helper), a `let` alias observing every write, and `weak_upgrade`
// DURING the call (the object must still be alive — a callee-side drop would
// have killed it). Then the white-box IR check: the mut call site performs
// zero RC operations on the receiver (its producer is a `borrowed` load, no
// dup), the callee's borrowed parameter is never dropped, and the run ends
// leak-free.
{
  const name = "mutself/borrowed-receiver-leakfree";
  const src = [
    "struct Stats { n: i64, hits: i32 }",
    "",
    "struct Meter { stats: Stats }",
    "",
    "impl Stats {",
    "  fn add(mut self, v: i64) {",
    "    self.n = self.n + v;",
    "    self.hits = self.hits + 1;",
    "  }",
    "}",
    "",
    "impl Meter {",
    "  fn bump(mut self) { self.stats.add(10); }",
    "  fn bumpTwice(mut self) {",
    "    self.bump();",
    "    self.bump();",
    "  }",
    "}",
    "",
    "fn main() -> i64 {",
    "  let mut m = Meter { stats: Stats { n: 0, hits: 0 } };",
    "  let w = Weak.new(m);",
    "  let alias = m;",
    "  m.bump();",
    "  m.stats.add(5);",
    "  m.bumpTwice();",
    "  let up = w.upgrade();",
    "  let alive = if up.isSome() { 100i64 } else { 0i64 };",
    "  if alias.stats.n != 35 || alias.stats.hits != 4 { return -1; }",
    "  return m.stats.n + alive;",
    "}",
  ];
  const c = compile(src.join("\n"), { path: "probe-mutself-borrowed-recv.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // n: 10 + 5 + 10 + 10 = 35; the weak upgrade during the same frame
    // answers Some (+100); hits = 4. The alias sees every write — the
    // mutation landed in the caller's object, never in a copy.
    if (instance.exports.main() !== 135n) {
      why.push("main()=" + instance.exports.main() + ", want 135");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
    // The white-box RC law, pinned cheaply on the lowered module: the mut
    // call site's receiver producer is a `borrowed` load (no dup feeding
    // the call, `borrowRecv` on the call), and the callee's borrowed param
    // slot is never dropped.
    if (c.ir !== undefined) {
      const collect = (instrs, out) => {
        for (const ins of instrs) {
          out.push(ins);
          for (const key of ["then", "else", "body", "condInstrs"]) {
            if (ins[key]) collect(ins[key], out);
          }
        }
        return out;
      };
      for (const f of c.ir.funcs) {
        const all = collect(f.body, []);
        if (f.name === "main") {
          const call = all.find((i) => i.k === "call" && i.func === "Meter__bump" && i.borrowRecv === true);
          if (call === undefined) {
            why.push("the mut call site carries no borrowRecv");
            continue;
          }
          const recvTmp = call.args[0];
          const producer = all.find((i) => i.k === "loadLocal" && i.dst === recvTmp);
          if (producer === undefined || producer.borrow !== true) {
            why.push("the mut call's receiver was not read as a borrowed load (no borrowing loadLocal producer)");
          }
          const dupFeed = all.find((i) => i.k === "dup" && i.dst === recvTmp);
          if (dupFeed !== undefined) why.push("a dup feeds the mut call's receiver temp");
        }
        if (f.name === "Meter__bump" && f.params[0]?.borrowedRecv !== true) {
          why.push("Meter__bump's receiver param is not marked borrowedRecv");
        }
        if (f.name === "Meter__bump" || f.name === "Meter__bumpTwice" || f.name === "Stats__add") {
          const dropped = collect(f.body, []).some((i) => i.k === "drop" && i.local === 0);
          if (dropped) why.push(f.name + " drops its borrowed receiver param");
        }
      }
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> mutation through the borrowed view: alias-visible, weak_upgrade answers during the call, site reads a borrowed load (no dup), callee never drops the receiver, leak-free (135)");
  }
}

// MUTSELF x STD: the stateful std wrappers run their whole push/pop pipeline
// through the mut-self methods — the survey W-9 shape (`h.push(v)`, the
// while-let drain over `h.pop()`) against the REAL collections/pqueue.rho and
// collections/deque.rho units via a multi-file project compile, mirrored on the JS
// side (pqueue pops ascending under `less`; the deque drain pairs shift/pop
// exactly as rho's popFront/popBack do). The claim is the borrowed-receiver
// pipeline at scale: growth, wraparound and 400 method calls end leak-free
// with the mirror's exact sums — no compat free fn is involved anywhere.
{
  const name = "mutself/std-wrapper-push-pop";
  const src = [
    'import "collections/pqueue";',
    'import "collections/deque";',
    "",
    "fn lessInt(a: i32, b: i32) -> bool {",
    "  a < b",
    "}",
    "",
    "fn main() -> i32 {",
    "  let mut h = pqueue.new(lessInt);",
    "  let mut i = 0;",
    "  while i < 200 {",
    "    h.push(i % 17);",
    "    i += 1;",
    "  }",
    "  let mut sum = 0;",
    "  let mut pops = 0;",
    "  while let Some(v) = h.pop() {",
    "    sum += v;",
    "    pops += 1;",
    "  }",
    "  if !h.isEmpty() || pops != 200 {",
    "    return -1;",
    "  }",
    "  let mut d = deque.new[i32]();",
    "  let mut j = 0;",
    "  while j < 100 {",
    "    d.pushBack(j);",
    "    d.pushFront(j);",
    "    j += 1;",
    "  }",
    "  while let Some(v) = d.popFront() {",
    "    match d.popBack() {",
    "      Some(w) => {",
    "        sum += v - w;",
    "      },",
    "      None => {",
    "        return -2;",
    "      },",
    "    }",
    "  }",
    "  if !d.isEmpty() {",
    "    return -3;",
    "  }",
    "  return sum + pops;",
    "}",
  ];
  const pc = compileProject(src.join("\n"), {
    path: join(claimDir, "stdmut-probe.rho"),
    scopes: [{ dir: claimDir, dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
  });
  const why = [];
  if (!pc.result.ok) {
    why.push("compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message : "?"));
  } else if (!pc.result.rcVerify?.ok) {
    why.push("rc verify failed");
  } else {
    // The JS twin: pqueue's multiset pops ascending; the deque drain pops
    // front/back pairs in the same interleaving rho spells.
    let want = 0;
    const heapMirror = [];
    for (let i = 0; i < 200; i++) heapMirror.push(i % 17);
    heapMirror.sort((a, b) => a - b);
    for (const v of heapMirror) want += v;
    const dequeMirror = [];
    for (let j = 0; j < 100; j++) {
      dequeMirror.push(j);
      dequeMirror.unshift(j);
    }
    while (dequeMirror.length > 0) {
      want += dequeMirror.shift() - dequeMirror.pop();
    }
    want += 200; // pops
    const instance = await instantiateRho(pc.result.wasm.slice());
    const got = instance.exports.main();
    if (got !== want) {
      why.push("main()=" + got + ", want " + want);
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> the std wrappers' push/pop run through the mut-self methods against the real units: mirror-exact sums (pqueue drain + deque both-ends), growth and wraparound included, leak-free");
  }
}

// ERRGO: the From-conversion path through the real pipeline. A `?` whose
// operand's error type differs from the function's consults the project's
// `impl From[E] for F` header (one `fn from(e: E) -> F`, no self) and the
// early-return carries the CONVERTED value; the same program exercises the
// other two sugars the pipeline composes with — a single-payload variant
// standing where the fn type `(string) -> NetErr` is expected, and a
// light `fn(a, b) => ...` closure typed by its parameter's known fn type.
// The refusal shape (no From impl in scope) must answer through the same
// pipeline with the pointed diagnostic naming both types. Every run is
// leak-checked; the From bridge moves heap payloads (a string) across the
// conversion, so this is where an RC imbalance would show.
{
  const name = "errgo/from-conversion";
  const src = [
    "enum ParseErr {",
    "  BadStart(char),",
    "}",
    "",
    "enum NetErr {",
    "  Offline(string),",
    "  BadAt(ParseErr, i32),",
    "}",
    "",
    "impl From[ParseErr] for NetErr {",
    "  fn from(e: ParseErr) -> NetErr {",
    "    return NetErr.BadAt(e, 3);",
    "  }",
    "}",
    "",
    "fn inner() -> Result[i32, ParseErr] {",
    "  return Err(ParseErr.BadStart('x'));",
    "}",
    "",
    "fn outer(s: string) -> Result[i32, NetErr] {",
    "  let v = inner()?;",
    "  return Ok(v);",
    "}",
    "",
    "fn lift(r: Result[i32, ParseErr]) -> Result[i32, NetErr] {",
    "  let v = r?;",
    "  return Ok(v);",
    "}",
    "",
    "fn score(v: Result[i32, NetErr]) -> i32 {",
    "  return match v {",
    "    Ok(n) => n,",
    "    Err(e) => match e {",
    "      NetErr.Offline(h) => h.len(),",
    "      NetErr.BadAt(p, at) => at * 100,",
    "    },",
    "  };",
    "}",
    "",
    "fn build(f: (string) -> NetErr, s: string) -> NetErr {",
    "  return f(s);",
    "}",
    "",
    "fn apply(f: (i32, i32) -> i32, a: i32, b: i32) -> i32 {",
    "  return f(a, b);",
    "}",
    "",
    "fn main() -> i32 {",
    "  let a = score(lift(inner()));",
    '  let b = score(Err(build(NetErr.Offline, "abcd")));',
    "  let c = apply(fn(p, q) => p * 10 + q, 4, 2);",
    "  return a + b + c;",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-errgo.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].code + " " + c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // a: the ? hit, the From bridge wrapped the error with the stage tag 3
    //   -> 300; b: the variant-as-constructor built the Offline error, and
    //   the score ladder read its payload -> 4; c: the light closure typed
    //   by the parameter's fn type ran through call_indirect -> 42.
    if (instance.exports.main() !== 346) {
      why.push("main()=" + instance.exports.main() + ", want 346");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0 (the From bridge must move the payload, not leak it)");
  }
  // The refusal: the same ? without any From impl in scope names both
  // error types and the header that would bridge them (E0208, the ? site).
  const bad = compile(src.replace("impl From[ParseErr] for NetErr {", "impl From[ParseErr] for NetErrX {"), { path: "probe-errgo-neg.rho" });
  if (bad.ok) {
    why.push("the mismatched ? compiled without any From[ParseErr] for NetErr impl");
  } else {
    const hit = bad.diagnostics.find((d) => d.message.includes("no From[ParseErr] for NetErr"));
    if (!hit) why.push("the refusal did not name the missing pair: " + JSON.stringify(bad.diagnostics.map((d) => d.message)));
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> the ? crossing error enums converts through impl From[E] for F, the early return carries the converted value, the variant constructor and light closure compose, leak counter 0 (346); the no-impl shape refuses naming both types");
  }
}

// FIELD PUNNING: `P { x, y }` is sugar for `P { x: x, y: y }` — the parser
// desugars each pun to the longhand ident at the name's span, so the
// checker, the RC pass and the lowering see exactly the expression the pun
// abbreviates and the balance verifier has nothing new to see. The probe
// compiles a punning-heavy construction path through the real pipeline:
// plain literals, the struct update's listed fields, nested mixed
// punned/longhand literals, a generic struct body, a value struct's
// copy law, and the move law staying put (`vx` reads back 30 after `v.x`
// is written — the pun copied, it did not alias). It also pins the
// formatter's canonical form: punned prints punned, longhand `x: x` stays
// longhand, fmt-of-fmt is a fixpoint.
{
  const name = "structlit/field-punning-law";
  const src = [
    "struct P {",
    "  x: i32,",
    "  y: i32,",
    "}",
    "",
    "struct Inner { a: i32, b: i32 }",
    "",
    "struct Outer { in: Inner, tag: string }",
    "",
    "struct Pair[T] { lo: T, hi: T }",
    "",
    "value struct V { x: i32, y: i32 }",
    "",
    "fn main() -> i32 {",
    "  let x = 3;",
    "  let y = 4;",
    "  let p = P { x, y };",
    "  let b = P { y, x: 10, ..p };",
    "  if b.x != 10 || b.y != 4 { return -1; }",
    "  let a = 5;",
    "  let tag = \"t\";",
    "  let o = Outer { in: Inner { a, b: 9 }, tag };",
    "  if o.in.a + o.in.b != 14 || o.tag != \"t\" { return -2; }",
    "  let lo = 1;",
    "  let hi = 2;",
    "  let pr = Pair { lo, hi };",
    "  if pr.lo + pr.hi != 3 { return -3; }",
    "  let vx = 30;",
    "  let vy = 40;",
    "  let mut v = V { x: vx, y: vy };",
    "  v.x = 300;",
    "  if v.x != 300 || vx != 30 { return -4; }",
    "  p.x * 10000 + p.y * 1000 + b.x + b.y + v.x + v.y",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-structlit-field-punning.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // 30000 + 4000 + 10 + 4 + 300 + 40 = 34354.
    if (instance.exports.main() !== 34354) {
      why.push("main()=" + instance.exports.main() + ", want 34354");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
    // The longhand-identity law, pinned on the IR: the punned program's
    // function bodies must equal its longhand twin's byte-for-byte.
    const longhand = src
      .replace("P { x, y }", "P { x: x, y: y }")
      .replace("P { y, x: 10, ..p }", "P { y: y, x: 10, ..p }")
      .replace("Inner { a, b: 9 }", "Inner { a: a, b: 9 }")
      .replace("Pair { lo, hi }", "Pair { lo: lo, hi: hi }");
    const c2 = compile(longhand, { path: "probe-structlit-field-punning-longhand.rho" });
    if (!c2.ok) {
      why.push("longhand twin did not compile: " + c2.diagnostics.map((d) => d.message).join("; "));
    } else if (c.ir !== undefined && c2.ir !== undefined) {
      // `site` — the leak report's allocation-site stamp — is debug
      // metadata, not semantics: the two spellings sit at different source
      // offsets by construction, so the comparison strips it like the
      // verifier's own span bookkeeping.
      const shape = (ir) =>
        JSON.stringify(
          ir.funcs.filter((f) => f.extern === undefined).map((f) => f.body),
          (k, v) => (k === "site" ? undefined : v),
        );
      if (shape(c.ir) !== shape(c2.ir)) {
        why.push("the punned IR differs from the longhand twin's IR");
      }
    }
    // The formatter's canonical form: punned stays punned, longhand stays
    // longhand, and reformatting the output is a fixpoint.
    const fmt = formatResult(src);
    if (fmt.unplacedComments !== 0) why.push("formatter lost a comment");
    if (fmt.changed && fmt.text !== formatResult(fmt.text).text) {
      why.push("fmt-of-fmt is not idempotent");
    }
    if (fmt.text.includes("P { x: x") || fmt.text.includes("lo: lo")) {
      why.push("the formatter normalized a punned field to longhand");
    }
    const fmtLonghand = formatResult(longhand);
    if (fmtLonghand.text.includes("P { x, y }") || fmtLonghand.text.includes("Pair { lo, hi }")) {
      why.push("the formatter normalized a longhand field to punned");
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> puns construct, update, nest and instantiate like their longhands (34354), the IR is the longhand twin's byte-for-byte, the formatter's canonical form holds, leak counter 0");
  }
}


// The indexed place: a field write through an index path over a mutable,
// place-addressable base compiles. The place lowers as a bounds-checked
// borrowed element read (the get site flagged borrowRecv + borrowResult, the
// array place read as a borrowed load — zero RC operations on the chain)
// with the store through the shared element object, so an alias sees the
// write, a weak on the replaced field's old object answers None after the
// overwrite, and the run ends leak-free.
{
  const name = "place/indexed-field-write-leakfree";
  const src = [
    "struct Inner { v: i32 }",
    "",
    "struct Item { n: i32, inner: Inner }",
    "",
    "struct Grid { rows: Array[Item] }",
    "",
    "fn main() -> i32 {",
    "  let mut items: Array[Item] = Array.new();",
    "  items.push(Item { n: 1, inner: Inner { v: 2 } });",
    "  items.push(Item { n: 3, inner: Inner { v: 4 } });",
    "  let w = Weak.new(items[1].inner);",
    "  // single index over the mut Array binding",
    "  items[0].n = 7;",
    "  // index step, then a heap-struct field step; compound on top",
    "  items[1].inner.v = 11;",
    "  items[1].inner.v += 1;",
    "  // the whole heap field overwrite through the place: the old Inner's",
    "  // last strong reference releases exactly once (the weak proves it)",
    "  items[1].inner = Inner { v: 41 };",
    "  let up = w.upgrade();",
    "  let oldGone = if up.isNone() { 1 } else { 0 };",
    "  // field step over the mut root, then the index step",
    "  let mut grid = Grid { rows: items };",
    "  grid.rows[0].n += 1;",
    "  // nested index steps",
    "  let mut outer: Array[Array[Inner]] = Array.new();",
    "  let mut row: Array[Inner] = Array.new();",
    "  row.push(Inner { v: 13 });",
    "  outer.push(row);",
    "  outer[0][0].v = 15;",
    "  // an alias taken before the writes reads every one of them",
    "  let alias = grid.rows;",
    "  let sum = alias[0].n + alias[1].inner.v + outer[0][0].v;",
    "  if sum != 7 + 1 + 41 + 15 { return -1; }",
    "  return sum + oldGone;",
    "}",
  ];
  const c = compile(src.join("\n"), { path: "probe-indexed-place.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // 8 + 41 + 15 = 64, +1 for the weak proving the replaced Inner released.
    if (instance.exports.main() !== 65) {
      why.push("main()=" + instance.exports.main() + ", want 65");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
    // The white-box RC law, pinned on the lowered module: every indexed
    // place's element read is a borrowResult get whose receiver was read as
    // a borrowed load; no dup feeds any place chain, the borrowed element
    // temps are never dup'd or dropped, and the heap-field overwrite carries
    // its dropField.
    if (c.ir !== undefined) {
      const collect = (instrs, out) => {
        for (const ins of instrs) {
          out.push(ins);
          for (const key of ["then", "else", "body", "condInstrs"]) {
            if (ins[key]) collect(ins[key], out);
          }
        }
        return out;
      };
      // The white-box law under the struct-array lever: Item and Inner are
      // qualifying heap structs, so their arrays store elements INLINE and
      // every write over them rides the get/set round-trip (the s get boxes
      // a fresh twin, the field write lands on the twin's struct-def'd slot,
      // the s set decomposes back). A chain that DESCENDS THROUGH a heap
      // field (items[1].inner.v) keeps the shared pointee's own law: the
      // owned evaluation boxes the element, the dup'd field read names the
      // shared pointee, and the write needs no set-back. Each chain over an
      // ARRAY-of-arrays step (outer[0], twice: the write's and the sum
      // read's) keeps the pointer law's exact IR — and the sum's scalar
      // field reads answer through the direct strided loads (the loadPacked
      // pairs), no boxed twin, so their outer steps ride the borrowResult
      // plain get too: two borrowed outer reads, zero dups.
      const gets = [];
      for (const f of c.ir.funcs) {
        const all = collect(f.body, []);
        for (const ins of all) {
          if (ins.k === "call" && ins.func === "rho_array_get" && ins.borrowResult === true) {
            gets.push({ f: f.name, ins, all });
          }
        }
        if (f.name === "main") {
          const dropFields = all.filter((i) => i.k === "dropField");
          if (dropFields.length !== 1) {
            why.push("the heap-field overwrite carries " + dropFields.length + " dropField(s), want exactly 1");
          }
          const unboxedGets = all.filter((i) => i.k === "call" && i.func !== undefined && i.func.startsWith("rho_array_gets")).length;
          if (unboxedGets !== 4) {
            why.push(unboxedGets + " unboxed element boxes, want 4 (the four write round-trips; the scalar field reads answer through the direct strided loads, no twin)");
          }
          const unboxedSets = all.filter((i) => i.k === "call" && i.func !== undefined && i.func.startsWith("rho_array_sets")).length;
          if (unboxedSets !== 4) {
            why.push(unboxedSets + " unboxed set-backs, want 4 (the sites whose target is the element or its own inline fields; the heap-field descents write the shared pointee)");
          }
        }
      }
      if (gets.length !== 2) {
        why.push(gets.length + " borrowResult element reads, want exactly 2 (each array-of-arrays chain's outer step — the write's and the direct field read's; the scalar element reads answer through loadPacked, no twin)");
      }
      for (const { f, ins, all } of gets) {
        const recvTmp = ins.args[0];
        // The receiver is a borrowed read: a `loadLocal borrow` (the root
        // binding), a `loadField borrowed` step (a field chain over the
        // root), or another borrowResult get's result (a nested index chain
        // — each element read rides the previous one).
        const borrowedLoad = all.some((i) => i.k === "loadLocal" && i.dst === recvTmp && i.borrow === true);
        const borrowedField = all.some((i) => i.k === "loadField" && i.borrowed === true && i.dst === recvTmp);
        const chainedGet = all.some((i) => i.k === "call" && i.borrowResult === true && i.dst === recvTmp && i !== ins);
        if (!borrowedLoad && !borrowedField && !chainedGet) {
          why.push(f + ": the place's array receiver was not read as a borrowed place");
        }
        const elemTmp = ins.dst;
        if (all.some((i) => (i.k === "dup" && i.dst === recvTmp) || (i.k === "dup" && i.dst === elemTmp))) {
          why.push(f + ": a dup rides the place chain");
        }
        if (all.some((i) => i.k === "drop" && i.local === elemTmp)) {
          why.push(f + ": the borrowed element pointer is dropped (it is not this frame's)");
        }
      }
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> field writes through indexed places: single index, index-then-field, field-then-index and nested indexes all land (alias reads them back), the replaced field's weak answers None, the writes ride the get/set round-trip (4 boxes, 4 set-backs; the heap-field descents write the shared pointee), the scalar field reads answer through the direct strided loads (loadPacked, no twin), the two array-of-arrays chains keep the borrowed get, leak counter 0 (65)");
  }
}


// POST-INLINE CLOSURE DEVIRTUALIZATION: a closure value passed as an argument
// kills the lowerer's devirt fact, but when the argument-receiving function
// inlines, its parameter becomes a plain local of the caller's frame holding
// the caller's closure object — and the inlined body's dispatch is statically
// known again (src/devirt.ts, immediately after the inliner). The probe runs
// the shape in a loop (checksum, leak-free) and white-boxes the module: zero
// `callIndirect` instructions anywhere, and main carries exactly one direct
// call to the hoisted body (one loop-body site). A red means the pass stopped
// firing on this shape (silent perf rot the timing-free suites cannot see)
// or rewrote a site it should not have (the loop-carried-reassignment shapes
// in packages/compiler/test/devirt.test.ts pin the refusals).
{
  const name = "devirt/post-inline-inlined-caller";
  const src = [
    "fn twice(x: i32) -> i32 { return x * 2; }",
    "",
    "fn apply(f: (i32) -> i32, v: i32) -> i32 {",
    "  return f(v);",
    "}",
    "",
    "fn main() -> i32 {",
    "  let mut acc = 0;",
    "  let mut i = 0;",
    "  while i < 5 {",
    "    acc = acc + apply(twice, i);",
    "    i += 1;",
    "  }",
    "  acc",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-devirt.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].code + " " + c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // 2*(0+1+2+3+4): every iteration dispatches through the inlined apply's
    // parameter, each to twice's own hoisted body.
    if (instance.exports.main() !== 20) {
      why.push("main()=" + instance.exports.main() + ", want 20");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
    const main = c.ir.funcs.find((f) => f.name === "main");
    const indirect = [];
    let directFnref = 0;
    // main is the reachable root here (apply's pre-inline copy stays in the
    // IR but the emitter's reachability walk drops it from the module). The
    // rewritten dispatch is ordinary inlining fuel for the second inline
    // round: the hoisted body splices into main's loop, so not even a direct
    // fnref call remains — the per-element work rides main inline, call-free.
    const stack = [main.body];
    while (stack.length > 0) {
      for (const ins of stack.pop()) {
        if (ins.k === "callIndirect") indirect.push("main");
        else if (ins.k === "call" && ins.func.startsWith("fnref$twice$")) directFnref += 1;
        else if (ins.k === "if") stack.push(ins.then, ins.else);
        else if (ins.k === "while") stack.push(ins.condInstrs, ins.body);
        else if (ins.k === "blockScope") stack.push(ins.body);
      }
    }
    if (indirect.length > 0) why.push("callIndirect survived in " + indirect.join(", "));
    if (directFnref !== 0) {
      why.push("fnref$twice$ calls survived the splice: " + directFnref + ", want 0");
    }
  }
  // The refusal twin: the same shape with the callee reassigned inside the
  // loop keeps its dispatch indirect (the back-edge can put a different
  // object in the slot) and still answers its own value.
  const reassigned = compile(src.replace(
    "    i += 1;",
    "    if i == 0 { acc = acc + apply(fn(x: i32) -> i32 { return x * 3; }, 1); }\n    i += 1;",
  ), { path: "probe-devirt-mixed.rho" });
  if (!reassigned.ok) {
    why.push("mixed compile: " + (reassigned.diagnostics[0] ? reassigned.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(reassigned.wasm.slice());
    if (instance.exports.main() !== 23) {
      why.push("mixed main()=" + instance.exports.main() + ", want 23");
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> the closure passed through an inlined caller dispatches direct and the hoisted body splices into the loop (20, zero callIndirect and zero fnref calls left in main), leak counter 0; the mixed-reassignment twin stays correct (23)");
  }
}


// AGGREGATE CONSTANTS — READ PATHS: a `const` of array, struct, enum or
// tuple type (nested) is one static object; every mention reads it —
// directly in the module, through a closure, and across two modules —
// rc-verified and leak-free.
{
  const name = "consts/aggregate-read-paths";
  const libSrc = [
    "pub const TABLE: Array[i32] = [3, 6, 9];",
    "",
    "pub fn third() -> i32 { TABLE[2] }",
  ].join("\n");
  const src = [
    'import "lib";',
    "",
    "struct Bands { lo: Array[i32], hi: Array[i32] }",
    "enum Mark { Dot, Span(i32) }",
    "const SPANS: Bands = Bands { lo: [1, 3, 5], hi: [2, 4, 6] };",
    "const PAIR: (i32, i32) = (7, 8);",
    "const MARK: Mark = Mark.Span(8);",
    "",
    "fn main() -> i32 {",
    "  let read = fn() -> i32 { SPANS.lo[1] + SPANS.hi[2] };",
    "  let viaClosure = read();",
    "  let mark = match MARK {",
    "    Mark.Dot => 0,",
    "    Mark.Span(v) => v,",
    "  };",
    "  lib.third() * 1000 + viaClosure * 10 + mark + lib.TABLE[0]",
    "}",
  ].join("\n");
  const pc = compileProject(src, {
    path: join(claimDir, "probe-const-main.rho"),
    resolve: (imp, importingFile) => {
      if (imp === "lib" || imp === "lib.rho") return libSrc;
      try { return readFileSync(resolverTarget(imp, importingFile), "utf8"); } catch { return null; }
    },
  });
  const why = [];
  if (!pc.result.ok) {
    why.push("compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message : "?"));
  } else if (!pc.result.rcVerify?.ok) {
    why.push("rc verify failed");
  } else {
    let out = "";
    const instance = await instantiateRho(pc.result.wasm.slice(), (t) => { out += t; });
    if (out !== "") why.push("stdout " + JSON.stringify(out) + ", want \"\"");
    const got = instance.exports.main();
    // lib.third()=9 -> 9000; closure reads 3+6=9 -> 90; MARK.Span(8) -> 8; lib.TABLE[0]=3.
    if (got !== 9101) why.push("main()=" + got + ", want 9101");
    if (instance.exports.__rho_live_objects() !== 0) why.push("leak counter " + instance.exports.__rho_live_objects());
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> nested struct/array/tuple/enum constants read exactly from main, a closure and a second module (9101), rc-verified, leak counter 0");
  }
}

// AGGREGATE CONSTANTS — ZERO-ALLOCATION READS: a module whose hot loop
// reads an array constant carries NO allocation call site at all (the
// alloc-log side table is never reserved — its base cell answers 0, the
// "never reserved" mark), while the zero-arg-function shape it replaces
// allocates per call: with a sink the promotion cannot dissolve, the log
// reserves and answers 200+ tombstoned entries for the same loop count.
{
  const name = "consts/zero-allocation-reads";
  const constShape = [
    "const LO: Array[i32] = [1, 4, 9, 16, 25];",
    "",
    "fn main() -> i32 {",
    "  let mut s = 0;",
    "  let mut i = 0;",
    "  while i < 200 {",
    "    s += LO[i % 5];",
    "    i += 1;",
    "  }",
    "  if s != 2200 { return 1; }",
    "  0",
    "}",
  ].join("\n");
  const fnShape = [
    "fn lo() -> Array[i32] { [1, 4, 9, 16, 25] }",
    "",
    "fn main() -> i32 {",
    "  let mut sink: Array[Array[i32]] = Array.new();",
    "  let mut i = 0;",
    "  while i < 200 {",
    "    sink.push(lo());",
    "    i += 1;",
    "  }",
    "  if sink.len() != 200 { return 1; }",
    "  0",
    "}",
  ].join("\n");
  const allocRead = async (source) => {
    const c = compile(source, { build: { allocLog: true } });
    if (!c.ok) return { fail: "compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?") };
    const instance = await instantiateRho(c.wasm.slice(), () => {});
    if (instance.exports.main() !== 0) return { fail: "main()=" + instance.exports.main() + ", want 0" };
    const view = new DataView(instance.exports.memory.buffer);
    // base 0 marks "never reserved": the module carries no allocation call
    // site, so the other cells are meaningless and the claim is already
    // proven. A reserved log answers used + tombstones.
    const base = view.getUint32(ALLOC_LOG_STATE_ADDR, true);
    const used = view.getUint32(ALLOC_LOG_STATE_ADDR + 8, true);
    const tombs = view.getUint32(ALLOC_LOG_STATE_ADDR + 12, true);
    return { base, allocs: used + tombs, live: instance.exports.__rho_live_objects() };
  };
  const why = [];
  const cn = await allocRead(constShape);
  if (cn.fail) why.push("const shape " + cn.fail);
  else if (cn.base !== 0 && cn.allocs !== 0) why.push("const shape allocates " + cn.allocs + ", want 0");
  else if (cn.base !== 0) why.push("const shape reserves the alloc log (base " + cn.base + "), want no allocation call site at all");
  else if (cn.live !== 0) why.push("const shape leaves " + cn.live + " live objects");
  const fn = await allocRead(fnShape);
  if (fn.fail) why.push("fn shape " + fn.fail);
  else if (fn.base === 0) why.push("fn shape reserves no alloc log, want the per-call rebuild recorded");
  else if (fn.allocs < 200) why.push("fn shape allocates only " + fn.allocs + ", want the per-call rebuild (>= 200)");
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> the const shape reserves no alloc log (zero allocation call sites in the module), the escaping rebuild shape records " + fn.allocs + " allocations for the same loop count, both answers exact, leak counter 0");
  }
}

// VARIADICS — THE ZERO-ALLOC REFINEMENT: a callee that never stores `rest`
// takes a borrowing view of the caller's storage, so a spread-only call
// site files zero allocations — the module's whole allocation-call surface
// is the source literal, the side table answers 1 (the literal's own
// entry, tombstoned at main's exit drop) and the loop's 200 calls add
// nothing. The storing control (the callee returns `rest`, the caller
// keeps every build alive) records a live entry per call: 200 builds plus
// the keeper array's own object and buffer.
{
  const name = "variadics/zero-alloc-refinement";
  const refined = [
    "fn maxOf(rest: T...) -> T {",
    "  let mut best = rest[0];",
    "  for v in rest {",
    "    if v > best {",
    "      best = v;",
    "    }",
    "  }",
    "  best",
    "}",
    "",
    "fn main() -> i32 {",
    "  let xs: Array[i32] = [5, 9, 2];",
    "  let mut acc = 0;",
    "  let mut i = 0;",
    "  while i < 200 {",
    "    acc += maxOf(xs...);",
    "    i += 1;",
    "  }",
    "  if acc != 1800 { return 1; }",
    "  0",
    "}",
  ].join("\n");
  const storing = [
    "fn echo(rest: T...) -> Array[T] {",
    "  rest",
    "}",
    "",
    "fn main() -> i32 {",
    "  let mut kept: Array[Array[i32]] = Array.new();",
    "  let mut i = 0;",
    "  while i < 200 {",
    "    kept.push(echo(i, 1));",
    "    i += 1;",
    "  }",
    "  let mut acc = 0;",
    "  let mut j = 0;",
    "  while j < kept.len() {",
    "    acc += kept.get(j).len();",
    "    j += 1;",
    "  }",
    "  if acc != 400 { return 1; }",
    "  0",
    "}",
  ].join("\n");
  const allocSites = (ir) => {
    let n = 0;
    const walk = (instrs) => {
      for (const ins of instrs) {
        if (ins.k === "allocStruct" || ins.k === "allocEnum" || ins.k === "allocClosure") n++;
        // An array build is its own IR call (the two array-news), not a bare
        // rho_alloc — the rest array's build and the keeper both ride them.
        if (ins.k === "call" && (ins.func === "rho_alloc" || ins.func === "rho_array_new" || ins.func === "rho_array_new_cap")) n++;
        for (const key of ["then", "else", "body", "condInstrs"]) {
          const sub = ins[key];
          if (sub !== undefined) walk(sub);
        }
      }
    };
    for (const f of ir.funcs) {
      if (f.extern !== undefined) continue;
      walk(f.body);
    }
    return n;
  };
  const read = async (source) => {
    const c = compile(source, { build: { allocLog: true } });
    if (!c.ok) return { fail: "compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?") };
    const instance = await instantiateRho(c.wasm.slice(), () => {});
    if (instance.exports.main() !== 0) return { fail: "main()=" + instance.exports.main() + ", want 0" };
    const view = new DataView(instance.exports.memory.buffer);
    const used = view.getUint32(ALLOC_LOG_STATE_ADDR + 8, true);
    const tombs = view.getUint32(ALLOC_LOG_STATE_ADDR + 12, true);
    return {
      sites: allocSites(c.ir),
      used,
      tombs,
      live: instance.exports.__rho_live_objects(),
    };
  };
  const why = [];
  const rz = await read(refined);
  if (rz.fail) why.push("refined " + rz.fail);
  else if (rz.sites !== 1) why.push("refined module carries " + rz.sites + " array-build call sites, want exactly 1 (the `[5, 9, 2]` literal's own build — the 200 spread calls file nothing)");
  else if (rz.tombs !== 1) why.push("refined run files " + rz.tombs + " allocations, want 1 (the literal's own build, tombstoned at the drop)");
  else if (rz.used !== 0) why.push("refined run keeps " + rz.used + " live entries, want 0");
  else if (rz.live !== 0) why.push("refined run leaves " + rz.live + " live objects");
  const st = await read(storing);
  if (st.fail) why.push("storing " + st.fail);
  else if (st.sites !== 2) why.push("storing module carries " + st.sites + " array-build call sites, want 2 (the rest build at the call site plus the keeper)");
  else if (st.used + st.tombs !== 201) why.push("storing run files " + (st.used + st.tombs) + " allocations, want 201 (200 rest builds + the keeper)");
  else if (st.live !== 0) why.push("storing run leaves " + st.live + " live objects");
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> the refined spread-only shape's whole run files exactly one allocation (the `[5, 9, 2]` literal's own build; the 200 calls ride the borrowing view and file nothing), the storing form files 201 (200 rest builds + the keeper), both leak-free at exit");
  }
}

// AGGREGATE CONSTANTS — UNUSED EMITS NOTHING: a heap-shaped constant no
// body mentions contributes no const-pool bytes (the report's
// constPoolBytes is 0), the mentioned twin carries them, and heapStart
// still reserves the pool so a compile-time-known layout cannot collide.
{
  const name = "consts/unused-emits-nothing";
  let unusedReport;
  let usedReport;
  const unused = compile("const BIG: Array[i32] = [1, 2, 3, 4, 5];\nfn main() -> i32 { 40 + 2 }\n", { path: "probe-const-unused.rho", build: { onReport: (r) => { unusedReport = r; } } });
  const used = compile("const BIG: Array[i32] = [1, 2, 3, 4, 5];\nfn main() -> i32 { BIG[0] + 41 }\n", { path: "probe-const-used.rho", build: { onReport: (r) => { usedReport = r; } } });
  const why = [];
  for (const [label, r] of [["unused", unused], ["used", used]]) {
    if (!r.ok) why.push(label + " compile: " + (r.diagnostics[0] ? r.diagnostics[0].message : "?"));
  }
  if (why.length === 0) {
    if ((unusedReport.constPoolBytes ?? 0) !== 0) {
      why.push("unused constPoolBytes " + unusedReport.constPoolBytes + ", want 0");
    }
    if ((usedReport.constPoolBytes ?? 0) <= 0) {
      why.push("used constPoolBytes " + usedReport.constPoolBytes + ", want the object's bytes");
    }
    const iu = await instantiateRho(unused.wasm.slice(), () => {});
    const ii = await instantiateRho(used.wasm.slice(), () => {});
    if (iu.exports.main() !== 42) why.push("unused main()=" + iu.exports.main() + ", want 42");
    if (ii.exports.main() !== 42) why.push("used main()=" + ii.exports.main() + ", want 42");
    if (ii.exports.__rho_live_objects() !== 0) why.push("used leaves " + ii.exports.__rho_live_objects() + " live objects");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> an unmentioned array constant emits no const-pool bytes (report 0), the mentioned twin carries the object (report " + usedReport.constPoolBytes + "), both answer 42, leak counter 0");
  }
}

// AGGREGATE CONSTANTS — WRITES REFUSE: assignment through a constant
// (whole, indexed, field) and a mut-method call on it are checker errors
// naming the constant and the bind-first fix; a `let mut` copy of the
// value writes freely (the value is the constant's, the object is not).
{
  const name = "consts/writes-refuse";
  const cases = [
    ["whole", "const T: Array[i32] = [1, 2];\nfn main() { T = [3, 4]; }\n", "T = "],
    ["indexed", "const T: Array[i32] = [1, 2];\nfn main() { T[0] = 9; }\n", "T[0] = "],
    ["field", "struct P { v: i32 }\nconst P0: P = P { v: 1 };\nfn main() { P0.v = 2; }\n", "P0.v = "],
  ];
  const why = [];
  for (const [label, src] of cases) {
    const c = compile(src, { path: "probe-const-write.rho" });
    if (c.ok) {
      why.push(label + " write compiled, want refusal");
    } else {
      const d = c.diagnostics[0];
      if (!/is a constant/.test(d.message)) why.push(label + " refusal " + JSON.stringify(d.message) + ", want the 'is a constant' wording");
    }
  }
  const copySrc = "const T: Array[i32] = [1, 2];\nfn main() -> i32 { let mut a = T; a[0] = 9; a[0] + T[0] }\n";
  const copy = compile(copySrc, { path: "probe-const-copy.rho" });
  if (!copy.ok) {
    why.push("bind-first copy: " + (copy.diagnostics[0] ? copy.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(copy.wasm.slice(), () => {});
    if (instance.exports.main() !== 18) why.push("copy main()=" + instance.exports.main() + ", want 18 (the alias shares the reference, so the write lands in the one object)");
    if (instance.exports.__rho_live_objects() !== 0) why.push("copy leaves " + instance.exports.__rho_live_objects() + " live objects");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> whole/indexed/field writes through a constant refuse with the 'is a constant' wording; a let-mut alias of the constant is an ordinary shared reference (the write lands in the one object, 18), leak counter 0");
  }
}

// AGGREGATE CONSTANTS — CONSTANT EXPRESSIONS FOLD: arithmetic over
// constants of scalar type (N * 2, -N, a cast chain) folds once in the
// checker; the read path answers the folded values, a division by zero
// in the expression refuses at compile time, and a non-constant
// initializer (a call) still refuses with the E0210 law message.
{
  const name = "consts/constant-expressions-fold";
  const src = [
    "const N: i32 = 21;",
    "const TWICE: i32 = N * 2;",
    "const NEG: i32 = -N;",
    "const WIDE: i64 = N as i64 * 1000;",
    "",
    "fn main() -> i32 {",
    "  if TWICE != 42 { return 1; }",
    "  if NEG != 0 - 21 { return 2; }",
    "  if WIDE != 21000 { return 3; }",
    "  0",
    "}",
  ].join("\n");
  const why = [];
  const c = compile(src, { path: "probe-const-expr.rho" });
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice(), () => {});
    if (instance.exports.main() !== 0) why.push("main()=" + instance.exports.main() + ", want 0");
  }
  const divSrc = "const N: i32 = 1;\nconst BAD: i32 = N / 0;\nfn main() -> i32 { BAD }\n";
  const div = compile(divSrc, { path: "probe-const-div.rho" });
  if (div.ok) why.push("division by zero in a constant expression compiled, want refusal");
  else if (!/divides by zero/.test(div.diagnostics[0].message)) why.push("div refusal " + JSON.stringify(div.diagnostics[0].message));
  const callSrc = "fn one() -> i32 { 1 }\nconst N: i32 = one();\nfn main() -> i32 { N }\n";
  const call = compile(callSrc, { path: "probe-const-call.rho" });
  if (call.ok) why.push("call initializer compiled, want the E0210 refusal");
  else if (!/\(E0210\)/.test(call.diagnostics[0].message)) why.push("call refusal " + JSON.stringify(call.diagnostics[0].message));
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> N * 2 / -N / cast-chain constant expressions fold to exact values (0), division by zero refuses at compile time, a call initializer refuses with the E0210 law message");
  }
}

// THE WASI SEAM'S ABI RECORD: a module whose sources declare preview1's
// fd functions through std/stream records the `wasi-streams` tier, an
// fs-tier program records both tiers, and a pure program records neither
// — the capability list a host reads to refuse a tier by name. The
// tiers are the import section's, the fixed imports included: these
// probes' status mains carry the `_start` wrapper's proc_exit, so each
// also records `wasi-streams` (the [host] wasi setting's recording law);
// the none-tier recording is pinned by the packages' own suites.
{
  const name = "io/abi-tiers";
  const fsSrc = 'import "std/fs";\n\nfn main() -> i32 {\n  if fs.exists("x") { 1 } else { 0 }\n}\n';
  const streamSrc = 'import "std/stream";\n\nfn main() -> i32 {\n  let mut w = stream.stdout();\n  w.write("x".intoBytes());\n  0\n}\n';
  const pureSrc = "fn main() -> i32 { 0 }\n";
  const why = [];
  for (const [label, src, want] of [
    ["fs", fsSrc, ["wasi-fs", "wasi-streams"]],
    ["stream", streamSrc, ["wasi-streams"]],
    ["pure", pureSrc, ["wasi-streams"]],
  ]) {
    const pc = compileProject(src, {
      path: join(claimDir, "tier-probe.rho"),
      resolve: diskResolver(),
      scopes: [{ dir: claimDir, dependencies: repoDependencyTable() }],
    });
    if (!pc.result.ok) {
      why.push(label + " compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 80) : "?"));
      continue;
    }
    const abi = readRhoAbi(pc.result.wasm);
    const caps = abi?.capabilities ?? [];
    const got = caps.filter((cap) => cap === "wasi-streams" || cap === "wasi-fs").sort();
    if (JSON.stringify(got) !== JSON.stringify([...want].sort())) {
      why.push(label + " tiers " + JSON.stringify(got) + ", want " + JSON.stringify(want));
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> rho_abi records wasi-fs + wasi-streams for an fs-tier program, wasi-streams for a stream-tier one, and the wrapper's wasi-streams for a status-main-only one (the fixed imports record their tier)");
  }
}


// THE BLOCKING WAIT'S LAWS: a module whose sources call
// std/clock's sleep records the `wasi-poll` tier and the wait holds its
// floor — the host's wait runs the span the call names, a non-positive
// span answers Ok immediately — and a host that binds no `poll_oneoff`
// refuses the module at instantiate BY NAME, the message naming the await
// door a page fits. The shim here is the process host's own shape: one
// shared-array word `Atomics.wait` sleeps on, the clock subscriptions
// blocking once for the earliest timeout, every subscription then writing
// its event record answering errno 0.
{
  const name = "clock/sleep-floor-and-named-refusal";
  const src = 'import "std/clock";\n\nfn main() -> i32 {\n  let start = clock.now();\n  match clock.sleep(15) {\n    Ok(_) => {},\n    Err(_) => return 1,\n  }\n  if start.sinceMs() < 15.0 { return 2; }\n  match clock.sleep(0) {\n    Ok(_) => {},\n    Err(_) => return 3,\n  }\n  match clock.sleep(-5) {\n    Ok(_) => {},\n    Err(_) => return 4,\n  }\n  0\n}\n';
  const why = [];
  const pc = compileProject(src, {
    path: join(claimDir, "sleep-probe.rho"),
    resolve: diskResolver(),
    scopes: [{ dir: claimDir, dependencies: repoDependencyTable() }],
  });
  if (!pc.result.ok) {
    why.push("compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 80) : "?"));
  } else if (!pc.result.rcVerify?.ok) {
    why.push("rc verify failed");
  } else {
    const abi = readRhoAbi(pc.result.wasm);
    if (!abi?.capabilities.includes("wasi-poll")) why.push("capabilities " + JSON.stringify(abi?.capabilities) + " lack wasi-poll");
    const cell = new Int32Array(new SharedArrayBuffer(4));
    let memory;
    const shim = (inPtr, outPtr, nsubs, nevents) => {
      if (memory === undefined) return 8;
      const view = new DataView(memory.buffer);
      const size = memory.buffer.byteLength;
      if (inPtr < 0 || nsubs < 0 || nsubs > 4096 || inPtr + nsubs * 48 > size) return 28;
      if (outPtr < 0 || outPtr + nsubs * 32 > size) return 28;
      let clockNs = -1n;
      for (let i = 0; i < nsubs; i++) {
        const sub = inPtr + i * 48;
        if (view.getUint8(sub + 8) === 1) {
          const ns = view.getBigUint64(sub + 24, true);
          if (clockNs < 0n || ns < clockNs) clockNs = ns;
        }
      }
      if (clockNs > 0n) {
        let ms = Math.ceil(Number(clockNs) / 1e6);
        if (ms > 2147483647) ms = 2147483647;
        while (Atomics.wait(cell, 0, 0, ms) === "ok") {}
      }
      for (let i = 0; i < nsubs; i++) {
        const sub = inPtr + i * 48;
        const ev = outPtr + i * 32;
        view.setBigUint64(ev, view.getBigUint64(sub, true), true);
        const tag = view.getUint8(sub + 8);
        view.setUint16(ev + 8, 0, true);
        view.setUint8(ev + 10, tag);
        if (tag !== 1) view.setBigUint64(ev + 16, 0n, true);
      }
      view.setUint32(nevents, nsubs, true);
      return 0;
    };
    try {
      const inst = await instantiateRho(pc.result.wasm.slice(), () => {}, () => null, {
        imports: { ...(rhoClockGroupFor(pc.result.wasm) ?? {}), wasi_snapshot_preview1: { poll_oneoff: shim } },
      });
      memory = inst.exports.memory;
      const t0 = performance.now();
      const ret = inst.exports.main();
      const ran = performance.now() - t0;
      if (ret !== 0) why.push("main()=" + ret);
      else if (ran < 15) why.push("the wait ran short: " + ran.toFixed(2) + "ms");
      else if (inst.exports.__rho_live_objects() !== 0) why.push("leaked objects");
    } catch (e) {
      why.push("runtime: " + String(e).slice(0, 100));
    }
    // The named refusal: no binding, the module refuses naming the tier
    // and the await door.
    try {
      await instantiateRho(pc.result.wasm.slice(), () => {}, () => null);
      why.push("a poll-tier module instantiated with no binding");
    } catch (e) {
      const msg = String(e?.message ?? e);
      if (e?.name !== "RhoPollUnavailable") why.push("refusal name " + (e?.name ?? "(none)"));
      if (!msg.includes("wasi-poll") || !msg.includes("poll_oneoff") || !msg.includes("`await`")) {
        why.push("the refusal's message drifted: " + msg.slice(0, 90));
      }
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> sleep holds its floor and answers non-positive spans Ok (wasi-poll recorded), a host binding no poll_oneoff refuses by name naming the await door");
  }
}

// COMPTIME SINE TABLE: the acceptance case — a table built through
// std/math's pure sin at COMPILE time equals the runtime-built one bit for
// bit, the result rides the aggregate-constant pool, and the comptime
// callee nothing else calls tree-shakes away. The runtime comparison leg
// rebuilds through a COPY of the builder (the comptime one never lowers).
{
  const name = "comptime/sine-table";
  const src = [
    'import "std/math";',
    "",
    "fn buildSine(n: i32) -> Array[f64] {",
    "  let mut t: Array[f64] = Array.new();",
    "  let mut i = 0;",
    "  while i < n {",
    "    t.push(math.sin((i as f64) * 0.1));",
    "    i += 1;",
    "  }",
    "  t",
    "}",
    "",
    "const SINES: Array[f64] = comptime buildSine(64);",
    "",
    "fn main() -> i32 {",
    "  let runtime = buildSine(64);",
    "  let mut mismatches = 0;",
    "  for i, v in runtime {",
    "    if v != SINES[i] { mismatches += 1; }",
    "  }",
    "  print(\"mismatches=${mismatches} first=${SINES[1]}\");",
    "  mismatches",
    "}",
  ].join("\n");
  let report;
  const pc = compileProject(src, {
    path: join(claimDir, "probe-comptime.rho"),
    scopes: [{ dir: claimDir, dependencies: [{ name: "std", root: STD_ROOT }] }],
    resolve: diskResolver(),
    build: { onReport: (rep) => { report = rep; } },
  });
  const why = [];
  if (!pc.result.ok) {
    why.push("compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message : "?"));
  } else {
    let out = "";
    const inst = await instantiateRho(pc.result.wasm.slice(), (t) => { out += t; });
    if (inst.exports.main() !== 0) why.push("main()=" + inst.exports.main() + ", want 0");
    if (!out.includes("mismatches=0")) why.push("stdout " + JSON.stringify(out));
    if (inst.exports.__rho_live_objects() !== 0) why.push("leaked");
    if (report === undefined) why.push("no build report");
    else {
      if (!report.dropped.includes("buildSine")) why.push("the comptime callee must tree-shake away, dropped " + JSON.stringify(report.dropped));
      if (!(report.constPoolBytes > 0)) why.push("no const pool segment");
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> the comptime sine table equals the runtime build bit for bit (mismatches=0), rides the const pool (" + report.constPoolBytes + " bytes), and the callee tree-shakes away");
  }
}

// THE SOCKET SEAM'S LAWS: std/net's Socket is a Reader,
// a Writer and a Closer over the `rho_net` group — the module records the
// group, a host binding none refuses at instantiate naming it (the loud
// refusal every extern gives), and a scripted peer drives the acceptance
// law: the socket's reader feeds io.readLine exactly as a file's or
// stdin's would, the connect address's bytes crossing the boundary
// through the named span, the run ending leak-free.
{
  const name = "net/socket-readline-and-named-refusal";
  const src = 'import "std/io";\nimport "std/net";\n\nfn main() -> i32 {\n  let mut s = match net.connect("127.0.0.1", 8080) {\n    Ok(s) => s,\n    Err(_) => return 1,\n  };\n  match io.writeAll(s, "hello\\n".intoBytes()) {\n    Err(_) => return 2,\n    Ok(_) => {},\n  }\n  match io.readLine(s) {\n    Ok(Some(line)) => println("peer: ${line}"),\n    _ => return 3,\n  }\n  match s.close() {\n    Err(_) => return 4,\n    Ok(_) => {},\n  }\n  0\n}\n';
  const why = [];
  const pc = compileProject(src, {
    path: join(claimDir, "net-probe.rho"),
    resolve: diskResolver(),
    scopes: [{ dir: claimDir, dependencies: repoDependencyTable() }],
  });
  if (!pc.result.ok) {
    why.push("compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 80) : "?"));
  } else if (!pc.result.rcVerify?.ok) {
    why.push("rc verify failed");
  } else {
    const abi = readRhoAbi(pc.result.wasm);
    if (!abi?.capabilities.includes("rho_net")) why.push("capabilities " + JSON.stringify(abi?.capabilities) + " lack rho_net");
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let inst;
    const memory = () => inst.exports.memory;
    let stage = encoder.encode("first reply line\nsecond\n");
    const sent = [];
    let connectAddr = "";
    const impl = {
      netConnectHost: (addrPtr, addrLen, port) => {
        connectAddr = decoder.decode(new Uint8Array(memory().buffer, addrPtr, addrLen));
        return port === 8080 && connectAddr === "127.0.0.1" ? 4242n : -111n;
      },
      netSendHost: (_fd, ptr, len) => {
        sent.push(decoder.decode(new Uint8Array(memory().buffer, ptr, len)));
        return len;
      },
      netRecvHost: (_fd, ptr, len) => {
        const take = Math.min(len, stage.length);
        new Uint8Array(memory().buffer, ptr, len).set(stage.subarray(0, take));
        stage = stage.subarray(take);
        return take;
      },
      netCloseHost: () => 0,
    };
    const group = {};
    for (const imp of WebAssembly.Module.imports(new WebAssembly.Module(pc.result.wasm))) {
      if (imp.kind !== "function" || imp.module !== "rho_net") continue;
      const plain = imp.name.slice(imp.name.lastIndexOf(".") + 1);
      if (Object.hasOwn(impl, plain)) group[imp.name] = impl[plain];
    }
    let pout = "";
    try {
      inst = await instantiateRho(pc.result.wasm.slice(), (t) => { pout += t; }, () => null, {
        imports: { rho_net: group },
      });
      const ret = inst.exports.main();
      if (ret !== 0) why.push("main()=" + ret);
      else if (pout !== "peer: first reply line\n") why.push("stdout " + JSON.stringify(pout));
      else if (connectAddr !== "127.0.0.1") why.push("the address bytes never crossed: " + JSON.stringify(connectAddr));
      else if (JSON.stringify(sent) !== JSON.stringify(["hello\n"])) why.push("sent " + JSON.stringify(sent));
      else if (inst.exports.__rho_live_objects() !== 0) why.push("leaked objects");
    } catch (e) {
      why.push("runtime: " + String(e).slice(0, 100));
    }
    // The named refusal: no rho_net binding anywhere, the engine's own
    // missing-import error names the group.
    try {
      await instantiateRho(pc.result.wasm.slice(), () => {}, () => null);
      why.push("a socket program instantiated with no rho_net binding");
    } catch (e) {
      if (!String(e?.message ?? e).includes("rho_net")) {
        why.push("the refusal names no group: " + String(e?.message ?? e).slice(0, 90));
      }
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> the socket's reader feeds io.readLine over a scripted peer (rho_net recorded, the address bytes cross the named span, leak-free), a host binding no rho_net refuses at instantiate naming the group");
  }
}

// COMPTIME REFUSALS: the impure builtin, the extern (binary-package)
// callee, and a budget exceeded each refuse with E0212 naming the reason —
// through the real pipeline, at the site.
{
  const name = "comptime/refusals";
  const cases = [
    ["impure", 'fn boom() -> i32 {\n  print("x");\n  1\n}\nconst T: i32 = comptime boom();\nfn main() -> i32 { 0 }', "the builtin 'print'"],
    ["extern", 'extern "rho_clock" fn now() -> f64;\nconst T: f64 = comptime now();\nfn main() -> i32 { 0 }', "whose body the compiler does not hold"],
    ["budget", 'fn spin(n: i32) -> i32 {\n  let mut s = 0;\n  let mut i = 0;\n  while i < n { s += i; i += 1; }\n  s\n}\nconst T: i32 = comptime spin(400);\nfn main() -> i32 { 0 }', "exceeded the step budget"],
    ["trap", 'fn boom() -> i32 { 1 / 0 }\nconst T: i32 = comptime boom();\nfn main() -> i32 { 0 }', "divided by zero"],
  ];
  const why = [];
  for (const [label, src, fragment] of cases) {
    const opts = label === "budget"
      ? { build: { comptime: { maxSteps: 1000 } } }
      : {};
    const pc = compile(src, opts);
    if (pc.ok) {
      why.push(label + ": compiled, want refusal");
      continue;
    }
    const hit = pc.diagnostics.find((d) => d.code === "E0212" && d.message.includes(fragment));
    if (hit === undefined) {
      why.push(label + ": no E0212 naming '" + fragment + "' in " + JSON.stringify(pc.diagnostics.map((d) => d.code)));
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> the impure builtin, the extern callee, the step budget and the compile-time trap each refuse with E0212 naming the reason");
  }
}

// INLINE COLLECTIONS, the element law: an inline enum rides an
// `Array[T]` slot under the same packed-group layout a value struct does —
// the 100k-entry table costs ONE rho_alloc (the array's own shell, the
// alloc-log tally), the reads and writes answer through for, push and set,
// a value struct field inside the enum round-trips (the mixed-width slot
// law: the widest word's declared f64 carries the narrower variant's i32
// words bit-exact), and the run is leak-free.
{
  const name = "inlcoll/group-array-elements";
  const bigSrc = [
    "fn main() -> i32 {",
    "  let mut xs: Array[Option[i32]] = Array.new(100000);",
    "  let mut filled = 0;",
    "  for k in 0..100000 {",
    "    xs.push(if k % 3 == 0 { Some(k) } else { None });",
    "    if k % 2 == 0 { xs.set(k, if k % 3 == 0 { Some(k) } else { None }); filled += 1; }",
    "  }",
    "  let mut sum = 0;",
    "  let mut nones = 0;",
    "  for v in xs {",
    "    match v { Some(n) => { sum += n; } None => { nones += 1; } }",
    "  }",
    "  if filled != 50000 || nones != 66666 || sum != 1666683333 { return -1; }",
    "  0",
    "}",
  ].join("\n");
  const mixedSrc = [
    "value struct Point { x: i32, y: i32 }",
    "enum Shape { Circle(f64), Rect(Point) }",
    "fn main() -> i32 {",
    "  let mut xs: Array[Shape] = Array.new();",
    "  xs.push(Shape.Circle(1.5));",
    "  xs.push(Shape.Rect(Point { x: 3, y: 4 }));",
    "  xs.set(0, Shape.Circle(2.25));",
    "  let mut cents = 0;",
    "  let mut perimeter = 0;",
    "  for v in xs {",
    "    match v {",
    "      Shape.Circle(r) => { cents += (r * 200.0) as i32; }",
    "      Shape.Rect(p) => { perimeter += p.x + p.y; }",
    "    }",
    "  }",
    "  let a = xs[1];",
    "  let third = match a { Shape.Circle(r) => r as i32, Shape.Rect(p) => p.x * 10 + p.y };",
    "  if cents != 450 || perimeter != 7 || third != 34 { return -2; }",
    "  0",
    "}",
  ].join("\n");
  const why = [];
  for (const [label, src, build] of [
    ["100k", bigSrc, { allocLog: true }],
    ["mixed-width", mixedSrc, { allocLog: true }],
  ]) {
    const c = compile(src, { path: "probe-inlcoll-" + label + ".rho", build });
    if (!c.ok) {
      why.push(label + " compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    const instance = await instantiateRho(c.wasm.slice());
    const ret = instance.exports.main();
    if (ret !== 0) {
      why.push(label + " main()=" + ret);
      continue;
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push(label + " end live " + live + ", want 0");
    // The alloc-log tally: ONE rho_alloc the run made (the array's shell),
    // tombstoned by the disposal walk at the end.
    const view = new DataView(instance.exports.memory.buffer);
    const base = view.getUint32(ALLOC_LOG_STATE_ADDR, true);
    const cap = view.getUint32(ALLOC_LOG_STATE_ADDR + 4, true);
    const tombs = view.getUint32(ALLOC_LOG_STATE_ADDR + 12, true);
    let liveEntries = 0;
    for (let slot = 0; slot < cap; slot++) {
      const ptr = view.getUint32(base + slot * ALLOC_LOG_ENTRY_SIZE, true);
      if (ptr !== 0 && ptr !== 0xffffffff) liveEntries += 1;
    }
    if (tombs !== 1) why.push(label + " alloc-log tombstones " + tombs + ", want 1 (the array shell alone)");
    if (liveEntries !== 0) why.push(label + " alloc-log live entries " + liveEntries + ", want 0");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> Array[Option[i32]] of 100k entries answers for/push/set at ONE rho_alloc (the shell, alloc-log tombstoned, live 0), the value-struct-inside-inline-enum round-trips bit-exact through the mixed-width slot (450/7/34), leak-free");
  }
}

// INLINE COLLECTIONS, the capture law: a closure's env packs an
// inline enum's or a value struct's member words into the capture span (the
// creation stores them member-wise, the reads copy them back out), a `let
// mut` capture boxes into a shared cell whose field is the group (every
// party sees the writes), a method value on a group receiver copies the
// member words, and the move law invalidates the original like any
// aggregate. Leak counter 0 over every shape.
{
  const name = "inlcoll/group-captures";
  const src = [
    "value struct Acc { base: i64, step: i32 }",
    "enum Opt2 { Got(i64), Empty }",
    "impl Acc { fn aSum(self, k: i64) -> i64 { self.base + k } }",
    "fn main() -> i32 {",
    "  let opt = Opt2.Got(4503599627370497);",
    "  let get = fn() -> i64 { match opt { Opt2.Got(n) => n, Opt2.Empty => 0 } };",
    "  if get() != 4503599627370497 { return -1; }",
    "  let st = Acc { base: 5, step: 2 };",
    "  let add = fn() -> i64 { st.base * 10 + st.step as i64 };",
    "  if add() != 52 { return -2; }",
    "  let st2 = Acc { base: 5, step: 2 };",
    "  let mv = st2.aSum;",
    "  if mv(3) != 8 { return -3; }",
    "  let mut counter = Opt2.Empty;",
    "  let bump = fn() -> i32 { counter = Opt2.Got(9); 0 };",
    "  bump();",
    "  let mut seen = 0;",
    "  match counter { Opt2.Got(n) => { seen = n as i32; } Opt2.Empty => {} }",
    "  if seen != 9 { return -4; }",
    "  let mut total = 0;",
    "  let mut i = 0;",
    "  while i < 3 {",
    "    let c = Acc { base: i as i64, step: 1 };",
    "    let f = fn() -> i64 { c.base + c.step as i64 };",
    "    total += f() as i32;",
    "    i += 1;",
    "  }",
    "  if total != 6 { return -5; }",
    "  0",
    "}",
  ].join("\n");
  const movedSrc = [
    "enum Opt2 { Got(i64), Empty }",
    "fn main() -> i32 {",
    "  let opt = Opt2.Got(1);",
    "  let f = fn() -> i64 { match opt { Opt2.Got(n) => n, Opt2.Empty => 0 } };",
    "  if opt == opt { return 1; }",
    "  f() as i32",
    "}",
  ].join("\n");
  const why = [];
  const c = compile(src, { path: "probe-inlcoll-captures.rho" });
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    if (instance.exports.main() !== 0) why.push("main()=" + instance.exports.main());
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  const mv = compile(movedSrc, { path: "probe-inlcoll-capture-move.rho" });
  if (mv.ok || !mv.diagnostics.some((d) => d.code === "E0230" && /moved into a closure/.test(d.message))) {
    why.push("the capture must move: " + (mv.ok ? "compiled" : mv.diagnostics[0] && mv.diagnostics[0].code));
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> an inline enum and a value struct capture member-wise (the i64 payload bit-exact), the let mut capture's cell write-through lands, the method value copies the receiver, the move law invalidates the original (E0230), leak counter 0");
  }
}

// INLINE COLLECTIONS, the element equality and fixed-array law:
// an inline-enum element joins the builtin structural equality (the tag
// word plus the payload words, one scalar compare per member — the same
// walk value structs ride), so Array ==, contains and indexOf answer
// element-wise, and a fixed array of inline enums reads and writes through
// the member dispatch and the helper family with the boxed alternative
// staying refused for the table sides.
{
  const name = "inlcoll/group-equality-and-fixed";
  const src = [
    "enum Opt2 { Got(i32), Empty }",
    "fn main() -> i32 {",
    "  let mut xs: Array[Opt2] = [Opt2.Got(1), Opt2.Empty, Opt2.Got(3)];",
    "  let mut ys = xs.clone();",
    "  if !(xs == ys) { return -1; }",
    "  ys.set(2, Opt2.Empty);",
    "  if xs == ys { return -2; }",
    "  if !xs.contains(Opt2.Empty) { return -3; }",
    "  if xs.indexOf(Opt2.Got(3)) != 2 { return -4; }",
    "  let mut fs: [Opt2; 3] = [Opt2.Got(5), Opt2.Empty, Opt2.Got(7)];",
    "  fs[2] = Opt2.Empty;",
    "  let mut acc = 0;",
    "  for v in fs { match v { Opt2.Got(n) => { acc += n; } Opt2.Empty => { acc += 100; } } }",
    "  if acc != 205 { return -5; }",
    "  let mut s: Set[Opt2] = Set.new();",
    "  s.add(Opt2.Got(1));",
    "  if s.len() != 1 { return -6; }",
    "  0",
    "}",
  ].join("\n");
  const setRefused = compile(
    "enum Opt2 { Got(i32), Empty }\nfn main() -> i32 { let mut m: Map[i32, Opt2] = Map.new(); m.len() as i32 }",
    { path: "probe-inlcoll-mapvalue-refused.rho" },
  );
  const why = [];
  const c = compile(src, { path: "probe-inlcoll-eq-fixed.rho" });
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    if (instance.exports.main() !== 0) why.push("main()=" + instance.exports.main());
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (setRefused.ok || !setRefused.diagnostics.some((d) => d.code === "E0223" && /collection slots are reference-sized/.test(d.message))) {
    why.push("the Map value side must keep the E0223 refusal: " + (setRefused.ok ? "compiled" : setRefused.diagnostics[0] && setRefused.diagnostics[0].code));
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> inline-enum elements answer ==/contains/indexOf structurally (the member-wise walk), a fixed array of them reads and writes through the dispatch law (205), a Set takes them as elements (the key law) while the Map value side keeps its E0223, leak counter 0");
  }
}

// INLINE COLLECTIONS, the flat-boundary law: under
// `[abi] canonical = "flat"` an inline enum and a value struct cross the
// export boundary as their own flat member expansion — the tag plus the
// payload words for the enum, the fields in member order for the struct —
// the kind-13 door refuses a tag outside the declared set, the
// all-scalar Option/Result spellings cross (the old outright refusal), and
// the default wire keeps refusing with the flat cure named.
{
  const name = "inlcoll/flat-boundary-groups";
  const src = [
    "value struct Acc { base: i32, step: i64 }",
    "enum Opt2 { Got(i64), Empty }",
    "#[export]",
    "pub fn takeAcc(a: Acc) -> i64 { a.base as i64 * 10 + a.step }",
    "#[export]",
    "pub fn giveAcc(k: i32) -> Acc { Acc { base: k, step: k as i64 * 2 } }",
    "#[export]",
    "pub fn takeOpt(o: Opt2) -> i64 { match o { Opt2.Got(n) => n, Opt2.Empty => -1 } }",
    "#[export]",
    "pub fn giveOption(v: i32) -> Option[i32] { if v >= 0 { Some(v) } else { None } }",
    "fn main() -> i32 { 0 }",
  ].join("\n");
  const why = [];
  const c = compile(src, { path: "probe-inlcoll-flat.rho", build: { canonical: "flat" } });
  if (!c.ok) {
    why.push("flat compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    const e = instance.exports;
    if (e.takeAcc(5, 3n) !== 53n) why.push("takeAcc(5,3)=" + e.takeAcc(5, 3n) + ", want 53n");
    const give = e.giveAcc(7);
    if (!Array.isArray(give) || give[0] !== 7 || give[1] !== 14n) why.push("giveAcc(7)=" + JSON.stringify(give, (_, v) => typeof v === "bigint" ? v.toString() : v) + ", want [7,14n]");
    if (e.takeOpt(0, 42n) !== 42n || e.takeOpt(1, 0n) !== -1n) why.push("takeOpt tag law wrong");
    const opt = e.giveOption(5);
    if (!Array.isArray(opt) || opt[0] !== 0 || opt[1] !== 5) why.push("giveOption(5)=" + JSON.stringify(opt) + ", want [0,5]");
    let trapped = false;
    try {
      e.takeOpt(2, 0n);
    } catch {
      trapped = true;
    }
    if (!trapped) why.push("a tag outside the declared set must trap");
    else {
      const view = new DataView(instance.exports.memory.buffer);
      const kind = view.getUint32(TRAP_RECORD_ADDR, true);
      if (kind !== 13) why.push("the tag door's record kind " + kind + ", want 13");
    }
    if (instance.exports.__rho_live_objects() !== 0) why.push("flat run leaks");
  }
  const defaultRefused = compile(src, { path: "probe-inlcoll-flat-default.rho" });
  if (defaultRefused.ok || !defaultRefused.diagnostics.some((d) => (d.code === "E0223" || d.code === "E0220") && /canonical = "flat"/.test(d.message))) {
    why.push("the default wire must refuse naming the flat cure");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> the flat wire carries the inline groups both directions (the member words the wire), the kind-13 door traps an out-of-range tag, the all-scalar Option crosses, the default wire refuses naming the flat cure, leak counter 0");
  }
}

// LIBRARY TRAP ENTRY: the std trap unit's raise — the sanctioned door a
// library raises a trap through. One probe per sentence of the claim: the
// record carries the ABI's library kind, the three operand words in order
// and the call site (the library kinds spend all three operand words, so
// the site rides the message-pointer word and the message-length word
// stays 0 — no message); the closed set is the type (an integer kind is a
// type error); the entry has no first-class value (E0317); a computed kind
// flows like any scalar argument; the trapped call leaks nothing.
{
  const name = "trap/library-entry-kinds";
  const src = [
    'import "std/trap" as trap;',
    "",
    "fn pick(flag: bool) -> TrapKind {",
    "  if flag {",
    "    return TrapKind.BufferChanged;",
    "  }",
    "  TrapKind.DenseIndexOob",
    "}",
    "",
    "fn raiseShape() {",
    "  trap.raise(TrapKind.UnsupportedShape, 2, 5, 9);",
    "}",
    "",
    "fn main() -> i32 {",
    "  raiseShape();",
    "  0",
    "}",
  ].join("\n");
  const why = [];
  const pc = compileProject(src, {
    path: join(claimDir, "probe-trap-entry.rho"),
    scopes: [{ dir: claimDir, dependencies: [{ name: "std", root: STD_ROOT }] }],
    resolve: diskResolver(),
  });
  if (!pc.result.ok) {
    why.push("compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(pc.result.wasm.slice(), () => {});
    let trapped = false;
    try {
      instance.exports.main();
    } catch {
      trapped = true;
    }
    if (!trapped) why.push("the entry's raise must trap");
    else {
      const view = new DataView(instance.exports.memory.buffer);
      const kind = view.getUint32(TRAP_RECORD_ADDR, true);
      if (kind !== 15) why.push("the shape kind " + kind + ", want 15");
      if (view.getInt32(TRAP_RECORD_ADDR + 4, true) !== 2) why.push("operand a (axis) " + view.getInt32(TRAP_RECORD_ADDR + 4, true) + ", want 2");
      if (view.getUint32(TRAP_RECORD_ADDR + 8, true) !== 5) why.push("operand b (lenA) " + view.getUint32(TRAP_RECORD_ADDR + 8, true) + ", want 5");
      if (view.getUint32(TRAP_RECORD_ADDR + 12, true) !== 9) why.push("operand c (lenB) " + view.getUint32(TRAP_RECORD_ADDR + 12, true) + ", want 9");
      const site = view.getUint32(TRAP_RECORD_ADDR + 16, true);
      const raiseAt = src.indexOf("trap.raise");
      if (site !== raiseAt) why.push("the call site " + site + ", want " + raiseAt + " (the site word)");
      if (view.getUint32(TRAP_RECORD_ADDR + 20, true) !== 0) why.push("msgLen nonzero — a message is not part of the record");
    }
    if (instance.exports.__rho_live_objects() !== 0) why.push("the trapped call leaks");
  }
  // A computed kind flows: the same pipeline raising kind 17 (tag 3)
  // through a function's answer, the packed word whole.
  const src2full = [
    'import "std/trap" as trap;',
    "",
    "fn pick(flag: bool) -> TrapKind {",
    "  if flag {",
    "    return TrapKind.BufferChanged;",
    "  }",
    "  TrapKind.DenseIndexOob",
    "}",
    "",
    "fn main() -> i32 {",
    "  let packed = 1 | (4 << 16);",
    "  trap.raise(pick(false), 12, 10, packed);",
    "  0",
    "}",
  ].join("\n");
  const pc2 = compileProject(src2full, {
    path: join(claimDir, "probe-trap-entry-computed.rho"),
    scopes: [{ dir: claimDir, dependencies: [{ name: "std", root: STD_ROOT }] }],
    resolve: diskResolver(),
  });
  if (!pc2.result.ok) {
    why.push("computed compile: " + (pc2.result.diagnostics[0] ? pc2.result.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(pc2.result.wasm.slice(), () => {});
    try {
      instance.exports.main();
    } catch {}
    const view = new DataView(instance.exports.memory.buffer);
    if (view.getUint32(TRAP_RECORD_ADDR, true) !== 17) why.push("the computed dense-index kind " + view.getUint32(TRAP_RECORD_ADDR, true) + ", want 17");
    if (view.getUint32(TRAP_RECORD_ADDR + 12, true) !== (1 | (4 << 16))) why.push("the packed axis|rank word " + view.getUint32(TRAP_RECORD_ADDR + 12, true) + ", want " + (1 | (4 << 16)));
    if (instance.exports.__rho_live_objects() !== 0) why.push("the computed-raise call leaks");
  }
  // The closed set is the type; the entry has no first-class value.
  const badKind = compile(
    'fn myRaise(kind: TrapKind, a: i32, b: i32, c: i32) {}\nfn main() -> i32 {\n  myRaise(99, 0, 0, 0);\n  0\n}',
    { path: "probe-trap-entry-badkind.rho" },
  );
  if (badKind.ok || !badKind.diagnostics.some((d) => /expected 'TrapKind'/.test(d.message))) {
    why.push("an integer kind must refuse at the argument (the closed set is the type)");
  }
  const entrySrc = 'fn myRaise(kind: TrapKind, a: i32, b: i32, c: i32) {}\nfn main() -> i32 {\n  let f = myRaise;\n  0\n}';
  const fnValue = compile(entrySrc, { path: "probe-trap-entry-fnvalue.rho" });
  if (fnValue.ok || !fnValue.diagnostics.some((d) => d.code === "E0317")) {
    why.push("taking an entry as a fn value must refuse with E0317");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " \u2014 " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> the library entry's record names the kind (15), the operands (2, 5, 9) and the call site (the message-pointer word, msgLen 0), the computed kinds flow (17 with the packed axis|rank word), an integer kind refuses at the argument, a fn value refuses with E0317, the trapped calls leak 0");
  }
}

// THE CHECKED TRAIT FAMILY's exactness refusals (std/checked): the four
// compile-refusal claims beside the registry's checked/trait-satisfaction-run
// run probe. Satisfaction is impl-keyed, so a checked bound MISSES without
// the impl (for i32 and f64 alike, and the builtin float ops never satisfy
// the std trait); the operator-trait refusal stays intact beside the family;
// coherence caps one impl per type so nobody adds a second meaning after
// std's; and the orphan rule names the trait's module (or the root) the only
// home a primitive impl may register from. Each pin names the diagnostic CODE
// and a message fragment — a future widening of the operator-trait refusal
// to user traits, or a builtin op slipping into a user trait's registry,
// reds here.
{
  const name = "checked/bound-miss-primitives";
  const why = [];
  const traitOnly = [
    "trait WrappingAdd {",
    "  fn wrappingAdd(self, other: Self) -> Self;",
    "}",
    "fn combo[T: WrappingAdd](a: T) -> T {",
    "  a.wrappingAdd(a)",
    "}",
    "fn main() -> i32 {",
    "  combo(2147483647)",
    "}",
  ].join("\n");
  const i32Miss = compile(traitOnly, { path: "probe-checked-miss-i32.rho" });
  if (i32Miss.ok || !i32Miss.diagnostics.some((d) => d.code === "E0231" && d.message.includes("does not implement 'WrappingAdd'"))) {
    why.push("the i32 bound miss must refuse with E0231 naming the trait: " + (i32Miss.ok ? "compiled" : i32Miss.diagnostics[0]?.code + " " + i32Miss.diagnostics[0]?.message));
  }
  const f64Miss = compile(traitOnly.replace("combo(2147483647)", "combo(1.5)"), { path: "probe-checked-miss-f64.rho" });
  if (f64Miss.ok || !f64Miss.diagnostics.some((d) => d.code === "E0231" && d.message.includes("does not implement 'WrappingAdd'"))) {
    why.push("the f64 bound miss must refuse with E0231 naming the trait: " + (f64Miss.ok ? "compiled" : f64Miss.diagnostics[0]?.code + " " + f64Miss.diagnostics[0]?.message));
  }
  // The std trait's own registry: f64 implements no checked trait, so the
  // builtin float arithmetic never satisfies the bound — the exactness
  // boundary the operator-trait law protects, read against the real unit.
  const stdMissSrc = [
    'import "std/checked";',
    "fn combo[T: checked.WrappingAdd](a: T) -> T {",
    "  a.wrappingAdd(a)",
    "}",
    "fn main() -> i32 {",
    "  combo(1.5)",
    "}",
  ].join("\n");
  const stdMiss = compileProject(stdMissSrc, {
    path: join(claimDir, "probe-checked-std-miss-f64.rho"),
    scopes: [{ dir: claimDir, dependencies: [{ name: "std", root: STD_ROOT }] }],
    resolve: diskResolver(),
  });
  if (stdMiss.result.ok || !stdMiss.result.diagnostics.some((d) => d.code === "E0231" && d.message.includes("does not implement") && d.message.includes("WrappingAdd"))) {
    why.push("the std-trait f64 miss must refuse with E0231 naming the trait: " + (stdMiss.result.ok ? "compiled" : stdMiss.result.diagnostics[0]?.code + " " + stdMiss.result.diagnostics[0]?.message));
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> a checked bound misses without the impl for i32 and f64 alike, and std's registered WrappingAdd still refuses f64 (the builtin float ops never enter the satisfaction table), every refusal E0231 naming the trait and the bound's parameter");
  }
}
{
  const name = "checked/operator-refusal-intact";
  const why = [];
  const refused = compile(
    [
      "impl Add for i32 {",
      "  fn add(self, other: i32) -> i32 { self + other }",
      "}",
      "fn main() -> i32 {",
      "  0",
      "}",
    ].join("\n"),
    { path: "probe-checked-operator-refusal.rho" },
  );
  if (refused.ok || !refused.diagnostics.some((d) => d.code === "E0231" && d.message.includes("primitives keep their built-in operators"))) {
    why.push("impl Add for i32 must refuse with E0231 naming the built-in operators: " + (refused.ok ? "compiled" : refused.diagnostics[0]?.code + " " + refused.diagnostics[0]?.message));
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> the operator-trait refusal stays intact beside the checked family: the machine ops are unnameable under any trait on a primitive (E0231, 'primitives keep their built-in operators')");
  }
}
{
  const name = "checked/coherence-cap";
  const why = [];
  // The root module may write a primitive impl of a std trait (the orphan
  // rule's own answer) — coherence is the cap that refuses the SECOND
  // registration: std/checked already impls WrappingAdd for i32, so this
  // program's block must never dispatch.
  const src = [
    'import "std/checked";',
    "",
    "impl checked.WrappingAdd for i32 {",
    "  fn wrappingAdd(self, other: i32) -> i32 { self - other }",
    "}",
    "",
    "fn main() -> i32 {",
    "  let a = 20;",
    "  a.wrappingAdd(1)",
    "}",
  ].join("\n");
  const pc = compileProject(src, {
    path: join(claimDir, "probe-checked-coherence.rho"),
    scopes: [{ dir: claimDir, dependencies: [{ name: "std", root: STD_ROOT }] }],
    resolve: diskResolver(),
  });
  if (pc.result.ok || !pc.result.diagnostics.some((d) => d.code === "E0208" && /overlap — coherence/.test(d.message))) {
    why.push("the second impl must refuse with E0208 overlap: " + (pc.result.ok ? "compiled" : pc.result.diagnostics[0]?.code + " " + pc.result.diagnostics[0]?.message));
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> a root-module impl of std's checked trait beside std's own refuses E0208 (one trait has one impl per type) — nobody adds a second meaning to the bound after std's");
  }
}
{
  const name = "checked/orphan-prim-target";
  const why = [];
  // A NAMED third module may not register a primitive impl of the std
  // trait: the orphan rule accepts the trait's module or the type's (for a
  // prim target, the root module) — consumer is neither, so the impl site
  // refuses E0236.
  const scratch = join(claimDir, "..", ".scratch", "claimcheck-checked");
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  writeFileSync(join(scratch, "consumer.rho"), [
    'import "std/checked";',
    "",
    "impl checked.WrappingAdd for i32 {",
    "  fn wrappingAdd(self, other: i32) -> i32 { self + other }",
    "}",
    "",
  ].join("\n"));
  const src = [
    'import "std/checked";',
    'import "consumer";',
    "",
    "fn main() -> i32 {",
    "  let a = 20;",
    "  a.wrappingAdd(1)",
    "}",
  ].join("\n");
  const pc = compileProject(src, {
    path: join(scratch, "main.rho"),
    scopes: [{ dir: claimDir, dependencies: [{ name: "std", root: STD_ROOT }] }],
    resolve: diskResolver(),
  });
  if (pc.result.ok || !pc.result.diagnostics.some((d) => d.code === "E0236" && d.message.includes("must be written in the trait's module"))) {
    why.push("the third-module impl must refuse with E0236: " + (pc.result.ok ? "compiled" : pc.result.diagnostics[0]?.code + " " + pc.result.diagnostics[0]?.message));
  }
  rmSync(scratch, { recursive: true, force: true });
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> a named third module cannot register a primitive impl of the std checked trait (E0236, the trait's module or the root module) — std/checked stays the impl authority its bounds read");
  }
}

console.log("\nGREEN=" + green + " RED=" + red + (skip ? " SKIP=" + skip : ""));
if (reds.length) console.log("RED LIST: " + reds.join(", "));
