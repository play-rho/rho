// The instance contract and the vector lanes: the host-side laws a
// compiled module obeys, the V128 (std/simd) value-type and window
// laws, nn/nn's four-lane differential walks, and the arrays/iter
// unit surfaces with the showcase/mathpaper pins that close the
// section. The trap record's fixed address is the compiler's own
// constant, shared with the runner.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

import { TRAP_RECORD_ADDR } from "../../packages/compiler/dist/src/index.js";

// nn/nn's driver law table: the differential line-up pinned bit-exactly
// against the naive references (matmul, elementwise, activations, softmax
// on huge and tiny logits, dense, conv2d valid and same, same's
// four-cells-per-step interior on the 40x40 seeded grid, the 2x2 pool),
// the seeded init pair' replay and bounds, and every documented error
// path with the inputs left untouched.

const NN_OUT = [
  "matmul sq=0 ns=0 one=10.0 rowcol=0 blocked=0 ident=true",
  "transpose -2.5,-0.75,0.75,2.5,-1.25,0.5 shape=3x2 twice=true",
  "elem add=0 sub=0 had=0 scale=0 relu=0",
  "acts sig=0 tanh=0 sig0=0.5 tanh0=0.0",
  "softmax big=0.5,0.5,0.0,0.0 half=1.0,0.0 huge=1.0,0.0,0.0 uniform=0.25,0.25,0.25,0.25 rowsum=true",
  "argmax tie=1 all=0 pick=3 empty=err: empty input",
  "stats sum=7.5 mean=2.5 mseSelf=0.0 mse=2.5 emptySum=0.0",
  "statsEdge one=2.5 mean=2.5 tail=3079.0 bigFirst=16777218.0",
  "dense dev=0 head=1.5,1.5 devBig=0",
  "conv valid=0 same=0 eye=true",
  "convSameBig dev=0 shape=40x40 bits=1769713518686 head=1.8158381,5.4863415,6.5385356,3.8989139,3.3109357,3.244836,3.6483274,6.368693,6.5397363,6.7245216,4.4850273,0.7401939",
  "pool 8.0,12.0,9.0,7.0 twice=12.0",
  "init replay=true xb=true hb=true hm=true adv=true",
  "errors err: rows and cols must be positive err: rows and cols must be positive err: data length does not fill the shape err: matrix size overflows the index range err: row index outside the matrix err: col index outside the matrix err: row index outside the matrix err: col index outside the matrix err: inner dimensions do not match err: shapes differ err: bias length does not match the output width err: inner dimensions do not match err: kernel must be square err: kernel must be odd for same padding err: kernel larger than the input err: height must be even err: width must be even err: lengths differ err: empty input err: empty input err: empty input err: rows and cols must be positive untouched=true",
].join("\n") + "\n";

// nn/nn's training-side driver law table: the losses against naive twins
// AND finite differences of the pinned losses, the backward primitives
// against restated twins AND finite differences of the forward ops, the
// optimizers against restated formulas with pinned steps, and the seeded
// XOR MLP carried from heInit through trainLoop to convergence (the
// trajectory's endpoints, the four predictions, and the replay all
// pinned).

const NN_TRAIN_OUT = [
  "losses mse=3.1666667|-0.6666667,-1.0,1.6666667 dev=00 ln2=0.6931472 won=0.0 lost=2000.0 sce=0 g=0 errs=shapes differ;shapes differ;target weights must lie in [0, 1];target weights must lie in [0, 1]",
  "denseB devW=0 devB=0 devX=0 tiny=8.0,4.0,12.0 errs=inner dimensions do not match;upstream gradient does not match the output shape",
  "convB devK=0 devX=0 tiny=12.0,16.0,24.0,28.0|1.0,3.0,2.0,4.0,10.0,6.0,3.0,7.0,4.0 errs=kernel must be square;ok",
  "poolB 1.0,0.0,0.0,0.0,0.0,0.0,1.0,0.0,0.0,1.0,1.0,0.0,0.0,0.0,0.0,0.0 twin=0 tieTopleft=7.0,0.0,0.0,0.0 errs=height must be even;upstream gradient does not match the pooled shape",
  "fd mse=0.0000129 sce=0.0000070 dw=0.0001106 db=0.0000916 dx=0.0001221 dk=0.0006409 convx=0.0004272 pool=0.0002136 bce=0.0007796 l1=0.0000003 huber=0.0000116 ok=true",
  "opt sgd=0.95,-2.05 twin=0 fresh=0 mom=0.855,-2.145|0.95,0.95 mdev=00 adam m=0.0500000 v=0.0002500 p=0.9000000 adev=000 two=0.8000000 errs=step count must be at least 1;betas must lie in [0, 1);epsilon must not be negative;shapes differ",
  "train first=0.7977763 last=0.0024282 preds=0.0013174157,0.99768466,0.99757016,0.0036279955 hit=4 replay=true",
  "losses2 bce=100.0,100.0,0.0,0.6931472 dev=00 sat=1,1,0.0 l1=1.8333334|0.33333334,-0.33333334,0.33333334 l1dev=00 tie=0.0|0.0,0.0,0.0 huber=1.3750000|0.16666667,0.33333334,-0.33333334 bnd=0.5 hdev=00 errs=shapes differ;probabilities and targets must lie in [0, 1];probabilities and targets must lie in [0, 1];probabilities and targets must lie in [0, 1];shapes differ;delta must be positive;delta must be positive;shapes differ",
  "opt2 collapse=000 adamW m=0.0500000 p=0.8990000 wdev=000000 still=000 rms v=0.0250000 p=0.6837723 rdev=00000 nest=0.76949996,-2.2305|0.95,0.95 ndev=00 still=00 replay=00 errs=shapes differ;step count must be at least 1;betas must lie in [0, 1);epsilon must not be negative;shapes differ;decay must lie in [0, 1);epsilon must not be negative;shapes differ",
  "sched sd=1.0,1.0,0.5,0.25,1.0,1.0 cos=0.08,0.0400000,0.0,0.08,0.0 warm=0.0,0.0400000,0.08,0.0,0.08 loop=2.0000000,0.5000000 lrs=1.0,0.5,0.25 none=0.0,0.0",
].join("\n") + "\n";

// std/arrays' driver law table: the exact stdout the arrays probe pins
// (the JS oracle lives in tools/std-tests-core.test.mjs).

const ARRAYS_OUT = [
  "cat=1 2 3 4 5",
  "cat-empty=0",
  "cat-left=1",
  "cat-right=3",
  "cat-input=15",
  "cat-len=5",
  "slice=20 30",
  "slice-clamp=4",
  "slice-past=0",
  "slice-inverted=0",
  "slice-point=0",
  "slice-empty=0",
  "copy=78 copy=2",
  "rep=3 3 3 3",
  "rep-zero=0",
  "rep-neg=0",
  "rep-str=abab",
  "range=0 1 2 3 4",
  "range-stride=0 3 6 9",
  "range-down=5 4 3 2 1",
  "range-neg=0 -4 -8",
  "range-zero-step=0",
  "range-up-eq=0",
  "range-wrong-dir=0",
  "range-wrong-neg=0",
  "range-skip-end=0 2 4",
  "range-big=3",
  "join=a.b.c",
  "join-none=hey",
  "join-empty=0",
  "text-join=x-yy",
  "zip=1:a 2:b",
  "zip-short=3",
  "zip-empty=0",
  "zip-input=3 a",
  "flat=1 2 3",
  "flat-empty=0",
  "flat-input=3 2",
];

// std/iter's driver law table: the exact stdout the iter probe pins.
const ITER_OUT = [
  "map=6 2 8 2 10",
  "map-empty=0",
  "filter=4",
  "filter-count=1",
  "take=3 1 4",
  "take-zero=0",
  "take-neg=0",
  "take-past=5",
  "drop=4 1 5",
  "drop-zero=3 1 4 1 5",
  "drop-neg=3 1 4 1 5",
  "drop-past=0",
  "input=3 1 4 1 5",
  "fold=14",
  "fold-empty=7",
  "sum=14",
  "sum-empty=0",
  "sum64=3000000003",
  "sumf=2.75",
  // the generic sum's coverage rows (the same oracle tools/std-tests-core
  // pins): every width the operator table's Add row names beyond the twins'
  // three, plus string, each with its empty row answering the width's zero
  "sumf32=0.75",
  "sumf32-empty=0.0",
  "sumi8=3",
  "sumi8-empty=0",
  "sumi16=3",
  "sumi16-empty=0",
  "sumu16=3",
  "sumu16-empty=0",
  "sumu32=3",
  "sumu32-empty=0",
  "sumu64=3",
  "sumu64-empty=0",
  "sumbyte=3",
  "sumbyte-empty=0",
  "sumstr=abcdef",
  "sumstr-empty=",
  "max=5",
  "min=1",
  "max-tie=k2t0",
  "min-empty=none",
  "maxc=5",
  "minc=1",
  "maxc-empty=none",
  "minc-empty=none",
  "maxc64=3000000000",
  "minc64=1",
  "maxc64-empty=none",
  "maxc64-tie=7",
  "minc64-tie=3",
  "maxf=2.25",
  "minf=-1.0",
  "maxf-nan-late=3.5",
  "minf-nan-late=1.5",
  "maxf-nan-first=nan",
  "maxch=z",
  "minch=a",
  "minch-empty=none",
  "count=1",
  "count-empty=0",
  "any=true",
  "any-none=false",
  "all=true",
  "all-vacuous=true",
  "pos=2",
  "pos-empty=none",
  "find=to", // the element-shaped twin of position: first match, short-circuit
  "find-miss=none",
  "find-empty=none",
  "find-num=4",
  "find-pos-agree=true",
  "flatmap=1 2 3 1 1 2", // map-to-arrays concatenated in input order
  "flatmap-empty-run=5",
  "flatmap-empty-in=0",
  "flatmap-input=3 5",
  "fcontains-nan=false", // the builtin membership law over floats: the machine's f64 equality
  "findexof-nan=-1", // NaN is found by nothing
  "feq-zero=true", // -0.0 IS 0.0 element-wise
  "findexof-negzero=0", // either spelling answers the same slot
  "fcontains-negzero=true",
  "fe=3 1 4 1 5",
  "pipe=8",
  // the lazy view (iter 1.4): the fused-loop answers, every one riding
  // with its eager twin in the driver
  "lazysum=28",
  "lazysum-eager=28",
  "lazycompose=40 60",
  "lazyfilter-raw=8 4 16",
  "lazyfilter-raw-eager=6 2 8 2 10 4 16",
  "lazytake=4 2",
  "lazytake-zero=0",
  "lazytake-neg=0",
  "lazytake-past=3",
  "lazytake-clamp=2 2",
  "lazyfirst=4 after 3 visits",
  "lazyfirst-hit=4",
  "lazyfirst-miss=none",
  "lazyfirst-empty=none",
  "lazyempty-sum=0",
  "lazyempty-count=0",
  "lazyempty-join=",
  "lazyempty-collect=0",
  "lazyall-sum=0",
  "lazyall-count=0",
  "lazyall-join=",
  "lazyforeach=2 4",
  "lazyjoin=rho!|to!|wasm!",
  "lazyjoin-nums=2, 4, 6",
  "lazysum64=3000000003",
  "lazysumf=2.75",
  "lazymap=12",
  "lazyinput=7 true",
  "lazyagree=true 1600",
  "lazyfilter-naive=2", // the expressibility law: `.filter` after `.map` tests the RAW slots, not the mapped answers
  "lazyfilter-expressed=6 8 10 16", // the expressible spelling: the transform inside the predicate, then the map
  "lazycapture=3 3 4 5 100", // stage closures capture their own locals; the closure PARAMETER shadows the outer x
  "lazycapture-map=23", // a captured offset rides the map stage
  "lazymap-two=7|5", // TWO `.map` stages: row -> key -> text, the filter still on the raw row
  "lazymap-onto=2:6", // a `.map` composed onto a `.map`'d view: double then stringify
  "lazyandthen=4 8", // the `.andThen[W]` bind: the Some answers kept, the None dropped
  "lazyandthen-join=2,4", // the bind's answer type changes through the Option stage
  // the lazy producers (1.5): the same fused walk with the answer shaped
  // at the exit, every one beside an eager twin (the JS slice/pair oracle
  // in tools/std-tests-core.test.mjs recomputes the chunk/window/zip/enum/flat lines)
  "lazyenum=0:4 1:2 2:8", // the SURVIVOR indices, never the raw slots (2, 5, 6)
  "lazyenum-eager=0:4 1:2 2:8",
  "lazyenum-take=0:4 1:2", // the take bound rides the indices
  "lazyenum-empty=0",
  "chunk2=3 1|4 1|5 2|8", // runs of survivors, the tail chunk short
  "chunk3=3 1 4|1 5 2|8",
  "chunk-empty=0",
  "chunk-zero=0", // no chunk of size zero, never a trap
  "chunk-neg=0",
  "chunk-filter=4 2|8", // the SURVIVORS group, never the raw slots
  "chunk-take=4 2", // take ends the stream mid-run
  "chunk-eager=3 1|4 1|5 2|8", // collect-then-slice twin
  "win2=3 1|1 4|4 1|1 5|5 2|2 8", // survivors - n + 1 windows
  "win3=3 1 4|1 4 1|4 1 5|1 5 2|5 2 8",
  "win-n=0", // fewer survivors than n: no window, not a short one
  "win-zero=0",
  "win-neg=0",
  "win-filter=4 2|2 8",
  "win-eager=3 1|1 4|4 1|1 5|5 2|2 8",
  "win-reuse=true 6", // stateless per run: the same view value answers twice
  "lazychain=4 2 8 9 7", // arrays.concat's law at the exit
  "lazychain-eager=4 2 8 9 7",
  "lazychain-take=4 2 9 7", // the tail rides whole past the take bound
  "lazychain-empty=9 7",
  "lazyzip=4:a 2:b 8:c", // the k-th SURVIVOR takes ys[k], not the raw slot
  "lazyzip-eager=4:a 2:b 8:c", // arrays.zip twin over materialized arrays
  "lazyzip-short=4:x", // the shorter side ends the walk
  "lazyzip-empty=0",
  "lazyzip-take=4:a 2:b",
  "lazyflat=1 2 3 4", // the empty piece contributes nothing
  "lazyflat-eager=1 2 3 4", // arrays.flatten twin
  "lazyflat-take=1 2 3", // take bounds the PIECES, not the inner elements
  "lazyflat-empty=0",
  "lazyflat-filter=1 2", // a filter on the pieces selects whole rows
  // the free producers' inference pins: every parameter unifies from the
  // call alone, no annotation anywhere (the driver spells them bare)
  "zipinfer-map=30:a 10:b 40:c 10:d",
  "zipinfer-relazy=5 3 9",
  "zipinfer-nested=4:9 2:7",
  "zipinfer-deep=3 3 a",
  "zipinfer-generic=4:1 2:2",
  "flatinfer-map=3 4 1 2 4 5 1 2 5 6 2 3 8 9",
  "flatinfer-chain=4 5 2 3",
  "flatinfer-zip=4 1 2 1 8 1",
  "flatinfer-generic=10 20 30",
  // andThen's option stage: None drops, Some unwraps, the earlier stages
  // ride ahead, take bounds the survivors (the same legs the core suite
  // pins — this table was missing them since the andThen edge pins landed)
  "lazyandthen=2 1 4",
  "lazyandthen-empty=",
  "lazyandthen-none=",
  "lazyandthen-map=1 2 3 4",
  "lazyandthen-take=2 1",
  "producer-input=3 1 4 1 5 2 8", // the root untouched by every producer
];

// showcase/mathpaper pins: the pipeline driver's whole stdout (golden
// parses, positioned refusals, the layout laws, the SVG checksums), the
// golden SVG driver's byte-stable snippet, and the site-formulas
// driver's stdout (six @@-marked formulas, each a one-line standalone
// <svg> — the same bytes the site build re-renders at build time).

const MATHPAPER_PIPELINE_OUT = "g00 ok nodes=2 asc=0.48 desc=0.0 wid=0.5420480000000001\ng01 ok nodes=4 asc=0.97 desc=0.0 wid=0.9520480000000001\ng02 ok nodes=4 asc=0.48 desc=0.534 wid=0.8413164000000002\ng03 ok nodes=10 asc=0.984 desc=0.59 wid=1.9647608444444447\ng04 ok nodes=4 asc=0.72 desc=0.0 wid=2.0536691429981024\ng05 ok nodes=4 asc=0.72 desc=0.0 wid=2.0536691429981024\ng06 ok nodes=6 asc=0.8625 desc=0.6024999999999999 wid=0.7671766985536581\ng07 ok nodes=10 asc=1.1025 desc=0.6024999999999999 wid=2.316041217085017\ng08 ok nodes=4 asc=0.605 desc=0.05 wid=1.042048\ng09 ok nodes=10 asc=1.095 desc=0.25 wid=3.3685404444444447\ng10 ok nodes=18 asc=1.7675 desc=0.5824999999999999 wid=6.243815058636778\ng11 ok nodes=4 asc=0.72 desc=0.04000000000000001 wid=1.44\ng12 ok nodes=4 asc=0.7 desc=0.0 wid=1.8300000000000003\ng13 ok nodes=7 asc=0.9688443344013271 desc=0.0 wid=3.354948328196128\ng14 ok nodes=10 asc=0.9119467667297145 desc=0.0 wid=4.204978374236306\ng15 ok nodes=12 asc=1.1099999999999999 desc=0.0 wid=6.811421356237309\ng16 ok nodes=15 asc=1.0025 desc=0.5875062532608285 wid=6.177814933333333\ng17 ok nodes=12 asc=1.2075 desc=0.6893 wid=4.358645777777778\ng18 ok nodes=17 asc=0.97 desc=0.59 wid=7.206894789665427\ng19 ok nodes=8 asc=0.72 desc=0.59 wid=4.6485404444444445\ng20 ok nodes=6 asc=0.72 desc=0.0 wid=3.3616383600831194\ng21 ok nodes=6 asc=0.7 desc=0.05 wid=7.197578594223056\ne00 expected '{' after \\frac @8\ne01 second superscript on the same base @3\ne02 expected '}' @2\ne03 unknown command 'foo' @1\ne04 unexpected character '~' @2\ne05 expected an argument after \\sqrt @5\ne06 expected an argument @2\ne07 unexpected '}' @0\ne08 expected command name @2\ne09 second subscript on the same base @3\nF1 true\nF2 true\nF3 true\nS+ true\nS- true\nSS true\nQ true true\nB01 true\nB02 true\nB03 true\nB04 true\nSP1 true\nSP2 true\nSP3 true\nSP4 true\nSVG1 len=1222 crc32=41703d12\nSVG2 len=2918 crc32=12e15237\n";
const MATHPAPER_GOLDEN_SVG_OUT = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 359.49 120.88\" width=\"359.49\" height=\"120.88\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"5.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><g><path d=\"M21.00 108.88L35.88 38.88\"/><path d=\"M35.88 38.88L76.88 38.88\"/><path d=\"M28.65 72.88L61.65 72.88\"/><path d=\"M21.00 108.88L62.00 108.88\"/></g><g><path d=\"M117.66 89.88L155.66 89.88\"/><path d=\"M117.66 77.88L155.66 77.88\"/></g><g><path d=\"M198.44 108.88L208.64 60.88\"/><path d=\"M203.97 82.88L207.28 76.16L210.79 70.66L214.47 66.38L218.34 63.33L222.40 61.50L226.64 60.88L226.64 60.88L216.44 108.88L221.97 82.88L225.28 76.16L228.79 70.66L232.47 66.38L236.34 63.33L240.40 61.50L244.64 60.88L244.64 60.88L234.44 108.88\"/></g><g><path d=\"M299.49 67.91L295.67 63.72L290.65 61.35L284.86 61.00L278.81 62.71L273.00 66.33L267.95 71.55L264.09 77.92L261.74 84.88L261.12 91.85L262.28 98.22L265.11 103.44L269.38 107.06L274.71 108.77L280.64 108.42L286.67 106.05L292.28 101.85\"/></g><g><path d=\"M316.47 18.30L318.70 15.69L321.59 13.69L324.97 12.43L328.59 12.00L332.22 12.43L335.59 13.69L338.49 15.69L340.72 18.30L342.12 21.34L342.59 24.60L342.12 27.86L340.72 30.90L340.70 28.94L315.99 61.00L315.99 61.00L341.19 61.00\"/></g></svg>\n";
const MATHPAPER_SITE_OUT = "@@E = mc^2\n<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 359.49 120.88\" width=\"359.49\" height=\"120.88\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"5.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><g><path d=\"M21.00 108.88L35.88 38.88\"/><path d=\"M35.88 38.88L76.88 38.88\"/><path d=\"M28.65 72.88L61.65 72.88\"/><path d=\"M21.00 108.88L62.00 108.88\"/></g><g><path d=\"M117.66 89.88L155.66 89.88\"/><path d=\"M117.66 77.88L155.66 77.88\"/></g><g><path d=\"M198.44 108.88L208.64 60.88\"/><path d=\"M203.97 82.88L207.28 76.16L210.79 70.66L214.47 66.38L218.34 63.33L222.40 61.50L226.64 60.88L226.64 60.88L216.44 108.88L221.97 82.88L225.28 76.16L228.79 70.66L232.47 66.38L236.34 63.33L240.40 61.50L244.64 60.88L244.64 60.88L234.44 108.88\"/></g><g><path d=\"M299.49 67.91L295.67 63.72L290.65 61.35L284.86 61.00L278.81 62.71L273.00 66.33L267.95 71.55L264.09 77.92L261.74 84.88L261.12 91.85L262.28 98.22L265.11 103.44L269.38 107.06L274.71 108.77L280.64 108.42L286.67 106.05L292.28 101.85\"/></g><g><path d=\"M316.47 18.30L318.70 15.69L321.59 13.69L324.97 12.43L328.59 12.00L332.22 12.43L335.59 13.69L338.49 15.69L340.72 18.30L342.12 21.34L342.59 24.60L342.12 27.86L340.72 30.90L340.70 28.94L315.99 61.00L315.99 61.00L341.19 61.00\"/></g></svg>\n@@x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}\n<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 809.14 259.00\" width=\"809.14\" height=\"259.00\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"5.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><g><path d=\"M27.20 140.75L49.00 188.75\"/><path d=\"M59.20 140.75L17.00 188.75\"/></g><g><path d=\"M99.98 169.75L137.98 169.75\"/><path d=\"M99.98 157.75L137.98 157.75\"/></g><g><path d=\"M188.76 120.50L226.76 120.50\"/></g><g><path d=\"M241.76 145.50L257.07 73.50\"/><path d=\"M256.12 106.07L252.36 111.83L249.67 118.37L248.28 125.15L248.30 131.64L249.72 137.32L252.43 141.74L256.21 144.54L260.76 145.50L265.72 144.54L270.69 141.74L275.28 137.32L279.11 131.64L281.89 125.15L283.38 118.37L283.48 111.83L282.17 106.07\"/></g><g><path d=\"M337.70 131.50L337.70 97.50\"/><path d=\"M320.70 114.50L354.70 114.50\"/><path d=\"M320.70 139.50L354.70 139.50\"/></g><path d=\"M383.92 74.55L388.92 74.55L399.92 150.50L419.92 16.50\"/><g><path d=\"M427.92 145.50L443.23 73.50\"/><path d=\"M442.28 106.07L438.52 111.83L435.84 118.37L434.45 125.15L434.46 131.64L435.88 137.32L438.59 141.74L442.37 144.54L446.92 145.50L451.88 144.54L456.86 141.74L461.44 137.32L465.28 131.64L468.05 125.15L469.55 118.37L469.64 111.83L468.33 106.07\"/></g><g><path d=\"M486.62 30.80L488.84 28.19L491.74 26.19L495.12 24.93L498.74 24.50L502.36 24.93L505.74 26.19L508.64 28.19L510.86 30.80L512.26 33.84L512.74 37.10L512.26 40.36L510.86 43.40L510.85 41.44L486.14 73.50L486.14 73.50L511.34 73.50\"/></g><g><path d=\"M545.86 120.50L583.86 120.50\"/></g><g><path d=\"M649.08 75.50L616.08 123.50\"/><path d=\"M616.08 123.50L658.08 123.50\"/><path d=\"M649.08 75.50L649.08 145.50\"/></g><g><path d=\"M706.19 121.50L706.85 112.32L704.82 104.53L700.41 99.33L694.29 97.50L687.40 99.33L680.77 104.53L675.43 112.32L672.19 121.50L671.53 130.68L673.56 138.47L677.97 143.67L684.08 145.50L690.98 143.67L697.60 138.47L702.94 130.68L706.19 121.50\"/><path d=\"M701.08 145.50L711.29 97.50\"/></g><g><path d=\"M766.14 104.53L762.32 100.33L757.30 97.96L751.51 97.62L745.45 99.33L739.65 102.95L734.60 108.17L730.73 114.53L728.39 121.50L727.77 128.47L728.93 134.83L731.76 140.05L736.02 143.67L741.35 145.38L747.29 145.04L753.32 142.67L758.93 138.47\"/></g><path d=\"M419.92 12.00L787.14 12.00L787.14 16.50L419.92 16.50Z\" fill=\"currentColor\" stroke=\"none\"/><g><path d=\"M439.03 186.00L442.21 182.27L446.35 179.41L451.17 177.61L456.35 177.00L461.53 177.61L466.35 179.41L470.49 182.27L473.67 186.00L475.67 190.34L476.35 195.00L475.67 199.66L473.67 204.00L473.65 201.20L438.35 247.00L438.35 247.00L474.35 247.00\"/></g><g><path d=\"M524.45 223.00L525.11 213.82L523.08 206.03L518.67 200.83L512.55 199.00L505.66 200.83L499.04 206.03L493.70 213.82L490.45 223.00L489.79 232.18L491.82 239.97L496.23 245.17L502.35 247.00L509.24 245.17L515.86 239.97L521.20 232.18L524.45 223.00\"/><path d=\"M519.35 247.00L529.55 199.00\"/></g><path d=\"M176.76 161.50L793.14 161.50L793.14 166.00L176.76 166.00Z\" fill=\"currentColor\" stroke=\"none\"/></svg>\n@@T = 2\\pi\\sqrt{\\frac{L}{g}}\n<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 459.86 213.68\" width=\"459.86\" height=\"213.68\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"5.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><g><path d=\"M30.88 62.75L82.88 62.75\"/><path d=\"M56.88 62.75L42.00 132.75\"/></g><g><path d=\"M123.66 113.75L161.66 113.75\"/><path d=\"M123.66 101.75L161.66 101.75\"/></g><g><path d=\"M202.12 71.75L205.30 68.02L209.44 65.16L214.26 63.36L219.44 62.75L224.61 63.36L229.44 65.16L233.58 68.02L236.76 71.75L238.76 76.09L239.44 80.75L238.76 85.41L236.76 89.75L236.74 86.95L201.44 132.75L201.44 132.75L237.44 132.75\"/></g><g><path d=\"M250.44 88.75L252.72 87.96L255.88 86.75L259.63 85.38L263.66 84.08L267.69 83.13L271.44 82.75L275.18 83.13L279.22 84.08L283.25 85.38L286.99 86.75L290.15 87.96L292.44 88.75\"/><path d=\"M256.44 86.75L256.44 132.75\"/><path d=\"M286.44 86.75L286.44 132.75\"/></g><path d=\"M321.66 68.81L326.66 68.81L337.66 201.68L357.66 16.50\"/><g><path d=\"M393.14 24.50L378.26 94.50\"/><path d=\"M378.26 94.50L416.26 94.50\"/></g><g><path d=\"M411.76 145.00L412.42 135.82L410.39 128.03L405.98 122.83L399.86 121.00L392.97 122.83L386.35 128.03L381.01 135.82L377.76 145.00L377.10 154.18L379.13 161.97L383.54 167.17L389.66 169.00L396.55 167.17L403.18 161.97L408.52 154.18L411.76 145.00\"/><path d=\"M416.86 121.00L403.68 183.00\"/><path d=\"M403.68 183.00L403.03 184.99L402.18 187.94L401.08 191.18L399.68 194.09L397.92 196.00L395.46 196.68L392.32 196.56L389.04 196.00L386.14 195.36L384.13 195.00\"/></g><path d=\"M361.66 105.50L429.86 105.50L429.86 110.00L361.66 110.00Z\" fill=\"currentColor\" stroke=\"none\"/><path d=\"M357.66 12.00L447.86 12.00L447.86 16.50L357.66 16.50Z\" fill=\"currentColor\" stroke=\"none\"/></svg>\n@@\\sin^2 \\theta + \\cos^2 \\theta = 1\n<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 705.14 135.00\" width=\"705.14\" height=\"135.00\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"5.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><g><path d=\"M49.00 81.00L47.64 80.10L45.81 78.71L43.62 77.08L41.22 75.45L38.72 74.06L36.27 73.16L34.00 73.00L31.59 73.65L28.84 74.91L26.00 76.64L23.33 78.67L21.10 80.84L19.57 83.01L19.00 85.00L19.56 86.90L21.07 88.85L23.28 90.86L25.93 92.90L28.77 94.94L31.54 96.98L34.00 99.00L36.53 101.03L39.49 103.12L42.57 105.21L45.47 107.28L47.88 109.29L49.49 111.21L50.00 113.00L49.06 114.73L46.81 116.44L43.72 118.09L40.24 119.62L36.82 120.99L33.92 122.13L32.00 123.00\"/></g><g><path d=\"M71.00 123.00L71.00 75.00\"/><path d=\"M69.00 61.00L73.00 61.00\"/></g><g><path d=\"M90.00 123.00L90.00 75.00\"/><path d=\"M90.00 97.00L91.94 90.28L94.44 84.78L97.50 80.50L101.11 77.44L105.28 75.61L110.00 75.00L110.00 75.00L110.00 123.00\"/></g><g><path d=\"M126.98 18.30L129.20 15.69L132.10 13.69L135.48 12.43L139.10 12.00L142.72 12.43L146.10 13.69L149.00 15.69L151.22 18.30L152.62 21.34L153.10 24.60L152.62 27.86L151.22 30.90L151.21 28.94L126.50 61.00L126.50 61.00L151.70 61.00\"/></g><g><path d=\"M201.00 88.00L199.55 75.37L195.44 64.67L189.27 57.51L182.00 55.00L174.73 57.51L168.56 64.67L164.45 75.37L163.00 88.00L164.45 100.63L168.56 111.33L174.73 118.49L182.00 121.00L189.27 118.49L195.44 111.33L199.55 100.63L201.00 88.00\"/><path d=\"M164.00 88.00L200.00 88.00\"/></g><g><path d=\"M255.22 117.00L255.22 79.00\"/><path d=\"M236.22 98.00L274.22 98.00\"/></g><g><path d=\"M342.59 82.03L337.87 77.83L332.35 75.46L326.48 75.12L320.79 76.83L315.76 80.45L311.82 85.67L309.31 92.03L308.44 99.00L309.31 105.97L311.82 112.33L315.76 117.55L320.79 121.17L326.48 122.88L332.35 122.54L337.87 120.17L342.59 115.97\"/></g><g><path d=\"M395.59 99.00L394.38 90.79L390.91 83.57L385.59 78.22L379.06 75.36L372.11 75.36L365.59 78.22L360.27 83.57L356.79 90.79L355.59 99.00L356.79 107.21L360.27 114.43L365.59 119.78L372.11 122.64L379.06 122.64L385.59 119.78L390.91 114.43L394.38 107.21L395.59 99.00\"/></g><g><path d=\"M441.59 81.00L440.23 80.10L438.39 78.71L436.21 77.08L433.80 75.45L431.31 74.06L428.86 73.16L426.59 73.00L424.18 73.65L421.43 74.91L418.58 76.64L415.92 78.67L413.69 80.84L412.16 83.01L411.59 85.00L412.15 86.90L413.66 88.85L415.86 90.86L418.51 92.90L421.35 94.94L424.13 96.98L426.59 99.00L429.12 101.03L432.08 103.12L435.16 105.21L438.06 107.28L440.46 109.29L442.08 111.21L442.59 113.00L441.64 114.73L439.40 116.44L436.31 118.09L432.83 119.62L429.41 120.99L426.51 122.13L424.59 123.00\"/></g><g><path d=\"M459.56 30.30L461.79 27.69L464.69 25.69L468.06 24.43L471.69 24.00L475.31 24.43L478.69 25.69L481.59 27.69L483.81 30.30L485.21 33.34L485.69 36.60L485.21 39.86L483.81 42.90L483.80 40.94L459.09 73.00L459.09 73.00L484.29 73.00\"/></g><g><path d=\"M533.59 88.00L532.14 75.37L528.02 64.67L521.86 57.51L514.59 55.00L507.32 57.51L501.15 64.67L497.03 75.37L495.59 88.00L497.03 100.63L501.15 111.33L507.32 118.49L514.59 121.00L521.86 118.49L528.02 111.33L532.14 100.63L533.59 88.00\"/><path d=\"M496.59 88.00L532.59 88.00\"/></g><g><path d=\"M574.36 104.00L612.36 104.00\"/><path d=\"M574.36 92.00L612.36 92.00\"/></g><g><path d=\"M653.14 67.00L669.14 53.00\"/><path d=\"M669.14 53.00L669.14 123.00\"/><path d=\"M652.14 123.00L686.14 123.00\"/></g></svg>\n@@\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1\n<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 641.78 183.00\" width=\"641.78\" height=\"183.00\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"5.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><g><path d=\"M24.00 112.25L24.00 40.25\"/></g><g><path d=\"M45.00 112.25L45.00 64.25\"/><path d=\"M43.00 50.25L47.00 50.25\"/></g><g><path d=\"M64.00 112.25L64.00 64.25\"/><path d=\"M64.00 86.25L65.89 79.53L68.22 74.03L71.00 69.75L74.22 66.69L77.89 64.86L82.00 64.25L82.00 64.25L82.00 112.25L82.00 86.25L83.89 79.53L86.22 74.03L89.00 69.75L92.22 66.69L95.89 64.86L100.00 64.25L100.00 64.25L100.00 112.25\"/></g><g><path d=\"M123.64 137.40L138.90 171.00\"/><path d=\"M146.04 137.40L116.50 171.00\"/></g><g><path d=\"M181.52 153.50L209.52 153.50\"/><path d=\"M201.12 145.10L209.52 153.50\"/><path d=\"M201.12 161.90L209.52 153.50\"/></g><g><path d=\"M270.90 146.50L270.36 139.60L268.79 133.25L266.31 127.98L263.12 124.21L259.49 122.25L255.71 122.25L252.07 124.21L248.89 127.98L246.41 133.25L244.84 139.60L244.30 146.50L244.84 153.40L246.41 159.75L248.89 165.02L252.07 168.79L255.71 170.75L259.49 170.75L263.12 168.79L266.31 165.02L268.79 159.75L270.36 153.40L270.90 146.50\"/></g><g><path d=\"M345.02 32.00L343.67 31.10L341.83 29.71L339.64 28.08L337.24 26.45L334.74 25.06L332.30 24.16L330.02 24.00L327.62 24.65L324.86 25.91L322.02 27.64L319.35 29.67L317.12 31.84L315.59 34.01L315.02 36.00L315.58 37.90L317.09 39.85L319.30 41.86L321.95 43.90L324.79 45.94L327.56 47.98L330.02 50.00L332.55 52.03L335.51 54.12L338.59 56.21L341.49 58.28L343.90 60.29L345.51 62.21L346.02 64.00L345.08 65.73L342.83 67.44L339.74 69.09L336.26 70.62L332.84 71.99L329.95 73.13L328.02 74.00\"/></g><g><path d=\"M367.02 74.00L367.02 26.00\"/><path d=\"M365.02 12.00L369.02 12.00\"/></g><g><path d=\"M386.02 74.00L386.02 26.00\"/><path d=\"M386.02 48.00L387.97 41.28L390.47 35.78L393.52 31.50L397.13 28.44L401.30 26.61L406.02 26.00L406.02 26.00L406.02 74.00\"/></g><g><path d=\"M428.23 26.00L450.02 74.00\"/><path d=\"M460.23 26.00L418.02 74.00\"/></g><g><path d=\"M375.73 100.50L397.52 148.50\"/><path d=\"M407.73 100.50L365.52 148.50\"/></g><path d=\"M302.02 85.00L473.23 85.00L473.23 89.50L302.02 89.50Z\" fill=\"currentColor\" stroke=\"none\"/><g><path d=\"M511.00 93.25L549.00 93.25\"/><path d=\"M511.00 81.25L549.00 81.25\"/></g><g><path d=\"M589.78 56.25L605.78 42.25\"/><path d=\"M605.78 42.25L605.78 112.25\"/><path d=\"M588.78 112.25L622.78 112.25\"/></g></svg>\n@@e^{i\\pi} + 1 = 0\n<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 444.50 115.19\" width=\"444.50\" height=\"115.19\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"5.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><g><path d=\"M62.47 77.10L62.43 69.29L60.08 62.60L55.69 57.79L49.77 55.40L42.98 55.71L36.09 58.68L29.88 63.97L25.05 70.99L22.16 78.93L21.52 86.91L23.22 94.01L27.05 99.44L32.59 102.57L39.21 103.05L46.15 100.83L52.64 96.17\"/><path d=\"M23.10 79.19L61.10 79.19\"/></g><g><path d=\"M83.87 55.40L91.01 21.80\"/><path d=\"M91.70 12.00L94.50 12.00\"/></g><g><path d=\"M102.20 24.60L103.80 24.05L106.01 23.20L108.63 22.24L111.45 21.33L114.28 20.66L116.90 20.40L119.52 20.66L122.34 21.33L125.17 22.24L127.79 23.20L130.00 24.05L131.60 24.60\"/><path d=\"M106.40 23.20L106.40 55.40\"/><path d=\"M127.40 23.20L127.40 55.40\"/></g><g><path d=\"M183.72 97.19L183.72 59.19\"/><path d=\"M164.72 78.19L202.72 78.19\"/></g><g><path d=\"M237.94 47.19L253.94 33.19\"/><path d=\"M253.94 33.19L253.94 103.19\"/><path d=\"M236.94 103.19L270.94 103.19\"/></g><g><path d=\"M311.72 84.19L349.72 84.19\"/><path d=\"M311.72 72.19L349.72 72.19\"/></g><g><path d=\"M425.50 68.19L424.73 58.33L422.48 49.27L418.94 41.74L414.39 36.36L409.20 33.55L403.79 33.55L398.60 36.36L394.06 41.74L390.51 49.27L388.27 58.33L387.50 68.19L388.27 78.06L390.51 87.12L394.06 94.65L398.60 100.03L403.79 102.84L409.20 102.84L414.39 100.03L418.94 94.65L422.48 87.12L424.73 78.06L425.50 68.19\"/></g></svg>\n";

export const instance = [
  // ---- instance contract: the host-side laws a compiled module obeys ----
  // Re-entry through an EXPORTED pub fn (not main): the same rich call twice
  // on one instance answers identically, ends leak-free each time, and never
  // grows linear memory — the boundary protocol itself is re-entrant.
  ["interop/instance-reentry-rich",
    'pub fn shout(s: string) -> string { s + "!" }\npub fn weigh(b: Bytes) -> i32 { b.len() as i32 }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, pass, passText, readText, expect, live }) => {
        const pages0 = ex.memory.buffer.byteLength;
        for (const round of [1, 2]) {
          const out = readText(ex.shout(passText("héllo → rich")));
          expect(out.text, "héllo → rich!", `shout round-trip on call ${round}`);
          out.free();
          expect(ex.weigh(pass(new Uint8Array([5, 6, 7, 250]), 2)), 4, `weigh on call ${round}`);
          expect(live(), 0, `call ${round} ends leak-free (params released by the module, results by the host)`);
        }
        if (ex.memory.buffer.byteLength !== pages0) {
          throw new Error(`pages grew across the two calls: ${pages0 / 65536} -> ${ex.memory.buffer.byteLength / 65536}`);
        }
        return "twice";
      },
      want: "twice", endLive: 0 }],
  // The trap-then-reuse contract: a TRAP inside an exported call — here a
  // bounds failure on a BAD ARGUMENT the host passed (index 999 into a
  // 3-element Array[byte] parameter) — leaves the instance USABLE: the trap
  // record names kind 1, a DIFFERENT export allocates and returns a fresh
  // string, the trapping export answers again with a good argument, and the
  // heap stays inside one page. What the probe also pins is the cost: each
  // trapped call strands exactly its parameter copy (live +1 per trap), the
  // leak the spec page's "reusable but never pristine" contract describes — a
  // host that needs a clean slate instantiates fresh. A red here means the
  // instance stopped answering or the leak grew per WORKING call — either is
  // a finding, not a probe bug.
  ["interop/trap-then-reuse-usable",
    'pub fn pick(a: Array[byte], i: i32) -> i32 { a.get(i) as i32 }\npub fn fresh(n: i32) -> string { let mut s = "alive"; let mut i = 0; while i < n { s = s + "!"; i += 1; } s }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, pass, readText, expect, free, live }) => {
        const recordKind = () => new DataView(ex.memory.buffer).getUint32(TRAP_RECORD_ADDR, true);
        const pages0 = ex.memory.buffer.byteLength;
        let trapped = 0;
        for (const bad of [999, 55]) {
          try {
            ex.pick(pass(new Uint8Array([1, 2, 3]), 3), bad);
            throw new Error(`call with index ${bad} ran clean — expected a trap`);
          } catch (e) {
            if (String(e).includes("ran clean")) throw e;
            trapped += 1;
            expect(recordKind(), 1, `trap ${bad} writes the kind-1 (index out of bounds) record`);
          }
        }
        expect(trapped, 2, "both bad calls trapped");
        expect(live(), 2, "each trap strands exactly its parameter copy (the RC epilogue never ran)");
        const out = readText(ex.fresh(2));
        expect(out.text, "alive!!", "a different export allocates and answers after the traps");
        out.free();
        expect(ex.pick(pass(new Uint8Array([7, 8, 9]), 3), 0), 7, "the trapping export itself answers again");
        expect(live(), 2, "working calls do not grow the stranded set");
        expect(recordKind(), 0, "a clean export entry cleared the record at its door (the entry law — the trap's own words were read before the door)");
        if (ex.memory.buffer.byteLength !== pages0) {
          throw new Error(`pages grew after the traps: ${pages0 / 65536} -> ${ex.memory.buffer.byteLength / 65536}`);
        }
        return "usable";
      },
      want: "usable", endLive: 2 }],
  // Two instances of one module, instantiated from the SAME bytes in one
  // process: the literal-derived constant answers on both, each instance
  // stamps its own buffer, an unreleased result leaks on ITS instance alone
  // (the live counter is per-instance), and the linear memories are distinct
  // objects — no shared mutable state anywhere.
  ["interop/two-instances-independent",
    'pub fn greet() -> string { "lit-base" + "!" }\npub fn stamp(mut a: Array[byte]) -> i32 { a.set(0, 77); a.get(0) as i32 + a.len() }\nfn main() -> i32 { 0 }\n',
    "INSTANCES",
    { run: (a, b) => {
        const ga = a.readText(a.ex.greet());
        const gb = b.readText(b.ex.greet());
        a.expect(ga.text, "lit-base!", "instance A's literal-derived constant");
        b.expect(gb.text, "lit-base!", "instance B's literal-derived constant");
        ga.free();
        gb.free();
        a.expect(a.ex.stamp(a.pass(new Uint8Array([1, 2, 3]), 3)), 80, "A stamps its own buffer");
        b.expect(b.ex.stamp(b.pass(new Uint8Array([5]), 1)), 78, "B stamps its own buffer, unaffected by A");
        const held = a.ex.greet();
        a.expect(a.live(), 1, "A's held result is live on A");
        b.expect(b.live(), 0, "B's counter never sees A's leak");
        a.free(held);
        a.expect(a.live(), 0, "A releases its own leak");
        a.expect(a.ex.memory !== b.ex.memory, true, "the instances do not share linear memory");
        return "independent";
      },
      want: "independent" }],
  // The empty-import-object claim, production form: a main-less library
  // build (pub fns, default oom) imports NOTHING — WebAssembly.Module.imports()
  // is exactly [] — so it instantiates through the PLAIN engine APIs with the
  // empty import object (no instantiateRho, no WASI shim), exports its pub
  // fns beside memory, the leak counter and the alloc/free pair, and the rich
  // boundary obeys the leak law on the raw instance. This is the "runs on
  // plain wasmtime / empty imports" surface the site's interop page pins.
  ["interop/library-empty-imports",
    'pub fn add(a: i32, b: i32) -> i32 { a + b }\npub fn shout(s: string) -> string { s + "!" }\n',
    "EMPTY-IMPORTS",
    { exports: ["__rho_live_objects", "__rho_trap_leaked", "rho_trap", "__rho_stats_allocs", "__rho_stats_frees", "__rho_stats_live_bytes", "__rho_stats_high_water", "__rho_stats_pages", "__rho_stats_hist", "add", "memory", "rho_abi_alloc", "rho_abi_free", "shout"],
      run: ({ ex, passText, readText, expect, live }) => {
        expect(ex.add(20, 22), 42, "a scalar call on the raw instance");
        const out = readText(ex.shout(passText("wasm")));
        expect(out.text, "wasm!", "a rich call on the raw instance");
        out.free();
        expect(live(), 0, "the raw instance's boundary obeys the leak law");
        return "plain";
      },
      want: "plain" }],
  // Memory config pins: the SAME module built three ways, read through the
  // engine's own memory object. Default auto-fits to one page with NO
  // maximum — the host may grow it, one page at a time. initialPages/maxPages
  // declares [min, max]: the instance starts at min, grows within max, and a
  // grow past max is refused (spec: returns -1; engines may throw) with the
  // buffer byteLength untouched. fixedMemory pins max = min: every growth
  // attempt is refused. main() answers identically on all three.
  ["interop/memory-config",
    'pub fn add(a: i32, b: i32) -> i32 { a + b }\nfn main() -> i32 { add(2, 3) }\n',
    "MEMCFG",
    { capped: { initialPages: 1, maxPages: 3 }, fixed: { fixedMemory: true }, want: 5 }],

  // nn/nn (the unit compiled as a real multi-file project): every probe
  // drives std/tests/nn_api.rho — the matmul claim (square, non-square,
  // 1x1, single row/col, all bit-exact against a naive triple loop, the
  // blocked twin included), the softmax stability claim (huge and tiny
  // logits through the max subtraction), the conv2d claims (valid and
  // same, bit-exact against naive zero-padded loops), and every error
  // path untouched. Each pin also requires the driver to end at zero
  // live objects, so a leaked matmul temp or init matrix goes red here.
  ["nn/matmul-vs-naive", "PROJECT nn", NN_OUT, 0],
  ["nn/softmax-stability", "PROJECT nn", NN_OUT, 0],
  ["nn/conv2d-buffers", "PROJECT nn", NN_OUT, 0],

  // nn/nn's training half (the unit compiled as a real multi-file
  // project): the training-loop probe drives std/tests/nn_train.rho — the
  // seeded XOR run from heInit through trainLoop to convergence, whose
  // params, optimizer moments and gradients all flow through fresh
  // matrices per epoch, so a leaked step temp or stranded Adam state goes
  // red on the zero-live-objects pin — and the conv2dBackward probe pins
  // the same driver for the backward twins (the transpose correlation and
  // the zero-padded flipped-kernel gather) plus the finite-difference
  // line-up that guards them against shape bugs.
  ["nn-train/loop-leakfree", "PROJECT nn_train", NN_TRAIN_OUT, 0],
  ["nn-train/conv2d-backward", "PROJECT nn_train", NN_TRAIN_OUT, 0],

  // ---- V128 (std/simd): the value-type law and the window laws. A V128 is
  // ---- not a heap object, so loops over vectors must end at zero live
  // ---- objects exactly like scalar loops; every heap placement and the
  // ---- host boundary refuse at compile time, loudly.
  // V128 locals through a FIR-shaped loop: splat, per-lane arithmetic,
  // extract, and a window load/store over a locally built array — the whole
  // loop must end leak-free (a V128 never allocates) with the exact sum.
  ["simd/v128-loop-leak-free", 'fn main() -> i32 {\n  let mut xs: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < 32 {\n    xs.push(2.0);\n    i = i + 1;\n  }\n  let n = xs.len();\n  let mut acc = 0.0f32;\n  let mut p = 0;\n  while p < n - 4 {\n    let s = xs.loadF32x4(p).bits();\n    acc = acc + s.f32x4Add(s).f32x4ExtractLane(1);\n    p = p + 1;\n  }\n  let mut q = 0;\n  while q < n - 4 {\n    let s2 = xs.loadF32x4(q).bits();\n    xs.storeF32x4(q, s2.f32x4Mul(s2).asF32x4());\n    q = q + 4;\n  }\n  let k = (7).i32x4Splat().i32x4ReplaceLane(1, 9);\n  let kk = k.i32x4Add(k);\n  let laneSum = kk.i32x4ExtractLane(0) + kk.i32x4ExtractLane(1) + kk.i32x4ExtractLane(3);\n  let accI = acc as i32;\n  let head = xs.get(0) as i32;\n  return accI * 1000 + head * 10 + laneSum;\n}\n', "", 112086],
  ["simd/extern-v128-reject", 'extern "env" fn take(v: V128) -> unit;\nfn main() -> i32 {\n  return 0;\n}\n', "DIAG", { message: "takes a V128 parameter" }],
  // The field layout admits the 16-byte slot: the struct field compiles and
  // the reference-sized Map slot keeps its pointed refusal (the placement
  // law's remaining carriers).
  ["simd/struct-field-carried", 'struct Lane {\n  v: V128\n}\nfn main() -> i32 {\n  let l = Lane { v: (3.0f32).f32x4Splat() };\n  return l.v.f32x4ExtractLane(0) as i32;\n}\n', "", 3],
  ["simd/map-value-reject", 'fn main() -> i32 {\n  let m: Map[i32, V128] = Map.new();\n  return 0;\n}\n', "DIAG", { message: "values cannot hold V128" }],
  // Array and Bytes window bounds: trap parity with element access — same
  // trap kind, the failing index and the length in the record.
  ["simd/window-trap-record", 'fn main() -> i32 {\n  let mut xs: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < 8 {\n    xs.push(1.0);\n    i = i + 1;\n  }\n  let v = xs.loadF32x4(5);\n  return 0;\n}\n', "TRAP-OOB", [5, 8]],
  // The STORE side of the same law (2026 coverage audit): a checked store
  // past the window end records the identical OOB shape its load twin would.
  ["simd/store-window-trap-record", 'fn main() -> i32 {\n  let mut is: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < 8 {\n    is.push(0);\n    i = i + 1;\n  }\n  is.storeI32x4(6, (9).i32x4Splat().asI32x4());\n  return 0;\n}\n', "TRAP-OOB", [6, 8]],
  // A NEGATIVE window index cannot slip past `idx + width <= len`: the
  // check compares unsigned, so the record carries the signed -2 against
  // the length, exactly like element access.
  ["simd/window-negative-trap", 'fn main() -> i32 {\n  let mut xs: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < 8 {\n    xs.push(1.0);\n    i = i + 1;\n  }\n  let neg = 0 - 2;\n  let v = xs.loadF32x4(neg);\n  return 0;\n}\n', "TRAP-OOB", [-2, 8]],
  // Bytes windows carry NO alignment requirement: a 16-byte window at odd
  // byte indexes (5 and 9) stores and reads back bit-exactly, Unchecked
  // spellings included. 1.5f32 = 0x3FC00000 (little-endian word 1069547520,
  // /1024 = 1044480); 16909060 = 0x01020304. The compose is
  // 1044480 + 16909060 + 1*2 + 16909060 = 34862602.
  ["simd/bytes-unaligned-window", 'fn main() -> i32 {\n  let mut bs = Bytes.new();\n  let mut i = 0;\n  while i < 32 {\n    bs.push(0);\n    i = i + 1;\n  }\n  bs.storeF32x4(5, (1.5f32).f32x4Splat().asF32x4());\n  bs.storeI32x4(9, (16909060).i32x4Splat().asI32x4());\n  let w5 = bs.get(5) + bs.get(6) as i32 * 256 + bs.get(7) as i32 * 65536 + bs.get(8) as i32 * 16777216;\n  let w9 = bs.get(9) + bs.get(10) as i32 * 256 + bs.get(11) as i32 * 65536 + bs.get(12) as i32 * 16777216;\n  let back = bs.loadF32x4(5).bits().f32x4ExtractLane(0);\n  let iback = bs.loadI32x4Unchecked(9).bits().i32x4ExtractLane(3);\n  w5 / 1024 + w9 + back as i32 * 2 + iback\n}\n', "", 34862602],
  // A length NOT a multiple of 4: the fitting tail window (index 2 on len 6)
  // answers identically through both spellings, and both stores land — the
  // Unchecked spelling is the same access minus the check, not a different
  // access. Lane values: window at 2 = [3,4,5,6] (lane 1 = 4, twice -> 8);
  // the unchecked store of 8s at 0 then the checked store of 7s at 2 leave
  // get(1)=8, get(4)=7 -> 8*100 + 15 = 815.
  ["simd/unchecked-tail-parity", 'fn main() -> i32 {\n  let mut xs: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < 6 {\n    xs.push((i + 1) as f32);\n    i = i + 1;\n  }\n  let checked = xs.loadF32x4(2).bits();\n  let unchecked = xs.loadF32x4Unchecked(2).bits();\n  xs.storeF32x4Unchecked(0, (8.0f32).f32x4Splat().asF32x4());\n  xs.storeF32x4(2, (7.0f32).f32x4Splat().asF32x4());\n  let c = checked.f32x4ExtractLane(1) + unchecked.f32x4ExtractLane(1);\n  let written = xs.get(1) + xs.get(4);\n  (c as i32) * 100 + written as i32\n}\n', "", 815],
  // The pub-EXPORT boundary refuses V128 too (E0300's own raise path,
  // distinct from the extern wording E0301 pins above).
  ["simd/pub-export-v128-reject", "pub fn kern(v: V128) -> V128 { return v; }\nfn main() -> i32 {\n  return 0;\n}\n", "DIAG", { message: "takes a V128 parameter" }],
  // The feature tiers: the SIMD tier's kernel runs clean and
  // leak-free under the default build (the section records the v128 need),
  // and the scalar twin answers the SAME value through the baseline surface
  // — the portable fallback path every optional tier must have. The
  // recording and refusal laws themselves are pinned in
  // packages/compiler/test/features.test.ts and the web glue's probe tests;
  // these two pins own the run-through.
  ["build/features-simd-tier", 'fn main() -> i32 {\n  let v = 2i32.i32x4Splat();\n  let w = v.i32x4Add(v);\n  return w.i32x4ExtractLane(0) + w.i32x4ExtractLane(1);\n}\n', "", 8],
  ["build/features-baseline-fallback", 'fn main() -> i32 {\n  return 2 * 2 + 2 * 2;\n}\n', "", 8],
  // ---- nn/nn's four-lane walks: the differential
  // bit-exactness of the elementwise family, the two SGD steps and
  // denseBackward's db column walk, pinned through the REAL std unit. The
  // grids are LCG non-dyadic f32 with every 13th cell a signed zero and
  // every 17th a NaN, so a reassociation slip, a wrong NaN payload or a
  // lost signed zero turns the probe red. Every probe ends at zero live
  // objects (the standard leak law below).
  // The elementwise family against per-cell scalar twins: a size sweep
  // n = 1..9 exercises every tail remainder (n = 1, 2, 3 stay pure
  // scalar; ofShape refuses a zero dimension), then a 1001-cell grid
  // rides all four ops bit-for-bit. Every comparison is toBits equality —
  // signed zeros and NaN payloads included. Returns the deviation count.
  ["nn/elementwise-vector-bits", "STDDEP " + `import "nn/nn";

fn lcgValue(seed: i32, i: i32) -> f32 {
  let mut state = seed ^ (i * -1640531535 + 12345);
  state = state * 1103515245 + 12345;
  state = state * 1103515245 + 12345;
  let u = state >> 8 & 16777215;
  if i % 17 == 0 {
    0.0 / 0.0
  } else if i % 13 == 0 {
    let zero: f32 = 0.0;
    if u & 1 == 0 {
      zero
    } else {
      -1.0 * zero
    }
  } else {
    u as f32 * 0.00000011920929 - 1.0
  }
}

fn mkArr(n: i32, seed: i32) -> Array[f32] {
  let mut out: Array[f32] = Array.new();
  let mut i = 0;
  while i < n {
    out.push(lcgValue(seed, i));
    i += 1;
  }
  out
}

fn asMat(arr: Array[f32], n: i32) -> nn.Matrix {
  match nn.ofShape(1, n, arr) {
    Ok(m) => m,
    Err(_) => nn.Matrix { rows: 1, cols: 1, data: mkArr(1, 7) },
  }
}

fn cellDev(m: nn.Matrix, a: Array[f32], b: Array[f32], which: i32) -> i32 {
  let mut dev = 0;
  let mut i = 0;
  let k: f32 = 0.7071067811865476;
  while i < m.data.len() {
    let twin = if which == 0 {
      a[i] + b[i]
    } else if which == 1 {
      a[i] - b[i]
    } else if which == 2 {
      a[i] * b[i]
    } else {
      a[i] * k
    };
    if m.data[i].toBits() != twin.toBits() {
      dev += 1;
    }
    i += 1;
  }
  dev
}

fn main() -> i32 {
  let mut dev = 0;
  let mut n = 1;
  while n <= 9 {
    let a = mkArr(n, 123456789);
    let b = mkArr(n, 987654321);
    let ma = asMat(a, n);
    let mb = asMat(b, n);
    match ma.add(mb) {
      Ok(m) => { dev += cellDev(m, a, b, 0); }
      Err(_) => { dev += 1000; }
    }
    match ma.sub(mb) {
      Ok(m) => { dev += cellDev(m, a, b, 1); }
      Err(_) => { dev += 1000; }
    }
    match ma.hadamard(mb) {
      Ok(m) => { dev += cellDev(m, a, b, 2); }
      Err(_) => { dev += 1000; }
    }
    dev += cellDev(ma.scale(0.7071067811865476), a, b, 3);
    n += 1;
  }
  let big = mkArr(1001, 424242424);
  let b2 = mkArr(1001, 987654321);
  let m = asMat(big, 1001);
  let mb = asMat(b2, 1001);
  match m.add(mb) {
    Ok(added) => {
      let mut i = 0;
      while i < 1001 {
        if added.data[i].toBits() != (big[i] + b2[i]).toBits() { dev += 1; }
        i += 1;
      }
    }
    Err(_) => { dev += 1000; }
  }
  dev
}
`, "", 0],
  // The two SGD steps against per-cell scalar twins over the same
  // signed-zero/NaN grid, at a tail shape (9) and a vector+tail shape
  // (1001); momentum's updated-velocity lane feeds the step lane, so the
  // twin restates exactly that order. The replay law rides the same
  // probe: a second momentum run over regenerated inputs must land the
  // identical bits. Returns the deviation count plus a replay mismatch.
  ["nn/sgd-step-vector-bits", "STDDEP " + `import "nn/nn";

fn lcgValue(seed: i32, i: i32) -> f32 {
  let mut state = seed ^ (i * -1640531535 + 12345);
  state = state * 1103515245 + 12345;
  state = state * 1103515245 + 12345;
  let u = state >> 8 & 16777215;
  if i % 17 == 0 {
    0.0 / 0.0
  } else if i % 13 == 0 {
    let zero: f32 = 0.0;
    if u & 1 == 0 {
      zero
    } else {
      -1.0 * zero
    }
  } else {
    u as f32 * 0.00000011920929 - 1.0
  }
}

fn mkArr(n: i32, seed: i32) -> Array[f32] {
  let mut out: Array[f32] = Array.new();
  let mut i = 0;
  while i < n {
    out.push(lcgValue(seed, i));
    i += 1;
  }
  out
}

fn asMat(arr: Array[f32], n: i32) -> nn.Matrix {
  match nn.ofShape(1, n, arr) {
    Ok(m) => m,
    Err(_) => nn.Matrix { rows: 1, cols: 1, data: mkArr(1, 7) },
  }
}

fn sgdDev(n: i32) -> i32 {
  let a = mkArr(n, 123456789);
  let g = mkArr(n, 987654321);
  let v = mkArr(n, 555555555);
  let p = asMat(a, n);
  let pg = asMat(g, n);
  let pv = asMat(v, n);
  let lr: f32 = 0.01;
  let mu: f32 = 0.9;
  let mut dev = 0;
  match p.sgdStep(pg, lr) {
    Ok(out) => {
      let mut i = 0;
      while i < n {
        if out.data[i].toBits() != (a[i] - lr * g[i]).toBits() { dev += 1; }
        i += 1;
      }
    }
    Err(_) => { dev += 1000; }
  }
  match p.sgdMomentumStep(pg, pv, lr, mu) {
    Ok(pair) => {
      let (nextP, nextV) = pair;
      let mut i = 0;
      while i < n {
        let vel = mu * v[i] + g[i];
        if nextV.data[i].toBits() != vel.toBits() { dev += 1; }
        if nextP.data[i].toBits() != (a[i] - lr * vel).toBits() { dev += 1; }
        i += 1;
      }
    }
    Err(_) => { dev += 1000; }
  }
  dev
}

fn main() -> i32 {
  let mut dev = sgdDev(9);
  dev += sgdDev(1001);
  // The replay law: the same seeds through a second momentum step land
  // the identical bits.
  let a = mkArr(1001, 123456789);
  let g = mkArr(1001, 987654321);
  let v = mkArr(1001, 555555555);
  let first = asMat(a, 1001).sgdMomentumStep(asMat(g, 1001), asMat(v, 1001), 0.01, 0.9);
  let second = asMat(a, 1001).sgdMomentumStep(asMat(g, 1001), asMat(v, 1001), 0.01, 0.9);
  match first {
    Ok(f) => {
      match second {
        Ok(s2) => {
          let (fp, fv) = f;
          let (sp, sv) = s2;
          let mut i = 0;
          while i < 1001 {
            if fp.data[i].toBits() != sp.data[i].toBits() || fv.data[i].toBits() != sv.data[i].toBits() {
              dev += 1;
            }
            i += 1;
          }
        }
        Err(_) => { dev += 1000; }
      }
    }
    Err(_) => { dev += 1000; }
  }
  dev
}
`, "", 0],
  // denseBackward's db column walk: each lane accumulates its own column
  // over the ascending rows — the scalar sum law per lane — pinned
  // bit-for-bit against an inline column-sum twin on LCG non-dyadic
  // gradients with signed zeros and NaNs, at a vector+tail width
  // (cols = 7 = 4 + 3) and a pure-scalar-tail width (cols = 3). dW and dX
  // ride matmul's own pinned walk; their shapes are the pin here.
  // Returns the deviation count.
  ["nn/densebackward-db-vector-bits", "STDDEP " + `import "nn/nn";

fn lcgValue(seed: i32, i: i32) -> f32 {
  let mut state = seed ^ (i * -1640531535 + 12345);
  state = state * 1103515245 + 12345;
  state = state * 1103515245 + 12345;
  let u = state >> 8 & 16777215;
  if i % 17 == 0 {
    0.0 / 0.0
  } else if i % 13 == 0 {
    let zero: f32 = 0.0;
    if u & 1 == 0 {
      zero
    } else {
      -1.0 * zero
    }
  } else {
    u as f32 * 0.00000011920929 - 1.0
  }
}

fn mkArr(n: i32, seed: i32) -> Array[f32] {
  let mut out: Array[f32] = Array.new();
  let mut i = 0;
  while i < n {
    out.push(lcgValue(seed, i));
    i += 1;
  }
  out
}

fn asMat(arr: Array[f32], rows: i32, cols: i32) -> nn.Matrix {
  match nn.ofShape(rows, cols, arr) {
    Ok(m) => m,
    Err(_) => nn.Matrix { rows: 1, cols: 1, data: mkArr(1, 7) },
  }
}

fn dbDev(inRows: i32, inCols: i32, outCols: i32, seedBase: i32) -> i32 {
  let input = asMat(mkArr(inRows * inCols, seedBase), inRows, inCols);
  let weights = asMat(mkArr(inCols * outCols, seedBase + 1), inCols, outCols);
  let gradOut = asMat(mkArr(inRows * outCols, seedBase + 2), inRows, outCols);
  let mut dev = 0;
  match input.denseBackward(weights, gradOut) {
    Ok(triple) => {
      let (dW, db, dX) = triple;
      if dW.rows != inCols || dW.cols != outCols { dev += 1000; }
      if dX.rows != inRows || dX.cols != inCols { dev += 1000; }
      if db.len() != outCols { dev += 1000; }
      let g = gradOut.data;
      let mut j = 0;
      while j < outCols {
        let mut acc: f32 = 0.0;
        let mut r = 0;
        while r < inRows {
          acc += g[r * outCols + j];
          r += 1;
        }
        if db[j].toBits() != acc.toBits() { dev += 1; }
        j += 1;
      }
    }
    Err(_) => { dev += 1000; }
  }
  dev
}

fn main() -> i32 {
  let mut dev = dbDev(5, 6, 7, 111111111);
  dev += dbDev(4, 3, 3, 222222222);
  dev += dbDev(1, 5, 8, 333333333);
  dev
}
`, "", 0],

  // std/fmt 1.2's emitter form: fixed(v, decimals) — the exact fixed
  // path's digits with THE SNAP, the law the mathpaper emitter adopted
  // in place of its hand-rolled integer-hundredths formatter. The probe
  // pins the divergence pair side by side (f64's fixed path keeps
  // toFixed's minus over a rounded zero, fixed snaps it), the tie at
  // the cut rounding away BEFORE the snap, the unsigned zeros, the
  // carry, the missing 1e21 exponential cutoff, the clamped 27-decimal
  // top, and the bare specials — every spelling byte-exact, leak-free.
  ["std-law/fmt-fixed-snap-law", "STDDEP " + `import "std/fmt";

fn main() -> i32 {
  let mut f = fmt.spec();
  f.prec = 2;
  println(fmt.f64(0 - 0.001, f));
  println(fmt.fixed(0 - 0.001, 2));
  println(fmt.f64(0 - 1.5, f));
  println(fmt.fixed(0 - 1.5, 2));
  println(fmt.fixed(0 - 0.5, 0));
  println(fmt.fixed(0 - 0.4, 0));
  println(fmt.fixed(0.0, 2));
  println(fmt.fixed(0.0 * -1.0, 2));
  println(fmt.fixed(1234.5678, 2));
  println(fmt.fixed(1e21, 2));
  println(fmt.fixed(3.14159, 0));
  println(fmt.fixed(0.5, 27));
  println(fmt.fixed(0.0 / 0.0, 2));
  println(fmt.fixed(1.0 / 0.0, 2));
  println(fmt.fixed(-1.0 / 0.0, 2));
  0
}
`, "-0.00\n0.00\n-1.50\n-1.50\n-1\n0\n0.00\n0.00\n1234.57\n1000000000000000000000.00\n3\n0.500000000000000000000000000\nnan\ninf\n-inf\n", 0],

  // std/text 1.5's signature law, end to end: the ASCII predicates take
  // `char`, and the byte-scanner shape std/json and the rholex project use
  // converts each peeked byte at the interpretation point with
  // `c as byte as char` — the Latin-1 ride that puts every byte 0..=255
  // on its own code point and lands EOF (-1) on U+00FF. The probe walks
  // one Bytes through the accepted sets AND the boundary characters
  // either side (including a genuine 0xFF byte: indistinguishable from
  // the EOF ride after conversion, and in no accepted set either way),
  // reads one position past the end for the EOF itself, and then the
  // cast-free char path a string's own characters hand over. Every
  // documented answer pinned bit-exactly, leak-free.
  ["std-law/char-predicates-byte-ride", "STDDEP " + `import "std/text";
import "std/bytesio";

fn main() -> i32 {
  // '0' '9' ':' '/' 'a' 'A' \` 0xFF '_' '{' '[' '@' 'G'
  // \\t \\n \\r ' ' \\v \\f — then one past the end: the EOF ride.
  let mut b = Bytes.new();
  b.push(0x30);
  b.push(0x39);
  b.push(0x3A);
  b.push(0x2F);
  b.push(0x61);
  b.push(0x41);
  b.push(0x60);
  b.push(0xFF);
  b.push(0x5F);
  b.push(0x7B);
  b.push(0x5B);
  b.push(0x40);
  b.push(0x47);
  b.push(0x09);
  b.push(0x0A);
  b.push(0x0D);
  b.push(0x20);
  b.push(0x0B);
  b.push(0x0C);
  let mut dg = "";
  let mut al = "";
  let mut hx = "";
  let mut ws = "";
  let mut i = 0;
  while i <= b.len() {
    let c = bytesio.peek(b, i) as byte as char;
    if text.isAsciiDigit(c) { dg += "1"; } else { dg += "0"; }
    if text.isAsciiAlpha(c) { al += "1"; } else { al += "0"; }
    if text.isAsciiHex(c) { hx += "1"; } else { hx += "0"; }
    if text.isAsciiWhitespace(c) { ws += "1"; } else { ws += "0"; }
    i += 1;
  }
  println("dg=\${dg}");
  println("al=\${al}");
  println("hx=\${hx}");
  println("ws=\${ws}");
  // The 1.8 case split and the combined continuation test over the same
  // walk: upper accepts 'A'..'Z' only, lower 'a'..'z' only, alnum is the
  // alpha/digit disjunction (the underscore U+005F is NOT a member).
  let mut up = "";
  let mut lo = "";
  let mut an = "";
  i = 0;
  while i <= b.len() {
    let c = bytesio.peek(b, i) as byte as char;
    if text.isAsciiUpper(c) { up += "1"; } else { up += "0"; }
    if text.isAsciiLower(c) { lo += "1"; } else { lo += "0"; }
    if text.isAsciiAlnum(c) { an += "1"; } else { an += "0"; }
    i += 1;
  }
  println("up=\${up}");
  println("lo=\${lo}");
  println("an=\${an}");
  // The cast-free char path: a string's characters are already chars,
  // no conversion at the call — and the non-ASCII 'é' answers 0.
  let mut sd = "";
  let mut sa = "";
  for c in "a9:Aé" {
    if text.isAsciiDigit(c) { sd += "1"; } else { sd += "0"; }
    if text.isAsciiAlpha(c) { sa += "1"; } else { sa += "0"; }
  }
  println("cs dg=\${sd}");
  println("cs al=\${sa}");
  0
}
`, "dg=11000000000000000000\nal=00001100000010000000\nhx=11001100000000000000\nws=00000000000001111000\nup=00000100000010000000\nlo=00001000000000000000\nan=11001100000010000000\ncs dg=01000\ncs al=10010\n", 0],

  // std/text 1.6's line breaker end to end: a mixed-script paragraph —
  // Latin words, a CJK stretch, the spaces between — through the real
  // pipeline with a LAMBDA measurer (the light `fn(s) =>` form filling
  // the `(string) -> i32` parameter; the unit itself carries no font
  // dependency, the caller's measure is the law). Width 10 breaks the
  // CJK stretch mid-run while "rho" and "wasm" stay whole; width 3 is
  // the termination law answered live — smaller than one CJK character,
  // every chunk its own line (the honest greedy overflow), no loop.
  // Each line answers trailing-space-free, and the leak counter reads
  // zero after main().
  ["std-law/text-linebreak-mixed-script", "STDDEP " + `import "std/text";

fn main() -> i32 {
  let paragraph = "rho はコンパイラで wasm を出力する";
  // One column per character, the caller's measurer spelled inline.
  println(text.join(text.lineBreaks(paragraph, 10, fn(s) => s.charsCount()), "|"));
  // The termination law: a width smaller than one CJK character answers
  // the characters, never an infinite loop, chunks may exceed maxWidth.
  println(text.join(text.lineBreaks(paragraph, 3, fn(s) => s.charsCount()), "|"));
  0
}
`, "rho はコンパイラ|で wasm を出力|する\nrho|はコン|パイラ|で|wasm|を出力|する\n", 0],

  // std/text 1.9's literal-seam fill-ins end to end: replaceFirst (the
  // one-splice twin of replaceAll — a `to` containing `from` changes
  // nothing further, an empty needle never splices), splitN (the budget
  // caps the CUTS — the remainder rides WHOLE as the final piece, the
  // degenerate budgets answering no pieces or [s]), splitOnce (the first
  // cut as an Option pair, the empty separator cutting at position 0
  // under indexOf's law) and editDistance (the Levenshtein unit cost law:
  // kitten/sitting's classic 3, the transposition NOT one operation,
  // symmetric, char-indexed, an empty side the other's character count).
  // Every answer pinned bit-exact, leak-free through the real pipeline.
  ["std-law/text-literal-seam-leakfree", "STDDEP " + `import "std/text";

fn show(a: Array[string]) -> string {
  let mut out = "[";
  let mut i = 0;
  while i < a.len() {
    if i > 0 {
      out += ",";
    }
    out += a[i];
    i += 1;
  }
  out + "]"
}

fn main() -> i32 {
  // replaceFirst: one splice, then the scan stops there.
  if text.replaceFirst("a,b,c", ",", ";") != "a;b,c" { return 1; }
  if text.replaceFirst("aaa", "a", "ab") != "abaa" { return 2; }
  if text.replaceFirst("aaa", "aaa", "aaa") != "aaa" { return 3; }
  if text.replaceFirst("rho", "x", "y") != "rho" { return 4; }
  if text.replaceFirst("rho", "", "-") != "rho" { return 5; }
  if text.replaceFirst("héllo", "l", "L") != "héLlo" { return 6; }
  // splitN: the budget caps the cuts, the remainder rides whole.
  if show(text.splitN("a,b,c,d", ",", 3)) != "[a,b,c,d]" { return 7; }
  if show(text.splitN("a,b,c", ",", 2)) != "[a,b,c]" { return 8; }
  if show(text.splitN("a,b,c", ",", 1)) != "[a,b,c]" { return 9; }
  if text.splitN("a,b,c", ",", 0).len() != 0 { return 10; }
  if text.splitN("a,b,c", ",", 0 - 1).len() != 0 { return 11; }
  if show(text.splitN("a,", ",", 2)) != "[a,]" { return 12; }
  if show(text.splitN("abc", "", 2)) != "[abc]" { return 13; }
  // splitOnce: the first cut as a pair; the empty separator cuts at 0.
  match text.splitOnce("k=v=w", "=") {
    Some((k, v)) => {
      if k != "k" || v != "v=w" { return 14; }
    },
    None => { return 14; },
  }
  if text.splitOnce("a,", ",").isNone() { return 15; }
  if text.splitOnce("plain", "").isNone() { return 16; }
  if text.splitOnce("no-sep", "=").isSome() { return 17; }
  if text.splitOnce("", ",").isSome() { return 18; }
  // editDistance: the unit cost law — symmetric, char-indexed, the
  // transposition two operations, the empty side the other's count.
  if text.editDistance("kitten", "sitting") != 3 { return 19; }
  if text.editDistance("sitting", "kitten") != 3 { return 20; }
  if text.editDistance("ab", "ba") != 2 { return 21; }
  if text.editDistance("", "abc") != 3 { return 22; }
  if text.editDistance("héllo", "héllo") != 0 { return 23; }
  if text.editDistance("漢字テスト", "漢字トスト") != 1 { return 24; }
  0
}
`, "", 0],

  // std/parse's ParseErr.pos law, end to end: a shape error names the
  // offending character ("12x" stops at 2), and a range error names the
  // digit that crossed the limit — the first digit whose consumption left
  // no representable value ("2147483648" stops at the last digit, 9; the
  // 20-nines run stops at its 19th nine, 18, so the junk after it is never
  // examined). Float overflow is a value (±inf), not an error, so no pos
  // exists there. Every position pinned byte-exact, a 3300-call corpus
  // churn through parseI32/parseI64/parseF64 leak-checked to zero live
  // objects.
  ["std-law/parse-error-positions-leakfree", "STDDEP " + `import "std/parse";

fn at(r: Result[i32, parse.ParseErr]) -> string {
  match r {
    Ok(v) => "ok \${v}",
    Err(e) => "\${e.msg}@\${e.pos}",
  }
}

fn at64(r: Result[i64, parse.ParseErr]) -> string {
  match r {
    Ok(v) => "ok \${v}",
    Err(e) => "\${e.msg}@\${e.pos}",
  }
}

fn main() -> i32 {
  // Shape baseline: the offending character's index.
  println(at(parse.parseI32("12x")));
  // Range errors name the digit that crossed the limit.
  println(at(parse.parseI32("2147483648")));
  println(at(parse.parseI32("-2147483649")));
  println(at(parse.parseI32("-80000001", 16)));
  println(at64(parse.parseI64("9223372036854775808")));
  println(at64(parse.parseI64("-9223372036854775809")));
  println(at64(parse.parseI64("ffffffffffffffff", 16)));
  // Mid-run overflow: the scan stops at the crossing digit; the digits
  // after it, and any junk following them, are never examined.
  println(at64(parse.parseI64("99999999999999999999")));
  println(at64(parse.parseI64("99999999999999999999x")));
  // Shape errors keep their positions.
  println(at(parse.parseI32("")));
  println(at(parse.parseI32("+")));
  println(at(parse.parseI32("ffg", 16)));
  // Float overflow is a value, not an error: no pos exists.
  match parse.parseF64("1e999") {
    Ok(v) => println("ok \${v}"),
    Err(e) => println("err \${e.msg}@\${e.pos}"),
  }
  // The leak-law churn: a corpus through the whole conversion surface.
  let mut corpus: Array[string] = Array.new();
  corpus.push("0");
  corpus.push("-2147483648");
  corpus.push("2147483647");
  corpus.push("2147483648");
  corpus.push("-2147483649");
  corpus.push("9223372036854775808");
  corpus.push("-9223372036854775809");
  corpus.push("ffffffffffffffff");
  corpus.push("99999999999999999999x");
  corpus.push("12x");
  corpus.push("1e999");
  let mut hits = 0;
  let mut i = 0;
  while i < 300 {
    let mut k = 0;
    while k < corpus.len() {
      if !parse.parseI32(corpus[k]).isOk() {
        hits += 1;
      }
      if !parse.parseI64(corpus[k]).isOk() {
        hits += 1;
      }
      hits += match parse.parseF64(corpus[k]) {
        Ok(v) => {
          if v > 1e308 {
            1
          } else {
            0
          }
        },
        Err(_) => 0,
      };
      k += 1;
    }
    i += 1;
  }
  println("overflow hits \${hits}");
  0
}
`, "invalid digit@2\ninteger out of range@9\ninteger out of range@10\ninteger out of range@8\ninteger out of range@18\ninteger out of range@19\ninteger out of range@15\ninteger out of range@18\ninteger out of range@18\nempty string@0\nno digits@1\ninvalid digit@2\nok inf\noverflow hits 4500\n", 0],

  // std/arrays 1.0 + std/iter 1.0 — the collection-ergonomics additions, end
  // to end through the real multi-file pipeline (PROJECT probes run the
  // drivers under std/tests/ with the on-disk std root). The drivers pin
  // every documented answer and the leak counter reads zero after main();
  // these two probes pin that claim per unit, the way every std unit
  // carries one.
  ["std-law/arrays-unit-surface", "PROJECT arrays", ARRAYS_OUT.join("\n") + "\n", 0],
  ["std-law/iter-unit-surface", "PROJECT iter", ITER_OUT.join("\n") + "\n", 0],

  // std/iter 1.5's lazy producers end to end: enumerate/chunks/windows/
  // chain on the view and the free lazyZip/lazyFlatten where the
  // cross-type walls refuse a method — each one fused walk over the same
  // fields, the survivor counter riding IN the walk (so the same view
  // value answers twice identically) — with the survivor-positional laws
  // pinned: enumerate numbers the survivors (not the raw slots), chunks
  // and windows group what PASSES the filter, the take bound ends the
  // stream mid-run while chain's tail rides whole, zip pairs ys[k] with
  // the k-th survivor and stops at the shorter side, flatten bounds the
  // pieces. The eager twins (arrays.zip/concat/flatten, filter-then-loop)
  // answer element for element the same, and the leak counter reads zero.
  ["std-law/iter-lazy-producers-leakfree", "STDDEP " + `import "std/iter";
import "std/arrays";

fn show(a: Array[i32]) -> string {
  let mut out = "";
  let mut i = 0;
  while i < a.len() {
    if i > 0 {
      out += " ";
    }
    out += "\${a[i]}";
    i += 1;
  }
  out
}

fn isEven(x: i32) -> bool {
  x % 2 == 0
}

fn main() -> i32 {
  let xs: Array[i32] = [3, 1, 4, 1, 5, 2, 8];
  let names: Array[string] = ["a", "b", "c", "d"];
  let mut none: Array[i32] = Array.new();
  let rows: Array[Array[i32]] = [[1, 2], [3], none, [4]];
  let tail: Array[i32] = [9, 7];
  // enumerate: the SURVIVOR indices — 0:4 1:2 2:8, not the raw slots.
  let ps = iter.lazy(xs).filter(isEven).enumerate();
  if ps.len() != 3 || ps[0].0 != 0 || ps[0].1 != 4 || ps[1].0 != 1 || ps[1].1 != 2 || ps[2].0 != 2 || ps[2].1 != 8 {
    return 1;
  }
  if iter.lazy(xs).filter(isEven).take(2).enumerate().len() != 2 { return 2; }
  // chunks of the survivors; the take bound ends the stream mid-run.
  let cs = iter.lazy(xs).filter(isEven).chunks(2);
  if cs.len() != 2 || show(cs[0]) != "4 2" || show(cs[1]) != "8" { return 3; }
  if iter.lazy(xs).filter(isEven).take(2).chunks(2).len() != 1 { return 4; }
  if iter.lazy(xs).chunks(0).len() != 0 { return 5; }
  // windows: survivors - n + 1, none when the chain yields fewer than n.
  if iter.lazy(xs).windows(2).len() != 6 { return 6; }
  if iter.lazy(xs).windows(9).len() != 0 { return 7; }
  if iter.lazy(xs).filter(isEven).windows(2).len() != 2 { return 8; }
  // chain: the tail rides whole past the take bound (concat's law).
  if show(iter.lazy(xs).filter(isEven).take(2).chain(tail)) != "4 2 9 7" { return 9; }
  if show(arrays.concat(iter.filter(xs, isEven), tail))
    != show(iter.lazy(xs).filter(isEven).chain(tail)) { return 10; }
  // zip: survivor-positional, the shorter side ends the walk.
  let zp = iter.lazyZip(iter.lazy(xs).filter(isEven), names);
  if zp.len() != 3 || zp[0].0 != 4 || zp[0].1 != "a" || zp[2].1 != "c" { return 11; }
  if iter.lazyZip(iter.lazy(xs), Array.new[i32]()).len() != 0 { return 12; }
  if iter.lazyZip(iter.lazy(xs).filter(isEven), ["x"]).len() != 1 { return 13; }
  // flatten: the pieces whole, take bounds the PIECES, the empty piece
  // contributes nothing.
  if show(iter.lazyFlatten(iter.lazy(rows))) != "1 2 3 4" { return 14; }
  if show(iter.lazyFlatten(iter.lazy(rows).take(2))) != "1 2 3" { return 15; }
  if show(arrays.flatten(rows)) != show(iter.lazyFlatten(iter.lazy(rows))) { return 16; }
  // The same view value answers twice identically — the counter is the
  // walk's, never a closure cell.
  let reused = iter.lazy(xs).windows(2);
  if reused.len() != reused.len() { return 17; }
  0
}
`, "", 0],

  // showcase/mathpaper — the LaTeX-math-subset typesetter: the pipeline
  // driver (golden parses + positioned refusals + the layout laws), the
  // byte-stable golden SVG, and the site formulas the landing page
  // embeds — each compiled as a real multi-file project, each leak-free.
  ["mathpaper/pipeline-law", "SHOWCASE pipeline_api", MATHPAPER_PIPELINE_OUT, 0],
  ["mathpaper/golden-svg-bytes", "SHOWCASE golden_svg", MATHPAPER_GOLDEN_SVG_OUT, 0],
  ["mathpaper/site-formulas-no-leak", "SHOWCASE site_formulas", MATHPAPER_SITE_OUT, 0],

  // showcase/imgkit — the layered vector-design program: the pipeline
  // driver (the alpha model's exact vectors, the transform order,
  // z-order cover and blend, the gradient's exact bytes, the winding
  // rules, the stroke geometry incl. the round-cap law the sweep fix
  // restored, the cross-render byte-equality against graphics/svg's own
  // renderer, the determinism replay, 16 positioned refusals), the
  // golden checksum line per design (PNG bytes/crc32/xxh64 + the SVG
  // twin's size/checksum), and the site driver's @@-marked base64 PNGs
  // the landing page embeds — each compiled as a real multi-file
  // project, each leak-free.
  ["imgkit/pipeline-law", "SHOWCASE imgkit pipeline_api", "A.quant ok\nA.combine-id ok\nA.combine ok\nA.blend-id ok\nA.blend ok\nA.lerp ok\nA.mid ok\nA.pixel ok\nT.rot-square ok\nT.rot-90 ok\nT.scale ok\nT.trans ok\nT.compose ok\nZ.cover ok\nZ.blend ok\nG.exact ok\nG.dir ok\nW.nonzero ok\nW.evenodd ok\nW.seam ok\nE.area ok\nE.shape ok\nS.band ok\nS.cap ok\nCR true\nDET true\nR.layer a shape needs a layer above it (write 'layer' first) @19 L2\nR.head the scene starts with 'canvas W H', not 'layer' @0 L1\nR.op op out of range (0.0..1.0) @54 L3\nR.dup duplicate attribute 'fill' @51 L3\nR.attr unknown attribute 'fills' (a shape's attrs: fill op rule rot scale trans stroke cap join limit) @38 L3\nR.line unknown line 'circle' (the scene's lines: canvas layer rect ellipse ngon star poly line) @25 L3\nR.hex bad fill: a color is #rgb or #rrggbb @46 L3\nR.openfill an open line takes no fill (a closed path fills nothing) @25 L3\nR.nothing a shape paints nothing: give it 'fill' or 'stroke' @25 L3\nR.ngon ngon n must be at least 3 @36 L3\nR.canvas2 canvas twice (one scene, one canvas) @19 L2\nR.num 'abc' is not a number @30 L3\nR.pair poly wants at least 3 x,y points @30 L3\nR.strokegrad a stroke takes a solid color (the svg subset strokes no gradients) @47 L3\nR.empty the scene has no canvas (start with 'canvas W H') @0 L1\nR.positive rect w and h must be positive @34 L3\n", 0],
  ["imgkit/site-art-no-leak", "SHOWCASE imgkit site_art", "@@nightlaunch 480x680\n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\n@@dunes 640x400\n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\n@@orbit 512x512\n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\n@@kitcard 480x320\niVBORw0KGgoAAAANSUhEUgAAAeAAAAFACAIAAADrqjgsAAAQhUlEQVR4Ae3cyZIc13WAYT8IA2MD6NDONj3IlGHYsmyJEicRJMUJHESR4gCO4iTOFCnJg0y/gB6CW7+EN954y/DCC2/MCO+dXUUkCp3VndWZee85VflFfBstUMmre+8fJ6q78w/+73//G4CEBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZJKF+jb9q4AhAgPoEADrBceQIEGWC88gAINsF54ALMHGoAlgQZISqABkhJogKQEGiApgQZISqABkhJogKQEGiApgQZISqABkhJogKQEGiApgQZISqABkhJogKQEGiApgQZISqABkhJogKQEGiApgQZISqABkhJogKQEGiApgQZISqABkhJogKQEGiApgQZISqABkhJogKQEGiApgQZISqABkhJogKQEGiApgQZISqABkhJogKQEGiApgQZISqABkhJogKTSBfp//us/toJV5GEVecxhFTUJtINoFSlYRR7hGWwJtINoFSlYRR7hGWwJtINoFSlYRR7hGWwJtINoFSlYRR7hGWwJtINoFSlYRR7hGWwJtINoFSlYRR7hGWwJtINoFSdz/Y5rjW1fxW7sRcgqatrWQH919fIhqbYw/ITlXMXXX97e2PZVCPTMV1HTVga6W+ejOIhJVrFM86ptXMWSQM98FTXteKDLVXsOB3Gqp3TrPG2ja+7Fss4lGu1E5RGewdYcAz1JtedwEMd//lFpnjbTNfdiZwJ9296VxuQfO4d7UZNAD6z2HA7imE/eJM1TZbrmXgh0qlUUEp7BlkAPbPQcDuKwzzxpmsdnutperNZ58kbXPFHLOpdo9BzuRU0CnTfQF9995+Lbb114880Lr79x4dXXL7z86t6Lr+w9f33vuZfO/+yFnNdpTJ0HN7paFHYj0Kt1nrzR1VZRVHgGWwKdK9CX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\n", 0],

];

