# @rho-libs/graphics

The image and geometry kit for rho: PNG/PPM images and the RGBA toolkit, the
2D geometry surface, the 3D linear algebra, color spaces, fonts, the SVG
subset, the design compositor, hyphenation, the TeX typesetting kernel and
the PDF writer.

## Install

In a rho project, add the package by name: `rho add` records the route the
imports spell in the manifest's `[dependencies]` and installs the package
through the project's package manager — the manual fallback is the same
entry beside `npm install @rho-libs/graphics`:

```sh
rho add @rho-libs/graphics
```

```toml
[dependencies]
graphics = { package = "@rho-libs/graphics", version = "^0.1.0" }
```

`import "graphics/<module>";` then resolves under
`node_modules/@rho-libs/graphics/` — npm installs, the compiler never
fetches.

## Use

```rho
import "graphics/image";

fn main() {
  println(image.alphaOf(0.5));
  println(image.combineAlpha(255, 190));
}
```

The run prints `128`, then `190` — half opacity quantizes up, and stacking a
full cover over a partial one composes to the partial coverage itself. The
same module reads and writes PNG (opaque and alpha-preserving) and PPM.

## Modules

- `graphics/image` — PNG/PPM in and out, the RGBA toolkit, histograms,
  masks, resampling, tone and the YUV conversions.
- `graphics/geom` — 2D vector geometry over `f64`: affine transforms,
  bezier curves and the shape set.
- `graphics/linalg` — 3D math over one generic set of value structs:
  vectors, matrices, quaternions, transforms.
- `graphics/color` — RGB8 colors: the named constructors, the CSS named set
  and the conversions.
- `graphics/font` — TrueType (sfnt) outline fonts: the table walk, the
  character map and the glyphs.
- `graphics/svg` — SVG path data's fill and stroke halves.
- `graphics/design` — the image-design toolkit: the layer stack with the
  separable blend modes.
- `graphics/hyphen` — Liang's English hyphenation patterns.
- `graphics/tex` — the typesetting kernel: TeX's node model,
  kerning-aware line breaking.
- `graphics/pdf` — PDF 1.4 document writing: pages, vector-path content
  streams and text.
- `graphics/mesh` — the content generation for the CPU side of a
  WebGL/WebGPU scene.

The generated API reference for every module is on the
[package page](https://play-rho.github.io/rho/libs/graphics/).

## Compatibility

The package's version is the rho toolchain's version: a project pins the
library and the toolchain
([`@play-rho/cli`](https://www.npmjs.com/package/@play-rho/cli)) to the same
release. The sources compile to standard WebAssembly and run on any engine —
Node and the browsers included; the image modules ride the shared
[`@rho-libs/kernels`](https://www.npmjs.com/package/@rho-libs/kernels) byte
windows, which npm installs beside this package.

## License

MIT — see [LICENSE](./LICENSE).
