# @rho-libs/audio

The audio and video kit: the DSP primitives (FFT, filters, windows), the host audio graph surface, the WAV reader/writer and the y4m video frames.

The package ships rho sources at its root: a project depending on it
with

```toml
[dependencies]
audio = { package = "@rho-libs/audio", version = "^0.1.0" }
```

resolves import "audio/<module>"; under node_modules/@rho-libs/audio/
(npm installs; the compiler never fetches). Every module imports the
toolchain std through the builtin std dependency (import "std/text";),
and the package's version is the toolchain's one version
(spec/versions.md).
