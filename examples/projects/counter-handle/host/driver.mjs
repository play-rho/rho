/**
 * The counter-handle showcase's JavaScript host: the handles face, driven
 * the way a page drives it. The boundary runner (the host drivers section
 * of tools/examples.test.mjs) builds this project with `rho build --web`
 * into the scratch directory named by argv[2] and runs this file against
 * the glue it generates. Every expectation lives in the code below
 * (node:assert/strict), and the run's exit status is the verdict — 0 only
 * when every check passed, the same law a std/test suite answers.
 *
 *     node host/driver.mjs <scratch-dir>
 *
 * The scratch holds the build's three files, named for the project: the
 * module, the glue that loads it, and the TypeScript declarations the
 * checks below read.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const scratch = process.argv[2];
const project = "counter-handle";
// The glue names its entries with the project's PascalCase prefix: the
// load entry, the module interface, the error class all carry it.
const prefix = project
  .split("-")
  .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
  .join("");

const glue = await import(pathToFileURL(`${scratch}/${project}.js`));
const app = await glue[`load${prefix}`](
  readFileSync(`${scratch}/${project}.wasm`),
);

// The declarations spell the live class: the construction static, the
// value view, the members, the release, the using law's Symbol.dispose.
const dts = readFileSync(`${scratch}/${project}.d.ts`, "utf8");
assert.match(
  dts,
  /export class Counter \{/,
  "the handle face's live class is declared",
);
assert.match(
  dts,
  /static new\(fields: \w+Counter\): Counter;/,
  "the construction static",
);
assert.match(
  dts,
  /static fromValue\(obj: \w+Counter\): Counter;/,
  "the value view",
);
assert.match(dts, /tick\(\): number;/, "the pub method");
assert.match(dts, /dispose\(\): void;/, "the release");
assert.match(dts, /\[Symbol\.dispose\]\(\): void;/, "the using law's member");

// Construction: the class's `new` takes the plain shape, and the instance
// and its string field live in the module's heap — the live-object count
// is the pin.
assert.equal(app.liveObjects(), 0, "the load leaves nothing live");
const counter = app.Counter.new({ count: 10, label: "ticks" });
assert.equal(app.liveObjects(), 2, "the object and its string field live");

// The pub methods cross as members. A mut method writes through the held
// pointer, and the reads after it see the write.
assert.equal(counter.tick(), 11, "tick answers the new count");
assert.equal(counter.tick(), 12, "tick again");
assert.equal(counter.value(), 12, "the count reads through the value method");
assert.equal(
  counter.count,
  12,
  "the field accessor reads the same live object",
);
assert.equal(counter.greet(), "ticks", "the string member decodes");
counter.reset();
assert.equal(counter.value(), 0, "reset clears the count");

// Release once; the count returns to zero.
counter.dispose();
assert.equal(
  app.liveObjects(),
  0,
  "dispose releases: the count returns to zero",
);

// A use after dispose refuses by name — a TypeError naming the member and
// the law, never a wasm trap. The double dispose refuses the same way,
// and the refused calls released nothing further.
assert.throws(
  () => counter.value(),
  (e) =>
    e instanceof TypeError &&
    /Counter\.value/.test(e.message) &&
    /use after dispose/.test(e.message),
  "the refusal names the member and the law",
);
assert.throws(
  () => counter.dispose(),
  (e) => e instanceof TypeError && /Counter\.dispose/.test(e.message),
  "the double dispose refuses by name",
);
assert.equal(app.liveObjects(), 0, "the refused calls released nothing");

console.log(`${project}: all checks passed`);
