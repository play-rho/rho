/**
 * Handing a compiled module to the operator as a file: the bytes as a
 * `Blob` (testable anywhere), and the browser click that saves it. The
 * anchor-click dance lives here so every page does it the same way — a
 * temporary link, one programmatic click, the object URL revoked after the
 * download has started.
 */

/**
 * The module's bytes as a `Blob` an `URL.createObjectURL` (or an upload,
 * or a test) can take from there. A fresh copy goes in: some engines type
 * a passed-through `Uint8Array` more strictly than `Blob` accepts.
 */
export function wasmBlob(wasm: Uint8Array): Blob {
  return new Blob([new Uint8Array(wasm)], { type: "application/wasm" });
}

/** Offer `blob` to the operator as a download named `filename`. Browser only. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Save a compiled module as a `.wasm` file. Browser only. */
export function downloadWasm(wasm: Uint8Array, filename = "rho-program.wasm"): void {
  downloadBlob(wasmBlob(wasm), filename);
}
