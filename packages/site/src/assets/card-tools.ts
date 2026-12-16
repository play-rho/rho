/**
 * The code cards' copy affordance.
 *
 * The playground link in a card's bar is static — prepare.mjs computed the
 * `?code=` href at build time and it ships in the prerendered HTML — but
 * copying needs the page alive, so each page's engine (docs-cards,
 * landing, interop) attaches this one button per card at mount. The shape
 * is pg-copy's: the label flips to "Copied" for a moment, then back, and a
 * clipboard refusal (a non-secure context) falls back to selecting the
 * card's source by hand.
 *
 * What is copied is exactly what the card shows: the code element's own
 * text — the same read-back the card's Run uses. A multi-file card copies
 * every pane, each introduced by a `// file: <name>` comment, so the
 * visitor gets the whole shown project and each file's share is spelled.
 *
 * Attach once per card: the language-swap paths (the docs pages' region
 * swap, the landing's re-wire) call the wiring again on cards that already
 * carry the button, and the guard keeps it single.
 */

import { t } from "./i18n.js";

/** The program a card shows: one pane's text, or every pane with headers. */
export function cardProgramOf(card: HTMLElement): string {
  const panes = [...card.querySelectorAll<HTMLPreElement>("pre.code")];
  if (panes.length <= 1) {
    return panes[0]?.querySelector("code")?.textContent ?? "";
  }
  const parts: string[] = [];
  for (const pane of panes) {
    const name = pane.dataset["file"];
    const code = pane.querySelector("code")?.textContent ?? "";
    parts.push(name !== undefined ? `// file: ${name}\n${code}` : code);
  }
  return parts.join("\n\n");
}

/** Attach the copy button to one code card's bar. Idempotent per card. */
export function attachCardTools(card: HTMLElement): void {
  const bar = card.querySelector<HTMLElement>(".code-card-bar");
  if (bar === null || card.querySelector(".btn-copy") !== null) return;

  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn btn-small btn-copy";
  button.setAttribute("data-i18n", "card.copy");
  button.textContent = t("card.copy");
  button.addEventListener("click", () => {
    void navigator.clipboard
      .writeText(cardProgramOf(card))
      .then(() => {
        flash(t("card.copied"));
      })
      .catch(() => {
        // A non-secure context refuses the clipboard: select the card's
        // source so a manual copy has something to take.
        const code = card.querySelector<HTMLElement>("pre.code code") ?? card.querySelector("pre.code");
        if (code !== null) {
          const range = document.createRange();
          range.selectNodeContents(code);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
        }
        flash(t("card.copy.manual"));
      });
  });

  /** The flip: the label changes and the i18n attribute goes with it, so a
      language switch mid-flash cannot overwrite the notice; both return. */
  const flash = (text: string): void => {
    button.removeAttribute("data-i18n");
    button.textContent = text;
    window.setTimeout(() => {
      button.textContent = t("card.copy");
      button.setAttribute("data-i18n", "card.copy");
    }, 1500);
  };

  // The bar's right-hand cluster: the button sits with the Run button (or
  // alone at the end when the card has none).
  const run = bar.querySelector(".btn-run");
  if (run !== null) run.before(button);
  else bar.append(button);
}
