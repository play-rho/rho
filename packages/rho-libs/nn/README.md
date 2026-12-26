# @rho-libs/nn

The neural-network kit: dense layers with the ReLU/softmax activations, the training half (gradients, backward passes, optimizers) and the hot numeric paths — matmul, the elementwise family, the SGD steps and denseBackward — riding the shared @rho-libs/kernels cores.

The package ships rho sources at its root: a project depending on it
with

```toml
[dependencies]
nn = { package = "@rho-libs/nn", version = "^0.1.0" }
```

resolves import "nn/<module>"; under node_modules/@rho-libs/nn/
(npm installs; the compiler never fetches). Every module imports the
toolchain std through the builtin std dependency (import "std/text";),
and the package's version is the toolchain's one version
(spec/versions.md).
