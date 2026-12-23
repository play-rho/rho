# canvas-host — the canvas binding against recorded data

`demo/interop/canvas-host` is the host-binding demo: a rho project whose
exports draw and filter through the `rho_canvas` host group std/canvas
wraps, loaded by a TypeScript host that pins the whole scenario against
**recorded data** — no browser, no GPU, no live canvas anywhere. It is
the recorded-data CI leg of the `rho_canvas` host binding, and the runnable
story of how an embedder provides host functions to a rho module.

## The scenario

`src/main.rho` is the entry; its `pub fn`s are the wasm exports:

- `render(w, h)` draws the demo scene **through the host canvas** — the
  background fill, the panel, the accent, and a four-pixel gradient strip
  the module builds in its own `Bytes` and hands the host through
  `putPixels` (the ImageData-in path) — then reads the surface back with
  `getPixels` and answers the pixels as the module's own buffer.
- `roundTrip(src, w, h)` proves the ImageData identity: `putPixels(src)`
  then `getPixels` answers the exact bytes, the round-trip law every
  canvas host keeps.
- `filter(src, w, h)` runs the pure-rho 3x3 box blur (`src/filter.rho`:
  edge-clamped samples, truncated averages, straight RGBA) over a
  host-supplied buffer and answers the blurred pixels.

The manifest marks every pixel result as a **zero-copy view**
(`[web.views]`, `result = true`): the host reads the answer where it lies
in module memory and frees each object with `release(view)`. Parameters
keep the boundary's copy mode — they are inputs; a host buffer enters as
a module-owned copy the call may read, which is why the filter's pixels
ride its result out.

`main` runs the same story as a report under the CLI's built-in canvas:

```sh
rho run .            # scene bytes: 768 / blurred bytes: 768 / roundtrip: true
```

## The installed story

```sh
rho build -o build/app.wasm --web --dts   # node build.mjs on a checkout
node record.mjs                           # the recording matches the oracles
node host.ts                              # the recorded laws, pinned live
tsc -p .                                  # the host typechecks against the glue's declarations
```

with `rho` the workspace-built CLI — `pnpm build` at the repository root
writes `packages/cli/dist/cli.js`; run the commands through
`node packages/cli/dist/cli.js build …`, or put that file on your `PATH`
as `rho` (`@play-rho/cli`, the package's npm name, is not published yet).

`node host.ts` runs the TypeScript host directly (Node strips the types;
`tsc -p .` is the type check, reading `build/app.d.ts` — the module's
real surface, generated from the binary's `rho_abi` section). Every line
it prints ends in `exact`; a mismatch exits nonzero.

## The recorded data

`recorded/scene.json` carries the width, the height, the rendered scene's
768 bytes and the expected blur's 768 bytes. `record.mjs` is its
generator and its guard: the render oracle redraws the paint list on the
toolchain's own software canvas (the same deterministic surface
`rho run` binds), the filter oracle is the blur law in JS, and a bare
`node record.mjs` regenerates both and refuses (exit 1) when the
committed file has drifted — re-record with `--write` only after a
deliberate law change.

The paints are deliberately host-exact: every fill is opaque (a replace)
and the one non-fill write is a `put` (the ImageData law — no composite),
the two cases every canvas answers bit-for-bit. That is what lets one
recording pin the module on the software canvas, on this demo's own
host surface, and on a real `OffscreenCanvas` alike. Non-opaque blends
and stroked edges are where hosts keep their own opinions — the unit's
docs say exactly that, and the demo stays off those edges.

## The lifetime laws, pinned from both sides

- **The borrowed window** — the host functions receive a `Bytes`
  parameter as a live `Uint8Array` view over module memory (the glue
  wraps each extern per the ABI), read or written during the call only;
  `host.ts` touches its views inside the calls and retains nothing.
- **The view lifetime** — a `[web.views]` result is not copied and not
  freed: `release(view)` is the law, and `liveObjects()` shows the leak.
  The host pins both halves — release brings the counter to 0; the same
  render left unreleased reads exactly 1 until it too is released.
- **The refused calls answer, never trap** — a filter over a short
  source answers the empty `Bytes`; a canvas call on a dead handle is a
  no-op or a false, the dead-canvas law std/canvas states.

The std unit's own laws (the driver vectors, the drop hook closing every
opened surface, the import-section shape, the no-group refusal) are
pinned in the repository's std suite (`tools/std-tests-media.test.mjs`, the
`std/canvas` block) and the CLI's (`packages/cli/test/canvas.test.mjs`).
