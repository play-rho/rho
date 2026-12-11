/**
 * Editor UI for the playground's language services: squiggly underlines for
 * diagnostics, a hover tooltip, a Ctrl+Space completion popup, an F2 rename
 * box and a soft highlight of every occurrence of the caret's symbol, built
 * on `LanguageService` from @play-rho/playground.
 *
 * The editor is a transparent textarea over a highlighted copy of its text,
 * both set in one monospace face, so every caret-to-pixel mapping here is
 * plain arithmetic over the measured character width — no measurement mirror
 * is needed. Overlays live inside the editor box and scroll with the
 * textarea; the completion popup is keyboard driven (arrows, Enter/Tab,
 * Escape) and closes on blur, scroll and clicks.
 */

import type {
  LanguageService,
  LocatedDiagnostic,
  ServiceCompletion,
  ServiceCompletionKind,
  ServiceHighlight,
  ServiceRename,
  ServiceRenameError,
  ServiceTextEdit,
} from "@play-rho/playground";

export interface LanguageUi {
  /** Redraw the squiggly underlines for `diagnostics` over `source`. */
  updateDiagnostics(source: string, diagnostics: readonly LocatedDiagnostic[]): void;
  /** Open the rename box for the symbol under the caret (the F2 flow). */
  startRename(): void;
}

/** How long after a caret move the occurrence highlight is recomputed. */
const HIGHLIGHT_DELAY_MS = 180;

interface Metrics {
  charWidth: number;
  lineHeight: number;
  padLeft: number;
  padTop: number;
  tabWidth: number;
}

/** Short chip shown before a completion label. */
const KIND_CHIPS: Record<ServiceCompletionKind, string> = {
  keyword: "kw",
  function: "fn",
  method: "mth",
  variable: "var",
  field: "fld",
  struct: "str",
  enum: "enm",
  enumMember: "enu",
  type: "typ",
};

function isIdentChar(ch: number): boolean {
  return (
    (ch >= 65 && ch <= 90) ||
    (ch >= 97 && ch <= 122) ||
    (ch >= 48 && ch <= 57) ||
    ch === 95
  );
}

/** The identifier prefix that ends at `offset` (possibly empty). */
function identPrefix(source: string, offset: number): string {
  let start = Math.max(0, Math.min(offset, source.length));
  while (start > 0 && isIdentChar(source.charCodeAt(start - 1))) start--;
  return source.slice(start, offset);
}

/** The offset of the first character of every line of `source`. */
function lineStartsOf(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

/** The text of one line, without its newline. */
function lineTextOf(source: string, starts: number[], line: number): string {
  const start = starts[Math.min(line, starts.length - 1)] ?? source.length;
  const next = line + 1 < starts.length ? starts[line + 1]! - 1 : source.length;
  let text = source.slice(start, Math.max(start, next));
  if (text.endsWith("\r")) text = text.slice(0, -1);
  return text;
}

/** 0-based line and column of an offset, over the precomputed line starts. */
function lineColOf(
  source: string,
  offset: number,
  starts: number[],
): { line: number; col: number } {
  const clamped = Math.max(0, Math.min(offset, source.length));
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (starts[mid]! <= clamped) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo, col: clamped - starts[lo]! };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

/**
 * Attach the language-service UI to the editor box (the `.editor` container
 * holding the backdrop `<pre>` and the textarea). All listeners are attached
 * here; the page only feeds diagnostics in.
 */
export function attachLanguageUi(
  editorBox: HTMLElement,
  textarea: HTMLTextAreaElement,
  service: LanguageService,
): LanguageUi {
  let metrics: Metrics | undefined;

  // Font metrics of the textarea, measured once. The editor's monospace face
  // makes one character exactly one `charWidth` wide, tabs excepted.
  const measure = (): Metrics => {
    if (metrics !== undefined) return metrics;
    const style = getComputedStyle(textarea);
    const fontSize = Number.parseFloat(style.fontSize) || 14;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const width = ctx !== null ? ctx.measureText("0".repeat(64)).width / 64 : Number.NaN;
    const charWidth = Number.isFinite(width) && width > 0 ? width : fontSize * 0.6;
    const tabSize = Number.parseFloat(style.tabSize);
    metrics = {
      charWidth,
      lineHeight: Number.parseFloat(style.lineHeight) || fontSize * 1.65,
      padLeft: Number.parseFloat(style.paddingLeft) || 0,
      padTop: Number.parseFloat(style.paddingTop) || 0,
      tabWidth: charWidth * (Number.isFinite(tabSize) && tabSize > 0 ? tabSize : 2),
    };
    return metrics;
  };

  /** x of the caret before `col` characters of `lineText`, in content pixels. */
  const advanceOf = (lineText: string, col: number, m: Metrics): number => {
    let x = 0;
    const end = Math.min(col, lineText.length);
    for (let i = 0; i < end; i++) {
      if (lineText.charCodeAt(i) === 9) {
        x = Math.ceil((x + 1) / m.tabWidth) * m.tabWidth;
      } else {
        x += m.charWidth;
      }
    }
    return x;
  };

  /** Content-space point from a client-space mouse position. */
  const pointOfEvent = (event: MouseEvent): { x: number; y: number } => {
    const rect = textarea.getBoundingClientRect();
    return {
      x: event.clientX - rect.left + textarea.scrollLeft,
      y: event.clientY - rect.top + textarea.scrollTop,
    };
  };

  // ---- Diagnostics: squiggly underlines at the reported ranges ----

  const diagLayer = document.createElement("div");
  diagLayer.className = "editor-diag";
  diagLayer.setAttribute("aria-hidden", "true");
  editorBox.append(diagLayer);

  const syncDiagScroll = (): void => {
    diagLayer.scrollTop = textarea.scrollTop;
    diagLayer.scrollLeft = textarea.scrollLeft;
  };

  const updateDiagnostics = (source: string, diagnostics: readonly LocatedDiagnostic[]): void => {
    const m = measure();
    diagLayer.replaceChildren();
    syncDiagScroll();
    const starts = lineStartsOf(source);
    for (const diagnostic of diagnostics) {
      const start = lineColOf(source, diagnostic.start, starts);
      const end = lineColOf(source, Math.max(diagnostic.end, diagnostic.start), starts);
      for (let line = start.line; line <= end.line; line++) {
        const lineText = lineTextOf(source, starts, line);
        const from = line === start.line ? start.col : 0;
        const to = line === end.line ? end.col : lineText.length;
        // The squiggle is a wavy underline under the range's own text, so it
        // is exactly as wide as the offending source. An empty range (e.g. at
        // end of file) still underlines one character, so it stays visible.
        const sliceEnd = Math.max(to, Math.min(from + 1, lineText.length));
        const marker = document.createElement("span");
        marker.textContent = lineText.slice(from, sliceEnd) || " ";
        marker.className =
          diagnostic.severity === "warning" ? "editor-diag-warn" : "editor-diag-error";
        marker.style.left = `${m.padLeft + advanceOf(lineText, from, m)}px`;
        marker.style.top = `${m.padTop + line * m.lineHeight}px`;
        diagLayer.append(marker);
      }
    }
  };

  // ---- Caret symbol highlight: every occurrence of the symbol under the
  // caret, drawn as a soft background like the editor's own selection. The
  // query rides the language service's cached analysis, and the debounce
  // keeps caret scrolling cheap; a caret on whitespace, a keyword or a string
  // resolves to nothing and leaves the layer empty.

  const hlLayer = document.createElement("div");
  hlLayer.className = "editor-hl";
  hlLayer.setAttribute("aria-hidden", "true");
  editorBox.append(hlLayer);

  const syncHlScroll = (): void => {
    hlLayer.scrollTop = textarea.scrollTop;
    hlLayer.scrollLeft = textarea.scrollLeft;
  };

  const clearHighlights = (): void => {
    if (hlLayer.childElementCount > 0) hlLayer.replaceChildren();
  };

  const updateHighlights = (source: string, highlights: readonly ServiceHighlight[]): void => {
    const m = measure();
    hlLayer.replaceChildren();
    syncHlScroll();
    const starts = lineStartsOf(source);
    for (const highlight of highlights) {
      // An occurrence is an identifier: it never spans lines.
      const start = lineColOf(source, highlight.start, starts);
      const end = lineColOf(source, Math.max(highlight.end, highlight.start), starts);
      const lineText = lineTextOf(source, starts, start.line);
      const marker = document.createElement("span");
      // The span holds its text invisible, so the background is exactly as
      // wide as the occurrence — the same trick the squiggles use.
      marker.textContent = lineText.slice(start.col, end.col) || " ";
      marker.className = "editor-hl-mark";
      marker.style.left = `${m.padLeft + advanceOf(lineText, start.col, m)}px`;
      marker.style.top = `${m.padTop + start.line * m.lineHeight}px`;
      hlLayer.append(marker);
    }
  };

  const refreshHighlights = (): void => {
    if (document.activeElement !== textarea) return;
    const source = textarea.value;
    let highlights: readonly ServiceHighlight[] = [];
    try {
      const starts = lineStartsOf(source);
      const caret = Math.min(textarea.selectionStart, source.length);
      const { line, col } = lineColOf(source, caret, starts);
      highlights = service.documentHighlights(source, line + 1, col + 1);
    } catch {
      highlights = [];
    }
    updateHighlights(source, highlights);
  };

  let hlTimer: number | undefined;

  const scheduleHighlights = (): void => {
    window.clearTimeout(hlTimer);
    hlTimer = window.setTimeout(refreshHighlights, HIGHLIGHT_DELAY_MS);
  };

  // Caret moves arrive as selectionchange events, like the outline's
  // current-entry tracking; typing moves the caret too, so the input path
  // only needs to reschedule against the new source.
  document.addEventListener("selectionchange", scheduleHighlights);

  // ---- Completion popup ----

  const popup = document.createElement("div");
  popup.className = "completion";
  popup.setAttribute("role", "listbox");
  popup.setAttribute("aria-label", "Completions");
  popup.hidden = true;
  editorBox.append(popup);

  let popupAll: readonly ServiceCompletion[] = [];
  let popupItems: readonly ServiceCompletion[] = [];
  let popupSelected = 0;
  let popupPrefix = "";
  let popupWordStart = 0;

  const closePopup = (): void => {
    if (popup.hidden) return;
    popup.hidden = true;
    popup.replaceChildren();
    popupAll = [];
    popupItems = [];
    popupPrefix = "";
  };

  const renderPopup = (): void => {
    const rows = popupItems.map((item, index) => {
      const row = document.createElement("button");
      row.type = "button";
      row.setAttribute("role", "option");
      row.className = "completion-item" + (index === popupSelected ? " is-selected" : "");

      const kind = document.createElement("span");
      kind.className = item.kind !== undefined ? `completion-kind is-${item.kind}` : "completion-kind";
      kind.textContent = item.kind !== undefined ? KIND_CHIPS[item.kind] : "·";

      const label = document.createElement("span");
      label.className = "completion-label";
      label.textContent = item.label;

      row.append(kind, label);
      if (item.detail !== undefined) {
        const detail = document.createElement("span");
        detail.className = "completion-detail";
        detail.textContent = item.detail;
        row.append(detail);
      }
      // The popup must not steal the textarea's focus: mousedown keeps it,
      // so the completion inserts into a caret that never moved.
      row.addEventListener("mousedown", (event) => {
        event.preventDefault();
        popupSelected = index;
        insertSelected();
      });
      return row;
    });
    popup.replaceChildren(...rows);
    rows[popupSelected]?.scrollIntoView({ block: "nearest" });
  };

  /** Place the popup under (or above) the word being completed. */
  const placePopup = (): void => {
    const m = measure();
    const source = textarea.value;
    const starts = lineStartsOf(source);
    const { line, col } = lineColOf(source, popupWordStart, starts);
    const lineText = lineTextOf(source, starts, line);
    const x = m.padLeft + advanceOf(lineText, col, m) - textarea.scrollLeft;
    const below = m.padTop + (line + 1) * m.lineHeight - textarea.scrollTop;
    const above = m.padTop + line * m.lineHeight - textarea.scrollTop;
    let top = below + 4;
    if (top + popup.offsetHeight > editorBox.clientHeight - 4) {
      top = above - popup.offsetHeight - 4;
    }
    popup.style.left = `${clamp(x, 4, Math.max(4, editorBox.clientWidth - popup.offsetWidth - 4))}px`;
    popup.style.top = `${clamp(top, 4, Math.max(4, editorBox.clientHeight - popup.offsetHeight - 4))}px`;
  };

  const openCompletion = (): void => {
    try {
      const source = textarea.value;
      const caret = Math.min(textarea.selectionStart, source.length);
      const prefix = identPrefix(source, caret);
      const starts = lineStartsOf(source);
      const { line, col } = lineColOf(source, caret, starts);
      popupAll = service.completions(source, line + 1, col + 1);
      const wanted = prefix.toLowerCase();
      const items = popupAll.filter((item) => item.label.toLowerCase().startsWith(wanted));
      if (items.length === 0) {
        closePopup();
        return;
      }
      popupItems = items;
      popupPrefix = prefix;
      popupWordStart = caret - prefix.length;
      popupSelected = 0;
      // Visible before measuring: the placement below reads the popup's box.
      popup.hidden = false;
      renderPopup();
      placePopup();
    } catch {
      closePopup();
    }
  };

  /** The visitor kept typing while the popup is open: refilter in place. */
  const refreshPopup = (): void => {
    if (popup.hidden) return;
    const source = textarea.value;
    const caret = Math.min(textarea.selectionStart, source.length);
    const prefix = identPrefix(source, caret);
    // The word must have grown or shrunk at its end; anything else (a `.`, a
    // moved caret) is no longer the completion this popup was opened for.
    if (!(prefix.startsWith(popupPrefix) || popupPrefix.startsWith(prefix))) {
      closePopup();
      return;
    }
    const wanted = prefix.toLowerCase();
    const items = popupAll.filter((item) => item.label.toLowerCase().startsWith(wanted));
    if (items.length === 0) {
      closePopup();
      return;
    }
    popupItems = items;
    popupPrefix = prefix;
    popupWordStart = caret - prefix.length;
    popupSelected = clamp(popupSelected, 0, items.length - 1);
    renderPopup();
    placePopup();
  };

  const movePopup = (delta: number): void => {
    if (popupItems.length === 0) return;
    popupSelected = (popupSelected + delta + popupItems.length) % popupItems.length;
    renderPopup();
  };

  const insertSelected = (): void => {
    const item = popupItems[popupSelected];
    if (item === undefined) return;
    const wordStart = popupWordStart;
    const end = textarea.selectionEnd;
    closePopup();
    textarea.setRangeText(item.label, wordStart, end, "end");
    textarea.dispatchEvent(new Event("input"));
    textarea.focus();
  };

  // ---- Rename box (F2) ----

  const renameBox = document.createElement("div");
  renameBox.className = "rename";
  renameBox.setAttribute("role", "dialog");
  renameBox.setAttribute("aria-label", "Rename symbol");
  renameBox.hidden = true;
  editorBox.append(renameBox);

  const renameInput = document.createElement("input");
  renameInput.className = "rename-input";
  renameInput.setAttribute("aria-label", "New name");
  renameInput.spellcheck = false;
  renameInput.autocapitalize = "off";
  renameInput.autocomplete = "off";
  const renameError = document.createElement("span");
  renameError.className = "rename-error";
  renameBox.append(renameInput, renameError);

  /** Where the rename started: the caret, and the symbol under it. */
  let renameAt:
    | { caret: number; line: number; col: number; start: number; name: string }
    | undefined;

  const closeRename = (): void => {
    if (renameBox.hidden) return;
    renameBox.hidden = true;
    renameAt = undefined;
  };

  /** Anchor point above the caret, shared by the rename box and notes. */
  const anchorAtCaret = (): { line: number; col: number; lineText: string } => {
    const source = textarea.value;
    const starts = lineStartsOf(source);
    const caret = Math.min(textarea.selectionStart, source.length);
    const { line, col } = lineColOf(source, caret, starts);
    const lineText = lineTextOf(source, starts, line);
    return { line, col, lineText };
  };

  const startRename = (): void => {
    closePopup();
    hideTooltip();
    const source = textarea.value;
    const starts = lineStartsOf(source);
    const caret = Math.min(textarea.selectionStart, source.length);
    const { line, col } = lineColOf(source, caret, starts);
    let target: ReturnType<LanguageService["prepareRename"]>;
    try {
      target = service.prepareRename(source, line + 1, col + 1);
    } catch {
      target = undefined;
    }
    if (target === undefined) {
      showNote("Nothing to rename at the caret.");
      return;
    }
    renameAt = { caret, line, col, start: target.start, name: target.name };
    renameError.textContent = "";
    renameError.hidden = true;
    renameInput.value = target.name;
    renameBox.hidden = false;
    placeRename();
    renameInput.focus();
    renameInput.select();
  };

  /** Place the box under (or above) the renamed symbol's declaration. */
  const placeRename = (): void => {
    if (renameAt === undefined) return;
    const m = measure();
    const source = textarea.value;
    const starts = lineStartsOf(source);
    const at = lineColOf(source, renameAt.start, starts);
    const lineText = lineTextOf(source, starts, at.line);
    const x = m.padLeft + advanceOf(lineText, at.col, m) - textarea.scrollLeft;
    const below = m.padTop + (at.line + 1) * m.lineHeight - textarea.scrollTop;
    const above = m.padTop + at.line * m.lineHeight - textarea.scrollTop;
    let top = below + 4;
    if (top + renameBox.offsetHeight > editorBox.clientHeight - 4) {
      top = above - renameBox.offsetHeight - 4;
    }
    renameBox.style.left = `${clamp(x, 4, Math.max(4, editorBox.clientWidth - renameBox.offsetWidth - 4))}px`;
    renameBox.style.top = `${clamp(top, 4, Math.max(4, editorBox.clientHeight - renameBox.offsetHeight - 4))}px`;
  };

  /** Live validation: the real rename, run for its error message alone. */
  const validateRenameInput = (): void => {
    if (renameAt === undefined) return;
    const wanted = renameInput.value;
    let result: ServiceRename | ServiceRenameError | undefined;
    try {
      const source = textarea.value;
      result = service.rename(source, renameAt.line + 1, renameAt.col + 1, wanted);
    } catch (error) {
      result = { error: error instanceof Error ? error.message : String(error) };
    }
    const message = result === undefined ? "Nothing to rename at the caret." : "error" in result ? result.error : "";
    renameError.hidden = message === "";
    renameError.textContent = message;
    placeRename();
  };

  const commitRename = (): void => {
    if (renameAt === undefined) return;
    const at = renameAt;
    const source = textarea.value;
    const newName = renameInput.value;
    let result: ServiceRename | ServiceRenameError | undefined;
    try {
      result = service.rename(source, at.line + 1, at.col + 1, newName);
    } catch (error) {
      result = { error: error instanceof Error ? error.message : String(error) };
    }
    if (result === undefined || "error" in result) {
      // The live validation already shows the reason; keep the box open.
      validateRenameInput();
      return;
    }
    closeRename();
    applyRenameEdits(source, result.edits, at);
  };

  /** Apply disjoint ascending edits back to front, then land near the caret. */
  const applyRenameEdits = (
    source: string,
    edits: readonly ServiceTextEdit[],
    at: { caret: number; start: number },
  ): void => {
    let value = source;
    for (let i = edits.length - 1; i >= 0; i--) {
      const edit = edits[i]!;
      value = value.slice(0, edit.start) + edit.text + value.slice(edit.end);
    }
    const primary =
      edits.find((edit) => at.caret >= edit.start && at.caret <= edit.end) ??
      edits.find((edit) => edit.start >= at.caret) ??
      edits[edits.length - 1] ??
      { start: at.caret, end: at.caret, text: "" };
    textarea.focus();
    textarea.value = value;
    // The caret ends the renamed occurrence the visitor started from, so a
    // second rename continues where the first one left off.
    const caret = primary.start + primary.text.length;
    textarea.setSelectionRange(caret, caret);
    textarea.dispatchEvent(new Event("input"));
  };

  renameInput.addEventListener("input", validateRenameInput);
  // Focus leaving the box (a click on a button, another panel) cancels the
  // rename the way Escape would; committing refocuses the textarea first.
  renameInput.addEventListener("blur", () => {
    window.setTimeout(() => {
      if (renameBox.hidden) return;
      if (document.activeElement === renameInput || editorBox.contains(document.activeElement)) return;
      closeRename();
    }, 0);
  });

  // ---- Transient note (e.g. "nothing to rename") ----

  const note = document.createElement("div");
  note.className = "editor-note";
  note.setAttribute("role", "status");
  note.hidden = true;
  editorBox.append(note);

  let noteTimer: number | undefined;

  const showNote = (text: string): void => {
    const m = measure();
    const { line, col, lineText } = anchorAtCaret();
    note.textContent = text;
    note.hidden = false;
    const x = m.padLeft + advanceOf(lineText, col, m) - textarea.scrollLeft;
    const top = m.padTop + (line + 1) * m.lineHeight - textarea.scrollTop;
    note.style.left = `${clamp(x, 4, Math.max(4, editorBox.clientWidth - note.offsetWidth - 4))}px`;
    note.style.top = `${clamp(top + 4, 4, Math.max(4, editorBox.clientHeight - note.offsetHeight - 4))}px`;
    window.clearTimeout(noteTimer);
    noteTimer = window.setTimeout(() => {
      note.hidden = true;
    }, 2600);
  };

  // Keyboard routing happens on the editor box in the capture phase, so the
  // keys the popup consumes never reach the editor's own Tab/Enter handling.
  editorBox.addEventListener(
    "keydown",
    (event) => {
      if (!renameBox.hidden) {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closeRename();
        } else if (event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          commitRename();
        }
        return;
      }
      if (event.key === "F2" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        startRename();
        return;
      }
      if (!popup.hidden) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          event.stopPropagation();
          movePopup(1);
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          event.stopPropagation();
          movePopup(-1);
        } else if (event.key === "Enter" || event.key === "Tab") {
          event.preventDefault();
          event.stopPropagation();
          insertSelected();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closePopup();
        } else if (
          event.key === "ArrowLeft" ||
          event.key === "ArrowRight" ||
          event.key === "Home" ||
          event.key === "End"
        ) {
          // The caret is leaving the word: close and let it move.
          closePopup();
        }
        return;
      }
      const space = event.code === "Space" || event.key === " ";
      if (space && (event.ctrlKey || event.metaKey) && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        openCompletion();
      }
    },
    true,
  );

  // ---- Hover tooltip ----

  const tooltip = document.createElement("div");
  tooltip.className = "editor-hover";
  tooltip.setAttribute("role", "tooltip");
  tooltip.hidden = true;
  editorBox.append(tooltip);

  let hoverTimer: number | undefined;

  const hideTooltip = (): void => {
    window.clearTimeout(hoverTimer);
    hoverTimer = undefined;
    tooltip.hidden = true;
  };

  /** The offset whose character contains the content-space point. */
  const offsetAtPoint = (source: string, x: number, y: number): number => {
    const m = measure();
    const starts = lineStartsOf(source);
    const line = clamp(Math.floor((y - m.padTop) / m.lineHeight), 0, starts.length - 1);
    const lineStart = starts[line]!;
    const lineText = lineTextOf(source, starts, line);
    const target = x - m.padLeft;
    let acc = 0;
    for (let i = 0; i < lineText.length; i++) {
      let w = m.charWidth;
      if (lineText.charCodeAt(i) === 9) {
        const next = Math.ceil((acc + 1) / m.tabWidth) * m.tabWidth;
        w = next - acc;
      }
      if (target < acc + w / 2) return lineStart + i;
      acc += w;
    }
    return Math.min(lineStart + lineText.length, source.length);
  };

  const showHoverAt = (x: number, y: number): void => {
    try {
      const source = textarea.value;
      const starts = lineStartsOf(source);
      const offset = offsetAtPoint(source, x, y);
      const { line, col } = lineColOf(source, offset, starts);
      const hover = service.hover(source, line + 1, col + 1);
      if (hover === undefined) {
        tooltip.hidden = true;
        return;
      }

      const contents = hover.contents;
      const firstBreak = contents.indexOf("\n");
      const signature = firstBreak === -1 ? contents : contents.slice(0, firstBreak);
      const doc = firstBreak === -1 ? "" : contents.slice(firstBreak + 1).trim();
      tooltip.replaceChildren();
      const sigEl = document.createElement("code");
      sigEl.className = "editor-hover-sig";
      sigEl.textContent = signature;
      tooltip.append(sigEl);
      if (doc !== "") {
        const docEl = document.createElement("span");
        docEl.className = "editor-hover-doc";
        docEl.textContent = doc;
        tooltip.append(docEl);
      }

      tooltip.hidden = false;
      const m = measure();
      const anchor = hover.range !== undefined ? hover.range.start : offset;
      const at = lineColOf(source, anchor, starts);
      const lineText = lineTextOf(source, starts, at.line);
      const glyphTop = m.padTop + at.line * m.lineHeight - textarea.scrollTop;
      let top = glyphTop - tooltip.offsetHeight - 6;
      if (top < 4) top = glyphTop + m.lineHeight + 6;
      const left = m.padLeft + advanceOf(lineText, at.col, m) - textarea.scrollLeft;
      tooltip.style.left = `${clamp(left, 4, Math.max(4, editorBox.clientWidth - tooltip.offsetWidth - 4))}px`;
      tooltip.style.top = `${clamp(top, 4, Math.max(4, editorBox.clientHeight - tooltip.offsetHeight - 4))}px`;
    } catch {
      tooltip.hidden = true;
    }
  };

  // ---- Wiring ----

  textarea.addEventListener("mousemove", (event) => {
    if (event.buttons !== 0) {
      hideTooltip();
      return;
    }
    const point = pointOfEvent(event);
    window.clearTimeout(hoverTimer);
    hoverTimer = window.setTimeout(() => showHoverAt(point.x, point.y), 120);
  });
  textarea.addEventListener("mouseleave", hideTooltip);
  textarea.addEventListener("mousedown", () => {
    closePopup();
    closeRename();
    hideTooltip();
  });
  textarea.addEventListener("scroll", () => {
    closePopup();
    closeRename();
    hideTooltip();
    syncDiagScroll();
    syncHlScroll();
  });
  textarea.addEventListener("blur", () => {
    closePopup();
    hideTooltip();
    clearHighlights();
  });
  textarea.addEventListener("input", () => {
    closeRename();
    hideTooltip();
    refreshPopup();
    scheduleHighlights();
  });

  return { updateDiagnostics, startRename };
}
