/**
 * Page script of the landing page: the Run buttons under the code cards and
 * the benchmark table. The compiler is not in this script; it is loaded on
 * first use from `compiler.js`, which sits next to this file.
 */

import benchmarks from "examples:bench";
import examples from "examples:playground";
import {
  compileProgram,
  compilerUrl,
  loadCompiler,
  withExecution,
  type CompilerApi,
  type RunResult,
} from "@play-rho/playground";
import { DEFAULT_LIMIT_MS, runInWorker } from "./runner.js";

const programs = new Map<string, string>();
for (const example of [...examples, ...benchmarks]) {
  programs.set(example.file, example.program);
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
  return withExecution(compiled, compiled.ok ? await runInWorker(compiled.wasm) : undefined);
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

/** Show one run in a code card's output strip. */
function showRun(output: HTMLElement, result: RunResult): void {
  output.replaceChildren();
  if (result.ok) {
    output.dataset.state = "done";
    output.append(
      el("span", "value", `main() → ${result.value ?? ""}`),
      el(
        "span",
        "detail",
        `${kb(result.wasmBytes ?? 0)} wasm · compiled in ${ms(result.compileMs)} · ran in ${ms(result.runMs ?? 0)}`,
      ),
    );
  } else if (result.noMain === true) {
    output.dataset.state = "error";
    output.textContent = "This program does not define a main function.";
  } else if (result.runtimeError !== undefined) {
    output.dataset.state = "error";
    output.textContent = `Runtime error: ${result.runtimeError}`;
  } else if (result.timedOut === true) {
    output.dataset.state = "error";
    output.textContent = `Stopped: the program did not finish within ${DEFAULT_LIMIT_MS / 1000} seconds.`;
  } else {
    output.dataset.state = "error";
    output.textContent = result.diagnostics.length === 0 ? "The program did not compile." : "";
  }
  if (result.diagnostics.length > 0) {
    const list = el("ul", "issue-list", "");
    for (const diagnostic of result.diagnostics) {
      const item = el("li", "", "");
      item.append(
        el("span", "where", `${diagnostic.line}:${diagnostic.col}`),
        el("span", "", `${diagnostic.severity}: ${diagnostic.message}`),
      );
      list.append(item);
    }
    output.append(list);
  }
}

async function runCard(card: HTMLElement): Promise<void> {
  const file = card.dataset["example"];
  const output = card.querySelector<HTMLElement>(".run-output");
  const button = card.querySelector<HTMLButtonElement>(".btn-run");
  const program = file === undefined ? undefined : programs.get(file);
  if (output === null || button === null || program === undefined) return;

  button.disabled = true;
  output.dataset.state = "running";
  output.textContent = "Compiling…";
  try {
    showRun(output, await run(program));
  } catch (error) {
    output.dataset.state = "error";
    output.textContent = `The compiler could not be loaded: ${problem(error)}`;
  } finally {
    button.disabled = false;
  }
}

function benchmarkRows(): HTMLTableRowElement[] {
  return [...document.querySelectorAll<HTMLTableRowElement>("tr[data-benchmark]")];
}

async function runBenchmarks(): Promise<void> {
  const button = byId<HTMLButtonElement>("run-benchmarks");
  const note = byId("bench-note");
  button.disabled = true;
  note.textContent = "Compiling and running…";
  try {
    await compiler();
    for (const row of benchmarkRows()) {
      const file = row.dataset["benchmark"];
      const program = file === undefined ? undefined : programs.get(file);
      const set = (field: string, text: string): void => {
        const cell = row.querySelector<HTMLElement>(`td[data-field="${field}"]`);
        if (cell !== null) {
          cell.textContent = text;
          cell.classList.remove("pending");
        }
      };
      if (program === undefined) {
        set("value", "program missing");
        continue;
      }
      const result = await run(program);
      set("compile", ms(result.compileMs));
      set("bytes", kb(result.wasmBytes ?? 0));
      set("run", result.ok ? ms(result.runMs ?? 0) : "–");
      set("value", result.ok ? (result.value ?? "") : (result.runtimeError ?? "did not finish"));
      set("alive", result.ok ? String(result.liveObjects ?? "?") : "–");
    }
    note.textContent = "Measured just now in this browser, on this device.";
  } catch (error) {
    note.textContent = `The compiler could not be loaded: ${problem(error)}`;
  } finally {
    button.disabled = false;
  }
}

for (const card of document.querySelectorAll<HTMLElement>("[data-example]")) {
  card.querySelector(".btn-run")?.addEventListener("click", () => void runCard(card));
}
byId("run-benchmarks").addEventListener("click", () => void runBenchmarks());

// Fetch the compiler once the page itself is done, so the first Run is instant.
const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
if (connection?.saveData !== true && "requestIdleCallback" in window) {
  requestIdleCallback(() => {
    compiler().catch(() => undefined);
  });
}

/**
 * `?selftest` runs every code card and the benchmarks without a click and
 * leaves a report on the `<html>` element. The site tests read it in a real
 * browser; visitors never see it.
 */
async function selftest(): Promise<void> {
  const cards: Array<Record<string, string>> = [];
  for (const card of document.querySelectorAll<HTMLElement>("[data-example]")) {
    await runCard(card);
    const output = card.querySelector<HTMLElement>(".run-output");
    cards.push({
      file: card.dataset["example"] ?? "",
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
