import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIAGNOSTIC_CODES } from "../src/diagnostics.js";

/**
 * The fix-text law: the registry's `fix` field — the pointed repair
 * `rho --explain` prints and docs/errors.md renders — held to its own
 * contract, for EVERY row. The drift census (diagnostics-codes.test.ts)
 * pins each row's presence and reproducer, and pins the `example` message
 * against the text the compiler actually fires; until this suite no pin
 * held the `fix` texts themselves, so a stale spelling could sit in the
 * printed repair forever (W0017 did: it recommended the `weak_new`/
 * `weak_upgrade` raw primitives that resolve only inside `core/raw`,
 * where the warning fires `Weak.new(...)` / `.upgrade()`).
 *
 * The laws, stated as rules (the survey behind them ran every row):
 * - Every row repairs. No genre is exempt: the two internal rows (E9000,
 *   E9001) repair by naming the maintainer report — a compiler bug has no
 *   source fix — and the language server's rows (W0014-W0018) repair in
 *   the editor's voice. There is no row whose severity or genre lawfully
 *   omits the fix; a row that tries fails here.
 * - Every fix opens in the imperative — the actionable voice the field's
 *   own law promises ("How to repair a program the code refused"). No
 *   article-led opener ("The fix is to..."), no second-person preamble
 *   ("You should..."), no hedge ("consider", "maybe"), no bare pointer
 *   ("see docs/..."). A fix that opens with anything but the instruction
 *   fails here.
 * - Every fix spells the user surface — never a spelling the language
 *   retired, and never the raw vocabulary. Three retirements are pinned:
 *   the `::` path separator (E0010's family is the retirement notice
 *   itself, and its fix spells the dot), the `.rho` import extension
 *   (only E0203's row names it, inside its explicit not-form anti-
 *   example), and the snake_case runtime primitives (spec/style.md's
 *   naming law: they resolve only inside `core/raw`, so a user-facing fix
 *   names the constructor sugar or the camelCase method — the one
 *   sanctioned snake_case in a fix is the `#[real_time]` attribute mark,
 *   which is attribute vocabulary, not a call name).
 * - A fix that names a repo file names one the tree still carries. The
 *   fix texts are rendered on the errors page a `rho check` note links
 *   to; a moved tool or doc leaves the printed repair pointing nowhere,
 *   and this pin catches the move.
 */

const HERE = fileURLToPath(new URL(".", import.meta.url));
// dist/test/ → dist → the compiler package → packages → the repo root
const REPO_ROOT = join(HERE, "..", "..", "..", "..");

/**
 * Openers the imperative voice refuses: articles, second-person
 * preambles, hedges, and pointer verbs. A fix may USE these words later —
 * the law holds only the opening word, where the reader decides whether
 * the text tells them what to do.
 */
const NOT_ACTIONABLE_OPENERS = new Set([
  "a",
  "an",
  "the",
  "you",
  "your",
  "it",
  "this",
  "that",
  "there",
  "consider",
  "maybe",
  "perhaps",
  "probably",
  "likely",
  "possibly",
  "try",
  "see",
  "consult",
  "refer",
  "note",
]);

/** The first word of a fix text, lowercased to its letters. */
function opener(text: string): string {
  return text.trim().split(/\s+/)[0]!.toLowerCase().replace(/[^a-z]/g, "");
}

describe("diagnostics fix-text law", () => {
  it("every row repairs: the fix is present and non-empty, in every genre — internal rows and server rows included", () => {
    // The survey's law: no row lawfully omits the fix. The census holds
    // `fix.length > 0` too (the well-formedness pin); this walk re-states
    // it as the genre rule this suite exists for — the internal rows
    // (whose repair is the maintainer report) and the server rows (whose
    // repair lives in the editor) carry a real fix exactly like every
    // compile-facing row, so an editor who drops the field for "nothing a
    // user can do" fails here in both directions.
    for (const row of DIAGNOSTIC_CODES) {
      assert.equal(
        typeof row.fix,
        "string",
        `${row.code}: the fix field must be a string`,
      );
      assert.ok(row.fix.trim().length > 0, `${row.code} needs a fix`);
    }
    // The two no-source-repair genres exist and are exactly the ones the
    // census already pins (internal = E9000/E9001; server = the warning
    // block's lint tail), so this suite's "every genre repairs" walks the
    // same rows with the same exemptions — none.
    const internal = DIAGNOSTIC_CODES.filter((row) => row.internal === true);
    assert.deepEqual(
      internal.map((row) => row.code),
      ["E9000", "E9001"],
      "the internal rows are exactly the two emit tripwires",
    );
    for (const row of internal) {
      assert.ok(
        row.fix.includes("report it to the compiler's maintainers") &&
          row.fix.includes("a user workaround does not exist"),
        `${row.code}'s fix repairs by the maintainer report — a compiler bug has no source fix`,
      );
    }
    const server = DIAGNOSTIC_CODES.filter((row) => row.phase === "language server");
    assert.ok(server.length > 0, "the server's lint rows are present");
    for (const row of server) {
      assert.ok(row.fix.trim().length > 0, `${row.code} needs a fix`);
    }
  });

  it("every fix opens in the imperative — the actionable voice, no article, hedge, preamble or pointer", () => {
    for (const row of DIAGNOSTIC_CODES) {
      const first = opener(row.fix);
      assert.match(
        first,
        /^[a-z]+$/,
        `${row.code}'s fix must open with a lowercase imperative word, got ${JSON.stringify(row.fix.split(/\s+/)[0])}`,
      );
      assert.ok(
        !NOT_ACTIONABLE_OPENERS.has(first),
        `${row.code}'s fix must open with the instruction, not a ${JSON.stringify(first)} preamble — the field's law is "How to repair a program the code refused"`,
      );
    }
  });

  it("no fix names a spelling the language retired: the `::` separator is nowhere, and the dot is E0010's own answer", () => {
    for (const row of DIAGNOSTIC_CODES) {
      assert.ok(
        !row.fix.includes("::"),
        `${row.code}'s fix names the retired '::' path separator — rho's one separator is '.', and only E0010's row may state that retirement`,
      );
    }
    const e0010 = DIAGNOSTIC_CODES.find((row) => row.code === "E0010")!;
    assert.ok(
      e0010.fix.includes("dot"),
      "E0010 is the double-colon family: its fix must name the dot spelling the retirement points to",
    );
  });

  it("no fix recommends the `.rho` import spelling — only E0203 names it, inside its not-form anti-example", () => {
    for (const row of DIAGNOSTIC_CODES) {
      if (row.code === "E0203") continue;
      assert.ok(
        !row.fix.includes(".rho"),
        `${row.code}'s fix names the '.rho' import spelling the module law retired — an import names a module, never a file`,
      );
    }
    const e0203 = DIAGNOSTIC_CODES.find((row) => row.code === "E0203")!;
    // The retirement notice itself may name the file spelling exactly
    // once: in the anti-example clause that shows what to stop writing.
    assert.ok(
      e0203.fix.includes("not `import 'json.rho';`"),
      "E0203's fix names the retired spelling only as its not-form anti-example",
    );
  });

  it("no fix spells the snake_case raw vocabulary — spec/style.md's naming law: a fix names the user surface", () => {
    // The snake_case functions (`weak_new`, `array_push`, their kin)
    // resolve only inside the compiler's reserved `core/raw` module, so a
    // fix served to a user that spells one recommends a call their site
    // refuses — W0017 did exactly that, recommending `weak_new(a)` where
    // the warning itself fires `Weak.new(a)`. The attribute marks
    // (`#[real_time]`) are the one sanctioned snake_case: attribute
    // vocabulary, not a call name.
    const RAW_NAME = /\b[a-z]+(?:_[a-z0-9]+)+\b/g;
    for (const row of DIAGNOSTIC_CODES) {
      const withoutMarks = row.fix.replace(/#\[[^\]]*\]/g, "");
      const hits = withoutMarks.match(RAW_NAME) ?? [];
      assert.deepEqual(
        hits,
        [],
        `${row.code}'s fix spells the raw vocabulary (${[...new Set(hits)].join(", ")}) — snake_case resolves only inside core/raw, so the fix must name the user surface (the constructor sugar, the camelCase method)`,
      );
    }
  });

  it("a fix that names a repo file names one the tree still carries", () => {
    // The printed repair must not point at a moved path. Path-like tokens
    // in fix texts are repo-rooted file references (W0011's
    // tools/doc-examples.test.mjs, the tested-examples law the fix
    // invokes); each must resolve from the repository root.
    const PATH_TOKEN = /(?:[\w@.-]+\/)+[\w.-]+\.(?:mjs|ts|md|rho|json)/g;
    const named: string[] = [];
    for (const row of DIAGNOSTIC_CODES) {
      for (const token of row.fix.match(PATH_TOKEN) ?? []) {
        named.push(token);
        assert.ok(
          existsSync(join(REPO_ROOT, token)),
          `${row.code}'s fix names '${token}', which the tree no longer carries — update the fix text with the path`,
        );
      }
    }
    assert.ok(
      named.includes("tools/doc-examples.test.mjs"),
      "the survey's known file-naming fix (W0011's tested-examples law) stays pinned",
    );
  });
});
