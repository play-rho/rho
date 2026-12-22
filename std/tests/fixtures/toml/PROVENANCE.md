# The TOML conformance fixtures

These files are vendored data from [toml-test](https://github.com/BurntSushi/toml-test)
(tag v1.4.0), the official TOML conformance corpus, MIT-licensed (the license
text rides the upstream repo; the corpus files themselves carry no headers).
They are never executed — the std/toml tests read them as bytes, parse them
with std/toml, and compare the result against the `.json` tree each valid case
ships.

The set is the corpus's complete `files-toml-1.0.0` list — every case the
upstream pins for TOML 1.0.0:

- `valid/<group>/<case>.toml` + `<case>.json` — 156 valid documents; the
  `.json` side is the expected value tree, with each leaf typed
  (`string`, `integer`, `float`, `bool`, `datetime`, `datetime-local`,
  `date-local`, `time-local`) and datetimes normalized to the `T`/`Z`
  upper-case spellings.
- `invalid/<group>/<case>.toml` — 259 documents the parser must refuse.

No network access happens at test time; this directory is the corpus.
