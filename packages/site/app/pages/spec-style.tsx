/**
 * The style guide (/docs/spec/style): the repository's spec/style.md, rendered
 * at build time by prepare.mjs into the same page shape as the overview.
 * The body is bilingual — the Chinese variant renders the parallel
 * spec/zh/style.md and is imported lazily on the first switch; the chrome
 * (nav, title, head, lede) is bilingual through STYLE_COPY.
 */

import styleData from "../data/generated/spec-style.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { STYLE_COPY } from "../../src/assets/style-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(STYLE_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: STYLE_COPY.en["style.title"] },
    {
      name: "description",
      content: STYLE_COPY.en["style.meta"],
      "data-i18n-attr": "content:style.meta",
    },
  ];
}

export default function SpecStyle() {
  usePageEngine(() =>
    mountDocsPage(STYLE_COPY, "style.title", () => import("../data/generated/spec-style-zh.json")),
  );
  return <PageFrame page="docs-spec-style" body={styleData} />;
}
