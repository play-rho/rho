import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { listExamples } from "../../../tools/examples.mjs";
import { findBrowser, launchBrowser } from "./browser.mjs";
import { startStaticServer } from "../serve.mjs";
// The copy dictionary, imported straight from its TypeScript source (Node
// strips the types): it is the single source of truth for both languages.
import { STRINGS } from "../src/assets/i18n.ts";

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

  it("carries no work-log or status-diary sections", () => {
    for (const page of ["index.html", "playground/index.html"]) {
      const html = readFileSync(join(DIST, page), "utf8");
      for (const banned of [
        "Honest status",
        "Works today",
        "Does not exist yet",
        "roadmap",
        "not on npm",
        "not on the Marketplace",
      ]) {
        assert.ok(!html.includes(banned), `${page} must not contain '${banned}'`);
      }
    }
  });

  it("renders every data-i18n key from the copy dictionary, in both languages", () => {
    const en = Object.keys(STRINGS.en).sort();
    const zh = Object.keys(STRINGS.zh).sort();
    assert.deepEqual(zh, en, "the two languages must carry exactly the same keys");
    for (const [lang, strings] of [
      ["en", STRINGS.en],
      ["zh", STRINGS.zh],
    ]) {
      for (const [key, value] of Object.entries(strings)) {
        assert.ok(value.trim().length > 0, `${lang}.${key} must not be empty`);
      }
    }
    for (const page of ["index.html", "playground/index.html"]) {
      const html = readFileSync(join(DIST, page), "utf8");
      for (const [, attribute] of html.matchAll(/data-i18n(?:-html|-attr)?="([^"]+)"/g)) {
        const keys = attribute.includes(":")
          ? attribute.split(";").map((pair) => pair.slice(pair.indexOf(":") + 1))
          : [attribute];
        for (const key of keys) {
          assert.ok(key in STRINGS.en, `${page}: key '${key}' is missing from the copy`);
        }
      }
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
    // 21 -> 22: the playground's exports panel and module size readout add
    // their bilingual copy to the dictionary both pages bundle. The export-
    // call machinery itself stays out of this bundle (export-runner.ts keeps
    // it beside the panel that uses it).
    assert.ok(gzipKb("landing.js") < 22, "landing.js grew past its budget");
    // 160: the playground carries CodeMirror 6 (state, view, commands,
    // language, autocomplete, lint — the editor is the product on this page),
    // the language services shared with the LSP (the pure analysis of
    // @play-rho/lsp/analysis, compiler-free by design), the completion popup,
    // hover tooltip, squiggle and occurrence decorations, the F2 rename box,
    // the bilingual copy and the showcased programs as data. The landing page
    // and the worker import @play-rho/playground/core instead and stay free
    // of the editor.
    // The exports panel (abi rows, per-scalar inputs, run buttons), the wasm
    // section reader behind the module size readout and the download helper
    // joined it: 155 -> 158.
    assert.ok(gzipKb("playground.js") < 160, "playground.js grew past its budget");
    // 1.7 -> 1.9: the worker answers export calls too — callRhoExport shares
    // nearly its whole path with executeProgram (instantiate, trap decode).
    assert.ok(gzipKb("run-worker.js") < 2, "run-worker.js grew past its budget");
    // 82: the compiler carries the union of the width-monomorphized
    // collection runtime (word/wide slot variants, plus the rho_map_pairs
    // snapshot variants for `for (k, v) in m`) and the speed runtime
    // (n-ary concat with scalar fast-path pieces, immortal literals,
    // word-at-a-time hash), the demand-driven runtime-inclusion machinery
    // (body scanner + inclusion graph) — which more than pays for itself by
    // halving the emitted modules — the dyn Trait object machinery (parse/
    // check of `dyn` types, vtable emission and dispatch thunks) and the
    // tuple/operator-trait machinery (76 -> 81: dyn Trait, then tuples,
    // operator traits and for-over-Map landed in the compiler). 81 -> 82:
    // the checker's pointed diagnostic for a trait's name written where a
    // type is expected, with the `Self` test that keeps it from suggesting a
    // `dyn` the language does not have (the bundle had 127 bytes of room).
    // 82 -> 84: element access is emitted in place at each call site instead
    // of going through runtime helper bodies (todo §4), with a per-call-site
    // plan that also drives the demand-driven inclusion set, plus the
    // single-consumer local.set/local.get fold; emitted modules shrink in
    // exchange (fir 3793 -> 3477 bytes, luma 3476 -> 3221, mandel 751 -> 539).
    // 84 -> 86, landing 20 -> 21: bounds-checked element access — the
    // compare-and-trap at every array/bytes/pop access, the trap-record
    // writer and the source-name region, the unchecked builtins' plumbing,
    // and the conservativeness-exclusion pass that elides checks for
    // provably-in-bounds loops. The compiler pays ~2 KB so every module is
    // memory-safe at its own access sites.
    // 86 -> 88: a host can call the module — `pub fn` exports with checked
    // signatures, the build-time EmitOptions (OOM trap record or hook,
    // initial/maximum/fixed memory), the standard `name` section and rho's
    // `rho_abi` section, and the unconditional `rho.oom` import retired (a
    // default-built module now loads with an empty import object).
    // 88 -> 90: floats become first-class — the thirteen single-instruction
    // surface methods (sqrt/abs/floor/ceil/trunc/nearest/min/max/copysign
    // over f64 and f32), the bit reinterpretation pair (toBits/from_bits),
    // and division/modulo by a constant reduced to multiply-high + shift at
    // compile time. Kernel modules shrink in exchange; the compiler pays for
    // the checking, the Granlund-Montgomery magic search and the reinterpre-
    // tation plumbing.
    // 90 -> 92: the user-function inliner — singleton-SCC eligibility, body
    // and growth budgets, per-call-site regions (blockScope/leaveBlock) whose
    // scope frames make inlined callees die at exactly the lifetime the
    // standalone call had (rc-insert's new "scope" frame kind), early-return
    // carriers, and the pass's wiring between tail recursion and the bounds
    // analysis. Multi-site callers trade bytes for frames; single-site
    // callers and their dead helpers shrink.
    // 92 -> 93: every runtime failure carries a rho location — kind 3
    // (checked division and remainder: divisor 0 and the MIN / -1 overflow
    // trap with the operands and the site's offset), kind 4 (the call-depth
    // check, depthLimit option, g_frame_depth plumbing with export-entry
    // resets), kind 5 (assert/debug_assert/unreachable with literal messages
    // stored in the record's message pointer/length words), the 6-parameter
    // trap writer, the CLI's kind messages, and the `_start` name-section
    // entry.
    // 93 -> 94: host functions declared in rho — the `extern "module" fn`
    // surface (parse, checker registration with boundary-scalar signature
    // checks shared with the exports, import stubs in IR, and emission of one
    // import per REACHABLE extern — an uncalled extern contributes nothing, so
    // tree-shaking keeps the import section honest). The host side pays too:
    // instantiateRho accepts the extern import object.
    // 94 -> 96: the remaining RC traffic reductions — borrowed `rho_str_len`
    // (the `_b` twin plus its receiver-set entry), the two-operand borrow for
    // `rho_str_eq` (the BORROW_ARGS rewrite scan, the `borrowArgs` IR flag and
    // its verifier rule), and the gated last-use move into a consuming call
    // (mention accounting, the `cond` frame kind, the weak-observability
    // gate). Emitted modules shrink in exchange (a string build loop drops
    // from 3 user RC sites to 0).
    // 96 -> 97: the bounds walk's explicit-stack form (the pipeline's last
    // recursive traversal; the measured arm ceiling moves ~6,500 -> ~830,000)
    // and static-data auto-fit for the initial memory (a >64 KiB literal pool
    // instantiates at the default build; an explicit too-small initial-pages
    // gets the required page count in its diagnostic).
    // 97 -> 99: the interval-based bounds-check elimination below the
    // counting-loop proof — symbolic linear forms over write-once locals,
    // induction recognition (including condition-computed bounds like
    // `k < n - 1`), the build-law receiver lengths, and the on-demand
    // knowledge scans. Kernels elide their affine hot sites (`cs.get(k2)`,
    // `xs.get(idx - k2)`, luma's offset gets) that the bare-counter proof
    // never touched.
    // 99 -> 101: the rich boundary — `rho_abi` section v2 (one kind byte
    // per value), the boundary value classifier in the checker, the
    // `rho_abi_alloc`/`rho_abi_free` helpers (alloc emits per-kind object
    // shapes), and the declarations walker's rich mapping. Strings, Bytes
    // and Array[byte] cross the boundary; `rho build --web` turns the
    // section into typed ES-module glue.
    // 101 -> 102: the loop-invariant access hoist (hoist.ts) — the
    // by-exhaustiveness loop scan, the header-read splicing and the site
    // annotations that cut two dependent loads per element access out of
    // every provably-unchanged loop (fir 1.5-1.7x, luma 1.15-1.19x A/B).
    // 102 -> 105: the string <-> bytes boundary — the one UTF-8 decoder
    // behind `string::from_bytes`/`from_bytes_lossy` (WHATWG maximal-subsequence
    // replacement), `into_bytes`, and the checked-arithmetic wave that rode the
    // same lane. Measured 103.46 KB at that wave's commit; the from_bytes fix
    // itself is size-neutral.
    assert.ok(gzipKb("compiler.js") < 105, "compiler.js grew past its budget");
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
        // An example with a `// expect-print:` header prints before it
        // returns. The output panel carries stdout AND stderr in print order,
        // so the stdout-only expectation must be an inclusion check; the
        // stderr-writing example gets its own exact assertions below.
        const printed = examples.get(run.file).expectPrint;
        const wanted = printed
          ? `${printed.join("\n")}\nmain() → ${expected(run.file)}`
          : `main() → ${expected(run.file)}`;
        const stderrExample = run.file === "24-stderr.rho";
        if (stderrExample) {
          assert.match(
            run.output,
            /^pass 1 ok\npass 2 ok\npass 3 ok\ntotal 6\nmain\(\) → 3\n/,
            `${run.file}: ${run.output}`,
          );
        } else {
          assert.ok(run.output.startsWith(wanted), `${run.file}: ${run.output}`);
        }
        assert.match(run.diagnostics, /No diagnostics/);
      }
      assert.match(report.typed.output, /does not compile/);
      assert.match(report.typed.diagnostics, /2:\d+\s*error:.*expected 'i32', found 'string'/);
      assert.match(report.trap.output, /Runtime error: integer division fault \(divisor 0\) at 2:3/);
      // The editor's language services: the error is underlined in the
      // editor, typing alone opens the completion popup (the auto-trigger),
      // Ctrl+Space opens it at the caret, Escape closes it, and hover answers
      // with the signature of the symbol under the position.
      assert.equal(report.language.squiggleSeen, true, "the squiggle must render in the editor");
      assert.ok(report.language.squiggles >= 1, `expected squiggle underlines, got ${report.language.squiggles}`);
      assert.equal(report.language.autoComplete.open, true, "typing must open the completion popup");
      assert.ok(report.language.autoComplete.count > 0, "the auto-triggered popup must list completions");
      assert.equal(report.language.completion.open, true, "Ctrl+Space must open the completion popup");
      assert.ok(report.language.completion.count > 0, "the popup must list completions");
      assert.equal(report.language.escapeClosed, true, "Escape must close the popup");
      assert.match(report.language.hover, /fn main\(\) -> i32/);
      assert.equal(report.language.hoverRendered, true, "resting the mouse must render the hover tooltip");
      assert.match(report.language.hoverText, /fn main\(\) -> i32/);
      assert.equal(report.language.localInScope, true, "the local of the position must be completed");
      assert.match(report.timeout.output, /Stopped: the program did not finish/);
      assert.equal(report.highlighted, true, "the lexer's keyword coloring must be present in the editor");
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
      await page.evaluate(
        "window.rhoPlayground.editor.setText('fn main() -> i32 {\\n  println(\"hello from rho\");\\n  println(3.5);\\n  0\\n}\\n')",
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
      await page.evaluate(
        "window.rhoPlayground.editor.setText('fn main() -> i32 {\\n  let line = read_line();\\n  print(line);\\n  print(\"\\\\n\");\\n  str_len(line)\\n}\\n')",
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

  it("playground: the exports panel calls pub fns, rejects bad input, and locates export traps", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      const program = [
        "pub fn add(a: i32, b: i32) -> i32 {",
        "  a + b",
        "}",
        "",
        "pub fn divide(a: i32, b: i32) -> i32 {",
        "  a / b",
        "}",
        "",
        "fn main() -> i32 {",
        "  0",
        "}",
        "",
      ].join("\n");
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
      await page.click("#run");
      // One row per pub fn, with the exact signature the rho_abi section records.
      await page.waitFor("document.querySelectorAll('#exports .export-row').length === 2");
      const signatures = await page.evaluate(
        "[...document.querySelectorAll('#exports .export-sig')].map((node) => node.textContent)",
      );
      assert.deepEqual(signatures, ["add(i32, i32) -> i32", "divide(i32, i32) -> i32"]);

      // A bad integer refuses the call with the argument's own message.
      const rowInput = (row, index) =>
        `document.querySelectorAll('#exports .export-row')[${row}].querySelectorAll('.export-args input')[${index}]`;
      await page.evaluate(`${rowInput(0, 0)}.value = '12x'; true`);
      await page.evaluate("document.querySelectorAll('#exports .export-row button.export-run')[0].click()");
      await page.waitFor("document.querySelector('#exports .export-result.is-error') !== null");
      assert.match(
        await page.evaluate("document.querySelector('#exports .export-result.is-error').textContent"),
        /arg0: not an integer/,
      );

      // Valid arguments call the export and answer in JavaScript terms.
      await page.evaluate(`${rowInput(0, 0)}.value = '6'; ${rowInput(0, 1)}.value = '7'; true`);
      await page.evaluate("document.querySelectorAll('#exports .export-row button.export-run')[0].click()");
      await page.waitFor("document.querySelector('#exports .export-value') !== null");
      assert.equal(
        await page.evaluate("document.querySelector('#exports .export-value').textContent"),
        "→ 13",
      );

      // A trap in an export reads like a trap in the program: same words, same place.
      await page.evaluate(`${rowInput(1, 0)}.value = '7'; ${rowInput(1, 1)}.value = '0'; true`);
      await page.evaluate("document.querySelectorAll('#exports .export-row button.export-run')[1].click()");
      await page.waitFor(
        "[...document.querySelectorAll('#exports .export-result.is-error')].some((node) => node.textContent.includes('fault'))",
      );
      const trap = await page.evaluate(
        "[...document.querySelectorAll('#exports .export-result.is-error')].map((node) => node.textContent).find((text) => text.includes('fault'))",
      );
      assert.match(trap ?? "", /integer division fault \(divisor 0\) at 6:3/);

      // The module panel answers with the wasm's size, by section.
      await page.waitFor("document.querySelector('#module .module-total') !== null");
      const moduleRows = await page.evaluate(
        "[...document.querySelectorAll('#module .module-label')].map((node) => node.textContent)",
      );
      for (const label of ["header", "type", "func", "memory", "export", "code", 'custom "rho_abi"']) {
        assert.ok(moduleRows.includes(label), `the size breakdown must name ${label}`);
      }
      assert.match(
        await page.evaluate("document.querySelector('#module .module-total').textContent"),
        /in \d+ sections|共 \d+ 个段/,
      );
      // And the download button comes alive with the compiled module.
      assert.equal(await page.evaluate("document.querySelector('#download').disabled"), false);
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
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(source)})`);
      await page.waitFor("document.querySelectorAll('#diagnostics button').length === 1");
      assert.match(
        await page.evaluate("document.querySelector('#diagnostics button').textContent"),
        /2:\d+\s*error:.*expected 'i32', found 'string'/,
      );
      // The error renders in the editor itself, as a squiggle over the source.
      await page.waitFor("document.querySelectorAll('.cm-lintRange-error').length === 1");
      await page.click("#diagnostics button");
      assert.deepEqual(
        await page.evaluate(
          "(() => { const s = window.rhoPlayground.editor.selection(); return [s.start, s.end]; })()",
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
          await restored.evaluate("window.rhoPlayground.editor.getText()"),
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

  it("playground: Enter indents by the brackets, a typed closing bracket lines up, and a trait completes as dyn Trait", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/playground/` });
    try {
      await page.waitFor("document.querySelector('#output .value') !== null");
      const text = () => page.evaluate("window.rhoPlayground.editor.getText()");
      // Enter through the editor's own key handling.
      const enter = () =>
        page.evaluate(
          "(() => { const el = document.querySelector('.cm-content'); el.focus(); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true })); return true; })()",
        );
      const type = (typed) =>
        page.evaluate(`window.rhoPlayground.editor.type(${JSON.stringify(typed)})`);

      // Enter between a just-opened pair leaves the closing bracket a line of its own.
      await page.evaluate(
        "window.rhoPlayground.editor.setText('fn main() -> i32 {}'); window.rhoPlayground.editor.setCaret(18); window.rhoPlayground.editor.focus(); true",
      );
      await enter();
      assert.equal(await text(), "fn main() -> i32 {\n  \n}");
      await type("if ready {");
      await enter();
      await type("run();");
      await enter();
      // Typed on the deeper line Enter left, the bracket pulls its line back.
      await type("}");
      assert.equal(
        await text(),
        "fn main() -> i32 {\n  if ready {\n    run();\n  }\n}",
      );
      await enter();
      await type("0");
      assert.equal(
        await text(),
        "fn main() -> i32 {\n  if ready {\n    run();\n  }\n  0\n}",
      );

      // Where a type is written, a trait is offered as `dyn Trait` and picked
      // item spells both words.
      const program = [
        "struct Order {",
        "  id: i32,",
        "}",
        "trait Payable {",
        "  fn total(self) -> i32;",
        "}",
        "impl Payable for Order {",
        "  fn total(self) -> i32 {",
        "    self.id",
        "  }",
        "}",
        "fn charge(p: ) -> i32 {",
        "  p.total()",
        "}",
        "fn main() -> i32 {",
        "  charge(Order { id: 7 })",
        "}",
        "",
      ].join("\n");
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
      await page.evaluate(
        "(() => { const editor = window.rhoPlayground.editor; editor.setCaret(editor.getText().indexOf('p: )') + 3); editor.focus(); return true; })()",
      );
      await type("Pay");
      await page.waitFor("document.querySelectorAll('.cm-tooltip-autocomplete li').length > 0");
      const offered = await page.evaluate(
        "[...document.querySelectorAll('.cm-tooltip-autocomplete li')].map((li) => li.textContent.replace(/\\s+/g, ' ').trim())",
      );
      assert.equal(offered.length, 1, `only the dyn item should match: ${offered.join(" | ")}`);
      assert.ok(offered[0].startsWith("dyn Payable"), `the item spells both words: ${offered[0]}`);
      // The popup ignores Enter for a moment after it opens (so a quickly
      // typed Enter does not pick by accident); a visitor's pause.
      await new Promise((resolve) => setTimeout(resolve, 200));
      await enter();
      assert.match(await text(), /fn charge\(p: dyn Payable\) -> i32/);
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
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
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
          "(() => { const s = window.rhoPlayground.editor.selection(); return [s.start, s.end, document.activeElement === document.querySelector('.cm-content')]; })()",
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
      await page.evaluate(`window.rhoPlayground.editor.setCaret(${moveTo})`);
      await page.waitFor(
        "[...document.querySelectorAll('#outline .outline-item')].findIndex((node) => node.classList.contains('is-current')) === 7",
      );
      assert.equal(
        await page.evaluate("document.querySelectorAll('#outline .outline-item.is-current').length"),
        1,
        "exactly one outline entry is highlighted at a time",
      );

      // An empty program leaves a quiet placeholder, not an error.
      await page.evaluate("window.rhoPlayground.editor.setText('')");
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
      await phone.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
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
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(messy)})`);
      // The caret sits in the middle of the messy text; formatting keeps it,
      // approximately, by clamping into the new text.
      await page.evaluate("window.rhoPlayground.editor.setCaret(20)");
      await page.click("#format");
      await page.waitFor(
        `window.rhoPlayground.editor.getText() === ${JSON.stringify(formatted)}`,
      );
      const caret = await page.evaluate(
        "(() => { const s = window.rhoPlayground.editor.selection(); return [s.start, s.end]; })()",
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
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(messy)})`);
      await page.evaluate(
        "(() => { document.querySelector('.cm-content').dispatchEvent(new KeyboardEvent('keydown', { key: 'F', code: 'KeyF', altKey: true, shiftKey: true, bubbles: true, cancelable: true })); return true; })()",
      );
      await page.waitFor(
        `window.rhoPlayground.editor.getText() === ${JSON.stringify(formatted)}`,
      );

      // A program the formatter must refuse (a comment it would have to
      // move) stays untouched, with a note in the status line.
      const unplaceable = "fn main() -> i32 {\n  let x /* mid */ = 1;\n  x\n}\n";
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(unplaceable)})`);
      await page.click("#format");
      await page.waitFor(
        "document.querySelector('#status').textContent.includes('Left unchanged')",
      );
      assert.equal(
        await page.evaluate("window.rhoPlayground.editor.getText()"),
        unplaceable,
      );
      // An already-formatted program says so instead of churns.
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(formatted)})`);
      await page.click("#format");
      await page.waitFor(
        "document.querySelector('#status').textContent.includes('Already formatted')",
      );
      assert.equal(
        await page.evaluate("window.rhoPlayground.editor.getText()"),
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
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
      // The caret goes to the second use of `total`; F2 (and the button) open
      // the rename box prefilled with the symbol under it.
      await page.evaluate(
        `(() => { const text = window.rhoPlayground.editor.getText(); const caret = text.indexOf('total', text.indexOf('total') + 1); window.rhoPlayground.editor.setCaret(caret); return true; })()`,
      );
      await page.evaluate(
        "(() => { document.querySelector('.cm-content').dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true })); return true; })()",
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
        await page.evaluate("window.rhoPlayground.editor.getText()"),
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
        `window.rhoPlayground.editor.getText() === ${JSON.stringify(renamed)}`,
      );
      // The caret lands at the end of the renamed occurrence under it.
      assert.deepEqual(
        await page.evaluate(
          "(() => { const s = window.rhoPlayground.editor.selection(); return [s.start, s.end]; })()",
        ),
        [41, 41],
        "the caret ends the renamed occurrence the visitor started from",
      );
      // The renamed program type-checks: the diagnostics panel stays quiet.
      await page.waitFor(
        "document.querySelector('#diagnostics').textContent.includes('No diagnostics')",
      );
      assert.equal(
        await page.evaluate("document.querySelectorAll('.cm-lintRange-error').length"),
        0,
        "the renamed program must be squiggle-free",
      );

      // Escape cancels without touching the text. The caret ends the renamed
      // occurrence after a rename, so it goes back onto a name first.
      await page.evaluate(
        `(() => { const text = window.rhoPlayground.editor.getText(); const caret = text.indexOf('sum', text.indexOf('sum') + 1); window.rhoPlayground.editor.setCaret(caret); document.querySelector('.cm-content').dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true })); return true; })()`,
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
        await page.evaluate("window.rhoPlayground.editor.getText()"),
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
        "(() => { window.rhoPlayground.editor.setCaret(0); document.querySelector('.cm-content').dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true })); return true; })()",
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
      // soft background, rendered as CodeMirror mark decorations.
      await page.evaluate(`window.rhoPlayground.editor.setText(${JSON.stringify(program)})`);
      await page.evaluate(
        `(() => { const at = window.rhoPlayground.editor.getText().indexOf('total'); window.rhoPlayground.editor.setCaret(at); return true; })()`,
      );
      await page.waitFor("document.querySelectorAll('.rho-occ').length === 2");
      assert.deepEqual(
        await page.evaluate(
          "[...document.querySelectorAll('.rho-occ')].map((node) => node.textContent)",
        ),
        ["total", "total"],
        "every occurrence of the caret's symbol is highlighted",
      );

      // A caret on the `fn` keyword highlights nothing: the layer empties.
      await page.evaluate("window.rhoPlayground.editor.setCaret(0)");
      await page.waitFor("document.querySelectorAll('.rho-occ').length === 0");

      // Moving onto whitespace keeps it quiet — no noise off-symbol.
      await page.evaluate(
        `(() => { const at = window.rhoPlayground.editor.getText().indexOf('  total + 0') + 1; window.rhoPlayground.editor.setCaret(at); return true; })()`,
      );
      await page.waitFor(
        "document.activeElement === document.querySelector('.cm-content') && document.querySelectorAll('.rho-occ').length === 0",
      );
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("language: the toggle switches the landing copy both ways, persists, and carries over", { skip }, async () => {
    const page = await browser.open({ url: `${server.origin}/` });
    try {
      // The switch is live only once the page module has applied the copy.
      await page.waitFor("document.documentElement.dataset.i18nReady === 'true'");

      // Start from a known state, whichever language the browser sniffs.
      await page.click(".lang-btn[data-lang-choice='en']");
      await page.waitFor("document.documentElement.lang === 'en'");
      assert.match(await page.evaluate("document.title"), /statically typed language/);

      // Switch to Chinese: the heading, the title and <html lang> follow.
      await page.click(".lang-btn[data-lang-choice='zh']");
      await page.waitFor("document.documentElement.lang === 'zh-CN'");
      assert.match(
        await page.evaluate("document.querySelector('.hero h1').textContent"),
        /内存确定/,
      );
      assert.match(await page.evaluate("document.title"), /WebAssembly/);
      assert.equal(await page.evaluate("localStorage.getItem('rho.lang')"), "zh");
      assert.equal(
        await page.evaluate(
          "document.querySelector('.lang-btn[data-lang-choice=\\'zh\\']').getAttribute('aria-pressed')",
        ),
        "true",
      );
      assert.equal(
        await page.evaluate(
          "document.querySelector('.lang-btn[data-lang-choice=\\'en\\']').getAttribute('aria-pressed')",
        ),
        "false",
      );

      // And back to English.
      await page.click(".lang-btn[data-lang-choice='en']");
      await page.waitFor("document.documentElement.lang === 'en'");
      assert.match(
        await page.evaluate("document.querySelector('.hero h1').textContent"),
        /Deterministic/,
      );

      // Save Chinese again, then open the playground: it starts in the saved
      // language, from the inline head script that runs before anything paints.
      await page.click(".lang-btn[data-lang-choice='zh']");
      await page.waitFor("document.documentElement.lang === 'zh-CN'");
      const playground = await browser.open({ url: `${server.origin}/playground/` });
      try {
        await playground.waitFor("document.documentElement.lang === 'zh-CN'");
        await playground.waitFor("document.querySelector('.pg-hint').textContent.includes('重命名')");
        // The switch works both ways there too.
        await playground.click(".lang-btn[data-lang-choice='en']");
        await playground.waitFor("document.documentElement.lang === 'en'");
        assert.match(
          await playground.evaluate("document.querySelector('.pg-hint').textContent"),
          /renames the symbol at the caret/,
        );
      } finally {
        await playground.close();
      }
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
