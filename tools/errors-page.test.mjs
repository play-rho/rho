import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderErrorsPage } from "./gen-errors-page.mjs";
import {
  DIAGNOSTIC_CODES,
  ERRORS_PAGE,
  errorsAnchor,
} from "../packages/compiler/dist/src/index.js";

/**
 * The errors page's freshness pin: `docs/errors.md` is generated from the
 * compiler's diagnostic registry (tools/gen-errors-page.mjs), and this test
 * re-renders the page from the live registry and holds the file to it
 * byte-for-byte. A registry edit without a regeneration fails here, as does
 * any hand edit to the page; the page renders every reproducer's compiled
 * output, so a registry change that breaks a reproducer also fails here via
 * the render's own compile (the compiler's census pins the same reproducers
 * from the package side).
 */

const PAGE = fileURLToPath(new URL("../docs/errors.md", import.meta.url));

describe("generated errors page", () => {
  it("docs/errors.md matches the registry's render exactly", () => {
    const onDisk = readFileSync(PAGE, "utf8");
    assert.equal(onDisk, renderErrorsPage(), `${ERRORS_PAGE} is stale — regenerate: node tools/gen-errors-page.mjs`);
  });

  it("the page carries one anchor per allocated code", () => {
    const page = renderErrorsPage();
    for (const row of DIAGNOSTIC_CODES) {
      assert.ok(
        page.includes(`<a id="${row.code}"></a>`),
        `the page must anchor ${row.code} (${errorsAnchor(row.code)})`,
      );
      assert.ok(page.includes(`### ${row.code} — ${row.name}`), `the page must head ${row.code}`);
      assert.ok(page.includes(row.cause), `${row.code}'s cause must be on the page`);
      assert.ok(page.includes(row.fix), `${row.code}'s fix must be on the page`);
    }
  });

  it("every non-internal code's reproducer output is on the page with its code named", () => {
    const page = renderErrorsPage();
    for (const row of DIAGNOSTIC_CODES) {
      if (row.repro === undefined) {
        const reason = row.phase === "language server"
          ? "rides the language server's lint voice"
          : "no rho program can raise it";
        assert.ok(
          page.includes(reason),
          `${row.code} must say why it carries no reproducer`,
        );
        continue;
      }
      const compiled = page.slice(page.indexOf(`### ${row.code} — ${row.name}`));
      assert.match(
        compiled,
        new RegExp(`\\[(${row.code})\\]`),
        `${row.code}'s compiled reproducer output must carry the code on the page`,
      );
    }
  });
});
