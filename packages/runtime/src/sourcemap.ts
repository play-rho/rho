/**
 * The source map's host side: reading a Source Map v3 JSON in the wasm
 * debugging dialect (one map per module, the generated column each mapping
 * instruction's module byte offset) and translating an `Error.stack`'s wasm
 * frames — `at fn (wasm://wasm/<hash>:wasm-function[N]:0xOFFSET)` — into
 * `at fn (src/main.rho:12:3)`. The browsers' engines report wasm frame
 * offsets MODULE-RELATIVE (pinned against a real engine: a frame's
 * `0x…` equals the offset of the frame's return address within the module
 * bytes), which is exactly the coordinate the compiler's mappings carry.
 *
 * Browser-usable by construction (no Node-only APIs), like the rest of the
 * package: the generated glue embeds the compiled table and calls
 * `translateWasmStack` from its trap path, and any host holding the full
 * map (`compile`'s `sourceMap` result field, a `.wasm.map` file, the
 * module's own `sourceMappingURL` section) parses it once and reuses it.
 */

/**
 * One parsed mapping, in module-offset order: `offset` is the mapping
 * instruction's byte offset in the module, `source` the index into the
 * table's `sources`, and `line`/`column` the 0-based position in that file
 * the map's original side carries.
 */
export interface WasmStackFrameTable {
  sources: string[];
  /** The mappings in offset order, as parsed objects or compact tuples. */
  frames: Array<{ offset: number; source: number; line: number; column: number } | [number, number, number, number]>;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** ASCII-code -> base64 digit (0..63), -1 for any non-VLQ character. */
const B64_DECODE = new Int8Array(128).fill(-1);
for (let i = 0; i < B64.length; i++) B64_DECODE[B64.charCodeAt(i)] = i;

/**
 * Decode a Source Map v3 JSON (the wasm dialect the compiler emits) into the
 * flat frame table `translateWasmStack` consumes. The mappings string is one
 * line (the whole module rides generated line 0), each segment four VLQ
 * fields: generated column (module byte offset), source index, source line,
 * source column.
 */
export function parseWasmSourceMap(json: string): WasmStackFrameTable {
  const map = JSON.parse(json) as { sources?: string[]; mappings?: string };
  const sources = map.sources ?? [];
  const frames: WasmStackFrameTable["frames"] = [];
  const s = map.mappings ?? "";
  let genCol = 0;
  let srcIndex = 0;
  let srcLine = 0;
  let srcCol = 0;
  let i = 0;
  const decode = (): number => {
    let result = 0;
    let shift = 0;
    let cont = true;
    while (cont) {
      const code = s.charCodeAt(i++);
      const d = code < 128 ? B64_DECODE[code]! : -1;
      if (d < 0) throw new Error("the source map's mappings carry a non-VLQ character");
      cont = (d & 32) !== 0;
      result += (d & 31) * Math.pow(2, shift);
      shift += 5;
    }
    const negative = (result & 1) === 1;
    result = Math.floor(result / 2);
    return negative ? -result : result;
  };
  while (i < s.length) {
    const ch = s[i];
    if (ch === ";") {
      // Generated line break — the wasm dialect never emits one, but a map
      // from another producer may; the generated column resets per line.
      genCol = 0;
      i++;
      continue;
    }
    if (ch === ",") {
      i++;
      continue;
    }
    genCol += decode();
    srcIndex += decode();
    srcLine += decode();
    srcCol += decode();
    frames.push({ offset: genCol, source: srcIndex, line: srcLine, column: srcCol });
  }
  return { sources, frames };
}

/**
 * The frame rewrite's match: an engine wasm frame's location as
 * `(…wasm-function[N]:0xOFFSET)` — the parenthesized location of
 * `at NAME (wasm://wasm/<hash>:wasm-function[N]:0xOFFSET)`. The offset is
 * module-relative — the coordinate the map's generated columns carry. The
 * whole location replaces (the engine's opaque URL has nothing to say once
 * the `.rho` line is known); a frame whose offset names no mapping keeps
 * the engine's whole spelling.
 */
const WASM_FRAME = /\((?:[^()]*)wasm-function\[\d+\]:0x([0-9a-fA-F]+)\)/g;

/**
 * Rewrite every wasm frame in `stack` that maps through `table` to its
 * original rho location: `at boom (wasm://wasm/…:wasm-function[21]:0x1048)`
 * becomes `at boom (/proj/src/main.rho:12:3)`. A frame whose offset names no
 * mapping — the runtime helpers' bodies carry no source — passes through
 * unchanged, so a stack reads as rho lines wherever the program's own code
 * ran and stays honest where the runtime did the work. The frame's function
 * name keeps the engine's rendering.
 *
 * The mapping picked for an offset is the LAST mapping at or before it — a
 * frame's offset is the instruction that faulted, or the return address just
 * past a call, and both belong to the code the nearest preceding mapping
 * describes. The frames array is sorted (the compiler emits its mappings in
 * byte order), so the search is a binary search. A row may ride as the
 * parsed object OR as the compact `[offset, source, line, column]` tuple the
 * generated glue embeds (the array literal is the glue's whole cost) — both
 * spellings read.
 */
export function translateWasmStack(stack: string, table: WasmStackFrameTable): string {
  const frames = frameListOf(table);
  const locate = (offset: number): { source: string; line: number; column: number } | undefined => {
    let lo = 0;
    let hi = frames.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (frames[mid]!.offset <= offset) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (found < 0) return undefined;
    const frame = frames[found]!;
    const name = table.sources[frame.source];
    if (name === undefined) return undefined;
    return { source: name, line: frame.line + 1, column: frame.column + 1 };
  };
  return stack.replace(WASM_FRAME, (whole, hex: string) => {
    const at = locate(parseInt(hex, 16));
    return at === undefined ? whole : `(${at.source}:${at.line}:${at.column})`;
  });
}

/** The table's mappings as parsed objects, in offset order (both row spellings read). */
function frameListOf(table: WasmStackFrameTable): { offset: number; source: number; line: number; column: number }[] {
  return table.frames.map((row) =>
    Array.isArray(row)
      ? { offset: row[0]!, source: row[1]!, line: row[2]!, column: row[3]! }
      : row,
  );
}

/**
 * The rho location the stack's TOP mapped wasm frame names — the innermost
 * frame that maps through `table` — as one `file:line:col` string, or
 * undefined when no frame maps (a trap in the runtime helpers, a stack the
 * engine spelled without offsets). This is the trap's `at`: the release
 * build's source location, read off the same offset table the stack
 * translation uses, so the structured field and the rendered stack agree
 * frame for frame.
 */
export function topWasmFrameLocation(stack: string, table: WasmStackFrameTable): string | undefined {
  const frames = frameListOf(table);
  const locate = (offset: number): string | undefined => {
    let lo = 0;
    let hi = frames.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (frames[mid]!.offset <= offset) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (found < 0) return undefined;
    const frame = frames[found]!;
    const name = table.sources[frame.source];
    if (name === undefined) return undefined;
    return `${name}:${frame.line + 1}:${frame.column + 1}`;
  };
  for (const match of stack.matchAll(WASM_FRAME)) {
    const at = locate(parseInt(match[1]!, 16));
    if (at !== undefined) return at;
  }
  return undefined;
}
