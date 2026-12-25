# @rho-libs/graphics

The image and geometry kit: PNG/PPM images and the RGBA toolkit, the 2D geometry surface, the 3D linear algebra, color spaces, fonts, the SVG subset, the design compositor, hyphenation, the TeX typesetting kernel and the PDF writer.

The package ships rho sources at its root: a project depending on it
with

```toml
[dependencies]
graphics = { package = "@rho-libs/graphics", version = "^0.1.0" }
```

resolves import "graphics/<module>"; under node_modules/@rho-libs/graphics/
(npm installs; the compiler never fetches). Every module imports the
toolchain std through the builtin std dependency (import "std/text";),
and the package's version is the toolchain's one version
(spec/versions.md).
