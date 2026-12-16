/**
 * The changelog page: the repository's CHANGELOG.md, rendered to HTML by
 * prepare.mjs at build time (the body can never drift from the release
 * notes), with the release TOC chips. The body swaps to its Chinese
 * variant (CHANGELOG.zh.md, merged over the English structure by the same
 * build) on toggle — imported lazily on first use.
 */

import changelogData from "../data/generated/changelog.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { CHANGELOG_COPY } from "../../src/assets/changelog-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(CHANGELOG_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: CHANGELOG_COPY.en["changelog.title"] },
    {
      name: "description",
      content: CHANGELOG_COPY.en["changelog.meta"],
      "data-i18n-attr": "content:changelog.meta",
    },
  ];
}

export default function Changelog() {
  usePageEngine(() =>
    mountDocsPage(CHANGELOG_COPY, "changelog.title", () =>
      import("../data/generated/changelog-zh.json"),
    ),
  );
  return <PageFrame page="changelog" body={changelogData} />;
}
