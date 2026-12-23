/**
 * The async-weather showcase's JavaScript host: the exported Promise face.
 * The boundary runner (the host drivers section of tools/examples.test.mjs)
 * builds this project with `rho build --web` into the scratch directory
 * named by argv[2] and runs this file against the glue it generates. Every
 * expectation lives in the code below, and the run's exit status is the
 * verdict — 0 only when every check passed.
 *
 *     node host/driver.mjs <scratch-dir>
 *
 * A worker-marked export answers a `Promise`: on a browser page the glue's
 * wrapper spawns the worker itself; on a Node host (no module-worker
 * embedding) the same protocol runs through the runtime's in-process body
 * seam — `rhoGlueWorkerBody`, the exact law the browser worker executes
 * (import the glue at its URL, load the compiled module, answer call
 * messages, post results by value). The driver holds two spellings of one
 * dependent chain — forecast, then an advisory keyed by the forecast's own
 * answer — to the same answer: the hand-written callback chain, and the
 * awaited chain that reads as straight-line code.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { rhoGlueWorkerBody } from "@play-rho/runtime";

const scratch = process.argv[2];
const project = "async-weather";
// The glue names its entries with the project's PascalCase prefix.
const prefix = project
  .split("-")
  .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
  .join("");

const glue = await import(pathToFileURL(`${scratch}/${project}.js`));
// The declarations spell the Promise rows: the exports the host awaits.
const dts = readFileSync(`${scratch}/${project}.d.ts`, "utf8");
assert.match(
  dts,
  /forecastTable\(days: number\): Promise<\w+Day\[\]>;/,
  "the forecast's Promise row",
);
assert.match(
  dts,
  /advisoryFor\(high: number\): Promise<string>;/,
  "the advisory's Promise row",
);

// The worker runner's body, in-process: the port is whatever carries
// postMessage — here a driver-local port that both spellings read.
const module = await WebAssembly.compile(
  readFileSync(`${scratch}/${project}.wasm`),
);
const posted = [];
const pending = new Map();
let seq = 0;
const body = await rhoGlueWorkerBody(
  {
    url: pathToFileURL(`${scratch}/${project}.js`).href,
    load: `load${prefix}`,
    module,
  },
  {
    postMessage: (message) => {
      if (message.kind === "result") posted.push(message);
      const entry = pending.get(message.id);
      if (entry !== undefined) {
        pending.delete(message.id);
        if (message.ok) entry.resolve(message.value);
        else entry.reject(new Error(message.error.message));
      }
    },
  },
);
assert.deepEqual(
  posted.filter((m) => m.kind !== "result"),
  [],
  "only call results cross",
);
assert.equal(posted.length, 0, "the runner posts nothing before a call");

// The callback spelling: every dependent step nests its continuation, and
// each step polls the port for its posted result — the shape `await`
// flattens.
function callWithContinuation(name, args, onDone) {
  const id = seq++;
  body.dispatch({ kind: "call", id, name, args });
  const poll = () => {
    const done = posted.find((m) => m.kind === "result" && m.id === id);
    if (done === undefined) {
      setImmediate(poll);
      return;
    }
    if (done.ok) onDone(done.value);
    else throw new Error(done.error.message);
  };
  setImmediate(poll);
}

const callbackRuns = [];
function callbackChain() {
  callWithContinuation("forecastTable", [4], (rows) => {
    callWithContinuation("advisoryFor", [rows[2].high], (tip) => {
      callbackRuns.push({ rows, tip });
    });
  });
}
callbackChain();
await new Promise((resolve) => {
  const settle = () =>
    callbackRuns.length > 0 ? resolve() : setImmediate(settle);
  settle();
});

// The awaited spelling: the same two calls, the second keyed by the
// first's answer, reading as straight-line code.
async function call(name, args) {
  const id = seq++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    body.dispatch({ kind: "call", id, name, args });
  });
}
const rows = await call("forecastTable", [4]);
const tip = await call("advisoryFor", [rows[2].high]);

// The equality: both spellings answer the same forecast and the same
// advisory, and the rows are the exact table the rho suite pins.
const expectedRows = [
  { high: 12, low: 6, sky: "sun" },
  { high: 19, low: 13, sky: "cloud" },
  { high: 26, low: 20, sky: "rain" },
  { high: 18, low: 12, sky: "sun" },
];
assert.deepEqual(rows, expectedRows, "the awaited rows are the exact table");
assert.deepEqual(
  callbackRuns[0].rows,
  expectedRows,
  "the callback chain answers the same rows",
);
assert.equal(
  tip,
  "shade",
  "the awaited advisory keys off the forecast's own answer",
);
assert.equal(
  callbackRuns[0].tip,
  "shade",
  "the callback chain answers the same advisory",
);
assert.equal(posted.length, 4, "each call posted exactly one result");
assert.equal(pending.size, 0, "nothing is left pending");

console.log(`${project}: all checks passed`);
