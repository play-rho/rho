/**
 * Import hook for the diagnostic census: instruments the compiled
 * `packages/compiler/dist/src/span.js` so that every diagnostic the compiler
 * emits during a test run is recorded to the JSONL file named by
 * `RHO_DIAG_LOG`. Loaded via `node --test --import .probe/diag-hook.mjs`.
 */
import { registerHooks } from "node:module";
import { writeFileSync, appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const SPAN_SUFFIX = "packages/compiler/dist/src/span.js";
const RECORDER = new URL("./diag-recorder.mjs", import.meta.url).href;

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(SPAN_SUFFIX)) {
      const { source } = nextLoad(url, context);
      let code = String(source);
      if (!code.includes("__diagRecord")) {
        code = code
          .replace("export function makeError(", "function __diagOrigMakeError(")
          .replace("export function makeWarning(", "function __diagOrigMakeWarning(")
          .concat(
            `\nimport { __diagRecord } from ${JSON.stringify(RECORDER)};\n` +
              `function makeError(message, span, code) { ` +
              `const d = __diagOrigMakeError(message, span, code); __diagRecord(d); return d; }\n` +
              `function makeWarning(message, span, code) { ` +
              `const d = __diagOrigMakeWarning(message, span, code); __diagRecord(d); return d; }\n` +
              `export { makeError, makeWarning };\n`,
          );
      }
      return { format: "module", source: code, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

// Silence the runner's own stdout noise so per-file runs stay comparable.
process.on("uncaughtException", (err) => {
  appendFileSync(
    process.env.RHO_DIAG_LOG ?? "/dev/null",
    JSON.stringify({ hookError: String(err) }) + "\n",
  );
});
void writeFileSync;
