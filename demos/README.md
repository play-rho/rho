# demos/ — end-to-end story demos

Each directory under `demos/` is a runnable proof of one integration
story, built entirely on the toolchain that already landed — the runs
pin their own output with `node:assert`, so a README claim that drifted
from reality fails the run that quotes it. This is the demo tier above
`demo/` (the stdin→stdout tools): where a story spans a boundary — a
package format, a host language, an ecosystem — its proof lives here.

| Demo | Story | Verified by |
| --- | --- | --- |
| `npm-interop/` | npm, both directions: a rho library (`rho build --lib`) installed and called from a plain Node project through npm, and a rho program calling real npm packages (`pluralize`, `leven`) through its externs and the generated glue | the two consumers' pinned runs (`demos/npm-interop/README.md` quotes them) |
