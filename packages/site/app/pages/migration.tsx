/**
 * The migration guides: from TypeScript, from Rust, from AssemblyScript —
 * concept tables, the traps in both directions, one ported example each.
 */

import migrationData from "../data/generated/migration.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { MIGRATION_COPY } from "../../src/assets/migration-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(MIGRATION_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: MIGRATION_COPY.en["migration.title"] },
    {
      name: "description",
      content: MIGRATION_COPY.en["migration.meta"],
      "data-i18n-attr": "content:migration.meta",
    },
  ];
}

export default function Migration() {
  usePageEngine(() => mountDocsPage(MIGRATION_COPY, "migration.title"));
  return <PageFrame page="docs-migration" body={migrationData} />;
}
