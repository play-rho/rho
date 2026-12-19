// Extract the guide's inline @rho card sources into per-card scratch files.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const html = readFileSync("/tmp/rho-lane-guideacc/packages/site/src/guide/index.html", "utf8");
const out = "/tmp/rho-lane-guideacc/scratch/cards2";
mkdirSync(out, { recursive: true });

// Single-file inline cards: <figure ... data-inline data-expect="N" data-name="x.rho"> ... <!-- @rho\nSOURCE\n-->
const figRe = /<figure class="code-card"([^>]*)>([\s\S]*?)<\/figure>/g;
let m;
const found = [];
while ((m = figRe.exec(html)) !== null) {
  const attrs = m[1];
  const body = m[2];
  const name = attrs.match(/data-name="([^"]+)"/)?.[1];
  const expect = attrs.match(/data-expect="([^"]+)"/)?.[1];
  const needs = attrs.match(/data-needs="([^"]+)"/)?.[1] ?? "";
  const isProject = attrs.includes("data-project");
  const panes = [...body.matchAll(/<pre class="code" data-file="([^"]*)"><code><!-- @rho\n([\s\S]*?)\n--><\/code><\/pre>/g)];
  const single = body.match(/<pre class="code"><code><!-- @rho\n([\s\S]*?)\n--><\/code><\/pre>/);
  found.push({ name, expect, needs, isProject, panes, single });
}

for (const card of found) {
  if (card.isProject) {
    for (const [, file, code] of card.panes) {
      mkdirSync(join(out, card.name), { recursive: true });
      writeFileSync(join(out, card.name, file), code);
    }
    console.log(`project card ${card.name}: ${card.panes.map((p) => p[1]).join(" + ")} expect=${card.expect}`);
  } else if (card.single) {
    writeFileSync(join(out, card.name), card.single[1]);
    console.log(`card ${card.name}: expect=${card.expect} needs=[${card.needs}]`);
  } else {
    console.log(`card ${card.name}: NOT INLINE (data-example) expect=${card.expect}`);
  }
}
