// The source map (item: the DevTools layer) — the Source Map v3 JSON in the
// wasm debugging dialect, the `sourceMappingURL` custom section, and the
// composite-offset resolution the map's original sides ride.

import { ByteWriter } from "../encoder.js";

/**
 * One collected mapping site: `at` is the mapping instruction's MODULE byte
 * offset (the source map's generated column — the browsers' wasm debuggers
 * encode a module position as generated line 0, column = module offset), and
 * `src` the composite source offset the site carries. Ascending `at` order is
 * the emitter's own guarantee: bytes only ever grow while a body emits.
 */
export interface WasmMapSite {
  at: number;
  src: number;
}

/**
 * The composite source's one file: the display path (the map's `sources`
 * entry), the file's first character's offset in the composite source, and
 * the file's text (`sourcesContent`). Exactly `compileProject`'s module
 * list, or the one file of a single-file compile.
 */
export interface WasmMapSourceFile {
  path: string;
  base: number;
  source: string;
}

/**
 * Resolve a composite source offset to its file's INDEX in `files` (the last
 * file whose base is at or under the offset) and the file-local position.
 * Returns undefined past every file's end, which a well-formed compile never
 * produces (the spans live inside the composite).
 */
export function locateComposite(
  files: readonly WasmMapSourceFile[],
  offset: number,
): { fileIndex: number; local: number } | undefined {
  let found = -1;
  for (let i = 0; i < files.length; i++) {
    // The files ride in composite order (root first), so the last base at or
    // under the offset is the owning file; `base === 0` (the root) matches
    // offset 0 itself.
    if (files[i]!.base <= offset) found = i;
    else break;
  }
  if (found < 0) return undefined;
  const local = offset - files[found]!.base;
  if (local > files[found]!.source.length) return undefined;
  return { fileIndex: found, local };
}

// --- The mappings string's Base64 VLQ ---------------------------------------

/**
 * The file-local line/column of `local` against a prepared line-start table
 * (the 0-based composite the map's original sides spell). `starts` holds the
 * offset of every line's first character, line 0 first — the binary search
 * keeps a several-thousand-site map over the std sources linear-ish in the
 * sites instead of rescanning the text per site.
 */
function lineColOf(starts: readonly number[], sourceLength: number, local: number): { line: number; column: number } {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid]! <= local) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo, column: local - starts[lo]! };
}

/** One file's line-start table: the offset of every line's first character. */
function lineStartsOf(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

const VLQ_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Encode one signed value as Base64 VLQ (the mappings string's field law). */
function vlq(value: number): string {
  let rest = value < 0 ? (-value << 1) | 1 : value << 1;
  let out = "";
  do {
    let digit = rest & 31;
    rest >>>= 5;
    if (rest > 0) digit |= 32;
    out += VLQ_CHARS[digit];
  } while (rest > 0);
  return out;
}

/**
 * Build the Source Map v3 JSON for `sites` over `files` — the wasm debugging
 * dialect the browsers' debuggers consume:
 *
 * - ONE map per module; every mapping sits on generated line 0 (the whole
 *   module is one "line" to the debugger), so the mappings string carries no
 *   `;` at all — a single line.
 * - A mapping's generated COLUMN is the instruction's module byte offset —
 *   the same number `Error.stack`'s `wasm-function[N]:0x…` frames and the
 *   debugger's `Location.columnNumber` carry (both probe-pinned against a
 *   real engine: V8 reports module-relative offsets).
 * - The original side names the site's source file, line and column,
 *   resolved from the composite coordinates the lowering stamps against
 *   `files`.
 * - `sourcesContent` embeds every source's text by default: the Sources
 *   panel shows the `.rho` file without a fetch.
 *
 * Deterministic: `sources` follows the files' composite order (root first),
 * duplicate sites at one offset keep the FIRST mapping, and the JSON is one
 * `JSON.stringify` of one literally-constructed object — two builds of one
 * source and flags produce byte-identical maps.
 */
export function buildWasmSourceMap(
  sites: readonly WasmMapSite[],
  files: readonly WasmMapSourceFile[],
): string {
  // Resolve every site to its file first; sites whose offset names no file
  // (nothing in a real compile) drop. The survivors group by file, in file
  // order — the sources array is the files' own composite order.
  const resolved: { at: number; fileIndex: number; line: number; column: number }[] = [];
  const sourceIndexOf = new Map<string, number>();
  const sources: string[] = [];
  const sourcesContent: string[] = [];
  const lineStarts = files.map((file) => lineStartsOf(file.source));
  for (const site of sites) {
    const owner = locateComposite(files, site.src);
    if (owner === undefined) continue;
    const file = files[owner.fileIndex]!;
    let index = sourceIndexOf.get(file.path);
    if (index === undefined) {
      index = sources.length;
      sourceIndexOf.set(file.path, index);
      sources.push(file.path);
      sourcesContent.push(file.source);
    }
    const at = lineColOf(lineStarts[owner.fileIndex]!, file.source.length, owner.local);
    resolved.push({ at: site.at, fileIndex: index, line: at.line, column: at.column });
  }
  // Byte order is the emitter's; a stable sort only defends the contract
  // (the map's consumer walks ascending columns).
  resolved.sort((a, b) => a.at - b.at);
  // VLQ deltas, one segment per mapping: generated column (the module
  // offset), the source index, the source line, the source column — four
  // fields, no name field. Duplicate offsets keep their FIRST site (the
  // statement boundary's own mark beats a later same-byte mark).
  let genCol = 0;
  let srcIndex = 0;
  let srcLine = 0;
  let srcCol = 0;
  let mappings = "";
  let lastAt = -1;
  for (const entry of resolved) {
    if (entry.at === lastAt) continue;
    lastAt = entry.at;
    mappings += vlq(entry.at - genCol);
    genCol = entry.at;
    mappings += vlq(entry.fileIndex - srcIndex);
    srcIndex = entry.fileIndex;
    mappings += vlq(entry.line - srcLine);
    srcLine = entry.line;
    mappings += vlq(entry.column - srcCol);
    srcCol = entry.column;
  }
  return JSON.stringify({
    version: 3,
    sources,
    sourcesContent,
    names: [],
    mappings,
  });
}

/**
 * Append the module's `sourceMappingURL` custom section — id 0, the section
 * name `sourceMappingURL` (a plain LEB-prefixed UTF-8 string, no NUL), the
 * payload the URL's UTF-8 bytes. The custom section rides LAST: custom
 * sections are legal anywhere, and appending keeps every earlier byte — the
 * code section's offsets the map was built from — in place.
 */
export function appendSourceMappingUrlSection(wasm: Uint8Array, url: string): Uint8Array {
  const payload = new TextEncoder().encode(url);
  const name = new TextEncoder().encode("sourceMappingURL");
  const section = new ByteWriter();
  section.u32(name.length).raw(name);
  const out = new ByteWriter(wasm.length + section.length + payload.length + 16);
  out.raw(wasm);
  out.byte(0); // custom section id
  out.u32(section.length + payload.length);
  out.raw(section.bytes);
  out.raw(payload);
  return out.bytes.slice();
}

/**
 * The `data:` URL the `"embedded"` spelling's section carries: the map's
 * JSON, base64-encoded, under the JSON media type. The whole map rides the
 * module — one file, DevTools included, no side artifact to lose.
 */
export function embeddedSourceMapUrl(map: string): string {
  const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const bytes = new TextEncoder().encode(map);
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    out += B64[b0 >> 2];
    out += B64[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? B64[((b1 & 15) << 2) | (b2 >> 6)] : "=";
    out += i + 2 < bytes.length ? B64[b2 & 63] : "=";
  }
  return `data:application/json;base64,${out}`;
}
