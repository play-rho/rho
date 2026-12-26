/**
 * The playground's IDE shell: the layout engine behind the VS Code-style
 * page. It owns the four regions the old stacked page grew into —
 *
 *   sidebar     (stacked collapsible sections: Explorer, Outline, Tools)
 *   workbench   (the tabbed editor — the dominant region)
 *   bottom panel (Output / Problems / Input / Exports / Module / Tests)
 *   status bar  (static markup; the engine feeds its labels)
 *
 * — and the ways a visitor reshapes them: the sidebar's width (drag its
 * edge, or arrow it, or collapse it from the title bar), the bottom
 * panel's height (same three ways), the sections' open/closed states (the
 * headers' chevrons; registered by the engine, persisted here), and which
 * tab the panel shows. Every choice persists in localStorage, so a
 * returning visitor lands in the shape they left.
 *
 * The shell is framework-free vanilla DOM and knows nothing about rho: it
 * never reads the editor or the compiler. The page engine (playground.ts)
 * drives it through the `IdeShell` handle — registering its sections,
 * opening the panel after a run, wearing the problems badge, naming the
 * compiled module's size — and the shell never calls back except through
 * the two optional hooks.
 */

/** The regions and controls the shell wires. All are plain DOM elements. */
export interface IdeShellOptions {
  /** The `.pg-app` root (the class a stylesheet scopes the shell by). */
  root: HTMLElement;
  /** The `.pg-sidebar` element (resizable, collapsible, a drawer on phones). */
  sidebar: HTMLElement;
  /** The vertical separator between the sidebar and the workbench. */
  sideSplit: HTMLElement;
  /** The `.pg-panel` element (the bottom panel, `#pg-lower` in the page). */
  panel: HTMLElement;
  /** The horizontal separator between the editor and the bottom panel. */
  panelSplit: HTMLElement;
  /** The panel's tab strip (`.pg-panel-tabs`); its buttons switch views. */
  panelTabs: HTMLElement;
  /** The panel's view container; children carry `data-view`. */
  panelViews: HTMLElement;
  /** The panel header's close button. */
  panelClose: HTMLElement;
  /** The title bar's sidebar toggle. */
  sidebarToggle: HTMLElement;
  /** The title bar's panel toggle. */
  panelToggle: HTMLElement;
  /** The status bar's problems button (opens the Problems tab). */
  problemsToggle: HTMLElement;
  /** The mobile backdrop behind the drawer (tapped to close it). */
  backdrop: HTMLElement;
  /**
   * Called when the shell's flex layout has settled after a resize or a
   * collapse (desktop only): the page engine uses it to keep measured
   * geometry (e.g. the editor's status readouts) honest. Optional.
   */
  onLayout?: () => void;
}

/** The handle the page engine drives the shell through. */
export interface IdeShell {
  /**
   * Register one collapsible sidebar piece — a section (`.pg-sec`, named
   * by its `data-sec`) or a group inside one (`.pg-xgroup`, `data-group`).
   * The shell owns the open/closed state: the header's `aria-expanded`
   * and the body's visibility follow it, the click toggles it, and the
   * choice persists. `defaultOpen` applies only when nothing was saved.
   */
  registerSection(name: string, header: HTMLElement, defaultOpen: boolean): void;
  /** Open or close a registered section or group programmatically. */
  setSection(name: string, open: boolean): void;
  /** True when the named section or group is open (or unregistered). */
  sectionOpen(name: string): boolean;
  /**
   * Reveal the piece a sidebar view named (the old rail's names): open
   * it and its ancestors, then bring it into view. `explorer`,
   * `outline` and `share` name sections (`share` is the Tools section);
   * `examples` and `std` name the Explorer's groups.
   */
  setView(view: string): void;
  /**
   * Open the bottom panel, optionally switching it to `tab` first. The
   * opening height is the visitor's stored one — unless `fit` is set, when
   * the opening sizes itself to the content already on the page (the
   * engine's auto-open after a run, where a short output should not cost
   * the editor its majority).
   */
  openPanel(tab?: string, opts?: { fit?: boolean }): void;
  /** Close (collapse) the bottom panel. */
  closePanel(): void;
  /** Open the panel if it is closed, close it if it is open. */
  togglePanel(): void;
  /** The panel tab showing now. */
  activeTab(): string;
  /**
   * Grow the panel to its content, up to the engine-side cap — never
   * shrink it. The old "spend the cap before hiding anything" law: a run
   * whose output is taller than the stored height shows its last line
   * without a drag.
   */
  growPanelToContent(): void;
  /**
   * Wear the problems count: the panel tab's badge and the status bar's
   * problems button. `undefined` (or zero) hides both; the title text is
   * passed in the page's language by the caller.
   */
  setProblems(count: number | undefined, title: string): void;
  /** Name the compiled module's size in the status bar (or hide it). */
  setWasmLabel(text: string | undefined): void;
  /** True when the bottom panel is open. */
  panelOpen(): boolean;
  /** Re-read the persisted shape and apply it (a language switch re-runs it). */
  refresh(): void;
}

/** Where the persisted shape lives. */
const STORAGE_KEY = "rho.playground.shell";

/** The persisted shape. Numbers are px; strings name tabs; `sections` holds
 * the sidebar pieces' open/closed choices (a missing name = its default). */
interface ShellState {
  sideWidth: number;
  sideCollapsed: boolean;
  panelHeight: number;
  panelCollapsed: boolean;
  tab: string;
  sections: Record<string, boolean>;
}

/** The state this mount starts from (before the persisted shape applies). */
const DEFAULTS: ShellState = {
  sideWidth: 232,
  sideCollapsed: false,
  panelHeight: 180,
  panelCollapsed: true,
  tab: "output",
  sections: {},
};

  /** The sidebar's width floor and ceiling (px). */
  const SIDE_MIN = 170;
  const SIDE_MAX = 480;
  /** One arrow-key press on the sidebar's edge moves it by a row's width. */
  const SIDE_STEP = 24;
  /** The bottom panel's height floor: a slim strip still shows the tabs. */
  const PANEL_MIN = 96;
  /** One arrow-key press on the panel's edge moves it by two rows of code. */
  const PANEL_STEP = 32;
  /**
   * The panel's stored height, absent a visitor's own choice: tall enough
   * for a small run's output and its tabs, small enough that the editor
   * keeps its majority at a laptop's height.
   */
  const PANEL_DEFAULT = 180;
/**
 * The engine-side cap the grow-to-content law spends before an internal
 * scroll may hide anything: the panel never takes more than this share of
 * the frame, so the editor keeps its majority however chatty a run is.
 */
const PANEL_CAP_SHARE = 0.42;

/** True below the stacked breakpoint, where the sidebar is a drawer. */
function isNarrow(): boolean {
  return window.matchMedia("(max-width: 980px)").matches;
}

/** Read a saved state, dropping anything the current DOM cannot honor. */
function loadState(knownTabs: string[]): ShellState {
  const state: ShellState = { ...DEFAULTS, sections: {} };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return state;
    const saved = JSON.parse(raw) as Partial<ShellState>;
    if (typeof saved.sideWidth === "number" && Number.isFinite(saved.sideWidth)) {
      state.sideWidth = saved.sideWidth;
    }
    if (typeof saved.sideCollapsed === "boolean") state.sideCollapsed = saved.sideCollapsed;
    if (typeof saved.panelHeight === "number" && Number.isFinite(saved.panelHeight)) {
      state.panelHeight = saved.panelHeight;
    }
    if (typeof saved.panelCollapsed === "boolean") state.panelCollapsed = saved.panelCollapsed;
    if (typeof saved.tab === "string" && knownTabs.includes(saved.tab)) state.tab = saved.tab;
    if (saved.sections !== null && typeof saved.sections === "object") {
      for (const [name, open] of Object.entries(saved.sections)) {
        if (typeof open === "boolean") state.sections[name] = open;
      }
    }
  } catch {
    // Storage may be unavailable (private mode) or hold an old shape; the
    // defaults stand.
  }
  return state;
}

function saveState(state: ShellState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Without storage the shape still applies, just for this page view.
  }
}

/** Attach the shell's behavior to the page's regions. */
export function attachIdeShell(options: IdeShellOptions): IdeShell {
  const {
    root,
    sidebar,
    sideSplit,
    panel,
    panelSplit,
    panelTabs,
    panelViews,
    panelClose,
    sidebarToggle,
    panelToggle,
    problemsToggle,
    backdrop,
    onLayout,
  } = options;

  const knownTabs = [...panelTabs.querySelectorAll<HTMLElement>("[data-tab]")].map(
    (node) => node.dataset["tab"] ?? "",
  );

  let state = loadState(knownTabs);
  /** Whether the phone drawer is open (desktop uses `sideCollapsed`). */
  let drawerOpen = false;

  /**
   * The registered sidebar pieces, by name: the header element (whose
   * `aria-expanded` follows the state), the body owner (the element the
   * `is-open` class lands on — the section or group itself), and the
   * default for a visitor who never chose.
   */
  const sections = new Map<string, { owner: HTMLElement; header: HTMLElement; defaultOpen: boolean }>();

  const frame = () => root.querySelector<HTMLElement>(".pg-frame");

  /** The panel's ceiling: its floor, the editor's floor, and the cap. */
  function panelMax(): number {
    const box = frame();
    if (box === null) return PANEL_MIN + PANEL_STEP * 10;
    const editorFloor = 240 + 36; // the editor's CSS floor + the tab strip
    const byCap = Math.round(box.clientHeight * PANEL_CAP_SHARE);
    const byFloor = box.clientHeight - editorFloor;
    return Math.max(PANEL_MIN, Math.min(byCap, byFloor));
  }

  function clampPanelHeight(height: number): number {
    return Math.round(Math.min(Math.max(height, PANEL_MIN), panelMax()));
  }

  /**
   * The ceiling on the PAGE's own panel decisions (the run's auto-open fit
   * and a run's grow-to-content): the height that still leaves the editor
   * the viewport's majority — the IDE law the site tests pin at desktop and
   * laptop windows. A visitor's own drag keeps the frame cap instead:
   * trading the majority away by hand is the visitor's call, the page
   * never takes it by itself.
   */
  function pageFitMax(): number {
    const box = frame();
    if (box === null) return PANEL_MIN;
    const fixed = 36 + panelSplit.offsetHeight; // the tab strip + the separator
    const byMajority = Math.floor(box.clientHeight - fixed - window.innerHeight * 0.55);
    return Math.max(PANEL_MIN, byMajority);
  }

  function clampSideWidth(width: number): number {
    const box = frame();
    const ceiling = box === null ? SIDE_MAX : Math.min(SIDE_MAX, box.clientWidth - 320);
    return Math.round(Math.min(Math.max(width, SIDE_MIN), Math.max(SIDE_MIN, ceiling)));
  }

  /** Apply the whole state to the DOM (the one place classes get decided). */
  function apply(): void {
    const narrow = isNarrow();
    // Sidebar: the width rides inline style on wide screens (the stylesheet
    // keeps the floor and ceiling); a narrow viewport is the drawer, where
    // the width is the CSS's business.
    sidebar.style.width = narrow ? "" : `${state.sideWidth}px`;
    root.classList.toggle("is-side-collapsed", state.sideCollapsed && !narrow);
    root.classList.toggle("is-drawer-open", narrow && drawerOpen);
    // Bottom panel: the height rides inline style; the collapsed class
    // hides the panel and its separator entirely.
    panel.style.height = state.panelCollapsed ? "" : `${clampPanelHeight(state.panelHeight)}px`;
    root.classList.toggle("is-panel-collapsed", state.panelCollapsed);
    setTab(state.tab);
    syncSeparators();
    if (!narrow && onLayout !== undefined) onLayout();
  }

  // ---- The sidebar's collapsible sections ----

  /** One place writes a piece's open state onto its DOM. */
  function applySection(name: string): void {
    const piece = sections.get(name);
    if (piece === undefined) return;
    const open = state.sections[name] ?? piece.defaultOpen;
    piece.owner.classList.toggle("is-open", open);
    piece.header.setAttribute("aria-expanded", String(open));
  }

  /** Register a collapsible sidebar piece (a section or a group). */
  function registerSection(name: string, header: HTMLElement, defaultOpen: boolean): void {
    header.addEventListener("click", () => {
      const current = state.sections[name] ?? defaultOpen;
      state.sections[name] = !current;
      applySection(name);
      persist();
    });
    // The owner is the piece itself (the element the is-open class and the
    // stylesheet's hidden-body rule key on), not the header's row.
    const owner = header.closest<HTMLElement>(".pg-sec, .pg-xgroup");
    sections.set(name, { owner: owner ?? header, header, defaultOpen });
    applySection(name);
  }

  function setSection(name: string, open: boolean): void {
    if (!sections.has(name)) return;
    state.sections[name] = open;
    applySection(name);
    persist();
  }

  function sectionOpen(name: string): boolean {
    const piece = sections.get(name);
    if (piece === undefined) return true;
    return state.sections[name] ?? piece.defaultOpen;
  }

  /**
   * The old rail's view names, mapped onto the stacked pieces: `examples`
   * and `std` live inside the Explorer section, `share` is the Tools
   * section under its other name. Revealing opens each named piece in
   * order and brings the last into view.
   */
  const VIEW_PIECES: Record<string, string[]> = {
    explorer: ["explorer"],
    examples: ["explorer", "examples"],
    std: ["explorer", "std"],
    outline: ["outline"],
    share: ["tools"],
    tools: ["tools"],
  };

  /** Open the pieces a view name stands for and scroll the last into view. */
  function revealView(view: string): void {
    const names = VIEW_PIECES[view];
    if (names === undefined) return;
    let last: HTMLElement | undefined;
    for (const name of names) {
      setSection(name, true);
      const piece = sections.get(name);
      if (piece !== undefined) last = piece.owner;
    }
    last?.scrollIntoView({ block: "nearest" });
  }

  /** The separators only exist as controls while both of their panes show. */
  function syncSeparators(): void {
    const narrow = isNarrow();
    sideSplit.setAttribute("aria-hidden", String(narrow || state.sideCollapsed));
    panelSplit.setAttribute("aria-hidden", String(state.panelCollapsed));
    // tabindex follows visibility: a hidden separator is not a Tab stop.
    if (narrow || state.sideCollapsed) sideSplit.removeAttribute("tabindex");
    else sideSplit.setAttribute("tabindex", "0");
    if (state.panelCollapsed) panelSplit.removeAttribute("tabindex");
    else panelSplit.setAttribute("tabindex", "0");
  }

  /** Activate the panel tab `name` (clamped to a tab that exists). */
  function setTab(name: string): void {
    const tab = knownTabs.includes(name) ? name : knownTabs[0] ?? "output";
    state.tab = tab;
    for (const button of panelTabs.querySelectorAll<HTMLElement>("[data-tab]")) {
      const active = (button.dataset["tab"] ?? "") === tab;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
    }
    for (const view of panelViews.querySelectorAll<HTMLElement>("[data-view]")) {
      view.classList.toggle("is-active", (view.dataset["view"] ?? "") === tab);
    }
  }

  function persist(): void {
    saveState(state);
  }

  // ---- The bottom panel's tab strip ----

  panelTabs.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>("[data-tab]");
    if (button === null) return;
    setTab(button.dataset["tab"] ?? "");
    persist();
  });

  // Arrow keys walk the tab strip when it holds the focus (the roving
  // tabindex), the way a radio group does.
  panelTabs.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    const at = knownTabs.indexOf(state.tab);
    const next =
      event.key === "ArrowRight" ? (at + 1) % knownTabs.length : (at - 1 + knownTabs.length) % knownTabs.length;
    setTab(knownTabs[next] ?? state.tab);
    panelTabs.querySelector<HTMLElement>(`[data-tab="${state.tab}"]`)?.focus();
    persist();
    event.preventDefault();
  });

  panelClose.addEventListener("click", () => shell.closePanel());
  panelToggle.addEventListener("click", () => shell.togglePanel());

  // ---- The status bar's problems button opens the Problems tab ----

  problemsToggle.addEventListener("click", () => shell.openPanel("problems"));

  // ---- Dragging: one helper for both separators ----

  /**
   * Wire a separator for pointer dragging (with capture, so a drag keeps
   * running outside the bar) and arrow keys. `measure` reads the pane's
   * current size; `resize` writes the dragged value. A hidden separator
   * (aria-hidden) accepts neither.
   */
  function wireSplit(
    bar: HTMLElement,
    read: () => number,
    resize: (value: number) => void,
    axis: "x" | "y",
  ): void {
    bar.addEventListener("pointerdown", (event) => {
      if (bar.getAttribute("aria-hidden") === "true") return;
      event.preventDefault();
      const start = read();
      const startAt = axis === "x" ? event.clientX : event.clientY;
      const onMove = (move: PointerEvent) => {
        const at = axis === "x" ? move.clientX : move.clientY;
        // The sidebar grows rightward; the panel grows upward.
        resize(start + (axis === "x" ? at - startAt : startAt - at));
      };
      const onUp = () => {
        bar.classList.remove("is-dragging");
        bar.removeEventListener("pointermove", onMove);
        bar.removeEventListener("pointerup", onUp);
        bar.removeEventListener("pointercancel", onUp);
        persist();
      };
      bar.addEventListener("pointermove", onMove);
      bar.addEventListener("pointerup", onUp);
      bar.addEventListener("pointercancel", onUp);
      try {
        bar.setPointerCapture(event.pointerId);
      } catch {
        // An already-gone pointer cannot be captured; the drag still works
        // while the pointer stays over the bar.
      }
      bar.classList.add("is-dragging");
    });

    bar.addEventListener("keydown", (event) => {
      if (bar.getAttribute("aria-hidden") === "true") return;
      const positive =
        axis === "x"
          ? event.key === "ArrowRight"
          : event.key === "ArrowUp"; // up grows the panel
      const negative =
        axis === "x"
          ? event.key === "ArrowLeft"
          : event.key === "ArrowDown";
      if (!positive && !negative) {
        if (event.key === "Home") {
          resize(axis === "x" ? SIDE_MIN : PANEL_MIN);
          event.preventDefault();
        }
        return;
      }
      const step = (axis === "x" ? SIDE_STEP : PANEL_STEP) * (positive ? 1 : -1);
      resize(read() + step);
      event.preventDefault();
    });
  }

  wireSplit(
    sideSplit,
    () => state.sideWidth,
    (value) => {
      state.sideWidth = clampSideWidth(value);
      state.sideCollapsed = false;
      apply();
    },
    "x",
  );

  wireSplit(
    panelSplit,
    () => state.panelHeight,
    (value) => {
      state.panelHeight = clampPanelHeight(value);
      state.panelCollapsed = false;
      apply();
    },
    "y",
  );

  // ---- The sidebar toggle (collapse on desktop, the drawer on phones) ----

  function setDrawer(open: boolean): void {
    drawerOpen = open;
    root.classList.toggle("is-drawer-open", open && isNarrow());
    backdrop.hidden = !(open && isNarrow());
    sidebarToggle.setAttribute("aria-expanded", String(open || !isNarrow()));
  }

  sidebarToggle.addEventListener("click", () => {
    if (isNarrow()) setDrawer(!drawerOpen);
    else {
      state.sideCollapsed = !state.sideCollapsed;
      apply();
      persist();
    }
  });

  backdrop.addEventListener("click", () => setDrawer(false));
  // Escape's two honest ways out, decided by where the focus sits: the
  // phone drawer closes from anywhere; the bottom panel closes when the
  // focus sits inside it (a desktop editor's panel law). An event a popup
  // already claimed (a completion list, a tooltip) stands down through its
  // defaultPrevented guard — only unclaimed Escapes reach these.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (drawerOpen) {
      setDrawer(false);
      return;
    }
    if (!state.panelCollapsed && panel.contains(document.activeElement)) {
      event.preventDefault();
      shell.closePanel();
    }
  });

  // ---- Crossing the stacked breakpoint: inline sizes stand down ----

  const media = window.matchMedia("(max-width: 980px)");
  const onMedia = () => {
    // Crossing widths drops the inline pixel sizes (the drawer and the
    // stacked flow are the stylesheet's business) and re-applies state.
    apply();
  };
  if (typeof media.addEventListener === "function") {
    media.addEventListener("change", onMedia);
  } else {
    media.addListener(onMedia); // older engines
  }

  /**
   * The height the panel's showing content wants: the header row plus the
   * showing view's scroll height (the view is the scroller). Undefined when
   * the pieces are not measurable.
   */
  function measurePanelContent(): number | undefined {
    const view = panelViews.querySelector<HTMLElement>("[data-view].is-active");
    const head = panel.querySelector<HTMLElement>(".pg-panel-head");
    if (view === null || head === null) return undefined;
    return head.offsetHeight + view.scrollHeight + 2;
  }

  // ---- The handle ----

  const shell: IdeShell = {
    openPanel(tab, opts = {}) {
      const wasCollapsed = state.panelCollapsed;
      state.panelCollapsed = false;
      if (tab !== undefined) setTab(tab);
      if (isNarrow()) {
        // The stacked flow has no height to trade: show the panel, keep
        // the stylesheet's size.
        apply();
        persist();
        return;
      }
      if (!(wasCollapsed && opts.fit === true)) {
        state.panelHeight = clampPanelHeight(Math.max(state.panelHeight, PANEL_DEFAULT));
        apply();
        persist();
        return;
      }
      // The engine's auto-open after a run: fit the opening to the content
      // already on the page, so a short output costs the editor nothing and
      // a long one takes its capped share. A visitor's own stored height
      // stands when they opened the panel by hand. The panel has to be laid
      // out before its content measures (a hidden view's scrollHeight is 0),
      // so the stored height applies first, then the fit.
      state.panelHeight = clampPanelHeight(Math.max(state.panelHeight, PANEL_DEFAULT));
      apply();
      const measured = measurePanelContent();
      if (measured !== undefined) {
        // The fit is the page's own decision, so it keeps the editor's
        // viewport majority even when the content wants more (a chatty
        // default program at a laptop's height): the view scrolls, the
        // editor keeps its law.
        state.panelHeight = clampPanelHeight(Math.min(measured, pageFitMax()));
        panel.style.height = `${state.panelHeight}px`;
        if (onLayout !== undefined) onLayout();
      }
      persist();
    },

    closePanel() {
      state.panelCollapsed = true;
      apply();
      persist();
    },

    togglePanel() {
      if (state.panelCollapsed) shell.openPanel();
      else shell.closePanel();
    },

    activeTab() {
      return state.tab;
    },

    growPanelToContent() {
      if (state.panelCollapsed || isNarrow()) return;
      // The cap the clamp applies on resize also bounds growth; a panel
      // whose content is smaller stays where the visitor put it (never
      // shrinks — fitting is the auto-open's one-time decision). The run's
      // growth spends the cap before hiding output behind a scroll: the
      // panel is already in view here, and the editor keeps its floor
      // (panelMax's byFloor) however chatty the run is.
      const needed = measurePanelContent();
      if (needed === undefined) return;
      const current = panel.offsetHeight;
      if (needed > current + 1) {
        state.panelHeight = clampPanelHeight(needed);
        panel.style.height = `${state.panelHeight}px`;
      }
    },

    setProblems(count, title) {
      const shown = count !== undefined && count > 0;
      const badge = panelTabs.querySelector<HTMLElement>("[data-badge='problems']");
      if (badge !== null) {
        badge.hidden = !shown;
        badge.textContent = shown ? String(count) : "";
      }
      problemsToggle.hidden = !shown;
      problemsToggle.title = title;
      problemsToggle.setAttribute("aria-label", title);
      const countNode = root.querySelector<HTMLElement>("[data-role='problems-count']");
      if (countNode !== null) countNode.textContent = shown ? String(count) : "";
    },

    setWasmLabel(text) {
      const node = root.querySelector<HTMLElement>("[data-role='status-wasm']");
      if (node === null) return;
      node.hidden = text === undefined;
      node.textContent = text ?? "";
    },

    registerSection(name, header, defaultOpen) {
      registerSection(name, header, defaultOpen);
    },

    setSection(name, open) {
      setSection(name, open);
    },

    sectionOpen(name) {
      return sectionOpen(name);
    },

    setView(view) {
      revealView(view);
    },

    panelOpen() {
      return !state.panelCollapsed;
    },

    refresh() {
      // The titles the engine owns (badge, problems button) are re-rendered
      // by the engine itself; the shell only re-applies its own state.
      apply();
    },
  };

  apply();
  return shell;
}
