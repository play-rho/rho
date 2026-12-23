/**
 * The real-hardware half of the `rho_webcodecs` group: the real encoder and
 * the real decoder of the platform's WebCodecs API, wired behind the same
 * group. The binding's encoder surface replays RECORDED chunk transcripts —
 * its recorded farm's fixtures were captured from a real codec session.
 * This file records the transcript FROM THE LIVE PLATFORM instead: a
 * canonical frame is painted deterministically, a real `VideoEncoder`
 * encodes a key/delta mini-GOP, and the session's chunks and decoder
 * configuration become the transcript `rhoWebcodecsGroupFor` replays. The
 * real `VideoDecoder` then decodes the chunks back, and the decoded planes
 * cross into a rho module through the exported boundary — the stated-layout
 * frame laws, the `copyTo` plane law and the pool's strict ownership run
 * over the real decoder's bytes, and every answer must meet the replay
 * engine's byte for byte (the chunk byte counts and key flags are the
 * recording's own; the pool laws are engine-independent).
 *
 * THE SYNC SHAPE. The group's encoder externs are synchronous; the
 * platform's codec work is asynchronous. The split is the pump law's: ALL
 * the async work (the recording encode, the decode) runs BEFORE the module
 * instantiates — the page records its session, then binds the group over
 * the finished transcript. Inside the rho calls nothing awaits: an encode
 * consumes the next recorded chunk, a flush freezes the run, exactly the
 * replay engine's law — with the recording's bytes the live encoder's
 * output instead of a fixture file's.
 *
 * THE CANONICAL FRAME is deterministic (byte k of the packed RGBA plane
 * carries k % 251), so the recorded session is reproducible per platform
 * build: the same input to the same codec answers the same chunk bytes, and
 * the decoded planes are the decoder's own deterministic answer for them.
 * The pins on the decoded bytes are laid down IN the same session (the
 * decoder's answer is the oracle the binding's copies must meet), never
 * baked across platforms — a codec's exact bytes are its own opinion, the
 * recorded fixtures' law too.
 *
 * Zero Node-only dependencies — the embedder runs in the browser.
 */

import type { EncoderTranscript } from "@play-rho/compiler";

/** The canonical frame's paint law: byte k of the packed plane carries k % 251. */
export function canonicalFrameBytes(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(width * height * 4);
  for (let k = 0; k < bytes.length; k++) {
    bytes[k] = k % 251;
  }
  return bytes;
}

/** One recorded real-codec session: the transcript the group replays, and how to decode it back. */
export interface RealEncoderSession {
  /** The chunk transcript behind the same `rho_webcodecs` group (the real encoder's output). */
  readonly transcript: EncoderTranscript;
  /** The decoder configuration the encoder reported (the chunks' container and codec record). */
  readonly decoderConfig: VideoDecoderConfig;
  /** The canonical source frame's exact bytes (w*h*4 RGBA, the paint law above). */
  readonly sourceBytes: Uint8Array;
}

/** One decoded frame's planes, as the real decoder answered them. */
export interface RealDecodedFrame {
  readonly width: number;
  readonly height: number;
  /** The pixel format the decoder answered (Chrome's H.264 answers I420). */
  readonly format: string;
  /** The planes, packed (stride = row bytes): plane 0 luma, then the chroma pair for I420. */
  readonly planes: Uint8Array[];
}

/**
 * Record a real encode session: the canonical frame painted twice (key,
 * delta), encoded through the platform's `VideoEncoder` at the named
 * codec. The session's chunks ride back as the transcript, the first
 * output's decoder configuration rides beside them.
 */
export async function recordRealEncoderSession(options: {
  name: string;
  codec: string;
  width: number;
  height: number;
}): Promise<RealEncoderSession> {
  const { name, codec, width, height } = options;
  const chunks: { bytes: Uint8Array; key: boolean; timestampUs: bigint }[] = [];
  let decoderConfig: VideoDecoderConfig | undefined;
  let encodeError: string | undefined;
  const encoder = new VideoEncoder({
    output: (chunk, metadata) => {
      const bytes = new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      chunks.push({ bytes, key: chunk.type === "key", timestampUs: BigInt(chunk.timestamp) });
      if (decoderConfig === undefined && metadata?.decoderConfig !== undefined) {
        decoderConfig = metadata.decoderConfig;
      }
    },
    error: (error) => {
      encodeError ??= String(error);
    },
  });
  encoder.configure({ codec, width, height, bitrate: 1_000_000, latencyMode: "quality" });

  const paint = (keyFrame: boolean): VideoFrame => {
    const frame = new VideoFrame(canonicalFrameBytes(width, height), {
      format: "RGBA",
      timestamp: keyFrame ? 0 : 33_333,
      codedWidth: width,
      codedHeight: height,
    });
    return frame;
  };
  const key = paint(true);
  encoder.encode(key, { keyFrame: true });
  key.close();
  const delta = paint(false);
  encoder.encode(delta, { keyFrame: false });
  delta.close();
  await encoder.flush();
  encoder.close();
  if (encodeError !== undefined) throw new Error(`the real encoder refused the session: ${encodeError}`);
  if (decoderConfig === undefined) throw new Error("the real encoder reported no decoder configuration");
  if (chunks.length === 0) throw new Error("the real encoder answered no chunks");

  return {
    transcript: {
      name,
      codec,
      width,
      height,
      chunks: chunks.map((chunk) => ({ bytes: chunk.bytes, key: chunk.key, timestampUs: chunk.timestampUs })),
    },
    decoderConfig,
    sourceBytes: canonicalFrameBytes(width, height),
  };
}

/**
 * Decode a real session's chunks through the platform's `VideoDecoder` and
 * answer the decoded frames' packed planes — the decoder's own bytes, the
 * oracle every rho-side copy of them must meet. The copy rides the
 * whole-frame form of `copyTo` with an I420 conversion (the one form every
 * shipping browser carries; the plane-index form of the spec is not in
 * Chrome yet): the answer is the frame's tightly packed I420 bytes, sliced
 * into the three planes — luma, then the chroma pair.
 */
export async function decodeRealChunks(
  chunks: readonly { bytes: Uint8Array; key: boolean }[],
  config: VideoDecoderConfig,
): Promise<RealDecodedFrame[]> {
  const frames: VideoFrame[] = [];
  let decodeError: string | undefined;
  const decoder = new VideoDecoder({
    output: (frame) => frames.push(frame),
    error: (error) => {
      decodeError ??= String(error);
    },
  });
  decoder.configure(config);
  for (const chunk of chunks) {
    // The chunks ride exactly as the encoder produced them — the container
    // the decoder configuration describes, the key flag the chunk's own.
    decoder.decode(
      new EncodedVideoChunk({
        type: chunk.key ? "key" : "delta",
        timestamp: 0,
        data: chunk.bytes,
      }),
    );
  }
  await decoder.flush();
  decoder.close();
  if (decodeError !== undefined) throw new Error(`the real decoder refused the chunks: ${decodeError}`);
  if (frames.length === 0) throw new Error("the real decoder answered no frames");

  const out: RealDecodedFrame[] = [];
  for (const frame of frames) {
    const width = frame.displayWidth;
    const height = frame.displayHeight;
    const chromaWidth = Math.ceil(width / 2);
    const chromaHeight = Math.ceil(height / 2);
    const lumaBytes = width * height;
    const chromaBytes = chromaWidth * chromaHeight;
    const packed = new Uint8Array(lumaBytes + 2 * chromaBytes);
    // The frame's own format copy: Chrome refuses an explicit non-RGB
    // format here, and the decoded frame is already I420 — the copy lands
    // tightly packed in the frame's own layout.
    await frame.copyTo(packed);
    const decoded: RealDecodedFrame = {
      width,
      height,
      format: "I420",
      planes: [
        packed.subarray(0, lumaBytes),
        packed.subarray(lumaBytes, lumaBytes + chromaBytes),
        packed.subarray(lumaBytes + chromaBytes),
      ],
    };
    frame.close();
    out.push(decoded);
  }
  return out;
}
