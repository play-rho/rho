/**
 * The docs pages' engine: every runnable code card.
 *
 * A card is a `<figure class="code-card">` in one of four shapes:
 * - `data-example="01-fibonacci.rho"` — a real file from `examples/`, whose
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
  loadCompiler,
  withExecution,
  type CompilerApi,
  type RunResult,
} from "@play-rho/playground/core";
import { DEFAULT_LIMIT_MS, runInWorker } from "./runner.js";
import { exampleTitle } from "./example-titles.js";
import { fetchStdUnit } from "./std-units.js";
import { attachCardTools } from "./card-tools.js";
import { wireApiDocCode } from "./api-doc-code.js";
import type { Copy } from "./i18n.js";
import {
  currentLang,
  initialLang,
  onLangChange,
  registerCopy,
  registerPageTitle,
  t,
  tf,
} from "./i18n.js";

let loading: Promise<CompilerApi> | undefined;

/** The compiler, loaded once. A failed load is retried on the next call. */
function compiler(): Promise<CompilerApi> {
  if (loading === undefined) {
    loading = loadCompiler(compilerUrl()).catch((error: unknown) => {
      loading = undefined;
      throw error;
    });
  }
  return loading;
}

/** Compile here, execute in a worker: a program that never returns cannot freeze the page. */
async function run(source: string): Promise<RunResult> {
  const compiled = compileProgram(await compiler(), source);
  return withExecution(
    compiled,
    compiled.ok ? await runInWorker(compiled.wasm, DEFAULT_LIMIT_MS, undefined, source) : undefined,
  );
}

/**
 * Compile a snippet together with the std units its imports name. The
 * units' sources load through the shared std-unit mapping (std-units.ts):
 * `data-needs` is authored in the first-class `std/<name>` spelling, the
 * shown source may carry any spelling the repo does, and the in-memory
 * keys stay the paths as written.
 */
async function runWithStd(source: string, needs: string[]): Promise<RunResult> {
  const files = new Map<string, string>([["main.rho", source]]);
  for (const unit of needs) {
    await fetchStdUnit(unit, files);
  }
  const project = compileProjectProgram(await compiler(), { files, main: "main.rho" });
  const compiled = project.outcome;
  return withExecution(
    compiled,
    compiled.ok ? await runInWorker(compiled.wasm, DEFAULT_LIMIT_MS, undefined, project.composite) : undefined,
  );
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
async function runProject(files: Map<string, string>): Promise<RunResult> {
  const project = compileProjectProgram(await compiler(), { files, main: "main.rho" });
  const compiled = project.outcome;
  return withExecution(
    compiled,
    compiled.ok ? await runInWorker(compiled.wasm, DEFAULT_LIMIT_MS, undefined, project.composite) : undefined,
  );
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

/** Show one run in a code card's output strip, printed lines included. */
function showRun(output: HTMLElement, result: RunResult): void {
  setDynamic(output, "");
  if (result.ok) {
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
    output.textContent = tf("card.stopped", { seconds: DEFAULT_LIMIT_MS / 1000 });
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
    let result: RunResult;
    if (projectFiles !== undefined) {
      result = await runProject(projectFiles);
    } else {
      const program = cardProgram(card);
      if (program === undefined) return undefined;
      const needs = (card.dataset["needs"] ?? "").split(/\s+/).filter((unit) => unit !== "");
      result = needs.length > 0 ? await runWithStd(program, needs) : await run(program);
    }
    cardResults.set(card, result);
    showRun(output, result);
    return result;
  } catch (error) {
    output.dataset.state = "error";
    setDynamic(output, tf("card.compilerError", { error: problem(error) }));
    return undefined;
  } finally {
    button.disabled = false;
  }
}

/**
 * Boot a docs page: register its copy, wire every card's Run button and the
 * language-sensitive headings, and warm the compiler once the page is done.
 * The React i18n provider owns the language state, `<html>` attributes and
 * the document title (through `titleKey`); this mount only feeds it.
 *
 * `loadZhBody` — on the bilingual-body pages (spec, spec/style, changelog)
 * — lazily imports the page's generated Chinese data module on the first
 * switch: the page's source fragment carries one `[data-lang-region]`
 * wrapper, and each language change swaps that region's content between
 * the shipped English markup and the imported variant — the same
 * `setDynamic` move the cards' output strips use, at body scale. The
 * swapped-in region's cards are wired fresh; a card's run result resets
 * with its language (the idle strip's copy is right for the new body).
 */
export function mountDocsPage(
  copy: Copy,
  titleKey: string,
  loadZhBody?: () => Promise<{ default: { body: string } }>,
): void {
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
      // static, computed at build time); idempotent, so the re-wire after a
      // language-region swap is safe.
      attachCardTools(card);
    }
    // The generated reference's doc-example code blocks (a doc run's fenced
    // rho block) carry their own copy buttons; idempotent, so a language
    // re-wire is safe.
    wireApiDocCode();
  };
  wireCards();

  const region = document.querySelector<HTMLElement>("[data-lang-region]");
  if (loadZhBody !== undefined && region !== null) {
    const english = region.innerHTML;
    const swapIn = (html: string): void => {
      cardResults.clear();
      region.innerHTML = html;
      wireCards();
    };
    let zhBody: string | undefined;
    onLangChange((lang) => {
      if (lang === "zh") {
        if (zhBody !== undefined) {
          swapIn(zhBody);
        } else {
          void loadZhBody()
            .then((module) => {
              zhBody = module.default.body;
              // A fast double switch could land back on English while the
              // import was in flight; only swap what is current.
              if (currentLang() === "zh") swapIn(zhBody);
            })
            .catch(() => undefined);
        }
      } else if (region.innerHTML !== english) {
        swapIn(english);
      }
    });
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
  // text from the unit's own header; the copy layer localizes them.
  const unitNodes = [...document.querySelectorAll<HTMLElement>("[data-std-unit]")];
  const renderUnits = (): void => {
    for (const node of unitNodes) {
      node.textContent = t(`std.unit.${node.dataset["stdUnit"] ?? ""}`);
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
 * see it. `expect` is the card's documented result (the `→ N` badge), so the
 * test can compare without re-deriving it.
 */
async function selftestCards(): Promise<void> {
  const cards: CardReport[] = [];
  for (const card of document.querySelectorAll<HTMLElement>("[data-example], [data-inline], [data-project]")) {
    await runCard(card);
    const output = card.querySelector<HTMLElement>(".run-output");
    cards.push({
      name: card.dataset["example"] ?? card.dataset["name"] ?? "",
      expect: card.querySelector<HTMLElement>(".card-expect")?.textContent ?? "",
      state: output?.dataset["state"] ?? "",
      output: output?.textContent ?? "",
    });
  }
  document.documentElement.dataset["selftest"] = JSON.stringify({ cards });
}
