# @rho-libs/collections

The ordered containers: the ring deque, the binary pqueue, the bitset and the LRU/LFU caches. (The ordered map lives in std — `import "std/omap";` — the one collection every program eventually needs.)

The package ships rho sources at its root: a project depending on it
with

```toml
[dependencies]
collections = { package = "@rho-libs/collections", version = "^0.1.0" }
```

resolves import "collections/<module>"; under node_modules/@rho-libs/collections/
(npm installs; the compiler never fetches). Every module imports the
toolchain std through the builtin std dependency (import "std/text";),
and the package's version is the toolchain's one version
(spec/versions.md).
