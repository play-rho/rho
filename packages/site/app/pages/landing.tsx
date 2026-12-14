/**
 * The landing page: hero, language tour, interop teaser, benchmarks,
 * tooling and install. The body is the prerendered markup (with the teaser
 * declarations the build generated from the card's own module); the
 * landing engine wires the Run buttons and the benchmark table, and the
 * three benchmark programs ride the page data.
 */

import landingData from "../data/generated/index.json";
import benchData from "../data/generated/playground-examples.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { LANDING_COPY } from "../../src/assets/landing-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(LANDING_COPY);
import { mountLanding } from "../../src/assets/landing";

export function meta() {
  return [
    { title: LANDING_COPY.en["landing.title"] },
    {
      name: "description",
      content: LANDING_COPY.en["landing.meta"],
      "data-i18n-attr": "content:landing.meta",
    },
  ];
}

export default function Landing() {
  usePageEngine(() => mountLanding(benchData.bench));
  return <PageFrame page="landing" body={landingData} />;
}
