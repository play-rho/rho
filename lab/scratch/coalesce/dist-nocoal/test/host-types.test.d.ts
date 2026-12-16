/**
 * The host boundary's type-level contract, checked with the real `tsc`.
 *
 * The documented glue flow — `compile(source)`, then `instantiateRho(result.wasm)`
 * straight, no re-wrap — must type-check under `--strict`. It used not to:
 * TS 5.7+ gave the typed arrays a buffer-type parameter whose default makes
 * `CompileResult.wasm`'s `Uint8Array` mean `Uint8Array<ArrayBufferLike>`,
 * while the DOM lib's `BufferSource` narrowed to `ArrayBufferView<ArrayBuffer>`,
 * so hosts needed a `new Uint8Array(wasm)` ceremony that changes nothing at
 * runtime. The fix widened `instantiateRho`'s parameter on the host side (see
 * host.ts for the reasoning); this file pins the flow with a real compile.
 *
 * Mirrors dts.test.ts's tsc invocation (locate typescript, spawn it over a
 * generated fixture in a temp directory); lives in its own file so the dts
 * suite stays untouched.
 */
export {};
//# sourceMappingURL=host-types.test.d.ts.map