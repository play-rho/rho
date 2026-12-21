# @rho-libs/web

The host web surfaces: the 2D canvas drawing surface, the offline WebAudio graph and the serial port, through the rho_canvas, rho_webaudio and rho_serial extern groups.

The package ships rho sources at its root: a project depending on it
with

```toml
[dependencies]
web = { npm = "@rho-libs/web" }
```

resolves import "web/<module>"; under node_modules/@rho-libs/web/
(npm installs; the compiler never fetches). Every module imports the
toolchain std through the builtin std dependency (import "std/text";),
and the package's version is the toolchain's one version
(spec/versions.md).
