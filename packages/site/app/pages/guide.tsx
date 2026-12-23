/**
 * The language guide: twenty-two short sections, every card runnable in the
 * browser.
 */

import guideData from "../data/generated/guide.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { GUIDE_COPY } from "../../src/assets/guide-copy";
import { GUIDE_QUIZ_ANSWERS } from "../../src/assets/guide-blocks";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(GUIDE_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: GUIDE_COPY.en["guide.title"] },
    {
      name: "description",
      content: GUIDE_COPY.en["guide.meta"],
      "data-i18n-attr": "content:guide.meta",
    },
  ];
}

export default function Guide() {
  usePageEngine(() => mountDocsPage(GUIDE_COPY, "guide.title", GUIDE_QUIZ_ANSWERS));
  return <PageFrame page="docs-guide" body={guideData} />;
}
