/**
 * The playground's exports panel: one row per exported `pub fn` of the
 * compiled module, with its exact signature from the `rho_abi` section, an
 * input per scalar parameter (text for i32/i64/f32/f64/byte/char, a checkbox for
 * bool), and a Run button that calls the export. Results render in
 * JavaScript terms — the value a WebAssembly embedding hands back, `bigint`
 * for i64 and `boolean` for bool included — and a trap renders the same
 * located message the program path shows, because it arrives through the
 * same trap-record machinery (`callRhoExport`).
 *
 * The panel is framework-free vanilla DOM and browser-only; the decisions it
 * renders (which exports exist, what their signatures say, whether typed
 * text is a valid argument) live in `scalars.ts`, so they stay testable
 * without a DOM. Execution is injected: the panel builds an `ExportCall`
 * and awaits the runner's `ExecutionResult`, so a page may run calls in a
 * worker exactly like its programs.
 */

import type { RhoAbi } from "@play-rho/compiler";
import { exportRows, parseScalarArgument, type ExportRow, type ScalarValue } from "./scalars.js";
import type { ExecutionResult, RhoExportSignature } from "./core.js";

/** One call a Run button asks the runner to perform. */
export interface ExportCall extends RhoExportSignature {
  /** One parsed argument per entry of `params`. */
  args: ScalarValue[];
}

/** Runs one export call: usually `callRhoExport`, or a worker round-trip to one. */
export type ExportRunner = (call: ExportCall) => Promise<ExecutionResult>;

/** The panel's chrome, in the page's language. */
export interface ExportsPanelStrings {
  /** The Run button's label. */
  run: string;
  /** The Run button's label while its call is in flight. */
  running: string;
  /** An argument input's accessible name, with `{type}` for the rho type. */
  arg: string;
  /** The placeholder shown when the module offers no callable exports. */
  empty: string;
}

/** What the exports panel can be told to do after it is attached. */
export interface ExportsPanel {
  /**
   * Show a module's exports (from its `rho_abi` section), or fall back to the
   * placeholder for `undefined`. Re-compiling the same exports keeps the
   * operator's typed inputs; any signature change rebuilds the rows.
   */
  setModule(abi: RhoAbi | undefined): void;
  /** Swap the chrome after a language switch; the current module stays. */
  setStrings(strings: ExportsPanelStrings): void;
}

/**
 * Build the panel inside `container` (the element under the panel's label).
 * All listeners are attached here; the page only feeds it modules, strings
 * and a runner.
 */
export function attachExportsPanel(
  container: HTMLElement,
  run: ExportRunner,
  strings: ExportsPanelStrings,
): ExportsPanel {
  let currentStrings = strings;
  /** The rows currently rendered, kept so an unchanged module keeps inputs. */
  let rows: ExportRow[] = [];
  /** Whether anything has been painted yet: the first set must render its
   * state even when it matches the not-yet-rendered empty rows — otherwise
   * a panel whose first module has no callable exports would show nothing
   * instead of the placeholder. */
  let rendered = false;

  const renderEmpty = (): void => {
    container.classList.add("is-empty");
    container.replaceChildren(currentStrings.empty);
  };

  /** One row of the panel: head, argument inputs, run button, outcome. */
  const buildRow = (row: ExportRow): HTMLElement => {
    const item = document.createElement("div");
    item.className = "export-row";

    const head = document.createElement("div");
    head.className = "export-head";
    const name = document.createElement("span");
    name.className = "export-name";
    name.textContent = row.name;
    const signature = document.createElement("span");
    signature.className = "export-sig";
    signature.textContent = row.signature;
    head.append(name, signature);

    const args = document.createElement("div");
    args.className = "export-args";
    const inputs: (HTMLInputElement | null)[] = [];
    for (const type of row.params) {
      if (type === "bool") {
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = false;
        checkbox.setAttribute("aria-label", ariaFor(type));
        // Toggling washes a previous parse error away, like typing does for
        // the text inputs (it is re-checked on Run).
        checkbox.addEventListener("change", hideOutcome);
        args.append(checkbox);
        inputs.push(checkbox);
      } else {
        const input = document.createElement("input");
        input.type = "text";
        input.value = "0";
        input.spellcheck = false;
        input.autocapitalize = "off";
        input.autocomplete = "off";
        input.placeholder = type;
        input.setAttribute("aria-label", ariaFor(type));
        // Typing washes a previous parse error away; it is re-checked on Run.
        input.addEventListener("input", hideOutcome);
        args.append(input);
        inputs.push(input);
      }
    }

    const outcome = document.createElement("div");
    outcome.className = "export-result";
    outcome.setAttribute("aria-live", "polite");
    outcome.hidden = true;

    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn btn-small export-run";
    button.textContent = currentStrings.run;
    button.setAttribute("aria-label", `${currentStrings.run} ${row.name}`);

    const callArgs = (): ScalarValue[] | { ok: false; message: string } => {
      const values: ScalarValue[] = [];
      for (let i = 0; i < row.params.length; i++) {
        const type = row.params[i]!;
        const input = inputs[i];
        // A checkbox carries the HTML default value "on", never the words
        // the bool branch of parseScalarArgument accepts, so its checked
        // state rides across as "true"/"false" (the wiring the site's
        // exports-panel browser test pins with a bool-param call).
        const text = input?.type === "checkbox" ? String(input.checked) : (input?.value ?? "");
        const parsed = parseScalarArgument(type, text);
        if (!parsed.ok) return { ok: false, message: `arg${i}: ${parsed.message}` };
        values.push(parsed.value);
      }
      return values;
    };

    button.addEventListener("click", () => {
      const parsed = callArgs();
      if (!Array.isArray(parsed)) {
        showOutcome(parsed.message, true);
        return;
      }
      button.disabled = true;
      button.textContent = currentStrings.running;
      hideOutcome();
      void run({ name: row.name, params: row.params, ...(row.result !== undefined ? { result: row.result } : {}), args: parsed }).then(
        (result) => {
          // The module may have been swapped mid-call; writing into a
          // detached row is harmless, and the button resets either way.
          button.disabled = false;
          button.textContent = currentStrings.run;
          if (result.runtimeError !== undefined) {
            showOutcome(result.runtimeError, true);
          } else {
            outcome.hidden = false;
            outcome.classList.remove("is-error");
            const parts: Node[] = [];
            if (result.printed !== undefined && result.printed !== "") {
              const printed = document.createElement("span");
              printed.className = "export-printed";
              printed.textContent = result.printed.endsWith("\n") ? result.printed : `${result.printed}\n`;
              parts.push(printed);
            }
            const value = document.createElement("span");
            value.className = "export-value";
            value.textContent = `\u2192 ${result.value ?? "()"}`;
            parts.push(value);
            outcome.replaceChildren(...parts);
          }
        },
      );
    });

    args.append(button);
    item.append(head, args, outcome);
    return item;

    function ariaFor(type: string): string {
      return currentStrings.arg.replace("{type}", type);
    }

    function showOutcome(text: string, isError: boolean): void {
      outcome.hidden = false;
      outcome.classList.toggle("is-error", isError);
      outcome.replaceChildren(text);
    }

    function hideOutcome(): void {
      outcome.hidden = true;
    }
  };

  const renderRows = (): void => {
    container.classList.remove("is-empty");
    const items = rows.map(buildRow);
    container.replaceChildren(...items);
  };

  const render = (): void => {
    if (rows.length === 0) renderEmpty();
    else renderRows();
  };

  return {
    setModule(abi) {
      const next = exportRows(abi);
      // Same exports, same order: the rows survive, typed inputs included.
      // Only a rendered panel may take the fast path — the first set paints
      // whatever it carries, placeholder included.
      const same =
        rendered &&
        next.length === rows.length &&
        next.every((row, i) => row.signature === rows[i]?.signature);
      if (same) return;
      rows = next;
      render();
      rendered = true;
    },
    setStrings(strings) {
      currentStrings = strings;
      // The rows stay as they are — rebuilding would wipe typed inputs — so
      // the chrome is relabeled in place, row by row.
      const items = container.querySelectorAll<HTMLElement>(".export-row");
      items.forEach((item, index) => {
        const row = rows[index];
        if (row === undefined) return;
        const button = item.querySelector<HTMLButtonElement>("button.export-run");
        if (button !== null && !button.disabled) {
          button.textContent = strings.run;
          button.setAttribute("aria-label", `${strings.run} ${row.name}`);
        }
        const inputs = item.querySelectorAll<HTMLInputElement>(".export-args input");
        inputs.forEach((input, i) => {
          const type = row.params[i];
          if (type !== undefined) input.setAttribute("aria-label", strings.arg.replace("{type}", type));
        });
      });
      if (rows.length === 0) renderEmpty();
    },
  };
}
