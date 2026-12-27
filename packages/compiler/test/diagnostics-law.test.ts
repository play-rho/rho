import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DIAGNOSTIC_CODES, DIAGNOSTIC_BLOCKS } from "../src/diagnostics.js";

/**
 * The numbering law, pinned against the registry itself (not a hand copy of
 * it): codes are grouped by phase into blocks, and inside a block the used
 * numbers are contiguous — the next new family takes the next unallocated
 * number, numbers are never reused and never skipped. A block therefore
 * never grows a hole, and the first free slot in each block is always the
 * documented next code (`DIAGNOSTIC_BLOCKS[].next`). This is the production
 * standard "error codes never gap" encoded as a test: any allocation that
 * skips a number, splits a block, or leaves a registry row half-filled fails
 * here.
 *
 * The drift census (diagnostics-codes.test.ts) pins the SAME law from the
 * compiler side — that the compiled surface and the spec pages match the
 * table exactly. This file pins the table's internal shape, so the law holds
 * even for rows the other suites do not reach.
 */

/** A code's block: the letter plus the hundreds digit (`E0237` -> `E02`). */
function blockOf(code: string): string {
  return code.slice(0, 3);
}

/** The code's numeric part (`E0237` -> 202). */
function numberOf(code: string): number {
  return Number(code.slice(1));
}

/** The code for a block letter plus a number (`E`, 202 -> `E0237`). */
function codeOf(letter: string, n: number): string {
  return `${letter}${String(n).padStart(4, "0")}`;
}

describe("diagnostics numbering law", () => {
  it("every registry entry carries name, phase, family, summary, cause, fix and example", () => {
    for (const row of DIAGNOSTIC_CODES) {
      assert.ok(row.name.length > 0, `${row.code} needs a short name`);
      assert.ok(row.phase.length > 0, `${row.code} needs a phase`);
      assert.ok(row.family.length > 0, `${row.code} needs a family`);
      assert.ok(row.summary.length > 0, `${row.code} needs a summary`);
      assert.ok(row.cause.length > 0, `${row.code} needs a cause`);
      assert.ok(row.fix.length > 0, `${row.code} needs a fix`);
      assert.ok(row.example.length > 0, `${row.code} needs an example message`);
    }
  });

  it("used numbers are contiguous inside each block: a block never grows a hole", () => {
    // A design may RESERVE a block before it lands — a reserved block is a
    // documented skip the registry carries as data (DIAGNOSTIC_BLOCKS'
    // `reserved` rows, which the census holds empty). Inside an open block
    // the walk admits no gap at all: the data-layout trio (E0220 fixed-array
    // indexing, E0221 slice laws), the mut-self lane and every family since
    // landed on the next number, so each block is contiguous through its
    // highest allocation.
    const blocks = new Map<string, number[]>();
    for (const row of DIAGNOSTIC_CODES) {
      const list = blocks.get(blockOf(row.code)) ?? [];
      list.push(numberOf(row.code));
      blocks.set(blockOf(row.code), list);
    }
    // A block's reservedCodes (codes another branch allocated, landing with
    // its merge) count as present: the walk sees the documented hole as
    // filled, so an open block stays contiguous through its highest number.
    for (const block of DIAGNOSTIC_BLOCKS) {
      for (const code of block.reservedCodes ?? []) {
        const list = blocks.get(blockOf(code)) ?? [];
        if (!list.includes(numberOf(code))) list.push(numberOf(code));
        blocks.set(blockOf(code), list);
      }
    }
    assert.ok(blocks.size >= 4, `expected at least four blocks, got ${blocks.size}`);
    for (const [block, numbers] of blocks) {
      numbers.sort((a, b) => a - b);
      assert.ok(
        new Set(numbers).size === numbers.length,
        `${block}: number ${codeOf(block[0]!, numbers[0]!)} range holds a duplicate`,
      );
      for (let i = 1; i < numbers.length; i++) {
        const expected = numbers[i - 1]! + 1;
        assert.equal(
          numbers[i]!,
          expected,
          `${block}: gap between ${codeOf(block[0]!, numbers[i - 1]!)} and ${codeOf(block[0]!, numbers[i]!)} — numbers are never skipped (a future block is reserved whole, see DIAGNOSTIC_BLOCKS' reserved rows)`,
        );
      }
    }
  });

  it("each open block's documented next code is its first free slot: W0218 for warnings, E0256 for the checker, E0306 for capabilities", () => {
    // The first free slot of a block IS its documented next code; the pin
    // holds that order against accidental renumbering, and holds the
    // registry's `next` markers honest against the allocations themselves.
    // The compiler's warning rows run through W0201 (the naming lint; the
    // deprecation lint that once held today's W0212 slot left with the bare
    // constructors it warned on, and the block renumbered), the checker's
    // struct-reference-cycle lint took W0202, the checker's
    // redundant-widening-cast lint took W0203, the checker's
    // unknown-build-time-override warning took W0204, the worker mark's
    // discarded-output warning took W0205, the checker's
    // unawaited-future warning took W0206, the qualified-builtin-constructor
    // style lint took W0207, the lint command's voice took W0208-W0210 (the
    // two documentation-coverage lints and the manual-index-loop lint), the
    // manual-unwrap-or style lint took W0211, the language server's lint
    // voice took W0212-W0215 (camelCase, discarded result, float equality,
    // reference cycles), its too-large-document skip took W0216 (the degrade
    // law's one diagnostic) and the project driver's module-shadowing
    // warning took W0217, so the warning
    // block's next family takes W0218; the checker block ran through
    // E0232 (the drop hook's impl law), E0233 (the trait impl membership
    // law), E0222 (the inline-enum placements family) and E0203 (the import
    // file spellings family — an import names a module, never a file), and
    // the #[export] attribute's placement law (E0238), the export-names
    // collision law (E0239) and the export closure's two families (E0240
    // the privacy law, E0241 the boundary law), the generic-declaration
    // family (E0227), closure inference (E0228), the Map/Set key-type law
    // (E0218), the type-less collection construction family (E0223 —
    // nothing defaults silently to i32) and the build-time constant
    // override family (E0210), the float literal fit family (E0208), the
    // associated-member
    // binding family (E0234), the impl-ownership and extension-method
    // families (E0235), the comptime evaluation law (E0211 — the compile-time
    // evaluation's refusals), E0204 the binary dependency link surfaces,
    // E0242 the [lib.instantiate] instantiation lists, E0243 the link
    // door boundary, E0212 the const-generic-argument family (the const
    // parameter's law), E0244 the real-time allocation law (the
    // #[real_time] transitive proof's refusal), E0245-E0247 the throws
    // extern's wrap families (the boundary catch law's double wrap, its
    // optional-dispatch and its unit-return refusals), E0248 the fn-value
    // position family (an fn value crosses OUT only as an extern's
    // parameter), E0249 the fn invoke set family (the callback's
    // signature carries the invoke set within the area bound), E0213 the
    // layout constants' shape family (sizeOf / alignOf / offsetOf asked
    // off the law — a type argument that is not a type name, an arity off
    // the law, an offsetOf whose field name is not a string literal),
    // E0250 the worker export's module law (a worker-marked export beside
    // a required extern), E0251
    // the extern class member law (one host door per declared shape),
    // E0252 the async marks' laws (the await and registration laws
    // the async surface spells), E0205 the import visibility law
    // (a cross-module use of a non-pub declaration), and E0217 the
    // unboxed twin write law (the lost field write through an
    // unboxed-element array's boxed twin), and the index overload
    // surface's family took E0255 (the further get/set overloads an
    // `impl Index` declares beside the trait's required pair, and the one
    // refusal that holds for every index form). The block's numbering
    // walks the merge-coordination holes as used slots — E0253 landed on
    // master (the library trap entry) after this branch cut, and E0254 is
    // the bounded-impl-block lane's in-flight allocation, both documented
    // in the block's `reservedCodes` until their rows arrive — so the
    // next checker family takes E0256. The capability block took E0300-E0305 — the build feature
    // gates family (E0300), the panic hook's registration family (E0301),
    // the host surface's wasi-tier gate (E0302), the target-arm coverage
    // family (E0303 — a name whose every declaration is target-selected
    // keeps no arm under this build's target and no fallback), the handle
    // capability law (E0304 — an extern handle is a capability: no clone,
    // no export-side mark) and the shared region's build contract (E0305 —
    // a shared-region-bytes build without the threads tier) — so the
    // capability block's next family takes E0306,
    // and the reserved E04xx block
    // takes none until a design opens it.
    const documented = new Map(
      DIAGNOSTIC_BLOCKS.filter((b) => b.next !== undefined).map((b) => [b.prefix, b.next!]),
    );
    assert.ok(documented.has("E02"), "the checker block must name its next code");
    assert.ok(documented.has("W02"), "the warning block must name its next code");
    for (const [block, next] of documented) {
      const letter = block[0]!;
      const used = new Set(
        DIAGNOSTIC_CODES.filter((row) => row.code.startsWith(block)).map((row) =>
          numberOf(row.code),
        ),
      );
      for (const reserved of DIAGNOSTIC_BLOCKS.find((b) => b.prefix === block)?.reservedCodes ?? []) {
        used.add(numberOf(reserved));
      }
      let n = Math.max(100 * Number(block[2]), 1);
      while (used.has(n)) n++;
      assert.equal(
        next,
        codeOf(letter, n),
        `${block}: the documented next code must be the block's first free slot`,
      );
    }
    assert.equal(documented.get("W02"), "W0218");
    assert.equal(documented.get("E02"), "E0256");
    assert.equal(documented.get("E03"), "E0306");
  });

  it("the E02 block's families sit in the declared pipeline-ordered ranges, and the W02 block's voices run in order", () => {
    // The E02 block's declared allocation (the registry header and the
    // E02 block's `purpose` carry the same text): inside the block the
    // families sit in contiguous ranges that follow the compile pipeline —
    // resolution answers before bodies check, the checker's own logic
    // orders the middle ranges, and the export/extern boundary surface
    // closes the block. This pin holds the present allocation as data: a
    // renumber that moves a family out of its declared range, a range that
    // grows a hole or an overlap, or a new family whose placement an
    // editor did not state here all fail. A new family appends at the
    // block's tail (E0255 today, past the boundary surface's range and the
    // merge-coordination holes) and joins a range only while the tail is
    // that range's — extend that range's window and family list in the
    // same commit, consciously.
    const checker = "type checker";
    const E02_RANGES: Array<{ first: string; voice: string; families: string[] }> = [
      {
        first: "E0200",
        voice: "project driver",
        families: [
          "import paths & module names",
          "unresolved imports",
          "ambiguous imports",
          "import file spellings",
          "binary dependency link surfaces",
          "the import visibility law",
        ],
      },
      {
        first: "E0206",
        voice: checker,
        families: [
          "modules & paths",
          "types & bindings (fallback)",
          "float literal fit",
          "top-level constants",
          "build-time constant overrides",
          "the comptime evaluation law",
          "const generic arguments",
          "the layout constants (sizeOf / alignOf / offsetOf)",
        ],
      },
      { first: "E0214", voice: checker, families: ["deferred init", "match & patterns"] },
      {
        first: "E0216",
        voice: checker,
        families: ["the one mutability law (writes through a binding)", "the unboxed twin write law"],
      },
      {
        first: "E0218",
        voice: checker,
        families: [
          "Map/Set key types",
          "value-type placements",
          "fixed-array indexing",
          "slice laws",
          "inline enums",
          "collection construction without type information",
        ],
      },
      {
        first: "E0224",
        voice: checker,
        families: [
          "calls & overloads",
          "type inference",
          "explicit type arguments",
          "generic declarations & methods",
          "closure inference",
          "closures & captures",
        ],
      },
      {
        first: "E0230",
        voice: checker,
        families: [
          "traits, impls & methods",
          "the conversion impls (From, TryFrom)",
          "the drop hook (`impl Drop`)",
          "trait impl membership",
          "associated types and consts",
          "impl ownership & extension methods",
        ],
      },
      {
        first: "E0236",
        voice: checker,
        families: [
          "export boundary",
          "extern boundary",
          "the #[export] attribute",
          "export names",
          "the export closure (privacy)",
          "the export closure (the boundary)",
          "[lib.instantiate] instantiation lists",
          "the link door boundary",
          "the real-time allocation law",
          "the throws extern's Result wrap",
          "the throws extern (the optional dispatch)",
          "the throws extern (the unit return)",
          "the fn-value boundary",
          "the fn invoke set",
          "the worker export's module law",
          "the extern class member law",
          "the async marks' laws",
        ],
      },
    ];
    const byCode = new Map(DIAGNOSTIC_CODES.map((row) => [row.code, row]));
    let expected = 200; // the E02 block's first number
    for (const range of E02_RANGES) {
      const first = numberOf(range.first);
      assert.equal(
        first,
        expected,
        `${range.first} must open exactly where the previous range ended (${codeOf("E", expected)}) — the ranges are contiguous and pipeline-ordered`,
      );
      for (let i = 0; i < range.families.length; i++) {
        const code = codeOf("E", first + i);
        const row = byCode.get(code);
        assert.ok(row !== undefined, `${code} must be allocated (its range declares it)`);
        assert.equal(
          row.family,
          range.families[i],
          `${code} must carry the family its range declares, got '${row.family}'`,
        );
        if (range.voice === checker) {
          assert.equal(
            row.phase,
            checker,
            `${code} sits past the project driver's ranges, so its phase must be '${checker}'`,
          );
        } else {
          assert.ok(
            row.phase.includes(range.voice),
            `${code} sits in the ${range.voice}'s ranges, so its phase must carry that voice, got '${row.phase}'`,
          );
        }
      }
      expected = first + range.families.length;
    }
    // The ranges partition the checker block exactly: the walk lands one
    // past E0252, the block's highest allocation, so no declared range
    // overlaps another and no allocated code sits outside every range.
    assert.equal(expected, 253, "the declared ranges must partition E0200..E0252 exactly");
    // The tail law: a new family appends at the block's tail and joins a
    // range only while that range still owns the tail. The tail here
    // carries the merge-coordination holes (E0253 landed on master with
    // this branch cut; E0254 is the bounded-impl-block lane's in-flight
    // allocation — both documented in the block's `reservedCodes`) and the
    // appended index-overload family E0255, so the block's next code is
    // E0256, the first slot past every used number.
    const e02Block = DIAGNOSTIC_BLOCKS.find((b) => b.prefix === "E02");
    const e02Next = e02Block?.next;
    const tailUsed = new Set([
      ...DIAGNOSTIC_CODES.filter((row) => row.code.startsWith("E02")).map((row) => numberOf(row.code)),
      ...(e02Block?.reservedCodes ?? []).map((c) => numberOf(c)),
    ]);
    assert.deepEqual(
      [...tailUsed].filter((num) => num >= expected).sort((a, b) => a - b),
      [253, 254, 255],
      "the block's tail past the declared ranges holds exactly the reserved holes and E0255",
    );
    let tailN = expected;
    while (tailUsed.has(tailN)) tailN++;
    assert.equal(e02Next, codeOf("E", tailN), "the E02 block's next code follows its tail");

    // The warning block keeps the same shape: the voices run in order —
    // the checker's warning voice first, then the lint command's two
    // voices, then the language server's lint rows and its skip, then the
    // driver's module-shadowing lint at the tail.
    const W02_VOICES: Array<[string, number]> = [
      [checker, 8], // W0200-W0207
      ["documentation", 2], // W0208-W0209
      ["style lint", 2], // W0210-W0211
      ["language server", 5], // W0212-W0216
      ["project driver", 1], // W0217
    ];
    let n = 200;
    for (const [voice, count] of W02_VOICES) {
      for (let i = 0; i < count; i++) {
        const row = byCode.get(codeOf("W", n));
        assert.ok(row !== undefined, `${codeOf("W", n)} must be allocated`);
        assert.equal(
          row.phase,
          voice,
          `${codeOf("W", n)} must carry the '${voice}' voice, got '${row.phase}' — the warning block's voices run in order`,
        );
        n++;
      }
    }
    assert.equal(n, 218, "the declared voices must partition W0200..W0217 exactly");
  });

  it("a family owns exactly one code, and stays inside one block", () => {
    const byCode = new Map<string, string>();
    for (const row of DIAGNOSTIC_CODES) {
      const prev = byCode.get(row.code);
      assert.ok(
        prev === undefined,
        `${row.code} is claimed by both '${prev}' and '${row.family}'`,
      );
      byCode.set(row.code, row.family);
    }
    // A family may serve several phases that share a block (the driver's
    // families live in the checker's E02 block), but never two blocks: the
    // block is the family's home.
    const home = new Map<string, string>();
    for (const row of DIAGNOSTIC_CODES) {
      const prev = home.get(row.family);
      if (prev !== undefined) {
        assert.equal(
          blockOf(row.code),
          prev,
          `family '${row.family}' spans blocks ${prev} and ${blockOf(row.code)}`,
        );
      } else {
        home.set(row.family, blockOf(row.code));
      }
    }
  });
});
