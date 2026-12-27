# @rho-libs/collections

The ordered containers for rho: the ring deque, the binary min-heap priority
queue, the bitset and the LRU/LFU caches. (The ordered map lives in std —
`import "std/omap";` — the one collection every program eventually needs.)

## Install

In a rho project, add the package by name: `rho add` records the route the
imports spell in the manifest's `[dependencies]` and installs the package
through the project's package manager — the manual fallback is the same
entry beside `npm install @rho-libs/collections`:

```sh
rho add @rho-libs/collections
```

```toml
[dependencies]
collections = { package = "@rho-libs/collections", version = "^0.1.0" }
```

`import "collections/<module>";` then resolves under
`node_modules/@rho-libs/collections/` — npm installs, the compiler never
fetches.

## Use

```rho
import "collections/deque";

fn main() {
  let mut d = deque.new[i32]();
  d.pushBack(1);
  d.pushBack(2);
  d.pushFront(0);
  let front = d.popFront().unwrapOr(0);
  let back = d.popBack().unwrapOr(0);
  println("${front} ${back} ${d.len()}");
}
```

The run prints `0 2 1` — both ends answer, one element is left between them.

## Modules

- `collections/deque` — the double-ended queue as a ring buffer over an
  `Array`.
- `collections/pqueue` — the binary min-heap priority queue.
- `collections/bitset` — a set of non-negative `i32` bit indices over `i64`
  words.
- `collections/lru` — LRU and LFU caches over the builtin `Map`.

The generated API reference for every module is on the
[package page](https://play-rho.github.io/rho/libs/collections/).

## Compatibility

The package's version is the rho toolchain's version: a project pins the
library and the toolchain
([`@play-rho/cli`](https://www.npmjs.com/package/@play-rho/cli)) to the same
release. The sources compile to standard WebAssembly and run on any engine —
Node and the browsers included.

## License

MIT — see [LICENSE](./LICENSE).
