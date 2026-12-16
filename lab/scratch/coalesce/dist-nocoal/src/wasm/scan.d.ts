/**
 * Opcode-aware walker over emitted Wasm function bodies.
 *
 * Used by the emitter to discover, mechanically, which runtime helpers each
 * emitted body calls: the demand-driven helper inclusion walks this call graph
 * instead of a hand-maintained one, so adding a helper or editing a body can
 * never silently desync the inclusion sets. A final validation pass re-scans
 * every included body and fails loudly when a call points at a helper that was
 * left out.
 *
 * Zero Node-only dependencies for browser compatibility.
 */
/**
 * Walk one emitted body (locals declaration, then code) and return every
 * `call` target as an absolute function index. `call_indirect` targets are
 * table slots, not function indices, and are skipped. Throws when the body's
 * structure does not decode exactly to its end — the walker is a checksum of
 * the emitter's own instruction streaming.
 */
export declare function scanBodyCalls(body: Uint8Array): number[];
//# sourceMappingURL=scan.d.ts.map