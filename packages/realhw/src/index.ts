/**
 * The real-hardware embedders behind rho's host replay groups, for embedders
 * that bind a group over the platform's hardware from TypeScript. Each
 * export implements the interface the compiler's recorded replay engine
 * implements (`WebglContext`, `SerialDevice`, `WebgpuDevice`) or records
 * the transcript a group replays from the live platform — so a binding's
 * replay contract runs unchanged against real hardware. The browser test
 * legs live in `test/browser.test.mjs` (the repo's headless-Chrome
 * harness; they skip cleanly without a browser), and the drivers' replay
 * oracles pin in Node (`test/driver.test.mjs`, the fast leg).
 */

export { RealWebglContext, realWebglContextMaker, type WebglShape } from "./webgl.js";
export {
  WebSerialDevice,
  webSerialDeviceMaker,
  usbSerialPorts,
  type UsbPortIdentity,
} from "./webserial.js";
export {
  recordRealEncoderSession,
  decodeRealChunks,
  canonicalFrameBytes,
  type RealEncoderSession,
  type RealDecodedFrame,
} from "./webcodecs.js";
export {
  RealGpuHost,
  RealGpuSession,
  WebgpuBridge,
  serveWebgpuOp,
  createWebgpuProxyDevice,
  proxyDeviceFacts,
  WEBGPU_OPS,
} from "./webgpu.js";
