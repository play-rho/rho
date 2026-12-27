# @rho-libs/nn

The neural-network kit for rho: dense layers with the ReLU/softmax
activations, the training half (gradients, backward passes, optimizers) and
the hot numeric paths — matmul, the elementwise family, the SGD steps and
denseBackward — riding the shared
[`@rho-libs/kernels`](https://www.npmjs.com/package/@rho-libs/kernels) cores.

## Install

In a rho project, add the package by name: `rho add` records the route the
imports spell in the manifest's `[dependencies]` and installs the package
through the project's package manager — kernels comes along as the
package's own declared dependency, and the manual fallback is the same
entry beside `npm install @rho-libs/nn`:

```sh
rho add @rho-libs/nn
```

```toml
[dependencies]
nn = { package = "@rho-libs/nn", version = "^0.1.0" }
```

`import "nn/nn";` then resolves under `node_modules/@rho-libs/nn/` — npm
installs, the compiler never fetches.

## Use

```rho
import "nn/nn";

fn main() -> Result[i32, string] {
  let a = nn.ofShape(2, 2, [1.0, 2.0, 3.0, 4.0]).mapErr(fn(e) => nn.errMsg(e))?;
  let b = nn.ofShape(2, 1, [5.0, 6.0]).mapErr(fn(e) => nn.errMsg(e))?;
  let p = a.matmul(b).mapErr(fn(e) => nn.errMsg(e))?;
  println("${p.at(0, 0).mapErr(fn(e) => nn.errMsg(e))?} ${p.at(1, 0).mapErr(fn(e) => nn.errMsg(e))?}");
  Ok(0)
}
```

The run prints `17.0 39.0` — the matrix product of a 2x2 with a 2x1, and
every shape mistake is refused by name before a cell is touched.

## Module

`nn/nn` carries the whole surface: the matrix type with its constructors and
accessors, the dense layers and activations, the loss gradients and
backward passes, and the optimizers. The generated API reference is on the
[package page](https://play-rho.github.io/rho/libs/nn/).

## Compatibility

The package's version is the rho toolchain's version: a project pins the
library and the toolchain
([`@play-rho/cli`](https://www.npmjs.com/package/@play-rho/cli)) to the same
release. The sources compile to standard WebAssembly and run on any engine —
Node and the browsers included.

## License

MIT — see [LICENSE](./LICENSE).
