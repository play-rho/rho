# Phase P — rho-pkg (0.2.x; nothing starts before Phase H is green — 0.1.x is standard-library completion only)

> Phase file of the rho roadmap — the binding index is
> [TODO.md](../../TODO.md); row ids keep their meaning.

- [x] **P1.1** `rho pkg` verbs: `init` (create rho.toml manifest),
      `add <path|git-url>` (record dep), `install` (materialize),
      `lock` (resolve + write deterministic lockfile), `vendor`
      (in-tree layout under `vendor/`), `build` (compile through the
      existing module system — the verb fetches and pins, `rho
      build` consumes). Packages are directories behind `lib.rho`
      facades; `std` stays reserved; the tree never touches the
      network during a gate run (vendored sources only).
      [landed 2026-10-04: boot/src/pkg.c + sha256.c (the FIPS digest
      for lockfiles) + the CLI (main.c: `rho pkg …`, the rho-pkg
      argv[0] alias); rho.toml is a tiny strict grammar (the writer's
      exact shape, every refusal names its line); installed packages
      materialize FLAT under vendor/ so vendored `..`-relative refs
      stay sibling-exact, and the module loader grows vendor/ as a
      first-segment use base after the root's dir (mods.c — plain
      `rho build` consumes the layout, no pkg verb needed); the
      lockfile (rho.lock v1) is a pure function of the vendored
      tree — sorted names, via-provenance, sha256 over
      (relpath, len, content) in sorted relpath order with
      .git/vendor/rho.lock/.DS_Store excluded; refusals all exit 2
      by name: unknown dep, no lib.rho facade, escape from the
      vendor tree, duplicate package name from two sources,
      dependency cycles (the full chain printed), std collision,
      unmaterialized git deps; `pkg build` enforces the lock
      discipline (every locked package vendored) then runs the
      normal build path; `vendor` rebuilds the tree from the
      manifest deterministically. git deps fetch via `git clone`
      ONLY under install (the one network window; gate fixtures are
      path-deps only). White-box suite pkgtest.c: sha256 known
      vectors (abc/empty/1M-a), manifest round-trip + 9 refusal
      rows, init/add sorted law, install+lock determinism (double
      lock byte-identical, digest moves with content, vendor
      rebuild restores), the refusal catalog (cycle/escape/dup/
      unfetched-git), the build discipline, and the loader vendor
      base end-to-end (run + determinism + package-private
      interiors + pkg build exit-2 law + the alias).]
- [x] **P1.2** rho-pkg acceptance: add/install/lock/vendor round-trip
      on a two-package fixture tree; lockfile determinism (same
      input → byte-identical lock); refusal paths (unknown dep,
      cycle, std collision) are named diagnostics with exit 2.
      [covered by the pkgtest suite above — the round-trip rides
      install_and_lock (a → transitive c, junk exclusion, double-
      lock byte-identity) and refusal_catalog (cycle, escape, dup
      name, std via add, unfetched git); exits pinned at 2 in the
      e2e row]
