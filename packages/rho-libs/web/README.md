# @rho-libs/web

The host web surfaces: the 2D canvas drawing surface, the offline WebAudio graph, the serial port, the recorded MIDI devices, the recorded WebGL contexts, the video frames-and-encoders surface and the recorded WebGPU devices, through the rho_canvas, rho_webaudio, rho_serial, rho_midi, rho_webgl, rho_webcodecs and rho_webgpu extern groups.

The package ships rho sources at its root: a project depending on it
with

```toml
[dependencies]
web = { package = "@rho-libs/web", version = "^0.1.0" }
```

resolves import "web/<module>"; under node_modules/@rho-libs/web/
(npm installs; the compiler never fetches). Every module imports the
toolchain std through the builtin std dependency (import "std/text";),
and the package's version is the toolchain's one version
(spec/versions.md).
