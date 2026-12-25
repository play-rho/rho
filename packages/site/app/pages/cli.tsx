/**
 * The the CLI reference page (/docs/cli/): the build decorated the fragment's
 * cards; this route renders the body and registers the page's copy layer.
 */

import cliData from "../data/generated/cli.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { CLI_COPY } from "../../src/assets/cli-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(CLI_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: CLI_COPY.en["page.title"] },
    {
      name: "description",
      content: CLI_COPY.en["page.meta"],
      "data-i18n-attr": "content:page.meta",
    },
  ];
}

export default function Cli() {
  usePageEngine(() => mountDocsPage(CLI_COPY, "page.title"));
  return <PageFrame page="docs-cli" body={cliData} />;
}
