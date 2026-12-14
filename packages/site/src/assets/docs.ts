/**
 * Page script shared by the docs pages (guide, examples, std). The page's
 * `<html data-page="...">` names its copy layer; everything else — runnable
 * cards, the language switch, the selftest — is `docs-cards.ts`.
 */

import { GUIDE_COPY } from "./guide-copy.js";
import { EXAMPLES_COPY } from "./examples-copy.js";
import { STD_COPY } from "./std-copy.js";
import { SPEC_COPY } from "./spec-copy.js";
import { CHANGELOG_COPY } from "./changelog-copy.js";
import { API_COPY } from "./api-copy.js";
import { initDocsPage } from "./docs-cards.js";
import type { Copy } from "./i18n.js";

const PAGES: Record<string, { copy: Copy; titleKey: string }> = {
  guide: { copy: GUIDE_COPY, titleKey: "guide.title" },
  examples: { copy: EXAMPLES_COPY, titleKey: "examples.title" },
  std: { copy: STD_COPY, titleKey: "std.title" },
  api: { copy: API_COPY, titleKey: "api.title" },
  spec: { copy: SPEC_COPY, titleKey: "spec.title" },
  changelog: { copy: CHANGELOG_COPY, titleKey: "changelog.title" },
};

const page = document.documentElement.dataset["page"] ?? "";
const entry = PAGES[page];
if (entry === undefined) {
  throw new Error(`this page declares no copy layer (data-page='${page}')`);
}
initDocsPage(entry.copy, entry.titleKey);
