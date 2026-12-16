/**
 * Engine of the landing page: the Run buttons under the code cards and the
 * benchmark table. Every card's program is read back from its own DOM (the
 * build placed the highlighted source there, so the page never needs a
 * second copy of the examples); the three benchmark programs ride the page
 * data the build generated. The compiler is not in this script; it is
 * loaded on first use from `compiler.js`, which sits next to this file.
 *
 * The React route mounts this engine once the frame is on the page
 * (app/page-frame.tsx); the i18n provider owns the language state and the
 * document title.
 */

import {
  compileProgram,
  compilerUrl,
  loadCompiler,
  withExecution,
  type CompilerApi,
  type RunResult,
} from "@play-rho/playground/core";
import { DEFAULT_LIMIT_MS, runInWorker } from "./runner.js";
import { attachCardTools } from "./card-tools.js";
import { LANDING_COPY } from "./landing-copy.js";
import {
  onLangChange,
  registerCopy,
  registerPageTitle,
  t,
  tf,
} from "./i18n.js";

/** One benchmark row's program, from the build's page data. */
interface BenchExample {
  file: string;
  program: string;
}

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
  return withExecution(compiled, compiled.ok ? await runInWorker(compiled.wasm, DEFAULT_LIMIT_MS, undefined, source) : undefined);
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

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`this page has no #${id}`);
  return node as T;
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

/** Show one run in a code card's output strip. */
function showRun(output: HTMLElement, result: RunResult): void {
  setDynamic(output, "");
  if (result.ok) {
    output.dataset.state = "done";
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
 * The program a card runs: the card's own code text, which the build
 * highlighted in place — reading it back yields exactly the source that is
 * shown, whichever card shape it is.
 */
function cardProgram(card: HTMLElement): string | undefined {
  return card.querySelector<HTMLElement>(".code code")?.textContent ?? undefined;
}

/** The latest result of each card, so a language switch can re-render them. */
const cardResults = new Map<HTMLElement, RunResult>();

async function runCard(card: HTMLElement): Promise<void> {
  const output = card.querySelector<HTMLElement>(".run-output");
  const button = card.querySelector<HTMLButtonElement>(".btn-run");
  const program = cardProgram(card);
  if (output === null || button === null || program === undefined) return;

  button.disabled = true;
  setDynamic(output, t("card.compiling"));
  output.dataset.state = "running";
  try {
    const result = await run(program);
    cardResults.set(card, result);
    showRun(output, result);
  } catch (error) {
    output.dataset.state = "error";
    setDynamic(output, tf("card.compilerError", { error: problem(error) }));
  } finally {
    button.disabled = false;
  }
}

function benchmarkRows(): HTMLTableRowElement[] {
  return [...document.querySelectorAll<HTMLTableRowElement>("tr[data-benchmark]")];
}

/** The latest benchmark result per row, for re-rendering after a switch. */
const benchResults = new Map<string, RunResult>();

function setField(row: HTMLTableRowElement, field: string, text: string): void {
  const cell = row.querySelector<HTMLElement>(`td[data-field="${field}"]`);
  if (cell !== null) {
    cell.textContent = text;
    cell.classList.remove("pending");
  }
}

function renderBenchmarkRow(row: HTMLTableRowElement, programs: Map<string, string>): void {
  const file = row.dataset["benchmark"];
  if (file === undefined) return;
  const result = benchResults.get(file);
  if (result === undefined) return;
  setField(row, "compile", ms(result.compileMs));
  setField(row, "bytes", kb(result.wasmBytes ?? 0));
  setField(row, "run", result.ok ? ms(result.runMs ?? 0) : "–");
  setField(
    row,
    "value",
    result.ok ? (result.value ?? "") : (result.runtimeError ?? tf("bench.missing")),
  );
  setField(row, "alive", result.ok ? String(result.liveObjects ?? "?") : "–");
}

export function mountLanding(bench: BenchExample[]): void {
  const programs = new Map<string, string>();
  for (const example of bench) {
    programs.set(example.file, example.program);
  }

  for (const card of document.querySelectorAll<HTMLElement>("[data-example], [data-inline]")) {
    card.querySelector(".btn-run")?.addEventListener("click", () => void runCard(card));
    // The card bar's copy button (the playground link beside it is static,
    // computed at build time).
    attachCardTools(card);
  }

  async function runBenchmarks(): Promise<void> {
    const button = byId<HTMLButtonElement>("run-benchmarks");
    const note = byId("bench-note");
    button.disabled = true;
    setDynamic(note, t("bench.working"));
    try {
      await compiler();
      for (const row of benchmarkRows()) {
        const file = row.dataset["benchmark"];
        const program = file === undefined ? undefined : programs.get(file);
        if (program === undefined) {
          setField(row, "value", t("bench.missing"));
          continue;
        }
        const result = await run(program);
        if (file !== undefined) benchResults.set(file, result);
        renderBenchmarkRow(row, programs);
      }
      setDynamic(note, t("bench.measured"));
    } catch (error) {
      setDynamic(note, tf("card.compilerError", { error: problem(error) }));
    } finally {
      button.disabled = false;
    }
  }

  byId("run-benchmarks").addEventListener("click", () => void runBenchmarks());
  registerCopy(LANDING_COPY);
  registerPageTitle("landing.title");

  // A language switch re-renders the dynamic results; the idle strips and
  // the static copy swap through data-i18n on their own.
  onLangChange(() => {
    for (const [card, result] of cardResults) {
      const output = card.querySelector<HTMLElement>(".run-output");
      if (output !== null) showRun(output, result);
    }
    for (const row of benchmarkRows()) renderBenchmarkRow(row, programs);
    const note = byId("bench-note");
    if (note.dataset["i18n"] === undefined && benchResults.size > 0) {
      setDynamic(note, t("bench.measured"));
    }
  });

  // Fetch the compiler once the page itself is done, so the first Run is instant.
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData !== true && "requestIdleCallback" in window) {
    requestIdleCallback(() => {
      compiler().catch(() => undefined);
    });
  }

  /**
   * `?selftest` runs every code card and the benchmarks without a click and
   * leaves a report on the `<html>` element. The site tests read it in a
   * real browser; visitors never see it.
   */
  async function selftest(): Promise<void> {
    const cards: Array<Record<string, string>> = [];
    for (const card of document.querySelectorAll<HTMLElement>("[data-example], [data-inline]")) {
      await runCard(card);
      const output = card.querySelector<HTMLElement>(".run-output");
      cards.push({
        file: card.dataset["example"] ?? card.dataset["name"] ?? "",
        state: output?.dataset["state"] ?? "",
        output: output?.textContent ?? "",
      });
    }
    await runBenchmarks();
    const table: Array<Record<string, string>> = benchmarkRows().map((row) => ({
      file: row.dataset["benchmark"] ?? "",
      ...Object.fromEntries(
        [...row.querySelectorAll<HTMLElement>("td[data-field]")].map((cell) => [
          cell.dataset["field"] ?? "",
          cell.textContent ?? "",
        ]),
      ),
    }));
    document.documentElement.dataset["selftest"] = JSON.stringify({
      cards,
      benchmarks: table,
      note: byId("bench-note").textContent ?? "",
    });
  }

  if (new URLSearchParams(window.location.search).has("selftest")) {
    void selftest();
  }
}
