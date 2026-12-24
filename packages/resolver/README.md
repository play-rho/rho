# @play-rho/resolver

The shared Node-side resolver for rho projects: the pieces every host that
resolves packages imports, so no consumer re-invents discovery.

- **The authoring manifest's grammar** — `rho.toml` is the sole authored
  authority for a rho project or package: identity (`[package]` name,
  version, description, license), the configurable source root
  (`[package].source`, `src/` by default), the executable entry
  (`[package].entry`, `<source>/main.rho` by default) and the
  `[dependencies]` table (a local path, an npm package under its actual
  name, or a route mapped to a differently-named package). One parser, one
  set of refusals; the subset-of-TOML parser underneath rides here too.
- **The route resolution** — each dependency route resolved to the physical
  package or directory its imports answer under: the installed package
  found by its actual name through the declaring project's Node tree
  (hoisted or nested, the walk Node itself uses), the canonical realpath,
  the physical origin (`registry`, `workspace` or `file`), the configured
  source root, and the readonly status the origin implies. rho never
  resolves or satisfies semver — ranges ride verbatim for the projection
  and the diagnostics; installing is the package manager's job.
- **The npm publication projection** — `rho.toml` projected one-way onto
  the `package.json` a publication carries: identity and version,
  dependencies keyed by the actual npm package names with the author's
  ranges (a vendored path target inside the package as `file:<path>`),
  `files` carrying `rho.toml`, the source tree, the vendored targets,
  README and LICENSE — no `.rho` export wildcard, no toolchain marker. One
  package, one identity: several routes mapping to one package agree on
  their ranges or the projection refuses. `rho pack` regenerates the
  projection into staging; `rho sync` materializes it as the generated
  cache a local package manager needs, with `--check` reporting drift —
  and rho never reads a `package.json` back as authority.

This package reads the filesystem and is Node-only by design; the compiler
stays free of Node APIs and receives the resolution as data.
