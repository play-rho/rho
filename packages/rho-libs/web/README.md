# @rho-libs/web

The host web surfaces for rho: the 2D canvas drawing surface, the offline
WebAudio graph, the serial port, the recorded MIDI devices, the recorded
WebGL contexts, the video frames-and-encoders surface and the recorded
WebGPU devices — through the `rho_canvas`, `rho_webaudio`, `rho_serial`,
`rho_midi`, `rho_webgl`, `rho_webcodecs` and `rho_webgpu` extern groups.

## Install

In a rho project, add the package by name: `rho add` records the route the
imports spell in the manifest's `[dependencies]` and installs the package
through the project's package manager — the manual fallback is the same
entry beside `npm install @rho-libs/web`:

```sh
rho add @rho-libs/web
```

```toml
[dependencies]
web = { package = "@rho-libs/web", version = "^0.1.0" }
```

`import "web/<module>";` then resolves under `node_modules/@rho-libs/web/` —
npm installs, the compiler never fetches.

## Use

```rho
import "web/canvas";

fn main() {
  let c = canvas.open(4, 2);
  c.setFill(255, 0, 0, 255);
  c.fillRect(1, 0, 2, 2);
  let px = canvas.pixelsBuffer(4, 2);
  let _ = c.getPixels(px, 0, 0, 4, 2);
  println("at 1,0: ${px.get(4)} ${px.get(5)} ${px.get(6)} ${px.get(7)}");
  println("at 0,0: ${px.get(0)} ${px.get(1)} ${px.get(2)} ${px.get(3)}");
}
```

The run prints `at 1,0: 255 0 0 255`, then `at 0,0: 0 0 0 0` — the fill
lands where it was asked for, and the pixels read back into rho's own
buffer. These modules answer on the hosts that bind their extern group: the
browser bindings the playground and the bundler plugins ship, and the
recorded devices the CLI binds for the recorded surfaces.

## Modules

- `web/canvas` — the host's 2D drawing surface: fills, paths, text and the
  pixel readback.
- `web/webaudio` — the host's offline audio graph: wire nodes, render
  offline.
- `web/serial` — the host's serial ports: line settings, request frames,
  signal lines.
- `web/midi` — the host's MIDI devices: the recorded device session.
- `web/webgl` — the host's WebGL contexts: the shader/program/buffer
  pipeline and the pixel readback.
- `web/webcodecs` — video frames in and out, and the sequential
  decode-process-encode pipeline.
- `web/webgpu` — the host's WebGPU devices: buffers, textures, compute
  passes over a recorded WGSL pipeline.

The generated API reference for every module is on the
[package page](https://play-rho.github.io/rho/libs/web/).

## Compatibility

The package's version is the rho toolchain's version: a project pins the
library and the toolchain
([`@play-rho/cli`](https://www.npmjs.com/package/@play-rho/cli)) to the same
release. Unlike the pure libraries, these modules are host-bound by
design — a module compiles on any engine and runs where its extern group is
bound.

## License

MIT — see [LICENSE](./LICENSE).
