/**
 * The security-policy gate: SECURITY.md exists beside the CHANGELOG and
 * carries the four things the policy states — the private reporting
 * channel (the repository's own, never a public issue), the supported-
 * versions statement (the 0.1.0 line: fixes land on the line), the
 * response window and the coordinated-disclosure law — and the release
 * checklist (docs/release-gates.md) names the file.
 *
 * Deliberately a content check, not a render check: the policy is a
 * human document, and this gate fails only when a stated fact disappears
 * (the channel, the 0.1.0-line support, the windows, the disclosure
 * law, the checklist row) — rewording stays free. The pre-publication
 * spelling ("rho is pre-0.1.0") is retired with the release and pinned
 * dead: its return reds this gate.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const POLICY = join(ROOT, "SECURITY.md");
const CHECKLIST = join(ROOT, "docs", "release-gates.md");

describe("security policy: the gate", () => {
  const text = readFileSync(POLICY, "utf8");

  it("SECURITY.md exists beside the CHANGELOG and names the repository's private channel", () => {
    // The channel is the repository's own GitHub security flow — the one
    // contact shape the repository's docs already carry (package.json's
    // bugs field) — and the doc must refuse public reporting outright.
    assert.match(text, /github\.com\/play-rho\/rho\/security\//, "the private reporting URL");
    assert.match(text, /Never open a public issue/, "the no-public-reporting law");
  });

  it("states the supported-versions law: the 0.1.0 line, fixes on the line", () => {
    // Fail-closed: the 0.1.0 line is the published, supported line — the
    // pre-publication spelling must never return.
    assert.doesNotMatch(text, /pre-0\.1\.0/, "the retired pre-publication spelling must not return");
    assert.match(text, /`0\.1\.0`/, "the published release line");
    assert.match(text, /security fixes land on the `0\.1\.0` line/, "the supported window");
    assert.match(text, /`master`/, "master as the line every fix lands on before it ships");
  });

  it("states the response window", () => {
    assert.match(text, /acknowledgment within \d+ business day/, "the acknowledgment window");
    assert.match(text, /within \d+ days/, "the verdict window");
  });

  it("states the coordinated-disclosure law", () => {
    assert.match(text, /Coordinated/, "the disclosure law's name");
    assert.match(text, /stay private until a fix/, "the publication condition");
    assert.match(text, /spec\/internals\/security-review\.md/, "the review document the law updates");
  });

  it("the release checklist names SECURITY.md", () => {
    const gates = readFileSync(CHECKLIST, "utf8");
    assert.match(
      gates,
      /\| `security-policy` \| gate \| `node --test tools\/security-policy\.test\.mjs` \|[^|]*`SECURITY\.md`/,
      "the gate-table row naming SECURITY.md",
    );
  });
});
