# @rho-libs/audio

The audio and video kit for rho: the DSP primitives (FFT, filters,
windows), the WAV reader/writer, the y4m video frames and the streaming
block interface.

## Install

In a rho project, add the package by name: `rho add` records the route the
imports spell in the manifest's `[dependencies]` and installs the package
through the project's package manager — the manual fallback is the same
entry beside `npm install @rho-libs/audio`:

```sh
rho add @rho-libs/audio
```

```toml
[dependencies]
audio = { package = "@rho-libs/audio", version = "^0.1.0" }
```

`import "audio/<module>";` then resolves under `node_modules/@rho-libs/audio/`
— npm installs, the compiler never fetches.

## Use

```rho
import "audio/dsp";

fn main() -> Result[i32, string] {
  let re: Array[f64] = [0.0, 1.0, 0.0, -1.0];
  let im: Array[f64] = [0.0, 0.0, 0.0, 0.0];
  dsp.fft(re, im).mapErr(fn(e) => e.msg)?;
  let mag = dsp.magnitude(re, im).mapErr(fn(e) => e.msg)?;
  println("${mag[1]} ${mag[2]}");
  dsp.ifft(re, im).mapErr(fn(e) => e.msg)?;
  println("${re[0]} ${re[1]} ${re[2]} ${re[3]}");
  Ok(0)
}
```

The run prints `2.0 0.0`, then `0.0 1.0 0.0 -1.0` — a real one-cycle sine
carries its magnitude in bin 1, and the inverse transform hands the samples
back bit-exact.

## Modules

- `audio/dsp` — the analysis and processing primitives over `Array[f64]`:
  the FFT (routed through `@rho-libs/ndarray`'s mixed-radix unit — the one
  FFT in the tree), the filters, the windows.
- `audio/audio` — mixing, gain, metering, resampling, structure and tone
  generation.
- `audio/wav` — the WAV container, read and written.
- `audio/video` — the y4m raw-video container, read and written.
- `audio/blocks` — the streaming block interface: fixed-size processing
  blocks.

The generated API reference for every module is on the
[package page](https://play-rho.github.io/rho/libs/audio/).

## Compatibility

The package's version is the rho toolchain's version: a project pins the
library and the toolchain
([`@play-rho/cli`](https://www.npmjs.com/package/@play-rho/cli)) to the same
release. The sources compile to standard WebAssembly and run on any engine —
Node and the browsers included; the hot paths ride the shared
[`@rho-libs/kernels`](https://www.npmjs.com/package/@rho-libs/kernels)
cores, which npm installs beside this package.

## License

MIT — see [LICENSE](./LICENSE).
