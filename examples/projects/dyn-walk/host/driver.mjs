/**
 * The dyn-walk showcase's JavaScript host: the recorded catalog the
 * dynamic walk reads. The boundary runner (the host drivers section of
 * tools/examples.test.mjs) builds this project with `rho build --web`
 * into the scratch directory named by argv[2] and runs this file against
 * the glue it generates. Every expectation lives in the code below, and
 * the run's exit status is the verdict — 0 only when every check passed.
 *
 *     node host/driver.mjs <scratch-dir>
 *
 * The catalog crosses as one opaque value: the module walks it with `for`
 * (the streaming iterator walk over the host's own arrays), reads its
 * leaves through the synthesized `as?` conversion doors, and calls the
 * `pricing` object's own methods through the call door. The host's
 * observations are the pins: the totals the walk answers, the method's
 * answer, the conversion's exact refusal phrase, and the live count the
 * released shells leave at zero.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const scratch = process.argv[2];
const project = "dyn-walk";
// The glue names its entries with the project's PascalCase prefix.
const prefix = project
  .split("-")
  .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
  .join("");

const glue = await import(pathToFileURL(`${scratch}/${project}.js`));
// The declarations spell the walk's exports with `unknown` — the dynamic
// value's own spelling both ways (in as a parameter, out as nothing: the
// walk answers plain scalars and strings).
const dts = readFileSync(`${scratch}/${project}.d.ts`, "utf8");
assert.match(
  dts,
  /grossTotal\(catalog: unknown\): number;/,
  "the walk's gross row",
);
assert.match(dts, /netTotal\(catalog: unknown\): number;/, "the net row");
assert.match(dts, /storeLabel\(catalog: unknown\): string;/, "the label row");
assert.match(
  dts,
  /leafRefusal\(catalog: unknown\): string;/,
  "the refusal row",
);

const app = await glue[`load${prefix}`](
  readFileSync(`${scratch}/${project}.wasm`),
);

// The recorded catalog: two shelves of priced stock, a fractional
// discount, and a pricing object whose methods the module calls through
// the call door.
const catalog = {
  store: "harbor",
  discount: 0.9,
  shelves: [
    {
      name: "rope",
      items: [
        { sku: "r-1", price: 700, qty: 3 },
        { sku: "r-2", price: 250, qty: 12 },
      ],
    },
    {
      name: "canvas",
      items: [
        { sku: "c-1", price: 1200, qty: 2 },
        { sku: "c-2", price: 95, qty: 40 },
        { sku: "c-3", price: 640, qty: 7 },
      ],
    },
  ],
  pricing: {
    round: (cents) => Math.round(cents),
    tag: (name) => `${name}-goods`,
  },
};

// The nested walk: both `for` loops streamed the host's own arrays, every
// leaf converted through `as? i32`, and the sum is the host's own prices
// times quantities — 2100 + 3000 over rope, 2400 + 3800 + 4480 over
// canvas.
assert.equal(app.grossTotal(catalog), 15780, "the nested walk's gross total");
assert.equal(
  app.grossTotal({ shelves: [] }),
  0,
  "an empty catalog walks to zero",
);

// The method call and the leaf conversion in one chain: the discount leaf
// reads through `as? f64`, the gross times it goes to the pricing
// object's `round` method, and the method's answer converts back —
// 15780 * 0.9 lands a hair off, and the host method is what rounds it.
assert.equal(
  app.netTotal(catalog),
  14202,
  "the discounted net, the host method's rounding",
);

// A string leaf and a second method: the store's name converts through
// `as? string` and the `tag` method dresses it.
assert.equal(
  app.storeLabel(catalog),
  "harbor-goods",
  "the label the tag method answers",
);

// The refusal the walk refuses to hide: a string leaf converted to i32
// rides the Err arm, whose message names the boundary's two facts — the
// door that answered and the width it wanted.
assert.equal(
  app.leafRefusal(catalog),
  "rho_extern_js.dynamic.as.i32: parameter 'value' must be an i32 (integer in [-2147483648, 2147483647])",
  "the conversion's refusal phrase",
);

// The walk reads: the host's own catalog came through untouched, and
// every crossing's shells released — the live count ends at zero.
assert.equal(catalog.discount, 0.9, "the recorded discount is unchanged");
assert.equal(catalog.store, "harbor", "the recorded store is unchanged");
assert.equal(app.liveObjects(), 0, "the walk's shells release cleanly");

console.log(`${project}: all checks passed`);
