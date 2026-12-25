# The rho glossary

Every term a newcomer meets in the README, the guide and the package
docs is defined here, once. User documentation uses these words in
these senses and links here instead of redefining them; the plain
replacement (`spec/style.md`, "Writing for rho's readers") is preferred
wherever one exists.

## Host

The program a compiled rho module runs inside. A host instantiates the
module, supplies what the module imports (the built-in `rho_*` groups,
the WASI functions a tier names, or its own extern bindings), and calls
the module's exports. Node, a browser page and a native runtime such as
wasmtime are all hosts: one `.wasm` file runs in each without being
rebuilt. The hosts rho documents are listed in [the host
matrix](hosts.md).

## Boundary

The typed interface between a rho module and its host: the module's
`rho_abi` section (the exported and imported signatures), the generated
JS/TS glue, and the conversions that carry each value across in both
directions. A boundary value exists as its rho representation in linear
memory on one side and its JS/TS representation on the other; the glue
validates each argument against the declared type before the call runs.
The boundary's wire format is specified in `spec/abi.md`.

## Module

One compiled unit of rho code: a source file compiled to a `.wasm`
binary with its own imports, exports and `rho_abi` section. A project's
`rho.toml` manifest says how the project's modules are reached by name
(`import "geometry/vector"` resolves through the manifest's declared
source roots).

## Extern

An import a module declares from a host namespace: `extern "ns" fn
draw(c: canvas);` says the module needs the host to supply `draw` under
the `ns` namespace. The host binds each extern at instantiation; a
binding the host cannot supply refuses the module with a named error.

## Glue

The generated JS/TS module that loads a compiled `.wasm` beside itself
and implements the boundary on the host side: the load gates, the value
conversions, the handle classes and the error classes. It is what
`import mod from "./app.rho"` (vite, esbuild, webpack) or the
standalone package hands a JS/TS caller. The glue is generated output —
a project edits its rho sources and its `rho.toml`, never the glue.

## Handle

A rho object that crosses the boundary as a reference instead of a
copy: an instance of an exported struct. The host holds the handle
across calls, calls the type's methods on it, and releases it when done
(`dispose()` or `[Symbol.dispose]()` on the class, one `rho_release` on
the module side). The module's reference counting keeps the object
alive until its last release, so a handle never dangles.

## Receiver

The value a method is called on: `self` in a method declaration. A
receiver is taken by value or, with `mut self`, as the one mutable
receiver a call may hold. A method value — `obj.method` without a call
— closes over a copy of its receiver.

## View

A borrowed read and write over a region a collection owns, with no
storage of its own: `xs[start..end]` yields a `Slice[T]` — three scalar
words (owner, start, len), no heap object, no reference counting. The
view reads live memory, so growth through another alias is visible
through it, and it cannot outlive the collection it borrows from. On
the host side of the boundary the same idea returns as the glue's
typed-array views over linear memory: a borrow of the module's memory,
not a copy of it.

## dynamic

rho's type for a JavaScript value carried across the boundary without a
declared shape. A `dynamic` parameter or result crosses held opaque —
no struct, no signature, no type information on the wire. The module
reaches into the value through the runtime's bridge (get, set, index,
call, iterate) and converts a leaf with `as T` or, falling back, `as?
T` (a `Result[T, JsError]`). Anything the bridge cannot spell refuses
with a named error instead of guessing.

## Package projection

The `package.json` a rho package's `rho.toml` manifest generates for
npm publication. The manifest is the authored authority: the fields the
projection owns — identity (name, version, description, license),
`files` and `dependencies` — are derived from it, and `rho sync`
rewrites the generated copy while `rho sync --check` fails on drift.
Fields npm consumes that the manifest does not own (scripts, engines,
exports and the rest) are authored in the `package.json` directly; a
JS-only package with no rho sources authors its `package.json`
outright, with no manifest behind it.
