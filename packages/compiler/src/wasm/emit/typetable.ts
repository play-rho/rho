// The module's type table.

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
