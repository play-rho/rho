# Security policy

rho's boundary law is that a module is untrusted bytes: every refusal that
keeps a hostile module inside the wasm engine is pinned by a test, and
`spec/internals/security-review.md` is the standing review of that boundary — what the
host trusts, what a lying module meets, and which holes are fixed versus
accepted with a reason.

## Reporting a vulnerability

Report privately through GitHub's **Report a vulnerability** flow on this
repository's Security tab:

> https://github.com/play-rho/rho/security/advisories/new

Never open a public issue, discussion or pull request for a security
report — the flow above is the repository's own private channel.

Please include: the rho version or commit you ran, the host (Node, Chrome,
the CLI command line), a reproducer — a `.rho` program, a `.wasm` file, or
a module/glue pair — and what you expected the boundary to refuse.

## Supported versions

The supported line is `0.1.0`, the first published release (stamped
2027-01-02 in the changelog): security fixes land on the `0.1.0` line as
patch releases while it is current, and on `master`, where every fix lands
before it ships. Once a later line exists, this section names the lines
that receive security fixes and the end of each line's window (the
versioning policy is `spec/versions.md`).

## What to expect

- An acknowledgment within 5 business days.
- A verdict — a fix, a mitigation, or an accepted risk stated with its
  reason (the review document's format) — within 90 days.
- You are credited in the changelog entry unless you prefer not to be.

## Disclosure

Coordinated. Details stay private until a fix is on `master` and in a
release. A report that leads to a fix gets a pinned
test, a `CHANGELOG.md` entry under `[Unreleased]`, and — when it touches
the host boundary — an update to `spec/internals/security-review.md`'s findings.

## Scope

In scope: the host boundary — `instantiateRho` and the WASI shims, the
generated `--web`/`--lib` glue and its `load()`, the CLI's run path, and
the browser pages that route through the same code (the surfaces
`spec/internals/security-review.md` scopes). Out of scope: the wasm engines' own
internals (V8, wasmtime — the trust floor rho builds on), the website's
framework code, and anything that requires already running code on the
victim's machine.
