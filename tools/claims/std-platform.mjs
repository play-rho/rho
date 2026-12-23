// The platform libraries' (item 107) driver laws through the real
// pipeline: each probe drives one of the exit-code std/tests suites the
// lane added — the color spaces, the Lanczos-3/area resamplers, the tone
// tools and the Porter-Duff family, the RBJ/FFT/STFT dsp additions, the
// audio effects, the streaming block interface, and the CPU side of the
// GPU pipeline (half storage, frustum, mesh). Each suite judges its own
// laws by its exit code (0 only when every check passed) and ends at
// zero live objects; the expected stdout is empty because a suite prints
// only its failures.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

export const stdPlatform = [
  ["libs/color-spaces-driver", "PROJECT color_space", "", 0],
  ["libs/resample-lanczos-area-driver", "PROJECT image_resample", "", 0],
  ["libs/tone-porterduff-canvas-driver", "PROJECT image_tone", "", 0],
  ["libs/dsp-rbj-fftconv-stft-driver", "PROJECT dsp_filters", "", 0],
  ["libs/audio-fx-driver", "PROJECT audio_fx", "", 0],
  ["libs/audio-blocks-driver", "PROJECT audio_blocks", "", 0],
  ["libs/gfx-cpu-half-frustum-mesh-driver", "PROJECT gfx_cpu", "", 0],
];
