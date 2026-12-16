/**
 * The playground's media view: a run whose captured stdout begins with a
 * recognized media format renders as media, not as text. Detection keys on
 * the OUTPUT FORMAT alone — a PPM (P6) or PGM (P5) header becomes a canvas
 * picture, a RIFF/WAVE header becomes an audio player — never on a
 * particular example or program. Anything else (or anything malformed after
 * the magic) keeps the plain text view, silently: a broken header is not
 * worth an error line.
 *
 * THE BYTE RULE. rho stdout reaches this page as the `printed` string of an
 * `ExecutionResult`: the run host's `fd_write` shim decodes the module's
 * bytes as UTF-8 (streamed, so no character is split), which means the
 * string carries the program's CHARACTERS, not its raw bytes. ASCII survives
 * byte for byte — the media headers are ASCII, so detection is exact. For
 * the raster/sample payload a rho program writes binary the one way the
 * language offers: `value as byte as char`, one Latin-1-range character per
 * byte, which the UTF-8 round trip hands back as the same code point
 * (U+0000..U+00FF). The reconstruction here is therefore `byteAt(i) =
 * printed.charCodeAt(i) & 0xFF`: exact for every character the language can
 * emit as a byte, and a bounded projection (never a crash) for anything
 * stranger a program might print. There is no separate worker message: the
 * string already carries the whole stream, so the structured `MediaOutput`
 * below is built on the page from `result.printed` — duplicating it as a
 * byte array across the worker boundary would double the transfer for no
 * information.
 *
 * Rendering is dependency-free: a canvas `ImageData` built from the parsed
 * samples, and a Blob URL handed to a native `<audio controls>` element for
 * playback (play/pause included in the element).
 */

import { tf } from "./i18n.js";

/** The byte at offset `i` of the captured stdout (see the byte rule above). */
function byteAt(printed: string, i: number): number {
  return printed.charCodeAt(i) & 0xff;
}

/** One detected media payload: either a picture's RGBA pixels or WAV bytes. */
export type MediaOutput = ImageOutput | AudioOutput;

export interface ImageOutput {
  kind: "image";
  /** PPM (P6, color) or PGM (P5, gray) — the caption names what was parsed. */
  format: "PPM" | "PGM";
  width: number;
  height: number;
  /** RGBA, four bytes per pixel, `width * height` pixels. */
  rgba: Uint8Array;
  /** When the picture exceeds the pixel cap: the integer subsample step. */
  step: number;
  /** Offset just past the raster: stdout after it is trailing printed text. */
  end: number;
}

export interface AudioOutput {
  kind: "audio";
  /** The whole stdout as bytes — a complete WAV file the player can load. */
  bytes: Uint8Array;
  /** The fmt chunk's fields, parsed for the caption. */
  rate: number;
  channels: number;
  bits: number;
  /** Offset just past the data chunk's end: stdout after it is trailing text. */
  end: number;
}

/**
 * A picture beyond this many pixels is subsampled for the preview: the
 * full-resolution ImageData is never built, so a huge header cannot blow up
 * the tab. 16 megapixels covers anything a playground program prints at full
 * detail; beyond that the preview shows every `step`-th pixel and says so.
 */
const MAX_MEDIA_PIXELS = 16_777_216;

/** A WAV beyond this size keeps the text view: the Blob would outweigh the value. */
const MAX_AUDIO_BYTES = 64 * 1024 * 1024;

/** PPM/PGM whitespace: space, TAB, CR, LF, VT, FF. */
function isWs(code: number): boolean {
  return code === 0x20 || (code >= 0x09 && code <= 0x0d);
}

/**
 * The next unsigned decimal token in the header, skipping whitespace and
 * `#`-to-end-of-line comments (both the spec allows between tokens). Returns
 * the (value, offset past the token), or undefined when the token is not a
 * number or the header runs out — any refusal falls back to the text view.
 */
function headerToken(printed: string, from: number, limit: number): [number, number] | undefined {
  let at = from;
  for (;;) {
    if (at >= limit) return undefined;
    const c = byteAt(printed, at);
    if (c === 0x23) {
      while (at < limit && byteAt(printed, at) !== 0x0a) at += 1;
      continue;
    }
    if (isWs(c)) {
      at += 1;
      continue;
    }
    break;
  }
  if (byteAt(printed, at) < 0x30 || byteAt(printed, at) > 0x39) return undefined;
  let value = 0;
  while (at < limit) {
    const c = byteAt(printed, at);
    if (c < 0x30 || c > 0x39) break;
    value = value * 10 + (c - 0x30);
    if (value > 1_000_000_000) return undefined;
    at += 1;
  }
  return [value, at];
}

/**
 * Parse a PPM (P6) or PGM (P5) header off the front of `printed` and build
 * the RGBA preview. Per the spec: the magic, then width, height and maxval
 * as decimal tokens with whitespace and comments between them, then exactly
 * one whitespace byte, then `width * height` samples — one per pixel for
 * PGM, three for PPM — 1 byte each when maxval < 256 and 2 big-endian bytes
 * each otherwise, scaled to 0..255. Trailing data after the raster is not
 * part of the picture (a program may print a summary line after it); a
 * raster SHORTER than the header promises is malformed and refused. A
 * picture larger than the pixel cap is subsampled by an integer step at
 * parse time — the full-resolution buffer never exists.
 */
function detectImage(printed: string): ImageOutput | undefined {
  const magic = printed.startsWith("P6") ? "PPM" : printed.startsWith("P5") ? "PGM" : undefined;
  if (magic === undefined) return undefined;
  if (printed.length < 3 || !isWs(printed.charCodeAt(2))) return undefined;
  const width = headerToken(printed, 2, printed.length);
  if (width === undefined || width[0] < 1) return undefined;
  const height = headerToken(printed, width[1], printed.length);
  if (height === undefined || height[0] < 1) return undefined;
  const maxval = headerToken(printed, height[1], printed.length);
  if (maxval === undefined || maxval[0] < 1 || maxval[0] > 65535) return undefined;
  // Exactly one whitespace byte separates the maxval from the raster.
  const start = maxval[1];
  if (start >= printed.length || !isWs(printed.charCodeAt(start))) return undefined;
  const channels = magic === "PPM" ? 3 : 1;
  const wide = maxval[0] > 255;
  const need64 = width[0] * height[0] * channels * (wide ? 2 : 1);
  if (need64 > Number.MAX_SAFE_INTEGER) return undefined;
  const need = need64 as number;
  if (printed.length - (start + 1) < need) return undefined;
  const end = start + 1 + need;

  // The preview: subsample by an integer step when the full picture would
  // outgrow the pixel cap, so the RGBA buffer stays bounded whatever the
  // header promises.
  const pixels = width[0] * height[0];
  const step = pixels > MAX_MEDIA_PIXELS ? Math.ceil(Math.sqrt(pixels / MAX_MEDIA_PIXELS)) : 1;
  const outWidth = Math.ceil(width[0] / step);
  const outHeight = Math.ceil(height[0] / step);
  const scale = 255 / maxval[0];
  const rgba = new Uint8Array(outWidth * outHeight * 4);
  let out = 0;
  for (let y = 0; y < outHeight; y += 1) {
    for (let x = 0; x < outWidth; x += 1) {
      const base = start + 1 + ((y * step) * width[0] + x * step) * channels * (wide ? 2 : 1);
      for (let channel = 0; channel < channels; channel += 1) {
        const at = base + channel * (wide ? 2 : 1);
        const sample = wide
          ? (byteAt(printed, at) << 8) | byteAt(printed, at + 1)
          : byteAt(printed, at);
        rgba[out] = Math.round(sample * scale);
        out += 1;
      }
      rgba[out] = 255;
      out += 1;
    }
  }
  return { kind: "image", format: magic, width: width[0], height: height[0], rgba, step, end };
}

/**
 * Parse a WAV header off the front of `printed`: "RIFF" at 0, "WAVE" at 8,
 * then the chunk walk — a valid `fmt ` chunk (PCM, IEEE float or extensible;
 * positive rate and channel count; a sample width a player knows) and a
 * `data` chunk that fits in the buffer. The bytes are handed to the player
 * as they are: a WAV stdout is already a complete file. Malformed after the
 * magic, an exotic encoding, or more bytes than the cap answers undefined —
 * the text view, silently.
 */
function detectAudio(printed: string): AudioOutput | undefined {
  if (printed.length < 12) return undefined;
  if (
    byteAt(printed, 0) !== 0x52 ||
    byteAt(printed, 1) !== 0x49 ||
    byteAt(printed, 2) !== 0x46 ||
    byteAt(printed, 3) !== 0x46 ||
    byteAt(printed, 8) !== 0x57 ||
    byteAt(printed, 9) !== 0x41 ||
    byteAt(printed, 10) !== 0x56 ||
    byteAt(printed, 11) !== 0x45
  ) {
    return undefined;
  }
  if (printed.length > MAX_AUDIO_BYTES) return undefined;
  const u16 = (at: number): number => byteAt(printed, at) | (byteAt(printed, at + 1) << 8);
  const u32 = (at: number): number =>
    (byteAt(printed, at) |
      (byteAt(printed, at + 1) << 8) |
      (byteAt(printed, at + 2) << 16) |
      (byteAt(printed, at + 3) << 24)) >>>
    0;
  let fmt: { rate: number; channels: number; bits: number } | undefined;
  let end = -1;
  let at = 12;
  while (at + 8 <= printed.length) {
    const id = printed.slice(at, at + 4);
    const size = u32(at + 4);
    const body = at + 8;
    // A chunk's size may be word-aligned up in the wild; a size that runs
    // past the buffer ends the walk either way.
    if (body + size > printed.length) break;
    if (id === "fmt " && size >= 16) {
      const format = u16(body);
      const channels = u16(body + 2);
      const rate = u32(body + 4);
      const bits = u16(body + 14);
      // PCM, IEEE float or extensible, at a sample width a player knows —
      // anything else (ADPCM and friends) keeps the text view.
      if (
        (format === 1 || format === 3 || format === 0xfffe) &&
        channels >= 1 &&
        rate >= 1 &&
        (bits === 8 || bits === 16 || bits === 24 || bits === 32)
      ) {
        fmt = { rate, channels, bits };
      }
    } else if (id === "data") {
      end = body + size;
    }
    at = body + size + (size % 2);
    if (fmt !== undefined && end >= 0) break;
  }
  if (fmt === undefined || end < 0) return undefined;
  const bytes = new Uint8Array(printed.length);
  for (let i = 0; i < printed.length; i += 1) bytes[i] = byteAt(printed, i);
  return { kind: "audio", bytes, rate: fmt.rate, channels: fmt.channels, bits: fmt.bits, end };
}

/** Detect a media payload at the very start of a run's captured stdout. */
export function detectMedia(printed: string): MediaOutput | undefined {
  return detectImage(printed) ?? detectAudio(printed);
}

/**
 * The Blob URL of the current audio view, so a re-render (a new run, a
 * language switch) can revoke the previous one instead of leaking it.
 */
let audioUrl: string | undefined;

/** Drop the current media view's resources, if any. Call before re-rendering. */
export function resetMediaView(): void {
  if (audioUrl !== undefined) {
    URL.revokeObjectURL(audioUrl);
    audioUrl = undefined;
  }
}

/**
 * Build the media view's `figure` for a detected payload: a canvas carrying
 * the picture's pixels (built here, off the caller's thread assumptions —
 * the playground runs this on the page thread after the worker answered), or
 * a native audio element loading the WAV bytes through a Blob URL. The
 * caption names the format and its dimensions; stdout past the payload joins
 * the figure as ordinary printed text (see `trailingText`).
 */
export function renderMedia(media: MediaOutput): HTMLElement {
  const figure = document.createElement("figure");
  figure.className = "pg-media";
  figure.setAttribute("data-kind", media.kind);
  if (media.kind === "image") {
    const canvas = document.createElement("canvas");
    canvas.className = "pg-media-canvas";
    canvas.width = Math.ceil(media.width / media.step);
    canvas.height = Math.ceil(media.height / media.step);
    const context = canvas.getContext("2d");
    // A canvas context is only missing on ancient engines or when the page
    // has exhausted its canvas budget; either way the text view would have
    // been no better, and the figure simply carries the caption.
    if (context !== null) {
      // The element copy re-wraps the RGBA as an ArrayBuffer-backed view —
      // the shape ImageData accepts (see the host's own widening note).
      context.putImageData(
        new ImageData(new Uint8ClampedArray(media.rgba), canvas.width, canvas.height),
        0,
        0,
      );
    }
    figure.append(canvas);
    const note = document.createElement("figcaption");
    note.className = "pg-media-note";
    note.textContent = tf("pg.media.image", {
      format: media.format,
      width: media.width,
      height: media.height,
      scaled: media.step > 1 ? tf("pg.media.scaled", { step: media.step }) : "",
    });
    figure.append(note);
  } else {
    const audio = document.createElement("audio");
    audio.className = "pg-media-audio";
    audio.controls = true;
    // The re-wrap is the Blob part's shape (an ArrayBuffer-backed view), the
    // same one-cast reason core.ts's instantiate call carries.
    audioUrl = URL.createObjectURL(new Blob([new Uint8Array(media.bytes)], { type: "audio/wav" }));
    audio.src = audioUrl;
    audio.preload = "metadata";
    figure.append(audio);
    const note = document.createElement("figcaption");
    note.className = "pg-media-note";
    note.textContent = tf("pg.media.audio", {
      rate: media.rate,
      channels: media.channels,
      bits: media.bits,
    });
    figure.append(note);
  }
  return figure;
}

/**
 * The stdout past a detected payload, as ordinary printed text — the summary
 * line a program may write after its picture. Empty when nothing followed.
 */
export function trailingText(printed: string, end: number): string {
  return printed.length > end ? printed.slice(end) : "";
}
