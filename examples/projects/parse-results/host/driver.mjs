/**
 * The parse-results showcase's JavaScript host: the `[web.results]` value
 * mode. The boundary runner (the host drivers section of
 * tools/examples.test.mjs) builds this project with `rho build --web`
 * into the scratch directory named by argv[2] and runs this file against
 * the glue it generates. Every expectation lives in the code below, and
 * the run's exit status is the verdict — 0 only when every check passed.
 *
 *     node host/driver.mjs <scratch-dir>
 *
 * The value-mode export answers the union
 * `{ ok: true, value } | { ok: false, error }`: a business Err — the hot
 * path's expected failure — reads as a value riding the RhoError carrier,
 * while a caller mistake (a wrongly typed argument, refused before the
 * module runs) stays a TypeError on the throw channel. The two tell
 * apart by `instanceof` alone; no check below reads a message.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const scratch = process.argv[2];
const project = "parse-results";
// The glue names its entries with the project's PascalCase prefix.
const prefix = project
  .split("-")
  .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
  .join("");

const glue = await import(pathToFileURL(`${scratch}/${project}.js`));
// The declarations spell the union, both arms: the value mode's own row.
const dts = readFileSync(`${scratch}/${project}.d.ts`, "utf8");
assert.match(
  dts,
  /parseSetting\(raw: string\): \{ ok: true, value: number \} \| \{ ok: false, error: \w+RhoError<\w+SettingErr> \};/,
  "the value mode's union row",
);

const app = await glue[`load${prefix}`](
  readFileSync(`${scratch}/${project}.wasm`),
);

// The Ok arm answers `{ ok: true, value }` — a plain deep-equal shape.
assert.deepEqual(
  app.parseSetting("8080"),
  { ok: true, value: 8080 },
  "the Ok arm",
);
assert.deepEqual(
  app.parseSetting("65535"),
  { ok: true, value: 65535 },
  "the boundary port",
);

// The Err arms answer values on the same union, riding the RhoError
// carrier: `error.payload` is the converted Err — the variant tag for a
// payload-less read, the named fields for the payloads.
const notANumber = app.parseSetting("8a");
assert.equal(notANumber.ok, false, "the business failure answers, not throws");
assert.equal(
  notANumber instanceof TypeError,
  false,
  "the business failure is not a TypeError",
);
assert.ok(
  notANumber.error instanceof glue[prefix + "RhoError"],
  "the Err arm rides the RhoError carrier",
);
assert.equal(notANumber.error.name, "RhoError", "the carrier keeps its name");
assert.deepEqual(
  notANumber.error.payload,
  { tag: "NotANumber", f0: "8a" },
  "the payload is the Err value",
);
const outOfRange = app.parseSetting("99999");
assert.deepEqual(
  outOfRange.error.payload,
  { tag: "OutOfRange", f0: 99999 },
  "the range refusal carries the number",
);

// A caller mistake stays on the throw channel: a TypeError, thrown before
// the module runs. `instanceof` is the whole distinction — a business Err
// is a value on the union's shape, a caller mistake is a throw.
assert.throws(
  () => app.parseSetting(42),
  TypeError,
  "a number where the string is due throws",
);
assert.throws(() => app.parseSetting(), TypeError, "a missing argument throws");

// Both channels released their trees: nothing stays live after the calls.
assert.equal(app.liveObjects(), 0, "both arms released the result objects");

console.log(`${project}: all checks passed`);
