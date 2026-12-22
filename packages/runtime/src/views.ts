/**
 * The view machinery over linear memory: every read or write the boundary
 * makes goes through a cached `DataView`/`Uint8Array` pair rebuilt whenever
 * a grow replaced the buffer — checked by identity AND byte length, because
 * the grow detaches the old `ArrayBuffer` and the detach is what zeroes what
 * a stale identity check alone can miss.
 */

/** The cached pair a view accessor hands out, plus the buffer's byte length. */
export interface RhoMemoryViews {
  view: DataView;
  bytes: Uint8Array;
  size: number;
}

/**
 * One view cache over one memory: the returned accessor refreshes the cache
 * on a changed buffer identity or byte length and then answers the pair.
 * Every consumer of a memory shares one of these — a second cache over the
 * same memory would be the same object graph twice and a stale-window bug
 * waiting to happen.
 */
export function makeViews(memory: WebAssembly.Memory): () => RhoMemoryViews {
  let buf: ArrayBuffer | null = null;
  let len = 0;
  let view: DataView | undefined;
  let bytes: Uint8Array | undefined;
  return () => {
    const b = memory.buffer;
    if (b !== buf || b.byteLength !== len) {
      buf = b;
      len = b.byteLength;
      view = new DataView(b);
      bytes = new Uint8Array(b);
    }
    return { view: view!, bytes: bytes!, size: len };
  };
}

/**
 * A host typed array over a DETACHED ArrayBuffer reads as length 0 —
 * exactly an empty buffer to every read — but writing through it throws,
 * and reading a byte out of one hands `undefined`. A zero-length argument
 * is probed (slice throws exactly on a detached buffer), so a detached one
 * is refused by name at the boundary, never deeper and never silently.
 */
export function isDetached(a: Uint8Array): boolean {
  try {
    a.buffer.slice(0, 0);
    return false;
  } catch {
    return true;
  }
}
