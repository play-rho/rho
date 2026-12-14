/**
 * Editor UI that stays hand-rolled on top of the CodeMirror editor: the F2
 * rename box and the short transient note at the caret. Completions, hover,
 * diagnostics squiggles and occurrence marks are CodeMirror extensions (see
 * `@play-rho/playground`'s `cm-lang` and the page's wiring); these two need
 * custom DOM, so they anchor on `editor.coordsAtPos` and close on scroll,
 * clicks, Escape and focus loss, exactly like the popups they sit beside.
 */

import type {
  Editor,
  LanguageService,
  ServiceProjectRename,
  ServiceRename,
  ServiceRenameError,
  ServiceTextEdit,
} from "@play-rho/playground";
import { onLangChange, t } from "./i18n.js";

export interface LanguageUi {
  /** Open the rename box for the symbol under the caret (the F2 flow). */
  startRename(): void;
}

/**
 * Hooks the page can pass to lift the rename out of the single editor: a
 * `rename` that computes the whole project's rename (the active tab's edits
 * plus the other tabs' `stem::name` uses), and an `applyFileEdits` that
 * lands those other tabs' edits in the project.
 */
export interface LanguageUiHooks {
  rename?: (
    source: string,
    line: number,
    col: number,
    newName: string,
  ) => ServiceProjectRename | ServiceRenameError | undefined;
  applyFileEdits?: (
    fileEdits: ReadonlyArray<{ file: string; edits: ReadonlyArray<ServiceTextEdit> }>,
  ) => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

/**
 * Attach the rename box and the note to the editor's host element. All
 * listeners are attached here; the page only calls `startRename`. `hooks`,
 * when given, lift the rename across the project's tabs.
 */
export function attachLanguageUi(
  editorBox: HTMLElement,
  editor: Editor,
  service: LanguageService,
  hooks: LanguageUiHooks = {},
): LanguageUi {
  /** Content-space point of a document offset, relative to the editor box. */
  const pointOf = (pos: number): { x: number; y: number; top: number } => {
    const coords = editor.coordsAtPos(pos);
    const box = editorBox.getBoundingClientRect();
    if (coords === undefined) return { x: box.left, y: box.top, top: box.top };
    return {
      x: coords.left - box.left,
      y: coords.bottom - box.top,
      top: coords.top - box.top,
    };
  };

  // ---- Rename box (F2) ----

  const renameBox = document.createElement("div");
  renameBox.className = "rename";
  renameBox.setAttribute("role", "dialog");
  renameBox.hidden = true;
  editorBox.append(renameBox);

  const renameInput = document.createElement("input");
  renameInput.className = "rename-input";
  renameInput.spellcheck = false;
  renameInput.autocapitalize = "off";
  renameInput.autocomplete = "off";
  const renameError = document.createElement("span");
  renameError.className = "rename-error";
  renameBox.append(renameInput, renameError);

  // The dialog's accessible names ride the language switch with everything else.
  onLangChange((lang) => {
    renameBox.setAttribute("aria-label", t("pg.rename.aria", lang));
    renameInput.setAttribute("aria-label", t("pg.rename.name.aria", lang));
  });

  /** Where the rename started: the caret position, and the symbol under it. */
  let renameAt: { caret: number; line: number; col: number; start: number; name: string } | undefined;

  const closeRename = (): void => {
    if (renameBox.hidden) return;
    renameBox.hidden = true;
    renameAt = undefined;
  };

  const startRename = (): void => {
    editor.closeCompletions();
    hideNote();
    const source = editor.getText();
    const caret = editor.selection().start;
    const line = source.slice(0, caret).split("\n").length;
    const lineStart = source.lastIndexOf("\n", caret - 1) + 1;
    const col = caret - lineStart + 1;
    let target: ReturnType<LanguageService["prepareRename"]>;
    try {
      target = service.prepareRename(source, line, col);
    } catch {
      target = undefined;
    }
    if (target === undefined) {
      showNote(t("pg.rename.nothing"));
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
    const anchor = pointOf(renameAt.start);
    let top = anchor.y + 4;
    if (top + renameBox.offsetHeight > editorBox.clientHeight - 4) {
      top = anchor.top - renameBox.offsetHeight - 4;
    }
    renameBox.style.left = `${clamp(anchor.x, 4, Math.max(4, editorBox.clientWidth - renameBox.offsetWidth - 4))}px`;
    renameBox.style.top = `${clamp(top, 4, Math.max(4, editorBox.clientHeight - renameBox.offsetHeight - 4))}px`;
  };

  /** Live validation: the real rename, run for its error message alone. */
  const validateRenameInput = (): void => {
    if (renameAt === undefined) return;
    const wanted = renameInput.value;
    let result: ServiceRename | ServiceRenameError | undefined;
    try {
      const source = editor.getText();
      result = service.rename(source, renameAt.line, renameAt.col, wanted);
    } catch (error) {
      result = { error: error instanceof Error ? error.message : String(error) };
    }
    const message =
      result === undefined ? t("pg.rename.nothing") : "error" in result ? result.error : "";
    renameError.hidden = message === "";
    renameError.textContent = message;
    placeRename();
  };

  const commitRename = (): void => {
    if (renameAt === undefined) return;
    const at = renameAt;
    const source = editor.getText();
    const newName = renameInput.value;
    if (hooks.rename !== undefined) {
      // The project path: the other tabs' edits land in the project before
      // the editor's own transaction, so the check the edit triggers sees
      // every file renamed.
      let project: ServiceProjectRename | ServiceRenameError | undefined;
      try {
        project = hooks.rename(source, at.line, at.col, newName);
      } catch (error) {
        project = { error: error instanceof Error ? error.message : String(error) };
      }
      if (project === undefined || "error" in project) {
        validateRenameInput();
        return;
      }
      closeRename();
      if (project.fileEdits.length > 0) {
        hooks.applyFileEdits?.(project.fileEdits);
      }
      applyRenameEdits(source, project.edits, at);
      return;
    }
    let result: ServiceRename | ServiceRenameError | undefined;
    try {
      result = service.rename(source, at.line, at.col, newName);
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
    const primary =
      edits.find((edit) => at.caret >= edit.start && at.caret <= edit.end) ??
      edits.find((edit) => edit.start >= at.caret) ??
      edits[edits.length - 1] ??
      { start: at.caret, end: at.caret, text: "" };
    editor.focus();
    editor.view.dispatch({
      changes: edits.map((edit) => ({ from: edit.start, to: edit.end, insert: edit.text })),
      // The caret ends the renamed occurrence the visitor started from, so a
      // second rename continues where the first one left off.
      selection: { anchor: primary.start + primary.text.length },
      scrollIntoView: true,
    });
  };

  renameInput.addEventListener("input", validateRenameInput);
  // Focus leaving the box (a click on a button, another panel) cancels the
  // rename the way Escape would; committing refocuses the editor first.
  renameInput.addEventListener("blur", () => {
    window.setTimeout(() => {
      if (renameBox.hidden) return;
      if (document.activeElement === renameInput || editorBox.contains(document.activeElement)) return;
      closeRename();
    }, 0);
  });
  renameInput.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeRename();
      editor.focus();
    } else if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      commitRename();
    }
  });

  // ---- Transient note (e.g. "nothing to rename") ----

  const note = document.createElement("div");
  note.className = "editor-note";
  note.setAttribute("role", "status");
  note.hidden = true;
  editorBox.append(note);

  let noteTimer: number | undefined;

  const hideNote = (): void => {
    window.clearTimeout(noteTimer);
    note.hidden = true;
  };

  const showNote = (text: string): void => {
    const anchor = pointOf(editor.selection().start);
    note.textContent = text;
    note.hidden = false;
    note.style.left = `${clamp(anchor.x, 4, Math.max(4, editorBox.clientWidth - note.offsetWidth - 4))}px`;
    note.style.top = `${clamp(anchor.y + 4, 4, Math.max(4, editorBox.clientHeight - note.offsetHeight - 4))}px`;
    window.clearTimeout(noteTimer);
    noteTimer = window.setTimeout(() => {
      note.hidden = true;
    }, 2600);
  };

  // ---- Wiring ----

  // F2 opens the rename box. CodeMirror binds no F2 of its own, so the event
  // reaches the host element untouched.
  editorBox.addEventListener("keydown", (event) => {
    if (event.key === "F2" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      startRename();
    }
  });
  editor.view.scrollDOM.addEventListener("scroll", () => {
    closeRename();
    hideNote();
  });
  editor.view.dom.addEventListener("mousedown", () => {
    closeRename();
    hideNote();
  });

  return { startRename };
}
