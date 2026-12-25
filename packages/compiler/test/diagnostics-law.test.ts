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

/** A code's block: the letter plus the hundreds digit (`E0202` -> `E02`). */
function blockOf(code: string): string {
  return code.slice(0, 3);
}

/** The code's numeric part (`E0202` -> 202). */
function numberOf(code: string): number {
  return Number(code.slice(1));
}

/** The code for a block letter plus a number (`E`, 202 -> `E0202`). */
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
    // the walk admits no gap at all: the data-layout trio (E0215 fixed-array
    // indexing, E0216 slice laws), the mut-self lane and every family since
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

  it("each open block's documented next code is its first free slot: W0217 for warnings, E0256 for the checker", () => {
    // The first free slot of a block IS its documented next code; the pin
    // holds that order against accidental renumbering, and holds the
    // registry's `next` markers honest against the allocations themselves.
    // The compiler's warning rows run through W0201 (the naming lint; the
    // deprecation lint that held W0202 left with the bare constructors it
    // warned on, and the block renumbered), the language server's lint
    // voice continued the block append-only
    // through W0205 (camelCase, discarded result, float equality, reference
    // cycles), the checker's struct-reference-cycle lint took W0206, and
    // the lint command's voice took W0207-W0209 (the two documentation-
    // coverage lints and the manual-index-loop lint), and the project
    // driver's module-shadowing warning took W0210, and the checker's
    // redundant-widening-cast lint took W0211, and the manual-unwrap-or
    // style lint took W0212, and the checker's unknown-build-time-override
    // warning took W0213, the language server's too-large-document skip
    // took W0214 (the degrade law's one diagnostic), the worker mark's
    // discarded-output warning took W0215, the checker's
    // unawaited-future warning took W0216, and the checker's
    // qualified-builtin-constructor style lint took W0217, so the warning
    // block's next family takes W0218; the checker block ran through
    // E0221 (the drop hook's impl law), E0222 (the trait impl membership
    // law), E0223 (the inline-enum placements family) and E0224 (the import
    // file spellings family — an import names a module, never a file), and
    // the #[export] attribute's placement law (E0225), the export-names
    // collision law (E0226) and the export closure's two families (E0227
    // the privacy law, E0228 the boundary law), the generic-declaration
    // family (E0229), closure inference (E0230), the Map/Set key-type law
    // (E0231), the type-less collection construction family (E0232 —
    // nothing defaults silently to i32) and the build-time constant
    // override family (E0233), the float literal fit family (E0234), the
    // panic hook's registration family (E0235), the associated-member
    // binding family (E0236), the impl-ownership and extension-method
    // families (E0237), the host surface's wasi-tier gate (E0238) and the
    // target-arm coverage family (E0239 — a name whose every declaration is
    // target-selected keeps no arm under this build's target and no
    // fallback), the comptime evaluation law (E0240 — the compile-time
    // evaluation's refusals), E0241 the binary dependency link surfaces,
    // E0242 the [lib.instantiate] instantiation lists, E0243 the link
    // door boundary, E0244 the const-generic-argument family (the const
    // parameter's law), E0245 the real-time allocation law (the
    // #[real_time] transitive proof's refusal), E0246-E0248 the throws
    // extern's wrap families (the boundary catch law's double wrap, its
    // optional-dispatch and its unit-return refusals), E0249 the fn-value
    // position family (an fn value crosses OUT only as an extern's
    // parameter), E0250 the fn invoke set family (the callback's
    // signature carries the invoke set within the area bound), E0251 the
    // layout constants' shape family (sizeOf / alignOf / offsetOf asked
    // off the law — a type argument that is not a type name, an arity off
    // the law, an offsetOf whose field name is not a string literal),
    // E0252 the worker export's module law (a worker-marked export beside
    // a required extern), E0253 the handle capability law (an extern
    // handle is a capability: no clone, no export-side mark) and E0254
    // the extern class member law (one host door per declared shape),
    // and E0255 the async marks' laws (the await and registration laws
    // the async surface spells), E0256 the shared region's build contract
    // (a shared-region-bytes build without the threads tier) — so the next
    // family takes E0257 —
    // and the reserved E03xx/E04xx blocks
    // take none until a design opens them.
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
    assert.equal(documented.get("E02"), "E0257");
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
