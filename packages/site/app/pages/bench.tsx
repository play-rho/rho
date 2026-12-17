/**
 * The benchmarks page: the performance lab's committed measurement, rendered
 * at build time from app/data/generated/bench.json — which prepare.mjs
 * produces from lab/results/baseline.json (the file the workspace-root
 * `pnpm bench` run writes) and whose absence or staleness fails the build.
 * Every table cell comes from that data, and every table carries the
 * measurement's date; the numbers have no language, the headers and the
 * notes translate through the page's copy layer.
 *
 * The page also carries the live section — "rho vs JavaScript, in your
 * browser" — whose engine (mountBenchLive) compiles the lab's kernels in
 * the visitor's browser and times them in a worker against the JavaScript
 * twins. bench.json's `live` block carries that section's data: the rho
 * sources, the parameter sets and the checksum pins the gate holds every
 * run to.
 */

import benchData from "../data/generated/bench.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { BENCH_COPY } from "../../src/assets/bench-copy";
import { mountBenchLive } from "../../src/assets/live-bench";
import { registerCopy, registerPageTitle } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(BENCH_COPY);

export function meta() {
  return [
    { title: BENCH_COPY.en["lab.title"] },
    {
      name: "description",
      content: BENCH_COPY.en["lab.meta"],
      "data-i18n-attr": "content:lab.meta",
    },
  ];
}

export default function Bench() {
  usePageEngine(() => {
    registerCopy(BENCH_COPY);
    registerPageTitle("lab.title");
    mountBenchLive(benchData.live);
  });
  return <PageFrame page="bench" body={benchData} />;
}
