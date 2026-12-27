/**
 * Engine of the playground, mounted by the page's React route once the
 * frame is on the page. The page is an IDE (ide-shell.ts owns the regions'
 * shape: the sidebar's collapsible sections, the bottom panel's tabs, the
 * two resizable separators, the status bar); the editor is CodeMirror 6
 * (from @play-rho/playground) and stays the dominant region. The compiler
 * is loaded from `compiler.js` next to this file and drives everything: it
 * colors the editor through its own lexer and checks the program as the
 * visitor types. Programs themselves run in a worker (see `runner.ts`), so
 * one that never returns cannot freeze the page.
 *
 * The page's regions render as static markup in the page's own fragment;
 * this engine owns them from the mount on — React never touches the
 * fragment after the first render, so the imperative updates stand. The
 * modules the sidebar shows (the Explorer's three trees: the project's
 * files, the examples — single files and whole projects — and the std
 * library's units; the Outline; the Tools), the Tests tab's suite rows and
 * the tools the panel shows (Output, Problems, Input, Exports, Module)
 * are views over this file's state; the shell never reads them and the
 * engine never moves pixels. The editor's own actions (Format, Rename and
 * a Run shortcut) live in the editor itself: the hover toolbar and the
 * right-click context menu this engine builds over the editor. The worker
 * and its time limit are unchanged from the hand-rolled build.
 */

import {
  attachCodeMirrorEditor,
  attachExportsPanel,
  attachFixStrip,
  attachPlaygroundDebugger,
  autocompletion,
  checkProjectProgram,
  compileProgram,
  compilerUrl,
  compileProjectProgram,
  createLanguageService,
  debugGutter,
  downloadWasm,
  invalidFileNameReason,
  keymap,
  lintGutter,
  loadCompiler,
  programFromUrl,
  readWasmSections,
  rhoCompletionSource,
  rhoHoverTooltip,
  rhoOccurrences,
  rhoSignatureHelp,
  setDiagnostics,
  summarizeWasmSections,
  tokenSpansOf,
  urlWithProgram,
  withExecution,
  type CompilerApi,
  type CompileOutcome,
  type DebugCompileOutcome,
  type DebuggerStrings,
  type Editor,
  type LanguageService,
  type LocatedDiagnostic,
  type PlaygroundDebugger,
  type ProjectCheckOutcome,
  type ResumeMode,
  type RunResult,
  type ServiceTextEdit,
} from "@play-rho/playground";
import { attachLanguageUi, type LanguageUi } from "./lang-ui.js";
import { attachOutlineUi, type OutlineUi } from "./outline.js";
import { attachIdeShell, type IdeShell } from "./ide-shell.js";
import { exampleTitle } from "./example-titles.js";
import {
  planStdImports,
  STD_UNITS,
  stdImportsOf,
  type StdFetchFailure,
} from "./std-units.js";
import { loadStdSources } from "./std-embed.js";
import { STD_CAPABILITIES } from "../../app/data/generated/std-capabilities";
import { runExportInWorker } from "./export-runner.js";
import { RUN_LIMIT_MS, runInWorker } from "./runner.js";
import { spawnRhoWorkerPool, type RhoWorkerPool } from "@play-rho/runtime";
import { detectMedia, renderMedia, resetMediaView, trailingText } from "./pg-media.js";
import {
  base64Transport,
  sniffMediaKind,
  STDIN_FILE_MAX_BYTES,
  type MediaFileKind,
} from "./stdin-file.js";
import { PG_COPY } from "./pg-copy.js";
import {
  initialLang,
  onLangChange,
  registerCopy,
  registerPageTitle,
  t,
  tf,
} from "./i18n.js";

/** How long after the last keystroke the program is checked. */
const CHECK_DELAY_MS = 250;

/** One example of the dropdown, from the build's page data. */
interface PlaygroundExample {
  file: string;
  program: string;
  title?: string;
}

/**
 * One multi-file example project, from the build's page data: the files
 * keyed by their import-visible paths (a src/ module rides its own name, a
 * path dependency's modules ride `<dependency>/<rest>`), the entry's key,
 * and the project's display name and title.
 */
interface PlaygroundExampleProject {
  name: string;
  title?: string;
  entry: string;
  files: Record<string, string>;
}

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

/**
 * A std prepare failure, phrased in the page's language: the planner's
 * structured fields (kind, close suggestions) go through the copy layer, so
 * the language switch re-renders these lines like every other dynamic
 * panel; a failure without structure shows its plain-English message.
 */
function stdFailureText(failure: StdFetchFailure): string {
  if (failure.kind === "notStd") return tf("pg.std.notStd", { unit: failure.unit });
  if (failure.kind === "loadFailed") {
    const base = tf("pg.std.loadFailed", { unit: failure.unit });
    const close = failure.close ?? [];
    return close.length > 0 ? base + tf("pg.std.close", { close: close.join(", ") }) : base;
  }
  return failure.message;
}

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

/**
 * The std layer the project resolve reads under the tabs: every unit under
 * its one canonical key, `std/<stem>.rho` — the candidate the law probes
 * for a first-class `import "std/<stem>";` (a unit's own sibling imports
 * probe bare spellings, which the resolver joins against the importing
 * unit's directory onto the same key). The candidate law wants one answer
 * per probe, so every key is `.rho`-formed and a project tab of the same
 * name keeps precedence (`files` is consulted first by the resolver).
 */
function stdLayerOf(sources: Record<string, string>): Map<string, string> {
  const layer = new Map<string, string>();
  for (const [stem, source] of Object.entries(sources)) {
    // std's own record keys stay bare stems; a @rho-libs record keys its
    // import route (`binary/io`). The canonical key is the route's `.rho`
    // form either way — the candidate the resolver probes.
    const key = stem.includes("/") ? `${stem}.rho` : `std/${stem}.rho`;
    if (!layer.has(key)) layer.set(key, source);
  }
  return layer;
}

/** Mount the whole playground onto the page's shells. */
export function mountPlayground(examples: PlaygroundExample[], projects: PlaygroundExampleProject[] = []): void {
  // The IDE shell's regions (ide-shell.ts owns their shape: sidebar width,
  // panel height, the sections' open states and the active tab, all
  // persisted).
  const appRoot = byId("pg-app");
  const sidebar = byId("pg-sidebar");
  const sideSplit = byId("pg-side-split");
  const panelTabsBox = byId("panel-tabs");
  const panelViewsBox = byId<HTMLElement>("pg-lower").querySelector<HTMLElement>(".pg-panel-views")!;

  // The workbench.
  const editorBox = byId("editor");
  const fileName = byId("file-name");
  const runButton = byId<HTMLButtonElement>("run");
  const formatButton = byId<HTMLButtonElement>("format-tb");
  const shareButton = byId<HTMLButtonElement>("share-tb");
  const downloadButton = byId<HTMLButtonElement>("download");
  const downloadSideButton = byId<HTMLButtonElement>("download-side");

  // The sidebar's module views.
  const fileTree = byId<HTMLElement>("file-tree");
  const explorerAdd = byId<HTMLButtonElement>("explorer-add");
  const exampleList = byId<HTMLElement>("example-list");
  const stdList = byId<HTMLElement>("std-list");
  const stdFilter = byId<HTMLInputElement>("std-filter");

  // The bottom panel's views.
  const output = byId("output");
  const diagnosticsList = byId<HTMLElement>("diagnostics");
  const outlineBody = byId<HTMLElement>("outline");
  const exportsBody = byId<HTMLElement>("exports");
  const moduleBody = byId<HTMLElement>("module");
  const testsList = byId<HTMLElement>("tests");
  const testsRunAll = byId<HTMLButtonElement>("tests-run-all");

  // The tools section and the status bar.
  const shareLink = byId<HTMLInputElement>("share-link");
  const copyButton = byId<HTMLButtonElement>("copy");
  const wrapToggle = byId<HTMLInputElement>("wrap-toggle");
  const status = byId("status");

  const shell: IdeShell = attachIdeShell({
    root: appRoot,
    sidebar,
    sideSplit,
    panel: byId("pg-lower"),
    panelSplit: byId("pg-split"),
    panelTabs: panelTabsBox,
    panelViews: panelViewsBox,
    panelClose: byId("panel-close"),
    sidebarToggle: byId("tb-sidebar"),
    panelToggle: byId("tb-panel"),
    problemsToggle: byId("problems-toggle"),
    backdrop: byId("pg-backdrop"),
  });

  // The sidebar's collapsible pieces: three sections, and the Explorer's
  // three groups. The shell owns the state (the chevron's aria-expanded,
  // the is-open class, the persisted choice); the engine only registers.
  for (const name of ["explorer", "outline", "tools"]) {
    const header = byId(`pg-sec-${name}`).querySelector<HTMLElement>(".pg-sec-toggle");
    if (header !== null) shell.registerSection(name, header, true);
  }
  for (const name of ["project", "examples", "std"]) {
    const header = document.querySelector<HTMLElement>(`.pg-xgroup[data-group="${name}"] .pg-xgroup-toggle`);
    if (header !== null) shell.registerSection(name, header, true);
  }

  /**
   * Program input (stdin): the bytes a program's readLine() calls receive,
   * served as one chunk followed by end of input. The panel sits below the
   * editor in the page's own fragment (an input belongs to the code it
   * feeds); the engine reads and relabels it. The panel's label row carries
   * the file half: Load file (or a drop onto the panel) hands a visitor's
   * image or audio file to the program through the same stdin — as base64
   * text, per stdin-file.ts's transport — and the mode hint names which
   * half is live.
   */
  const stdin = byId<HTMLTextAreaElement>("stdin");
  stdin.spellcheck = false;
  stdin.autocapitalize = "off";
  stdin.autocomplete = "off";
  const stdinBox = byId("stdin-box");
  const stdinLoadButton = byId<HTMLButtonElement>("stdin-load");
  const stdinFile = byId<HTMLInputElement>("stdin-file");
  const stdinMode = byId("stdin-mode");
  const stdinClear = byId<HTMLButtonElement>("stdin-clear");

  /** The visitor's loaded file, while stdin is in file mode. */
  let loadedFile: { name: string; size: number; kind: MediaFileKind; transport: string } | undefined;

  /** Put the strip in text mode: the textarea is the input again. */
  function clearFile(): void {
    loadedFile = undefined;
    renderStdinMode();
  }

  /**
   * Adopt a visitor's file as the stdin payload. Returns the refusal reason
   * (over the size cap) or undefined when it loaded; the kind sniff is a
   * display hint only — no format is refused, the program decides what the
   * bytes are.
   */
  function adoptFile(name: string, bytes: Uint8Array): string | undefined {
    if (bytes.length > STDIN_FILE_MAX_BYTES) {
      return tf("pg.stdin.tooBig", { size: kb(bytes.length), cap: kb(STDIN_FILE_MAX_BYTES) });
    }
    loadedFile = {
      name,
      size: bytes.length,
      kind: sniffMediaKind(bytes),
      transport: base64Transport(bytes),
    };
    renderStdinMode();
    return undefined;
  }

  /** The strip's mode hint and controls, from the loaded-file state. */
  function renderStdinMode(): void {
    if (loadedFile === undefined) {
      stdin.disabled = false;
      stdinClear.hidden = true;
      stdinBox.classList.remove("has-file");
      stdinMode.textContent = t("pg.stdin.mode.text");
      stdinMode.setAttribute("data-i18n", "pg.stdin.mode.text");
      stdinMode.removeAttribute("title");
    } else {
      stdin.disabled = true;
      stdinClear.hidden = false;
      stdinBox.classList.add("has-file");
      stdinMode.removeAttribute("data-i18n");
      const kind = loadedFile.kind === "" ? "" : tf(`pg.stdin.kind.${loadedFile.kind}`);
      const text = tf("pg.stdin.mode.file", {
        name: loadedFile.name,
        size: kb(loadedFile.size),
        kind,
      });
      stdinMode.textContent = text;
      // The hint ellipsizes to its share of the row; the hover title
      // carries the whole line (plain text, so it cannot inject).
      stdinMode.setAttribute("title", text);
    }
  }

  stdinLoadButton.addEventListener("click", () => stdinFile.click());
  stdinFile.addEventListener(
    "change",
    () => {
      const file = stdinFile.files?.[0];
      // The value clears either way, so picking the same file again fires.
      stdinFile.value = "";
      if (file === undefined) return;
      void file.arrayBuffer().then(
        (buffer) => {
          const refusal = adoptFile(file.name, new Uint8Array(buffer));
          if (refusal !== undefined) flashStatus(refusal);
        },
        (error: unknown) => flashStatus(tf("pg.stdin.readFailed", { error: problem(error) })),
      );
    },
  );
  stdinClear.addEventListener("click", clearFile);

  // A drop onto the strip loads the way the picker does; the dragover cue
  // is the one visual affordance the textarea itself can't carry.
  stdinBox.addEventListener("dragover", (event) => {
    event.preventDefault();
    stdinBox.classList.add("is-dragover");
  });
  stdinBox.addEventListener("dragleave", () => stdinBox.classList.remove("is-dragover"));
  stdinBox.addEventListener("drop", (event) => {
    event.preventDefault();
    stdinBox.classList.remove("is-dragover");
    const file = event.dataTransfer?.files?.[0];
    if (file === undefined) return;
    void file.arrayBuffer().then(
      (buffer) => {
        const refusal = adoptFile(file.name, new Uint8Array(buffer));
        if (refusal !== undefined) flashStatus(refusal);
      },
      (error: unknown) => flashStatus(tf("pg.stdin.readFailed", { error: problem(error) })),
    );
  });

  const editor: Editor = attachCodeMirrorEditor(editorBox, { ariaLabel: t("pg.file.source") });

  // ---- The debugger ----

  /**
   * The playground debugger over the same editor: gutter breakpoints (the
   * debug tables' statement ranges decide what arms), a stopped-line wash,
   * and the Debugger tab's controls/call-stack/locals — driven by the shared
   * `DebugSession` the rho-dap adapter drives, over the page's own debuggee
   * worker (debug-worker.ts, bundled next to this module like run-worker
   * is). The debuggee parks in `Atomics.wait`, which browsers only offer a
   * cross-origin-isolated page (COOP/COEP response headers): without
   * `SharedArrayBuffer` the toggle refuses honestly and the page runs
   * the plain build. The toggle gates the instrumented build — off, Run
   * compiles the plain module, byte for byte.
   */
  const debugPanel = byId("debug-panel");
  const debugToggle = byId<HTMLInputElement>("debug-toggle");
  const debugStrings = (): DebuggerStrings => ({
    pausedAt: (fn, line, col) => tf("pg.debug.pausedAt", { fn, line, col }),
    running: t("pg.debug.running"),
    finished: (exit) => tf("pg.debug.finished", { exit }),
    failed: (error) => tf("pg.debug.failed", { error }),
    stoppedByVisitor: t("pg.debug.stoppedByVisitor"),
    timedOut: (seconds) => tf("pg.debug.timedOut", { seconds }),
    stackHeading: t("pg.debug.stackHeading"),
    localsHeading: t("pg.debug.localsHeading"),
    continue: t("pg.debug.continue"),
    stepOver: t("pg.debug.stepOver"),
    stepIn: t("pg.debug.stepIn"),
    stepOut: t("pg.debug.stepOut"),
    stop: t("pg.debug.stop"),
    unverifiedNote: (count) => tf("pg.debug.unverified", { count }),
  });
  /** The debuggee worker, where the environment can park one at all. */
  const debugWorker = (): Worker => new Worker(new URL("./debug-worker.ts", import.meta.url), { type: "module" });
  const debugAvailable =
    typeof Worker !== "undefined" && typeof SharedArrayBuffer !== "undefined";

  const debugGutters = debugGutter(editor.view);
  debugGutters.onToggle((line) => debug.toggleLine(line));

  const debug: PlaygroundDebugger = attachPlaygroundDebugger({
    editor,
    gutter: debugGutters,
    panel: debugPanel,
    makeWorker: debugAvailable ? debugWorker : undefined,
    limitMs: RUN_LIMIT_MS,
    compileDebug: compileForDebug,
    stdin: () => stdinBytes(),
    showFile: (file, line) => {
      if (files.has(file)) switchToFile(file);
      const source = files.get(file) ?? editor.getText();
      const lineStart = source
        .split("\n")
        .slice(0, Math.max(0, line - 1))
        .reduce((sum, row) => sum + row.length + 1, 0);
      editor.setSelection(lineStart, lineStart, { focus: false });
    },
    onStop: () => {
      // A park is the debugger's moment: show its tab (an open panel keeps
      // the visitor's tab otherwise).
      shell.openPanel("debug");
    },
    onFinished: onDebugFinished,
    activeFile: () => activeFile,
    flash: flashStatus,
    strings: debugStrings(),
  });


  // ---- The editor's status strip (the rewrite plan's editor deltas) ----

  // The quiet line above the result panel: where the caret is, the indent
  // width, the compiler version and the last run's time. Out of the
  // accessibility tree (the editor conveys the caret); re-rendered on
  // caret moves, compiler load, runs and language switches.
  const editorStatus = byId("editor-status");
  let caretLine = 1;
  let caretCol = 1;
  let compilerVersion: string | undefined;
  let lastRunTime: string | undefined;
  function renderEditorStatus(): void {
    const parts: string[] = [
      tf("pg.info.caret", { line: caretLine, col: caretCol }),
      t("pg.info.tab"),
    ];
    if (compilerVersion !== undefined) parts.push(tf("pg.info.version", { version: compilerVersion }));
    if (lastRunTime !== undefined) parts.push(tf("pg.info.lastrun", { time: lastRunTime }));
    setDynamic(editorStatus, parts.join(" · "));
  }
  editor.onCaretMove(() => {
    const before = editor.getText().slice(0, editor.selection().start);
    const lines = before.split("\n");
    caretLine = lines.length;
    caretCol = (lines[lines.length - 1]?.length ?? 0) + 1;
    renderEditorStatus();
  });
  renderEditorStatus();

  // ---- The editor's own tools: hover toolbar and right-click menu ----

  /**
   * Format and Rename are editor actions, so they live in the editor, not
   * in the page's action bar: a small toolbar fades in over the editor's
   * top-right corner while the pointer (or the focus) rests there, and a
   * right-click opens a context menu at the pointer. Run rides the hover
   * toolbar as a shortcut; the page's ONE Run button stays in the action
   * bar. Keyboard visitors keep the chords — F2 renames, Alt+Shift+F (or
   * the save chord Ctrl/Cmd+S) formats, Ctrl/Cmd+Enter runs — which the
   * menus' items name at the point of use, so the page needs no separate
   * help block.
   */

  /** True once the language service is up: Format and Rename need it. */
  let formatReady = false;

  const svgIcon = {
    run: '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4.2 2.6v10.8a.6.6 0 0 0 .9.5l8.3-5.4a.6.6 0 0 0 0-1L5.1 2.1a.6.6 0 0 0-.9.5z" fill="currentColor"/></svg>',
    format:
      '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M9.3 1.8 5 6.1l4.9 4.9 4.3-4.3a1.2 1.2 0 0 0 0-1.7l-3.2-3.2a1.2 1.2 0 0 0-1.7 0z" fill="currentColor"/><path d="M4.2 7 1.4 9.8a1.2 1.2 0 0 0 0 1.7l3.1 3.1a1.2 1.2 0 0 0 1.7 0L9 11.9z" fill="currentColor" opacity="0.55"/><path d="m12.6 9.4.6 1.5 1.5.6-1.5.6-.6 1.5-.6-1.5-1.5-.6 1.5-.6z" fill="currentColor"/></svg>',
  };

  const hoverRun = document.createElement("button");
  hoverRun.type = "button";
  hoverRun.className = "pg-hover-btn pg-hover-run";
  hoverRun.innerHTML = svgIcon.run;
  const hoverFormat = document.createElement("button");
  hoverFormat.type = "button";
  hoverFormat.className = "pg-hover-btn pg-hover-format";
  hoverFormat.innerHTML = svgIcon.format;
  hoverFormat.disabled = true;

  const hoverBox = document.createElement("div");
  hoverBox.className = "pg-editor-hover";
  hoverBox.append(hoverFormat, hoverRun);
  editorBox.append(hoverBox);

  /** The hover toolbar's accessible names, in the page's language. */
  function renderHoverLabels(): void {
    const runTitle = t("pg.hover.run.title");
    const formatTitle = t("pg.format.title");
    hoverRun.setAttribute("aria-label", runTitle);
    hoverRun.setAttribute("title", runTitle);
    hoverFormat.setAttribute("aria-label", formatTitle);
    hoverFormat.setAttribute("title", formatTitle);
  }
  renderHoverLabels();

  hoverRun.addEventListener("click", () => void run());
  hoverFormat.addEventListener("click", formatProgram);

  /**
   * The right-click context menu: the editor's own actions, each with its
   * chord. Built fresh on every open, so the labels always answer in the
   * page's current language and the items carry the live disabled state.
   */
  const menuBox = document.createElement("div");
  menuBox.className = "pg-menu";
  menuBox.setAttribute("role", "menu");
  menuBox.hidden = true;
  editorBox.append(menuBox);

  const closeEditorMenu = (): void => {
    if (menuBox.hidden) return;
    menuBox.hidden = true;
    menuBox.replaceChildren();
  };

  /** The open menu's anchor, so a language switch re-renders it in place. */
  let menuAnchor = { x: 0, y: 0 };

  const openEditorMenu = (x: number, y: number): void => {
    menuAnchor = { x, y };
    menuBox.replaceChildren();
    for (const item of [
      {
        key: "pg.format",
        chord: "Alt+Shift+F",
        titleKey: "pg.format.title",
        action: formatProgram,
        enabled: formatReady,
      },
      {
        key: "pg.rename",
        chord: "F2",
        titleKey: "pg.rename.title",
        action: () => langUi?.startRename(),
        enabled: formatReady,
      },
    ]) {
      const itemButton = document.createElement("button");
      itemButton.type = "button";
      itemButton.className = "pg-menu-item";
      itemButton.setAttribute("role", "menuitem");
      itemButton.setAttribute("title", t(item.titleKey));
      itemButton.disabled = !item.enabled;
      itemButton.append(
        el("span", "pg-menu-label", t(item.key)),
        el("kbd", "pg-menu-kbd", item.chord),
      );
      itemButton.addEventListener("click", () => {
        closeEditorMenu();
        item.action();
      });
      menuBox.append(itemButton);
    }
    menuBox.hidden = false;
    // Position at the pointer, clamped into the viewport (the menu is
    // measured after the content is in, so the clamp sees the real size).
    const width = menuBox.offsetWidth;
    const height = menuBox.offsetHeight;
    menuBox.style.left = `${Math.max(4, Math.min(x, window.innerWidth - width - 4))}px`;
    menuBox.style.top = `${Math.max(4, Math.min(y, window.innerHeight - height - 4))}px`;
  };

  // Right-click on the editor opens the menu; the caret moves to the
  // pointer first, so Rename names the symbol the visitor clicked on.
  editorBox.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    const pointer = { x: event.clientX, y: event.clientY };
    const pos = editor.view.posAtCoords(pointer);
    if (pos !== null) editor.setSelection(pos, pos, { focus: false });
    openEditorMenu(pointer.x, pointer.y);
  });
  // One honest way out per surface: any click outside, Escape, a scroll or
  // a resize closes the menu (capture listeners, so nothing eats them).
  document.addEventListener("mousedown", (event) => {
    if (!menuBox.contains(event.target as Node)) closeEditorMenu();
  }, true);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeEditorMenu();
  }, true);
  window.addEventListener("scroll", closeEditorMenu, true);
  window.addEventListener("resize", closeEditorMenu);

  onLangChange(() => {
    renderHoverLabels();
    if (!menuBox.hidden) openEditorMenu(menuAnchor.x, menuAnchor.y);
  });

  onLangChange((lang) => {
    const label = t("pg.stdin", lang);
    stdin.placeholder = label;
    stdin.setAttribute("aria-label", label);
    editor.view.contentDOM.setAttribute("aria-label", t("pg.file.source", lang));
    renderStdinMode();
  });

  // ---- The project's files (the tab strip) ----

  const tabsBox = byId("file-tabs");
  /** The root file a project starts with; every example lives here. */
  const MAIN_FILE = "main.rho";

  /**
   * The small multi-file project behind the tabs: file name → source, the root
   * file whose `main` runs, and the tab the editor currently shows. A single
   * file — the playground's whole history — is the project with one entry, so
   * the single-file paths stay exactly what they were; a second tab turns
   * Run's compile into a project compile (`compileProjectProgram`), whose
   * imports resolve across the tabs the same way the CLI resolves a project.
   */
  const files = new Map<string, string>();
  let mainFile = MAIN_FILE;
  let activeFile = MAIN_FILE;
  /** True while the + control has turned into the inline new-file input. */
  let addingFile = false;
  /**
   * The toolchain's embedded std sources (std-embed.ts), once a std import
   * loaded them: the whole library, keyed by stem. `stdLayer` is the
   * path-keyed view of the same data the project resolve consults under the
   * tabs, and `stdImported` holds the stems the project actually reaches —
   * the units whose surfaces the language services offer (completions after
   * `json.`, the auto-imports) without any of them becoming a tab.
   */
  let stdSources: Record<string, string> | undefined;
  let stdLayer: Map<string, string> | undefined;
  const stdImported = new Set<string>();

  /** The editor's text is the active file's text: keep the map in step. */
  function syncActiveFile(): void {
    files.set(activeFile, editor.getText());
  }

  /** The root file's current source: what Run compiles and the share link carries. */
  function mainSource(): string {
    return files.get(mainFile) ?? editor.getText();
  }

  /** True when the editor still shows an example exactly as shipped. */
  function isPristineExample(): boolean {
    return currentFile !== undefined && programs.get(currentFile) === mainSource();
  }

  /** Replace the whole project with one file: what an example (or a shared program) loads. */
  function resetProject(source: string): void {
    files.clear();
    files.set(MAIN_FILE, source);
    mainFile = MAIN_FILE;
    activeFile = MAIN_FILE;
    editor.setText(source);
    renderTabs();
  }

  /** Show `name`'s source in the editor; the old text is already in the map.
   * The debugger's breakpoints follow the tab: the old file's gutter lines
   * are stashed while they are still true of the doc, the new file's load
   * once the doc swap has landed. */
  function switchToFile(name: string): void {
    if (!files.has(name) || name === activeFile) return;
    syncActiveFile();
    const previousFile = activeFile;
    activeFile = name;
    debug?.stashTab(previousFile);
    editor.setText(files.get(name) ?? "");
    debug?.enterTab(name);
    renderTabs();
    renderFileName();
    renderDiagnosticsForActiveFile();
    editor.focus();
  }

  /**
   * Add `name` to the project with an empty source. Returns undefined when it
   * was created, or the page's reason for refusing it — the same answer the +
   * control shows in the status line.
   */
  function createFile(name: string): string | undefined {
    if (invalidFileNameReason(name) !== undefined) return t("pg.tabs.add.invalid");
    if (files.has(name)) return t("pg.tabs.add.exists");
    files.set(name, "");
    return undefined;
  }

  /** Drop a non-root file; its source goes with it. */
  function removeFile(name: string): void {
    if (name === mainFile || !files.has(name)) return;
    files.delete(name);
    if (activeFile === name) {
      activeFile = mainFile;
      editor.setText(files.get(mainFile) ?? "");
      renderFileName();
    }
    renderTabs();
    renderDiagnosticsForActiveFile();
  }

  /** Make `name` the program's root file: its `main` is the one that runs. */
  function setMainFile(name: string): void {
    if (!files.has(name) || name === mainFile) return;
    mainFile = name;
    renderTabs();
    checkSoon();
  }

  /**
   * The Explorer's project group: the same model the tab strip shows,
   * grown into a tree — a name with a folder part (`geom/vec.rho`) nests
   * under a folder row, the flat files sit at the root — so a multi-module
   * project reads as the file set it is. Each file row keeps the shapes
   * the rest of the page speaks: the ρ glyph, the name (a click opens
   * it), the root file's badge (a click moves the root) and a remove
   * control on the non-root rows. The tree carries its own inline
   * new-file row while `addingInTree` holds (the Explorer's +), separate
   * from the tab strip's own input.
   */
  let addingInTree = false;

  function renderFileTree(): void {
    const rows: Node[] = [];
    const names = [...files.keys()];
    // The flat files first (map order, the tab strip's order), then the
    // folders alphabetical — a project of one file reads exactly as it
    // always did.
    const folders = new Map<string, string[]>();
    for (const name of names) {
      const cut = name.indexOf("/");
      if (cut === -1) continue;
      const folder = name.slice(0, cut);
      const list = folders.get(folder) ?? [];
      list.push(name);
      folders.set(folder, list);
    }
    const pushFileRow = (name: string, depth: number): void => {
      const row = document.createElement("div");
      row.className = `pg-file-row${name === activeFile ? " is-active" : ""}`;
      row.setAttribute("role", "treeitem");
      row.setAttribute("aria-selected", String(name === activeFile));
      row.style.paddingLeft = `${8 + depth * 14}px`;
      const glyph = el("span", "pg-file-ico", "ρ");
      const open = el("button", "pg-file-open", name);
      open.type = "button";
      open.dataset["file"] = name;
      const main = el("button", `pg-file-main${name === mainFile ? " is-main" : ""}`, "");
      main.type = "button";
      main.dataset["file"] = name;
      main.title = t("pg.tabs.main.title");
      main.textContent = name === mainFile ? "●" : "○";
      row.append(glyph, open, main);
      if (name !== mainFile) {
        const close = el("button", "pg-file-close", "×");
        close.type = "button";
        close.dataset["file"] = name;
        close.title = `${t("pg.tabs.close.title")}: ${name}`;
        row.append(close);
      }
      rows.push(row);
    };
    for (const name of names) {
      if (!name.includes("/")) pushFileRow(name, 0);
    }
    for (const folder of [...folders.keys()].sort()) {
      const row = document.createElement("div");
      row.className = "pg-folder-row";
      row.setAttribute("role", "treeitem");
      row.setAttribute("aria-expanded", "true");
      row.append(el("span", "pg-folder-ico", "▸"), el("span", "pg-folder-name", folder));
      rows.push(row);
      for (const name of folders.get(folder) ?? []) {
        pushFileRow(name, 1);
      }
    }
    if (addingInTree) {
      const input = document.createElement("input");
      input.className = "pg-file-new";
      input.placeholder = "name.rho";
      input.setAttribute("aria-label", t("pg.tabs.add.title"));
      input.spellcheck = false;
      input.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          addingInTree = false;
          renderFileTree();
          return;
        }
        if (event.key !== "Enter") return;
        event.preventDefault();
        const typed = input.value.trim();
        addingInTree = false;
        if (typed !== "") {
          const reason = createFile(typed);
          if (reason === undefined) switchToFile(typed);
          else flashStatus(reason);
        }
        checkSoon();
      });
      window.setTimeout(() => input.focus(), 0);
      rows.push(input);
    }
    fileTree.replaceChildren(...rows);
  }

  // One listener routes every tree row click: open, move the root, remove.
  fileTree.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    const close = target.closest<HTMLElement>(".pg-file-close");
    if (close !== null) {
      removeFile(close.dataset["file"] ?? "");
      return;
    }
    const main = target.closest<HTMLElement>(".pg-file-main");
    if (main !== null) {
      setMainFile(main.dataset["file"] ?? "");
      return;
    }
    const open = target.closest<HTMLElement>(".pg-file-open");
    if (open !== null) switchToFile(open.dataset["file"] ?? "");
  });

  // The Explorer's + draws the inline new-file row in the tree itself.
  explorerAdd.addEventListener("click", () => {
    addingInTree = true;
    shell.setView("explorer");
    renderFileTree();
  });

  /** The strip of tabs, plus the + control (the inline name input while adding). */
  function renderTabs(): void {
    // Tab names are validated identifier stems (createFile), so interpolating
    // them into this markup is safe; every control is a real button, and the
    // strip's one click listener routes by the button's class.
    const rows: string[] = [];
    for (const name of files.keys()) {
      rows.push(
        `<span class="pg-tab${name === activeFile ? " is-active" : ""}">` +
          `<button class="pg-tab-switch" type="button" data-file="${name}">${name}</button>` +
          `<button class="pg-tab-main${name === mainFile ? " is-main" : ""}" type="button" data-file="${name}" title="${t("pg.tabs.main.title")}">main</button>` +
          (name === mainFile ? "" : `<button class="pg-tab-close" type="button" data-file="${name}" title="${t("pg.tabs.close.title")}: ${name}">×</button>`) +
          "</span>",
      );
    }
    rows.push(
      addingFile
        ? `<span class="pg-tab"><input class="pg-tab-new" placeholder="name.rho" aria-label="${t("pg.tabs.add.title")}" spellcheck="false"></span>`
        : `<button class="pg-tab-add" type="button" title="${t("pg.tabs.add.title")}">+</button>`,
    );
    tabsBox.innerHTML = rows.join("");
    const input = tabsBox.querySelector<HTMLInputElement>(".pg-tab-new");
    if (input !== null) {
      input.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          addingFile = false;
          renderTabs();
          return;
        }
        if (event.key !== "Enter") return;
        event.preventDefault();
        const typed = input.value.trim();
        addingFile = false;
        if (typed !== "") {
          const reason = createFile(typed);
          if (reason === undefined) switchToFile(typed);
          else flashStatus(reason);
        }
        renderTabs();
        checkSoon();
      });
      window.setTimeout(() => input.focus(), 0);
    }
    // The Explorer tree reads the same model: keep it in step. The Tests
    // tab follows the file map too (its rows are the *.test.rho tabs).
    renderFileTree();
    renderTests();
  }

  // One listener routes every tab strip click: switch tabs, move the root,
  // remove a file, add one.
  tabsBox.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    if (target.closest(".pg-tab-add") !== null) {
      addingFile = true;
      renderTabs();
      return;
    }
    const main = target.closest(".pg-tab-main");
    if (main !== null) {
      setMainFile(main.getAttribute("data-file") ?? "");
      return;
    }
    const close = target.closest(".pg-tab-close");
    if (close !== null) {
      removeFile(close.getAttribute("data-file") ?? "");
      return;
    }
    const switcher = target.closest(".pg-tab-switch");
    if (switcher !== null) switchToFile(switcher.getAttribute("data-file") ?? "");
  });

  /**
   * The stdin bytes of the next run: in file mode the loaded file's base64
   * transport (ASCII, byte-exact through every stage), otherwise the
   * textarea's text. undefined only when there is no input at all.
   */
  function stdinBytes(): Uint8Array | undefined {
    if (loadedFile !== undefined) return new TextEncoder().encode(loadedFile.transport);
    if (stdin.value === "") return undefined;
    return new TextEncoder().encode(stdin.value);
  }

  /** Whether the source declares any import. */
  function hasImportDecl(source: string): boolean {
    return /^[ \t]*import\s+"/m.test(source);
  }

  /**
   * The prepare step before any compile: resolve the std units the
   * project's own imports name — every tab is scanned, since the root may
   * pull a tab that carries the std import — against the toolchain's
   * embedded sources (std-embed.ts; the chunk loads once, on the first std
   * import, and nothing is fetched per unit). The resolved units join the
   * project's std layer (`PlaygroundProject.declaredPackages`), which the project
   * compile reads UNDER the tabs: an import resolves, no tab is created,
   * the visitor's file list stays theirs. A unit the sources do not carry
   * (a misspelling) comes back as a failure entry (nothing throws): the
   * compile still runs, and the failure shows as a readable line over its
   * import, with the close spellings named.
   */
  async function ensureProjectStd(): Promise<Array<{ file: string; failure: StdFetchFailure }>> {
    const requests: Array<{ file: string; unit: string }> = [];
    for (const [name, source] of [...files]) {
      for (const unit of stdImportsOf(source)) {
        requests.push({ file: name, unit });
      }
    }
    if (requests.length === 0) {
      // A project that stopped naming std units (an example switch, an
      // edit) drops the surface the previous project reached.
      stdImported.clear();
      return [];
    }
    let sources = stdSources;
    if (sources === undefined) {
      try {
        sources = await loadStdSources();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return requests.map(({ file, unit }) => ({
          file,
          failure: { unit, message: `the std unit '${unit}' did not load (${message})` },
        }));
      }
      stdSources = sources;
      stdLayer = stdLayerOf(sources);
    }
    const plan = planStdImports(requests, sources);
    stdImported.clear();
    for (const unit of plan.units) stdImported.add(unit);
    return plan.failures;
  }

  const programs = new Map<string, string>();
  for (const example of examples) {
    programs.set(example.file, example.program);
  }

  /**
   * The Examples group: a tree of the shipped programs — the single-file
   * examples under an `examples/` label, then each multi-file project from
   * the build's payload under `projects/`, its files nested beneath the
   * project's row. Titled in the page's language, the pristine example
   * wearing the active row. A program row loads the example (and runs it);
   * a project's file row loads the whole project with that file showing;
   * the project row itself opens its entry.
   */
  function renderExamples(): void {
    const rows: Node[] = [];
    const label = (text: string): HTMLElement => {
      // The directory-style captions are presentation only — the listbox's
      // interactive content stays exactly its options.
      const head = el("div", "pg-group-label", text);
      head.setAttribute("role", "none");
      return head;
    };
    const fileRow = (project: PlaygroundExampleProject, file: string, depth: number): HTMLElement => {
      const row = el("button", "pg-proj-row", "");
      row.type = "button";
      row.dataset["project"] = project.name;
      row.dataset["file"] = file;
      row.setAttribute("role", "option");
      row.title = `${project.name}/${file}`;
      row.textContent = file;
      row.style.paddingLeft = `${8 + depth * 14}px`;
      return row;
    };
    rows.push(label("examples/"));
    for (const example of examples) {
      const row = el("button", "pg-example-row", "");
      row.type = "button";
      row.dataset["file"] = example.file;
      row.setAttribute("role", "option");
      if (currentFile === example.file) row.classList.add("is-active");
      row.title = exampleTitle(example.file, example.title ?? example.file);
      row.textContent = exampleTitle(example.file, example.title ?? example.file);
      rows.push(row);
    }
    if (projects.length > 0) {
      rows.push(label("projects/"));
      for (const project of projects) {
        const head = el("button", "pg-proj-row pg-proj-head", "");
        head.type = "button";
        head.dataset["project"] = project.name;
        head.dataset["file"] = "";
        head.setAttribute("role", "option");
        head.title = exampleTitle(project.name, project.title ?? project.name);
        head.textContent = exampleTitle(project.name, project.title ?? project.name);
        rows.push(head);
        const names = Object.keys(project.files).sort((a, b) => {
          // The entry first, then the rest alphabetical — the suite files
          // (`.test.rho`) after the modules they test.
          if (a === project.entry) return -1;
          if (b === project.entry) return 1;
          const aTest = a.endsWith(".test.rho") ? 1 : 0;
          const bTest = b.endsWith(".test.rho") ? 1 : 0;
          return aTest - bTest || a.localeCompare(b);
        });
        for (const file of names) {
          rows.push(fileRow(project, file, 1));
        }
      }
    }
    exampleList.replaceChildren(...rows);
  }

  /**
   * Load one multi-file example project as the whole project: every file
   * of the payload joins (modules and *.test.rho suites alike — the suites
   * are what the Tests tab runs), the entry is the root, and `openFile`
   * (a tree row's pick) is the tab showing. The flow is showExample's:
   * the address bar's link stands down, the title bar names the project,
   * and Run compiles the project the way the tree row promised.
   */
  function showExampleProject(project: PlaygroundExampleProject, openFile?: string): Promise<void> {
    files.clear();
    // The entry leads the tab strip; the rest follow in payload order.
    const entrySource = project.files[project.entry] ?? "";
    files.set(project.entry, entrySource);
    for (const [name, source] of Object.entries(project.files)) {
      if (name !== project.entry) files.set(name, source);
    }
    mainFile = project.entry;
    activeFile =
      openFile !== undefined && files.has(openFile) ? openFile : project.entry;
    // The text lands first (its doc-change fires markEdited against the old
    // state, harmlessly), then the new project's facts, then the renders.
    editor.setText(files.get(activeFile) ?? "");
    currentFile = undefined;
    currentProject = project.name;
    shown = true;
    sharedShown = false;
    renderTabs();
    renderFileName();
    setShare(undefined);
    renderExamples();
    return run();
  }

  // One listener routes every row of the examples tree: a program row
  // loads the example, a project row or a project file row loads the
  // project (the file row with that file showing).
  exampleList.addEventListener("click", (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>(".pg-example-row");
    if (row !== null) {
      void showExample(row.dataset["file"] ?? "");
      return;
    }
    const proj = (event.target as HTMLElement).closest<HTMLElement>(".pg-proj-row");
    if (proj === null) return;
    const name = proj.dataset["project"] ?? "";
    const project = projects.find((candidate) => candidate.name === name);
    if (project === undefined) return;
    const file = proj.dataset["file"] ?? "";
    void showExampleProject(project, file === "" ? undefined : file);
  });

  /**
   * The std library view: the toolchain's embedded units, one row per unit
   * stem, narrowed by the filter input. A row click opens the unit the way
   * the `?std=` door does (a main that imports it, the unit's tab showing).
   *
   * Every row is marked per its capability row: the generated index
   * (app/data/generated/std-capabilities.ts — the capability page's own
   * inference, crossed with the engine grid's browser row and the run
   * path's binding set) answers, per unit, what a run here lacks. An empty
   * answer is the runnable-here default and the row stays bare; otherwise
   * the row carries a badge naming the missing capability — a wasm tier the
   * engine refuses, or a host group the playground cannot bind — and its
   * tooltip says so. The row stays clickable either way: opening the unit
   * is the honest way to meet the named refusal.
   */
  function renderStdList(): void {
    const needle = stdFilter.value.trim().toLowerCase();
    const rows: Node[] = [];
    for (const unit of STD_UNITS) {
      if (needle !== "" && !unit.includes(needle)) continue;
      const row = el("button", "pg-std-row", "");
      row.type = "button";
      row.dataset["unit"] = unit;
      row.setAttribute("role", "option");
      const needs = STD_CAPABILITIES[unit] ?? [];
      if (needs.length > 0) {
        const caps = needs.join(", ");
        row.title = tf("pg.std.needs.title", { unit, caps });
        const badge = el("span", "pg-std-needs", tf("pg.std.needs", { caps }));
        badge.dataset["caps"] = caps;
        row.append(el("span", "pg-std-stem", unit), badge);
      } else {
        row.title = tf("pg.std.open.title", { unit });
        row.append(el("span", "pg-std-stem", unit));
      }
      rows.push(row);
    }
    stdList.replaceChildren(...rows);
  }

  stdList.addEventListener("click", (event) => {
    const row = (event.target as HTMLElement).closest<HTMLElement>(".pg-std-row");
    if (row === null) return;
    void openStdUnit(row.dataset["unit"] ?? "");
  });

  stdFilter.addEventListener("input", () => renderStdList());

  /**
   * Open one std unit — or one @rho-libs module, spelled as its import
   * route (`web/webgl`) — as its own project: a main.rho that imports it
   * (a bare unit as the root would compile its pub fns as exports, E0236),
   * the unit's tab showing, the unit's own imports resolving against the
   * embedded layer — the `?std=` door, one click deep from the sidebar
   * (the picker's rows carry bare std stems; the libraries' pages' source
   * panels carry the routes). Returns false when the sources do not carry
   * the name (the caller decides what stands then); a failed chunk load is
   * a status note. A module whose host group the playground cannot bind
   * (webgl, webgpu, webcodecs, serial, net) compiles and its source reads;
   * the run names the group it would need, per the run path's own answer.
   */
  async function openStdUnit(unit: string): Promise<boolean> {
    try {
      const sources = await loadStdSources();
      const source = sources[unit];
      if (source === undefined) return false;
      stdSources = sources;
      stdLayer = stdLayerOf(sources);
      const route = unit.includes("/") ? unit : `std/${unit}`;
      resetProject(`import "${route}";\n\nfn main() -> i32 {\n  0\n}\n`);
      const unitPath = `${route}.rho`;
      files.set(unitPath, source);
      renderTabs();
      switchToFile(unitPath);
      sharedShown = false;
      currentFile = undefined;
      currentProject = undefined;
      shown = true;
      renderFileName();
      await run();
      return true;
    } catch (error) {
      flashStatus(tf("pg.result.compilerError", { error: problem(error) }));
      return false;
    }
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
  /** The loaded example project whose files are on the tabs, if one is. */
  let currentProject: string | undefined;
  /** False until the first example (or shared program) has been shown. */
  let shown = false;
  /** True while the editor holds a program that arrived through a share link. */
  let sharedShown = false;
  /** Number of the latest run; the results of an older run are dropped. */
  let latestRun = 0;
  let checkTimer: number | undefined;
  let lastWasm: Uint8Array | undefined;
  /** The source `lastWasm` was compiled from: an export trap's record offset resolves against it. */
  let lastWasmSource: string | undefined;
  /**
   * The debugger's instrumented compile facts: the wasm, its composite
   * source, and its compile time. The Output tab's result for a debugged
   * run reads them (a debug run ends through onDebugFinished, not through
   * the plain run's path).
   */
  let lastDebugWasm: Uint8Array | undefined;
  let lastDebugComposite: string | undefined;
  let lastDebugCompileMs = 0;
  /** The latest run result and diagnostics, for re-rendering after a language switch. */
  let lastResult: RunResult | undefined;
  let lastDiagnostics: LocatedDiagnostic[] = [];
  /**
   * The problems the Problems tab is showing right now — the active tab's
   * view, with the std prepare failures merged in — and the F8 walk's
   * cursor into them. A fresh list keeps the cursor when it equals the old
   * one (the debounced check re-renders the same diagnostics after a run;
   * the visitor's place in the walk must not yank back to the start) and
   * resets when the problems actually changed — the list is the source of
   * truth, the cursor holds no state of its own beyond the wrap step.
   */
  let shownProblems: LocatedDiagnostic[] = [];
  let problemCursor = -1;
  /**
   * The latest project check, once the project has more than one file: the
   * per-file diagnostic views (each file its own coordinates; the root sees an
   * imported problem on the import line that pulled it in) that decide what
   * each tab shows. Undefined on the single-file paths, which keep the plain
   * diagnostics.
   */
  let lastProject: ProjectCheckOutcome | undefined;
  /**
   * The latest prepare's failures (ensureProjectStd), keyed to the file
   * whose source imports the unit: each renders as one readable error line
   * over the import statement, on the tab that wrote it.
   */
  let lastStdFailures: Array<{ file: string; failure: StdFetchFailure }> = [];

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

  /** The title bar's program name, from what the editor currently holds. */
  function fileNameLabel(): string {
    if (activeFile !== mainFile) return activeFile;
    if (currentFile !== undefined) return currentFile;
    if (currentProject !== undefined) return currentProject;
    if (!shown) return t("pg.file.source");
    return sharedShown ? t("pg.file.shared") : t("pg.file.edited");
  }

  function renderFileName(): void {
    fileName.textContent = fileNameLabel();
  }

  /** Put the program in the address bar, so the page URL is a share link. */
  function setShare(source: string | undefined): void {
    shareLink.value = urlWithProgram(window.location.href, source);
    window.history.replaceState(null, "", shareLink.value);
  }

  /** The editor's diagnostics, as CodeMirror lints over the current document. */
  function lintDiagnostics(
    diagnostics: readonly LocatedDiagnostic[],
    docLength: number,
  ): Array<{ from: number; to: number; severity: "error" | "warning"; message: string }> {
    if (docLength === 0) return [];
    const lints: Array<{ from: number; to: number; severity: "error" | "warning"; message: string }> = [];
    for (const diagnostic of diagnostics) {
      let from = Math.max(0, Math.min(diagnostic.start, docLength));
      let to = Math.max(from, Math.min(diagnostic.end, docLength));
      // An empty range (e.g. at end of file) still underlines one character, so
      // it stays visible; mark decorations must never be empty.
      if (to <= from) {
        to = Math.min(docLength, from + 1);
        from = Math.max(0, to - 1);
      }
      if (to <= from) continue;
      lints.push({
        from,
        to,
        severity: diagnostic.severity === "warning" ? ("warning" as const) : ("error" as const),
        message: diagnostic.message,
      });
    }
    return lints;
  }

  /** The shown list's counts, kept so a language switch can retitle them. */
  let lastProblems = { errors: 0, warnings: 0 };

  /** Wear the problems count on the panel tab's badge and the status bar. */
  function renderProblemsBadge(): void {
    const { errors, warnings } = lastProblems;
    if (errors + warnings === 0) shell.setProblems(undefined, t("pg.statusbar.problems.none"));
    else shell.setProblems(errors + warnings, tf("pg.statusbar.problems.some", { errors, warnings }));
  }

  function showDiagnostics(diagnostics: readonly LocatedDiagnostic[]): void {
    // The prepare's failed fetches join the compiler's own lines: one
    // readable error over each import the active tab wrote. The stored list
    // stays the compiler's; the merge is recomputed on every render.
    const shown =
      lastStdFailures.length > 0
        ? [...diagnostics, ...stdFailureDiagnostics(lastStdFailures)]
        : diagnostics;
    lastDiagnostics = [...diagnostics];
    const sameList =
      shownProblems.length === shown.length &&
      shownProblems.every((old, i) => {
        const next = shown[i]!;
        return (
          old.start === next.start &&
          old.end === next.end &&
          old.severity === next.severity &&
          old.message === next.message &&
          (old.code ?? "") === (next.code ?? "")
        );
      });
    shownProblems = [...shown];
    if (sameList) {
      if (problemCursor >= shownProblems.length) {
        problemCursor = shownProblems.length - 1;
      }
    } else {
      problemCursor = -1;
    }
    // The Problems tab's badge and the status bar's summary read this list:
    // one count of what the editor is showing right now, never a hidden
    // total from another tab.
    const errors = shown.filter((d) => d.severity !== "warning").length;
    lastProblems = { errors, warnings: shown.length - errors };
    renderProblemsBadge();
    editor.view.dispatch(setDiagnostics(editor.view.state, lintDiagnostics(shown, editor.getText().length)));
    setDynamic(diagnosticsList, "");
    diagnosticsList.classList.toggle("is-empty", shown.length === 0);
    if (shown.length === 0) {
      diagnosticsList.textContent = t("pg.result.noDiagnostics");
      diagnosticsList.setAttribute("data-i18n", "pg.result.noDiagnostics");
    } else {
      // The project's other tabs: where a missing import can come from. The
      // server walks its own disk; the playground's side of the search is the
      // sibling files of the active tab.
      const siblings = siblingTabs();
      for (const diagnostic of shown) {
        const item = el("li", "", "");
        const jump = el("button", diagnostic.severity === "warning" ? "is-warning" : "", "");
        jump.type = "button";
        jump.title = t("pg.diag.title");
        jump.append(
          ...(diagnostic.code !== undefined ? [el("span", "dcode", diagnostic.code)] : []),
          el("span", "where", `${diagnostic.line}:${diagnostic.col}`),
          el(
            "span",
            "",
            `${diagnostic.severity === "warning" ? t("common.warning") : t("common.error")}: ${diagnostic.message}`,
          ),
        );
        jump.addEventListener("click", () => jumpToProblem(diagnostic));
        item.append(jump);
        // The quick fixes the diagnostic carries: a strip under the entry that
        // lists them and applies the chosen one to the editor — the
        // playground's lightbulb. The shipped std units join the search: a
        // module name that fails to resolve gets the `import "std/<name>";`
        // fix, as the language server offers it on disk.
        if (service !== undefined) {
          const fixes = service.quickFixes(
            editor.getText(),
            diagnostic.start,
            diagnostic.end,
            siblings,
            STD_UNITS,
            shown,
          );
          attachFixStrip(item, editor, fixes, {
            toggle: (count) => tf("pg.fix.available", { count, plural: count === 1 ? "" : "es" }),
          });
        }
        diagnosticsList.append(item);
      }
    }
    // The outline reads the same analysis the diagnostics came from: the
    // service caches by source, so this never runs a second pass.
    outlineUi?.update(editor.getText());
  }

  /** The diagnostics of a project check for the tab the editor shows. */
  function viewOf(outcome: ProjectCheckOutcome): readonly LocatedDiagnostic[] {
    return activeFile === mainFile ? outcome.main : (outcome.modules.get(activeFile) ?? []);
  }

  /** The 1-based line and column of an offset in `source`. */
  function lineColAt(source: string, offset: number): { line: number; col: number } {
    const before = source.slice(0, offset);
    return {
      line: (before.match(/\n/g) ?? []).length + 1,
      col: offset - (before.lastIndexOf("\n") + 1) + 1,
    };
  }

  /**
   * The one jump every Problems row (and the F8 walk) takes: the caret to
   * the diagnostic's span, centered, and a one-beat pulse over the range —
   * "this one" that survives a scan of the squiggles.
   */
  function jumpToProblem(diagnostic: LocatedDiagnostic): void {
    editor.revealRange(diagnostic.start, diagnostic.end);
    editor.pulseRange(diagnostic.start, diagnostic.end);
  }

  /**
   * The F8 walk over the Problems tab's list (Shift walks it back,
   * wrapping at both ends): land the caret on each problem's span with its
   * pulse, and name the step in the status line. Returns false when there
   * is nothing to walk, so the key stays free for the browser.
   */
  function problemsWalk(back: boolean): boolean {
    if (shownProblems.length === 0) return false;
    const at =
      problemCursor === -1
        ? back
          ? shownProblems.length - 1
          : 0
        : (problemCursor + (back ? -1 : 1) + shownProblems.length) % shownProblems.length;
    problemCursor = at;
    const diagnostic = shownProblems[at]!;
    jumpToProblem(diagnostic);
    flashStatus(
      tf("pg.diag.progress", {
        at: at + 1,
        total: shownProblems.length,
        line: diagnostic.line,
        col: diagnostic.col,
        message: diagnostic.message,
      }),
    );
    return true;
  }

  /**
   * The prepare failures that name the tab being read, as editor
   * diagnostics over the import statements that caused them: the readable
   * line a failed fetch leaves behind, never a crash or a silent hang (the
   * compiler's own unresolved-import error sits beside it, naming the same
   * line). A failure whose import statement cannot be found underlines the
   * file's first character rather than going missing.
   */
  function stdFailureDiagnostics(
    failures: ReadonlyArray<{ file: string; failure: StdFetchFailure }>,
  ): LocatedDiagnostic[] {
    const source = files.get(activeFile) ?? "";
    const diagnostics: LocatedDiagnostic[] = [];
    for (const entry of failures) {
      if (entry.file !== activeFile) continue;
      const escaped = entry.failure.unit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const match = new RegExp(`^[ \\t]*import\\s+"${escaped}"\\s*;`, "m").exec(source);
      const start = match === null ? 0 : match.index + match[0].indexOf("import");
      const end = match === null ? 1 : match.index + match[0].length;
      const from = lineColAt(source, start);
      const to = lineColAt(source, end);
      diagnostics.push({
        severity: "error",
        message: stdFailureText(entry.failure),
        line: from.line,
        col: from.col,
        endLine: to.line,
        endCol: to.col,
        start,
        end,
      });
    }
    return diagnostics;
  }

  /**
   * The diagnostics of the tab the editor shows, from the latest check: a
   * tab's own view, or — when the project is a single file — the plain
   * diagnostics. A tab switch re-renders from here instead of re-checking.
   */
  function renderDiagnosticsForActiveFile(): void {
    showDiagnostics(lastProject ? viewOf(lastProject) : lastDiagnostics);
  }

  /** The share link carries the root file: nothing while it is a pristine example. */
  function setShareFromMain(): void {
    setShare(isPristineExample() ? undefined : mainSource());
  }

  function setBusy(busy: boolean): void {
    busyNow = busy;
    runButton.disabled = busy;
    hoverRun.disabled = busy;
    runButton.textContent = busy ? t("pg.running") : t("pg.run");
    // The toolbar's Format twin follows the hover button's readiness (and
    // never disables while a run is merely in flight — formatting during a
    // run is the visitor's call).
    formatButton.disabled = busy ? formatButton.disabled : !formatReady;
  }

  /** Whether a run is in flight, kept for the language switch's re-render. */
  let busyNow = false;

  /**
   * The ready message the status line returns to after a transient note.
   * The facts are kept, not the string: a language switch re-renders the
   * line in the page's language from the same version and load time.
   */
  let readyFacts:
    | { kind: "loading" }
    | { kind: "ready"; version: string; ms: string }
    | { kind: "error"; error: string } = { kind: "loading" };
  let statusTimer: number | undefined;

  function readyStatus(): string {
    if (readyFacts.kind === "ready") {
      return tf("pg.status.ready", { version: readyFacts.version, ms: readyFacts.ms });
    }
    if (readyFacts.kind === "error") {
      return tf("pg.result.compilerError", { error: readyFacts.error });
    }
    return t("pg.status.loading");
  }

  /** A short-lived note in the status line — never a browser alert. */
  function flashStatus(text: string): void {
    setDynamic(status, text);
    window.clearTimeout(statusTimer);
    statusTimer = window.setTimeout(() => {
      status.textContent = readyStatus();
    }, 3200);
  }

  function renderStatus(): void {
    setDynamic(status, readyStatus());
  }

  // ---- The exports panel and the module size readout ----

  /** The exports panel's chrome, in the language the page currently shows. */
  function exportsStrings() {
    return {
      // The per-row button CALLS one export with arguments; it is not the
      // program's Run, so it does not wear Run's name — the page keeps
      // exactly one Run button, in the action bar.
      run: t("pg.exports.call"),
      running: t("pg.running"),
      arg: t("pg.exports.arg"),
      empty: t("pg.exports.empty"),
    };
  }

  /**
   * The exports panel: one row per `pub fn` the compiled module exports, with
   * its `rho_abi` signature, an input per scalar parameter and a Call button.
   * Calls go through the run worker — an export is visitor code, so the same
   * time limit that guards `main` guards it — and each call instantiates a
   * fresh module, so repeating a call with the same arguments gives the same
   * answer whatever an earlier call or trap left behind.
   */
  const exportsUi = attachExportsPanel(
    exportsBody,
    (call) => {
      if (lastWasm === undefined) return Promise.resolve({ ok: false });
      return runExportInWorker(lastWasm, call, RUN_LIMIT_MS, lastWasmSource);
    },
    exportsStrings(),
  );
  exportsUi.setStrings(exportsStrings());

  /** The module panel: the compiled wasm's size, broken down by section. */
  function renderModule(): void {
    if (lastWasm === undefined) {
      moduleBody.classList.add("is-empty");
      moduleBody.textContent = t("pg.module.idle");
      moduleBody.setAttribute("data-i18n", "pg.module.idle");
      shell.setWasmLabel(undefined);
      return;
    }
    moduleBody.classList.remove("is-empty");
    moduleBody.removeAttribute("data-i18n");
    // The status bar names the module's size too — the one-line version of
    // what the Module tab breaks down.
    shell.setWasmLabel(tf("pg.statusbar.wasm", { size: kb(lastWasm.length) }));
    const sections = readWasmSections(lastWasm);
    const parts: Node[] = [
      el(
        "div",
        "module-total",
        tf("pg.module.size", { bytes: kb(lastWasm.length), count: sections?.sections.length ?? 0 }),
      ),
    ];
    for (const row of summarizeWasmSections(sections)) {
      const line = el("div", "module-row", "");
      line.append(el("span", "module-label", row.label), el("span", "module-bytes", kb(row.bytes)));
      parts.push(line);
    }
    moduleBody.replaceChildren(...parts);
  }

  // ---- The Tests tab: the project's own suites ----

  /**
   * A `*.test.rho` file is an ordinary project root whose `main` runs a
   * std/test suite and returns `s.exitCode()` — so the existing run
   * machinery executes it exactly as it executes the program: compile the
   * suite's import closure as the project (the dotted stem is the root's
   * own, never an import), run it in the same worker under the same time
   * limit, and read the pass/fail law off the exit value ("0" = every
   * check passed). The suite's printed report (std/test prints the failure
   * lines, and only those) shows under its row. A suite's run is its own:
   * it compiles from a snapshot of the files and touches neither the
   * program's wasm, the exports panel nor the Output tab.
   */
  interface TestEntry {
    status: "idle" | "running" | "pass" | "fail" | "error";
    /** The suite's own printed report (its failure lines), if it ran. */
    report?: string | undefined;
    /** The honest facts line: the exit value and the run time, if it ran. */
    detail?: string | undefined;
  }
  const testsState = new Map<string, TestEntry>();
  /** True while one suite (or the run-all walk) is in flight. */
  let testsBusy = false;

  /** The project's test files, in file order. */
  function testFiles(): string[] {
    return [...files.keys()].filter((name) => name.endsWith(".test.rho"));
  }

  /** The status label and row class of one suite, from its entry. */
  function testStatusLabel(entry: TestEntry | undefined): string {
    if (entry === undefined) return t("pg.tests.idle");
    if (entry.status === "running") return t("pg.tests.running");
    if (entry.status === "pass") return t("pg.tests.pass");
    if (entry.status === "fail") return t("pg.tests.fail");
    if (entry.status === "error") return t("pg.tests.error");
    return t("pg.tests.idle");
  }

  /** Rebuild the Tests tab from the file map and the recorded entries. */
  function renderTests(): void {
    const names = testFiles();
    testsRunAll.hidden = names.length < 2 || testsBusy;
    testsRunAll.disabled = testsBusy;
    setDynamic(testsList, "");
    testsList.classList.toggle("is-empty", names.length === 0);
    if (names.length === 0) {
      testsList.textContent = t("pg.tests.empty");
      testsList.setAttribute("data-i18n", "pg.tests.empty");
      return;
    }
    for (const name of names) {
      const entry = testsState.get(name);
      const row = document.createElement("li");
      row.className = `pg-test-row${entry !== undefined && entry.status !== "idle" ? ` is-${entry.status}` : ""}`;
      row.dataset["test"] = name;
      row.dataset["state"] = entry?.status ?? "idle";
      const dot = el("span", "pg-test-dot", "");
      dot.setAttribute("aria-hidden", "true");
      const open = el("button", "pg-test-open", name);
      open.type = "button";
      open.title = tf("pg.tests.open.title", { file: name });
      const state = el("span", "pg-test-state", testStatusLabel(entry));
      const runButton = el("button", "btn btn-small pg-test-run", t("pg.tests.runSuite"));
      runButton.type = "button";
      runButton.disabled = testsBusy;
      runButton.title = tf("pg.tests.runSuite.title", { file: name });
      const header = el("div", "pg-test-line", "");
      header.append(dot, open, state, runButton);
      row.append(header);
      if (entry?.report !== undefined && entry.report.trim() !== "") {
        const report = document.createElement("pre");
        report.className = "pg-test-report";
        report.textContent = entry.report.endsWith("\n") ? entry.report : `${entry.report}\n`;
        row.append(report);
      }
      if (entry?.detail !== undefined && entry.detail !== "") {
        row.append(el("span", "pg-test-detail", entry.detail));
      }
      testsList.append(row);
    }
  }

  /**
   * Run one suite by name: compile it as the project's root (a snapshot —
   * the visitor may keep typing while the worker runs), execute it under
   * the same time limit as the program, and record the honest outcome. A
   * compile failure is an `error` row carrying the compiler's lines, never
   * a silent nothing.
   */
  async function runTestSuite(name: string): Promise<void> {
    if (api === undefined || testsBusy || !files.has(name)) return;
    syncActiveFile();
    testsBusy = true;
    const entry: TestEntry = testsState.get(name) ?? { status: "idle" };
    entry.status = "running";
    entry.report = undefined;
    entry.detail = undefined;
    testsState.set(name, entry);
    renderTests();
    try {
      lastStdFailures = await ensureProjectStd();
      const snapshot = new Map(files);
      const compiled = compileProjectProgram(api, { files: snapshot, main: name, declaredPackages: stdLayer });
      if (!compiled.outcome.ok) {
        entry.status = "error";
        entry.report = compiled.outcome.diagnostics
          .map((d) => `${d.code !== undefined ? `${d.code} ` : ""}${d.line}:${d.col} ${d.severity}: ${d.message}`)
          .join("\n");
        entry.detail = undefined;
      } else {
        const result = await runInWorker(compiled.outcome.wasm, RUN_LIMIT_MS, undefined, compiled.composite);
        const passed = result.ok === true && result.value === "0";
        entry.status = passed ? "pass" : "fail";
        entry.report = result.printed ?? "";
        const facts: string[] = [tf("pg.tests.exit", { code: result.value ?? "" })];
        if (result.runMs !== undefined) facts.push(ms(result.runMs));
        if (result.timedOut === true) {
          entry.status = "fail";
          entry.report = tf("pg.result.stopped", { seconds: RUN_LIMIT_MS / 1000 });
        } else if (result.runtimeError !== undefined) {
          entry.status = "fail";
          entry.report = tf("pg.result.runtimeError", { error: result.runtimeError });
        }
        entry.detail = facts.join(" · ");
      }
    } catch (error) {
      entry.status = "error";
      entry.report = problem(error);
      entry.detail = undefined;
    } finally {
      testsBusy = false;
      renderTests();
    }
  }

  testsList.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    const run = target.closest<HTMLElement>(".pg-test-run");
    if (run !== null) {
      const row = run.closest<HTMLElement>(".pg-test-row");
      if (row !== null) void runTestSuite(row.dataset["test"] ?? "");
      return;
    }
    const open = target.closest<HTMLElement>(".pg-test-open");
    if (open !== null) {
      const row = open.closest<HTMLElement>(".pg-test-row");
      const name = row?.dataset["test"] ?? "";
      if (files.has(name)) switchToFile(name);
    }
  });

  testsRunAll.addEventListener("click", () => {
    const walk = async (): Promise<void> => {
      for (const name of testFiles()) {
        if (!testsBusy) await runTestSuite(name);
      }
    };
    void walk();
  });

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
      flashStatus(t("pg.format.refused"));
      return;
    }
    if (formatted === source) {
      flashStatus(t("pg.format.done"));
      editor.focus();
      return;
    }
    const caret = editor.selection().start;
    editor.setText(formatted);
    editor.focus();
    editor.setSelection(Math.min(caret, formatted.length), Math.min(caret, formatted.length));
    // setText runs the usual change path, so the diagnostics, the outline and
    // the share link refresh exactly like typing does.
  }

  function show(result: RunResult, diagnostics: readonly LocatedDiagnostic[]): void {
    // A run whose stdout BEGINS with a recognized media header (PPM/PGM
    // picture, RIFF/WAVE sound) renders as media, not as a text dump; the
    // structured payload is detected from the printed string on the page
    // (pg-media.ts documents the byte rule). Anything else — or anything
    // malformed after the magic — keeps the plain text view, silently.
    const media =
      result.ok && result.printed !== undefined ? detectMedia(result.printed) : undefined;
    resetMediaView();
    output.classList.remove("is-empty", "is-error");
    setDynamic(output, "");
    if (result.ok) {
      // What the program printed comes first — as media when the format
      // matches, as text otherwise — then what main() returned.
      if (media !== undefined) {
        output.append(renderMedia(media));
        const tail = trailingText(result.printed ?? "", media.end);
        if (tail.trim() !== "") {
          output.append(el("span", "printed", tail.endsWith("\n") ? tail : `${tail}\n`));
        }
      } else if (result.printed !== undefined) {
        output.append(el("span", "printed", result.printed.endsWith("\n") ? result.printed : `${result.printed}\n`));
      }
      output.append(
        el("span", "value", `main() → ${result.value ?? ""}\n`),
        el(
          "span",
          "detail",
          tf("pg.result.detail", {
            wasm: kb(result.wasmBytes ?? 0),
            compile: ms(result.compileMs),
            run: ms(result.runMs ?? 0),
            alive: tf("common.objectsAlive", { count: result.liveObjects ?? 0 }),
          }),
        ),
      );
    } else if (result.noMain === true) {
      output.classList.add("is-empty");
      output.textContent = t("pg.result.noMain");
    } else if (result.runtimeError !== undefined) {
      output.classList.add("is-error");
      output.textContent = tf("pg.result.runtimeError", { error: result.runtimeError });
    } else if (result.timedOut === true) {
      output.classList.add("is-error");
      output.textContent = tf("pg.result.stopped", { seconds: RUN_LIMIT_MS / 1000 });
    } else {
      output.classList.add("is-error");
      output.textContent =
        diagnostics.length === 0 ? t("pg.result.noCompile") : t("pg.result.seeDiagnostics");
    }
    showDiagnostics(diagnostics);
    // The run's own lines are on the page now: spend the panel's cap on
    // them before an internal scroll may hide anything (the open-on-run
    // decision lives in run(), so a language switch never opens anything).
    shell.growPanelToContent();
  }

  /**
   * The instrumented compile the debugger runs against: the whole project
   * (or the single file) with `build: { debug: "full" }`, so the statement
   * tables and the step hook exist. The plain Run path never touches this —
   * its compile stays byte-identical.
   */
  async function compileForDebug(): Promise<DebugCompileOutcome> {
    const loadedApi = await compiler();
    syncActiveFile();
    lastStdFailures = await ensureProjectStd();
    const source = editor.getText();
    const debugBuild = { build: { debug: "full" as const } };
    if (files.size > 1 || hasImportDecl(source)) {
      const project = compileProjectProgram(loadedApi, { files, main: mainFile, declaredPackages: stdLayer }, debugBuild);
      lastProject = project;
      showDiagnostics(viewOf(project));
      lastDebugWasm = project.outcome.ok ? project.outcome.wasm : undefined;
      lastDebugComposite = project.composite;
      lastDebugCompileMs = project.outcome.compileMs;
      return {
        ok: project.outcome.ok,
        ...(project.outcome.ok ? { wasm: project.outcome.wasm } : {}),
        composite: project.composite,
        modules: project.infos.map((info) => ({ path: info.path, base: info.base, source: info.source })),
      };
    }
    lastProject = undefined;
    const outcome = compileProgram(loadedApi, source, debugBuild);
    showDiagnostics(outcome.diagnostics);
    lastDebugWasm = outcome.ok ? outcome.wasm : undefined;
    lastDebugComposite = source;
    lastDebugCompileMs = outcome.compileMs;
    return {
      ok: outcome.ok,
      ...(outcome.ok ? { wasm: outcome.wasm } : {}),
      composite: source,
      modules: [{ path: activeFile, base: 0, source }],
    };
  }

  /**
   * A debugged run ended (exit, the visitor's Stop, the watchdog, or a
   * failed launch): the Output tab answers, built from the honest result —
   * `runMs` is the RUNNING time only, parks excluded, exactly what the
   * suspended budget measured.
   */
  function onDebugFinished(result: {
    ok: boolean;
    value?: string;
    printed?: string;
    runtimeError?: string;
    timedOut?: boolean;
    liveObjects?: number;
    runMs?: number;
  }): void {
    const loadedResult: RunResult = {
      ok: result.ok,
      diagnostics: [],
      compileMs: lastDebugCompileMs ?? 0,
      ...(lastDebugWasm !== undefined ? { wasm: lastDebugWasm, wasmBytes: lastDebugWasm.length } : {}),
      ...(result.value !== undefined ? { value: result.value } : {}),
      ...(result.printed !== undefined ? { printed: result.printed } : {}),
      ...(result.runtimeError !== undefined ? { runtimeError: result.runtimeError } : {}),
      ...(result.timedOut === true ? { timedOut: true } : {}),
      ...(result.liveObjects !== undefined ? { liveObjects: result.liveObjects } : {}),
      ...(result.runMs !== undefined ? { runMs: result.runMs } : {}),
    };
    lastResult = loadedResult;
    lastWasm = loadedResult.wasm;
    // The wasm is the product of exactly this composite: an export trap's
    // record offset resolves against it.
    lastWasmSource = loadedResult.wasm !== undefined ? lastDebugComposite : undefined;
    setDownloadReady(lastWasm !== undefined);
    if (loadedResult.runMs !== undefined) {
      lastRunTime = ms(loadedResult.runMs);
      renderEditorStatus();
    }
    exportsUi.setModule(lastWasm !== undefined && api !== undefined ? api.readRhoAbi(lastWasm) : undefined);
    renderModule();
    show(loadedResult, []);
    if (!shell.panelOpen()) {
      shell.openPanel(loadedResult.ok ? "output" : "problems", { fit: true });
    }
    setBusy(false);
    setShareFromMain();
  }

  /** Compile the active project and run it in a worker — plain, or under
   * the debugger when the toggle is on (the debug path parks instead of
   * finishing, so the Run button stays busy until the run truly ends). */
  async function run(): Promise<void> {
    syncActiveFile();
    const id = ++latestRun;
    setBusy(true);
    try {
      if (debug.isOn() && debug.available()) {
        const outcome = await debug.run();
        // The debug run's lifecycle ends in onDebugFinished (which clears
        // the busy state) — unless it refused: no statements to stop at, so
        // the plain run answers instead.
        if (outcome === "started") return;
        await runPlain(id);
        return;
      }
      // The threads toggle's run: the plain path with the threads build
      // and the pool (the debugger keeps its precedence — a debugged run
      // of a threads build is the debugger's shape, and the toggle waits
      // for a debug-off run).
      await runPlain(id, threadsOn());
    } finally {
      if (id === latestRun && !debug.busy()) setBusy(false);
    }
  }

  /** The plain run — byte-identical to the plain-build path while the debugger is
   * off and the threads toggle is off; the threads variant compiles the
   * threads build and runs main against the runtime package's worker
   * pool's shared memory (the pool spawns first, the --workers law). */
  async function runPlain(id: number, threads = false): Promise<void> {
    // The pool over the compiled bytes: spawned BEFORE main runs (a
    // protocol that starts polling immediately meets a pool already
    // instantiating), terminated on every exit path — a failed or thrown
    // main leaves parked workers nobody will notify.
    let pool: RhoWorkerPool | undefined;
    try {
      const loadedApi = await compiler();
      // The std units the project's own imports name resolve first — the
      // same prepare step the keystroke check runs, against the embedded
      // sources, with no unit joining the tabs. A unit the sources do not
      // carry leaves a readable error over its import (showDiagnostics
      // places it), and the compile still runs so the compiler's own
      // unresolved-import line sits beside it.
      lastStdFailures = await ensureProjectStd();
      if (lastStdFailures.length > 0) flashStatus(lastStdFailures[0]!.failure.message);
      const source = editor.getText();
      // The editor is the authority for the open file: the change path's
      // debounce may not have flushed while the prepare step awaited, and a
      // run against the stale snapshot compiles the program a keystroke ago.
      files.set(mainFile, source);
      const build = threads ? { features: ["threads"] } : undefined;
      let compiled: CompileOutcome;
      let view: readonly LocatedDiagnostic[];
      // The text a trap's record offsets resolve against: the single file's
      // own text, or the project's composite (the root file first, so its
      // line numbers stay its own).
      let trapSource: string | undefined = source;
      if (files.size > 1 || hasImportDecl(source)) {
        // The project run's compile carries its source map the same way the
        // single-file run does (the DevTools layer): the release error panel
        // translates the trap's engine stack through it, and the page's
        // selected build options (the threads build's shared-region law
        // rides the same shape).
        const project = compileProjectProgram(loadedApi, { files, main: mainFile, declaredPackages: stdLayer }, {
          build: { ...(build !== undefined ? build : {}), sourcemap: "embedded" },
        });
        lastProject = project;
        compiled = project.outcome;
        view = viewOf(project);
        trapSource = project.composite;
      } else {
        lastProject = undefined;
        // The release run's compile carries its source map (the DevTools
        // layer, independent of debug) beside the page's build options.
        compiled = compileProgram(loadedApi, source, { build: { ...(build !== undefined ? build : {}), sourcemap: "embedded" } });
        view = compiled.diagnostics;
      }
      if (threads && compiled.ok) {
        pool = spawnRhoWorkerPool({ source: compiled.wasm, workers: 2 });
      }
      const result = withExecution(
        compiled,
        compiled.ok
          ? await runInWorker(compiled.wasm, RUN_LIMIT_MS, stdinBytes(), trapSource, undefined, compiled.sourceMap, pool?.memory)
          : undefined,
      );
      if (id !== latestRun) return;
      lastWasm = result.wasm;
      // The wasm is the product of exactly these sources: an export trap's
      // record offset resolves against them, even if the visitor kept typing.
      lastWasmSource = result.wasm !== undefined ? trapSource : undefined;
      lastResult = result;
      // Both Download buttons (title bar, Tools) come alive with the module.
      setDownloadReady(lastWasm !== undefined);
      // The status strip's last-run segment: the execution time, only when
      // the program actually ran (a failed compile has no time to show).
      if (result.runMs !== undefined) {
        lastRunTime = ms(result.runMs);
        renderEditorStatus();
      }
      // The exports panel and the size readout read the same wasm: no extra
      // compile, and both fall back to their placeholders on a failed compile.
      exportsUi.setModule(result.wasm !== undefined ? loadedApi.readRhoAbi(result.wasm) : undefined);
      renderModule();
      show(result, view);
      // The run's result is the point of the page: a closed panel opens on
      // the tab that answers this run — Problems when the compile failed
      // and the diagnostics are the answer, Output otherwise. An open
      // panel keeps the visitor's tab (the Problems badge carries the
      // count); show() already spent the cap on the content.
      if (!shell.panelOpen()) {
        // The auto-open fits the panel to the run's content before the
        // visitor's stored height could cost the editor its majority.
        shell.openPanel(result.ok || view.length === 0 ? "output" : "problems", { fit: true });
      }
      // The address bar is the share link, so it must carry the root file.
      setShareFromMain();
    } catch (error) {
      if (id !== latestRun) return;
      output.classList.add("is-error");
      setDynamic(output, tf("pg.result.compilerError", { error: problem(error) }));
      shell.openPanel("output");
      shell.growPanelToContent();
    } finally {
      // The failed-main path's law: a main that never reached its end
      // leaves parked workers nobody will notify, so every exit path
      // stops the pool.
      pool?.terminate();
    }
  }

  /** Show an example and run it. Resolves when that run is over. */
  function showExample(file: string): Promise<void> {
    const example = examples.find((candidate) => candidate.file === file);
    if (example === undefined) return Promise.resolve();
    // An example is a whole project of one file: any extra tabs go with it,
    // and a loaded example project's name stands down with them.
    resetProject(example.program);
    currentFile = example.file;
    currentProject = undefined;
    shown = true;
    sharedShown = false;
    renderFileName();
    renderExamples();
    setShare(undefined);
    // An example that imports std opens as a project: run()'s prepare step
    // resolves the units against the embedded sources (no tabs join the
    // strip), and Run goes through the project path — the same compile the
    // gallery's cards make.
    return run();
  }

  /** Type-check the active project without running: safe on every keystroke. */
  function check(): void {
    if (service === undefined || api === undefined) return;
    void checkNow();
  }

  /**
   * The check body: the std units the project's imports name resolve first
   * (after the first std import the sources are in memory, so this is a
   * scan), then the project or single-file check runs as before. Typing
   * since the snapshot drops the pass — the debounced next check finds the
   * sources already loaded and lands; the chunk load in flight never blocks
   * the page.
   */
  async function checkNow(): Promise<void> {
    if (service === undefined || api === undefined) return;
    syncActiveFile();
    lastStdFailures = await ensureProjectStd();
    const source = editor.getText();
    let diagnostics: readonly LocatedDiagnostic[];
    if (files.size > 1 || hasImportDecl(source)) {
      const project = checkProjectProgram(api, { files, main: mainFile, declaredPackages: stdLayer });
      lastProject = project;
      diagnostics = viewOf(project);
    } else {
      lastProject = undefined;
      diagnostics = service.diagnostics(source);
    }
    if (source !== editor.getText()) return; // the visitor kept typing
    showDiagnostics(diagnostics);
    setShareFromMain();
  }

  function checkSoon(): void {
    window.clearTimeout(checkTimer);
    checkTimer = window.setTimeout(check, CHECK_DELAY_MS);
  }

  /** A keystroke (or any editor change) turns a pristine example into an edit. */
  function markEdited(): void {
    if (currentFile !== undefined) {
      currentFile = undefined;
      renderFileName();
      renderExamples();
    }
    if (currentProject !== undefined) {
      currentProject = undefined;
      renderFileName();
    }
  }

  // ---- Wiring ----

  /**
   * The project's other tabs, as the language services' sibling searches take
   * them: the auto-import completions and the missing-import fixes both walk
   * these. The std units the project imports join under their
   * `std/<stem>.rho` names — their pub surfaces answer the `json.`
   * completions and the import fixes the way a fetched tab's did, without
   * the unit being a tab. Only the reached units ride here (never the whole
   * library): the completion paths parse each sibling's source.
   */
  function siblingTabs(): Array<{ path: string; source: string }> {
    const tabs = [...files]
      .filter(([name]) => name !== activeFile)
      .map(([path, source]) => ({ path, source }));
    if (stdSources !== undefined) {
      for (const stem of stdImported) {
        const source = stdSources[stem];
        if (source !== undefined) tabs.push({ path: `std/${stem}.rho`, source });
      }
    }
    return tabs;
  }

  /** Other tabs' rename edits applied to their sources, back to front. */
  function applyFileEdits(
    fileEdits: ReadonlyArray<{ file: string; edits: ReadonlyArray<ServiceTextEdit> }>,
  ): void {
    for (const entry of fileEdits) {
      const current = files.get(entry.file);
      if (current === undefined) continue;
      let text = current;
      const ordered = [...entry.edits].sort((a, b) => b.start - a.start);
      for (const edit of ordered) {
        const start = Math.max(0, Math.min(edit.start, text.length));
        const end = Math.max(start, Math.min(edit.end, text.length));
        text = text.slice(0, start) + edit.text + text.slice(end);
      }
      files.set(entry.file, text);
    }
    renderTabs();
    checkSoon();
  }

  // The title bar: Run (the page's one Run button), Format (the twin of the
  // editor's hover Format), and Share (copies the link without opening the
  // Share view; the flash names the outcome).
  runButton.addEventListener("click", () => void run());
  formatButton.addEventListener("click", formatProgram);
  shareButton.addEventListener("click", () => {
    void navigator.clipboard
      .writeText(shareLink.value)
      .then(() => flashStatus(t("pg.share.copied")))
      .catch(() => flashStatus(t("pg.share.manual")));
  });

  editor.onDocChange(() => {
    files.set(activeFile, editor.getText());
    markEdited();
    checkSoon();
  });

  // Alt+Shift+F formats (F2 renames via lang-ui's own listener; Ctrl/Cmd+Enter
  // runs, bound inside the editor's keymap with higher precedence than
  // CodeMirror's own Mod-Enter, so a run never leaves a stray blank line
  // behind; this listener catches the chord when the focus sits outside the
  // editor, e.g. in the completion input's neighbors). Escape is the way a
  // keyboard visitor LEAVES the editor: Tab indents inside it, so the trap
  // must release — but only when nothing inside the editor wanted the key
  // first (the completion popup, a selection to collapse, a tooltip all
  // handle Escape and leave this listener a defaultPrevented event).
  editorBox.addEventListener("keydown", (event) => {
    if (event.defaultPrevented) return;
    if (event.altKey && event.shiftKey && event.code === "KeyF") {
      event.preventDefault();
      formatProgram();
    } else if (event.key === "Escape") {
      event.preventDefault();
      editor.view.contentDOM.blur();
    }
  });

  // The same chords from anywhere on the page: while the editor holds the
  // focus its own keymap claims them (and prevents the default, which
  // stands this document listener down — no double run, no double format);
  // from the sidebar, the panel or a button, these carry them. The save
  // chord is claimed even before the language service is up, so the
  // browser's save dialog is unreachable from the playground at all. F8
  // walks the Problems tab's list (Shift walks it back) only when there is
  // something to walk — an empty list leaves the key untouched.
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing) return;
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void run();
    } else if ((event.metaKey || event.ctrlKey) && (event.key === "s" || event.key === "S")) {
      event.preventDefault();
      if (formatReady) formatProgram();
    } else if (
      event.key === "F8" &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      problemsWalk(event.shiftKey)
    ) {
      event.preventDefault();
    }
  });

  stdin.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void run();
    }
  });

  // The two Download buttons (title bar, Tools section) are one action:
  // both ride the latest compiled module, both enable with it.
  function setDownloadReady(ready: boolean): void {
    downloadButton.disabled = !ready;
    downloadSideButton.disabled = !ready;
  }

  const downloadWasmNow = (): void => {
    if (lastWasm === undefined) return;
    downloadWasm(lastWasm);
  };
  downloadButton.addEventListener("click", downloadWasmNow);
  downloadSideButton.addEventListener("click", downloadWasmNow);

  /**
   * The editor's one setting: soft line wrapping, off the way a code editor
   * starts. The choice persists on its own (a page-scoped preference, not a
   * region shape), and the checkbox is the setting's whole interface.
   */
  const WRAP_KEY = "rho.playground.wrap";
  function loadWrap(): boolean {
    try {
      return window.localStorage.getItem(WRAP_KEY) === "1";
    } catch {
      return false;
    }
  }
  function saveWrap(on: boolean): void {
    try {
      window.localStorage.setItem(WRAP_KEY, on ? "1" : "0");
    } catch {
      // Without storage the choice holds for this page view only.
    }
  }
  wrapToggle.checked = loadWrap();
  editor.setWrap(wrapToggle.checked);
  wrapToggle.addEventListener("change", () => {
    editor.setWrap(wrapToggle.checked);
    saveWrap(wrapToggle.checked);
  });

  /**
   * The debugger's switch, persisted like the wrap setting. On: Run compiles
   * the instrumented build and the gutter arms breakpoints (its tab opens on
   * the first park). Off: the session tears down and Run is the plain build
   * again. A page that cannot park a debuggee (no SharedArrayBuffer — the
   * COOP/COEP isolation is a response-header law) refuses the toggle with
   * the reason, and nothing else on the page changes.
   */
  const DEBUG_KEY = "rho.playground.debug";
  function loadDebug(): boolean {
    try {
      return window.localStorage.getItem(DEBUG_KEY) === "1";
    } catch {
      return false;
    }
  }
  function saveDebug(value: boolean): void {
    try {
      window.localStorage.setItem(DEBUG_KEY, value ? "1" : "0");
    } catch {
      // Without storage the choice holds for this page view only.
    }
  }
  function applyDebugToggle(checked: boolean): void {
    if (checked && !debug.available()) {
      debugToggle.checked = false;
      flashStatus(t("pg.debug.unavailable"));
      return;
    }
    debugToggle.checked = checked;
    debug.setOn(checked);
    saveDebug(checked);
    if (checked) shell.openPanel("debug");
  }
  debugToggle.checked = loadDebug() && debug.available();
  debug.setOn(debugToggle.checked);
  debugToggle.addEventListener("change", () => {
    applyDebugToggle(debugToggle.checked);
  });

  /**
   * The threads tier's switch, persisted like the debugger's: on, Run
   * compiles the threads build (`features: ["threads"]`) and the runtime
   * package's worker pool runs the module's `workerMain` beside main —
   * two workers, the proofs' shape — over one shared memory the run
   * binds as `rho.memory`. The pool spawns before main, joins after a
   * successful run, and terminates on a failed or thrown one (the
   * `--workers` law, mirrored). A page that cannot share memory (no
   * `SharedArrayBuffer` — the COOP/COEP cross-origin isolation is a
   * response-header law, and GitHub Pages cannot send those headers)
   * refuses the toggle with the reason, and nothing else on the page
   * changes. The debugger keeps its precedence: a debugged run ignores
   * this toggle until a debug-off run.
   */
  const threadsToggle = byId<HTMLInputElement>("threads-toggle");
  const THREADS_KEY = "rho.playground.threads";
  function loadThreads(): boolean {
    try {
      return window.localStorage.getItem(THREADS_KEY) === "1";
    } catch {
      return false;
    }
  }
  function saveThreads(value: boolean): void {
    try {
      window.localStorage.setItem(THREADS_KEY, value ? "1" : "0");
    } catch {
      // Without storage the choice holds for this page view only.
    }
  }
  function threadsAvailable(): boolean {
    return typeof SharedArrayBuffer !== "undefined" && typeof WebAssembly.Memory === "function";
  }
  function threadsOn(): boolean {
    return threadsToggle.checked && threadsAvailable();
  }
  function applyThreadsToggle(checked: boolean): void {
    if (checked && !threadsAvailable()) {
      threadsToggle.checked = false;
      flashStatus(t("pg.threads.unavailable"));
      return;
    }
    threadsToggle.checked = checked;
    saveThreads(checked);
  }
  threadsToggle.checked = loadThreads() && threadsAvailable();
  threadsToggle.addEventListener("change", () => {
    applyThreadsToggle(threadsToggle.checked);
  });

  copyButton.addEventListener("click", async () => {
    shareLink.select();
    let label = t("pg.share.manual");
    try {
      await navigator.clipboard.writeText(shareLink.value);
      label = t("pg.share.copied");
    } catch {
      // Clipboard access needs a secure context; the selected text can still be copied by hand.
    }
    copyButton.textContent = label;
    window.setTimeout(() => {
      copyButton.textContent = t("pg.share.copy");
    }, 1500);
  });

  // The language switch: static copy swaps via data-i18n; the dynamic panels
  // re-render from the state they hold.
  onLangChange(() => {
    renderExamples();
    renderStdList();
    renderFileName();
    renderStatus();
    renderEditorStatus();
    renderTabs();
    renderProblemsBadge();
    exportsUi.setStrings(exportsStrings());
    renderModule();
    renderTests();
    debug.setStrings(debugStrings());
    if (lastResult !== undefined) show(lastResult, lastDiagnostics);
    else showDiagnostics(lastDiagnostics);
    if (busyNow) setBusy(true);
  });

  const loadStart = performance.now();
  registerCopy(PG_COPY);
  registerPageTitle("pg.title");
  status.textContent = t("pg.status.loading");
  // The std view renders at mount (the examples list renders through the
  // boot's default example below): a visitor opening the section meets the
  // whole library with its capability marking, unfiltered, before any
  // keystroke — the filter and the language switch re-render from here.
  renderStdList();
  void compiler().then(
    (loaded) => {
      api = loaded;
      const langService = createLanguageService(loaded);
      service = langService;
      langUi = attachLanguageUi(editorBox, editor, langService, {
        rename: (source, line, col, newName) => {
          const snapshot = new Map(files);
          snapshot.set(activeFile, source);
          return langService.renameProject(snapshot, activeFile, line, col, newName);
        },
        applyFileEdits,
      });
      outlineUi = attachOutlineUi(outlineBody, editor, service);
      editor.addExtensions([
        autocompletion({
          override: [rhoCompletionSource(service, siblingTabs)],
          activateOnTyping: true,
          icons: true,
        }),
        keymap.of([
          // The run chord, above CodeMirror's defaultKeymap (whose Mod-Enter
          // would otherwise insert a blank line as well). `mac` maps the same
          // chord to Cmd-Enter there, and plain Ctrl-Enter keeps working too.
          {
            key: "Mod-Enter",
            run: () => {
              void run();
              return true;
            },
            mac: "Mod-Enter",
          },
          {
            key: "Ctrl-Enter",
            run: () => {
              void run();
              return true;
            },
          },
          // Format on the save chord: the browser's own Ctrl/Cmd+S (save the
          // page) has nothing to offer here, and the editor's Format action
          // is what a programmer's fingers expect it to be. Always claimed
          // (even before the language service is up), so the browser never
          // opens its save dialog from inside the editor. `Mod-s` covers
          // Cmd-S on a Mac and Ctrl-S elsewhere; the explicit `Ctrl-s` adds
          // the Mac's Control-S, which `Mod` alone never names there.
          {
            key: "Mod-s",
            run: () => {
              if (formatReady) formatProgram();
              return true;
            },
          },
          {
            key: "Ctrl-s",
            run: () => {
              if (formatReady) formatProgram();
              return true;
            },
          },
        ]),
        rhoHoverTooltip(service),
        rhoSignatureHelp(service),
        rhoOccurrences(service),
        lintGutter(),
        // The debugger's gutter and stopped-line field join the same batch
        // (addExtensions replaces, never appends): with no breakpoints set
        // the gutter is an empty column — the ordinary editor.
        debugGutters.extension,
      ]);
      editor.setHighlighter((source) => tokenSpansOf(loaded, source));
      // The status strip's version segment joins once the compiler is in.
      compilerVersion = loaded.VERSION;
      renderEditorStatus();
      // The editor's Format and Rename come alive with the language service
      // (the hover toolbar's buttons, the toolbar's Format twin and the
      // context menu's items read this).
      formatReady = true;
      hoverFormat.disabled = false;
      formatButton.disabled = false;
      readyFacts = {
        kind: "ready",
        version: loaded.VERSION,
        ms: ms(performance.now() - loadStart),
      };
      renderStatus();
      check();
    },
    (error: unknown) => {
      readyFacts = { kind: "error", error: problem(error) };
      renderStatus();
    },
  );

  // ---- The docs cards' query, read once ----
  // `?code=` carries a card's program (encodeURIComponent-encoded, which
  // URLSearchParams decodes), `&file=<name>=<source>` each further pane of
  // a multi-file card. Empty strings are refused below: a link is either a
  // real program or absent.
  const codeQuery = new URLSearchParams(window.location.search);
  const codeMain = codeQuery.get("code") ?? "";
  const codeFiles: Array<{ name: string; source: string }> = [];
  if (codeMain !== "") {
    for (const entry of codeQuery.getAll("file")) {
      const separator = entry.indexOf("=");
      const name = separator <= 0 ? "" : entry.slice(0, separator);
      const source = separator <= 0 ? "" : entry.slice(separator + 1);
      if (name !== "" && source !== "" && name !== MAIN_FILE) {
        codeFiles.push({ name, source });
      }
    }
  }

  const shared = programFromUrl(window.location.href);
  const stdOpen = codeQuery.get("std") ?? "";
  if (shared !== undefined) {
    resetProject(shared);
    currentFile = undefined;
    shown = true;
    sharedShown = true;
    renderFileName();
    setShare(shared);
    void run();
  } else if (codeMain !== "") {
    // ---- The docs cards' door: `?code=<source>` (+ `&file=<name>=<source>`) ----
    // A docs page's "Run in playground" link lands here with the card's
    // program in the query (the build percent-encoded it; URLSearchParams
    // decodes it). The root file rides `code`; a multi-file card's other
    // panes ride repeated `file` params, so the card opens as the same
    // project it shows on the docs page. The adoption is the shared
    // program's flow with the extra tabs added; a link carries `?code=`,
    // `?std=`, or the `#c=` fragment, never more than one (the fragment
    // branch above ran first).
    resetProject(codeMain);
    for (const file of codeFiles) files.set(file.name, file.source);
    renderTabs();
    currentFile = undefined;
    shown = true;
    sharedShown = true;
    renderFileName();
    setShare(codeMain);
    void run();
  } else if (stdOpen !== "") {
    // ---- The std units' door: `?std=<unit>` ----
    // The std unit pages' source panels link here instead of carrying a
    // percent-encoded copy of the whole unit in every unit page's chunk:
    // the playground already embeds every unit's source (std-embed.ts), so
    // a ~20-byte param opens the same bytes the page shows. The unit joins
    // as a tab under its real path and the root is the toolchain's own
    // reading shape — a `main.rho` that imports the unit (a bare unit as
    // the root would compile its `pub fn`s as exports, and a generic export
    // is refused, E0236); the visitor calls the unit's functions from main.
    // The unit's own imports — std-spelled or the bare sibling spelling a
    // unit's source uses — resolve against the embedded layer, which the
    // door loads eagerly (ensureProjectStd only loads it once a std-spelled
    // import exists, and a unit's siblings are bare). The unit's tab is the
    // one showing (that is what the visitor clicked to read); Run compiles
    // the project from main. A stem the sources do not carry (or a failed
    // chunk load) leaves the first example standing — the page is never
    // left empty.
    void openStdUnit(stdOpen).then((opened) => {
      if (!opened && examples[0] !== undefined) void showExample(examples[0].file);
    });
  } else if (examples[0] !== undefined) {
    void showExample(examples[0].file);
  }

  /**
   * A handle for the site's browser tests (and for the curious): the editor
   * facade, so a test can drive the page the way a visitor's keyboard would —
   * `type` inserts text as a real typing transaction, which is what triggers
   * the completion popup on its own — and the project facade, which drives the
   * tabs the way the + control and the tab clicks do.
   */
  const rhoPlayground = {
    editor: {
      setText: (source: string) => editor.setText(source),
      getText: () => editor.getText(),
      selection: () => editor.selection(),
      setCaret: (pos: number) => editor.setSelection(pos, pos),
      type: (text: string) => editor.type(text),
      focus: () => editor.focus(),
      openCompletions: () => editor.openCompletions(),
      closeCompletions: () => editor.closeCompletions(),
      /** Viewport point of a document offset, for driving the mouse in tests. */
      coordsAt: (pos: number) => editor.coordsAtPos(pos),
    },
    project: {
      /** The file names behind the tabs, in tab order. */
      files: (): string[] => [...files.keys()],
      active: (): string => activeFile,
      main: (): string => mainFile,
      switchTo: (name: string): void => switchToFile(name),
      /** Create a tab; returns the refusal reason when the name is unusable. */
      addFile: (name: string): string | undefined => createFile(name),
      removeFile: (name: string): void => removeFile(name),
      setMain: (name: string): void => setMainFile(name),
      /** Set a file's source, whether or not its tab is the one showing. */
      write: (name: string, source: string): boolean => {
        if (!files.has(name)) return false;
        files.set(name, source);
        if (activeFile === name) editor.setText(source);
        else {
          renderTabs();
          checkSoon();
        }
        return true;
      },
    },
    std: {
      /**
       * The std units the project's imports reach — the resolved stems, in
       * first-reach order. The units are never tabs (see ensureProjectStd);
       * this is the honest answer to "which units does this program use".
       */
      units: (): string[] => [...stdImported],
    },
    input: {
      /**
       * The stdin strip's state: "text" while the textarea owns the input,
       * "file" with the loaded file's facts while it does. The kind is the
       * magic-byte sniff (pg-media's display hint), "" when it saw nothing.
       */
      state: (): { mode: "text" | "file"; name?: string; size?: number; kind?: string } =>
        loadedFile === undefined
          ? { mode: "text" }
          : { mode: "file", name: loadedFile.name, size: loadedFile.size, kind: loadedFile.kind },
      /**
       * Load bytes the way the picker (or a drop) does — the same adopt
       * path, tests included. Returns the refusal reason when the bytes
       * are over the cap, like the picker's status line.
       */
      setFile: (name: string, bytes: Uint8Array): string | undefined => adoptFile(name, bytes),
      /** Back to text mode, the way the strip's Clear button does. */
      clear: (): void => clearFile(),
    },
    examples: {
      /** The gallery's file names, in shipped order. */
      list: (): string[] => examples.map((example) => example.file),
      /** Load an example the way a gallery row's click does. */
      open: (file: string): Promise<void> => showExample(file),
    },
    ui: {
      /** The IDE shell: open/close the panel, its tab, reveal a sidebar piece. */
      openPanel: (tab?: string): void => shell.openPanel(tab),
      closePanel: (): void => shell.closePanel(),
      panelOpen: (): boolean => shell.panelOpen(),
      activeTab: (): string => shell.activeTab(),
      /** Reveal a named sidebar piece (a section, or an Explorer group). */
      setView: (view: string): void => shell.setView(view),
      /** True when the named sidebar section or group is open. */
      section: (name: string): boolean => shell.sectionOpen(name),
      /** The Explorer tree's file names, in tree order. */
      tree: (): string[] =>
        [...document.querySelectorAll("#file-tree .pg-file-open")].map(
          (node) => node.textContent ?? "",
        ),
    },
    tests: {
      /** The Tests tab's rows: name and recorded status, in file order. */
      entries: (): Array<{ name: string; state: string }> =>
        [...document.querySelectorAll(".pg-test-row")].map((row) => ({
          name: (row as HTMLElement).dataset["test"] ?? "",
          state: (row as HTMLElement).dataset["state"] ?? "",
        })),
      /** Run one suite by name (the row button's own flow). */
      run: (name: string): Promise<void> => runTestSuite(name),
    },
    debug: {
      /** The Tools toggle's flow (availability checked there). */
      toggle: (onFlag: boolean): void => applyDebugToggle(onFlag),
      on: (): boolean => debug.isOn(),
      available: (): boolean => debug.available(),
      phase: (): string => debug.phase(),
      /** The panel's state: breakpoints, stop, stack, locals, prints. */
      state: () => debug.state(),
      /** Toggle a breakpoint line (the gutter click's own path). */
      breakpoint: (line: number): void => debug.toggleLine(line),
      /** Run (compiles instrumented while the toggle is on). */
      run: (): Promise<void> => run(),
      /** Resume: "run" | "stepOver" | "stepIn" | "stepOut". */
      resume: (mode: string): void => debug.resume(mode as ResumeMode),
      stop: (): void => debug.stop(),
      /** The gutter's marked lines in the active tab (the field's truth). */
      gutterLines: (): number[] => debugGutters.lines(),
    },
  };
  (window as unknown as { rhoPlayground: typeof rhoPlayground }).rhoPlayground = rhoPlayground;

  /**
   * `?selftest` exercises the page the way a visitor would and leaves a report
   * on the `<html>` element for the site tests to read in a real browser.
   */
  async function selftest(): Promise<void> {
    await compiler().catch(() => undefined);
    const runs: Array<Record<string, string>> = [];
    for (const example of examples) {
      await showExample(example.file);
      runs.push({
        file: example.file,
        output: output.textContent ?? "",
        diagnostics: diagnosticsList.textContent ?? "",
        media: output.querySelector(".pg-media")?.getAttribute("data-kind") ?? "",
      });
    }

    // Type into the editor the way a keyboard does, then run.
    const typeAndRun = async (source: string): Promise<Record<string, string>> => {
      editor.setText(source);
      await run();
      return { output: output.textContent ?? "", diagnostics: diagnosticsList.textContent ?? "" };
    };
    const typed = await typeAndRun('fn main() -> i32 {\n  let x: i32 = "text";\n  x\n}\n');
    const trap = await typeAndRun("fn main() -> i32 {\n  7 / 0\n}\n");
    const timeout = await typeAndRun(
      "fn main() -> i32 {\n  let mut keepGoing = true;\n  let mut n = 0;\n  while keepGoing {\n    n += 1;\n  }\n  n\n}\n",
    );

    // A std import the visitor typed themselves: the unit resolves against
    // the embedded sources — no tab joins the strip, no picker, no fetch —
    // and the program compiles and runs through the project path.
    const stdProgram = 'import "std/hex";\n\nfn main() -> i32 {\n  hex.digitVal(51)\n}\n';
    const std = {
      ...(await typeAndRun(stdProgram)),
      tabs: rhoPlayground.project.files(),
      units: rhoPlayground.std.units(),
    };

    // An extern-carrying unit through the same door: std/clock's externs
    // bind the host clock at instantiate time (the run worker's wiring), so
    // a typed clock import answers with a real reading — monotonic time
    // only ever moves forward, so it is positive once the host has been up.
    const clockProgram =
      'import "std/clock";\n\nfn main() -> i32 {\n  if clock.monotonicMs() > 0.0 {\n    1\n  } else {\n    0\n  }\n}\n';
    const clock = await typeAndRun(clockProgram);

    // Language services: squiggly underlines under the diagnostics, a popup
    // that opens by typing alone (the VS Code behavior), a popup at the caret
    // on request (Ctrl+Space), and hover.
    const delay = (msValue: number) => new Promise((resolve) => setTimeout(resolve, msValue));
    const waitFor = async (holds: () => boolean, timeoutMs = 3000): Promise<boolean> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (holds()) return true;
        await delay(50);
      }
      return false;
    };
    const popupNode = (): HTMLElement | null => document.querySelector(".cm-tooltip-autocomplete");
    const errorProgram = 'fn main() -> i32 {\n  let x: i32 = "text";\n  x\n}\n';
    editor.setText(errorProgram);
    await run();
    const squiggleSeen = await waitFor(() => document.querySelectorAll(".cm-lintRange-error").length > 0);
    const squiggles = document.querySelectorAll(".cm-lintRange-error").length;

    // Typing alone opens the popup: type the `.` after `p` and wait.
    const memberProgram =
      "struct Point {\n  x: i32,\n  y: i32,\n}\n\nfn main() -> i32 {\n  let p = Point { x: 1, y: 2 };\n  p\n}\n";
    editor.setText(memberProgram);
    const memberCaret = memberProgram.indexOf("  p\n") + 3; // right after the `p`
    editor.setSelection(memberCaret, memberCaret);
    editor.type(".");
    const autoOpened = await waitFor(() => popupNode() !== null);
    const autoComplete = {
      open: autoOpened && popupNode() !== null,
      count: popupNode()?.querySelectorAll(".cm-completionLabel").length ?? 0,
      first: popupNode()?.querySelector(".cm-completionLabel")?.textContent ?? "",
    };

    // Ctrl+Space at the caret opens the popup too, Escape closes either.
    editor.setText(errorProgram);
    const caret = errorProgram.indexOf("  x\n") + 3;
    editor.setSelection(caret, caret);
    editor.openCompletions();
    const manualOpened = await waitFor(() => popupNode() !== null);
    const completion = {
      open: manualOpened && popupNode() !== null,
      count: popupNode()?.querySelectorAll(".cm-completionLabel").length ?? 0,
      first: popupNode()?.querySelector(".cm-completionLabel")?.textContent ?? "",
    };
    const content = document.querySelector(".cm-content");
    content?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    const escapeClosed = await waitFor(() => popupNode() === null);

    // The hover tooltip, rendered: rest the mouse on `main` in the error
    // program the way a visitor would (real client coordinates, one move, the
    // configured hover delay) and wait for the tooltip to appear.
    const mainPos = errorProgram.indexOf("main") + 2;
    const coords = rhoPlayground.editor.coordsAt(mainPos);
    let hoverRendered = false;
    let hoverText = "";
    if (coords !== undefined) {
      document
        .querySelector(".cm-content")
        ?.dispatchEvent(
          new MouseEvent("mousemove", {
            clientX: coords.left + 2,
            clientY: (coords.top + coords.bottom) / 2,
            bubbles: true,
          }),
        );
      hoverRendered = await waitFor(() => document.querySelector(".rho-hover") !== null, 2000);
      hoverText = document.querySelector(".rho-hover")?.textContent ?? "";
      document
        .querySelector(".cm-content")
        ?.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
    }

    const language = {
      squiggles,
      squiggleSeen,
      autoComplete,
      completion,
      escapeClosed,
      hover: service?.hover(errorProgram, 1, 5)?.contents ?? "",
      hoverRendered,
      hoverText,
      localInScope: (service?.completions(errorProgram, 2, 7) ?? []).some((item) => item.label === "x"),
    };

    document.documentElement.dataset["selftest"] = JSON.stringify({
      examples: runs,
      typed,
      trap,
      timeout,
      std,
      clock,
      language,
      highlighted: editorBox.querySelectorAll(".cm-editor .tok-k").length > 0,
      shared: programFromUrl(window.location.href) === editor.getText(),
      status: status.textContent,
    });
  }

  if (new URLSearchParams(window.location.search).has("selftest")) {
    void selftest();
  }

  // The saved language reaches the editor's label even when it was applied
  // before this mount ran (the provider's first effect preceded it).
  const savedLang = initialLang();
  if (savedLang !== "en") {
    const label = t("pg.stdin", savedLang);
    stdin.placeholder = label;
    stdin.setAttribute("aria-label", label);
    editor.view.contentDOM.setAttribute("aria-label", t("pg.file.source", savedLang));
  }
}
