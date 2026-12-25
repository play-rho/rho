# @rho-libs/xml

The lenient XML/HTML tokenizer: eight token kinds positioned by character index, references riding raw, the recoveries the hostile driver pins.

The package ships rho sources at its root: a project depending on it
with

```toml
[dependencies]
xml = { package = "@rho-libs/xml", version = "^0.1.0" }
```

resolves import "xml/<module>"; under node_modules/@rho-libs/xml/
(npm installs; the compiler never fetches). Every module imports the
toolchain std through the builtin std dependency (import "std/text";),
and the package's version is the toolchain's one version
(spec/versions.md).
