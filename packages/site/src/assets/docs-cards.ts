/**
 * The docs pages' engine: every runnable code card.
 *
 * A card is a `<figure class="code-card">` in one of four shapes:
 * - `data-example="fibonacci.rho"` — a real file from `examples/`, whose
 *   highlighted source the build placed in the card (and which the build
 *   refuses to show unless the file exists);
 * - `data-inline` — the card's own code text, highlighted in place by the
 *   build;
 * - either of those plus `data-needs="std/json ..."` — the snippet imports
 *   one or more std units, whose real sources the build copied next to the
 *   page assets; the card compiles as a project over them;
 * - `data-project` — a multi-file card: several `<pre class="code"
 *   data-file="main.rho">` panes, each the highlighted source of one file
 *   of the project; the card compiles them together with `main.rho` as the
 *   root, the way the CLI compiles a directory.
 *
 * In every shape the card's own DOM carries the whole program: reading the
 * code element's `.textContent` back yields exactly the shown source, so
 * this script never needs a second copy of the examples as data.
 *
 * The compiler is not in this script; it loads on first use from
 * `compiler.js`, exactly like the landing page. A `?selftest` query runs
 * every card without a click and leaves a report on `<html>`.
 *
 * The page route's React component mounts this engine once the frame is on
 * the page (app/page-frame.tsx); the i18n provider owns the language state
 * and the document title, so this module only registers its copy layer,
 * wires the cards, and re-renders its own dynamic results on a switch.
 */

import {
  compileProjectProgram,
  compileProgram,
  compilerUrl,
  jspiAvailable,
  loadCompiler,
  withExecution,
  type CompilerApi,
  type RunResult,
} from "@play-rho/playground/core";
import {
  COMPILE_LIMIT_MS,
  DOWNLOAD_LIMIT_MS,
  RUN_LIMIT_MS,
  DownloadCapError,
  compileOverrunsCeiling,
  runInWorker,
  runInteractiveInWorker,
  withDownloadCap,
} from "./runner.js";
import { exampleTitle } from "./example-titles.js";
import { fetchStdUnit } from "./std-units.js";
import { attachCardTools } from "./card-tools.js";
import { wireApiDocCode } from "./api-doc-code.js";
import type { Copy } from "./i18n.js";
import {
  initialLang,
  onLangChange,
  registerCopy,
  registerPageTitle,
  t,
  tf,
} from "./i18n.js";

let loading: Promise<CompilerApi> | undefined;

/**
 * The compiler, loaded once, under the engine download's named ceiling: a
 * card whose engine download breaches `DOWNLOAD_LIMIT_MS` gets the
 * download-cap message instead of a card that waits forever. The load
 * itself is shared and retried (a failed load is retried on the next
 * call); the ceiling races per call, so each Run gets its own window.
 */
function compiler(): Promise<CompilerApi> {
  if (loading === undefined) {
    loading = loadCompiler(compilerUrl()).catch((error: unknown) => {
      loading = undefined;
      throw error;
    });
  }
  return withDownloadCap(() => loading!, DOWNLOAD_LIMIT_MS);
}

/** A card's run result, carrying the compile ceiling's verdict: a compile
 * that finished over `COMPILE_LIMIT_MS` reports the compile-cap message
 * and the run never starts (the page-thread compile cannot be preempted
 * mid-flight — the ceiling is the checked measurement). */
type CardRunResult = RunResult & { compileOverran?: boolean };

/** How one run gets its stdin: the pre-filled form's bytes (`input`) or the
 * terminal line the visitor types into (`onLine`, the JSPI flavor). */
interface RunOptions {
  fsFiles?: Record<string, string>;
  input?: Uint8Array<ArrayBufferLike> | undefined;
  onLine?: (printed: string) => Promise<string | null>;
}

/**
 * The compile ceiling's verdict, applied to a finished compile: an
 * over-ceiling compile answers a failed outcome carrying `compileOverran`,
 * and the run never starts — the compile-cap message is the ceiling's own
 * copy, distinct from a run timeout's. (The page-thread compile cannot be
 * preempted mid-flight; the ceiling is the checked measurement.)
 */
function overCeiling(compiled: CardRunResult): boolean {
  return compiled.ok && compileOverrunsCeiling(compiled.compileMs);
}

/** Compile here, execute in a worker: a program that never returns cannot freeze the page. */
async function run(source: string, opts: RunOptions = {}): Promise<CardRunResult> {
  const compiled = compileProgram(await compiler(), source);
  if (compiled.ok && overCeiling(compiled as CardRunResult)) {
    return { ok: false, diagnostics: compiled.diagnostics, compileMs: compiled.compileMs, compileOverran: true };
  }
  const ran = compiled.ok
    ? opts.onLine !== undefined
      ? runInteractiveInWorker(compiled.wasm, RUN_LIMIT_MS, {
          onLine: opts.onLine,
          source,
          ...(opts.fsFiles !== undefined ? { fsFiles: opts.fsFiles } : {}),
        })
      : runInWorker(compiled.wasm, RUN_LIMIT_MS, opts.input, source, opts.fsFiles)
    : undefined;
  return withExecution(compiled, await ran) as CardRunResult;
}

/**
 * Compile a snippet together with the std units its imports name. The
 * units' sources load through the shared std-unit mapping (std-units.ts):
 * `data-needs` is authored in the first-class `std/<name>` spelling, the
 * shown source may carry any spelling the repo does, and the in-memory
 * keys stay the paths as written. `fsFiles` seeds the in-memory file root
 * (the card's `data-fs-input`), so a file-reading card runs against the
 * same bytes here that `rho run` answers over its own root.
 */
async function runWithStd(source: string, needs: string[], opts: RunOptions = {}): Promise<CardRunResult> {
  const files = new Map<string, string>([["main.rho", source]]);
  for (const unit of needs) {
    await fetchStdUnit(unit, files);
  }
  const project = compileProjectProgram(await compiler(), { files, main: "main.rho", declaredPackages: files });
  const compiled = project.outcome;
  if (compiled.ok && overCeiling(compiled as CardRunResult)) {
    return { ok: false, diagnostics: compiled.diagnostics, compileMs: compiled.compileMs, compileOverran: true };
  }
  const ran = compiled.ok
    ? opts.onLine !== undefined
      ? runInteractiveInWorker(compiled.wasm, RUN_LIMIT_MS, {
          onLine: opts.onLine,
          source: project.composite,
          ...(opts.fsFiles !== undefined ? { fsFiles: opts.fsFiles } : {}),
        })
      : runInWorker(compiled.wasm, RUN_LIMIT_MS, opts.input, project.composite, opts.fsFiles)
    : undefined;
  return withExecution(compiled, await ran) as CardRunResult;
}

/**
 * The files of a `data-project` card: each pane's `data-file` name paired
 * with the code element's text — exactly the sources the card shows.
 */
function cardProjectFiles(card: HTMLElement): Map<string, string> | undefined {
  const panes = [...card.querySelectorAll<HTMLPreElement>("pre.code[data-file]")];
  if (panes.length === 0) return undefined;
  const files = new Map<string, string>();
  for (const pane of panes) {
    const name = pane.dataset["file"] ?? "";
    const code = pane.querySelector("code");
    if (name !== "" && code !== null) files.set(name, code.textContent ?? "");
  }
  return files;
}

/** Compile a multi-file card as one project, `main.rho` the root. */
async function runProject(files: Map<string, string>, opts: RunOptions = {}): Promise<CardRunResult> {
  const project = compileProjectProgram(await compiler(), { files, main: "main.rho", declaredPackages: files });
  const compiled = project.outcome;
  if (compiled.ok && overCeiling(compiled as CardRunResult)) {
    return { ok: false, diagnostics: compiled.diagnostics, compileMs: compiled.compileMs, compileOverran: true };
  }
  const ran = compiled.ok
    ? opts.onLine !== undefined
      ? runInteractiveInWorker(compiled.wasm, RUN_LIMIT_MS, { onLine: opts.onLine, source: project.composite })
      : runInWorker(compiled.wasm, RUN_LIMIT_MS, opts.input, project.composite)
    : undefined;
  return withExecution(compiled, await ran) as CardRunResult;
}

/**
 * The interactive lesson's two doors.
 *
 * `lessonInput` is the pre-filled form's bytes, exactly as the visitor sees
 * them (the fallback door — the whole of stdin served as one chunk, then
 * end of input). `askTerminal` is the JSPI door: it shows the card's
 * terminal line — the program's output so far riding beside it — and
 * resolves with the line the visitor submits (no trailing newline; the
 * shim adds it, so the bytes the program reads are identical to the
 * form's) or null when they press EOF, closing stdin.
 *
 * The `?selftest` walk answers every ask itself: once with the card's own
 * sample line (the `data-stdin` attribute — the same string the form
 * pre-fills, minus its newline), then end of input. That is the
 * byte-equivalence the Chrome leg pins: the lesson runs both ways, the
 * program reads the same bytes either way.
 */
function lessonInput(card: HTMLElement): Uint8Array | undefined {
  if (card.dataset["stdin"] === undefined) return undefined;
  const form = card.querySelector<HTMLTextAreaElement>("textarea.stdin-form");
  return new TextEncoder().encode(form?.value ?? "");
}

/** Set by the `?selftest` walk; the terminal answers with the sample. */
let selftestActive = false;

function askTerminal(card: HTMLElement, printed: string): Promise<string | null> {
  const line = card.querySelector<HTMLElement>(".stdin-line");
  const input = card.querySelector<HTMLInputElement>("input.stdin-input");
  const output = card.querySelector<HTMLElement>(".run-output");
  const eof = card.querySelector<HTMLButtonElement>(".stdin-eof");
  if (line === null || input === null) return Promise.resolve(null);
  // The prompt the program already printed shows on the strip, then the
  // terminal line opens under it.
  if (output !== null && printed !== "") setDynamic(output, printed);
  line.hidden = false;
  if (selftestActive) {
    // The walk's answer: the sample line once, then end of input — the
    // same bytes the pre-filled form carries.
    line.hidden = true;
    return Promise.resolve(card.dataset["stdin"] ?? null);
  }
  input.value = "";
  input.focus();
  return new Promise<string | null>((resolve) => {
    const done = (value: string | null): void => {
      input.removeEventListener("keydown", onKey);
      eof?.removeEventListener("click", onEof);
      line.hidden = true;
      resolve(value);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Enter") {
        event.preventDefault();
        done(input.value);
      }
    };
    const onEof = (): void => done(null);
    input.addEventListener("keydown", onKey);
    eof?.addEventListener("click", onEof);
  });
}

const ms = (value: number): string => `${value.toFixed(2)} ms`;
const kb = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

const problem = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Show dynamic content in a container that carries a `data-i18n` idle text:
 * the attribute has to go, or the next language switch would overwrite the
 * content with the idle string.
 */
function setDynamic(container: HTMLElement, text: string): void {
  container.removeAttribute("data-i18n");
  container.removeAttribute("data-i18n-html");
  container.textContent = text;
}

/** Show one run in a code card's output strip, printed lines included.
 * The three named caps each show their own copy: the compile ceiling's
 * verdict rides the result (`compileOverran`), the run ceiling's is the
 * `timedOut` branch, and the engine download's arrives as the caught
 * `DownloadCapError` in `runCard`. */
function showRun(output: HTMLElement, result: CardRunResult): void {
  setDynamic(output, "");
  if (result.compileOverran === true) {
    output.dataset.state = "error";
    output.textContent = tf("card.cap.compile", { seconds: COMPILE_LIMIT_MS / 1000 });
  } else if (result.ok) {
    output.dataset.state = "done";
    if (result.printed !== undefined && result.printed !== "") {
      output.append(el("span", "printed", result.printed.endsWith("\n") ? result.printed : `${result.printed}\n`));
    }
    output.append(
      el("span", "value", `main() → ${result.value ?? ""}`),
      el(
        "span",
        "detail",
        tf("card.detail", {
          wasm: kb(result.wasmBytes ?? 0),
          compile: ms(result.compileMs),
          run: ms(result.runMs ?? 0),
        }),
      ),
    );
  } else if (result.noMain === true) {
    output.dataset.state = "error";
    output.textContent = t("card.noMain");
  } else if (result.runtimeError !== undefined) {
    output.dataset.state = "error";
    output.textContent = tf("card.runtimeError", { error: result.runtimeError });
  } else if (result.timedOut === true) {
    output.dataset.state = "error";
    output.textContent = tf("card.stopped", { seconds: RUN_LIMIT_MS / 1000 });
  } else {
    output.dataset.state = "error";
    output.textContent = result.diagnostics.length === 0 ? t("card.noCompile") : "";
  }
  if (result.diagnostics.length > 0) {
    const list = el("ul", "issue-list", "");
    for (const diagnostic of result.diagnostics) {
      const item = el("li", "", "");
      item.append(
        el("span", "where", `${diagnostic.line}:${diagnostic.col}`),
        el(
          "span",
          "",
          `${diagnostic.severity === "warning" ? t("common.warning") : t("common.error")}: ${diagnostic.message}`,
        ),
      );
      list.append(item);
    }
    output.append(list);
  }
}

/**
 * The program a card runs: the code element's text, which is the example
 * file's source (the build placed it there) or the inline card's own code,
 * highlighted in place — either way exactly the source that is shown.
 */
function cardProgram(card: HTMLElement): string | undefined {
  return card.querySelector<HTMLElement>(".code code")?.textContent ?? undefined;
}

/** The latest result of each card, so a language switch can re-render them. */
const cardResults = new Map<HTMLElement, RunResult>();

/** The latest verdict of each quiz, so a language switch can re-render them. */
const quizVerdicts = new Map<HTMLElement, boolean>();

/**
 * Wire the page's quizzes: each choice button grades its click against the
 * keyed answers the page route passed in (from the typed block model — the
 * answer never rode the HTML). The verdict line reads the shared copy, so
 * a language switch rewrites it like every other dynamic strip.
 */
function wireQuizzes(quizzes: Record<string, number> | undefined): void {
  if (quizzes === undefined || Object.keys(quizzes).length === 0) return;
  for (const quiz of document.querySelectorAll<HTMLElement>("figure.quiz-card[data-quiz]")) {
    const id = quiz.dataset["quiz"] ?? "";
    const answer = quizzes[id];
    if (answer === undefined) continue;
    const verdict = quiz.querySelector<HTMLElement>(".quiz-verdict");
    if (verdict === null) continue;
    for (const choice of quiz.querySelectorAll<HTMLButtonElement>(".quiz-choice")) {
      choice.addEventListener("click", () => {
        const pick = Number(choice.dataset["choice"]);
        const right = pick === answer;
        quizVerdicts.set(quiz, right);
        verdict.dataset.state = right ? "right" : "wrong";
        setDynamic(verdict, t(right ? "quiz.right" : "quiz.wrong"));
      });
    }
  }
}

async function runCard(card: HTMLElement): Promise<RunResult | undefined> {
  const output = card.querySelector<HTMLElement>(".run-output");
  const button = card.querySelector<HTMLButtonElement>(".btn-run");
  if (output === null || button === null) return undefined;

  button.disabled = true;
  setDynamic(output, t("card.compiling"));
  output.dataset.state = "running";
  try {
    const projectFiles =
      card.dataset["project"] !== undefined ? cardProjectFiles(card) : undefined;
    // The card's seeded file root (`data-fs-input` names the bytes of
    // input.txt, the one file the file-seam examples open): the run binds
    // the in-memory preview1 root over it, so the card answers here exactly
    // what the same program answers under `rho run` over the same file.
    const fsInput = card.dataset["fsInput"];
    const fsFiles = fsInput === undefined ? undefined : { "input.txt": fsInput };
    let result: RunResult;
    if (projectFiles !== undefined) {
      result = await runProject(projectFiles);
    } else {
      const program = cardProgram(card);
      if (program === undefined) return undefined;
      const needs = (card.dataset["needs"] ?? "").split(/\s+/).filter((unit) => unit !== "");
      // The interactive lesson's door. Where the engine carries the JSPI
      // pair the run suspends at readLine() and the terminal line opens;
      // everywhere else the pre-filled form's bytes ride the run as one
      // chunk — the program reads the same bytes either way.
      const opts: RunOptions = {};
      if (fsFiles !== undefined) opts.fsFiles = fsFiles;
      if (card.dataset["stdin"] !== undefined && jspiAvailable()) {
        opts.onLine = (printed) => askTerminal(card, printed);
      } else {
        opts.input = lessonInput(card);
      }
      result = needs.length > 0 ? await runWithStd(program, needs, opts) : await run(program, opts);
    }
    cardResults.set(card, result);
    showRun(output, result);
    return result;
  } catch (error) {
    output.dataset.state = "error";
    if (error instanceof DownloadCapError) {
      // The engine download's named ceiling: the download-cap message, the
      // ceiling's own copy — a slow or hung fetch is not a compile error
      // and not a run timeout.
      setDynamic(output, tf("card.cap.download", { seconds: DOWNLOAD_LIMIT_MS / 1000 }));
    } else {
      setDynamic(output, tf("card.compilerError", { error: problem(error) }));
    }
    return undefined;
  } finally {
    button.disabled = false;
  }
}

/**
 * Boot a docs page: register its copy, wire every card's Run button and the
 * language-sensitive headings, and warm the compiler once the page is done.
 * `quizzes`, when given, is the page's quiz answers keyed in code (the
 * guide passes its model's); the verdict strips grade against it. The
 * React i18n provider owns the language state, `<html>` attributes and
 * the document title (through `titleKey`); this mount only feeds it.
 */
export function mountDocsPage(copy: Copy, titleKey: string, quizzes?: Record<string, number>): void {
  registerCopy(copy);
  registerPageTitle(titleKey);

  const wireCards = (): void => {
    // Every card gets the copy affordance, the runnable ones included; the
    // deliberately static cards (a manifest snippet, a pipeline diagram, a
    // tool's before/after output) have no Run button in their bar and stay
    // copy-only — the same rule the interop page's generated-output cards
    // follow.
    for (const card of document.querySelectorAll<HTMLElement>("figure.code-card")) {
      if (card.matches("[data-example], [data-inline], [data-project]")) {
        card.querySelector(".btn-run")?.addEventListener("click", () => void runCard(card));
      }
      // The card bar's copy button (the playground link beside it is
      // static, computed at build time).
      attachCardTools(card);
    }
    // The generated reference's doc-example code blocks (a doc run's fenced
    // rho block) carry their own copy buttons.
    wireApiDocCode();
  };
  wireCards();
  wireQuizzes(quizzes);

  // The interactive lesson's doors: where the engine carries the JSPI pair
  // the terminal line takes over and the pre-filled form steps aside;
  // where it does not, the form stays and the terminal never opens.
  if (jspiAvailable()) {
    for (const box of document.querySelectorAll<HTMLElement>("figure.code-card .stdin-box")) {
      box.hidden = true;
    }
  }

  // The examples gallery's headings carry the file's own English title in
  // the HTML (the build wrote it from the example's `// title:` header);
  // the switch swaps in the localized one (and back).
  const titleNodes = [...document.querySelectorAll<HTMLElement>("[data-example-title]")];
  const renderTitles = (lang: Parameters<typeof exampleTitle>[2]): void => {
    for (const node of titleNodes) {
      const file = node.dataset["exampleTitle"] ?? "";
      node.textContent = exampleTitle(file, node.textContent ?? "", lang);
    }
  };
  renderTitles(initialLang());

  // The std page's unit taglines: the generated HTML carries the English
  // text from the unit's own header; the copy layer localizes them. The
  // libraries' pages' cards carry the same shape under data-lib-unit, the
  // keys reading lib.tagline.<pkg>/<module> (LIBS_COPY).
  const unitNodes = [...document.querySelectorAll<HTMLElement>("[data-std-unit]")];
  const libUnitNodes = [...document.querySelectorAll<HTMLElement>("[data-lib-unit]")];
  const renderUnits = (): void => {
    for (const node of unitNodes) {
      node.textContent = t(`std.unit.${node.dataset["stdUnit"] ?? ""}`);
    }
    for (const node of libUnitNodes) {
      node.textContent = t(`lib.tagline.${node.dataset["libUnit"] ?? ""}`);
    }
  };
  renderUnits();

  // A language switch re-renders the dynamic results; the idle strips and
  // the static copy swap through data-i18n on their own.
  onLangChange((lang) => {
    renderTitles(lang);
    renderUnits();
    for (const [card, result] of cardResults) {
      const output = card.querySelector<HTMLElement>(".run-output");
      if (output !== null) showRun(output, result);
    }
    for (const [quiz, right] of quizVerdicts) {
      const verdict = quiz.querySelector<HTMLElement>(".quiz-verdict");
      if (verdict !== null) setDynamic(verdict, t(right ? "quiz.right" : "quiz.wrong"));
    }
  });

  // Fetch the compiler once the page itself is done, so the first Run is instant.
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData !== true && "requestIdleCallback" in window) {
    requestIdleCallback(() => {
      compiler().catch(() => undefined);
    });
  }

  if (new URLSearchParams(window.location.search).has("selftest")) {
    void selftestCards();
  }
}

/** One card's line of the `?selftest` report. */
interface CardReport {
  name: string;
  expect: string;
  state: string;
  output: string;
}

/**
 * `?selftest` runs every card in document order and leaves a report on the
 * `<html>` element. The site tests read it in a real browser; visitors never
 * see it. `expect` is the card's documented result — the exact stdout the
 * `data-expect` attribute carries (an example card's recorded run; a
 * hand-authored card's stated output) — so the test can compare the run's
 * printed bytes without re-deriving them.
 */
async function selftestCards(): Promise<void> {
  const cards: CardReport[] = [];
  // The walk answers the interactive lesson's asks itself — once with the
  // card's sample line, then end of input — so the JSPI flavor runs
  // deterministically in the browser leg.
  selftestActive = true;
  for (const card of document.querySelectorAll<HTMLElement>("[data-example], [data-inline], [data-project]")) {
    await runCard(card);
    const output = card.querySelector<HTMLElement>(".run-output");
    cards.push({
      name: card.dataset["example"] ?? card.dataset["name"] ?? "",
      expect: card.dataset["expect"] ?? "",
      state: output?.dataset["state"] ?? "",
      output: output?.textContent ?? "",
    });
  }
  document.documentElement.dataset["selftest"] = JSON.stringify({ cards });
}
