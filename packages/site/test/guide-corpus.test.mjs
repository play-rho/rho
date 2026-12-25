import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, compileProject, instantiateRho, rhoClockGroupFor, rhoEnvGroupFor, rhoProcessGroupFor } from "../../../packages/compiler/dist/src/index.js";
import { wasiByteImports } from "../../../packages/cli/dist/wasi.js";
import { diskResolver } from "../../../tools/import-resolver.mjs";
import { listExamples } from "../../../tools/examples.mjs";
import { GUIDE_SECTIONS, GUIDE_FACTS, quizAnswers, GUIDE_QUIZ_ANSWERS } from "../src/assets/guide-blocks.ts";
import { renderGuideSections } from "../src/assets/guide-render.ts";
import { GUIDE_COPY } from "../src/assets/guide-copy.ts";
import { EXAMPLE_RUNS } from "../src/assets/example-expects.ts";

/**
 * The guide corpus: every `rho` block on /docs/guide/ compiles and runs
 * through the real compiler against its stated output, and every number
 * the prose quotes is recomputed — the tests/examples manner. The
 * expectations live in the typed block model (src/assets/guide-blocks.ts)
 * and in this file's checks: never in comments, never read back out of
 * the rendered HTML. A block or a number drifting fails here, so the page
 * cannot quietly teach a program that no longer runs or a figure that no
 * longer holds.
 */

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const EXAMPLES_DIR = join(REPO, "examples");

const examples = new Map(listExamples(EXAMPLES_DIR).map((example) => [example.file, example]));

/** The std scopes the cards compile with — the builtin std and the
 * @rho-libs packages, exactly what `rho run` registers. The scope dir is
 * deliberately NOT the repository root: a scope dir is the project a
 * compile's own files hang off, and the routes resolve through the table.
 * The cards' own relative imports ride their directory. */
function stdScopes() {
  return [{ dir: join(REPO, "packages", "site"), dependencies: [{ name: "std", root: join(REPO, "packages", "std", "src") }] }];
}

/** The host groups a run binds when the module declares them: the same
 * three the examples' harness binds (the guide's cards declare none;
 * the binding is here so a card that starts reading the clock or the
 * environment still runs like `rho run` runs it). */
function hostGroups(wasm) {
  return {
    ...(rhoClockGroupFor(wasm) ?? {}),
    ...(rhoEnvGroupFor(wasm, { args: ["program.rho"], vars: [] }) ?? {}),
    ...(rhoProcessGroupFor(wasm) ?? {}),
  };
}

/** Compile one source, run it with the given stdin bytes, and answer the
 * run: `main()`'s return, the live-object count and the stdout text. A
 * card carrying `fsInput` runs against the same file seam `rho run` binds:
 * the seeded bytes land in a fresh temp dir's `input.txt` (the one file the
 * file-seam examples open), the CLI's preview1 shim roots the host there,
 * and the dir is removed when the run ends. */
async function runCard(label, source, { path, needs = [], input, fsInput } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "guide-corpus-"));
  let fsDir = null;
  try {
    const sourcePath = path ?? join(dir, label);
    if (path === undefined) writeFileSync(sourcePath, source, "utf8");
    let wasm;
    if (needs.length > 0 || path !== undefined) {
      // A card over several units compiles as one project (main + the
      // units' sources the resolver reads from the repo's std tree), the
      // way the page's engine compiles a `data-needs` card.
      const project = compileProject(source, {
        path: sourcePath,
        resolve: diskResolver(),
        scopes: stdScopes(),
      });
      assert.equal(
        project.result.ok,
        true,
        `${label} does not compile:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
      );
      wasm = project.result.wasm;
    } else {
      const compiled = compile(source, {
        path: sourcePath,
        resolve: diskResolver(),
        scopes: stdScopes(),
      });
      assert.equal(
        compiled.ok,
        true,
        `${label} does not compile:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
      );
      wasm = compiled.wasm;
    }
    const fed = input === undefined
      ? undefined
      : (() => {
          let done = false;
          return () => {
            if (done) return null;
            done = true;
            return input;
          };
        })();
    const stdout = { text: "" };
    const groups = hostGroups(wasm);
    let fsHost = null;
    if (fsInput !== undefined) {
      fsDir = mkdtempSync(join(tmpdir(), "guide-corpus-fs-"));
      writeFileSync(join(fsDir, "input.txt"), fsInput, "utf8");
      fsHost = wasiByteImports(
        (bytes, fd) => {
          if (fd === 1) stdout.text += new TextDecoder().decode(bytes);
        },
        undefined,
        { root: fsDir },
      );
      groups.wasi_snapshot_preview1 = fsHost.imports.wasi_snapshot_preview1;
    }
    const instance = await instantiateRho(
      wasm.slice(),
      (chunk, fd) => {
        if (fd === 1) stdout.text += chunk;
      },
      fed,
      Object.keys(groups).length > 0 ? { imports: groups } : undefined,
    );
    fsHost?.attach(instance);
    const ret = instance.exports.main();
    const live = instance.exports.__rho_live_objects();
    return { ret, live, stdout: stdout.text };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    if (fsDir !== null) rmSync(fsDir, { recursive: true, force: true });
  }
}

/** `main()`'s return may ride a wasm i64 (a JS bigint) — compare the
 * stated expectation in the return's own kind. */
function assertReturn(label, ret, expect) {
  const want = typeof ret === "bigint" ? BigInt(expect) : expect;
  assert.equal(ret, want, `${label}: main() returned ${ret}, the card states ${expect}`);
}

/** Every `rho` card on the page, with the section that teaches it. */
function allCards() {
  const cards = [];
  for (const section of GUIDE_SECTIONS) {
    for (const group of section.groups) {
      for (const block of group.blocks) {
        if (block.kind === "rho") cards.push({ section: section.id, card: block.card });
      }
    }
  }
  return cards;
}

/** Every quiz block on the page. */
function allQuizzes() {
  const quizzes = [];
  for (const section of GUIDE_SECTIONS) {
    for (const group of section.groups) {
      for (const block of group.blocks) {
        if (block.kind === "quiz") quizzes.push(block);
      }
    }
  }
  return quizzes;
}

describe("the guide corpus (the typed block model)", () => {
  it("the page carries a real corpus to hold honest", () => {
    const cards = allCards();
    assert.ok(cards.length >= 40, `the guide lost its corpus (${cards.length} cards)`);
    assert.ok(allQuizzes().length >= 3, "the guide lost its quizzes");
    assert.ok(GUIDE_FACTS.length >= 10, "the prose-number table lost its rows");
  });

  it("every section id is unique and every block kind is one of the eight", () => {
    const seen = new Set();
    const KINDS = new Set(["h", "p", "list", "code", "table", "note", "rho", "quiz"]);
    for (const section of GUIDE_SECTIONS) {
      assert.ok(!seen.has(section.id), `the guide repeats section id '${section.id}'`);
      seen.add(section.id);
      assert.match(section.id, /^[a-z-]+$/, `section id '${section.id}' is not a slug`);
      for (const group of section.groups) {
        for (const block of group.blocks) {
          assert.ok(
            KINDS.has(block.kind),
            `section '${section.id}' carries an unknown block kind: ${block.kind}`,
          );
        }
      }
    }
    assert.ok(seen.size >= 20, "the guide lost most of its sections");
  });

  it("every prose key the model names resolves in the English AND the Chinese copy", () => {
    for (const section of GUIDE_SECTIONS) {
      const keys = [section.titleKey];
      for (const group of section.groups) {
        for (const block of group.blocks) {
          if (block.kind === "p" || block.kind === "note" || block.kind === "h" || block.kind === "table") {
            keys.push(block.key);
          } else if (block.kind === "list") {
            if (block.lead !== undefined) keys.push(block.lead);
            keys.push(...block.items);
          }
        }
      }
      for (const key of keys) {
        assert.ok(key in GUIDE_COPY.en, `${section.id}: key '${key}' is missing from the English copy`);
        assert.ok(key in GUIDE_COPY.zh, `${section.id}: key '${key}' is missing from the Chinese copy`);
      }
    }
  });

  it("every example card names a real showcased example", () => {
    for (const { section, card } of allCards()) {
      if (card.shape !== "example") continue;
      assert.ok(
        examples.has(card.file),
        `${section}: the card names '${card.file}', which is not an example the showcase lists`,
      );
    }
  });

  it("every inline card has a unique name and a stated expectation", () => {
    const names = new Set();
    for (const { section, card } of allCards()) {
      if (card.shape === "inline") {
        assert.ok(!names.has(card.name), `the guide repeats the inline card name '${card.name}'`);
        names.add(card.name);
        // A status-returning card (the test-suite lesson) states the value
        // main() returns; the unit-main cards state the stdout instead.
        if (card.expect !== undefined) {
          assert.equal(typeof card.expect, "number", `${section}: the card's expect is not a number`);
          assert.equal(Number.isFinite(card.expect), true, `${section}: the card's expect is not finite`);
          assert.match(card.source, /exitCode\(\)/, `${section}: only a suite card carries a numeric expectation`);
        } else {
          assert.ok(card.printed !== undefined, `${section}/${card.name}: the card states neither a printed output nor a return value`);
        }
      }
      if (card.shape === "project") {
        assert.ok(card.printed !== undefined, `${section}/${card.name}: the project card states no printed output`);
      }
    }
  });

  it("every rho card compiles, runs cleanly, leaks nothing, and returns its stated result", async () => {
    for (const { section, card } of allCards()) {
      if (card.shape === "example") {
        const example = examples.get(card.file);
        assert.ok(example !== undefined, `${section}: '${card.file}' is not on the showcase list`);
        const run = await runCard(card.file, example.text, {
          path: join(EXAMPLES_DIR, card.file),
          needs: card.needs ?? [],
        });
        // The card's contract is the catalog's recorded run: the exact
        // stdout, and the exit status the wasm main answers (0 for the
        // unit shape, the Ok value for a Result main).
        assert.equal(
          run.stdout,
          EXAMPLE_RUNS[card.file].stdout,
          `${section}/${card.file}: the run printed ${JSON.stringify(run.stdout)}, the record states ${JSON.stringify(EXAMPLE_RUNS[card.file].stdout)}`,
        );
        assert.equal(
          run.ret === undefined ? 0 : Number(run.ret),
          EXAMPLE_RUNS[card.file].exit,
          `${section}/${card.file}: the run's exit status disagrees with the record`,
        );
        assert.equal(run.live, 0, `${section}/${card.file}: the run leaked ${run.live} objects`);
      } else if (card.shape === "inline") {
        const run = await runCard(card.name, card.source, {
          needs: card.needs ?? [],
          input: card.stdin === undefined ? undefined : Buffer.from(card.stdin, "utf8"),
          fsInput: card.fsInput,
        });
        if (card.expect !== undefined) {
          assertReturn(`${section}/${card.name}`, run.ret, card.expect);
        }
        assert.equal(run.live, 0, `${section}/${card.name}: the run leaked ${run.live} objects`);
        if (card.printed !== undefined) {
          assert.equal(
            run.stdout,
            card.printed,
            `${section}/${card.name}: the run printed ${JSON.stringify(run.stdout)}, the card states ${JSON.stringify(card.printed)}`,
          );
        }
      } else {
        // The project card: its files go to a temp directory (the resolver
        // reads the imports from disk), main.rho the root — exactly how the
        // CLI compiles the directory.
        const dir = mkdtempSync(join(tmpdir(), "guide-corpus-project-"));
        try {
          for (const file of card.files) {
            writeFileSync(join(dir, file.name), file.source, "utf8");
          }
          const entry = join(dir, "main.rho");
          const source = readFileSync(entry, "utf8");
          const run = await runCard(card.name, source, {
            path: entry,
          });
          assert.equal(
            run.stdout,
            card.printed,
            `${section}/${card.name}: the run printed ${JSON.stringify(run.stdout)}, the card states ${JSON.stringify(card.printed)}`,
          );
          assert.equal(run.live, 0, `${section}/${card.name}: the run leaked ${run.live} objects`);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    }
  });

  it("the interactive lesson states its stdin and its stdout, and the run agrees", () => {
    const lessons = allCards().filter(({ card }) => card.shape === "inline" && card.stdin !== undefined);
    assert.equal(lessons.length, 1, "the guide carries exactly one interactive lesson card");
    const { card } = lessons[0];
    assert.ok(card.stdin.endsWith("\n"), "the lesson's stdin must end with its newline");
    assert.ok(card.printed !== undefined, "the lesson must state the stdout its run produces");
  });

  it("every quiz carries one keyed answer in range, and its copy keys exist in both languages", () => {
    const ids = new Set();
    for (const quiz of allQuizzes()) {
      assert.ok(!ids.has(quiz.id), `the guide repeats the quiz id '${quiz.id}'`);
      ids.add(quiz.id);
      assert.ok(quiz.options >= 2, `the quiz '${quiz.id}' offers too few choices`);
      assert.ok(
        Number.isInteger(quiz.answer) && quiz.answer >= 0 && quiz.answer < quiz.options,
        `the quiz '${quiz.id}' carries an out-of-range answer`,
      );
      const qKey = `guide.quiz.${quiz.id}.q`;
      assert.ok(qKey in GUIDE_COPY.en && qKey in GUIDE_COPY.zh, `the quiz '${quiz.id}' is missing its question copy`);
      for (let i = 0; i < quiz.options; i++) {
        const key = `guide.quiz.${quiz.id}.o${i}`;
        assert.ok(key in GUIDE_COPY.en && key in GUIDE_COPY.zh, `the quiz '${quiz.id}' is missing choice copy '${key}'`);
      }
    }
    const answers = quizAnswers();
    for (const quiz of allQuizzes()) {
      assert.equal(answers.get(quiz.id), quiz.answer, `quizAnswers() disagrees with the model for '${quiz.id}'`);
    }
    // The page chunk's own answer table (what the route grades with) must
    // carry exactly the model's answers — a quiz added without its row, or
    // a row that drifted, fails the page's grading.
    const rows = Object.entries(GUIDE_QUIZ_ANSWERS);
    assert.equal(rows.length, allQuizzes().length, "the page's answer table covers every quiz exactly");
    for (const [id, answer] of rows) {
      assert.equal(answers.get(id), answer, `the page's answer row for '${id}' drifted from the model`);
    }
  });

  it("the rendered page never reveals a quiz answer", () => {
    const html = renderGuideSections(GUIDE_SECTIONS, GUIDE_COPY.en);
    for (const quiz of allQuizzes()) {
      const markup = new RegExp(`<figure class="quiz-card" data-quiz="${quiz.id}">[\\s\\S]*?<\\/figure>`).exec(html);
      assert.ok(markup !== null, `the quiz '${quiz.id}' did not render`);
      const text = markup[0];
      // The law's letter: no attribute, class or marker may name the right
      // choice — the choices must be indistinguishable in the shipped
      // markup, the answer living only in the model the page engine reads.
      assert.doesNotMatch(
        text,
        /data-(answer|right|correct|key|solution|truth)/i,
        `the quiz '${quiz.id}' reveals its answer in an attribute`,
      );
      assert.doesNotMatch(
        text,
        /class="[^"]*(answer|right|correct|solution)[^"]*"/i,
        `the quiz '${quiz.id}' reveals its answer in a class`,
      );
      for (let i = 0; i < quiz.options; i++) {
        assert.match(text, new RegExp(`data-choice="${i}"`), `the quiz '${quiz.id}' lost choice ${i}`);
      }
    }
  });

  it("the rendered lesson offers both doors: the pre-filled form and the hidden terminal", () => {
    const html = renderGuideSections(GUIDE_SECTIONS, GUIDE_COPY.en);
    assert.match(html, /<textarea[^>]*class="stdin-form"/, "the lesson carries no pre-filled stdin form");
    assert.match(html, /<div class="stdin-line" hidden>/, "the terminal line must render hidden (JSPI shows it)");
    assert.match(html, /data-stdin="/, "the lesson carries no sample stdin attribute");
  });

  it("every rendered card marker carries exactly the source that compiles", () => {
    // The build's decorate pass extracts each card's program from its
    // `<!-- @rho ... -->` marker verbatim, highlights it, and ships that.
    // The render's marker content must therefore equal the model's source
    // byte for byte — an escape (or any other drift) here would ship a
    // program that differs from the one this suite compiles.
    const html = renderGuideSections(GUIDE_SECTIONS, GUIDE_COPY.en);
    const markers = [...html.matchAll(/<pre class="code"(?: data-file="[^"]*")?><code><!-- @rho\n([\s\S]*?)\n--><\/code><\/pre>/g)].map(
      (match) => match[1],
    );
    const sources = [];
    for (const { card } of allCards()) {
      if (card.shape === "inline") sources.push(card.source);
      else if (card.shape === "project") sources.push(...card.files.map((file) => file.source));
    }
    assert.equal(markers.length, sources.length, "the render carries a different number of card markers than the model");
    for (let i = 0; i < sources.length; i++) {
      assert.equal(
        markers[i],
        sources[i],
        `card marker ${i} drifted from the model's source:\n--- rendered ---\n${markers[i]?.slice(0, 200)}\n--- model ---\n${sources[i]?.slice(0, 200)}`,
      );
    }
  });

  it("every prose-quoted number recomputes", async () => {
    const facts = new Map(GUIDE_FACTS.map((fact) => [fact.id, fact]));
    const want = (id) => {
      const fact = facts.get(id);
      assert.ok(fact !== undefined, `the fact table lost '${id}'`);
      return fact;
    };

    // flow: "the deep-recursion example sums one million numbers" — the
    // loop runs the million and the total is both the arithmetic truth and
    // the deep-recursion card's stated result.
    {
      const fact = want("flow.tailRecursion.sum");
      const run = await runCard("tail-sum.rho", `fn main() -> i32 {
  let mut total: i64 = 0;
  for i in 1..=1000000 {
    total += i as i64;
  }
  println(total);
  0
}`);
      assert.equal(run.stdout.trim(), String(fact.want), "one million numbers do not sum to the prose's figure");
      const card = allCards().find(({ card }) => card.shape === "example" && card.file === "tail-recursion.rho");
      assert.ok(card !== undefined, "the deep-recursion card left the guide");
      assert.equal(
        EXAMPLE_RUNS["tail-recursion.rho"].stdout.trim(),
        `sum(1..=1_000_000) = ${fact.want}`,
        "the deep-recursion card's recorded output disagrees with the recomputed sum",
      );
    }

    // variables: "literals may carry digit separators (8_000_000_000)" —
    // the literal checks against its type and prints its digits.
    {
      const fact = want("vars.digitSeparators.value");
      const run = await runCard("digits.rho", `fn main() -> i32 {
  let x: i64 = 8_000_000_000;
  println(x);
  0
}`);
      assert.equal(run.stdout.trim(), fact.text, "the digit-separated literal does not read as its digits");
    }

    // strings: the format spec's two readings of 2.675 and the fixed
    // window's edges.
    {
      const fact = want("strings.roundHalfAway.answer");
      const run = await runCard("round.rho", `import "std/fmt";
fn main() -> i32 {
  println(fmt.roundHalfAway(2.675, 2));
  0
}`);
      assert.equal(run.stdout.trim(), fact.text, "fmt.roundHalfAway(2.675, 2) is not the prose's answer");
    }
    {
      const fact = want("strings.formatSpec.binaryTruth");
      const run = await runCard("spec.rho", `fn main() -> i32 {
  println("\${2.675:.2}");
  0
}`);
      assert.equal(run.stdout.trim(), fact.text, "the template's binary truth is not the prose's figure");
    }
    {
      const fact = want("strings.exponentWindow.lowEdge");
      const run = await runCard("low.rho", `fn main() -> i32 {
  println(0.0001);
  0
}`);
      assert.equal(run.stdout.trim(), fact.text, "1e-4 does not print fixed");
    }
    {
      const fact = want("strings.exponentWindow.highEdge");
      const run = await runCard("high.rho", `fn main() -> i32 {
  println(1e15);
  0
}`);
      assert.equal(run.stdout.trim(), fact.text, "1e15 does not print fixed with its .0 carried");
    }

    // profiles: wasm32's whole space — the page count and the 4 GiB they
    // make (one page is 64 KiB, the wasm spec's page size).
    {
      const pages = want("profiles.wasm32.pages");
      const gib = want("profiles.wasm32.gib");
      const WASM_PAGE_BYTES = 65536;
      assert.equal(pages.want, WASM_PAGE_BYTES, "the prose's page count is not wasm32's page count");
      assert.equal(pages.want * WASM_PAGE_BYTES, gib.want * 1024 ** 3, "the page count does not make the prose's 4 GiB");
    }

    // modules: the units' host surfaces — the externs each namespace
    // declares, counted from the unit's source (the surface the prose
    // names) and, for the cheap units, from a compiled program's import
    // section (the externs that reach the module).
    const declCount = (file, ns) => {
      const text = readFileSync(file, "utf8");
      return [...text.matchAll(new RegExp(`^extern "${ns}" fn `, "gm"))].length;
    };
    const importCount = async (label, source, ns) => {
      const compiled = compile(source, {
        path: `/tmp/guide-corpus-${label}.rho`,
        resolve: diskResolver(),
        scopes: stdScopes(),
      });
      assert.equal(
        compiled.ok,
        true,
        `${label} does not compile:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
      );
      const mod = await WebAssembly.compile(compiled.wasm);
      return WebAssembly.Module.imports(mod).filter((imp) => imp.module === ns).length;
    };
    const UNITS = join(REPO, "packages", "std", "src");
    const LIBS = join(REPO, "packages", "rho-libs", "web", "src");
    {
      const fact = want("modules.clockExterns");
      assert.equal(declCount(join(UNITS, "clock.rho"), "rho_clock"), fact.want, "std/clock's rho_clock surface drifted");
      assert.equal(
        await importCount("clock", `import "std/clock";\nfn main() -> i32 { let t = clock.now(); let e = clock.epochMs(); 0 }`, "rho_clock"),
        fact.want,
        "a program reaching std/clock's whole host surface imports a different count",
      );
    }
    {
      const fact = want("modules.canvasExterns");
      assert.equal(declCount(join(LIBS, "canvas.rho"), "rho_canvas"), fact.want, "web/canvas's rho_canvas surface drifted");
    }
    {
      const fact = want("modules.securerandomExterns");
      assert.equal(declCount(join(UNITS, "securerandom.rho"), "rho_securerandom"), fact.want, "std/securerandom's surface drifted");
      assert.equal(
        await importCount("sr", `import "std/securerandom";\nfn main() -> i32 { let b = securerandom.secureBytes(4); b.len() }`, "rho_securerandom"),
        fact.want,
        "a program reaching std/securerandom's extern imports a different count",
      );
    }
    {
      const fact = want("modules.envExterns");
      assert.equal(declCount(join(UNITS, "env.rho"), "rho_env"), fact.want, "std/env's rho_env surface drifted");
      assert.equal(
        await importCount(
          "env",
          `import "std/env";\nfn main() -> i32 { let a = env.args(); let b = env.env("RHO_X"); let c = env.has("RHO_Y"); let d = env.envAll(); d.len() }`,
          "rho_env",
        ),
        fact.want,
        "a program reaching std/env's whole host surface imports a different count",
      );
    }
    {
      // The unit declares the poll and the registration; the exit handoff
      // rides the compiler's reserved core/raw intrinsic module, so the
      // reaching program's import section carries the namespace's third
      // function from there — the two counts are the two facts.
      const fact = want("modules.processExterns");
      assert.equal(declCount(join(UNITS, "process.rho"), "rho_process"), fact.want, "std/process's rho_process surface drifted");
      const reach = want("modules.processHostSurface");
      assert.equal(
        await importCount(
          "proc",
          `import "std/process";\nfn main() -> i32 { if process.cancelled() { process.exit(1); } process.onInterrupt(fn() => ()); 0 }`,
          "rho_process",
        ),
        reach.want,
        "a program reaching std/process's whole host surface imports a different count",
      );
    }
  });
});
