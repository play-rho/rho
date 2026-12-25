/**
 * The guide page's renderer: the typed block model (guide-blocks.ts) to the
 * page body's HTML, one string, no DOM. The build (prepare.mjs) splices the
 * output into the page fragment; the corpus test renders the same model to
 * hold the quizzes honest
 * (the keyed answer must not appear in the rendered markup).
 *
 * Every translatable element carries its data-i18n (text) or
 * data-i18n-html (markup) key with the copy layer's English value as the
 * fallback — the same contract the rest of the site ships under, so the
 * language switch and the fallback-agreement test need no special cases.
 * The rho cards render in exactly the shapes the build's decorate() pass
 * fills: `<!-- @code -->` for an example card's source, `<!-- @rho ... -->`
 * for an inline card's own program, `data-file` panes for a project card.
 */

import type { GuideBlock, GuideSection, RhoCard } from "./guide-blocks.js";
import { EXAMPLE_RUNS } from "./example-expects.ts";

/** Escape text into the pages' HTML. */
const esc = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The badge digest for a printed-only card: one line as the line, more
 * as the count — the same shapes the gallery's badges use. */
function printedBadge(printed: string): string {
  const lines = printed.split("\n");
  const trailing = lines[lines.length - 1] === "" ? 1 : 0;
  const count = lines.length - trailing;
  return count === 1 ? `→ ${lines[0]}` : `prints ${count} lines`;
}

/** A card's result digest, stated at render. Example cards and status-main
 * inline cards carry a `data-expect` contract; the build's badge pass fills
 * those from it. A printed-only card (the unit mains) has no contract in
 * its head — its digest is stated here, so the bar never shows an empty
 * arrow. */
function cardDigest(card: RhoCard): string | undefined {
  if (card.shape === "example") return undefined;
  if (card.shape === "project") return printedBadge(card.printed);
  if (card.expect !== undefined) return undefined;
  return card.printed !== undefined ? printedBadge(card.printed) : undefined;
}

const cardBar = (name: string, digest?: string): string =>
  `            <figcaption class="code-card-bar">\n` +
  `              <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>\n` +
  `              <span class="name">${esc(name)}</span>\n` +
  `              <span class="card-expect"${digest === undefined ? " data-badge" : ""}>${digest === undefined ? "" : esc(digest)}</span>\n` +
  `              <button class="btn btn-small btn-run" type="button" data-i18n="pg.run">Run</button>\n` +
  `            </figcaption>`;

const runOutput = `            <div class="run-output" data-state="idle" data-i18n="card.idle">Compiles and runs in your browser.</div>`;

/** An example card's head: the recorded run's stdout is the card's
 * `data-expect` contract; an example without a recorded run fails the
 * build here (regenerate src/assets/example-expects.ts). */
function exampleHead(card: Extract<RhoCard, { shape: "example" }>): string {
  const run = EXAMPLE_RUNS[card.file];
  if (run === undefined) {
    throw new Error(
      `the example card '${card.file}' has no recorded run — regenerate src/assets/example-expects.ts`,
    );
  }
  return `data-example="${esc(card.file)}"${card.needs !== undefined ? ` data-needs="${esc(card.needs.join(" "))}"` : ""} data-badge data-expect="${esc(run.stdout)}"`;
}

/** One rho card, in the figure shape decorate() and the card engines read. */
function renderCard(card: RhoCard): string {
  const head =
    card.shape === "example"
      ? exampleHead(card)
      : card.shape === "inline"
? `data-inline${card.needs !== undefined ? ` data-needs="${esc(card.needs.join(" "))}"` : ""}${card.stdin !== undefined ? ` data-stdin="${esc(card.stdin.replace(/\n$/, ""))}"` : ""}${card.fsInput !== undefined ? ` data-fs-input="${esc(card.fsInput).replaceAll("\n", "&#10;")}"` : ""}${card.expect !== undefined ? ` data-expect="${card.expect}"` : ""} data-name="${esc(card.name)}"`
                : `data-project data-expect="${esc(card.printed)}" data-name="${esc(card.name)}"`;
  const parts = [`          <figure class="code-card" ${head}>`, cardBar(card.shape === "example" ? card.file : card.name, cardDigest(card))];
  if (card.shape === "example") {
    parts.push(`            <pre class="code"><code><!-- @code --></code></pre>`);
  } else if (card.shape === "inline") {
    // The marker's content is an HTML comment: RAW source, never escaped —
    // the build's decorate pass extracts it, highlights it (escaping there)
    // and replaces the whole element, so the raw text never ships. Escaping
    // here would double-escape every card.
    parts.push(`            <pre class="code"><code><!-- @rho\n${card.source}\n--></code></pre>`);
    // The interactive lesson's two input doors: the pre-filled form (the
    // fallback, visible until a JSPI engine hides it at mount) and the
    // terminal line (shown when the run asks for a line). Both carry the
    // same bytes' worth of input — the doors differ in when the bytes move.
    if (card.stdin !== undefined) {
      parts.push(
        `            <div class="stdin-box">\n` +
          `              <label class="stdin-label" for="stdin-${esc(card.name)}" data-i18n="card.stdin.label">stdin</label>\n` +
          `              <textarea id="stdin-${esc(card.name)}" class="stdin-form" rows="2" spellcheck="false" aria-label="stdin">${esc(card.stdin)}</textarea>\n` +
          `            </div>\n` +
          `            <div class="stdin-line" hidden>\n` +
          `              <span class="stdin-prompt" aria-hidden="true">$</span>\n` +
          `              <input class="stdin-input" type="text" spellcheck="false" autocomplete="off"` +
          ` data-i18n-attr="placeholder:card.stdin.placeholder" placeholder="type a line, press Enter" aria-label="stdin line">\n` +
          `              <button class="btn btn-small stdin-eof" type="button" data-i18n="card.stdin.eof">EOF</button>\n` +
          `            </div>`,
      );
    }
  } else {
    const panes = card.files
      .map(
        (file) =>
          // Raw source in the marker, as above: decorate extracts and
          // re-highlights it before anything ships.
          `              <pre class="code" data-file="${esc(file.name)}"><code><!-- @rho\n${file.source}\n--></code></pre>`,
      )
      .join("\n");
    parts.push(`            <div class="project-panes">\n${panes}\n            </div>`);
  }
  parts.push(runOutput, `          </figure>`);
  return parts.join("\n");
}

/** One quiz block: question and choices only — never the keyed answer. */
function renderQuiz(block: Extract<GuideBlock, { kind: "quiz" }>, en: Record<string, string>): string {
  const qKey = `guide.quiz.${block.id}.q`;
  const question = en[qKey];
  if (question === undefined) throw new Error(`the quiz '${block.id}' is missing its copy key '${qKey}'`);
  const choices: string[] = [];
  for (let i = 0; i < block.options; i++) {
    const key = `guide.quiz.${block.id}.o${i}`;
    const value = en[key];
    if (value === undefined) {
      throw new Error(`the quiz '${block.id}' is missing its copy key '${key}'`);
    }
    choices.push(
      `              <button type="button" class="quiz-choice" data-choice="${i}" data-i18n-html="${key}">${value}</button>`,
    );
  }
  return (
    `          <figure class="quiz-card" data-quiz="${esc(block.id)}">\n` +
    `            <p class="quiz-q" data-i18n-html="${qKey}">${question}</p>\n` +
    `            <div class="quiz-choices">\n${choices.join("\n")}\n            </div>\n` +
    `            <div class="quiz-verdict" data-state="idle" data-i18n="quiz.idle">Pick an answer.</div>\n` +
    `          </figure>`
  );
}

/** One block to its HTML. */
function renderBlock(block: GuideBlock, en: Record<string, string>): string {
  switch (block.kind) {
    case "h": {
      const value = en[block.key];
      if (value === undefined) throw new Error(`the guide block key '${block.key}' is missing from the English copy`);
      return `          <h3 data-i18n="${block.key}">${value}</h3>`;
    }
    case "p": {
      const value = en[block.key];
      if (value === undefined) throw new Error(`the guide block key '${block.key}' is missing from the English copy`);
      const cls = block.cls === undefined ? "" : ` class="${block.cls}"`;
      return `          <p${cls} data-i18n-html="${block.key}">\n            ${value}\n          </p>`;
    }
    case "list": {
      const parts: string[] = [];
      if (block.lead !== undefined) {
        const value = en[block.lead];
        if (value === undefined) throw new Error(`the guide block key '${block.lead}' is missing from the English copy`);
        parts.push(`          <p data-i18n-html="${block.lead}">${value}</p>`);
      }
      const items = block.items
        .map((key) => {
          const value = en[key];
          if (value === undefined) throw new Error(`the guide block key '${key}' is missing from the English copy`);
          return `            <li data-i18n-html="${key}">${value}</li>`;
        })
        .join("\n");
      parts.push(`          <ul class="guide-list">\n${items}\n          </ul>`);
      return parts.join("\n");
    }
    case "code":
      return `          <pre class="code"><code>${esc(block.text)}</code></pre>`;
    case "table": {
      const value = en[block.key];
      if (value === undefined) throw new Error(`the guide table key '${block.key}' is missing from the English copy`);
      return `          <div data-i18n-html="${block.key}">${value}</div>`;
    }
    case "note": {
      const value = en[block.key];
      if (value === undefined) throw new Error(`the guide note key '${block.key}' is missing from the English copy`);
      return `          <p class="note" data-i18n-html="${block.key}">\n            ${value}\n          </p>`;
    }
    case "rho":
      return renderCard(block.card);
    case "quiz":
      return renderQuiz(block, en);
  }
}

/** One section: the heading rides the first group's div (the h2 and the
 * section's first paragraph are siblings, the shape the styles and the
 * toc walk read), then each further group in its own div. */
function renderSection(section: GuideSection, en: Record<string, string>): string {
  const heading = en[section.titleKey];
  if (heading === undefined) throw new Error(`the guide section '${section.id}' is missing its title key '${section.titleKey}'`);
  const groups = section.groups
    .map((group, at) => {
      const cls = group.cls === undefined ? "" : ` class="${group.cls}"`;
      const blocks = group.blocks.map((block) => renderBlock(block, en)).join("\n");
      const head = at === 0 ? `          <h2 data-i18n="${section.titleKey}">${heading}</h2>\n` : "";
      return `        <div${cls}>\n${head}${blocks}\n        </div>`;
    })
    .join("\n");
  return `      <section class="guide-stop" id="${section.id}">\n${groups}\n      </section>`;
}

/**
 * Render the guide page's sections. `sections` is the typed block model
 * (passed in, not imported: this module stays import-clean for Node's type
 * stripping — type-only imports only); `en` is the guide copy layer's
 * English dictionary — every key a block names must resolve there (the
 * renderer throws otherwise, so a typo'd key fails the build, like every
 * other @ marker).
 */
export function renderGuideSections(sections: GuideSection[], en: Record<string, string>): string {
  return sections.map((section) => renderSection(section, en)).join("\n\n");
}
