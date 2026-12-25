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
 * The display-path spelling of `path` relative to `base` — the source map's
 * `"paths"` spelling (`sourcemapSourcesRoot` is the package root): lexical
 * string work on forward-slash display paths, no host IO. A path under the
 * base drops the prefix (`src/main.rho`); one outside it climbs with `..`
 * segments (an installed dependency's source stays relative, never
 * machine-shaped); one sharing no segment with the base — a foreign root the
 * lexical walk cannot cross — stays as given, the honest spelling the map
 * has.
 */
export function displayPathRelativeTo(base: string, path: string): string {
  const norm = (p: string): string => {
    const slashed = p.split("\\").join("/");
    return slashed.length > 1 && slashed.endsWith("/") ? slashed.slice(0, -1) : slashed;
  };
  const from = norm(base);
  const to = norm(path);
  // An empty base (the root file named bare, `app.rho` against its own
  // directory) leaves the spelling as the caller wrote it — already
  // relative to the base it defines.
  if (from === "") return to;
  if (to === from) {
    const cut = to.lastIndexOf("/");
    return cut === -1 ? to : to.slice(cut + 1);
  }
  if (to.startsWith(`${from}/`)) return to.slice(from.length + 1);
  const fromParts = from.split("/");
  const toParts = to.split("/");
  let shared = 0;
  while (shared < fromParts.length && shared < toParts.length && fromParts[shared] === toParts[shared]) shared++;
  if (shared === 0) return to;
  const climbs = new Array<string>(fromParts.length - shared).fill("..");
  return `${climbs.join("/")}/${toParts.slice(shared).join("/")}`;
}

/**
 * The lexical dirname of a forward-slash display path: everything before the
 * last `/` ("" when the path names a bare file). The `"paths"` spelling's
 * default base — the root file's own directory.
 */
export function displayDirnameOf(path: string): string {
  const slashed = path.split("\\").join("/");
  const cut = slashed.lastIndexOf("/");
  return cut === -1 ? "" : slashed.slice(0, cut);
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
  // The files ride in composite order (root first) with ascending bases, so
  // the owning file is the LAST base at or under the offset — one binary
  // search answers it, `lineColOf`'s shape, instead of rescanning the files
  // from index 0 per mapping site; `base === 0` (the root) matches offset 0
  // itself.
  if (files.length === 0 || files[0]!.base > offset) return undefined;
  let lo = 0;
  let hi = files.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (files[mid]!.base <= offset) lo = mid;
    else hi = mid - 1;
  }
  const local = offset - files[lo]!.base;
  if (local > files[lo]!.source.length) return undefined;
  return { fileIndex: lo, local };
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
 * - `sourcesContent` embeds every source's text by default (`sourcesMode`
 *   `"embed"`, the default): the Sources panel shows the `.rho` file
 *   without a fetch. The `"paths"` spelling — the publishable one — omits
 *   the `sourcesContent` FIELD entirely: the map locates the code against
 *   the files the package ships, and no source text rides the artifact.
 *
 * Deterministic: `sources` follows the files' composite order (root first),
 * duplicate sites at one offset keep the FIRST mapping, and the JSON is one
 * `JSON.stringify` of one literally-constructed object — two builds of one
 * source and flags produce byte-identical maps.
 */
export function buildWasmSourceMap(
  sites: readonly WasmMapSite[],
  files: readonly WasmMapSourceFile[],
  sourcesMode: "embed" | "paths" = "embed",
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
      // The paths spelling ships no source text: the array stays empty and
      // the JSON omits the field (the texts still ride the line tables the
      // line/col resolution reads).
      if (sourcesMode !== "paths") sourcesContent.push(file.source);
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
  return JSON.stringify(
    sourcesMode === "paths"
      ? {
          version: 3,
          sources,
          names: [],
          mappings,
        }
      : {
          version: 3,
          sources,
          sourcesContent,
          names: [],
          mappings,
        },
  );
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

/** The base64 alphabet the `data:` URL's encoding spells. */
const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** The base64 alphabet as char codes, so the encoder writes into bytes. */
const B64_CODES = (() => {
  const codes = new Uint8Array(64);
  for (let i = 0; i < 64; i++) codes[i] = B64_ALPHABET.charCodeAt(i);
  return codes;
})();

/**
 * The `data:` URL the `"embedded"` spelling's section carries: the map's
 * JSON, base64-encoded, under the JSON media type. The whole map rides the
 * module — one file, DevTools included, no side artifact to lose. The
 * encoding fills one pre-sized byte buffer (no per-group string
 * concatenation) and joins ASCII chunks through `String.fromCharCode`.
 */
export function embeddedSourceMapUrl(map: string): string {
  const bytes = new TextEncoder().encode(map);
  const n = bytes.length;
  const out = new Uint8Array(4 * (((n + 2) / 3) | 0));
  let o = 0;
  for (let i = 0; i < n; i += 3) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < n ? bytes[i + 1]! : 0;
    const b2 = i + 2 < n ? bytes[i + 2]! : 0;
    out[o++] = B64_CODES[b0 >> 2]!;
    out[o++] = B64_CODES[((b0 & 3) << 4) | (b1 >> 4)]!;
    out[o++] = i + 1 < n ? B64_CODES[((b1 & 15) << 2) | (b2 >> 6)]! : 61; // '='
    out[o++] = i + 2 < n ? B64_CODES[b2 & 63]! : 61;
  }
  const parts: string[] = ["data:application/json;base64,"];
  const CHUNK = 8192; // under fromCharCode.apply's argument cap
  for (let i = 0; i < out.length; i += CHUNK) {
    const end = Math.min(i + CHUNK, out.length);
    parts.push(String.fromCharCode.apply(null, out.subarray(i, end) as unknown as number[]));
  }
  return parts.join("");
}
