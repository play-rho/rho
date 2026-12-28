# Asynchronous calls

An asynchronous operation **returns at once** and **delivers its answer
later**: the call hands the host a claim, the program moves on, and the
host's answer reaches a closure the call spelled, on a turn the host
chooses. The language carries the shape twice — as a **callback form**
any function can use, and as **`async fn` + `await`**, which reads as
straight-line code and lowers to a state machine. Both forms deliver
through one law:

> **The delivery law.** A completion runs on the host's turn — never
> re-entrantly inside a rho frame. A resolve that arrives while a rho
> frame runs is queued; the delivery's rho code runs from a fresh entry
> after the current call returns.

## The callback form

An `async` extern's call takes the declared arguments plus one trailing
completion closure, and answers nothing:

```rho
extern "env" async fn fetch(url: string) -> string;

fn main() -> i32 {
  fetch("https://rho.example/greeting", fn(r: Result[string, JsError]) -> unit {
    match r {
      Ok(v) => println("got ${v}"),
      Err(e) => println("err ${e.name}"),
    }
  });
  println("main returns");   // prints BEFORE the completion runs
  0
}
```

The delivered value is `Result[T, JsError]` — the Ok arm carries the
host's answer, the Err arm the host's refusal facts (the `JsError`'s
`name` and `message`). The completion is the call's LAST argument and
there is exactly one spelling per arity: the checker holds the call to
the declared parameters plus the one closure (`E0207` names the
expected shape). `JsError` is spellable from the first `async` or
`throws` extern's declaration on — a helper may take the completion
type as its own parameter.

The raw protocol, for hosts: the wasm import carries the declared
parameters plus a trailing `i32` ticket, and answers nothing; the
module exports one `rho_async_resolve$<ordinal>` per async extern (the
section's async-imports record names the `(module, field, ordinal)`
rows), and the host settles a claim by calling it with
`(ticket, ok, okValue, errName, errMsg)` — a stale or doubled resolve
no-ops, claiming nothing.

## `async fn` + `await`

```rho
extern "env" async fn work(n: i32) -> i32;

async fn compute(n: i32) -> i32 {
  let r = await work(n);
  match r {
    Ok(v) => v * 2,
    Err(_) => 0,
  }
}
```

`await` is legal only as a **statement shape** inside an `async fn` —
a `let` initializer (`let r = await e;`), an assignment, or an
expression statement; the refusal outside one names the enclosing
function (`E0252`). The awaited operation is an async extern's call or
a **future** — an async fn's call value, which is an ordinary value you
can hold, pass and move:

- **one delivery per future.** The first `await` consumes the binding;
  a second `await` of the same future refuses by name (`E0229`'s move
  machinery, with the message naming the await that consumed it).
- **a never-awaited future warns** (`W0206`): the state-machine frame
  stays alive to the run's end and the leak check reports it — await
  the binding, or let it drop.
- **`?` crosses an await of a Result future**: `let v = await
  step(n)?;` unwraps the Ok arm into the binding, and the Err arm
  completes the enclosing fn with its own Err (the async spelling of
  the early exit; the enclosing fn's return is the Result).

**The future's type.** A future carries no source spelling — it is
obtained only from an async fn's call — and every user-facing surface
prints it under one designed name: `Future[T]`, where `T` is the fn's
declared return type, the value `await` delivers. Hovering the binding,
its type inlay, and every diagnostic that names the type spell
`Future[i32]` for a `-> i32` async fn, never the frame's internal
mangled form. The frame's fields (the state word, the delivery closure,
the buffered answer) are the machine's own representation, not surface:
a field access on a future refuses (`E0207`, the same voice a slice's
words refuse with), and the member completion lists nothing — the
async vocabulary is the await and `cancelled(f)`.

The lowering: an async fn compiles to a **state machine** — the entry
allocates one heap frame (the future), moves the arguments into it and
runs one step; each `await` suspends (the state word advances, the
locals live in the frame) and resumes at its delivery closure. A
pending await keeps the frame alive through the delivery closure's
capture; the last step releases it. The frame runs under the RC
balance checker and the leak check like any other heap object: a chain
of awaits compiles leak-free, and a future dropped before its delivery
frees whole (its buffered answer drops with the frame).

Laws the frame's one-per-source-function shape imposes (`E0252` names
each): no generic async fn, no `main`, no deferred statements in the
body, the loop forms the frame's spill layout cannot carry yet
(`while let`, the zip `for`, an index binding), and an `await` under a
match arm, in a match guard or under an `if let`.

## Ordering

Deliveries run in the order the host chooses, one turn each; a
program's observable order is the host's. The recorded harnesses (the
test files, the examples leg, the playground's recorded net) deliver
on queued turns, so a test pins each outcome exactly.

## The exported face: a Promise

An exported `async fn` answers the **host**:

```rho
pub async fn load(n: i32) -> i32 { ... }
```

The wasm export `load` answers the future's frame pointer (a raw i32);
the section's async-exports record keys the face — one row per
exported async fn, the JS-facing export name and its ordinal. The host
names its Promise with the module's plumbing export
`rho_async_watch$<ordinal>(frame, ticket)`, and the machine's
completion calls the module's `rho_async_done$<ordinal>(ordinal,
ticket, ok, answer)` import with the answer — on the host's turn, the
Promise settles. A machine that finished inside the entry (no pending
await) fires the done call on the watch call itself.

The face's answer set — the **Promise face** — is the scalars, string
and unit: the shapes whose boundary value is one word the done call
hands natively. Anything else refuses (`E0252` names the set); the
callback form stays the boundary's answer for those.

`cancelled(f)` reads a future's frame: `true` while its machine is
suspended, `false` once it completed. A frame the host abandons
releases through `rho_release(frame)` — the buffered answer drops with
the frame; a watched frame the host releases early still completes
(the done closure's capture holds it) and frees whole.

## The library face: std/future

`import "std/future";` — the async face over the clock:

- `future.sleep(ms)` awaits the clock's async member
  (`rho_clock.sleepMs`, the third member of the clock namespace the
  sync pair belongs to; the default host resolves it through a real
  timer);
- `future.withTimeout(ms, start, consume)` races an operation against
  the clock. `start` is the operation in its completion-form spelling
  (`fn(done) { fetch(url, done) }`); the first delivery decides — the
  operation's Ok answers `future.Timed.Ran(v)`, its Err or the span
  answers `future.Timed.TimedOut` — and the losing delivery's turn is
  a no-op, so a late answer costs nothing.

The recorded net (the playground's `rho_fetch` group, the recorded
harnesses' table) answers recorded urls and never unrecorded ones, so
a timeout example's outcome is the delivery order, not a wall reading.
