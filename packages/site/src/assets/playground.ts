/**
 * Page script of the playground. The compiler is loaded from `compiler.js`
 * next to this file: it highlights the editor and checks the program as the
 * visitor types. Programs themselves run in a worker (see `runner.ts`), so
 * one that never returns cannot freeze the page.
 */

import examples from "examples:playground";
import {
  attachEditor,
  compileProgram,
  compilerUrl,
  createLanguageService,
  highlightToHtml,
  loadCompiler,
  locateDiagnostics,
  programFromUrl,
  urlWithProgram,
  withExecution,
  type CompilerApi,
  type Editor,
  type LanguageService,
  type LocatedDiagnostic,
  type RunResult,
} from "@play-rho/playground";
import { attachLanguageUi, type LanguageUi } from "./lang-ui.js";
import { attachOutlineUi, type OutlineUi } from "./outline.js";
import { DEFAULT_LIMIT_MS, runInWorker } from "./runner.js";

/** How long after the last keystroke the program is checked. */
const CHECK_DELAY_MS = 250;

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`this page has no #${id}`);
  return node as T;
}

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

const ms = (value: number): string => `${value.toFixed(2)} ms`;
const kb = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
const problem = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const editorBox = byId("editor");
const code = byId<HTMLElement>("editor-code");
const textarea = byId<HTMLTextAreaElement>("editor-input");
const select = byId<HTMLSelectElement>("example");
const fileName = byId("file-name");
const runButton = byId<HTMLButtonElement>("run");
const formatButton = byId<HTMLButtonElement>("format");
const renameButton = byId<HTMLButtonElement>("rename");
const downloadButton = byId<HTMLButtonElement>("download");
const output = byId("output");
const diagnosticsList = byId<HTMLElement>("diagnostics");
const outlineBody = byId<HTMLElement>("outline");
const shareLink = byId<HTMLInputElement>("share-link");
const copyButton = byId<HTMLButtonElement>("copy");
const status = byId("status");

const backdrop = code.parentElement;
if (backdrop === null) throw new Error("the editor needs a <pre> behind its <textarea>");
const editor: Editor = attachEditor(textarea, backdrop);

/**
 * Program input (stdin): the bytes a program's read_line() calls receive,
 * served as one chunk followed by end of input. It sits in the bar just above
 * the Run button, styled like the example select.
 */
const stdin = document.createElement("textarea");
stdin.id = "stdin";
stdin.rows = 1;
stdin.placeholder = "program input (stdin)";
stdin.setAttribute("aria-label", "Program input (stdin)");
stdin.spellcheck = false;
stdin.autocapitalize = "off";
stdin.autocomplete = "off";
stdin.style.cssText = [
  "flex: 0 1 220px",
  "min-height: 37px",
  "max-height: 120px",
  "padding: 6px 10px",
  "border: 1px solid var(--border)",
  "border-radius: 8px",
  "background: var(--panel)",
  "color: var(--text)",
  "font: inherit",
  "font-size: 0.93rem",
  "line-height: 1.4",
  "resize: none",
  "overflow: auto",
  "outline: none",
].join("; ");
runButton.parentElement?.insertBefore(stdin, runButton);

/** The textarea's bytes, or undefined when the visitor left it empty. */
function stdinBytes(): Uint8Array | undefined {
  if (stdin.value === "") return undefined;
  return new TextEncoder().encode(stdin.value);
}

const programs = new Map<string, string>();
for (const example of examples) {
  programs.set(example.file, example.program);
  const option = el("option", "", example.title);
  option.value = example.file;
  select.append(option);
}

let api: CompilerApi | undefined;
let loading: Promise<CompilerApi> | undefined;
/** The language services (completions, hover, diagnostics) on the editor's text. */
let service: LanguageService | undefined;
let langUi: LanguageUi | undefined;
/** The outline panel beside the editor, fed from the same analysis pass. */
let outlineUi: OutlineUi | undefined;
/** The example whose unmodified program is in the editor, if there is one. */
let currentFile: string | undefined;
/** Number of the latest run; the results of an older run are dropped. */
let latestRun = 0;
let checkTimer: number | undefined;
let lastWasm: Uint8Array | undefined;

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

/** True when the editor still shows an example exactly as shipped. */
function isPristineExample(source: string): boolean {
  return currentFile !== undefined && programs.get(currentFile) === source;
}

/** Put the program in the address bar, so the page URL is a share link. */
function setShare(source: string | undefined): void {
  shareLink.value = urlWithProgram(window.location.href, source);
  window.history.replaceState(null, "", shareLink.value);
}

function showDiagnostics(diagnostics: LocatedDiagnostic[]): void {
  langUi?.updateDiagnostics(editor.getText(), diagnostics);
  diagnosticsList.replaceChildren();
  diagnosticsList.classList.toggle("is-empty", diagnostics.length === 0);
  if (diagnostics.length === 0) {
    diagnosticsList.textContent = "No diagnostics.";
  } else {
    for (const diagnostic of diagnostics) {
      const item = el("li", "", "");
      const jump = el("button", diagnostic.severity === "warning" ? "is-warning" : "", "");
      jump.type = "button";
      jump.title = "Show in the editor";
      jump.append(
        el("span", "where", `${diagnostic.line}:${diagnostic.col}`),
        el("span", "", `${diagnostic.severity}: ${diagnostic.message}`),
      );
      jump.addEventListener("click", () => editor.revealRange(diagnostic.start, diagnostic.end));
      item.append(jump);
      diagnosticsList.append(item);
    }
  }
  // The outline reads the same analysis the diagnostics came from: the
  // service caches by source, so this never runs a second pass.
  outlineUi?.update(editor.getText());
}

function setBusy(busy: boolean): void {
  runButton.disabled = busy;
  runButton.textContent = busy ? "Running…" : "Run";
}

/** The ready message the status line returns to after a transient note. */
let readyStatus = status.textContent ?? "";
let statusTimer: number | undefined;

/** A short-lived note in the status line — never a browser alert. */
function flashStatus(text: string): void {
  status.textContent = text;
  window.clearTimeout(statusTimer);
  statusTimer = window.setTimeout(() => {
    status.textContent = readyStatus;
  }, 3200);
}

/**
 * Format the editor's program in place. The formatter refuses programs it
 * cannot reformat without moving a comment (and ones that do not parse):
 * those leave the text alone, and the note says so — a comment is never
 * dropped. The caret is kept where it was, approximately, by clamping it
 * into the formatted text.
 */
function formatProgram(): void {
  if (service === undefined) return;
  const source = editor.getText();
  const formatted = service.format(source);
  if (formatted === undefined) {
    flashStatus(
      "Left unchanged: the program does not parse, or a comment sits where the formatter would have to move it.",
    );
    return;
  }
  if (formatted === source) {
    flashStatus("Already formatted.");
    textarea.focus();
    return;
  }
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  editor.setText(formatted);
  textarea.focus();
  textarea.setSelectionRange(Math.min(start, formatted.length), Math.min(end, formatted.length));
  // Feeding the change through the usual input path refreshes the
  // diagnostics, the outline and the share link exactly like typing does.
  textarea.dispatchEvent(new Event("input"));
}

function show(result: RunResult): void {
  output.classList.remove("is-empty", "is-error");
  output.replaceChildren();
  if (result.ok) {
    // What the program printed comes first, then what main() returned.
    if (result.printed !== undefined) {
      output.append(el("span", "printed", result.printed.endsWith("\n") ? result.printed : `${result.printed}\n`));
    }
    output.append(
      el("span", "value", `main() → ${result.value ?? ""}\n`),
      el(
        "span",
        "detail",
        `${kb(result.wasmBytes ?? 0)} wasm · compiled in ${ms(result.compileMs)} · ran in ${ms(result.runMs ?? 0)} · ${result.liveObjects ?? 0} objects alive`,
      ),
    );
  } else if (result.noMain === true) {
    output.classList.add("is-empty");
    output.textContent = "This program does not define a main function.";
  } else if (result.runtimeError !== undefined) {
    output.classList.add("is-error");
    output.textContent = `Runtime error: ${result.runtimeError}`;
  } else if (result.timedOut === true) {
    output.classList.add("is-error");
    output.textContent = `Stopped: the program did not finish within ${DEFAULT_LIMIT_MS / 1000} seconds.`;
  } else {
    output.classList.add("is-error");
    output.textContent =
      result.diagnostics.length === 0
        ? "The program did not compile."
        : "The program does not compile. See the diagnostics.";
  }
  showDiagnostics(result.diagnostics);
}

/** Compile the editor's program here and run it in a worker. */
async function run(): Promise<void> {
  const source = editor.getText();
  const id = ++latestRun;
  setBusy(true);
  try {
    const compiled = compileProgram(await compiler(), source);
    const result = withExecution(
      compiled,
      compiled.ok ? await runInWorker(compiled.wasm, DEFAULT_LIMIT_MS, stdinBytes()) : undefined,
    );
    if (id !== latestRun) return;
    lastWasm = result.wasm;
    downloadButton.disabled = lastWasm === undefined;
    show(result);
    // The address bar is the share link, so it must carry what was just run.
    setShare(isPristineExample(source) ? undefined : source);
  } catch (error) {
    if (id !== latestRun) return;
    output.classList.add("is-error");
    output.textContent = `The compiler could not be loaded: ${problem(error)}`;
  } finally {
    if (id === latestRun) setBusy(false);
  }
}

/** Show an example and run it. Resolves when that run is over. */
function showExample(file: string): Promise<void> {
  const example = examples.find((candidate) => candidate.file === file);
  if (example === undefined) return Promise.resolve();
  currentFile = example.file;
  fileName.textContent = example.file;
  editor.setText(example.program);
  setShare(undefined);
  return run();
}

/** Type-check without running: safe to do on every keystroke. */
function check(): void {
  if (service === undefined) return;
  const source = editor.getText();
  const diagnostics = service.diagnostics(source);
  if (source !== editor.getText()) return; // the visitor kept typing
  showDiagnostics(diagnostics);
  setShare(isPristineExample(source) ? undefined : source);
}

function checkSoon(): void {
  window.clearTimeout(checkTimer);
  checkTimer = window.setTimeout(check, CHECK_DELAY_MS);
}

// ---- Wiring ----

select.addEventListener("change", () => void showExample(select.value));
runButton.addEventListener("click", () => void run());
formatButton.addEventListener("click", formatProgram);
renameButton.addEventListener("click", () => langUi?.startRename());

textarea.addEventListener("input", () => {
  if (currentFile !== undefined) {
    currentFile = undefined;
    fileName.textContent = select.value === "shared" ? "shared program" : "edited program";
  }
  checkSoon();
});

textarea.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault();
    void run();
  } else if (event.altKey && event.shiftKey && event.code === "KeyF") {
    // Alt+Shift+F formats, the usual editor chord. The rename box keeps its
    // own keys: it sits in the editor box's capture phase and closes first.
    event.preventDefault();
    formatProgram();
  }
});

stdin.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault();
    void run();
  }
});

downloadButton.addEventListener("click", () => {
  if (lastWasm === undefined) return;
  const url = URL.createObjectURL(new Blob([new Uint8Array(lastWasm)], { type: "application/wasm" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "rho-program.wasm";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
});

copyButton.addEventListener("click", async () => {
  shareLink.select();
  let label = "Select all, then copy";
  try {
    await navigator.clipboard.writeText(shareLink.value);
    label = "Copied";
  } catch {
    // Clipboard access needs a secure context; the selected text can still be copied by hand.
  }
  copyButton.textContent = label;
  window.setTimeout(() => {
    copyButton.textContent = "Copy";
  }, 1500);
});

const loadStart = performance.now();
status.textContent = "Loading the compiler…";
void compiler().then(
  (loaded) => {
    api = loaded;
    service = createLanguageService(loaded);
    langUi = attachLanguageUi(editorBox, textarea, service);
    outlineUi = attachOutlineUi(outlineBody, textarea, service, editor);
    editor.setHighlighter((source) => highlightToHtml(loaded, source));
    editorBox.classList.add("is-highlighted");
    formatButton.disabled = false;
    renameButton.disabled = false;
    readyStatus = `rho ${loaded.VERSION} · compiler ready ${ms(performance.now() - loadStart)} after page start`;
    status.textContent = readyStatus;
    check();
  },
  (error: unknown) => {
    status.textContent = `The compiler could not be loaded: ${problem(error)}`;
  },
);

const shared = programFromUrl(window.location.href);
if (shared !== undefined) {
  const option = el("option", "", "Shared program");
  option.value = "shared";
  select.append(option);
  select.value = "shared";
  fileName.textContent = "shared program";
  editor.setText(shared);
  setShare(shared);
  void run();
} else if (examples[0] !== undefined) {
  void showExample(examples[0].file);
}

/**
 * `?selftest` exercises the page the way a visitor would and leaves a report
 * on the `<html>` element for the site tests to read in a real browser.
 */
async function selftest(): Promise<void> {
  await compiler().catch(() => undefined);
  const runs: Array<Record<string, string>> = [];
  for (const example of examples) {
    select.value = example.file;
    await showExample(example.file);
    runs.push({
      file: example.file,
      output: output.textContent ?? "",
      diagnostics: diagnosticsList.textContent ?? "",
    });
  }

  // Type into the editor the way a keyboard does, then run.
  const typeAndRun = async (source: string): Promise<Record<string, string>> => {
    editor.setText(source);
    textarea.dispatchEvent(new Event("input"));
    await run();
    return { output: output.textContent ?? "", diagnostics: diagnosticsList.textContent ?? "" };
  };
  const typed = await typeAndRun('fn main() -> i32 {\n  let x: i32 = "text";\n  x\n}\n');
  const trap = await typeAndRun("fn main() -> i32 {\n  7 / 0\n}\n");
  const timeout = await typeAndRun(
    "fn main() -> i32 {\n  let mut keepGoing = true;\n  let mut n = 0;\n  while keepGoing {\n    n += 1;\n  }\n  n\n}\n",
  );

  // Language services: squiggly underlines under the diagnostics, a
  // Ctrl+Space completion popup with the locals of the position, and hover.
  const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitFor = async (holds: () => boolean, timeoutMs = 3000): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (holds()) return true;
      await delay(50);
    }
    return false;
  };
  const errorProgram = 'fn main() -> i32 {\n  let x: i32 = "text";\n  x\n}\n';
  editor.setText(errorProgram);
  textarea.dispatchEvent(new Event("input"));
  await run();
  await waitFor(() => document.querySelectorAll(".editor-diag span").length > 0);
  const squiggles = document.querySelectorAll(".editor-diag span").length;
  const caret = errorProgram.indexOf("  x\n") + 3;
  textarea.setSelectionRange(caret, caret);
  textarea.dispatchEvent(
    new KeyboardEvent("keydown", { key: " ", code: "Space", ctrlKey: true, bubbles: true, cancelable: true }),
  );
  const popupNode = document.querySelector(".completion");
  const completion = {
    open: popupNode !== null && !(popupNode as HTMLElement).hidden,
    count: popupNode?.querySelectorAll(".completion-item").length ?? 0,
    first: popupNode?.querySelector(".completion-label")?.textContent ?? "",
  };
  textarea.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
  const language = {
    squiggles,
    completion,
    closedAfterEscape: popupNode !== null && (popupNode as HTMLElement).hidden,
    hover: service?.hover(errorProgram, 1, 5)?.contents ?? "",
    localInScope: (service?.completions(errorProgram, 2, 7) ?? []).some((item) => item.label === "x"),
  };

  document.documentElement.dataset["selftest"] = JSON.stringify({
    examples: runs,
    typed,
    trap,
    timeout,
    language,
    highlighted:
      editorBox.classList.contains("is-highlighted") && code.textContent === `${editor.getText()}\n`,
    shared: programFromUrl(shareLink.value) === editor.getText(),
    status: status.textContent,
  });
}

if (new URLSearchParams(window.location.search).has("selftest")) {
  void selftest();
}
