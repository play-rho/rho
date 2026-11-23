# Getting started with rho

rho is a small, deterministic, self-hosted language compiling to
wasm (first-class) and native binaries (mac arm64 Mach-O, linux
arm64/amd64 static ELF). One C seed compiler (`build/rho`) boot-
straps everything; the toolchain checks itself at every step.

## 1. Build the toolchain

```bash
make            # clang C11; produces build/rho (+ rho-pkg, rho-self)
make test       # the everyday gate, tier 0 (budgeted under ten minutes; RHO_GATE_TIER=2 is the release form)
```

Quick seats instead of the full gate:

```bash
./build/rho --selftest                       # the in-process battery
./build/rho test tests/lang                  # one suite directory
sh tools/tokparity.sh                        # boot-vs-self parity, one leg
```

## 2. Hello world

```bash
cat > hello.rho <<'EOF'
fn main() -> i32 {
  printf("hello, world\n");
  return 0;
}
EOF
./build/rho run hello.rho                    # the in-process interpreter
./build/rho build hello.rho -o hello.wasm    # then:
wasmtime hello.wasm                          # any wasm runtime
```

`main` returns `()` (exit 0), `i32` (the exit code), or
`Result[(), E]` with `E: Error` (an Err prints `error: ` + the
Debug text and exits 1).

## 3. The language in one page

```rho
use std.collections.Vec;
use std.collections.Map;

fn fib(n: i32) -> i32 {
  if n < 2 { return n; }
  return fib(n - 1) + fib(n - 2);
}

fn main() -> i32 {
  let mut names: Vec[string] = Vec.new();    // the empty vector
  names.push("ada");
  names.push("grace");
  for name in names {                        // for over containers
    printf("{} ", name);
  }
  printf("\nfib(10)={}\n", fib(10));

  let mut ages: Map[string, i32] = Map.default();   // key-first
  ages.put("ada", 36);
  match ages.get("ada") {
    Option.Some(age) => { printf("ada: {}\n", age); },
    Option.None => {},
  }
  return 0;
}
```

Traits (`Eq`, `Hash`, `Show`, `Debug`, `Clone`, `Default`,
`Iterator`, …) ride impls in the target's home module; generics
carry bounds in the bracket or a `where` clause; arrays
(`[T; N]`, ≤ 128 lanes) are inline values, slices (`[]T`) the
heap views. The law itself lives in
[spec/syntax.md](../spec/syntax.md) and
[spec/type-system.md](../spec/type-system.md).

## 4. Native binaries

```bash
./build/rho build hello.rho -o hello --target=native-mac-arm64
./hello                   # a static Mach-O (codesign per your host)
```

The native lane delegates through the self-hosted compiler (the
one dispatch; `rho-self` stays the internal channel).

## 5. Where to go next

- [docs/development.md](development.md) — the verb table, the
  layout, the method
- [examples/](../examples/) — a wasi handler, a native CLI tool,
  a browser component over the vite plugin
- [TODO.md](../TODO.md) — the map of everything, including the
  0.4.0 register executing now
