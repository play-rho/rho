# stdedge8 — the std/library edge-coverage audit round (lane-stdedge8, base cf11af8c)

Audit method: every catalog package's pub surface (the `pub fn` list of each
`packages/rho-libs/*/<unit>.rho` plus std's own units) crossed against the
drivers in `std/tests/*.rho` — first by NAME (a pub fn no driver compiles a
call to), then by EDGE (the empty/zero/max/negative/bounds inputs a driver's
existing checks do not feed). The packages law (item 55) keeps the unit api
tests centralized in `std/tests`, so a driver line is the only coverage that
compiles and runs through the real pipeline.

The census crossed 34 units over 11 @rho-libs packages and std's 30 units.
Fifteen pub fns had NO driver call anywhere; the lane landed all fifteen,
spread across eight areas, plus the boundary pins beside them.

## What the lane landed

- `std/tests/ini_api.rho` (NEW driver, pinned in `tools/std-tests-core.test.mjs`):
  `ini.keyBytes`, `ini.valueBytes`, `ini.writeIni` had zero calls anywhere —
  the malformed driver's failure battery (`malformed_api.rho` i1-i16) covers
  parse refusals and writeJson only, and its own header comment already named
  an "ini_api" that did not exist. The new driver pins the positive surface:
  the value forms (raw with trimmed padding, `"..."` with the five escapes
  and the unknown-escape-keeps-its-backslash law — the `\t` in `C:\temp`
  unescaping to a tab is IN the pin, `'...'` with no escapes), the `""`
  section's first position, reopened sections at their first position, the
  last-wins duplicate key, comments, BOM skip, no trailing newline,
  keyBytes/valueBytes at their bounds (past the sections, past the items,
  both negative — every out-of-range read empty, never a trap), and both
  writers: the empty document's zero bytes, the normalized blank-free lines,
  the quoting law (`;`-leading value), escape re-quoting, UTF-8 passing
  through raw, and the writeIni round-trip fixed point (reparse's writeJson
  identical, second write byte-identical).
- `std/tests/omap_api.rho`: `omap.omapHas` and `omap.omapAt` had zero calls
  (the grid mirror and every law line go through get/insert/remove/bounds).
  Landed: presence on hits at both ends and the middle, misses below/above,
  and the empty map; slot reads at 0 and len-1, and the None answers at
  slot len, a negative slot, and the empty map.
- `std/tests/io_api.rho`: `io.overFill` had zero calls — the pull reader
  was exercised only through the host `rho_stream` extern leg, never through
  the rho-side constructor a test closure feeds. Landed: the pull serving
  3-then-2-then-empty bytes with the ASKS pinned (`4,1` — the overshoot
  stays buffered for the next read), the byte after the boundary, the clean
  end as Ok(None); the truncated pull that KEEPS what it landed (read(4)
  refuses at pos 0 with asks `4,2`, the buffered two bytes read next, the
  end latched through the pull's empty answer); and read(0) on a fresh
  stream reader answering empty WITHOUT asking the pull. Pinned in
  `tools/std-tests-io.test.mjs` and the `std-law/io-unit-surface` claim probe
  (`tools/claims/debug.mjs`).
- `std/tests/webcodecs_api.rho`: `webcodecs.layoutBgra` and
  `webcodecs.layoutBytes` had zero calls. Landed: a 2x2 bgra frame through
  makeFrame/copyTo pinning the packed byte order (byte 0 blue, byte 2 red),
  and the needed counts — bgra equals rgba, a slack stride counts every row
  but the last (12288 vs 14356 at stride 300), the odd 5x3 i420 riding the
  rounded-up chroma geometry (27). The webcodecs harness's host-side
  lifetime count moves to 21/21 (one more standalone frame).
- `std/tests/webgl_api.rho`: `webgl.i32Bytes`, `webgl.pixelB`,
  `webgl.pixelA` had zero calls (pixelR/pixelG were driven, B/A were not).
  Landed: the word encoder at the sign boundaries (0, -1, i32.MAX, i32.MIN
  spelled `0 - 2147483647 - 1`), the B and A bytes of two pixels, and the
  total answers past the buffer and for a negative index.
- `std/tests/hyphen_api.rho`: `hyphen.leftMin` and `hyphen.rightMin` had
  zero calls — the break-floor constants every `none` line sits under were
  named in comments only. Landed: the mins line (2 and 3), pinned literally.
- `std/tests/video_api.rho`: `video.chromaSize` had zero calls (the plane
  lengths it governs were pinned, the fn itself never called). Landed: the
  ceil-law at 0x0, 1x1, 4x4, the odd 7x5 and 9x3, plus the tie to the parsed
  streams — frame 0's u plane length equals chromaSize(10,8) and
  chromaSize(7,5) on the streams above. Pinned in
  `tools/std-tests-media.test.mjs` and the claimcheck VIDEO_OUT table
  (`tools/claims/std-drivers.mjs`).
- `std/tests/font_api.rho`: `font.pathPoly` had zero calls (pathPolyT was
  driven through the fill chain). Landed: pathPoly's polygon equal to
  pathPolyT under `geom.matIdentity()` point-for-point (82 points), and the
  flattener's tolerance guard refusing tol 0 with the named reason.

All landed pins assert exact stdout through the real pipeline: the harness
tables (`tools/std-tests-core.test.mjs`, `-io`, `-webcodecs`, `-webgl`,
`-tex`, `-media`) and the two claimcheck driver pins. Every touched driver
still exits 0, prints its table, and ends leak-free (`__rho_live_objects()`
0, verified per driver).

## Report-only (checked, deliberately not landed)

- `csv.fieldBytes`/`fieldCount` with NEGATIVE record/field indices: the
  drivers pin the past-the-end direction (c7: record 9 reads empty,
  fieldCount(9)=0); the negative direction answers the same documented
  out-of-range empties by the same guards. Same-law-shape, not landed.
- `omap.omapAt` at i32::MAX: the same `i >= len` guard that slot len rides;
  the landed None pins cover the law's shape.
- `video.chromaSize` at negative dimensions: outside the documented domain
  (1 and up) — the parser refuses W0/H0 and the writer validates planes, so
  no accepted input reaches a negative geometry.
- `webcodecs.layoutBytes` at zero/negative dims: same domain law — makeFrame
  refuses every layout below 1x1 before a byte count matters.
- `ini.parse` with a mid-line `\r` inside a quoted value: the scanner treats
  a `\r` only as a terminator directly before `\n`; a mid-line `\r` is data.
  The malformed battery pins the CRLF and terminator cases; the mid-line
  data case is left to the next audit (the value-segment walk carries it
  byte-for-byte).
- `io.overFill` with a pull that never answers empty: an unbounded source
  makes readAll unbounded — the documented end-of-stream law is the pull's
  OWN empty answer, and the host-stream leg plus the landed truncated-pull
  pins cover both latches; an infinite-pull spin is a property-test shape,
  not a driver line.
- std's own units: every pub fn compiles in a driver by name (the earlier
  audit rounds — testaudit..testaudit6 — landed the named gaps this census
  re-checked: math.round, bitset.has, hyphen's bank surface, tex's measure
  twins, geom.cubicBbox, linalg.mat4Scaling, audio.toWavSamples,
  svg.pathStrokes, design.fillPolyShader). The classic edge grid
  (empty/single/i32-i64 MIN-MAX/saturation/refusal ladders) is present where
  the units' laws need it (math_edge, parse_int, parse_f64, checked, bigint,
  codec_wire's LEB128 boundaries, crypto/hash FIPS-RFC vectors, inflate's
  error ladder and dynerr leg, random's dist/rng/stream split). The census
  found no further zero-call pub fn in std proper.
- The drivers whose stdout claimcheck pins (video, io) needed their claim
  tables extended (VIDEO_OUT, io-unit-surface) — done; the other touched
  drivers have no claimcheck stdout pins (consistent with csv_api and
  json_api, which are harness-pinned only). The new ini_api driver follows
  the same harness-only shape; no claim probe was added for it.
