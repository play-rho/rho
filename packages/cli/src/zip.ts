/**
 * A minimal deterministic ZIP archive writer — just enough for
 * `rho package` to emit a reproducible artifact with no dependency.
 *
 * Determinism laws (verified by the CLI tests, which compare two runs
 * byte-for-byte):
 * - Entries are sorted by name, so caller order cannot leak into the bytes.
 * - Every timestamp field is the fixed DOS epoch 1980-01-01 00:00:00 local
 *   (time 0x0000, date 0x0021); nothing from the wall clock is read.
 * - File data is STOREd uncompressed: identical inputs produce identical
 *   bytes without depending on any compressor's version or tuning.
 * - All multi-byte integers are little-endian, per the ZIP specification.
 */

export interface ZipEntry {
  /** Archive path, '/'-separated; directories are not written. */
  name: string;
  data: Uint8Array;
}

/**
 * The CRC-32 (IEEE 802.3) lookup table: `table[n]` is the CRC of the byte
 * `n` through the polynomial 0xedb88320, computed once at module init so a
 * data byte costs one table index and one shift instead of the bit loop's
 * eight shift/xor iterations. The table arithmetic is the bit loop unrolled
 * by construction — every entry is the same recurrence the per-byte loop
 * ran — so the checksum is unchanged, byte for byte (pinned by the archive
 * tests' determinism rows).
 */
const CRC32_TABLE = /* @__PURE__ */ (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let bit = 0; bit < 8; bit++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

/** CRC-32 (IEEE 802.3), the checksum ZIP local headers carry. */
function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Write a little-endian unsigned 16-bit value at `offset`. */
function putU16(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
}

/** Write a little-endian unsigned 32-bit value at `offset`. */
function putU32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

const UTF8_FLAG = 1 << 11;
/** The fixed DOS timestamp every entry carries: 1980-01-01 00:00:00. */
const DOS_TIME = 0x0000;
const DOS_DATE = 0x0021;

/**
 * Build a ZIP archive from `entries`. The entry order in the archive is the
 * names' sorted order, whatever order the caller passes.
 */
export function createZip(entries: ZipEntry[]): Uint8Array {
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  // Local file header: 30 bytes + name + data, one per entry.
  const localHeaderSize = 30;
  let total = 22; // end of central directory
  for (const entry of sorted) {
    const nameBytes = Buffer.from(entry.name, "utf8");
    if (nameBytes.length !== entry.name.length || entry.name.includes("\\")) {
      throw new Error(`zip entry name must be plain ASCII with '/' separators: '${entry.name}'`);
    }
    total += localHeaderSize + nameBytes.length + entry.data.length;
    total += 46 + nameBytes.length; // central directory record + name
  }

  const out = new Uint8Array(total);
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const entry of sorted) {
    const nameBytes = Buffer.from(entry.name, "utf8");
    const checksum = crc32(entry.data);

    putU32(out, offset, 0x04034b50); // local file header signature
    putU16(out, offset + 4, 20); // version needed to extract (2.0: folders)
    putU16(out, offset + 6, UTF8_FLAG); // general purpose bit flags
    putU16(out, offset + 8, 0); // compression method: store
    putU16(out, offset + 10, DOS_TIME);
    putU16(out, offset + 12, DOS_DATE);
    putU32(out, offset + 14, checksum);
    putU32(out, offset + 18, entry.data.length); // compressed size
    putU32(out, offset + 22, entry.data.length); // uncompressed size
    putU16(out, offset + 26, nameBytes.length);
    putU16(out, offset + 28, 0); // extra field length
    out.set(nameBytes, offset + 30);
    out.set(entry.data, offset + 30 + nameBytes.length);
    offset += localHeaderSize + nameBytes.length + entry.data.length;

    // The matching central directory record, gathered for the tail.
    const record = new Uint8Array(46 + nameBytes.length);
    putU32(record, 0, 0x02014b50); // central directory signature
    putU16(record, 4, 20); // version made by
    putU16(record, 6, 20); // version needed to extract
    putU16(record, 8, UTF8_FLAG);
    putU16(record, 10, 0); // store
    putU16(record, 12, DOS_TIME);
    putU16(record, 14, DOS_DATE);
    putU32(record, 16, checksum);
    putU32(record, 20, entry.data.length);
    putU32(record, 24, entry.data.length);
    putU16(record, 28, nameBytes.length);
    // 30 extra length, 32 comment length, 34 disk number start,
    // 36 internal attrs, 38 external attrs: all zero.
    putU32(record, 42, offset - localHeaderSize - nameBytes.length - entry.data.length);
    record.set(nameBytes, 46);
    central.push(record);
  }

  const centralStart = offset;
  for (const record of central) {
    out.set(record, offset);
    offset += record.length;
  }

  putU32(out, offset, 0x06054b50); // end of central directory
  putU16(out, offset + 4, 0); // disk number
  putU16(out, offset + 6, 0); // disk with the central directory
  putU16(out, offset + 8, central.length); // entries on this disk
  putU16(out, offset + 10, central.length); // entries in total
  putU32(out, offset + 12, offset - centralStart); // central directory size
  putU32(out, offset + 16, centralStart); // central directory offset
  putU16(out, offset + 20, 0); // comment length

  return out;
}
