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

/** A code's block: the letter plus the hundreds digit (`E0301` -> `E02`). */
function blockOf(code: string): string {
  return code.slice(0, 3);
}

/** The code's numeric part (`E0301` -> 202). */
function numberOf(code: string): number {
  return Number(code.slice(1));
}

/** The code for a block letter plus a number (`E`, 202 -> `E0301`). */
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
    // the walk admits no gap at all: the data-layout trio (E0221 fixed-array
    // indexing, E0222 slice laws), the mut-self lane and every family since
    // landed on the next number, so each block is contiguous through its
    // highest allocation.
    const blocks = new Map<string, number[]>();
    for (const row of DIAGNOSTIC_CODES) {
      const list = blocks.get(blockOf(row.code)) ?? [];
      list.push(numberOf(row.code));
      blocks.set(blockOf(row.code), list);
    }
    // The walk reads the allocated rows alone: every code a branch
    // reserved for merge coordination has landed with its row by now, so
    // an open block stays contiguous through its highest number.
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

  it("each open block's documented next code is its first free slot: W0019 for warnings, E0239 for the checker, E0324 for the boundary", () => {
    // The first free slot of a block IS its documented next code; the pin
    // holds that order against accidental renumbering, and holds the
    // registry's `next` markers honest against the allocations themselves.
    // The compiler's warning rows run through W0002 (the naming lint; the
    // deprecation lint that once held today's W0014 slot left with the bare
    // constructors it warned on, and the block renumbered), the checker's
    // struct-reference-cycle lint took W0003, the checker's
    // redundant-widening-cast lint took W0004, the checker's
    // unknown-build-time-override warning took W0005, the worker mark's
    // discarded-output warning took W0006, the checker's
    // unawaited-future warning took W0007, the qualified-builtin-constructor
    // style lint took W0008, the lint command's voice took W0010-W0012 (the
    // two documentation-coverage lints and the manual-index-loop lint), the
    // manual-unwrap-or style lint took W0013, the language server's lint
    // voice took W0014-W0017 (camelCase, discarded result, float equality,
    // reference cycles), its too-large-document skip took W0018 (the degrade
    // law's one diagnostic) and the project driver's module-shadowing
    // warning took W0009, so the warning
    // block's next family takes W0019; the checker block ran through
    // E0233 (the drop hook's impl law), E0234 (the trait impl membership
    // law), E0223 (the inline-enum placements family) and E0203 (the import
    // file spellings family — an import names a module, never a file), and
    // the #[export] attribute's placement law (E0302), the export-names
    // collision law (E0303) and the export closure's two families (E0304
    // the privacy law, E0305 the boundary law), the generic-declaration
    // family (E0228), closure inference (E0229), the Map/Set key-type law
    // (E0219), the type-less collection construction family (E0224 —
    // nothing defaults silently to i32) and the build-time constant
    // override family (E0211), the float literal fit family (E0209), the
    // associated-member
    // binding family (E0235), the impl-ownership and extension-method
    // families (E0236), the comptime evaluation law (E0212 — the compile-time
    // evaluation's refusals), E0204 the binary dependency link surfaces,
    // E0306 the [lib.instantiate] instantiation lists, E0307 the link
    // door boundary, E0213 the const-generic-argument family (the const
    // parameter's law), E0308 the real-time allocation law (the
    // #[real_time] transitive proof's refusal), E0309-E0311 the throws
    // extern's wrap families (the boundary catch law's double wrap, its
    // optional-dispatch and its unit-return refusals), E0312 the fn-value
    // position family (an fn value crosses OUT only as an extern's
    // parameter), E0313 the fn invoke set family (the callback's
    // signature carries the invoke set within the area bound), E0214 the
    // layout constants' shape family (sizeOf / alignOf / offsetOf asked
    // off the law — a type argument that is not a type name, an arity off
    // the law, an offsetOf whose field name is not a string literal),
    // E0314 the worker export's module law (a worker-marked export beside
    // a required extern), E0315
    // the extern class member law (one host door per declared shape),
    // E0316 the async marks' laws (the await and registration laws
    // the async surface spells), E0205 the import visibility law
    // (a cross-module use of a non-pub declaration), and E0218 the
    // unboxed twin write law (the lost field write through an
    // unboxed-element array's boxed twin), E0317 the trap entry's
    // surface (an entry taken as a first-class fn value — a dispatch
    // carries no call site, and the call site is the record's site word),
    // E0237 the impl block bounds (the bounded impl's candidate gate —
    // the refusal names the missing bound and the block), E0238 the
    // index overload surface (the further get/set overloads an
    // `impl Index` declares beside the trait's required pair, and the one
    // refusal that holds for every index form), and E0206 the ambiguous
    // imported trait family (a bare imported trait name two or more
    // imports declare) — so the next checker family takes E0239. The
    // boundary block took E0318-E0323 — the build feature
    // gates family (E0318), the panic hook's registration family (E0319),
    // the host surface's wasi-tier gate (E0320), the target-arm coverage
    // family (E0321 — a name whose every declaration is target-selected
    // keeps no arm under this build's target and no fallback), the handle
    // capability law (E0322 — an extern handle is a capability: no clone,
    // no export-side mark) and the shared region's build contract (E0323 —
    // a shared-region-bytes build without the threads tier) — the
    // capability gates closing the E03 boundary block, so the
    // boundary block's next family takes E0324.
    const documented = new Map(
      DIAGNOSTIC_BLOCKS.filter((b) => b.next !== undefined).map((b) => [b.prefix, b.next!]),
    );
    assert.ok(documented.has("E02"), "the checker block must name its next code");
    assert.ok(documented.has("W00"), "the warning block must name its next code");
    for (const [block, next] of documented) {
      const letter = block[0]!;
      const used = new Set(
        DIAGNOSTIC_CODES.filter((row) => row.code.startsWith(block)).map((row) =>
          numberOf(row.code),
        ),
      );
      let n = Math.max(Number(block.slice(1)) * 100, 1);
      while (used.has(n)) n++;
      assert.equal(
        next,
        codeOf(letter, n),
        `${block}: the documented next code must be the block's first free slot`,
      );
    }
    assert.equal(documented.get("W00"), "W0019");
    assert.equal(documented.get("E02"), "E0239");
    assert.equal(documented.get("E03"), "E0324");
  });

  it("the E02 block's families sit in the declared pipeline-ordered ranges, and the W00 block's voices run in order", () => {
    // The E02 block's declared allocation (the registry header and the
    // E02 block's `purpose` carry the same text): inside the block the
    // families sit in contiguous ranges that follow the compile pipeline —
    // the project driver's resolution families first (resolution answers
    // before bodies check), the checker's own logic orders the middle
    // ranges, and the checker's tail families close the block. This pin
    // holds the present allocation as data: a renumber that moves a family
    // out of its declared range, a range that grows a hole or an overlap,
    // or a new family whose placement an editor did not state here all
    // fail. A new family appends at the block's tail (E0238 today) and
    // joins a range only while the tail is that range's — extend that
    // range's window and family list in the same commit, consciously.
    const checker = "type checker";
    const boundaryVoice = "the module boundary (ABI) and capabilities";
    const E02_RANGES: Array<{
      first: string;
      voice: string;
      exactPhase: boolean;
      families: string[];
    }> = [
      {
        first: "E0200",
        voice: "project driver",
        exactPhase: false,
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
        voice: "project driver",
        exactPhase: false,
        families: ["ambiguous imported traits"],
      },
      {
        first: "E0207",
        voice: checker,
        exactPhase: true,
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
      { first: "E0215", voice: checker, exactPhase: true, families: ["deferred init", "match & patterns"] },
      {
        first: "E0217",
        voice: checker,
        exactPhase: true,
        families: ["the one mutability law (writes through a binding)", "the unboxed twin write law"],
      },
      {
        first: "E0219",
        voice: checker,
        exactPhase: true,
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
        first: "E0225",
        voice: checker,
        exactPhase: true,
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
        first: "E0231",
        voice: checker,
        exactPhase: true,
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
        first: "E0237",
        voice: checker,
        exactPhase: true,
        families: ["impl block bounds"],
      },
      {
        first: "E0238",
        voice: checker,
        exactPhase: true,
        families: ["the index overload surface"],
      },
    ];
    // The E03 block collects every family that states the compiled
    // module's contract with the host: the boundary surface first (checked
    // during checking, internal order preserved — E0317 the trap entry's
    // surface at the range's tail, the boundary-shaped refusal an
    // entry-shaped function's value form earns), then the capability gates
    // (a build without the capability cannot ship the contract).
    const E03_RANGES: Array<{ first: string; voice: string; exactPhase: boolean; families: string[] }> = [
      {
        first: "E0300",
        voice: boundaryVoice,
        exactPhase: true,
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
          "the trap entry's surface",
        ],
      },
      {
        first: "E0318",
        voice: checker,
        exactPhase: false,
        families: [
          "build feature gates",
          "the panic hook's registration surface",
          "the host surface's wasi-tier gate",
          "target arm coverage",
          "the handle capability law",
          "the shared region's build contract",
        ],
      },
    ];
    const byCode = new Map(DIAGNOSTIC_CODES.map((row) => [row.code, row]));
    const walkRanges = (
      ranges: Array<{ first: string; voice: string; exactPhase?: boolean; families: string[] }>,
    ): number => {
      let expected = numberOf(ranges[0]!.first);
      for (const range of ranges) {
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
          if (range.exactPhase) {
            assert.equal(
              row.phase,
              range.voice,
              `${code} sits in a range whose phase is pinned, so its phase must be '${range.voice}', got '${row.phase}'`,
            );
          } else if (range.voice === "project driver") {
            assert.ok(
              row.phase.includes(range.voice),
              `${code} sits in the ${range.voice}'s ranges, so its phase must carry that voice, got '${row.phase}'`,
            );
          } else {
            // The capability gates fire in the driver's and checker's
            // phases — either voice is honest, a boundary-block voice is not.
            assert.ok(
              row.phase.includes(checker) || row.phase.includes("project driver"),
              `${code} sits in the capability gates' range, so its phase must carry the checker's or the driver's voice, got '${row.phase}'`,
            );
          }
        }
        expected = first + range.families.length;
      }
      return expected;
    };
    let expected = walkRanges(E02_RANGES);
    // The ranges partition the checker block exactly: the walk lands one
    // past E0238, the block's highest allocation, so no declared range
    // overlaps another and no allocated code sits outside every range.
    assert.equal(expected, 239, "the declared ranges must partition E0200..E0238 exactly");
    // The tail law: the block's documented next code is the first slot
    // past the last range — a new family appends there and joins the
    // tail range only while that range still owns the tail.
    const e02Next = DIAGNOSTIC_BLOCKS.find((b) => b.prefix === "E02")?.next;
    assert.equal(e02Next, codeOf("E", expected), "the E02 block's next code follows its last range");

    expected = walkRanges(E03_RANGES);
    // The boundary block partitions E0300..E0323 exactly, and its next
    // code follows the capability gates' range.
    assert.equal(expected, 324, "the declared ranges must partition E0300..E0323 exactly");
    const e03Next = DIAGNOSTIC_BLOCKS.find((b) => b.prefix === "E03")?.next;
    assert.equal(e03Next, codeOf("E", expected), "the E03 block's next code follows its last range");

    // The warning block keeps the same shape, grouped by voice in pipeline
    // order: the checker's warning voice first, the driver's
    // module-shadowing lint at the checker-and-driver range's tail, then
    // the lint command's two voices, then the language server's lint rows
    // and its skip.
    const W00_VOICES: Array<[string, number]> = [
      [checker, 8], // W0001-W0008
      ["project driver", 1], // W0009
      ["documentation", 2], // W0010-W0011
      ["style lint", 2], // W0012-W0013
      ["language server", 5], // W0014-W0018
    ];
    let n = 1;
    for (const [voice, count] of W00_VOICES) {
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
    assert.equal(n, 19, "the declared voices must partition W0001..W0018 exactly");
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
