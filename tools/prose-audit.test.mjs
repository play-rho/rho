/**
 * The prose audit's own test: the user-documentation register holds over
 * the pages it covers today — no banned internal vocabulary, no item
 * numbers, no commit-like hashes, no stale `main -> i32` scaffold
 * snippets — and it is not a no-op: every check catches a seeded
 * violation, the context allowlists keep the ordinary domain senses
 * legal, and the pending list stays honest.
 *
 * The wired check is the audit's full contract minus one list:
 *
 *     auditUserProse({ skipFiles: PENDING_CURES })
 *
 * `PENDING_CURES` (exported by the tool, documented there) names the
 * contract's pages a parallel documentation pass still has to cure or
 * create. Emptying that one array flips this test to the full scope —
 * no other change. The test enforces the list's hygiene so the flip
 * stays mechanical: every pending entry must still be flagged by the
 * full run (or the file still absent), so a page cured in some other
 * change fails here until it leaves the list.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  auditUserProse,
  auditSourceComments,
  probeLine,
  probeRhoFence,
  probeCommentBlock,
  PENDING_CURES,
  fullScopePaths,
} from "./prose-audit.mjs";

describe("prose audit: the user documentation register holds", () => {
  it("reports no findings over the wired scope", () => {
    const findings = auditUserProse({ skipFiles: PENDING_CURES });
    assert.deepEqual(
      findings,
      [],
      `the prose audit found ${findings.length} finding(s):\n` +
        findings.map((f) => `  ${f.file}:${f.line} [${f.rule}/${f.word}] ${f.text}`).join("\n"),
    );
  });

  it("the wired scope exists (a missing file is a finding, never a silent skip)", () => {
    // Implicit in the walk above (the "missing" rule would fail it);
    // stated so the scope cannot quietly empty out.
    assert.equal(auditUserProse({ skipFiles: PENDING_CURES }).filter((f) => f.rule === "missing").length, 0);
  });

  it("every pending entry is a path the contract names", () => {
    const scope = new Set(fullScopePaths());
    const strays = PENDING_CURES.filter((path) => !scope.has(path));
    assert.deepEqual(
      strays,
      [],
      `pending entries the audit's contract does not name (drop them or fix the scope): ${strays.join(", ")}`,
    );
  });

  it("every pending entry still earns its place (flagged by the full run, or still absent)", () => {
    const full = auditUserProse();
    const flagged = new Set(full.map((f) => f.file));
    const cured = PENDING_CURES.filter((path) => !flagged.has(path));
    assert.deepEqual(
      cured,
      [],
      `pending entries the full audit no longer flags — the page was cured; remove it from ` +
        `PENDING_CURES in the same change: ${cured.join(", ")}`,
    );
  });
});

describe("prose audit: every check catches its violation", () => {
  it("the seeded violations are flagged", () => {
    const cases = [
      ["the compile phase owns this", "stage"],
      ["merged in wave 3", "stage"],
      ["the work ran on a lane", "stage"],
      ["the byte law is spelled out", "metaphor"],
      ["the one door into raw intrinsics", "metaphor"],
      ["the refusal names the cure", "metaphor"],
      ["the snapshot is pinned by the test", "metaphor"],
      ["the state landed last sprint", "metaphor"],
      ["item 146 rewrote the docs", "history"],
      // The 80-column wrap splits the reference across two prose lines;
      // the whole-text scan catches it.
      ["read the plan behind item\n132 before shipping", "history"],
      ["fixed in 1a2b3c4d5e6f7 last week", "hash"],
    ];
    for (const [text, rule] of cases) {
      assert.ok(
        probeLine(text).some((f) => f.rule === rule),
        `expected ${rule} for ${JSON.stringify(text)}, got ${JSON.stringify(probeLine(text))}`,
      );
    }
  });

  it("the context allowlists keep the ordinary senses legal", () => {
    const legal = [
      "the audio phase offset shifts the oscillator",
      "a diagnostic code's registry entry names the phase and family",
      "a wave file (.wav) stores PCM samples",
      "the SIMD lane adds four numbers at once",
      "the SIMD lanes add four numbers at once",
      "one byte four lanes: the RGBA8 buffer goes in, the filter is pure",
      "a mathematical law of nature",
      "the pinned dependency version resolves exactly",
      "the landing page loads fast",
      "the wasmtime host drives the api face with the WAVE syntax",
    ];
    for (const text of legal) {
      assert.deepEqual(
        probeLine(text).filter((f) => f.rule === "metaphor" || f.rule === "stage"),
        [],
        `expected no metaphor/stage finding for ${JSON.stringify(text)}, got ${JSON.stringify(probeLine(text))}`,
      );
    }
  });

  it("the stale-main check flags the retired scaffold shape and accepts real status mains", () => {
    const stale = ['fn main() -> i32 {', '  println("hi");', '  0', '}'].join("\n");
    assert.ok(
      probeRhoFence(stale).some((f) => f.rule === "stale-main"),
      "the bare trailing 0 must be flagged",
    );
    const oneLineStale = 'fn main() -> i32 { println("hi"); 0 }';
    assert.ok(
      probeRhoFence(oneLineStale).some((f) => f.rule === "stale-main"),
      "the one-line trailing 0 must be flagged",
    );
    const status = ['fn main() -> i32 {', '  if bad {', '    return 1;', '  }', '  println("ok");', '  0', '}'].join("\n");
    assert.deepEqual(probeRhoFence(status), [], "a checked-return main is the test's verdict, not a stale scaffold");
    const value = ['fn main() -> i32 {', '  println("hi");', '  2 * 21', '}'].join("\n");
    assert.deepEqual(probeRhoFence(value), [], "a value-returning main is a real status main");
  });
});

describe("prose audit: the source-comment register holds", () => {
  it("reports no findings over the five source trees", () => {
    const findings = auditSourceComments();
    assert.deepEqual(
      findings,
      [],
      `the source-comment register found ${findings.length} finding(s):\n` +
        findings.map((f) => `  ${f.file}:${f.line} [${f.rule}] ${f.text}`).join("\n"),
    );
  });

  it("every comment rule catches its chronicle shape", () => {
    const doc = [
      "/// SINCE 1.2 the surface carries X.",
      "/// The suite pins every answer.",
      "/// The driver pins the two routes within 1e-9.",
      "/// Leak-free (the test drivers end at zero live objects).",
    ].join("\n");
    const rules = probeCommentBlock(doc, true).map((f) => f.rule);
    assert.ok(rules.includes("version-since"), `version-since missing from ${JSON.stringify(rules)}`);
    assert.equal(rules.filter((r) => r === "doc-test-narration").length, 3, `doc-test-narration undercounted: ${JSON.stringify(rules)}`);

    const plain = [
      "// The old gate consulted mere presence.",
      "// The walk the scan used to re-derive it.",
      "// The historical behavior of the scanner.",
      "// MEASURED (2026-12-13, Node 24.1.0): 5-14 ms per call.",
      "// Measured on the reference machine.",
      "// observed 2026-12-22 bands set the bar.",
    ].join("\n");
    const plainRules = probeCommentBlock(plain, false).map((f) => f.rule);
    assert.ok(plainRules.includes("old-thing"), `old-thing missing: ${JSON.stringify(plainRules)}`);
    assert.ok(plainRules.includes("used-to"), `used-to missing: ${JSON.stringify(plainRules)}`);
    assert.ok(plainRules.includes("historical"), `historical missing: ${JSON.stringify(plainRules)}`);
    assert.equal(plainRules.filter((r) => r === "measurement").length, 3, `measurement undercounted: ${JSON.stringify(plainRules)}`);
  });

  it("the context allowlists keep the ordinary technical senses legal", () => {
    const plain = [
      "// A slot is used to hold the flag.",
      "// Move one count from used to tombstones.",
      "// The frame size is measured from the emitted bytes.",
      "// Measured per function from its bytes, the prologue charges it.",
      "// the old buffer goes back to its free list; the rmw op answers the old value.",
      "// A map's member order is the table's history.",
      "// LAW (pinned by std/tests/hash_api.rho): the digests are exact.",
      "// since the receiver is a value struct, its words never alias.",
    ].join("\n");
    assert.deepEqual(
      probeCommentBlock(plain, false),
      [],
      `the ordinary senses must not fire: ${JSON.stringify(probeCommentBlock(plain, false))}`,
    );

    const doc = [
      "/// One line over std/hex's fixed-width spelling.",
      "/// The two spellings agree on every value; `has` answers what `test` answers.",
    ].join("\n");
    assert.deepEqual(probeCommentBlock(doc, true), [], "a contract doc must not fire");
  });

  it("the doc-test-narration rule reads /// runs only", () => {
    const plain = [
      "// The receiver rewrite landed with its tests pinning the window law,",
      "// and the suite pins nothing here — this is a plain comment.",
    ].join("\n");
    assert.deepEqual(
      probeCommentBlock(plain, false).filter((f) => f.rule === "doc-test-narration"),
      [],
      "the doc-only rule must not fire on a plain comment run",
    );
  });
});
