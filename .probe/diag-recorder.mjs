/**
 * Recorder loaded into the instrumented span.js by diag-hook.mjs.
 * Appends one JSON line per diagnostic the compiler emits.
 */
import { appendFileSync } from "node:fs";

export function __diagRecord(d) {
  const log = process.env.RHO_DIAG_LOG;
  if (!log) return;
  appendFileSync(
    log,
    JSON.stringify({ severity: d.severity, code: d.code ?? null, message: d.message }) + "\n",
  );
}
