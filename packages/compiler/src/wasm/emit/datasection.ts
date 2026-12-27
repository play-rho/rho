// The Data section's segments: the string literal pool's pruned runs at the
// build's pool base (strpool.ts's plan — the tree shaking keeps only what
// the kept functions can still reach), then the entry source path at
// TRAP_SOURCE_NAME (see ir.ts) — a u32 byte count, then the UTF-8 bytes, so
// a host reading the trap record can label the location even without the
// source. A path longer than the region's capacity, or no path at all,
// emits no segment: the memory zero-initializes, which reads as count 0
// (unknown). A gc build's shape table and a static-closures build's
// immortal pool join as their own segments.

import { TRAP_SOURCE_NAME, TRAP_SOURCE_NAME_CAPACITY } from "../../ir.js";
import { ByteWriter } from "../encoder.js";
import { OP_END, OP_I32_CONST } from "./ops.js";

/** One active data segment: its linear-memory address and its bytes. The
 * container is read-only here — the string pool's plan hands typed arrays,
 * the other builders hand number[], and the serializer reads both. */
export interface DataSegment {
  addr: number;
  bytes: ArrayLike<number>;
}

/** Input of `buildDataSegments` — the build facts the segments follow. */
interface DataSectionInput {
  /** The string pool's pruned runs (strpool.ts's plan, marked and cut once);
   * absent writes nothing (an empty pool, or every entry pruned). */
  stringPoolSegments?: DataSegment[];
  /** The entry source path for the trap-name region; absent writes no segment. */
  sourcePath?: string;
  /** The core-provider shape skips the source name (the dynamic module instantiated later owns that slot). */
  skipSourceName: boolean;
  /** The gc build's shape-table words, in order; undefined writes no segment. */
  gcShapeWords?: number[];
  /** The shape table's 8-aligned base. */
  gcShapesBase: number;
  /** The static-closures pool's bytes; undefined writes no segment. */
  closurePoolBytes?: number[];
  /** The closure pool's base. */
  closurePoolBase: number;
  /** The aggregate-constant pool's pruned runs, one per maximal live run at
   * the builder's original offsets; empty writes nothing (the tree shaking
   * pruned every heap-shaped constant, or none existed). */
  constPoolSegments?: DataSegment[];
}

/** The section's segments, in address-independent assembly order. */
export function buildDataSegments(input: DataSectionInput): DataSegment[] {
  const segments: DataSegment[] = [];
  if (input.stringPoolSegments !== undefined) {
    segments.push(...input.stringPoolSegments);
  }
  if (input.sourcePath !== undefined && !input.skipSourceName) {
    const encoded = new TextEncoder().encode(input.sourcePath);
    if (encoded.length <= TRAP_SOURCE_NAME_CAPACITY) {
      // Fixed-width little-endian byte count first (a host reads one
      // getUint32), then the UTF-8 bytes, no trailing NUL.
      const nameBytes = [
        encoded.length & 0xff,
        (encoded.length >>> 8) & 0xff,
        (encoded.length >>> 16) & 0xff,
        (encoded.length >>> 24) & 0xff,
        ...encoded,
      ];
      segments.push({ addr: TRAP_SOURCE_NAME, bytes: nameBytes });
    }
  }
  // The gc build's shape table (see the registry section): the directory
  // first, then the records — hook words already patched with their
  // funcref-table slots. The base is the 8-aligned reservation the memory
  // layout sized above.
  if (input.gcShapeWords !== undefined) {
    const bytes: number[] = [];
    for (const word of input.gcShapeWords) {
      bytes.push(word & 0xff, (word >>> 8) & 0xff, (word >>> 16) & 0xff, (word >>> 24) & 0xff);
    }
    segments.push({ addr: input.gcShapesBase, bytes });
  }
  // The static-closures build's immortal closure pool: one segment holding
  // every block the assignment pass laid out (absent when the build is off
  // or the program had no non-capturing site).
  if (input.closurePoolBytes !== undefined) {
    segments.push({ addr: input.closurePoolBase, bytes: input.closurePoolBytes });
  }
  // The aggregate-constant pool's pruned runs (see constpool.ts on the emit
  // side): one segment per maximal run of live objects at their original
  // offsets. Absent when nothing survives: the module stays byte-identical
  // to the no-pool shape.
  if (input.constPoolSegments !== undefined) {
    segments.push(...input.constPoolSegments);
  }
  return segments;
}

/**
 * Serialize and answer the Data section's bytes, or undefined when the
 * module carries no segment (the section is omitted, the memory
 * zero-initializes).
 */
export function serializeDataSection(segments: DataSegment[]): Uint8Array | undefined {
  if (segments.length === 0) return undefined;
  const payload = new ByteWriter();
  payload.u32(segments.length); // active segments
  for (const seg of segments) {
    payload.byte(0x00); // memory index 0, active
    payload.byte(OP_I32_CONST).s32(seg.addr).byte(OP_END);
    payload.u32(seg.bytes.length).raw(seg.bytes);
  }
  return payload.bytes;
}
