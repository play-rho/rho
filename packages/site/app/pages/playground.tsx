/**
 * The playground: the CodeMirror editor, the example dropdown, the
 * diagnostics/exports/outline panels, the multi-file tab strip and the
 * share link. The playground engine (src/assets/playground.ts) mounts the
 * editor into the page's shells — the topbar's controls render as static
 * React shells the engine owns from there, so the worker + time limit and
 * the whole behavior are unchanged.
 */

import playgroundData from "../data/generated/playground.json";
import exampleData from "../data/generated/playground-examples.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { PG_COPY } from "../../src/assets/pg-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(PG_COPY);
import { mountPlayground } from "../../src/assets/playground";

export function meta() {
  return [
    { title: PG_COPY.en["pg.title"] },
    {
      name: "description",
      content: PG_COPY.en["pg.meta"],
      "data-i18n-attr": "content:pg.meta",
    },
  ];
}

export default function Playground() {
  usePageEngine(() => mountPlayground(exampleData.examples, exampleData.projects ?? []));
  // A full-app page: no footer.
  return <PageFrame page="playground" body={playgroundData} footer={false} />;
}
