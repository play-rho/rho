/**
 * The generated reference pages' doc-example code blocks' copy affordance.
 *
 * A doc-comment run's fenced rho block renders (prepare.mjs) as
 * `figure.api-doc-code` — the site's highlighted code block plus a copy
 * button. Like every other copy control, copying needs the page alive, so
 * each page's engine wires the buttons at mount. The labels are the shared
 * copy's `card.copy`/`card.copied` keys (the same vocabulary the code
 * cards' bars use), so the button translates with the page's language
 * through its `data-i18n` attribute; the flip to "Copied" mirrors
 * card-tools' shape.
 *
 * Attach once per button: the language-swap paths call the wiring again
 * (the prerendered HTML never changes, but idempotence is cheap), and the
 * guard keeps it single.
 */

import { t } from "./i18n.js";

const FLIP_MS = 1200;

/** Wire every doc-example code block's copy button on the page. Idempotent. */
export function wireApiDocCode(): void {
  for (const figure of document.querySelectorAll<HTMLElement>("figure.api-doc-code")) {
    const button = figure.querySelector<HTMLButtonElement>("button.api-doc-copy");
    if (button === null || button.dataset["wired"] === "1") continue;
    button.dataset["wired"] = "1";
    button.addEventListener("click", () => {
      const code = figure.querySelector("pre code")?.textContent ?? "";
      void navigator.clipboard.writeText(code).then(
        () => {
          button.textContent = t("card.copied");
          button.setAttribute("data-i18n", "card.copied");
          window.setTimeout(() => {
            button.textContent = t("card.copy");
            button.setAttribute("data-i18n", "card.copy");
          }, FLIP_MS);
        },
        () => {
          // A non-secure context refuses the clipboard: the button stays
          // "Copy" and the code is selectable by hand, exactly as the code
          // cards' fallback behaves.
        },
      );
    });
  }
}
