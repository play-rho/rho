# rho — Status: what works today

Generated from the claimcheck registry (`tools/claim-registry.mjs`) — one
line per probe, each a claim verified through the real pipeline: the
probe's program compiles, runs and ends leak-free (`node
tools/claimcheck.mjs`; every probe must report OK). This page is the
complete, tested list of what works; the README's Documentation list
links here instead of carrying its own hand-written list.

Regenerate with `node tools/status-page.mjs` after adding or removing a
probe — `tools/status-page.test.mjs` fails when this file and the
registry disagree, so the page cannot drift from the probes.

## print

- `print/int`
- `print/float-3.5`
- `print/float-1.0`
- `print/float-neg`
- `print/f32`
- `print/eprint`
- `print/eprint-no-newline`
- `print/interp-all`
- `print/byte-value`

## interp

- `interp/braces`
- `interp/struct-literal`
- `interp/format-specs`
- `interp/spec-alignments`
- `interp/spec-grouping`
- `interp/spec-radix-prefix`
- `interp/spec-scientific`
- `interp/spec-dynamic-width`
- `interp/spec-bool-char-width`
- `interp/spec-unknown-letter-reject`
- `interp/spec-empty-reject`
- `interp/spec-radix-f64-reject`
- `interp/spec-plus-bool-reject`
- `interp/spec-dynwidth-not-i32-reject`

## string

- `string/eq-and-concat`
- `string/len`
- `string/for-accents`
- `string/char-at-none`
- `string/char-at-out-of-range`
- `string/chars-count-vs-len`
- `string/chars-snapshot`
- `string/ascii-law-sites`
- `string/ascii-law-from-bytes`
- `string/ascii-law-read-line`

## rc

- `rc/string-len-loop-clean`
- `rc/str-eq-loop-clean`
- `rc/build-loop-move-clean`
- `rc/loop-carried-push-clean`
- `rc/len-borrow-shape`
- `rc/eq-borrow-shape`
- `rc/move-push-shape`
- `rc/move-carried-shape`
- `rc/eq-mixed-shape`
- `rc/f64-escape-loop-no-rc-shape`

## for

- `for/range-exclusive`
- `for/range-inclusive`
- `for/range-i64`
- `for/range-empty`
- `for/array`
- `for/array-strings-no-leak`
- `for/break-continue`
- `for/temp-literal`
- `for/temp-map`
- `for/temp-map-break`
- `for/temp-map-continue`
- `for/temp-map-return`
- `for/temp-map-strings`
- `for/temp-map-strings-break`
- `for/temp-map-strings-return`
- `for/temp-slice`
- `for/temp-slice-strings-break`
- `for/temp-chain`
- `for/temp-chain-break`
- `for/temp-filter`
- `for/temp-nested`
- `for/temp-while`
- `for/temp-clone`
- `for/temp-fn-array`
- `for/temp-concat`
- `for/temp-string-break`
- `for/temp-string-return`
- `for/temp-bytes-break`
- `for/temp-bytes-return`
- `for/temp-struct-field`
- `for/temp-mutcall`
- `for/temp-map-snap`
- `for/temp-set`
- `for/temp-range-call`
- `for/temp-lazy-collect`
- `for/temp-lazy-windows`
- `for/temp-lazy-chain`
- `for/temp-lazy-zip`
- `for/temp-option-elem`
- `for/temp-tuple-elem`
- `for/temp-struct-elem`
- `for/temp-array-elem`
- `for/temp-array-elem-break`
- `for/temp-closure-body`
- `for/temp-in-closure`
- `for/temp-labeled-break`
- `for/temp-defer`
- `for/temp-defer-try`
- `for/temp-recursive`

## misc

- `forindex-fresh`

## bit

- `bit/precedence`
- `bit/shift-add`
- `bit/arith-shift`
- `bit/i64-xor`

## compound

- `compound/all`
- `compound/byte-law`
- `compound/byte-shl`

## hex

- `hex/suffix-byte`
- `hex/suffix-f64`

## cast

- `cast/i32-to-i64`
- `cast/i64-wrap`
- `cast/float-sat`
- `cast/float-nan`
- `cast/trunc-toward-zero`
- `cast/int-to-float`
- `cast/into-byte-clamp`
- `cast/int-to-byte-mask`
- `cast/byte-to-char`
- `cast/byte-to-f32`
- `cast/byte-to-f64`

## arith

- `arith/i32-checked-add`
- `arith/i32-checked-sub`
- `arith/i32-checked-mul`
- `arith/i32-checked-div`
- `arith/i32-checked-rem`
- `arith/i64-checked`

## math

- `math/f64-ceil-trunc`
- `math/f64-copysign`
- `math/f32-ceil-trunc`
- `math/f32-copysign`

## match

- `match/i32-lit`
- `match/string-lit`
- `match/bool-both`
- `match/nested`
- `match/multi-payload`
- `match/multi-payload-heap-no-leak`
- `match/arm-closure-captures-payload`
- `match/nested-literal`
- `match/deep-2000-arms`
- `match/stmt-return-i64`
- `match/enum-early-return-i64`
- `match/or-pattern`
- `match/or-shared-prefix-no-leak`
- `match/guard-fallthrough`
- `match/guard-heap-binding`
- `match/struct-pattern`
- `match/range-pattern`
- `match/float-nan-wildcard`
- `match/enum-struct-combo`

## enum

- `enum/inline-find-100k`
- `enum/inline-find-ir-law`
- `enum/inline-methods`
- `enum/payload-less`
- `enum/value-struct-payload`
- `enum/width-law`
- `enum/heap-field`
- `enum/boxed-still-boxes`
- `enum/boxed-methods`
- `enum/element-and-capture`
- `enum/refuse-map-value`

## loop

- `loop/break-count`
- `loop/diverging-no-tail`
- `loop/labeled-nested-exit`
- `loop/stop-before-diverge`
- `loop/expr-position-reject`
- `loop/identifier-now-keyword-reject`

## arm-return

- `arm-return/shorthand`
- `arm-return/guarded`
- `arm-return/block-spelling-too`
- `arm-return/disagreement-still-reject`
- `arm-return/non-exhaustive-still-reject`

## const

- `const/scalar-kinds`
- `const/inline-at-every-use`
- `const/computed-init-reject`
- `const/fn-name-collision-reject`
- `const/not-callable-reject`
- `const/annotation-mismatch-reject`
- `const/module-import`
- `const/constant-expression-operators`

## escape

- `escape/u-four-digit`
- `escape/u-brace-astral`
- `escape/u-char-literal`
- `escape/u-interp`

## str

- `str/from-bytes-strict`
- `str/from-bytes-boundaries`
- `str/from-bytes-lossy`
- `str/into-bytes-roundtrip`

## bytes

- `bytes/map-key-content-eq`
- `bytes/index-write-edges`
- `bytes/index-compound-loop`
- `bytes/new-cap-reserves`
- `bytes/new-cap-page-claim`
- `bytes/deflate-storeraw-page-claim`
- `bytes/literal-get-255`
- `bytes/new-negative-count-record`
- `bytes/new-fill-law`

## mval

- `mval/struct-receiver`

## mutcap

- `mutcap/increment`
- `mutcap/two-closures`
- `mutcap/loop-cells`
- `mutcap/escape-no-leak`

## closure

- `closure/basic`
- `closure/capture-value`
- `closure/capture-heap-no-leak`
- `closure/fn-type-field`
- `closure/fn-value`
- `closure/array-of-fn`
- `closure/immutable-capture-aliases-table`

## generic

- `generic/struct`
- `generic/struct-heap-no-leak`
- `generic/fn-infer`
- `generic/enum-tree`
- `generic/recursive-heap-no-leak`
- `generic/typed-call-args`
- `generic/typed-args-zero-sample`

## eqcmp

- `eqcmp/struct-memberwise`
- `eqcmp/enum-tag-then-payload`
- `eqcmp/tuple-order`
- `eqcmp/option-result`
- `eqcmp/value-struct-inline-enum`
- `eqcmp/user-impl-overrides`
- `eqcmp/map-key-agrees`
- `eqcmp/generic-instance`
- `eqcmp/member-refusal-names-field`
- `eqcmp/derive-reserved-reject`

## io

- `io/read-line`
- `io/traits-laws`
- `io/doors-stdin-stdout`
- `io/fs-no-root`
- `io/seam-refusal`

## trait

- `trait/bound-static`
- `trait/bound-generic-recursion`
- `trait/bound-generic-impl`
- `trait/bound-missing-impl`
- `trait/impl-extra-method-refused`
- `trait/impl-extra-method-generic-refused`

## iter

- `iter/set`
- `iter/bytes`
- `iter/map-keys`
- `iter/set-string-no-leak`
- `iter/map-keys-no-leak`
- `iter/map-loop-alloc-free`
- `iter/set-loop-alloc-free`
- `iter/string-loop-alloc-free`
- `iter/string-decode-matches-chars`

## map

- `map/set-updates-in-place`
- `map/get-or-hit-miss`
- `map/get-or-eager-fallback`
- `map/get-or-str-no-leak`
- `map/get-or-miss-no-insert`
- `map/get-or-bytes-key-law`
- `map/set-getor-reject`
- `map/new-cap-hint-identity`

## freelist

- `freelist/churn-peak-bound`
- `freelist/reuse-correctness`
- `freelist/map-churn`

## i64coll

- `i64coll/array-sum`
- `i64coll/map-i64-key-roundtrip`
- `i64coll/map-str-i64-values`
- `i64coll/set-i64`
- `i64coll/for-array-i64`

## f64coll

- `f64coll/array-ops-exact`
- `f64coll/nan-negzero-membership`
- `f64coll/array-growth-for-sum`
- `f64coll/map-str-values-growth`
- `f64coll/map-i64-keys-nan`

## restp

- `restp/subset-heap-unbound`
- `restp/positions`
- `restp/nested-or-guard`

## devirt

- `devirt/hot-loop-capture`
- `devirt/reassigned-fallback`
- `devirt/method-value-frame`
- `devirt/mutcap-cell-loop`

## borrow

- `borrow/pushpop-churn`
- `borrow/method-chain`
- `borrow/recv-owned-path`

## tco

- `tco/count-1e6`
- `tco/match-heap-param`
- `tco/mutual-pingpong`
- `tco/qualified-arms`

## keys

- `keys/value-struct-key-runs`
- `keys/struct-key-law`
- `keys/tuple-enum-option-keys`
- `keys/bytes-member-deep-copy`
- `keys/value-struct-key`
- `keys/composite-literals`

## legacy

- `legacy/import-reject`

## lex

- `lex/char-escape-reject`
- `lex/char-escape-set`
- `lex/separator-law`
- `lex/nul-string-len`
- `lex/x-high-byte-refusal`
- `lex/x-ascii-boundary-ok`

## proto

- `proto/fn-decl-call`
- `proto/var-name-proto-key`

## lit

- `lit/i32-wrap-window-reject`
- `lit/i32-min-spells-directly`
- `lit/i64-min-spells-directly`
- `lit/u64-max-spells`
- `lit/hex-i8-range-reject`
- `lit/hex-i8-fits`
- `lit/map-literal-eq-builtin`
- `lit/array-literal-push-law`
- `lit/nested-and-inferred`
- `lit/empty-map-and-one-elem-set`
- `lit/set-dedup-and-mutation`
- `lit/statement-brace-stays-block`
- `lit/map-loop-leak-clean`

## widen

- `widen/len-i64-mix`
- `widen/byte-i32-unmasked`
- `widen/i32-i64-compare`
- `widen/bytes-get-i32-slot`
- `widen/bytes-get-byte-kind`
- `widen/bytes-into-array-i32`
- `widen/shift-left-lifts`
- `widen/narrowing-still-reject`
- `widen/generic-join-lifts-T`
- `widen/generic-join-both-orders`
- `widen/push-byte-widens`
- `widen/collection-element-exact-reject`
- `widen/generic-unrelated-reject`
- `widen/generic-structural-narrow-reject`
- `widen/overload-exact-beats-widening`
- `widen/overload-widening-only`
- `widen/overload-two-widening-reject`
- `widen/narrow-edges`
- `widen/i32-u32-reject`
- `widen/i32-u64-reject`

## lint

- `lint/redundant-widening-cast`
- `lint/enum-spine-silent`
- `lint/retired-unsigned-ult`
- `lint/missing-doc-warns`
- `lint/manual-index-loop-warns`

## byte

- `byte/edge-wrap`

## weak

- `weak/self-cycle-collected`
- `weak/mutual-cycle-none`
- `weak/read-then-reassign-none`
- `weak/enum-payload-move`
- `weak/closure-env-none`

## alloclog

- `alloclog/cycle-leak-shape`
- `alloclog/clean-exit-empty`

## dyn

- `dyn/heterogeneous-array-dispatch`
- `dyn/drop-scope-payload-freed`
- `dyn/while-carried-reassign`
- `dyn/through-generic-bound`
- `dyn/option-and-params`
- `dyn/weak-of-dyn`
- `dyn/downcast-rejected`

## drop

- `drop/deep-10k-cons-no-trap`
- `drop/scope-once-order`
- `drop/reads-own-fields`
- `drop/question-early-return`
- `drop/break-loop`
- `drop/deep-20k-hook-chain`
- `drop/cycle-stranded`
- `drop/value-struct-refused`
- `drop/enum-refused`
- `drop/plain-self-refused`
- `drop/redeclare-refused`
- `drop/dyn-drop-borrowed-dispatch`

## defer

- `defer/reverse-order`
- `defer/exit-kinds`
- `defer/per-iteration`
- `defer/trap-still-traps`
- `defer/eval-at-defer`
- `defer/let-stmt-reject`
- `defer/default-args-reject`
- `defer/shadow-assign-reject`
- `defer/unit-operand-reject`
- `defer/shadow-callee-reject`
- `defer/use-before-assign`
- `defer/if-join-unassigned`
- `defer/while-body-never-counts`
- `defer/double-init-immutable`
- `defer/compound-is-a-read`
- `defer/branch-both-assigned-runs`
- `defer/early-return-path-runs`
- `defer/heap-aggregates-leak-clean`
- `defer/one-assignment-non-mut`

## range

- `range/i64-bottom-edge`
- `range/reversed-inclusive-empty`

## option

- `option/bare-none-with-option-field`

## bare-none

- `bare-none/generic-body-per-instantiation`

## type

- `type/usize-annotation-reject`
- `type/usize-cast-reject`
- `type/usize-as-cast-reject`

## tuple

- `tuple/build-access`
- `tuple/nested-chain`
- `tuple/type-positions`
- `tuple/annotation-adapt`
- `tuple/destructure-leak`
- `tuple/destructure-nested`
- `tuple/eq-and-neq`
- `tuple/match-pattern`
- `tuple/in-aggregates`
- `tuple/loop-10k-no-leak`
- `tuple/in-option-payload`
- `tuple/field-oob-reject`
- `tuple/single-element-reject`
- `tuple/assign-field-reject`

## op

- `op/add-vec2`
- `op/arith-traits`
- `op/neg`
- `op/bitwise-traits`
- `op/eq-neq`
- `op/enum-receiver`
- `op/generic-bound`
- `op/generic-trait-impl`
- `op/string-result-no-leak`
- `op/primitive-reject`
- `op/cmp-all-four`
- `op/cmp-sign-only`
- `op/cmp-string-no-leak`
- `op/cmp-generic-bound`
- `op/tuple-ordering-runs`
- `op/tuple-ordering`
- `op/tuple-equality`
- `op/cmp-primitive-reject`
- `op/cmp-return-non-i32-reject`
- `op/math-scalar-generic-widths`
- `op/math-min-bool-reject`
- `op/math-max-string-reject`
- `op/math-clamp-unorderable-struct-reject`
- `op/compound-add-local`
- `op/compound-add-loop`
- `op/compound-add-field`
- `op/compound-add-cell`
- `op/compound-shl-trait`
- `op/compound-string-fast-path`
- `op/compound-no-impl-reject`
- `op/i32-add-release-wraps`
- `op/i64-mul-release-wraps`

## checked

- `checked/trait-satisfaction-run`
- `checked/i32-edges`
- `checked/i64-some`

## formap

- `formap/pairs-sum`
- `formap/kv-whole-pair`
- `formap/string-keys-leak`
- `formap/wide-value`
- `formap/i64-key`
- `formap/f64-value`
- `formap/mutation-trap`
- `formap/other-map-writes`
- `formap/noop-shapes-clean`
- `formap/removal-trap`
- `formap/drain-via-keys-array`
- `formap/empty`
- `formap/kv-mutation-trap`
- `formap/callee-mutation-trap`
- `formap/mutation-trap-reentry`
- `formap/nested-destructure`
- `formap/10k-no-leak`
- `formap/map-type-reject`

## show

- `show/struct-source-shape`
- `show/enum-source-shape`
- `show/tuple-shape`
- `show/option-result`
- `show/array-nested-quoted`
- `show/map-loop-order`
- `show/set-loop-order`
- `show/bytes-hex`
- `show/quote-escapes`
- `show/interp-composite`
- `show/user-impl-wins`
- `show/dyn-print`
- `show/bound-generic`
- `show/loop-no-leak`
- `show/self-referential-enum`
- `show/weak-member-reject`
- `show/no-show-interp-reject`

## std-law

- `std-law/shift-mask-logical`
- `std-law/float-print-shapes`
- `std-law/interp-f64-roundtrip`
- `std-law/byte-char-cast-chain`
- `std-law/fmt-fixed-snap-law`
- `std-law/char-predicates-byte-ride`
- `std-law/text-linebreak-mixed-script`
- `std-law/text-literal-seam-leakfree`
- `std-law/parse-error-positions-leakfree`
- `std-law/arrays-unit-surface`
- `std-law/iter-unit-surface`
- `std-law/iter-lazy-producers-leakfree`
- `std-law/csv-quoted-grammar`
- `std-law/ini-dup-key-quoting`
- `std-law/hex-strict-decode`
- `std-law/bigint-magnitude-laws`
- `std-law/bits-msb-lsb-orders`
- `std-law/bitset-trim-universe`
- `std-law/deque-ring-wraparound`
- `std-law/omap-replace-snapshot`
- `std-law/omap-sorted-reads`
- `std-law/pqueue-drain-order`
- `std-law/props-seeded-shrink`
- `std-law/sort-stability-inplace`
- `std-law/test-suite-nan-alias`
- `std-law/test-suite-method-eq`
- `std-law/time-calendar-rfc3339`
- `std-law/wav-normalization-roundtrip`
- `std-law/clock-instant-wall`
- `std-law/bench-span-order`
- `std-law/simd-module-spellings`
- `std-law/io-unit-surface`
- `std-law/codec-wire-laws`
- `std-law/io-codec-serial-frame`

## bounds

- `bounds/oob-get-record`
- `bounds/negative-index-record`
- `bounds/pop-empty-record`
- `bounds/elided-loop-sum`
- `bounds/bytes-write-oob-record`
- `bounds/bytes-write-negative-record`
- `bounds/array-get-unchecked`
- `bounds/bytes-get-unchecked`
- `bounds/slice-forin-elided`
- `bounds/slice-condlen-elided`
- `bounds/slice-poststep-traps`
- `bounds/slice-fieldpath-poststep-traps`
- `bounds/slice-compound-assign`
- `bounds/counting-poststep-traps`
- `bounds/counting-nested-step-traps`
- `bounds/int-fir-elided`
- `bounds/int-fir-checked`
- `bounds/int-build-read`
- `bounds/int-edge-step-before-site`
- `bounds/int-edge-mul2`
- `bounds/compound-elided-in-range`
- `bounds/compound-fat-heap-arg-check-fires`
- `bounds/compound-uncovered-spelling-panics`

## slice

- `slice/fieldpath-view`
- `slice/fieldpath-per-iteration`
- `slice/fieldpath-reads-under-view`
- `slice/fieldpath-self-view`
- `slice/fieldpath-scope-pop`
- `slice/root-reads-after-slice`
- `slice/eq-regions`
- `slice/eq-regions-roots`
- `slice/eq-bytes-and-params`
- `slice/literal-reject`
- `slice/fieldpath-secondview-reject`
- `slice/fieldpath-write-reject`
- `slice/eq-noneq-elem-reject`
- `slice/open-start-value`
- `slice/bounds-float-reject`
- `slice/bounds-string-reject`
- `slice/string-source-reject`
- `slice/call-result-source-reject`
- `slice/literal-source-reject`
- `slice/return-local-reject`
- `slice/temporary-owner-reject`
- `slice/loop-outer-view-reject`
- `slice/outlives-reject`
- `slice/one-root-view-reject`
- `slice/subview-chain-and-empty`
- `slice/param-view-return`
- `slice/view-chain-through-calls`
- `slice/bytes-view-index`
- `slice/loop-own-binding`
- `slice/view-oob-index-trap`
- `slice/end-past-length-trap`
- `slice/enum-payload-reject`
- `slice/struct-field-reject`
- `slice/array-element-reject`
- `slice/closure-capture-reject`

## std2

- `std2/aliasing-return-struct`
- `std2/i64-byte-reassembly`
- `std2/string-append-1mib`

## fmath

- `fmath/sqrt-and-nan-law`
- `fmath/min-max-zero-nan-law`
- `fmath/nearest-ties-even`
- `fmath/f32-subnormal-bits`

## fclass

- `fclass/f64-edges`
- `fclass/f32-edges`

## bits

- `bits/i32-rotl`
- `bits/i32-rotr`
- `bits/i32-clz`
- `bits/i32-ctz`
- `bits/i32-popcount`
- `bits/i32-byteswap`
- `bits/i32-udiv`
- `bits/i32-urem`
- `bits/i32-shr_u`
- `bits/i64-rotl`
- `bits/i64-rotr`
- `bits/i64-clz`
- `bits/i64-ctz`
- `bits/i64-popcount`
- `bits/i64-byteswap`
- `bits/i64-udiv`
- `bits/i64-urem`
- `bits/i64-shr_u`
- `bits/i32-count-mask`
- `bits/i64-count-mask`
- `bits/zero-and-involution`
- `bits/unsigned-order`

## u32

- `u32/wrap-and-fmt`

## u64

- `u64/wrap-and-fmt`
- `u64/crossings`

## f32

- `f32/fold-exact-word`

## narrow

- `narrow/wrap-law`
- `narrow/shift-and-sign`
- `narrow/converts`

## image

- `image/decode-law`
- `image/ops-law`
- `image/errors-no-leak`
- `image/rgba-over-law`
- `image/blur-separable-law`
- `image/morphology-boundary-law`
- `image/histogram-total-law`
- `image/yuv-roundtrip-law`
- `image/bicubic-grid-points-law`
- `image/scale-512-leakfree`

## design

- `design/blend-law`
- `design/transform-exact`
- `design/gradient-stops`

## geom

- `geom/mask-coverage-exact`

## deflate

- `deflate/escape-roundtrip`
- `deflate/window-edge`
- `deflate/megabyte-roundtrip-leakfree`

## png

- `png/compressed-roundtrip-leakfree`

## svg

- `svg/heart-pipeline-leakfree`
- `svg/arc-stroke-pipeline-leakfree`

## threads

- `threads/futex-patterns`
- `threads/atomic-width-matrix`
- `threads/cas-claims-once`

## font

- `font/parse-flatten-fill-leakfree`

## pdf

- `pdf/write-parse-leakfree`

## tex

- `tex/paragraph-typeset-svg-leakfree`

## case

- `case/simple-pairs-leakfree`

## unicode

- `unicode/forms-graphemes-width-leakfree`

## random

- `random/dist-laws-leakfree`
- `random/rng-object-equivalence`

## crypto

- `crypto/sha2-fips-vectors`
- `crypto/hmac-rfc4231`
- `crypto/ct-compare-laws`

## securerandom

- `securerandom/host-bytes-through-abi`
- `securerandom/uncalled-extern-no-import`
- `securerandom/called-names-import`

## dsp

- `dsp/fft-peak-bin`
- `dsp/parseval-roundtrip`
- `dsp/errors-no-leak`

## regex

- `regex/pikevm-match-law`
- `regex/capture-split-replace-law`
- `regex/refusals-caps-no-leak`
- `regex/compile-match-findall-split-replace-leakfree`

## video

- `video/y4m-frame-count`
- `video/motion-score`
- `video/errors-no-leak`
- `video/writer-roundtrip-no-leak`

## std

- `std/bare-variant-payload-law-leakfree`
- `std/import-json`

## audio

- `audio/echo-buffer-churn`
- `audio/resample-temp`
- `audio/scale-leakfree`

## nn

- `nn/scale-blocked-leakfree`
- `nn/matmul-vs-naive`
- `nn/softmax-stability`
- `nn/conv2d-buffers`
- `nn/elementwise-vector-bits`
- `nn/sgd-step-vector-bits`
- `nn/densebackward-db-vector-bits`

## json

- `json/synth-struct-roundtrip`
- `json/synth-enum-shapes`
- `json/synth-recursive-chain`
- `json/synth-user-impl-wins`
- `json/synth-bound-generic`
- `json/synth-decode-errors`
- `json/synth-map-member-reject`

## div

- `div/const-i32-magic7-differential`
- `div/const-i64-pairs-differential`
- `div/const-compound-forms`
- `div/const-zero-traps`
- `div/min-minus-one-traps`
- `div/i64-zero-traps`

## trap

- `trap/div-by-zero-record`
- `trap/min-minus-one-record`
- `trap/i64-div-zero-record`
- `trap/assert-passes`
- `trap/assert-fails-with-message`
- `trap/debug-assert-off`
- `trap/debug-assert-on`
- `trap/unreachable-record`
- `trap/stack-budget-record`
- `trap/stack-budget-scaled`
- `trap/stack-budget-reentry-fresh`
- `trap/stack-budget-off-engine-trap`
- `trap/oom-site-record`
- `trap/oom-helper-no-site`
- `trap/assert-template-message`
- `trap/assert-template-passes`
- `trap/i32-add-overflow-debug`
- `trap/i32-sub-overflow-debug`
- `trap/i32-min-mul-overflow-debug`
- `trap/i64-add-overflow-debug`
- `trap/i64-mul-overflow-debug`
- `trap/i32-add-overflow-release-optin`
- `trap/i64-mul-overflow-release-optin`
- `trap/trace-list-overflow-debug`
- `trap/trace-caller-chain-debug`
- `trap/trace-reentry-fresh-debug`

## errmain

- `errmain/string-payload-record`
- `errmain/enum-payload-record`
- `errmain/qmark-enum-payload-record`

## extern

- `extern/roundtrip-scalars`
- `extern/unused-import-section-empty`
- `extern/only-reachable-imports`
- `extern/map-result-reject`
- `extern/rich-string-borrow`
- `extern/rich-bytes-result-alloc`
- `extern/rich-string-result-alloc`
- `extern/rich-zero-result-trap`
- `extern/rich-dead-no-helpers`
- `extern/optional-unbound-fallback`
- `extern/optional-bound-crosses`
- `extern/optional-unbound-trap`
- `extern/composite-typed-param-roundtrip`

## clock

- `clock/uncalled-extern-no-import`

## canvas

- `canvas/uncalled-extern-no-import`
- `canvas/called-names-import`
- `canvas/pixel-window-roundtrip`
- `canvas/blend-half`

## report

- `report/sums-and-keep-chain`
- `report/counters-run`

## boundary

- `boundary/string-echo`
- `boundary/string-empty`
- `boundary/string-consumed-by-module`
- `boundary/string-result-host-owned`
- `boundary/bytes-roundtrip`
- `boundary/arraybyte-param`
- `boundary/buffer-frees-cleanly`
- `boundary/char-scalar-roundtrip`
- `boundary/arraybyte-elements`
- `boundary/bytes-view-release`
- `boundary/array-i32-elements`
- `boundary/array-i64-wide-slots`
- `boundary/array-f32-f64-roundtrip`
- `boundary/array-bool-words`
- `boundary/array-char-codepoints`
- `boundary/array-empty`
- `boundary/array-big-pagebound`
- `boundary/typed-view-release`
- `boundary/typed-view-growth`
- `boundary/typed-view-vs-copy`

## inline

- `inline/arithmetic-checksum-loop`
- `inline/early-return-checksum`
- `inline/closure-callee-in-loop`
- `inline/over-budget-stays-call`

## fn

- `fn/defaults-omit-and-pass`
- `fn/defaults-generic-method-enum`
- `fn/defaults-non-constant-reject`

## ovl

- `ovl/two-members-dispatch`
- `ovl/arity-dispatch`
- `ovl/literal-per-candidate`
- `ovl/literal-adapts-element-type`
- `ovl/deferred-init-arg`
- `ovl/none-per-candidate`
- `ovl/heap-members-churn-clean`

## sugar

- `sugar/map-new-inferred`
- `sugar/all-four-zero-arg`
- `sugar/constructor-surface-run`
- `sugar/set-literal-eq-add-chain`
- `sugar/generic-result-closure`
- `sugar/generic-result-warning-closure`

## array

- `array/new-cap-reserves`
- `array/new-cap-page-claim`
- `array/new-fill-law`
- `array/new-tabulate-distinct`
- `array/new-fill-struct-reject`
- `array/new-negative-count-record`
- `array/new-fill-count-zero-and-clamp`

## primitives

- `primitives/bare-weak-refuse`
- `primitives/qualified-snake-refuse`
- `primitives/weak-type-refuse`
- `primitives/camelcase-surface-run`

## mem

- `mem/reentry-reuse`
- `mem/string-cap-word-law`
- `mem/str-grow-to-class-64k`
- `mem/arr-grow-to-class-straddle`
- `mem/arr-unboxed-struct-straddle`
- `mem/enum-tag-pack`
- `mem/enum-tag-weak-retire`
- `mem/opt-niche-struct-100k`
- `mem/opt-niche-nested-somenone`
- `mem/wide-array-drop-churn`

## cov

- `cov/lit/empty-array-sites`
- `cov/lit/empty-set-is-not-braces`
- `cov/lit/statement-brace-comma-is-error`
- `cov/lit/scan-256-inside-is-literal`
- `cov/lit/scan-256-outside-is-block`
- `cov/lit/map-key-hash-law`
- `cov/lit/array-scrutinee-runs`
- `cov/defer/nested-if-one-sided`
- `cov/defer/read-in-non-assigning-branch`
- `cov/defer/break-path-never-survives`
- `cov/defer/never-assigned-heap-exit-clean`
- `cov/defer/question-assign-runs`
- `cov/defer/read-through-question`
- `cov/overload/arity-first-discriminator`
- `cov/overload/args-once-rc-churn`
- `cov/bytes/new-clamp-edges`
- `cov/bytes/set-wrap-law`
- `cov/bytes/write-side-effect-once`
- `cov/bytes/set-unchecked-law`

## cov2

- `cov2/overload/unsuffixed-literal-ambiguous`
- `cov2/overload/empty-literal-ambiguous`
- `cov2/overload/same-params-redefinition`
- `cov2/defer/closure-capture-unassigned`
- `cov2/label/break-unresolved`
- `cov2/label/continue-unresolved`
- `cov2/label/duplicate-nested`
- `cov2/label/sibling-names-reuse-runs`
- `cov2/lit/array-element-mismatch`
- `cov2/lit/map-key-mismatch`
- `cov2/lit/map-value-mismatch`
- `cov2/lit/set-element-mismatch`

## opt

- `opt/bulkfill-fires`
- `opt/presize-fires`
- `opt/strength-fires`
- `opt/strength-frozen-copy-refused`
- `opt/strength-frozen-base-value`
- `opt/strength-frozen-base-irshape`
- `opt/forin-recognized`
- `opt/for-range-recognized`
- `opt/zip-fires`
- `opt/condlen-collapse-irshape`
- `opt/condlen-push-keeps-call`
- `opt/condlen-strlen-run`
- `opt/const-use-fires`
- `opt/setride-fires`
- `opt/chainride-fires`
- `opt/lcg-fires`
- `opt/tap-unroll-fires`
- `opt/slicebounds-irshape`
- `opt/slicebounds-fieldpath-irshape`
- `opt/lcg-coalesced-irshape`
- `opt/signfix-fires`
- `opt/accfuse-fires`
- `opt/acc-transfer-refused`
- `opt/alloc-field-read-fresh`
- `opt/acc-interleave-refused`
- `opt/condinvert-fires`
- `opt/condinvert-nan-refused`
- `opt/constprop-folds`
- `opt/constprop-irshape`
- `opt/walker-share-irshape`
- `opt/push-inline-fires`
- `opt/simd-coalesce-irshape`
- `opt/bytecopy-fires`
- `opt/bytecopy-overlap`
- `opt/bytecopy-irshape`
- `opt/scalarappend-fires`
- `opt/scalarappend-irshape`
- `opt/scalarappend-digit-fires`

## interop

- `interop/instance-reentry-rich`
- `interop/trap-then-reuse-usable`
- `interop/two-instances-independent`
- `interop/library-empty-imports`
- `interop/memory-config`

## nn-train

- `nn-train/loop-leakfree`
- `nn-train/conv2d-backward`

## simd

- `simd/v128-loop-leak-free`
- `simd/extern-v128-reject`
- `simd/struct-field-carried`
- `simd/map-value-reject`
- `simd/window-trap-record`
- `simd/store-window-trap-record`
- `simd/window-negative-trap`
- `simd/bytes-unaligned-window`
- `simd/unchecked-tail-parity`
- `simd/pub-export-v128-reject`

## build

- `build/features-simd-tier`
- `build/features-baseline-fallback`

## mathpaper

- `mathpaper/pipeline-law`
- `mathpaper/golden-svg-bytes`
- `mathpaper/site-formulas-no-leak`

## imgkit

- `imgkit/pipeline-law`
- `imgkit/site-art-no-leak`

## toml

- `toml/manifest-dependencies`

## evalorder

- `evalorder/range-bounds-once`
- `evalorder/match-scrutinee-once`
- `evalorder/set-mutation-trap`
- `evalorder/array-count-once-at-entry`
- `evalorder/bytes-count-once-at-entry`

## shadow

- `shadow/initializer-captures-shadowed`

## modsurf

- `modsurf/pub-surface-import`

## pub

- `pub/root-surface-kinds`

## err

- `err/from-bridge-std`

## assert

- `assert/msg-computed-refused`

## alias

- `alias/two-same-stem-run`
- `alias/collision-reject`

## debug

- `debug/step-hook-presence`
- `debug/step-noop-run`
- `debug/step-absent-plain-debug`

## fixarr

- `fixarr/repeat-literal`

## vsret

- `vsret/return-zero-rc-law`
- `vsret/add-impl-runs`
- `vsret/method-closure-return`
- `vsret/fixarr-return`
- `vsret/host-boundary-refused`

## decimal

- `decimal/money-laws-leakfree`
- `decimal/overflow-law-leakfree`
- `decimal/rounding-modes-leakfree`
- `decimal/parse-refusals-leakfree`

## mut

- `mut/push-let-refused`
- `mut/push-mut-runs`
- `mut/index-write-let-refused`
- `mut/map-set-let-refused`
- `mut/set-add-let-refused`
- `mut/bytes-push-let-refused`
- `mut/mut-param-caller-let-ok`
- `mut/for-mut-and-readers-let-ok`

## linalg

- `linalg/transform-loop-zeroalloc`
- `linalg/inverse-identity-bits`
- `linalg/quat-sandwich-exact`
- `linalg/ray-hit-table`

## lru

- `lru/lru-laws-leakfree`
- `lru/lfu-victim-law-leakfree`
- `lru/cap-zero-law-leakfree`

## log

- `log/levels-and-gate-leakfree`
- `log/host-sink-through-abi`
- `log/uncalled-host-no-import`
- `log/called-names-import`

## xml

- `xml/happy-path-leakfree`
- `xml/hostile-never-traps-leakfree`
- `xml/deep-nesting-leakfree`

## serial

- `serial/round-trip-law`
- `serial/lifetime-law`

## webcodecs

- `webcodecs/frame-laws`
- `webcodecs/encode-lifetime-law`

## webgl

- `webgl/round-trip-law`
- `webgl/lifetime-law`

## webgpu

- `webgpu/round-trip-law`
- `webgpu/lifetime-law`

## libs

- `libs/color-spaces-driver`
- `libs/resample-lanczos-area-driver`
- `libs/tone-porterduff-canvas-driver`
- `libs/dsp-rbj-fftconv-stft-driver`
- `libs/audio-fx-driver`
- `libs/audio-blocks-driver`
- `libs/gfx-cpu-half-frustum-mesh-driver`

## assoc

- `assoc/projection-and-binding`
- `assoc/const-array-length`
- `assoc/constraint-pins-binding`
- `assoc/std-iter-view-trait`

## index

- `index/get-set-compound`
- `index/user-oob-traps`
- `index/generic-template-bound`
- `index/builtin-index-refuse`
- `index/item-option-refuse`
- `index/write-mut-place-law`
- `index/trait-index-reserved`
- `index/bitset-surface`
- `index/mat-surface`

## conv

- `conv/as-from`
- `conv/as-tryfrom-arms`
- `conv/as-no-from-refuse`
- `conv/as-no-tryfrom-refuse`
- `conv/scalar-asq-refuse`
- `conv/cast-table-pair-refuse`
- `conv/trait-tryfrom-reserved`

## variadic

- `variadic/gather-infer`
- `variadic/empty-tail`
- `variadic/rest-is-a-value`
- `variadic/spread-array`
- `variadic/spread-slice`
- `variadic/spread-with-prefix`
- `variadic/overload-law`
- `variadic/print-heterogeneous`
- `variadic/print-single-identity`
- `variadic/concrete-rest-refuse`
- `variadic/inferred-rest-refuse`
- `variadic/spread-source-refuse`
- `variadic/spread-not-last-refuse`
- `variadic/spread-non-variadic-refuse`
- `variadic/no-first-class-refuse`
- `variadic/default-carrier-refuse`
- `variadic/default-before-rest-refuse`
- `variadic/closure-carrier-refuse`

## genmethod

- `genmethod/map-infer`
- `genmethod/two-bindings-two-instances`
- `genmethod/own-bound`
- `genmethod/partial-impls`
- `genmethod/one-of-two-fixed`
- `genmethod/ext-generic-target`
- `genmethod/ext-concrete-target`
- `genmethod/fn-value-typed`
- `genmethod/fn-value-through-generic`

## panic

- `panic/hook-logs-kind-location`
- `panic/hook-chooses-the-exit-code`
- `panic/hook-frames-innermost-first`
- `panic/trap-in-hook-ends-immediately`
- `panic/dead-registration-arms-nothing`
- `panic/armed-no-trap-runs-clean`
- `panic/registration-refuses-single-file`

## stderror

- `stderror/context-chain-three-hops`

## aliastgt

- `aliastgt/alias-three-deep`
- `aliastgt/plain-form-binds-stem`
- `aliastgt/directory-module`
- `aliastgt/alias-file-local`

## cfgt

- `cfgt/node-arm-under-node`
- `cfgt/complement-arm-under-default`
- `cfgt/browser-arm-under-browser`
- `cfgt/wasm-arm-under-wasm`
- `cfgt/aliased-import-target-arm`
- `cfgt/no-arm-refuses-by-name`
- `cfgt/fallback-closes-the-group`

## dynamic

- `dynamic/get-reads-nested-identity`
- `dynamic/has-answers-own-keys`
- `dynamic/index-reads-elements`
- `dynamic/set-writes-host-object`
- `dynamic/call-dispatches-method`
- `dynamic/json-form-show-face`
- `dynamic/for-walk-streams-iterable`
- `dynamic/as-leaf-ok-identity`
- `dynamic/as-leaf-err-phrase`
- `dynamic/as-leaf-loop-balanced`

## lib

- `lib/shared-loads-without-core`
- `lib/shared-values-roundtrip`
- `lib/shared-foreign-core-refused`
- `lib/shared-two-libs-one-app`

## comptime

- `comptime/recursion`
- `comptime/struct-payloads`
- `comptime/wraps-like-runtime`
- `comptime/depth-under-budget`

## tailcall

- `tailcall/tier-disqualified-cycle`

## typed

- `typed/f32x4-opchain`
- `typed/f32x4-div-law`
- `typed/i32x4-shift-signedness`
- `typed/i64x2-ops`
- `typed/i8x16-wrap-extract`
- `typed/i16x8-wrap-and-sat`
- `typed/narrow-extract-signedness`
- `typed/conversions`
- `typed/narrow-two-source`
- `typed/bitcast-bridge-identity`
- `typed/compare-mask-select`
- `typed/float-mask-and-math`
- `typed/withlane-replace`
- `typed/dot-and-extends`
- `typed/windows-array-family`
- `typed/windows-bytes-family`
- `typed/slice-view-window`
- `typed/i16x8-bitop-reject`
- `typed/i8x16-mul-reject`
- `typed/i32x4-div-reject`
- `typed/i32x4-neg-reject`
- `typed/cross-family-op-reject`
- `typed/cross-family-method-reject`
- `typed/lane-index-reject`
- `typed/window-elem-reject`

## simdoff

- `simdoff/scalar-baseline-abi-empty`
- `simdoff/typed-splat-reject`
- `simdoff/typed-operator-reject`
- `simdoff/typed-window-load-reject`
- `simdoff/typed-window-store-reject`
- `simdoff/typed-conversion-reject`
- `simdoff/raw-type-reject`
- `simdoff/raw-method-reject`

## submod

- `submod/merged-enum-deep-match`
- `submod/cross-file-duplicate-reject`

## ndarray

- `ndarray/consumer-surface`
- `ndarray/linalg-generic`
