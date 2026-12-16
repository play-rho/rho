/**
 * The stdin strip's file transport: how a visitor's own image or audio file
 * reaches a rho program. The bytes cannot ride stdin raw — rho 0.1's stdin
 * is a text law (`readLine()` strips a CRLF pair's `\r`, cannot tell an
 * empty line from end of input, and a lone high byte is malformed UTF-8 to
 * the string walk) — so the page encodes the file as base64: plain ASCII,
 * immune to every one of those hazards, wrapped at 76 columns per line. A
 * line the runtime's 1 KiB stdin queue serves whole means a program decodes
 * line by line and appends; no spill-and-concat cascade ever builds a giant
 * string. Byte-exact end to end, with no compiler change: examples 50 and
 * 51 are ordinary programs reading ordinary lines through std/base64.
 *
 * This module is deliberately import-free (no DOM, no i18n), so the site's
 * Node tests can exercise the exact transport the page ships.
 */

/** A file the stdin strip refuses: over this many bytes stays unloaded.
 * Practical, not principled: a 2 MiB picture's gray pipeline runs well
 * inside the page's 5-second run limit. */
export const STDIN_FILE_MAX_BYTES = 2 * 1024 * 1024;

/** The base64 column count the wrapped stdin rides at (MIME's width). */
const STDIN_FILE_WRAP = 76;

/**
 * The binary chunk each `btoa` call encodes. A multiple of 3, and that is
 * load-bearing: an unpadded chunk boundary is what lets the per-chunk
 * base64 strings concatenate into exactly the whole file's base64 (a
 * partial final group would otherwise carry `=` padding mid-stream), and
 * 24 KiB keeps the built argument comfortably under every engine's limits.
 */
const BTOA_CHUNK = 3 * 8192;

/** One media family the sniff names, or "" when the magic says nothing. */
export type MediaFileKind = "png" | "ppm" | "wav" | "";

/**
 * The family the file's opening bytes look like — PNG signature, P6
 * header or RIFF/WAVE. A display hint only: no refusal is based on it,
 * and an unrecognized file still loads (the rho program alone decides
 * what the bytes are).
 */
export function sniffMediaKind(bytes: Uint8Array): MediaFileKind {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png";
  }
  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x36) return "ppm";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  ) {
    return "wav";
  }
  return "";
}

/**
 * The base64 stdin transport for a file's bytes: MIME-standard base64,
 * wrapped at 76 columns and joined with newlines. Empty bytes give an
 * empty transport (nothing for the program to read).
 */
export function base64Transport(bytes: Uint8Array): string {
  let flat = "";
  for (let at = 0; at < bytes.length; at += BTOA_CHUNK) {
    const slice = bytes.subarray(at, Math.min(at + BTOA_CHUNK, bytes.length));
    let bin = "";
    // `apply` chunks of 8 KiB: far under every engine's argument limit.
    for (let i = 0; i < slice.length; i += 8192) {
      const piece = slice.subarray(i, Math.min(i + 8192, slice.length));
      bin += String.fromCharCode.apply(null, Array.from(piece));
    }
    flat += btoa(bin);
  }
  const lines: string[] = [];
  for (let at = 0; at < flat.length; at += STDIN_FILE_WRAP) {
    lines.push(flat.slice(at, at + STDIN_FILE_WRAP));
  }
  return lines.join("\n");
}
