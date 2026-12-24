/**
 * The standalone library glue's runtime bundle entry: every name the glue
 * generator may import from `@play-rho/runtime`, re-exported so the CLI's
 * build can freeze one browser-Node bundle of them. The `rho build --lib`
 * standalone shape embeds that bundle into each generated `<name>.js`
 * instead of the bare specifier import — the published tarball carries its
 * typed runtime machinery locally, with no undeclared import and no
 * registry dependency. Keep this list in step with the generator's
 * `runtimeNames` rows: a name the generator can emit but this entry does
 * not re-export would ship a glue that fails at its destructuring.
 */

export {
  wasiStreams,
  makeViews,
  makeImportCodec,
  isDetached,
  byteViewBytes,
  checkSpan,
  makeCompositeWalk,
  wasmBridgeFunction,
  bridgeValType,
  RhoError,
  translateWasmStack,
  topWasmFrameLocation,
  RhoExit,
  RhoFeatureUnsupported,
  instantiateModule,
  compileRhoModule,
  checkAbiVersion,
  RhoOOM,
  defaultBinding,
  spawnRhoGlueWorker,
} from "@play-rho/runtime";
