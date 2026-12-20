// The module's type table and the locals encoder, moved verbatim from wasm/emit.ts.

import { ByteWriter } from "../encoder.js";

export interface FuncTypeSig {
  params: number[];
  results: number[];
}

export class TypeTable {
  readonly sigs: FuncTypeSig[] = [];
  private readonly keyToIndex = new Map<string, number>();

  intern(params: number[], results: number[]): number {
    const key = `${params.join(",")}=>${results.join(",")}`;
    const existing = this.keyToIndex.get(key);
    if (existing !== undefined) return existing;
    const idx = this.sigs.length;
    this.sigs.push({ params, results });
    this.keyToIndex.set(key, idx);
    return idx;
  }
}

export function encodeLocals(localTypes: number[]): Uint8Array {
  // Run-length encode local declarations as (count, valtype) groups.
  const groups: { count: number; type: number }[] = [];
  for (const t of localTypes) {
    const last = groups[groups.length - 1];
    if (last !== undefined && last.type === t) {
      last.count++;
    } else {
      groups.push({ count: 1, type: t });
    }
  }
  const w = new ByteWriter();
  w.u32(groups.length);
  for (const g of groups) {
    w.u32(g.count).byte(g.type);
  }
  return w.bytes;
}
