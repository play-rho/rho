/**
 * Calls of exported `pub fn`s: the exports panel's Run buttons, through the
 * same run worker and time limit as a program run — an export is visitor
 * code, so one that never returns is stopped instead of freezing the page.
 * This module is separate from `runner.ts` so a page that only runs
 * programs (the landing page) never bundles the export-call machinery.
 */

import { callRhoExport, type ExecutionResult, type RhoExportSignature, type ScalarValue } from "@play-rho/playground/core";
import { DEFAULT_LIMIT_MS, viaWorker, type RunRequestMessage } from "./runner.js";

/** One call of an exported function, as the panel builds it. */
export interface ExportCallRequest extends RhoExportSignature {
  args: ScalarValue[];
}

/** The worker message for an export call: a run request plus the call itself. */
type ExportRunMessage = RunRequestMessage & { call: ExportCallRequest };

/** Call one exported `pub fn` in a worker, with the same time limit as a run. */
export function runExportInWorker(
  wasm: Uint8Array,
  call: ExportCallRequest,
  limitMs: number = DEFAULT_LIMIT_MS,
  source?: string,
  sourceMap?: string,
): Promise<ExecutionResult> {
  const message: ExportRunMessage = { source, call, sourceMap };
  return viaWorker(wasm, limitMs, message, () => callRhoExport(wasm, call, call.args, source, sourceMap));
}
