/**
 * The fast leg of the differential gate: a representative subset of the
 * corpus compiled by the one pipeline and held to the RECORDED
 * oracle face — the baseline rows of
 * lab/results/oir-baseline-2027-01-01-final.json (recorded off
 * the green sweep of 2027-01-01 on the settled tree, taken after the
 * pre-take landing wave moved the recorded face since its predecessor —
 * the kernels convert/mixed/matmul cures and the ndarray strided-iter
 * cure moved the library programs' bytes, the dogfood modernizations
 * moved std's, the checker's const-recovery cure touched the generic
 * faces, and five coverage lanes grew the corpus to 1167 programs; the
 * sweep read 2334 rows with zero failures, every behavioral digest
 * held green against the tree's own runs; the predecessor files
 * oir-baseline-2027-01-01-floatsigned.json and
 * oir-baseline-2027-01-01-covstd.json carry the supersededBy headers;
 * the file's `what` block names the recording run), judged on stdout
 * bytes, stderr bytes, exit status, trap behavior and the exit leak
 * count — never on wall-clock. The full sweep over every corpus
 * program (the byte-identity fixture's enumeration, every
 * `examples/*.rho`, every `tests/` program suite — examples, tensors,
 * language, kernels, ndarray, std-docs, syntax — the core-builtins
 * concat pin, and the dedicated parity pins — each at every opt level)
 * over both SIMD axes, with the wasmtime leg and
 * the compile-time margin, is the explicit script:
 * `node tools/oir-parity.mjs --vs-baseline lab/results/oir-baseline-2027-01-01-final.json`
 * (see that file's header for the oracle, the axes and the corpus
 * definition).
 *
 * The subset exercises every parity dimension at least once: the
 * fixture's loop-bearing and RC-heavy examples at every opt level, the
 * none-level byte law (the bytes must EQUAL the recorded module hash,
 * not just behave), the switch variants, the float-bit-pattern pins
 * (NaN, `-0.0`, f32 rounding), the trap pins (the run fails the same
 * way with the same pre-trap stdout the record holds), the i64
 * wrap-and-relay pin, the block-argument join pin, and the
 * tests/examples suites. The SIMD-off axis's representative drives run
 * in their own block: the baseline surface, and the E0318 refusal law
 * for a SIMD-calling program. When the baseline record is absent the
 * leg skips with a named line — like the Chrome legs without a browser
 * — never a silent pass.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadGateSkip } from "./load-gate.mjs";
import { compileProject } from "../packages/compiler/dist/src/index.js";
import { PIPELINE_PASSES } from "../packages/compiler/dist/src/pipeline.js";
import { walkInstrs } from "../packages/compiler/dist/src/irwalk.js";
import { diskResolver } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { differentialCorpus, baselineEntry, normalizedModuleHash, parityPins } from "./oir-parity.mjs";

// The legs compile and run real corpus programs; on a saturated machine
// they skip with a named line rather than pile their compiles onto the
// runner (the same pattern the wasmparity fast leg rides — parity is
// bytes, never time, but a dead runner is a dead run).
const loadSkip = loadGateSkip();

const BASELINE_PATH = fileURLToPath(new URL("../lab/results/oir-baseline-2027-01-01-final.json", import.meta.url));
const baseline = (() => {
  try {
    return JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
  } catch {
    return undefined;
  }
})();
const baselineSkip =
  baseline === undefined
    ? "the recorded oracle's baseline is absent (lab/results/oir-baseline-2027-01-01-final.json) — land the differential gate's baseline record"
    : false;

const corpus = loadSkip === false && baselineSkip === false ? differentialCorpus() : [];
const entryOf = (label) => {
  const entry = corpus.find((p) => p.label === label);
  assert.ok(entry !== undefined, `subset label must track the corpus — '${label}' is missing; update SUBSET after a rename`);
  return entry;
};

/**
 * The representative subset: one label list per corpus group. Every
 * label must exist in the corpus AND in the baseline's rows (a rename
 * on either side breaks the pin loudly). The corpus's labels carry
 * their opt level; the SIMD axis rides the comparison — the off-axis
 * drives live in the SIMD block below.
 */
const SUBSET = [
  // The fixture's loop-bearing and RC-heavy examples, at the levels the
  // optimizer fires at and stands down at.
  "fixture/examples/loops@speed",
  "fixture/examples/loops@size",
  "fixture/examples/loops@none",
  "fixture/examples/arc-dial@speed",
  "fixture/examples/sort-once@speed",
  "fixture/examples/mlp-xor@speed",
  "fixture/examples/bounds-and-unchecked@speed",
  "fixture/inline/vec-zip@speed",
  // The switch variants: the off-build plumbing under the one pipeline.
  "fixture/examples/arc-dial@speed+ab-off",
  "fixture/examples/fibonacci@none+tailcall-off",
  // The tests corpora slice (std/test suites compiled the way the
  // example-tests leg compiles them).
  "fixture/tests/basics.test.rho@speed",
  "fixture/tests/collections.test.rho@speed",
  // The whole-examples and pin-suite groups' representatives.
  "examples/loops.rho@speed",
  "examples/bigint-counting.rho@speed",
  "examples/collections.rho@speed",
  "tests/examples/basics.test.rho@speed",
  "tests/examples/numbers-bits.test.rho@speed",
  // The corpuswiden groups' representatives — the tensors suites first:
  // the hostile-reader, roundtrip and versions shapes are the class the
  // batch gate's speed-level tensors miscompile rode, which the corpus
  // never carried before the widening, and the fast leg must catch that
  // class beside the full sweep. golden.test.rho rides with its cure
  // (the goldsplice lane's pending borrowed-producer rewrite): its
  // speed-level row is the corpus's byte-verification face.
  "tests/tensors/golden.test.rho@speed",
  "tests/tensors/hostile.test.rho@speed",
  "tests/tensors/roundtrip.test.rho@speed",
  "tests/tensors/versions.test.rho@speed",
  "tests/language/int-wrap.test.rho@speed",
  "tests/ndarray/linalg.test.rho@speed",
  "tests/kernels/gemm.test.rho@speed",
  "tests/std-docs/numeric.test.rho@speed",
  "tests/syntax/float-bits.rho@speed",
  "tests/core-builtins/core-builtins.test.rho@speed",
];

/**
 * The pins: every dedicated parity program rides the fast leg — they
 * are the named laws made observable (float bit patterns including NaN
 * and -0, the trap shapes, the integer wrap, the i64 relay, the
 * block-argument joins, the loop carry with break/continue).
 */
const PIN_LABELS = [
  "pin/float-nan-and-negzero@speed",
  "pin/float-f32-rounding@speed",
  "pin/float-nan-through-loop@speed",
  "pin/int-wrap-and-fold@speed",
  "pin/i64-relay-and-print@speed",
  "pin/if-join-block-args@speed",
  "pin/loop-carry-and-continue@speed",
  "pin/labeled-break-flag-protocol@speed",
  "pin/trap-oob-after-print@speed",
  "pin/trap-div-zero@speed",
  "pin/blockscope-and-nested-if@speed",
];

describe("the differential gate (fast subset vs the recorded oracle)", () => {
  it("the corpus exists and covers every program source", () => {
    if (loadSkip !== false) return assert.ok(true, loadSkip);
    assert.ok(corpus.length >= 560, `expected the full corpus (>= 560 programs), found ${corpus.length}`);
    for (const [prefix, floor] of [
      ["fixture/", 60],
      ["examples/", 80],
      ["tests/examples/", 15],
      // The corpuswiden groups: the tests/ tree's own suite shapes, the
      // class the batch gate's speed-level tensors miscompile rode.
      ["tests/tensors/", 15],
      ["tests/language/", 48],
      ["tests/kernels/", 21],
      ["tests/ndarray/", 42],
      ["tests/std-docs/", 15],
      ["tests/syntax/", 96],
      ["tests/core-builtins/", 3],
      ["kernels/", 30],
      ["pin/", 10],
    ]) {
      const n = corpus.filter((p) => p.label.startsWith(prefix)).length;
      assert.ok(n >= floor, `expected >= ${floor} corpus programs under ${prefix}, found ${n}`);
    }
  });

  it("the corpus carries every base program at all three opt levels", { skip: loadSkip }, () => {
    // The gate's axis law is the whole matrix: every corpus program
    // compiles at speed, size and none — the level axis is the corpus's
    // own shape, so a group missing a level narrows the gate without any
    // rename to notice. The special-suffixed spellings (@speed+ab-off and
    // friends) ride their base program's plain triple.
    const levels = new Map();
    for (const p of corpus) {
      const base = p.label.replace(/@(speed|size|none)(\+.+)?$/, "");
      const m = p.label.match(/@(speed|size|none)/);
      assert.ok(m !== undefined, `corpus label '${p.label}' carries no opt level`);
      if (!levels.has(base)) levels.set(base, new Set());
      levels.get(base).add(m[1]);
    }
    const incomplete = [...levels].filter(([, set]) => !(set.has("speed") && set.has("size") && set.has("none")));
    assert.deepEqual(
      incomplete.map(([base, set]) => `${base}: ${[...set].join(",")}`),
      [],
      "every corpus program must be enumerated at speed, size and none — a missing level narrows the differential",
    );
  });

  it("the recorded baseline carries every corpus label on both axes", { skip: baselineSkip }, () => {
    // The sweep reds a baseline-miss per moved label; this pin holds the
    // same law in the fast leg as pure row lookups (no compiles): the
    // whole corpus — every program at every level — must track the
    // recorded face on both SIMD axes, so a corpus growth without a
    // baseline re-record cannot even reach the run leg.
    const rows = baseline.rows ?? {};
    const missing = corpus.flatMap((p) =>
      ["on", "off"].filter((simd) => rows[`${p.label}|${simd}`] === undefined).map((simd) => `${p.label}|${simd}`),
    );
    assert.equal(
      missing.length,
      0,
      `the baseline must track the whole corpus — missing ${missing.length} rows, first: ${JSON.stringify(missing.slice(0, 8))}`,
    );
  });

  it("the baseline covers every subset label on both axes", { skip: baselineSkip }, () => {
    const rows = baseline.rows ?? {};
    const missing = [...SUBSET, ...PIN_LABELS].flatMap((label) =>
      ["on", "off"].filter((simd) => rows[`${label}|${simd}`] === undefined).map((simd) => `${label}|${simd}`),
    );
    assert.equal(missing.length, 0, `baseline rows must track the corpus — missing: ${JSON.stringify(missing)}`);
  });

  for (const label of SUBSET) {
    it(`${label}: the recorded oracle's face holds`, { skip: baselineSkip || loadSkip }, async () => {
      const verdict = await baselineEntry(entryOf(label), "on", undefined, baseline);
      assert.equal(
        verdict.class,
        "ok",
        `${label}: the differential gate broke — ${verdict.class}${verdict.kind ? `/${verdict.kind}` : ""}\n${verdict.detail}`,
      );
    });
  }

  for (const label of PIN_LABELS) {
    it(`${label}: the named law holds against the record`, { skip: baselineSkip || loadSkip }, async () => {
      const verdict = await baselineEntry(entryOf(label), "on", undefined, baseline);
      assert.ok(
        verdict.class === "ok" || verdict.class === "ok-trap",
        `${label}: ${verdict.class}${verdict.kind ? `/${verdict.kind}` : ""}\n${verdict.detail}`,
      );
    });
  }

  it("the none level's bytes are the recorded module exactly", { skip: baselineSkip || loadSkip }, async () => {
    const verdict = await baselineEntry(entryOf("fixture/examples/loops@none"), "on", undefined, baseline);
    assert.equal(verdict.class, "ok");
    assert.equal(verdict.bytesMoved, false, "the none level's bytes must equal the recorded module hash");
  });

  it("the flipped tree reproduces the recorded module bytes at speed", { skip: baselineSkip || loadSkip }, async () => {
    // The flip changed no pass, no order, no default level — the one
    // pipeline IS the recorded oir face, and the compiler is
    // deterministic, so the module hash equals the record at every
    // level, not just none. A moved hash with agreeing behavior would
    // be the drift alarm: find what changed before re-recording.
    const verdict = await baselineEntry(entryOf("examples/bigint-counting.rho@speed"), "on", undefined, baseline);
    assert.equal(verdict.class, "ok");
    assert.equal(
      verdict.bytesMoved,
      false,
      "the flipped pipeline must reproduce the recorded module bytes at speed — a legitimate optimizer change re-records the baseline and updates this pin",
    );
  });
});

describe("the differential gate (the SIMD-off axis)", () => {
  // The baseline surface (build.features = []): the vectorizer stands
  // down by capability and the checker refuses every SIMD call. The
  // drives here are the axis's representative slice; the full sweep
  // runs the whole corpus on both axes.
  it("a loop-bearing program's off build answers as recorded", { skip: baselineSkip || loadSkip }, async () => {
    for (const label of ["fixture/examples/loops@speed", "fixture/inline/vec-zip@speed", "tests/tensors/hostile.test.rho@speed"]) {
      const verdict = await baselineEntry(entryOf(label), "off", undefined, baseline);
      assert.equal(verdict.class, "ok", `${label}: ${verdict.class} ${verdict.detail}`);
    }
  });

  it("the none level's off build keeps the byte law", { skip: baselineSkip || loadSkip }, async () => {
    const verdict = await baselineEntry(entryOf("fixture/examples/loops@none"), "off", undefined, baseline);
    assert.equal(verdict.class, "ok");
    assert.equal(verdict.bytesMoved, false, "the off build's none bytes must equal the recorded module hash too");
  });

  it("a SIMD-calling program refuses as recorded (the surface law)", { skip: baselineSkip || loadSkip }, async () => {
    const verdict = await baselineEntry(entryOf("examples/simd-lanes.rho@speed"), "off", undefined, baseline);
    assert.equal(verdict.class, "simd-refused", `the off build's E0318 refusal is the surface law: ${verdict.class} ${verdict.detail}`);
    const suiteVerdict = await baselineEntry(entryOf("tests/examples/numbers-bits.test.rho@speed"), "off", undefined, baseline);
    assert.equal(suiteVerdict.class, "simd-refused", `the raw-intrinsic suite refuses the same way: ${suiteVerdict.class}`);
  });
});

describe("the conversion census (the whole corpus, compile-only)", () => {
  // The census law at full width: every program the differential corpus
  // carries compiles through the one pipeline and declines NO function
  // — the bail tally of any spelling reds with its program and reason.
  // A declined function rides its unoptimized original body and could
  // drift from the converted ones without the differential ever seeing
  // the seam,
  // so the census is its own gate leg, beside the parity the sweep
  // judges. The leg is compile-only (one level — the full sweep
  // re-checks the census at every level and SIMD axis, with the record
  // to name it); on a saturated machine it skips with the load gate
  // like the legs above. It needs no baseline record — only the
  // pipeline — so it rides the load gate alone.
  it("no function declines conversion, for any reason, over the whole corpus", { skip: loadSkip }, () => {
    const entries = differentialCorpus();
    const declines = [];
    let compiled = 0;
    for (const entry of entries) {
      const result = entry.compile(undefined);
      if (!result.ok) continue; // a refusing program (E0318 under the off build, a project-only unit) is the sweep's own law
      compiled++;
      const parts = [];
      const bailed = result.counter?.bailedFuncs ?? 0;
      const reasons = Object.entries(result.counter?.bailReasons ?? {});
      if (bailed > 0 || reasons.length > 0) {
        parts.push(`constprop ${bailed} bailed (${reasons.map(([r, n]) => `${r} x${n}`).join(", ")})`);
      }
      for (const [pass, e] of Object.entries(result.census ?? {})) {
        const passReasons = Object.entries(e.bailReasons ?? {});
        if ((e.bailedFuncs ?? 0) > 0 || passReasons.length > 0) {
          parts.push(`${pass} ${e.bailedFuncs ?? 0} bailed (${passReasons.map(([r, n]) => `${r} x${n}`).join(", ")})`);
        }
      }
      if (parts.length > 0) declines.push(`${entry.label}: ${parts.join("; ")}`);
    }
    assert.ok(
      compiled >= 560,
      `the census compiled ${compiled} corpus programs — expected the whole corpus (>= 560); a compile regression narrows the census`,
    );
    assert.deepEqual(declines, [], "every function of every corpus program must convert — a decline is a construction bug, not a shape");
  });
});

describe("the differential gate's self-test (a planted regression reds)", () => {
  // The harness testing itself. A regression in any moved pass reaches
  // this gate as a moved observable — the stdout bytes, the exit status,
  // the exit leak count, or at none the module bytes. The plants below
  // corrupt one recorded field at a time: exactly the digest a real
  // regression would stop matching, fed through the same comparison path
  // the gate runs. Every plant must answer `divergence` with its own
  // kind — a pass that changes any observable cannot ride through as ok.
  it("a planted stdout drift reds the comparison", { skip: baselineSkip || loadSkip }, async () => {
    const label = "examples/loops.rho@speed";
    const planted = structuredClone(baseline);
    planted.rows[`${label}|on`].stdoutSha = "0".repeat(64);
    const verdict = await baselineEntry(entryOf(label), "on", undefined, planted);
    assert.equal(verdict.class, "divergence", `a moved stdout must red the gate: ${verdict.class}`);
    assert.equal(verdict.kind, "stdout-drift");
  });

  it("a planted exit-status drift reds the comparison", { skip: baselineSkip || loadSkip }, async () => {
    const label = "examples/loops.rho@speed";
    const planted = structuredClone(baseline);
    planted.rows[`${label}|on`].status = 7;
    const verdict = await baselineEntry(entryOf(label), "on", undefined, planted);
    assert.equal(verdict.class, "divergence", `a moved exit status must red the gate: ${verdict.class}`);
    assert.equal(verdict.kind, "status-drift");
  });

  it("a planted leak reds the comparison", { skip: baselineSkip || loadSkip }, async () => {
    const label = "examples/loops.rho@speed";
    const planted = structuredClone(baseline);
    planted.rows[`${label}|on`].live = 3;
    const verdict = await baselineEntry(entryOf(label), "on", undefined, planted);
    assert.equal(verdict.class, "divergence", `a moved leak count must red the gate: ${verdict.class}`);
    assert.equal(verdict.kind, "leak-drift");
  });

  it("a planted none-level byte drift reds the comparison", { skip: baselineSkip || loadSkip }, async () => {
    const label = "fixture/examples/loops@none";
    const planted = structuredClone(baseline);
    planted.rows[`${label}|on`].wasmSha = "f".repeat(64);
    const verdict = await baselineEntry(entryOf(label), "on", undefined, planted);
    assert.equal(verdict.class, "divergence", `moved none-level bytes must red the gate: ${verdict.class}`);
    assert.equal(verdict.kind, "none-level-bytes");
  });
});

describe("the differential gate's planted-pass regression (a real bug in a moved pass reds)", () => {
  // The self-test above corrupts the RECORDED face to prove the
  // comparison path reds on each observable kind. This one plants a real
  // bug into a moved pass's registry entry — the constprop/GVN driver —
  // and compiles a corpus slice through the sabotaged pipeline: the
  // pass's window mis-folds every integer addition into a subtraction
  // (same type, same operands, same RC class — purely a wrong answer,
  // exactly the shape a fold regression carries). The recorded oracle
  // face is untouched, so the moved observable must answer `divergence`
  // — a regression inside a substrate pass cannot ride through the
  // differential as ok. The registry entry is restored in `finally`, and
  // the same label rides the gate green again on the restored pass.
  it("a planted mis-fold in oir-constprop reds the gate", { skip: baselineSkip || loadSkip }, async () => {
    const descriptor = PIPELINE_PASSES.find((p) => p.name === "oir-constprop");
    assert.ok(descriptor !== undefined, "the oir-constprop descriptor must be in the pass registry");
    const original = descriptor.run;
    descriptor.run = (ctx) => {
      original(ctx);
      for (const fn of ctx.module.funcs) {
        walkInstrs(fn.body, (instr) => {
          if (instr.k === "binop" && instr.op === "add" && instr.wasm === "i32") {
            instr.op = "sub";
          }
        });
      }
    };
    try {
      const verdict = await baselineEntry(entryOf("examples/loops.rho@speed"), "on", undefined, baseline);
      assert.equal(
        verdict.class,
        "divergence",
        `a planted pass bug must red the gate: ${verdict.class}${verdict.kind ? ` (${verdict.kind})` : ""} — ${verdict.detail}`,
      );
    } finally {
      descriptor.run = original;
    }
    const restored = await baselineEntry(entryOf("examples/loops.rho@speed"), "on", undefined, baseline);
    assert.equal(restored.class, "ok", `the restored pass must ride the gate green again: ${restored.class}`);
  });
});

describe("the differential gate's display-path normalization (the checkout-bound hash's cure)", () => {
  // The 2026-12-30 diagnosis (lab/results/oir-nonebytes-checkout-path-
  // 2026-12-30.json): a trap-record-carrying module embeds the compile's
  // display path — the pins compile without a modulePath, so their display
  // path is the ROOT-derived absolute path and every recorded hash could
  // never bind from another checkout. The cure is the normalized hash law
  // (normalizedModuleHash): the display path's spelling is masked to a
  // stable placeholder, the ONE canonical transformation applied
  // identically to the recorded face and the live compile — byte-exact
  // everywhere else, loud failure on an unclassified spelling. The pins
  // below hold that law end to end.

  const pin = parityPins.find((p) => p.label === "pin/trap-div-zero");
  assert.ok(pin !== undefined, "the trap-div-zero pin must track the harness's pins");

  /** The pin's module compiled with `path` as its display identity (the
   * pins' own shape: no modulePath, so the display path IS the path). */
  function compilePinAt(path, opt = "none") {
    const compiled = compileProject(pin.source, {
      path,
      resolve: diskResolver(),
      scopes: [{ dir: fileURLToPath(new URL("../", import.meta.url)), dependencies: repoDependencyTable() }],
      opt,
    });
    assert.ok(compiled.result.ok === true, `the pin must compile: ${JSON.stringify(compiled.result.diagnostics?.slice(0, 2))}`);
    return compiled.result.wasm;
  }

  it("the same source compiled at two different absolute paths hashes equal under the normalized law (the artifact cured)", { skip: loadSkip }, () => {
    const shortRoot = "/tmp/rho-parity-pin-checkout-a/tools/.oir-parity-pin.rho";
    const longRoot = "/mnt/deeper/checkout-root/worktrees/an-absolutely-different-checkout-name/tools/.oir-parity-pin.rho";
    const rawA = compilePinAt(shortRoot);
    const rawB = compilePinAt(longRoot);
    // The artifact, named: the raw bytes moved with the checkout layout.
    assert.notEqual(
      Buffer.from(rawA).toString("hex"),
      Buffer.from(rawB).toString("hex"),
      "the raw modules must differ across checkout spellings — the artifact this law cures (if they match, the pins' compile grew a modulePath and this pin needs its source)",
    );
    // The cure: the normalized law maps both spellings to one digest.
    assert.equal(
      normalizedModuleHash(rawA, shortRoot),
      normalizedModuleHash(rawB, longRoot),
      "the normalized hash must be checkout-independent — the display path's spelling is not part of the compared bytes",
    );
  });

  it("a planted byte change elsewhere in the module still moves the normalized hash (the teeth stay)", { skip: loadSkip }, () => {
    const path = "/tmp/rho-parity-pin-teeth/tools/.oir-parity-pin.rho";
    const wasm = Buffer.from(compilePinAt(path));
    const clean = normalizedModuleHash(wasm, path);
    // A planted flip in the code section — as far from the masked regions
    // as the module allows.
    const codeFlip = Buffer.from(wasm);
    codeFlip[500] ^= 0xff;
    assert.notEqual(normalizedModuleHash(codeFlip, path), clean, "a code-section byte flip must move the normalized hash");
    // A planted flip inside the data section but outside the path-carrying
    // segment: the string pool's own bytes.
    const dataFlip = Buffer.from(wasm);
    const pathAt = wasm.indexOf(Buffer.from(path, "utf8"));
    assert.ok(pathAt > 40, "the pin's display path must ride the module bytes");
    dataFlip[pathAt - 40] ^= 0xff;
    assert.notEqual(normalizedModuleHash(dataFlip, path), clean, "a data-section byte flip outside the masked regions must move the normalized hash");
    // The masked regions themselves are the law's own: the same module at
    // a different spelling normalizes onto the clean digest (covered by
    // the two-path pin above).
  });

  it("an unclassified spelling of the display path is a loud failure, never a guess", { skip: loadSkip }, () => {
    const path = "/tmp/rho-parity-pin-spelling/tools/.oir-parity-pin.rho";
    const wasm = Buffer.from(compilePinAt(path));
    // Splice a second occurrence into the code section: the mask's law
    // knows exactly two spellings (the trap record's source-name segment
    // and the Result-err site suffix) and refuses anything else.
    const planted = Buffer.concat([wasm.subarray(0, 500), Buffer.from(path, "utf8"), wasm.subarray(500)]);
    assert.throws(() => normalizedModuleHash(planted, path), /unclassified spelling/);
  });

  it("the recorded face binds from a different checkout spelling (the gate travels)", { skip: baselineSkip || loadSkip }, () => {
    const label = "pin/trap-div-zero@none";
    const row = baseline.rows[`${label}|on`];
    assert.ok(row?.wasmSha !== undefined, "the face must carry the pin's none-level row");
    // A synthetic checkout spelling this tree never ran in — different
    // bytes on the raw law, one digest under the normalized law.
    const synthetic = "/mnt/other-machine/somewhere-else/rho-checkout/tools/.oir-parity-pin.rho";
    const wasm = compilePinAt(synthetic);
    // The raw law would have red here: the raw bytes carry THIS synthetic
    // spelling, not the recording checkout's — the pre-cure gate could not
    // bind this row from anywhere but its own checkout.
    assert.notEqual(
      createHash("sha256").update(wasm).digest("hex"),
      row.wasmSha,
      "the raw module hash at a different checkout spelling must differ from the recorded row — the artifact the law cures",
    );
    assert.equal(
      normalizedModuleHash(wasm, synthetic),
      row.wasmSha,
      "the migrated face's hash must bind from a different checkout's spelling — the normalized law on both sides",
    );
  });
});
