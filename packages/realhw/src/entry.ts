/**
 * The test page's entry: everything the real-hardware legs drive, bundled
 * (esbuild, IIFE) into `dist/page.js` and parked on `window.rhoReal` by the
 * harness's loader page. The compiler's group builders and the embedders
 * ride together, so a leg instantiates a rho module in the page with the
 * REAL backend behind the group — the same instantiate/attach/main protocol
 * the Node legs run. The audio seam's pair rides too (`rhoWebAudioGroupFor`
 * with the offline engine, and the shipped AudioWorkletProcessor source the
 * browser half loads): the platform scenarios' audio leg renders through
 * both halves of the seam on this page.
 */

import {
  instantiateRho,
  rhoWebglGroupFor,
  rhoSerialGroupFor,
  rhoWebcodecsGroupFor,
  rhoWebgpuGroupFor,
  replayContextMaker,
  replayDeviceMaker,
  replayEncoderMaker,
  replayDeviceMakerForWebgpu,
  parseSerialTranscript,
  offlineAudioMaker,
  rhoWebAudioGroupFor,
  webaudioWorkletProcessorSource,
} from "@play-rho/compiler";
import { realWebglContextMaker, RealWebglContext } from "./webgl.js";
import { webSerialDeviceMaker, usbSerialPorts, WebSerialDevice } from "./webserial.js";
import {
  recordRealEncoderSession,
  decodeRealChunks,
  canonicalFrameBytes,
  type RealEncoderSession,
  type RealDecodedFrame,
} from "./webcodecs.js";
import { RealGpuHost, WebgpuBridge, serveWebgpuOp, proxyDeviceFacts, WEBGPU_OPS } from "./webgpu.js";

const rhoReal = {
  instantiateRho,
  rhoWebglGroupFor,
  rhoSerialGroupFor,
  rhoWebcodecsGroupFor,
  rhoWebgpuGroupFor,
  rhoWebAudioGroupFor,
  offlineAudioMaker,
  webaudioWorkletProcessorSource,
  replayContextMaker,
  replayDeviceMaker,
  replayEncoderMaker,
  replayDeviceMakerForWebgpu,
  parseSerialTranscript,
  realWebglContextMaker,
  RealWebglContext,
  webSerialDeviceMaker,
  usbSerialPorts,
  WebSerialDevice,
  recordRealEncoderSession,
  decodeRealChunks,
  canonicalFrameBytes,
  RealGpuHost,
  WebgpuBridge,
  serveWebgpuOp,
  proxyDeviceFacts,
  WEBGPU_OPS,
};

export type RhoReal = typeof rhoReal;

// The loader page parks the bundle before the legs run; the legs read
// window.rhoReal and never the module namespace (an IIFE has none).
(
  window as unknown as { rhoReal: typeof rhoReal }
).rhoReal = rhoReal;
