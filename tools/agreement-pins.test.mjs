// The structural twins' agreement pins (the memory/complexity survey's
// twins entry). Three laws are deliberately spelled more than once — the twins
// keep packages self-contained, so the duplication is a design decision
// and these pins are what locks the twins together: any edit that moves
// one spelling without the other goes red here, with the drift named.
//
// 1. `readSharedMemoryImport` — packages/compiler/src/host.ts (the
//    compiler host's walk) vs packages/runtime/src/pool.ts (the runtime
//    pool's walk, kept so a page loads no compiler bundle). One
//    bounds-checked import-section walk spelled twice must give both
//    packages the same answer for every byte stream: a fixture matrix
//    spans the shapes the walk distinguishes, and a seeded differential
//    walks mutated bytes with both implementations.
// 2. The preview1 fs-tier vocabulary — packages/compiler/src/capabilities.ts
//    (`wasiTierForFunction`, the tier names), packages/cli/src/wasi.ts
//    (`wasiByteImports`'s binding profile: the fs tier binds only with a
//    root), packages/runtime/src/instantiate.ts (the fs set behind
//    `instantiateModule`'s named refusal) and the runtime's page shims
//    (wasi.ts, wasi-fs.ts, opfs.ts, whose bound names must stay inside
//    the vocabulary). One fixture module importing every preview1 seam
//    name must classify identically in all three packages, each through
//    its own API.
// 3. The pool worker body — packages/runtime/src/pool.ts's
//    `rhoPoolWorkerBody` (the typed seam the suite drives in-process) vs
//    `POOL_WORKER_SOURCE` (the same law spelled as the inline Blob script
//    a worker's `self` runs). The two are normalized to comparable source
//    (comments stripped, the port/self parameterization folded, template
//    literals canonicalized onto the script's concatenation spelling) and
//    asserted equal.
//
// Comments are comments: the assertions below are the enforcement.

import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compile,
  instantiateRho,
  RhoFsUnavailable as CompilerRhoFsUnavailable,
  readSharedMemoryImport as compilerWalk,
} from "../packages/compiler/dist/src/index.js";
import {
  isWasiExternName,
  wasiTierForFunction,
} from "../packages/compiler/dist/src/capabilities.js";
import {
  instantiateModule,
  makeViews,
  opfsFileRootImports,
  POOL_WORKER_SOURCE,
  RhoFsUnavailable as RuntimeRhoFsUnavailable,
  readSharedMemoryImport as runtimeWalk,
  rhoPoolWorkerBody,
  wasiFileRootImports,
  wasiStreams,
} from "../packages/runtime/dist/index.js";
import { wasiByteImports } from "../packages/cli/dist/wasi.js";

// -------------------------------------------------------- wasm fixtures --

const leb = (n) => {
  const out = [];
  let v = n;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
  return out;
};
const name = (text) => [...leb(text.length), ...Buffer.from(text, "latin1")];
const section = (id, payload) => [id, ...leb(payload.length), ...payload];
const header = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
const typeSection = section(1, [...leb(1), 0x60, 0x00, 0x00]); // one type: () -> ()

/** One import-section entry builder per import kind. */
const fnImport = (mod, nm, typeIndex = 0) => [
  ...name(mod),
  ...name(nm),
  0x00,
  ...leb(typeIndex),
];
const tableImport = (elementType, flags, initial, maximum) => [
  ...name("env"),
  ...name("t"),
  0x01,
  elementType,
  flags,
  ...leb(initial),
  ...(maximum !== undefined ? leb(maximum) : []),
];
const globalImport = () => [...name("env"), ...name("g"), 0x03, 0x7f, 0x01];
const tagImport = () => [...name("env"), ...name("x"), 0x04, 0x00, ...leb(0)];
const memImport = (flags, initial, maximum) => [
  ...name("rho"),
  ...name("memory"),
  0x02,
  flags,
  ...leb(initial),
  ...(maximum !== undefined ? leb(maximum) : []),
];
/** A module whose import section carries `entries` (count spelled to match). */
const importModule = (entries) =>
  new Uint8Array([
    ...header,
    ...typeSection,
    ...section(2, [...leb(entries.length), ...entries.flat()]),
  ]);
const rawModule = (sections) => new Uint8Array([...header, ...sections]);

/** The engine's own verdict on the bytes — the walk reads what it parsed. */
function engineAccepts(bytes) {
  try {
    new WebAssembly.Module(bytes);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------- pin 1: the walks --

describe("readSharedMemoryImport's twin agreement (compiler host vs runtime pool)", () => {
  // The shapes the walk distinguishes, each with its documented answer.
  // `engine: true` marks core-wasm-stable bytes the engine must accept —
  // the walks claim to read the import list the engine parsed, so the
  // fixture's validity is part of the claim (multi-memory and
  // feature-flagged shapes carry no engine mark on purpose).
  const SHARED = { initial: 1, maximum: 4 };
  const fixtures = [
    ["header only", rawModule([]), undefined, { engine: true }],
    [
      "a function import only",
      importModule([fnImport("env", "f")]),
      undefined,
      { engine: true },
    ],
    [
      "a global import only",
      importModule([globalImport()]),
      undefined,
      { engine: true },
    ],
    [
      "a funcref table import, minimum only",
      importModule([tableImport(0x70, 0x00, 1)]),
      undefined,
      { engine: true },
    ],
    [
      "a funcref table import with a maximum",
      importModule([tableImport(0x70, 0x01, 1, 2)]),
      undefined,
      { engine: true },
    ],
    [
      "an externref table import with a maximum",
      importModule([tableImport(0x6f, 0x01, 1, 2)]),
      undefined,
      { engine: true },
    ],
    [
      "a memory import, minimum only (flags 0x00)",
      importModule([memImport(0x00, 1)]),
      undefined,
      { engine: true },
    ],
    [
      "a memory import with a maximum, not shared (flags 0x01)",
      importModule([memImport(0x01, 1, 4)]),
      undefined,
      { engine: true },
    ],
    [
      "a shared memory without a maximum (flags 0x02)",
      importModule([memImport(0x02, 1)]),
      undefined,
      {},
    ],
    [
      "the threads build's shared memory (flags 0x03)",
      importModule([memImport(0x03, 1, 4)]),
      SHARED,
      { engine: true },
    ],
    [
      "multi-byte limits",
      importModule([memImport(0x03, 300, 60000)]),
      { initial: 300, maximum: 60000 },
      { engine: true },
    ],
    [
      "the shared memory first, then fn/table/global",
      importModule([
        memImport(0x03, 1, 4),
        fnImport("env", "f"),
        tableImport(0x70, 0x01, 1, 2),
        globalImport(),
      ]),
      SHARED,
      { engine: true },
    ],
    [
      "fn/table/global first, the shared memory last",
      importModule([
        fnImport("env", "f"),
        tableImport(0x70, 0x01, 1, 2),
        globalImport(),
        memImport(0x03, 1, 4),
      ]),
      SHARED,
      { engine: true },
    ],
    [
      "a funcref table (minimum only) before the shared memory",
      importModule([tableImport(0x70, 0x00, 1), memImport(0x03, 1, 4)]),
      SHARED,
      { engine: true },
    ],
    [
      "a funcref table with a maximum before the shared memory",
      importModule([tableImport(0x70, 0x01, 1, 2), memImport(0x03, 1, 4)]),
      SHARED,
      { engine: true },
    ],
    [
      "an externref table before the shared memory",
      importModule([tableImport(0x6f, 0x01, 1, 2), memImport(0x03, 1, 4)]),
      SHARED,
      { engine: true },
    ],
    [
      "a multi-byte-initial table before the shared memory",
      importModule([tableImport(0x70, 0x00, 300), memImport(0x03, 1, 4)]),
      SHARED,
      { engine: true },
    ],
    [
      "a plain memory before the shared one",
      importModule([memImport(0x01, 2, 8), memImport(0x03, 1, 4)]),
      undefined,
      {},
    ],
    [
      "a tag import (kind 0x04) before the shared memory",
      importModule([tagImport(), memImport(0x03, 1, 4)]),
      undefined,
      {},
    ],
    [
      "a truncated module",
      new Uint8Array(
        [
          ...header,
          ...typeSection,
          ...section(2, [...leb(1), ...memImport(0x03, 1, 4)]),
        ].slice(0, 18),
      ),
      undefined,
      {},
    ],
    ["garbage bytes", new Uint8Array(64).fill(9), undefined, {}],
    [
      "a section size beyond the module's end",
      new Uint8Array([
        ...header,
        2,
        ...leb(64),
        ...leb(1),
        ...memImport(0x03, 1, 4),
      ]),
      undefined,
      {},
    ],
    [
      "a second import section after the first",
      rawModule([
        typeSection,
        section(2, [...leb(1), ...fnImport("env", "f")]),
        section(2, [...leb(1), ...memImport(0x03, 1, 4)]),
      ]),
      undefined,
      {},
    ],
    [
      "an entry spilling past its section's frame",
      rawModule([
        typeSection,
        ...(() => {
          const memoryEntry = memImport(0x03, 1, 4);
          const globalEntry = globalImport();
          // The section declares only the memory entry; the global's bytes
          // overflow the frame the section size spells.
          return [
            2,
            ...leb([...leb(2), ...memoryEntry].length),
            ...leb(2),
            ...memoryEntry,
            ...globalEntry,
          ];
        })(),
      ]),
      undefined,
      {},
    ],
  ];

  it("both walks answer every fixture identically, at the documented answer", () => {
    for (const [label, bytes, expected, marks] of fixtures) {
      const compilerAnswer = compilerWalk(bytes);
      const runtimeAnswer = runtimeWalk(bytes);
      assert.deepEqual(
        runtimeAnswer,
        compilerAnswer,
        `the twins diverge on '${label}': compiler=${JSON.stringify(compilerAnswer)} runtime=${JSON.stringify(runtimeAnswer)}`,
      );
      assert.deepEqual(
        compilerAnswer,
        expected,
        `the documented answer drifted on '${label}'`,
      );
      if (marks.engine) {
        assert.ok(
          engineAccepts(bytes),
          `the engine refuses '${label}' — the fixture must stay core-wasm-valid`,
        );
      }
    }
  });

  it("both walks agree over real compiled modules", () => {
    const threads = compile(
      "#[cfg(threads)]\npub fn workerMain(workerId: i32) -> i32 { 42 }\nfn main() -> i32 { 0 }",
      {
        build: { features: ["threads"] },
      },
    );
    const plain = compile("pub fn one() -> i32 { 1 }");
    assert.equal(threads.ok, true);
    assert.equal(plain.ok, true);
    const fromThreads = compilerWalk(threads.wasm);
    assert.deepEqual(
      runtimeWalk(threads.wasm),
      fromThreads,
      "the twins diverge on a real threads build",
    );
    assert.ok(
      fromThreads !== undefined,
      "the threads build must import the shared memory",
    );
    assert.ok(
      fromThreads.initial >= 1 && fromThreads.maximum >= fromThreads.initial,
    );
    assert.equal(
      compilerWalk(plain.wasm),
      undefined,
      "a plain build imports no shared memory",
    );
    assert.equal(runtimeWalk(plain.wasm), undefined);
  });

  it("the walks stay step-identical over mutated bytes (seeded differential)", () => {
    // The matrix covers the shapes the walk names; this leg sweeps the
    // shapes it does not: mutations and truncations of a valid fixture
    // must leave the two implementations in lockstep on EVERY byte
    // stream — both answers may be garbage, never different, and neither
    // may ever throw (the walk's contract is never-throwing).
    const base = importModule([
      fnImport("env", "f"),
      tableImport(0x70, 0x01, 1, 2),
      globalImport(),
      memImport(0x03, 1, 4),
    ]);
    let seed = 0x72686f31; // a fixed seed: the sweep is deterministic
    const next = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>>= 0) / 4294967296;
    };
    const bothAnswer = (bytes, tag) => {
      let compilerAnswer;
      let runtimeAnswer;
      try {
        compilerAnswer = compilerWalk(bytes);
      } catch (err) {
        compilerAnswer = `THREW: ${err?.message}`;
      }
      try {
        runtimeAnswer = runtimeWalk(bytes);
      } catch (err) {
        runtimeAnswer = `THREW: ${err?.message}`;
      }
      assert.deepEqual(
        runtimeAnswer,
        compilerAnswer,
        `the twins diverge on ${tag}: compiler=${JSON.stringify(compilerAnswer)} runtime=${JSON.stringify(runtimeAnswer)}`,
      );
    };
    for (let i = 0; i < 1500; i++) {
      const bytes = Uint8Array.from(base);
      const edits = 1 + Math.floor(next() * 4);
      for (let e = 0; e < edits; e++)
        bytes[Math.floor(next() * bytes.length)] = Math.floor(next() * 256);
      const cut =
        next() < 0.2 ? Math.floor(next() * bytes.length) : bytes.length;
      bothAnswer(bytes.subarray(0, cut), `mutation ${i}`);
    }
    for (let i = 0; i < 500; i++) {
      const bytes = new Uint8Array(Math.floor(next() * 97));
      for (let b = 0; b < bytes.length; b++)
        bytes[b] = Math.floor(next() * 256);
      bothAnswer(bytes, `random ${i}`);
    }
  });
});

// ---------------------------------------- pin 2: the fs-tier vocabulary --

describe("the preview1 fs-tier vocabulary's three-package agreement", () => {
  // The seam's closed vocabulary, by each name's tier in the compiler's
  // capability recording. The runtime's fs gate (instantiate.ts's
  // WASI_FS_FUNCTIONS) and the CLI's binding profile (wasi.ts: the fs
  // tier binds only when a root is spelled; the streams trio and the
  // poll wait bind unconditionally — a process host can always block)
  // must name the same sets.
  const STREAMS = ["fd_read", "fd_write", "proc_exit"];
  const POLL = ["poll_oneoff"];
  const FS = [
    "fd_close",
    "fd_seek",
    "fd_filestat_get",
    "fd_prestat_get",
    "fd_prestat_dir_name",
    "fd_readdir",
    "path_open",
    "path_filestat_get",
    "path_create_directory",
    "path_remove_directory",
    "path_unlink_file",
    "path_rename",
  ];
  const SEAM = [...STREAMS, ...POLL, ...FS];
  const OUTSIDE = [
    "random_get",
    "clock_time_get",
    "args_sizes_get",
    "environ_get",
  ];

  const rootDir = mkdtempSync(join(tmpdir(), "agreepins-root-"));
  after(() => rmSync(rootDir, { recursive: true, force: true }));

  /** A module importing the given preview1 names (one type: () -> ()). */
  const wasiModule = (names) =>
    importModule(
      names.map((nm) => [
        ...name("wasi_snapshot_preview1"),
        ...name(nm),
        0x00,
        ...leb(0),
      ]),
    );
  const allSeam = wasiModule(SEAM);
  const outside = wasiModule(OUTSIDE);
  const bindAll = (names) => ({
    wasi_snapshot_preview1: Object.fromEntries(
      names.map((nm) => [nm, () => 0]),
    ),
  });

  it("the compiler's tier vocabulary names exactly these sets", () => {
    for (const nm of STREAMS) {
      assert.equal(
        wasiTierForFunction(nm),
        "wasi-streams",
        `${nm} is the streams tier`,
      );
      assert.equal(isWasiExternName(nm), true);
    }
    for (const nm of POLL) {
      assert.equal(
        wasiTierForFunction(nm),
        "wasi-poll",
        `${nm} is the poll tier`,
      );
      assert.equal(isWasiExternName(nm), true);
    }
    for (const nm of FS) {
      assert.equal(wasiTierForFunction(nm), "wasi-fs", `${nm} is the fs tier`);
      assert.equal(isWasiExternName(nm), true);
    }
    for (const nm of OUTSIDE) {
      assert.equal(
        wasiTierForFunction(nm),
        undefined,
        `${nm} is outside the seam vocabulary`,
      );
      assert.equal(isWasiExternName(nm), false);
    }
  });

  it("the CLI binds exactly the vocabulary: the fs tier only with a root", () => {
    const withoutRoot = wasiByteImports(() => {}).imports
      .wasi_snapshot_preview1;
    const withRoot = wasiByteImports(() => {}, undefined, { root: rootDir })
      .imports.wasi_snapshot_preview1;
    const has = (obj, nm) => Object.hasOwn(obj, nm);
    for (const nm of SEAM) {
      if (FS.includes(nm)) {
        assert.equal(
          has(withRoot, nm),
          true,
          `the CLI binds fs-tier '${nm}' when a root is spelled`,
        );
        assert.equal(
          has(withoutRoot, nm),
          false,
          `the CLI leaves fs-tier '${nm}' unbound without a root`,
        );
      } else {
        assert.equal(
          has(withRoot, nm) && has(withoutRoot, nm),
          true,
          `the CLI binds '${nm}' unconditionally`,
        );
      }
    }
    for (const nm of OUTSIDE) {
      assert.equal(
        has(withRoot, nm) || has(withoutRoot, nm),
        false,
        `the CLI never binds '${nm}' — it is outside the vocabulary`,
      );
    }
    // The derived profile must re-derive the compiler's tiers exactly:
    // fs ⟺ bound only with a root; streams/poll ⟺ bound unconditionally.
    assert.deepEqual(
      SEAM.filter((nm) => has(withRoot, nm) && !has(withoutRoot, nm)),
      FS,
      "the CLI's with-root-only set is the fs tier",
    );
    assert.deepEqual(
      SEAM.filter(
        (nm) =>
          has(withoutRoot, nm) && wasiTierForFunction(nm) === "wasi-streams",
      ),
      STREAMS,
      "the CLI's unconditional set carries the streams tier",
    );
    assert.deepEqual(
      SEAM.filter(
        (nm) => has(withoutRoot, nm) && wasiTierForFunction(nm) === "wasi-poll",
      ),
      POLL,
      "the CLI's unconditional set carries the poll tier (a process host can always block)",
    );
  });

  it("the compiler's instantiate gate refuses exactly the fs tier, by name, in import order", async () => {
    await assert.rejects(instantiateRho(allSeam), (err) => {
      assert.ok(
        err instanceof CompilerRhoFsUnavailable,
        `the refusal is the compiler's named one, got: ${err?.name}`,
      );
      assert.deepEqual(
        err.wanted,
        FS,
        "the refusal names exactly the fs-tier imports, in import order",
      );
      return true;
    });
    // Names outside the vocabulary never trip the gate: with them bound,
    // the module instantiates.
    await instantiateRho(
      outside,
      () => {},
      () => null,
      { imports: bindAll(OUTSIDE) },
    );
  });

  it("the runtime's instantiate gate refuses exactly the same fs set", async () => {
    await assert.rejects(
      instantiateModule(allSeam, {}),
      (err) => {
        assert.ok(
          err instanceof RuntimeRhoFsUnavailable,
          `the refusal is the runtime's named one, got: ${err?.name}`,
        );
        assert.deepEqual(
          err.wanted,
          FS,
          "the runtime's refusal names exactly the fs-tier imports, in import order",
        );
        return true;
      },
      "the runtime's fs gate and the compiler's must collect the same set from the same module bytes",
    );
    // The streams trio bound is not enough: every fs-tier name still
    // refuses; nothing outside the tier joins the list.
    await assert.rejects(
      instantiateModule(allSeam, bindAll([...STREAMS, ...POLL])),
      (err) => {
        assert.ok(err instanceof RuntimeRhoFsUnavailable);
        assert.deepEqual(err.wanted, FS);
        return true;
      },
    );
    // Everything bound: the module instantiates — the gate is a
    // classification, not a veto.
    await instantiateModule(allSeam, bindAll(SEAM));
    // Names outside the vocabulary never trip the gate.
    await instantiateModule(outside, bindAll(OUTSIDE));
  });

  it("the runtime's page shims bind only vocabulary names, fs names within the fs tier", async () => {
    const streams = wasiStreams({
      views: makeViews(new WebAssembly.Memory({ initial: 1 })),
      write: () => {},
      read: () => null,
    });
    assert.deepEqual(
      Object.keys(streams).sort(),
      [...STREAMS].sort(),
      "the streams shim binds exactly the streams tier",
    );
    // An empty OPFS root double: the factory's walk sees no files, the
    // imports object is bound at construction — the keys check needs no
    // real handle.
    const emptyOpfsRoot = {
      async *values() {},
      async getFileHandle() {
        throw new Error("unused by this pin");
      },
      async removeEntry() {},
    };
    const shims = [
      [
        "wasiFileRootImports",
        wasiFileRootImports({}, () => {}).imports.wasi_snapshot_preview1,
      ],
      [
        "opfsFileRootImports",
        (await opfsFileRootImports(emptyOpfsRoot, () => {})).imports
          .wasi_snapshot_preview1,
      ],
    ];
    for (const [label, wasi] of shims) {
      for (const nm of Object.keys(wasi)) {
        assert.equal(
          isWasiExternName(nm),
          true,
          `${label} binds '${nm}' outside the seam vocabulary`,
        );
        if (FS.includes(nm)) continue;
        assert.equal(
          STREAMS.includes(nm),
          true,
          `${label} binds '${nm}' outside the fs tier it exists to serve`,
        );
      }
    }
  });
});

// ------------------------------------------- pin 3: the worker body twin --

describe("the pool worker body's twin agreement (rhoPoolWorkerBody vs POOL_WORKER_SOURCE)", () => {
  /** Strip comments, tracking strings and template literals. */
  function stripComments(text) {
    let out = "";
    let mode = "code";
    for (let i = 0; i < text.length;) {
      const ch = text[i];
      const next = text[i + 1];
      if (mode === "code") {
        if (ch === "/" && next === "/") {
          mode = "line";
          i += 2;
          continue;
        }
        if (ch === "/" && next === "*") {
          mode = "block";
          i += 2;
          continue;
        }
        if (ch === "'" || ch === '"' || ch === "`") {
          mode = ch === "'" ? "single" : ch === '"' ? "double" : "template";
          out += ch;
          i++;
          continue;
        }
        out += ch;
        i++;
        continue;
      }
      if (mode === "line") {
        if (ch === "\n" || ch === "\r") {
          mode = "code";
          out += " ";
        }
        i++;
        continue;
      }
      if (mode === "block") {
        if (ch === "*" && next === "/") {
          mode = "code";
          out += " ";
          i += 2;
          continue;
        }
        i++;
        continue;
      }
      if (mode === "single" || mode === "double") {
        if (ch === "\\") {
          out += ch + (next ?? "");
          i += 2;
          continue;
        }
        if (
          (mode === "single" && ch === "'") ||
          (mode === "double" && ch === '"')
        )
          mode = "code";
        out += ch;
        i++;
        continue;
      }
      // template: copy verbatim, splicing ${...} holes through unchanged
      if (ch === "\\") {
        out += ch + (next ?? "");
        i += 2;
        continue;
      }
      if (ch === "`") {
        mode = "code";
        out += ch;
        i++;
        continue;
      }
      if (ch === "$" && next === "{") {
        let depth = 1;
        out += "${";
        i += 2;
        while (i < text.length && depth > 0) {
          if (text[i] === "{") depth++;
          if (text[i] === "}") {
            depth--;
            if (depth === 0) {
              out += "}";
              i++;
              break;
            }
          }
          out += text[i];
          i++;
        }
        continue;
      }
      out += ch;
      i++;
    }
    return out;
  }

  /**
   * Canonicalize every template literal onto the Blob script's
   * concatenation spelling: `parts${hole}parts` becomes
   * "parts" + hole + "parts". A hole that is not a simple dotted
   * identifier, or content the walk cannot parse, is a twin edit the pin
   * must see — it fails loudly instead of guessing.
   */
  function templatesToConcat(text) {
    return text.replace(/`(?:[^`\\]|\\.)*`/gs, (whole) => {
      const inner = whole.slice(1, -1);
      const slots = [];
      let rest = inner;
      while (rest.length > 0) {
        const hole = /^\$\{([A-Za-z_$][\w$]*(?:\.[\w$]+)*)\}/.exec(rest);
        if (hole) {
          slots.push({ hole: hole[1] });
          rest = rest.slice(hole[0].length);
          continue;
        }
        if (rest[0] === "$") {
          slots.push({ text: "$" });
          rest = rest.slice(1);
          continue;
        }
        if (rest[0] === "\\") {
          slots.push({ text: rest[1] ?? "" });
          rest = rest.slice(2);
          continue;
        }
        const plain = /^[^$\\]+/.exec(rest);
        slots.push({ text: plain[0] });
        rest = rest.slice(plain[0].length);
      }
      const quote = (s) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
      const terms = [];
      for (const slot of slots) {
        if (slot.hole !== undefined) terms.push(slot.hole);
        else if (slot.text.length > 0) terms.push(quote(slot.text));
      }
      if (terms.length === 0) terms.push('""');
      return terms.join(" + ");
    });
  }

  /** The comparable form of one spelling of the worker-body law. */
  function normalizeWorkerSource(text) {
    let t = stripComments(text);
    // The one allowed parameterization: the body's injected `port` and the
    // script's worker-global `self` are the same post channel.
    t = t.replace(/\b(?:self|port)\.postMessage\b/g, "postMessage");
    t = templatesToConcat(t);
    return t.replace(/\s+/g, " ").trim();
  }

  it("the Blob script is the body's law spelled for `self` — normalized-equal source", () => {
    const bodyInner = rhoPoolWorkerBody
      .toString()
      .replace(/^function rhoPoolWorkerBody\s*\([^)]*\)\s*\{/, "")
      .replace(/\}\s*$/, "");
    const sourceInner = POOL_WORKER_SOURCE.replace(
      /^self\.onmessage = \(event\) => \{/,
      "",
    )
      .replace(/\};\s*$/, "")
      .replace(/^\s*const task = event\.data;\n/, "");
    const body = normalizeWorkerSource(bodyInner);
    const script = normalizeWorkerSource(sourceInner);
    // Canaries: the extraction must not have come back empty.
    for (const canary of [
      "postMessage(",
      "new WebAssembly.Instance(",
      "proc_exit",
      "EBADF",
    ]) {
      assert.ok(
        body.includes(canary) && script.includes(canary),
        `normalization lost '${canary}'`,
      );
    }
    if (body !== script) {
      let at = 0;
      while (
        at < Math.min(body.length, script.length) &&
        body[at] === script[at]
      )
        at++;
      const window = (s) =>
        JSON.stringify(s.slice(Math.max(0, at - 40), at + 40));
      assert.fail(
        `the pool worker twins drifted (an edit reached one spelling, not the other) — first difference at char ${at}:\n  body:   ${window(body)}\n  script: ${window(script)}`,
      );
    }
  });
});
