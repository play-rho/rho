import { emitMinimalModule } from "./wasm/encoder.js";

export const VERSION = "0.1.0";

export interface Diagnostic {
  severity: "error" | "warning";
  message: string;
  start: number;
  end: number;
}

export interface CompileResult {
  ok: boolean;
  wasm?: Uint8Array;
  diagnostics: Diagnostic[];
}

export function compile(_source: string): CompileResult {
  return {
    ok: true,
    wasm: emitMinimalModule(0),
    diagnostics: [],
  };
}

export { emitMinimalModule, encodeU32, encodeS32, encodeString, ValType } from "./wasm/encoder.js";
