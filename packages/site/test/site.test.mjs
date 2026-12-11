import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { listExamples } from "../../../tools/examples.mjs";
import { findBrowser, launchBrowser } from "./browser.mjs";
import { startStaticServer } from "../serve.mjs";

const SITE = fileURLToPath(new URL("../", import.meta.url));
const DIST = join(SITE, "dist");
const EXAMPLES = join(SITE, "..", "..", "examples");

const playgroundExamples = listExamples(EXAMPLES);
const examples = new Map(
  [...playgroundExamples, ...listExamples(join(EXAMPLES, "bench"))].map((example) => [
    example.file,
    example,
  ]),
);

/** The text of a highlighted code block, with its tags and entities removed. */
function plainCode(html) {
  return html
    .replace(/<\/?span[^>]*>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

describe("built website", () => {
  it("has both pages and only references that resolve, all of them relative", () => {
    assert.ok(existsSync(join(DIST, ".nojekyll")), "GitHub Pages must not run Jekyll over the site");
    for (const page of ["index.html", "playground/index.html"]) {
      const html = readFileSync(join(DIST, page), "utf8");
      const references = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
      assert.ok(references.length > 0, `${page} references nothing`);
      for (const url of references) {
        if (url.startsWith("data:") || url.startsWith("#") || /^https?:\/\//i.test(url)) continue;
        assert.ok(
          !url.startsWith("/") && !/^[a-z][a-z0-9+.-]*:/i.test(url),
          `${page}: '${url}' must be relative so the site works under any path`,
        );
        assert.ok(existsSync(join(DIST, page, "..", url.split(/[?#]/)[0])), `${page}: '${url}' is missing`);
      }
    }
  });

  it("shows the example programs verbatim, and only programs that exist", () => {
    const html = readFileSync(join(DIST, "index.html"), "utf8");
    const cards = [...html.matchAll(/data-example="([^"]+)">[\s\S]*?<pre class="code"><code>([\s\S]*?)<\/code><\/pre>/g)];
    assert.equal(cards.length, 5, "the hero card and the four tour stops");
    for (const [, file, code] of cards) {
      assert.ok(examples.has(file), `the page shows '${file}', which is not in examples/`);
      assert.equal(plainCode(code), examples.get(file).program);
    }
    for (const [, file] of html.matchAll(/\bdata-benchmark="([^"]+)"/g)) {
      assert.ok(examples.has(file), `the benchmark table lists '${file}', which is not in examples/bench/`);
    }
  });

  it("ships the compiler once, as its own lazily loaded script", async () => {
    const compiler = await import(pathToFileURL(join(DIST, "assets", "compiler.js")).href);
    assert.equal(typeof compiler.compile, "function");
    assert.equal(compiler.compile("fn main() -> i32 {\n  1 + 1\n}\n").ok, true);
    const { VERSION } = await import("@play-rho/compiler");
    assert.equal(compiler.VERSION, VERSION);

    // Page scripts must not carry the compiler: the landing page stays small
    // until the visitor runs something. The showcased programs ride along as
    // data (the tour cards' sources and the playground dropdown), so these
    // budgets track the example set, not the compiler.
    const gzipKb = (file) => gzipSync(readFileSync(join(DIST, "assets", file))).length / 1024;
    assert.ok(gzipKb("landing.js") < 10, "landing.js grew past its budget");
    // 28: the playground carries the language services shared with the LSP
    // (the pure analysis of @play-rho/lsp/analysis, compiler-free by design)
    // plus the completion popup — with receiver-type method completions —
    // hover tooltip, squiggle overlays, the caret's occurrence highlight,
    // the F2 rename box and the format flow, and the showcased programs as
    // data. The landing page and the worker must not inherit any of it.
    assert.ok(gzipKb("playground.js") < 28, "playground.js grew past its budget");
    assert.ok(gzipKb("run-worker.js") < 2, "run-worker.js grew past its budget");
    // 81: the compiler carries the union of the width-monomorphized
    // collection runtime (word/wide slot variants, plus the rho_map_pairs
    // snapshot variants for `for (k, v) in m`) and the speed runtime
    // (n-ary concat with scalar fast-path pieces, immortal literals,
    // word-at-a-time hash), the demand-driven runtime-inclusion machinery
    // (body scanner + inclusion graph) — which more than pays for itself by
    // halving the emitted modules — the dyn Trait object machinery (parse/
    // check of `dyn` types, vtable emission and dispatch thunks) and the
    // tuple/operator-trait machinery (76 -> 81: dyn Trait, then tuples,
    // operator traits and for-over-Map landed in the compiler).
    assert.ok(gzipKb("compiler.js") < 81, "compiler.js grew past its budget");
  });
});

describe("website in a real browser", () => {
  const executable = findBrowser();
  const skip = executable === undefined ? "no Chrome or Chromium found (set RHO_BROWSER)" : false;
  let browser;
  let server;

  before(async () => {
    if (executable === undefined) return;
    browser = await launchBrowser(executable);
    server = await startStaticServer(DIST);
  });

  after(async () => {
    await browser?.close();
    await server?.close();
  });

  const expected = (file) => examples.get(file).expect;

  it("landing page: every code card and benchmark runs and returns the documented value", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/?selftest=1` });
    try {
      const report = await page.selftest();
      assert.equal(report.cards.length, 5);
      for (const card of report.cards) {
        assert.equal(card.state, "done", `${card.file}: ${card.output}`);
        assert.ok(
          card.output.startsWith(`main() → ${expected(card.file)}`),
          `${card.file}: ${card.output}`,
        );
      }
      assert.equal(report.benchmarks.length, 3);
      for (const row of report.benchmarks) {
        assert.equal(row.value, expected(row.file), `${row.file} returned '${row.value}'`);
        assert.equal(row.alive, "0", `${row.file} left heap objects behind`);
        assert.match(row.compile, /^\d+\.\d\d ms$/);
        assert.match(row.bytes, /^\d+(\.\d+)? (KB|B)$/);
        assert.match(row.run, /^\d+\.\d\d ms$/);
      }
      assert.match(report.note, /Measured just now/);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: examples run; type errors, traps and endless loops are reported", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/?selftest=1` });
    try {
      const report = await page.selftest();
      assert.equal(report.examples.length, playgroundExamples.length, "every playground example is run");
      for (const run of report.examples) {
        // An example with a `// expect-print:` header prints before it returns.
        const printed = examples.get(run.file).expectPrint;
        const wanted = printed
          ? `${printed.join("\n")}\nmain() → ${expected(run.file)}`
          : `main() → ${expected(run.file)}`;
        assert.ok(run.output.startsWith(wanted), `${run.file}: ${run.output}`);
        assert.match(run.diagnostics, /No diagnostics/);
      }
      assert.match(report.typed.output, /does not compile/);
      assert.match(report.typed.diagnostics, /2:\d+\s*error:.*expected 'i32', found 'string'/);
      assert.match(report.trap.output, /Runtime error: divide by zero/);
      // The editor's language services: the error is underlined, Ctrl+Space
      // opens the completion popup at the caret, Escape closes it, and hover
      // answers with the signature of the symbol under the position.
      assert.ok(report.language.squiggles >= 1, `expected squiggle underlines, got ${report.language.squiggles}`);
      assert.equal(report.language.completion.open, true, "Ctrl+Space must open the completion popup");
      assert.ok(report.language.completion.count > 0, "the popup must list completions");
      assert.equal(report.language.closedAfterEscape, true, "Escape must close the popup");
      assert.match(report.language.hover, /fn main\(\) -> i32/);
      assert.equal(report.language.localInScope, true, "the local of the position must be completed");
      assert.match(report.timeout.output, /Stopped: the program did not finish/);
      assert.equal(report.highlighted, true, "the colored copy behind the editor must match the text");
      assert.equal(report.shared, true, "the share link must carry the program in the editor");
      assert.match(report.status, /compiler ready/);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: what a program prints reaches the page", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      await page.type(
        "#editor-input",
        'fn main() -> i32 {\n  println("hello from rho");\n  println(3.5);\n  0\n}\n',
      );
      await page.click("#run");
      await page.waitFor("document.querySelector('#output .printed') !== null");
      assert.match(
        await page.evaluate("document.querySelector('#output .printed').textContent"),
        /hello from rho\n3\.5\n/,
      );
      assert.match(
        await page.evaluate("document.querySelector('#output .value').textContent"),
        /main\(\) → 0/,
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: the program input (stdin) textarea reaches read_line()", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      await page.type(
        "#editor-input",
        'fn main() -> i32 {\n  let line = read_line();\n  print(line);\n  print("\\n");\n  str_len(line)\n}\n',
      );
      await page.type("#stdin", "typed input\nand a second line\n");
      await page.click("#run");
      await page.waitFor("document.querySelector('#output .printed') !== null");
      // The first call serves the textarea's first line; the rest stays unread.
      assert.match(
        await page.evaluate("document.querySelector('#output .printed').textContent"),
        /typed input\n/,
      );
      assert.match(
        await page.evaluate("document.querySelector('#output .value').textContent"),
        /main\(\) → 11/,
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: typing shows diagnostics, a diagnostic selects its source, a share link restores the program", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      const source = 'fn main() -> i32 {\n  let x: i32 = "text";\n  x\n}\n';
      await page.type("#editor-input", source);
      await page.waitFor("document.querySelectorAll('#diagnostics button').length === 1");
      assert.match(
        await page.evaluate("document.querySelector('#diagnostics button').textContent"),
        /2:\d+\s*error:.*expected 'i32', found 'string'/,
      );
      await page.click("#diagnostics button");
      assert.deepEqual(
        await page.evaluate(
          "(() => { const field = document.querySelector('#editor-input'); return [field.selectionStart, field.selectionEnd]; })()",
        ),
        [34, 40],
        "selecting the diagnostic should select the offending literal",
      );
      assert.equal(
        await page.evaluate("document.querySelector('#file-name').textContent"),
        "edited program",
      );

      const link = await page.evaluate("document.querySelector('#share-link').value");
      assert.match(link, /#c=[A-Za-z0-9_-]+$/);

      const restored = await browser.open({ url: link });
      try {
        await restored.waitFor("document.querySelector('#output').textContent.includes('does not compile')");
        assert.equal(
          await restored.evaluate("document.querySelector('#editor-input').value"),
          source,
        );
        assert.match(
          await restored.evaluate("document.querySelector('#output').textContent"),
          /does not compile/,
        );
      } finally {
        await restored.close();
      }
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: the outline lists the program's declarations, follows clicks and highlights the caret's symbol", { skip }, async () => {
    // Every declaration kind the outline knows: a struct with fields, a trait
    // with a signature, a trait impl and an inherent-looking sibling, and main.
    const program = [
      "struct Point {",
      "  x: i32,",
      "  y: i32,",
      "}",
      "",
      "trait Draw {",
      "  fn area(self) -> i32;",
      "}",
      "",
      "impl Draw for Point {",
      "  fn area(self) -> i32 {",
      "    0",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  0",
      "}",
    ].join("\n");
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      await page.type("#editor-input", program);
      await page.waitFor("document.querySelectorAll('#outline .outline-item').length === 8");
      assert.deepEqual(
        await page.evaluate(
          "[...document.querySelectorAll('#outline .outline-name')].map((node) => node.textContent)",
        ),
        ["Point", "x", "y", "Draw", "area", "Draw for Point", "area", "main"],
      );
      assert.deepEqual(
        await page.evaluate(
          "[...document.querySelectorAll('#outline .outline-item')].map((node) => node.querySelector('.completion-kind').textContent)",
        ),
        ["str", "fld", "fld", "trt", "mth", "imp", "mth", "fn"],
      );

      // Clicking a symbol selects its name in the editor, so the caret lands
      // on the declaration's line.
      const nameStart = program.indexOf("area", program.indexOf("impl Draw for Point"));
      const nameEnd = nameStart + "area".length;
      await page.evaluate(
        "(() => { [...document.querySelectorAll('#outline .outline-item')][6].click(); return true; })()",
      );
      assert.deepEqual(
        await page.evaluate(
          "(() => { const field = document.querySelector('#editor-input'); return [field.selectionStart, field.selectionEnd, document.activeElement === field]; })()",
        ),
        [nameStart, nameEnd, true],
      );
      assert.equal(
        program.slice(0, nameStart).split("\n").length,
        11,
        "the clicked symbol's caret must sit on the impl method's line",
      );

      // The symbol under the caret is highlighted, and the highlight follows
      // the caret when it moves into main's body.
      await page.waitFor(
        "[...document.querySelectorAll('#outline .outline-item')].findIndex((node) => node.classList.contains('is-current')) === 6",
      );
      const moveTo = program.indexOf("  0\n}");
      assert.ok(moveTo > 0, "the fixture must have a main body line to move the caret to");
      await page.evaluate(
        `(() => { const field = document.querySelector('#editor-input'); field.focus(); field.setSelectionRange(${moveTo}, ${moveTo}); return true; })()`,
      );
      await page.waitFor(
        "[...document.querySelectorAll('#outline .outline-item')].findIndex((node) => node.classList.contains('is-current')) === 7",
      );
      assert.equal(
        await page.evaluate("document.querySelectorAll('#outline .outline-item.is-current').length"),
        1,
        "exactly one outline entry is highlighted at a time",
      );

      // An empty program leaves a quiet placeholder, not an error.
      await page.type("#editor-input", "");
      await page.waitFor("document.querySelector('#outline .outline-empty') !== null");
      assert.equal(await page.evaluate("document.querySelectorAll('#outline .outline-item').length"), 0);
      assert.match(
        await page.evaluate("document.querySelector('#outline').textContent"),
        /No declarations\./,
      );
    } finally {
      await page.close();
    }

    // Phone width: the outline stacks under the editor and scrolls within its
    // capped height, and nothing sticks out sideways.
    const phone = await browser.open({ url: `${server.origin}/playground/`, width: 390, height: 844 });
    try {
      await phone.waitFor("document.querySelector('#output .value') !== null");
      await phone.type("#editor-input", program);
      await phone.waitFor("document.querySelectorAll('#outline .outline-item').length === 8");
      assert.equal(
        await phone.evaluate(
          "(() => { const node = document.querySelector('#outline'); const style = getComputedStyle(node); return node.offsetHeight > 0 && node.offsetHeight <= 200 && style.overflowY === 'auto'; })()",
        ),
        true,
        "the outline must be visible and scroll inside its capped height",
      );
      assert.equal(
        await phone.evaluate(
          "(() => { const editor = document.querySelector('#editor').getBoundingClientRect(); const outline = document.querySelector('#outline').getBoundingClientRect(); return outline.top >= editor.bottom - 1; })()",
        ),
        true,
        "the outline must stack below the editor at phone width",
      );
      assert.equal(
        await phone.evaluate(
          "document.documentElement.scrollWidth - document.documentElement.clientWidth",
        ),
        0,
        "the playground must not overflow horizontally at 390px",
      );
    } finally {
      await phone.close();
    }
  });

  it("playground: the Format button and Alt+Shift+F reformat the editor and keep it working", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      // The format and rename buttons come alive with the compiler.
      await page.waitFor("!document.querySelector('#format').disabled");
      await page.waitFor("!document.querySelector('#rename').disabled");

      const messy = "fn main() -> i32 {\n  let total=1;\n    total+0\n}\n";
      const formatted = "fn main() -> i32 {\n  let total = 1;\n  total + 0\n}\n";
      await page.type("#editor-input", messy);
      // The caret sits in the middle of the messy text; formatting keeps it,
      // approximately, by clamping into the new text.
      await page.evaluate(
        "(() => { const field = document.querySelector('#editor-input'); field.focus(); field.setSelectionRange(20, 20); return true; })()",
      );
      await page.click("#format");
      await page.waitFor(
        `document.querySelector('#editor-input').value === ${JSON.stringify(formatted)}`,
      );
      const caret = await page.evaluate(
        "(() => { const field = document.querySelector('#editor-input'); return [field.selectionStart, field.selectionEnd]; })()",
      );
      assert.ok(caret[0] <= formatted.length && caret[1] <= formatted.length, "the caret must be clamped into the new text");
      // The usual input path ran: the share link carries the formatted text.
      await page.waitFor(
        `(() => { const url = new URL(document.querySelector('#share-link').value); return url.hash.length > 1; })()`,
      );
      assert.match(
        await page.evaluate("document.querySelector('#file-name').textContent"),
        /edited program/,
      );

      // Alt+Shift+F does the same without the button.
      await page.type("#editor-input", messy);
      await page.evaluate(
        "(() => { const field = document.querySelector('#editor-input'); field.focus(); field.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', code: 'KeyF', altKey: true, shiftKey: true, bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor(
        `document.querySelector('#editor-input').value === ${JSON.stringify(formatted)}`,
      );

      // A program the formatter must refuse (a comment it would have to
      // move) stays untouched, with a note in the status line.
      const unplaceable = "fn main() -> i32 {\n  let x /* mid */ = 1;\n  x\n}\n";
      await page.type("#editor-input", unplaceable);
      await page.click("#format");
      await page.waitFor(
        "document.querySelector('#status').textContent.includes('Left unchanged')",
      );
      assert.equal(
        await page.evaluate("document.querySelector('#editor-input').value"),
        unplaceable,
      );
      // An already-formatted program says so instead of churns.
      await page.type("#editor-input", formatted);
      await page.click("#format");
      await page.waitFor(
        "document.querySelector('#status').textContent.includes('Already formatted')",
      );
      assert.equal(
        await page.evaluate("document.querySelector('#editor-input').value"),
        formatted,
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: F2 opens the rename box, validates the name inline, and applies to every occurrence", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      await page.waitFor("!document.querySelector('#rename').disabled");

      const program = "fn main() -> i32 {\n  let total = 1;\n  total + 0\n}\n";
      const renamed = "fn main() -> i32 {\n  let sum = 1;\n  sum + 0\n}\n";
      await page.type("#editor-input", program);
      // The caret goes to the second use of `total`; F2 (and the button) open
      // the rename box prefilled with the symbol under it.
      await page.evaluate(
        "(() => { const field = document.querySelector('#editor-input'); field.focus(); const caret = field.value.indexOf('total', field.value.indexOf('total') + 1); field.setSelectionRange(caret, caret); return true; })()",
      );
      await page.evaluate(
        "(() => { document.querySelector('#editor-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor("document.querySelector('.rename')?.hidden === false");
      assert.equal(
        await page.evaluate("document.querySelector('.rename-input').value"),
        "total",
        "the box opens with the current name",
      );

      // An invalid name gets a short inline error, and Enter changes nothing.
      await page.type(".rename-input", "9bad");
      await page.waitFor("!document.querySelector('.rename-error').hidden");
      assert.match(
        await page.evaluate("document.querySelector('.rename-error').textContent"),
        /not a valid identifier/,
      );
      await page.evaluate(
        "(() => { document.querySelector('.rename-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor("document.querySelector('.rename')?.hidden === false");
      assert.equal(
        await page.evaluate("document.querySelector('#editor-input').value"),
        program,
        "an invalid name must not be applied",
      );

      // A keyword is refused with its own reason.
      await page.type(".rename-input", "let");
      await page.waitFor(
        "document.querySelector('.rename-error').textContent.includes('reserved keyword')",
      );

      // A legal name clears the error; Enter applies to both occurrences.
      await page.type(".rename-input", "sum");
      await page.waitFor("document.querySelector('.rename-error').hidden");
      await page.evaluate(
        "(() => { document.querySelector('.rename-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor(
        `document.querySelector('#editor-input').value === ${JSON.stringify(renamed)}`,
      );
      // The caret lands at the end of the renamed occurrence under it.
      assert.deepEqual(
        await page.evaluate(
          "(() => { const field = document.querySelector('#editor-input'); return [field.selectionStart, field.selectionEnd]; })()",
        ),
        [41, 41],
        "the caret ends the renamed occurrence the visitor started from",
      );
      // The renamed program type-checks: the diagnostics panel stays quiet.
      await page.waitFor(
        "document.querySelector('#diagnostics').textContent.includes('No diagnostics')",
      );
      assert.equal(
        await page.evaluate("document.querySelectorAll('.editor-diag span').length"),
        0,
        "the renamed program must be squiggle-free",
      );

      // Escape cancels without touching the text. The caret ends the renamed
      // occurrence after a rename, so it goes back onto a name first.
      await page.evaluate(
        "(() => { const field = document.querySelector('#editor-input'); field.focus(); const caret = field.value.indexOf('sum', field.value.indexOf('sum') + 1); field.setSelectionRange(caret, caret); field.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor("document.querySelector('.rename')?.hidden === false");
      assert.equal(
        await page.evaluate("document.querySelector('.rename-input').value"),
        "sum",
        "the box reopens with the symbol under the caret",
      );
      await page.evaluate(
        "(() => { document.querySelector('.rename-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor("document.querySelector('.rename')?.hidden === true");
      assert.equal(
        await page.evaluate("document.querySelector('#editor-input').value"),
        renamed,
      );

      // The Rename button opens the same box from the caret.
      await page.click("#rename");
      await page.waitFor("document.querySelector('.rename')?.hidden === false");
      await page.evaluate(
        "(() => { document.querySelector('.rename-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor("document.querySelector('.rename')?.hidden === true");

      // A position rename does not cover answers with a transient note.
      await page.evaluate(
        "(() => { const field = document.querySelector('#editor-input'); field.focus(); field.setSelectionRange(0, 0); field.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor("!document.querySelector('.editor-note').hidden");
      assert.match(
        await page.evaluate("document.querySelector('.editor-note').textContent"),
        /Nothing to rename/,
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("playground: the caret's symbol is highlighted in the editor and the highlight clears off-symbol", { skip }, async () => {
    const program = "fn main() -> i32 {\n  let total = 1;\n  total + 0\n}\n";
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      await page.waitFor("!document.querySelector('#rename').disabled");

      // Put the caret on an identifier: both occurrences of `total` get the
      // soft background, rendered as invisible-text markers like the squiggles.
      const at = program.indexOf("total");
      await page.evaluate(
        `(() => { const field = document.querySelector('#editor-input'); field.focus(); field.value = ${JSON.stringify(program)}; field.setSelectionRange(${at}, ${at}); field.dispatchEvent(new Event("input", { bubbles: true })); field.dispatchEvent(new Event("selectionchange", { bubbles: true })); return true; })()`,
      );
      await page.waitFor("document.querySelectorAll('.editor-hl span').length === 2");
      assert.deepEqual(
        await page.evaluate(
          "[...document.querySelectorAll('.editor-hl span')].map((node) => node.textContent)",
        ),
        ["total", "total"],
        "every occurrence of the caret's symbol is highlighted",
      );

      // A caret on the `fn` keyword highlights nothing: the layer empties.
      await page.evaluate(
        "(() => { const field = document.querySelector('#editor-input'); field.setSelectionRange(0, 0); field.dispatchEvent(new Event('selectionchange', { bubbles: true })); return true; })()",
      );
      await page.waitFor("document.querySelectorAll('.editor-hl span').length === 0");

      // Moving onto whitespace keeps it quiet — no noise off-symbol.
      const blank = program.indexOf("  total + 0") + 1;
      await page.evaluate(
        `(() => { const field = document.querySelector('#editor-input'); field.setSelectionRange(${blank}, ${blank}); field.dispatchEvent(new Event('selectionchange', { bubbles: true })); return true; })()`,
      );
      await page.waitFor(
        "document.activeElement === document.querySelector('#editor-input') && document.querySelectorAll('.editor-hl span').length === 0",
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("pages look right at phone width: nothing sticks out sideways", { skip }, async () => {
    for (const path of ["/", "/playground/"]) {
      const page = await browser.open({ url: `${server.origin}${path}`, width: 390, height: 844 });
      try {
        await page.waitFor("document.readyState === 'complete'");
        const overflow = await page.evaluate(
          "document.documentElement.scrollWidth - document.documentElement.clientWidth",
        );
        assert.equal(overflow, 0, `${path} overflows horizontally by ${overflow}px at 390px`);
      } finally {
        await page.close();
      }
    }
  });
});
