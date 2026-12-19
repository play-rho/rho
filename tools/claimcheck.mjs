// Final claim-check suite for rho 0.1.x — one probe per language claim.
// Green = claim verified through the REAL pipeline (compile + run + leak check).
// Usage: node claimcheck.mjs [filter]
import { compile, compileProject, formatResult, generateDeclarations, instantiateRho, readRhoAbi, rhoClockGroupFor, TRAP_RECORD_ADDR } from "../packages/compiler/dist/src/index.js";
import { existsSync, readFileSync } from "node:fs";
import { buildFont, toBase64 } from "../std/font/tools/mkfont.mjs";
import { texFontB64, corpus as texCorpus } from "../tools/texfixture.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const claimDir = fileURLToPath(new URL(".", import.meta.url));

// The show/loop-no-leak probe's expected stdout: 100 default-printer lines.
const SHOW_LOOP_OUT = Array.from({ length: 100 }, (_, i) => `P { x: ${i} }`).join("\n") + "\n";

// 2000-arm literal match on a loop-computed scrutinee: the arm chain lowers
// iteratively, so deep matches compile and run (and stay leak-free).
const deepMatchSrc = (() => {
  let s = "fn main() -> i32 {\n  let mut n = 0;\n  for i in 0..3 {\n    n = i;\n  }\n  match n {\n";
  for (let k = 0; k < 2000; k++) s += `    ${k} => ${k},\n`;
  s += "    _ => -1,\n  }\n}\n";
  return s;
})();

// The bounded `{` scan boundary (COLLECTION_LIT_SCAN_LIMIT = 256): a
// parenthesized plus chain of n numbers is 2n+1 tokens, so the `, 3` after
// it lands at token offset 2n+2 from the brace. The scan reads 255 tokens
// after the brace, so n=126 (comma at offset 254) is INSIDE — a set literal
// — and n=127 (comma at 256) is OUTSIDE — the brace reads as a block and
// the comma is a parse error. One padding element flips the meaning.
// std/arrays' driver law table: the exact stdout the arrays probe pins
// (the JS oracle lives in tools/std.test.mjs).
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
  "maxf=2.25",
  "minf=-1",
  "maxf-nan-late=3.5",
  "minf-nan-late=1.5",
  "maxf-nan-first=nan",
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
  "lazymap-two=7|5", // lazyMap through TWO stages: row -> key -> text, the filter still on the raw row
  "lazymap-onto=2:6", // a lazyMap composed onto a fluent `.map`'d view: double then stringify
];

// std/image's driver law table: the exact stdout the image probes pin
// (the JS oracle recomputing every fixture lives in tools/std.test.mjs).
const IMAGE_OUT = [
  "rgb ok 5x5 sum=10272 head=220,4,245,121,248,40,26,11,135,236,165,59",
  "gray ok 4x3 sum=5049",
  "pal ok 5x2 sum=2730 head=250,10,10,10,250,10,10,10,250,40,40,200",
  "ga ok 3x2 sum=2187",
  "rgba ok 4x2 sum=2686",
  "multi ok 4x3 sum=3788",
  "rt=true bytes=true again=true",
  "png len=143 crc=816d116f",
  "pngidat=eAFjiN4myC+ny8TCJmcTtbfKfJLKNoaiJ2Hr43jnWFzxnHQbiGYanWbIumK3LUdpgsKG19cO3trSd3vbRIZTU+KM02ba1exKPqa5IUGgQ2AGAIZiIWs=",
  "palrt=true bytes=true",
  "hand=truetruetruetruetrue",
  "paeth 25,20,40,45,30,20,10,50",
  "ppm=true bytes=true",
  "ppmtxt ok 4x2 sum=2760 head=0,10,20,30,40,50",
  "ppm-magic sig not a ppm file@0",
  "ppm-max uns unsupported ppm maxval 100@10",
  "ppm-short cor truncated ppm raster@11",
  "ppm-long cor trailing data after ppm raster@14",
  "ppm-zero cor bad ppm dimensions@4",
  "ppm-huge cor ppm raster too large@27",
  "gray 76,76,76,149,149,149,29,29,29",
  "crop 4,5,7,8",
  "crop-big args crop rectangle outside the image@0",
  "crop-zero args crop needs a positive size@0",
  "fliph 1,0,3,2 flipv 2,3,0,1",
  "resize ok 4x4 sum=3612 head=0,0,0,25,25,25,75,75,75,100,100,100",
  "resize-zero args resize needs a positive size@0",
  "convid=true",
  "convones head=6,6,6 center=18",
  "convlen args kernel must hold 9 weights@0",
  "nomut=true used=9",
  "e-sig sig bad png signature@1",
  "e-sigshort sig truncated png signature@5",
  "e-crc chunk bad chunk crc@29",
  "e-depth16 uns unsupported bit depth 16@24",
  "e-ctype5 uns unsupported color type 5@25",
  "e-interlace uns interlaced images not supported@28",
  "e-zerodim cor bad image dimensions@16",
  "e-noihdr chunk missing ihdr@20",
  "e-noidat chunk missing idat@45",
  "e-noplte chunk missing plte@74",
  "e-palfirst chunk plte before ihdr@8",
  "e-idatcut cor stored block overruns the input@7",
  "e-lenmatch cor image data length mismatch@33",
  "e-filter cor bad filter type@0",
  "e-palidx cor palette index out of range@5",
  "e-palsuggest ok 2x2 sum=780 head=10,20,30",
  "e-paldup chunk duplicate plte@51",
  "e-palgray uns palette not allowed for this color type@33",
  "e-palsize cor bad palette size@33 cor bad palette size@33 cor bad palette size@33",
  "e-nonconsec chunk non-consecutive idat@84",
  "e-after cor trailing data after iend@74",
  "e-noiend chunk missing iend@62",
  // The alpha laws' exact vectors (the compositor's integer model) and
  // the RGBA surface: the over/plus/erase/flatten laws, the maskOnto
  // soft-coverage write, the decodeRgba fixtures (real zlib streams,
  // alpha kept; the RGB twin stays alpha-blind on the tRNS file), the
  // RGBA encode/decode fixed point, and the RGBA encoder's
  // deterministic constants with its IDAT payload (cross-checked through
  // Node's zlib in tools/std.test.mjs).
  "a-quant 0,255,128,26,102",
  "a-combine 97,97,64,78",
  "a-blend 100,50,105,64,191",
  "rgbafrom 3x3 a=255,255,255",
  "over 227,127,127,255,10,20,30,255",
  "overmis args over needs two same-sized surfaces@0",
  "plus 255,255,255,255,178,178,178,150",
  "plusmis args plus needs two same-sized surfaces@0",
  "erase 10,20,30,127,40,50,60,64 full=0,0 nomut=true",
  "flatten 100,50,25,0,0,0",
  "maskonto 2 0,0,0,0,0,0,0,0,128,0,0,128,255,0,0,255",
  "maskclip 2 0,64,0,64,0,128,0,128",
  "maskset 255,128,255 get=255,0 from=0,0,128,255",
  "maskovermis maskOver needs two same-sized masks",
  "rgba6 ok 3x2 sum=2109 head=255,0,0,255,0,255,0,128,0,0,255,0,10,20,30,255,40,50,60,64,70,80,90,192",
  "paltrns ok 4x2 sum=3256 head=200,10,10,255,10,200,10,128,10,250,10,0,40,40,200,255,40,40,200,255,10,250,10,0,10,200,10,128,200,10,10,255",
  "ga6 ok 3x2 sum=2606",
  "rgb6 ok 5x5 sum=16647 head=220,4,245,255,121,248,40,255",
  "paltrns-rgb ok 4x2 sum=1980",
  "drops 255,0,0,0,255,0 255,0,0,0,128,0",
  "e-trnsdup chunk duplicate trns@65",
  "e-trnsorder chunk trns before plte@33",
  "e-trnszero cor bad trns size@51",
  "e-trnsover cor bad trns size@51",
  "rgbat=true bytes=true",
  "rgbapng len=131 crc=9dc98b60",
  "rgbaidat=eAEBPwDA/wDAgEBAa9ZB7Z8+3VmZMssvvHg0JABv3k0JPny6stq0jvbGjFJqs2YZ5QBJktv/iBCYuPfu5cHUqHzMS5bhDd1MIU8=",
].join("\n") + "\n";

// std/design's driver law table: the exact stdout the design probes pin
// (the JS oracle lives in tools/std.test.mjs — the same 43 lines, one
// per case).
const DESIGN_OUT = [
  "B.normal 105,30,35,255",
  "B.multiply 7,1,2,255",
  "B.screen 203,59,68,255",
  "B.overlay-dark 15,3,4,255",
  "B.difference 190,40,50,255",
  "B.overlay-light 189,145,255,255",
  "B.identity true",
  "B.step true",
  "L.op 100 5 5 128",
  "L.hidden 40 255",
  "L.mismatch layer 1 is 2x2, the stack composites 1x1",
  "T.id 4 true",
  "T.rot90 true",
  "T.singular drawImage needs an invertible transform",
  "T.place true",
  "G.ends 2 0 255 255 255",
  "G.clamp 255 255",
  "G.ramp 0 170 255 255",
  "G.rampG 0 0 85 255",
  "G.alpha 1 255 0",
  "G.radial 17 255",
  "G.err a gradient needs at least one stop",
  "G.err stop 1's t descends below stop 0's",
  "G.err stop 0's t sits outside 0..1",
  "G.err the gradient axis is degenerate (p0 == p1)",
  "G.err the gradient radius must be positive",
  "S.rect 9",
  "S.bytes 64 64 255 255",
  "S.ellipse 88 17",
  "S.stroke 39 37",
  "S.err width must be positive and finite",
  "S.err odd-length point run",
  "S.err the rectangle's sides must be positive",
  "S.err-bridge non-finite coordinate",
  "X.count 204",
  "X.width 45.6",
  "X.kern 31.2",
  "X.unmapped 0 0",
  "X.err the text size must be positive and finite",
  "F.clip 4 0",
  "F.alpha0 0",
  "F.mask true",
  "E.err a b c",
  "E.err composite needs a non-empty canvas size",
].join("\n") + "\n";

// std/dsp's driver law table: the exact stdout the dsp probes pin (the
// size-4 DFT pairs, the bin-centered sine at bin 64 and its mirror, the
// seeded Parseval and round-trip numbers, the convolution twin, the
// pinned Hann values, the RBJ biquad sanity, and every positioned error).
const DSP_OUT = [
  "dft4=true re=10,-2,-2,-1.9999999999999998 im=0,2,0,-2 mag=10,2.8284271247461903,2,2.82842712474619",
  "delta=true",
  "sine peak=64 mirror=960 mag=512 off=true windowed=64,960",
  "roundtrip=true dev=0.000000000000025299207173645755 parseval=true",
  "conv=0,1,2.5,4,1.5 dev=0 commute=true scale=true",
  "hann8=0,0.1882550990706332,0.6112604669781572,0.9504844339512095,0.9504844339512095,0.6112604669781573,0.1882550990706333,0 mean=true",
  "biquad y0=true dcLp=true dcHp=true fcLp=true fcHp=true nyq=true",
  "err: length must be a power of two err: re and im lengths differ err: re and im lengths differ untouched=true err: sample rate must be positive err: cutoff must be inside (0, sample rate / 2) err: cutoff must be inside (0, sample rate / 2) err: q must be positive",
].join("\n") + "\n";

// std/video's driver law table: every y4m byte synthesized in the driver
// (no binary fixture), the accepted subset decoded field by field, the
// plane copies and the moving-bar analysis numbers pinned exactly, the
// positioned error of every malformed stream, and the writer's canonical
// bytes round-tripping through the reader (the header law documented
// from ffmpeg-generated reference files, pinned in tools/std.test.mjs).
const VIDEO_OUT = [
  "ok 10x8 25:1 mono=false prog=true frames=3",
  "y0 len=80 mean=100",
  "u0 len=20 mean=50",
  "v0 len=20 mean=200",
  "score1=0",
  "ok 6x4 8:1 mono=true prog=true frames=2",
  "u0 none",
  "v1 none",
  "y1 len=24 mean=90",
  "score2=60",
  "ok 4x4 10:1 mono=false prog=true frames=1",
  "u0 len=4 mean=128",
  "ok 7x5 30000:1001 mono=false prog=false frames=2",
  "u0 len=12 mean=128",
  "y1 len=35 mean=16",
  "ok 12x8 25:1 mono=false prog=true frames=3",
  "y0 len=96 mean=43.375",
  "y1 len=96 mean=43.375",
  "y2 len=96 mean=43.375",
  "score5=54.75",
  "flip=255",
  "y5 err frame out of range",
  "empty=0 score=0",
  "y0 err frame out of range",
  "err not a y4m file@0",
  "err missing width param@18",
  "err missing height param@18",
  "err missing frame rate@16",
  "err duplicate frame rate@22",
  "err duplicate width@14",
  "err bad width@11",
  "err bad frame rate@17",
  "err bad frame rate@17",
  "err unsupported color mode@22",
  "err unsupported color mode@22",
  "err unsupported header param@22",
  "err unsupported color mode@22",
  "err truncated frame data@27",
  "err missing frame marker@21",
  "err missing frame marker@49",
  "err unterminated header@20",
  "err duplicate height@17",
  "err duplicate color mode@27",
  "err duplicate interlacing@25",
  "err bad width@11",
  "err frame too large@10",
  "err unterminated frame header@21",
  "w420 hdr=YUV4MPEG2 W4 H3 F25:1 Ip C420mpeg2 len=87 sum=2042532607",
  "rt 4x3 25:1 frames=2 mono=false prog=true",
  "rt y0=100 y1=105 u=50 v=200",
  "rewrite same=true",
  "wmono hdr=YUV4MPEG2 W6 H4 F8:1 Ip Cmono len=60 sum=392977550",
  "rt 6x4 8:1 frames=1 mono=true prog=true",
  "rt y0=90 u=-1 v=-1",
  "wempty hdr=YUV4MPEG2 W4 H3 F25:1 Ip C420mpeg2 len=35 sum=1758215847",
  "rt 4x3 25:1 frames=0 mono=false prog=true",
  "canon hdr=YUV4MPEG2 W4 H4 F10:1 Ip C420mpeg2 len=65 sum=1503659755",
  "werr bad width@0",
  "werr bad height@0",
  "werr bad frame rate@0",
  "werr bad frame rate@0",
  "werr non-progressive interlacing@0",
  "werr bad luma plane at frame 1@0",
  "werr bad u plane at frame 0@0",
  "werr bad v plane at frame 0@0",
  "werr frame too large@0",
].join("\n") + "\n";

// std/regex's driver law table: the 50-vector (pattern, input, matches)
// table over the documented subset, the greedy/lazy upgrade pins, the
// capture laws, the split/replace laws with the $-reference rules, and
// every documented compile refusal with its positioned RegexErr. The
// tools/std.test.mjs twin additionally recomputes the vector table
// against the host RegExp with the same leftmost-first advance law.
const REGEX_OUT = [
  "v1=[1..4:abc]",
  "v2=[]",
  "v3=[0..1:a|1..2:a|2..3:a]",
  "v4=[0..0:|1..1:|2..2:]",
  "v5=[0..1:a|2..3:b]",
  "v6=[0..1:a|1..2:b|2..3:c]",
  "v7=[0..3:abc|8..11:axc]",
  "v8=[]",
  "v9=[1..2:c|2..3:a|3..4:b]",
  "v10=[1..2:i|6..8:ok]",
  "v11=[2..4:12]",
  "v12=[0..6:abcxyz|7..8:b]",
  "v13=[2..4:22|5..8:333|9..12:444]",
  "v14=[3..6:123|9..11:45]",
  "v15=[0..7:kim@rho]",
  "v16=[1..2: |3..4: ]",
  "v17=[1..2:.]",
  "v18=[0..3:a-b]",
  "v19=[4..7:x0y]",
  "v20=[0..2:ab]",
  "v21=[2..4:ab]",
  "v22=[0..2:ab]",
  "v23=[]",
  "v24=[0..1:a|1..1:|2..3:a|3..3:]",
  "v25=[1..3:aa]",
  "v26=[0..1:a|1..2:a|2..2:|3..3:]",
  "v27=[0..5:color|6..12:colour]",
  "v28=[1..3:cd|3..5:ab]",
  "v29=[0..1:a]",
  "v30=[0..2:ab]",
  "v31=[0..4:abba]",
  "v32=[0..3:abc]",
  "v33=[0..4:abab]",
  "v34=[0..4:abab]",
  "v35=[0..1:a]",
  "v36=[0..2:ab]",
  "v37=[0..6:<a><b>]",
  "v38=[0..3:<a>|3..6:<b>]",
  "v39=[0..2:aa]",
  "v40=[0..3:aaa]",
  "v41=[0..3:aaa|3..5:aa]",
  "v42=[0..2:aa|2..4:aa]",
  "v43=[0..0:|1..2:a|2..2:]",
  "v44=[0..2:ax|3..5:ax]",
  "v45=[0..1:a|1..2:-]",
  "v46=[0..3:-a-]",
  "v47=[2..4:xa]",
  "v48=[0..2:ab|2..4:ab]",
  "v49=[3..8:there]",
  "v50=[0..2:xy|5..7:yy]",
  "greedy=[0..3:aab]",
  "lazy=[0..1:a|1..2:a|2..3:a]",
  "pluslazy=[0..3:<x>|3..7:<yy>|8..11:<z>]",
  "brace greedy=[0..3:aaa|3..4:a]",
  "brace lazy=[0..1:a|1..2:a|2..3:a|3..4:a]",
  "optlazy=[0..6:colour] optgreedy=[0..6:colors]",
  "g0=a=1 g1=a g2=1 count=2",
  "g2 none",
  "grange1=true neg=true",
  "nested1=ab nested2=a count=2",
  "unset=true set=a",
  "repcap=b",
  "split1=2=[a,b]",
  "split2=3=[,a,]",
  "split3=1=[abc]",
  "split4=1=[]",
  "split5=4=[,a,b,]",
  "split6=4=[a,b,,c]",
  "split7=3=[a,c,a]",
  "repAll=1=a 2=b",
  "repFirst=<a=1> b=2",
  "repNone=no pairs",
  "repDollar=$0",
  "repUnset=<>",
  "repRef=true",
  "repDangling=true",
  "repNonDigit=true",
  "is1=true is2=false is3=true",
  "anch1=true anch2=false anch3=true",
  "ctl=true ctlswap=false nul=true nulmiss=false",
  "emptyfind=[0..0:]",
  "nomatch=[]",
  "endanchor=[4..5:c]",
  "r1=err unclosed group@0",
  "r2=err unmatched closing parenthesis@2",
  "r3=err unclosed character class@0",
  "r4=err empty character class@0",
  "r5=err empty character class@0",
  "r6=err bad character range@2",
  "r7=err bad character range@3",
  "r8=err quantifier with nothing to repeat@0",
  "r9=err double quantifier@2",
  "r10=err double quantifier@3",
  "r11=err quantifier cannot apply to an anchor@1",
  "r12=err quantifier cannot apply to an anchor@1",
  "r13=err bad repetition range@1",
  "r14=err bad repetition range@1",
  "r15=err bad repetition range@1",
  "r16=err bad repetition range@1",
  "r17=err repetition count too large@1",
  "r18=err repetition count too large@1",
  "r19=err backreferences are not supported: the engine is a linear-time NFA (no backtracking)@0",
  "r20=err lookaround is not supported: the engine is a linear-time NFA (no lookaround)@0",
  "r21=err lookaround is not supported: the engine is a linear-time NFA (no lookaround)@0",
  "r22=err lookaround is not supported: the engine is a linear-time NFA (no lookaround)@0",
  "r23=err lookaround is not supported: the engine is a linear-time NFA (no lookaround)@0",
  "r24=err named groups are out of scope 0.1.x@0",
  "r25=err inline flags are out of scope 0.1.x@0",
  "r26=err unknown escape 'q'@0",
  "r27=err word boundary is not supported: ^ and $ are the only anchors@0",
  "r28=err word boundary is not supported: ^ and $ are the only anchors@0",
  "r29=err hex escapes are out of scope 0.1.x@0",
  "r30=err hex escapes are out of scope 0.1.x@0",
  "r31=err trailing backslash@0",
  "r32=err unclosed group@0",
  "r33=err pattern nesting too deep (max 100)@100",
  "r34=err program too large (10000 instruction cap)@23",
  "ok100=true ok100five=true",
  "r35=err program too large (10000 instruction cap)@10001",
  "anchor lone=[0..0:] end=[2..2:] empty=[0..0:] onText=[]",
  "anchor stack=[0..0:] endstack=[2..2:]",
  "anchor mid=[] midEnd=[]",
  "anchor grp=[0..1:b] grpMis=[]",
  "uni dot=[0..1:h|1..2:\u00e9|2..3:l|3..4:l|4..5:o|5..6: |6..7:w|7..8:\u00f6|8..9:r|9..10:l|10..11:d]",
  "uni w=[0..1:h|2..5:llo] d=[2..3:1|4..5:2]",
  "uni class=[3..4:\u03c0] lit=[1..3:\u65e5\u672c]",
  "uni grp=\u00e9\u00e9\u00e9 whole=\u00e9\u00e9\u00e9x",
  "uni split=3=[\u671d,\u663c,\u591c]",
  "splitEE=2=[,]",
  "repFirstNone=abc",
  "repRun=true repLit=axby",
].join("\n") + "\n";

// std/regex's leak law, stated in one raw probe: compile, isMatch, find
// with group extraction, findAll over a generated haystack, split and
// replaceAll with a $2=$1 expansion, plus the pathological (a+)+$
// answering in the same linear pass (the no-backtracking law) — every
// intermediate dropped, zero live objects at exit.

// std/audio's driver law table: the mix clip law, the stereo round trip,
// the exact fade endpoints (linear factors and the 60 dB exponential
// floor), the rms reference, the resample identity and hand-computed 2:1
// case, the absolute-index phase law, the ADSR endpoints, the echo taps
// as powers of two, the wav/dsp bridges, and every documented error.
const AUDIO_OUT = [
  "mix=0.5,1,-1 into=true kept=true",
  "stereo dup=true avg=true twin=true odd=params",
  "gain=0.5,-1 norm=0.33333334,-1 peak=-1 silent=params",
  "fade in=0 1 0.53333336 out=0 1 0.46666667 expin=1 0.001 expout=0.001 1 long=params",
  "meter half=0.5 exact=true dev=0.000000011298126101344508 dbfs=-6.0206 dev=0.00000007120809097926895 peak=0.9975891",
  "resample id=3 exact=true up=16000:0,0.5,1,1 zero=params wrap=params huge=params up44=44100:16",
  "concat=0.25,0.5,-0.25 rate=8000 mm=rates ch=params",
  "tone ident=true drift=0.00000000000000024492937051703357 0 pk=1 sq=1 1 1 -1 range=saw=-1 0 tripeak=1 nyq=params",
  "adsr=0 0.5 0.5 0 over=params",
  "adsrrel head=0 pre=0.5 tail=0",
  "effects sc=0.24491866 -0.7615942 len=9 taps=1 0.5 0.25 0.125 0.0625 rest=true zero=params",
  "bridge wav rate=8000 ch=1 worst=0.000030517578125 ok=true spec bins=128 peak=16 mag=63.999999452343324 odd=params",
  "errors empty rates params params params params params params empty params params params",
].join("\n") + "\n";

// std/nn's driver law table: the differential line-up pinned bit-exactly
// against the naive references (matmul, elementwise, activations, softmax
// on huge and tiny logits, dense, conv2d valid and same, same's
// four-cells-per-step interior on the 40x40 seeded grid, the 2x2 pool),
// the seeded init pair' replay and bounds, and every documented error
// path with the inputs left untouched.
const NN_OUT = [
  "matmul sq=0 ns=0 one=10 rowcol=0 blocked=0 ident=true",
  "transpose -2.5,-0.75,0.75,2.5,-1.25,0.5 shape=3x2 twice=true",
  "elem add=0 sub=0 had=0 scale=0 relu=0",
  "acts sig=0 tanh=0 sig0=0.5 tanh0=0",
  "softmax big=0.5,0.5,0,0 half=1,0 huge=1,0,0 uniform=0.25,0.25,0.25,0.25 rowsum=true",
  "argmax tie=1 all=0 pick=3 empty=err: empty input",
  "stats sum=7.5 mean=2.5 mseSelf=0 mse=2.5 emptySum=0",
  "dense dev=0 head=1.5,1.5 devBig=0",
  "conv valid=0 same=0 eye=true",
  "convSameBig dev=0 shape=40x40 bits=1769713518686 head=1.8158381,5.4863415,6.5385356,3.8989139,3.3109357,3.244836,3.6483274,6.368693,6.5397363,6.7245216,4.4850273,0.7401939",
  "pool 8,12,9,7 twice=12",
  "init replay=true xb=true hb=true hm=true adv=true",
  "errors err: rows and cols must be positive err: rows and cols must be positive err: data length does not fill the shape err: matrix size overflows the index range err: row index outside the matrix err: col index outside the matrix err: row index outside the matrix err: col index outside the matrix err: inner dimensions do not match err: shapes differ err: bias length does not match the output width err: inner dimensions do not match err: kernel must be square err: kernel must be odd for same padding err: kernel larger than the input err: height must be even err: width must be even err: lengths differ err: empty input err: empty input err: empty input err: rows and cols must be positive untouched=true",
].join("\n") + "\n";

// std/nn's training-side driver law table: the losses against naive twins
// AND finite differences of the pinned losses, the backward primitives
// against restated twins AND finite differences of the forward ops, the
// optimizers against restated formulas with pinned steps, and the seeded
// XOR MLP carried from heInit through trainLoop to convergence (the
// trajectory's endpoints, the four predictions, and the replay all
// pinned).
const NN_TRAIN_OUT = [
  "losses mse=3.1666667|-0.6666667,-1,1.6666667 dev=00 ln2=0.6931472 won=0 lost=2000 sce=0 g=0 errs=shapes differ;shapes differ;target weights must lie in [0, 1];target weights must lie in [0, 1]",
  "denseB devW=0 devB=0 devX=0 tiny=8,4,12 errs=inner dimensions do not match;upstream gradient does not match the output shape",
  "convB devK=0 devX=0 tiny=12,16,24,28|1,3,2,4,10,6,3,7,4 errs=kernel must be square;ok",
  "poolB 1,0,0,0,0,0,1,0,0,1,1,0,0,0,0,0 twin=0 tieTopleft=7,0,0,0 errs=height must be even;upstream gradient does not match the pooled shape",
  "fd mse=0.0000129 sce=0.0000070 dw=0.0001106 db=0.0000916 dx=0.0001221 dk=0.0006409 convx=0.0004272 pool=0.0002136 ok=true",
  "opt sgd=0.95,-2.05 twin=0 fresh=0 mom=0.855,-2.145|0.95,0.95 mdev=00 adam m=0.0500000 v=0.0002500 p=0.9000000 adev=000 two=0.8000000 errs=step count must be at least 1;betas must lie in [0, 1);epsilon must not be negative;shapes differ",
  "train first=0.7977763 last=0.0024282 preds=0.0013174157,0.99768466,0.99757016,0.0036279955 hit=4 replay=true",
].join("\n") + "\n";

// std/image's scale-driver law table: the generated 512x512 LCG raster
// through the real encode/decode pipeline — the largest allocation shape
// any std driver exercises. tools/std.test.mjs's JS twin recomputes every
// number here independently (the raster from the recurrence, the encoded
// bytes from its own PNG-twin encoder), and the probe requires the run to
// end at zero live objects, so the 787 KB raster's churn is leak-checked.
const IMAGE_SCALE_OUT = [
  "gen sum=100080248 head=91,182,17,15,30,45,2,4,6,30,60,90",
  "rt=true bytes=true again=true",
  // Real DEFLATE now: the compressed PNG is about half the stored size,
  // the stream's Adler-32 trailer is the value the JS twin predicts from
  // the raster recurrence.
  "enc len=380056 crc=e16471fc",
  "encadler=5d3c73f2",
  "dec sum=100080248 head=91,182,17,15,30,45,2,4,6,30,60,90",
  "resize 256x384 sum=37544591",
  "resenc len=247584 crc=044d2cda",
  "resrt=true",
  "upscale 1024x768 sum=300309103",
  "conv sum=100235266 head=27,255,0,0,0,0,0,0,0,0,0,193",
].join("\n") + "\n";

// std/nn's scale-driver law table: the blocked matmul's second tile
// (gridM(40,33) x gridM(33,37), remainders 8 x 1 x 5 over the 32-wide
// grid so every clamp edge fires), bit-equal to the naive twin and
// pinned cell for cell from the JS side, plus the ofShape alias law,
// the sigmoid infinities and the shape accessor.
// showcase/mathpaper pins: the pipeline driver's whole stdout (golden
// parses, positioned refusals, the layout laws, the SVG checksums), the
// golden SVG driver's byte-stable snippet, and the site-formulas
// driver's stdout (six @@-marked formulas, each a one-line standalone
// <svg> — the same bytes the site build re-renders at build time).
const MATHPAPER_PIPELINE_OUT = "g00 ok nodes=2 asc=0.48 desc=0 wid=0.5420480000000001\ng01 ok nodes=4 asc=0.97 desc=0 wid=0.9520480000000001\ng02 ok nodes=4 asc=0.48 desc=0.534 wid=0.8413164000000002\ng03 ok nodes=10 asc=0.984 desc=0.59 wid=1.9647608444444447\ng04 ok nodes=4 asc=0.72 desc=0 wid=2.0536691429981024\ng05 ok nodes=4 asc=0.72 desc=0 wid=2.0536691429981024\ng06 ok nodes=6 asc=0.8625 desc=0.6024999999999999 wid=0.7671766985536581\ng07 ok nodes=10 asc=1.1025 desc=0.6024999999999999 wid=2.316041217085017\ng08 ok nodes=4 asc=0.605 desc=0.05 wid=1.042048\ng09 ok nodes=10 asc=1.095 desc=0.25 wid=3.3685404444444447\ng10 ok nodes=18 asc=1.7675 desc=0.5824999999999999 wid=6.243815058636778\ng11 ok nodes=4 asc=0.72 desc=0.04000000000000001 wid=1.44\ng12 ok nodes=4 asc=0.7 desc=0 wid=1.8300000000000003\ng13 ok nodes=7 asc=0.9688443344013271 desc=0 wid=3.354948328196128\ng14 ok nodes=10 asc=0.9119467667297145 desc=0 wid=4.204978374236306\ng15 ok nodes=12 asc=1.1099999999999999 desc=0 wid=6.811421356237309\ng16 ok nodes=15 asc=1.0025 desc=0.5875062532608285 wid=6.177814933333333\ng17 ok nodes=12 asc=1.2075 desc=0.6893 wid=4.358645777777778\ng18 ok nodes=17 asc=0.97 desc=0.59 wid=7.206894789665427\ng19 ok nodes=8 asc=0.72 desc=0.59 wid=4.6485404444444445\ng20 ok nodes=6 asc=0.72 desc=0 wid=3.3616383600831194\ng21 ok nodes=6 asc=0.7 desc=0.05 wid=7.197578594223056\ne00 expected '{' after \\frac @8\ne01 second superscript on the same base @3\ne02 expected '}' @2\ne03 unknown command 'foo' @1\ne04 unexpected character '~' @2\ne05 expected an argument after \\sqrt @5\ne06 expected an argument @2\ne07 unexpected '}' @0\ne08 expected command name @2\ne09 second subscript on the same base @3\nF1 true\nF2 true\nF3 true\nS+ true\nS- true\nSS true\nQ true true\nB01 true\nB02 true\nB03 true\nB04 true\nSP1 true\nSP2 true\nSP3 true\nSP4 true\nSVG1 len=1222 crc32=41703d12\nSVG2 len=2918 crc32=12e15237\n";
const MATHPAPER_GOLDEN_SVG_OUT = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 359.49 120.88\" width=\"359.49\" height=\"120.88\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"5.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><g><path d=\"M21.00 108.88L35.88 38.88\"/><path d=\"M35.88 38.88L76.88 38.88\"/><path d=\"M28.65 72.88L61.65 72.88\"/><path d=\"M21.00 108.88L62.00 108.88\"/></g><g><path d=\"M117.66 89.88L155.66 89.88\"/><path d=\"M117.66 77.88L155.66 77.88\"/></g><g><path d=\"M198.44 108.88L208.64 60.88\"/><path d=\"M203.97 82.88L207.28 76.16L210.79 70.66L214.47 66.38L218.34 63.33L222.40 61.50L226.64 60.88L226.64 60.88L216.44 108.88L221.97 82.88L225.28 76.16L228.79 70.66L232.47 66.38L236.34 63.33L240.40 61.50L244.64 60.88L244.64 60.88L234.44 108.88\"/></g><g><path d=\"M299.49 67.91L295.67 63.72L290.65 61.35L284.86 61.00L278.81 62.71L273.00 66.33L267.95 71.55L264.09 77.92L261.74 84.88L261.12 91.85L262.28 98.22L265.11 103.44L269.38 107.06L274.71 108.77L280.64 108.42L286.67 106.05L292.28 101.85\"/></g><g><path d=\"M316.47 18.30L318.70 15.69L321.59 13.69L324.97 12.43L328.59 12.00L332.22 12.43L335.59 13.69L338.49 15.69L340.72 18.30L342.12 21.34L342.59 24.60L342.12 27.86L340.72 30.90L340.70 28.94L315.99 61.00L315.99 61.00L341.19 61.00\"/></g></svg>\n";
const MATHPAPER_SITE_OUT = "@@E = mc^2\n<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 359.49 120.88\" width=\"359.49\" height=\"120.88\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"5.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><g><path d=\"M21.00 108.88L35.88 38.88\"/><path d=\"M35.88 38.88L76.88 38.88\"/><path d=\"M28.65 72.88L61.65 72.88\"/><path d=\"M21.00 108.88L62.00 108.88\"/></g><g><path d=\"M117.66 89.88L155.66 89.88\"/><path d=\"M117.66 77.88L155.66 77.88\"/></g><g><path d=\"M198.44 108.88L208.64 60.88\"/><path d=\"M203.97 82.88L207.28 76.16L210.79 70.66L214.47 66.38L218.34 63.33L222.40 61.50L226.64 60.88L226.64 60.88L216.44 108.88L221.97 82.88L225.28 76.16L228.79 70.66L232.47 66.38L236.34 63.33L240.40 61.50L244.64 60.88L244.64 60.88L234.44 108.88\"/></g><g><path d=\"M299.49 67.91L295.67 63.72L290.65 61.35L284.86 61.00L278.81 62.71L273.00 66.33L267.95 71.55L264.09 77.92L261.74 84.88L261.12 91.85L262.28 98.22L265.11 103.44L269.38 107.06L274.71 108.77L280.64 108.42L286.67 106.05L292.28 101.85\"/></g><g><path d=\"M316.47 18.30L318.70 15.69L321.59 13.69L324.97 12.43L328.59 12.00L332.22 12.43L335.59 13.69L338.49 15.69L340.72 18.30L342.12 21.34L342.59 24.60L342.12 27.86L340.72 30.90L340.70 28.94L315.99 61.00L315.99 61.00L341.19 61.00\"/></g></svg>\n@@x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}\n<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 809.14 259.00\" width=\"809.14\" height=\"259.00\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"5.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><g><path d=\"M27.20 140.75L49.00 188.75\"/><path d=\"M59.20 140.75L17.00 188.75\"/></g><g><path d=\"M99.98 169.75L137.98 169.75\"/><path d=\"M99.98 157.75L137.98 157.75\"/></g><g><path d=\"M188.76 120.50L226.76 120.50\"/></g><g><path d=\"M241.76 145.50L257.07 73.50\"/><path d=\"M256.12 106.07L252.36 111.83L249.67 118.37L248.28 125.15L248.30 131.64L249.72 137.32L252.43 141.74L256.21 144.54L260.76 145.50L265.72 144.54L270.69 141.74L275.28 137.32L279.11 131.64L281.89 125.15L283.38 118.37L283.48 111.83L282.17 106.07\"/></g><g><path d=\"M337.70 131.50L337.70 97.50\"/><path d=\"M320.70 114.50L354.70 114.50\"/><path d=\"M320.70 139.50L354.70 139.50\"/></g><path d=\"M383.92 74.55L388.92 74.55L399.92 150.50L419.92 16.50\"/><g><path d=\"M427.92 145.50L443.23 73.50\"/><path d=\"M442.28 106.07L438.52 111.83L435.84 118.37L434.45 125.15L434.46 131.64L435.88 137.32L438.59 141.74L442.37 144.54L446.92 145.50L451.88 144.54L456.86 141.74L461.44 137.32L465.28 131.64L468.05 125.15L469.55 118.37L469.64 111.83L468.33 106.07\"/></g><g><path d=\"M486.62 30.80L488.84 28.19L491.74 26.19L495.12 24.93L498.74 24.50L502.36 24.93L505.74 26.19L508.64 28.19L510.86 30.80L512.26 33.84L512.74 37.10L512.26 40.36L510.86 43.40L510.85 41.44L486.14 73.50L486.14 73.50L511.34 73.50\"/></g><g><path d=\"M545.86 120.50L583.86 120.50\"/></g><g><path d=\"M649.08 75.50L616.08 123.50\"/><path d=\"M616.08 123.50L658.08 123.50\"/><path d=\"M649.08 75.50L649.08 145.50\"/></g><g><path d=\"M706.19 121.50L706.85 112.32L704.82 104.53L700.41 99.33L694.29 97.50L687.40 99.33L680.77 104.53L675.43 112.32L672.19 121.50L671.53 130.68L673.56 138.47L677.97 143.67L684.08 145.50L690.98 143.67L697.60 138.47L702.94 130.68L706.19 121.50\"/><path d=\"M701.08 145.50L711.29 97.50\"/></g><g><path d=\"M766.14 104.53L762.32 100.33L757.30 97.96L751.51 97.62L745.45 99.33L739.65 102.95L734.60 108.17L730.73 114.53L728.39 121.50L727.77 128.47L728.93 134.83L731.76 140.05L736.02 143.67L741.35 145.38L747.29 145.04L753.32 142.67L758.93 138.47\"/></g><path d=\"M419.92 12.00L787.14 12.00L787.14 16.50L419.92 16.50Z\" fill=\"currentColor\" stroke=\"none\"/><g><path d=\"M439.03 186.00L442.21 182.27L446.35 179.41L451.17 177.61L456.35 177.00L461.53 177.61L466.35 179.41L470.49 182.27L473.67 186.00L475.67 190.34L476.35 195.00L475.67 199.66L473.67 204.00L473.65 201.20L438.35 247.00L438.35 247.00L474.35 247.00\"/></g><g><path d=\"M524.45 223.00L525.11 213.82L523.08 206.03L518.67 200.83L512.55 199.00L505.66 200.83L499.04 206.03L493.70 213.82L490.45 223.00L489.79 232.18L491.82 239.97L496.23 245.17L502.35 247.00L509.24 245.17L515.86 239.97L521.20 232.18L524.45 223.00\"/><path d=\"M519.35 247.00L529.55 199.00\"/></g><path d=\"M176.76 161.50L793.14 161.50L793.14 166.00L176.76 166.00Z\" fill=\"currentColor\" stroke=\"none\"/></svg>\n@@T = 2\\pi\\sqrt{\\frac{L}{g}}\n<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 459.86 213.68\" width=\"459.86\" height=\"213.68\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"5.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><g><path d=\"M30.88 62.75L82.88 62.75\"/><path d=\"M56.88 62.75L42.00 132.75\"/></g><g><path d=\"M123.66 113.75L161.66 113.75\"/><path d=\"M123.66 101.75L161.66 101.75\"/></g><g><path d=\"M202.12 71.75L205.30 68.02L209.44 65.16L214.26 63.36L219.44 62.75L224.61 63.36L229.44 65.16L233.58 68.02L236.76 71.75L238.76 76.09L239.44 80.75L238.76 85.41L236.76 89.75L236.74 86.95L201.44 132.75L201.44 132.75L237.44 132.75\"/></g><g><path d=\"M250.44 88.75L252.72 87.96L255.88 86.75L259.63 85.38L263.66 84.08L267.69 83.13L271.44 82.75L275.18 83.13L279.22 84.08L283.25 85.38L286.99 86.75L290.15 87.96L292.44 88.75\"/><path d=\"M256.44 86.75L256.44 132.75\"/><path d=\"M286.44 86.75L286.44 132.75\"/></g><path d=\"M321.66 68.81L326.66 68.81L337.66 201.68L357.66 16.50\"/><g><path d=\"M393.14 24.50L378.26 94.50\"/><path d=\"M378.26 94.50L416.26 94.50\"/></g><g><path d=\"M411.76 145.00L412.42 135.82L410.39 128.03L405.98 122.83L399.86 121.00L392.97 122.83L386.35 128.03L381.01 135.82L377.76 145.00L377.10 154.18L379.13 161.97L383.54 167.17L389.66 169.00L396.55 167.17L403.18 161.97L408.52 154.18L411.76 145.00\"/><path d=\"M416.86 121.00L403.68 183.00\"/><path d=\"M403.68 183.00L403.03 184.99L402.18 187.94L401.08 191.18L399.68 194.09L397.92 196.00L395.46 196.68L392.32 196.56L389.04 196.00L386.14 195.36L384.13 195.00\"/></g><path d=\"M361.66 105.50L429.86 105.50L429.86 110.00L361.66 110.00Z\" fill=\"currentColor\" stroke=\"none\"/><path d=\"M357.66 12.00L447.86 12.00L447.86 16.50L357.66 16.50Z\" fill=\"currentColor\" stroke=\"none\"/></svg>\n@@\\sin^2 \\theta + \\cos^2 \\theta = 1\n<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 705.14 135.00\" width=\"705.14\" height=\"135.00\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"5.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><g><path d=\"M49.00 81.00L47.64 80.10L45.81 78.71L43.62 77.08L41.22 75.45L38.72 74.06L36.27 73.16L34.00 73.00L31.59 73.65L28.84 74.91L26.00 76.64L23.33 78.67L21.10 80.84L19.57 83.01L19.00 85.00L19.56 86.90L21.07 88.85L23.28 90.86L25.93 92.90L28.77 94.94L31.54 96.98L34.00 99.00L36.53 101.03L39.49 103.12L42.57 105.21L45.47 107.28L47.88 109.29L49.49 111.21L50.00 113.00L49.06 114.73L46.81 116.44L43.72 118.09L40.24 119.62L36.82 120.99L33.92 122.13L32.00 123.00\"/></g><g><path d=\"M71.00 123.00L71.00 75.00\"/><path d=\"M69.00 61.00L73.00 61.00\"/></g><g><path d=\"M90.00 123.00L90.00 75.00\"/><path d=\"M90.00 97.00L91.94 90.28L94.44 84.78L97.50 80.50L101.11 77.44L105.28 75.61L110.00 75.00L110.00 75.00L110.00 123.00\"/></g><g><path d=\"M126.98 18.30L129.20 15.69L132.10 13.69L135.48 12.43L139.10 12.00L142.72 12.43L146.10 13.69L149.00 15.69L151.22 18.30L152.62 21.34L153.10 24.60L152.62 27.86L151.22 30.90L151.21 28.94L126.50 61.00L126.50 61.00L151.70 61.00\"/></g><g><path d=\"M201.00 88.00L199.55 75.37L195.44 64.67L189.27 57.51L182.00 55.00L174.73 57.51L168.56 64.67L164.45 75.37L163.00 88.00L164.45 100.63L168.56 111.33L174.73 118.49L182.00 121.00L189.27 118.49L195.44 111.33L199.55 100.63L201.00 88.00\"/><path d=\"M164.00 88.00L200.00 88.00\"/></g><g><path d=\"M255.22 117.00L255.22 79.00\"/><path d=\"M236.22 98.00L274.22 98.00\"/></g><g><path d=\"M342.59 82.03L337.87 77.83L332.35 75.46L326.48 75.12L320.79 76.83L315.76 80.45L311.82 85.67L309.31 92.03L308.44 99.00L309.31 105.97L311.82 112.33L315.76 117.55L320.79 121.17L326.48 122.88L332.35 122.54L337.87 120.17L342.59 115.97\"/></g><g><path d=\"M395.59 99.00L394.38 90.79L390.91 83.57L385.59 78.22L379.06 75.36L372.11 75.36L365.59 78.22L360.27 83.57L356.79 90.79L355.59 99.00L356.79 107.21L360.27 114.43L365.59 119.78L372.11 122.64L379.06 122.64L385.59 119.78L390.91 114.43L394.38 107.21L395.59 99.00\"/></g><g><path d=\"M441.59 81.00L440.23 80.10L438.39 78.71L436.21 77.08L433.80 75.45L431.31 74.06L428.86 73.16L426.59 73.00L424.18 73.65L421.43 74.91L418.58 76.64L415.92 78.67L413.69 80.84L412.16 83.01L411.59 85.00L412.15 86.90L413.66 88.85L415.86 90.86L418.51 92.90L421.35 94.94L424.13 96.98L426.59 99.00L429.12 101.03L432.08 103.12L435.16 105.21L438.06 107.28L440.46 109.29L442.08 111.21L442.59 113.00L441.64 114.73L439.40 116.44L436.31 118.09L432.83 119.62L429.41 120.99L426.51 122.13L424.59 123.00\"/></g><g><path d=\"M459.56 30.30L461.79 27.69L464.69 25.69L468.06 24.43L471.69 24.00L475.31 24.43L478.69 25.69L481.59 27.69L483.81 30.30L485.21 33.34L485.69 36.60L485.21 39.86L483.81 42.90L483.80 40.94L459.09 73.00L459.09 73.00L484.29 73.00\"/></g><g><path d=\"M533.59 88.00L532.14 75.37L528.02 64.67L521.86 57.51L514.59 55.00L507.32 57.51L501.15 64.67L497.03 75.37L495.59 88.00L497.03 100.63L501.15 111.33L507.32 118.49L514.59 121.00L521.86 118.49L528.02 111.33L532.14 100.63L533.59 88.00\"/><path d=\"M496.59 88.00L532.59 88.00\"/></g><g><path d=\"M574.36 104.00L612.36 104.00\"/><path d=\"M574.36 92.00L612.36 92.00\"/></g><g><path d=\"M653.14 67.00L669.14 53.00\"/><path d=\"M669.14 53.00L669.14 123.00\"/><path d=\"M652.14 123.00L686.14 123.00\"/></g></svg>\n@@\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1\n<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 641.78 183.00\" width=\"641.78\" height=\"183.00\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"5.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><g><path d=\"M24.00 112.25L24.00 40.25\"/></g><g><path d=\"M45.00 112.25L45.00 64.25\"/><path d=\"M43.00 50.25L47.00 50.25\"/></g><g><path d=\"M64.00 112.25L64.00 64.25\"/><path d=\"M64.00 86.25L65.89 79.53L68.22 74.03L71.00 69.75L74.22 66.69L77.89 64.86L82.00 64.25L82.00 64.25L82.00 112.25L82.00 86.25L83.89 79.53L86.22 74.03L89.00 69.75L92.22 66.69L95.89 64.86L100.00 64.25L100.00 64.25L100.00 112.25\"/></g><g><path d=\"M123.64 137.40L138.90 171.00\"/><path d=\"M146.04 137.40L116.50 171.00\"/></g><g><path d=\"M181.52 153.50L209.52 153.50\"/><path d=\"M201.12 145.10L209.52 153.50\"/><path d=\"M201.12 161.90L209.52 153.50\"/></g><g><path d=\"M270.90 146.50L270.36 139.60L268.79 133.25L266.31 127.98L263.12 124.21L259.49 122.25L255.71 122.25L252.07 124.21L248.89 127.98L246.41 133.25L244.84 139.60L244.30 146.50L244.84 153.40L246.41 159.75L248.89 165.02L252.07 168.79L255.71 170.75L259.49 170.75L263.12 168.79L266.31 165.02L268.79 159.75L270.36 153.40L270.90 146.50\"/></g><g><path d=\"M345.02 32.00L343.67 31.10L341.83 29.71L339.64 28.08L337.24 26.45L334.74 25.06L332.30 24.16L330.02 24.00L327.62 24.65L324.86 25.91L322.02 27.64L319.35 29.67L317.12 31.84L315.59 34.01L315.02 36.00L315.58 37.90L317.09 39.85L319.30 41.86L321.95 43.90L324.79 45.94L327.56 47.98L330.02 50.00L332.55 52.03L335.51 54.12L338.59 56.21L341.49 58.28L343.90 60.29L345.51 62.21L346.02 64.00L345.08 65.73L342.83 67.44L339.74 69.09L336.26 70.62L332.84 71.99L329.95 73.13L328.02 74.00\"/></g><g><path d=\"M367.02 74.00L367.02 26.00\"/><path d=\"M365.02 12.00L369.02 12.00\"/></g><g><path d=\"M386.02 74.00L386.02 26.00\"/><path d=\"M386.02 48.00L387.97 41.28L390.47 35.78L393.52 31.50L397.13 28.44L401.30 26.61L406.02 26.00L406.02 26.00L406.02 74.00\"/></g><g><path d=\"M428.23 26.00L450.02 74.00\"/><path d=\"M460.23 26.00L418.02 74.00\"/></g><g><path d=\"M375.73 100.50L397.52 148.50\"/><path d=\"M407.73 100.50L365.52 148.50\"/></g><path d=\"M302.02 85.00L473.23 85.00L473.23 89.50L302.02 89.50Z\" fill=\"currentColor\" stroke=\"none\"/><g><path d=\"M511.00 93.25L549.00 93.25\"/><path d=\"M511.00 81.25L549.00 81.25\"/></g><g><path d=\"M589.78 56.25L605.78 42.25\"/><path d=\"M605.78 42.25L605.78 112.25\"/><path d=\"M588.78 112.25L622.78 112.25\"/></g></svg>\n@@e^{i\\pi} + 1 = 0\n<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 444.50 115.19\" width=\"444.50\" height=\"115.19\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"5.5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><g><path d=\"M62.47 77.10L62.43 69.29L60.08 62.60L55.69 57.79L49.77 55.40L42.98 55.71L36.09 58.68L29.88 63.97L25.05 70.99L22.16 78.93L21.52 86.91L23.22 94.01L27.05 99.44L32.59 102.57L39.21 103.05L46.15 100.83L52.64 96.17\"/><path d=\"M23.10 79.19L61.10 79.19\"/></g><g><path d=\"M83.87 55.40L91.01 21.80\"/><path d=\"M91.70 12.00L94.50 12.00\"/></g><g><path d=\"M102.20 24.60L103.80 24.05L106.01 23.20L108.63 22.24L111.45 21.33L114.28 20.66L116.90 20.40L119.52 20.66L122.34 21.33L125.17 22.24L127.79 23.20L130.00 24.05L131.60 24.60\"/><path d=\"M106.40 23.20L106.40 55.40\"/><path d=\"M127.40 23.20L127.40 55.40\"/></g><g><path d=\"M183.72 97.19L183.72 59.19\"/><path d=\"M164.72 78.19L202.72 78.19\"/></g><g><path d=\"M237.94 47.19L253.94 33.19\"/><path d=\"M253.94 33.19L253.94 103.19\"/><path d=\"M236.94 103.19L270.94 103.19\"/></g><g><path d=\"M311.72 84.19L349.72 84.19\"/><path d=\"M311.72 72.19L349.72 72.19\"/></g><g><path d=\"M425.50 68.19L424.73 58.33L422.48 49.27L418.94 41.74L414.39 36.36L409.20 33.55L403.79 33.55L398.60 36.36L394.06 41.74L390.51 49.27L388.27 58.33L387.50 68.19L388.27 78.06L390.51 87.12L394.06 94.65L398.60 100.03L403.79 102.84L409.20 102.84L414.39 100.03L418.94 94.65L422.48 87.12L424.73 78.06L425.50 68.19\"/></g></svg>\n";

const NN_SCALE_OUT = [
  "gen aSum=30 bSum=0",
  "blocked diff=0 plain=0 shape=40x37 sum=108.0625 head=5.125,-6.875,6.0625,1.9375,-7.4375,5.5,1.375,-8,2.3125,-7.0625,5.875,1.75",
  "laws alias=true sig=1,0 shape=40x33",
].join("\n") + "\n";

// std/audio's scale-driver law table: the 8000 -> 44100 resample over one
// second of seeded signal (the JS twin recomputes every f32 blend), the
// echo taps across the 2^20 frame boundary, the 100k-frame ADSR seams,
// and the 2^16 spectrum through audio's f32 lane.
const AUDIO_SCALE_OUT = [
  "gen n=8000 sum=-55.554473876953125 head=-0.010223389,-0.86325073,0.14968872,-0.5010376,-0.15377808,-0.7258606,0.21731567,0.5662842",
  "rs rate=44100 n=44100 sum=-309.50052951580074 head=-0.010223389,-0.16496758,-0.31971177,-0.47445595,-0.62920016,-0.7839443,-0.77367103,-0.58991784",
  "echo n=2097152 taps=1 0.5 0.25 0.125 0.0625 last=0 silent=true",
  "adsr n=100000 pins=0 0.0001 0.9999 1 0.250075 0.25 0.25 0",
  "spec bins=65536 peak=64512 mirror=1024 mag=32767.99974372074",
].join("\n") + "\n";

const plusChain = (n) => Array.from({ length: n }, (_, k) => k + 1).join(" + ");
const scanSrc = (n) =>
  `fn main() -> i32 {\n  let s: Set[i32] = {(${plusChain(n)}), 3};\n  return s.len();\n}\n`;

// The first-class std import claim: the program says `import "std/json";`
// and the host — this probe, exactly like the CLI — registers the builtin
// `std` dependency pointing at the toolchain's std directory, so the
// extension-less spelling routes there (the `.rho` spelling works too). The
// probe compiles + runs through the real multi-file pipeline and stays
// leak-free; 3 + 14 + 159 pins that the parsed document is really read.
const stdImportSrc = `import "std/json";

fn sumArr(v: json::Json) -> i32 {
  let mut total = 0;
  let mut i = 0;
  while i < json::arrLen(v) {
    let item = match json::at(v, i) {
      Some(x) => x,
      None => json::Json::Null,
    };
    let n = match json::asInt(item) {
      Some(n) => n,
      None => 0i64,
    };
    total += n as i32;
    i += 1;
  }
  return total;
}

fn main() -> i32 {
  let parsed = json::parse("[3, 14, 159]".intoBytes());
  match parsed {
    Ok(v) => {
      return sumArr(v);
    }
    Err(_) => {
      return -1;
    }
  }
}
`;

// Each probe: name, source, expected stdout (string, may be ""), expected main() return.
const P = [
  // ---- printing & strings ----
  ["print/int", 'fn main() -> i32 {\n  println(42);\n  return 0;\n}\n', "42\n", 0],
  ["print/float-3.5", 'fn main() -> i32 {\n  println(3.5);\n  return 0;\n}\n', "3.5\n", 0],
  ["print/float-1.0", 'fn main() -> i32 {\n  println(1.0);\n  return 0;\n}\n', "1\n", 0],
  ["print/float-neg", 'fn main() -> i32 {\n  println(-0.5);\n  return 0;\n}\n', "-0.5\n", 0],
  ["print/f32", 'fn main() -> i32 {\n  let f: f32 = 0.1;\n  println(f);\n  return 0;\n}\n', "0.1\n", 0],
  ["print/eprint", 'fn main() -> i32 {\n  eprintln("to stderr");\n  return 0;\n}\n', "to stderr\n", 0],
  // eprint is the no-newline twin: the stream ends exactly where the text
  // does, and two calls concatenate with nothing between.
  ["print/eprint-no-newline", 'fn main() -> i32 {\n  eprint("no newline");\n  eprint("!");\n  return 0;\n}\n', "no newline!", 0],
  ["print/interp-all", 'fn main() -> i32 {\n  let i: i64 = 7;\n  let f: f64 = 2.5;\n  print("i" + "${i}" + " f" + "${f}" + " c" + "${\'q\'}" + " b" + "${true}");\n  return 0;\n}\n', "i7 f2.5 cq btrue", 0],
  ["interp/braces", 'fn main() -> i32 {\n  let s = "x=${ {5} }";\n  if s == "x=5" {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  ["interp/struct-literal", 'struct P {\n  x: i32\n}\nfn main() -> i32 {\n  let s = "v=${ P { x: 9 }.x }";\n  if s == "v=9" {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  // Format specs in interpolation: each knob against std/fmt::Spec's law —
  // exact fixed rounding with the snap, radix forms, zero-fill after the
  // sign, the plus law (+ on any value that prints no '-'), the string's
  // char-safe truncation and right padding, the left-to-right combined
  // order, a `::` path inside an interpolation staying an expression, and a
  // text colon that is not a spec. Every result string flows through the
  // concat machinery, so the whole print path must end leak-free.
  ["interp/format-specs", 'fn main() -> i32 {\n  let v = 3.14159;\n  let s = "${v:.2}";\n  if s != "3.14" {\n    return 1;\n  }\n  let neg = -0.001;\n  if "${neg:.2}" != "0.00" {\n    return 2;\n  }\n  let x = 255;\n  if "${x:x} ${x:X} ${x:o} ${x:b}" != "ff FF 377 11111111" {\n    return 3;\n  }\n  if "${42:08}" != "00000042" {\n    return 4;\n  }\n  if "${-42:08}" != "-0000042" {\n    return 5;\n  }\n  let name = "hi";\n  if "${name:10}" != "hi        " {\n    return 6;\n  }\n  if "${name:.1}" != "h" {\n    return 7;\n  }\n  if "${v:+8.2}" != "   +3.14" {\n    return 8;\n  }\n  let wide: i64 = -255;\n  if "${wide:x}" != "-ff" {\n    return 9;\n  }\n  if "a:b ${x:d}" != "a:b 255" {\n    return 10;\n  }\n  println("specs ok ${x:X}");\n  return 0;\n}\n', "specs ok FF\n", 0],
  ["print/byte-value", 'fn main() -> i32 {\n  let b: byte = 200;\n  let c: byte = 100;\n  println(b + c);\n  return 0;\n}\n', "44\n", 0],
  ["string/eq-and-concat", 'fn main() -> i32 {\n  let s = "a" + "b" + "c";\n  if s == "abc" {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  ["string/len", 'fn main() -> i32 {\n  let s = "héllo";\n  return s.len();\n}\n', "", 6],
  // The borrowed `rho_str_len_b` path: a 10k build+read loop over string
  // elements must end with zero live objects (every borrowed len leaves the
  // element's ownership exactly as it found it).
  ["rc/string-len-loop-clean", 'fn main() -> i32 {\n  let a: Array[string] = Array.new();\n  let mut i = 0;\n  while i < 10000 {\n    let s = "item " + "x";\n    a.push(s);\n    i += 1;\n  }\n  let mut total = 0;\n  let mut j = 0;\n  while j < a.len() {\n    let t = a.get(j);\n    total += t.len();\n    j += 1;\n  }\n  return total;\n}\n', "", 60000],
  // The borrowed `rho_str_eq_borrow` path: a 10k compare loop against an
  // owned local must end with zero live objects (the borrowed comparison
  // reads both operands without touching their ownership).
  ["rc/str-eq-loop-clean", 'fn main() -> i32 {\n  let a: Array[string] = Array.new();\n  let mut i = 0;\n  while i < 10000 {\n    let s = "line " + "x";\n    a.push(s);\n    i += 1;\n  }\n  let mut hits = 0;\n  let want = "line x";\n  let mut j = 0;\n  while j < a.len() {\n    let t = a.get(j);\n    if t == want {\n      hits += 1;\n    }\n    j += 1;\n  }\n  return hits;\n}\n', "", 10000],
  // The last-use move: a build loop whose element local is consumed by each
  // push runs with zero per-iteration RC ops, and the loop-carried twin (the
  // string declared OUTSIDE the loop, pushed inside) must keep its copies —
  // a broken veto would push nulls from the second iteration on and trap in
  // the read loop below.
  ["rc/build-loop-move-clean", 'fn main() -> i32 {\n  let a: Array[string] = Array.new();\n  let mut i = 0;\n  while i < 10000 {\n    let s = "line " + "x";\n    a.push(s);\n    i += 1;\n  }\n  let mut total = 0;\n  let mut j = 0;\n  while j < a.len() {\n    let t = a.get(j);\n    total += t.len();\n    j += 1;\n  }\n  return total;\n}\n', "", 60000],
  ["rc/loop-carried-push-clean", 'fn main() -> i32 {\n  let a: Array[string] = Array.new();\n  let s = "carried";\n  let mut i = 0;\n  while i < 3 {\n    a.push(s);\n    i += 1;\n  }\n  let mut total = 0;\n  let mut j = 0;\n  while j < a.len() {\n    let t = a.get(j);\n    total += t.len();\n    j += 1;\n  }\n  return total;\n}\n', "", 21],

  // ---- RC elision laws, white-box: the landed levers pinned at the
  // call-site level. The behavioral twins above prove leak-freedom; these
  // count the emitted wasm's call SITES in main (name section + code
  // section) so a regression that silently reverts an elision goes RED even
  // though the program still runs clean. Exact counts pin the law; the
  // absent dup sites ARE the elision.
  //
  // `.len()` read loop: the borrowed twin fires, the owned len and the
  // receiver dup never appear — zero net RC ops per iteration. The guarded
  // rebind (never taken) refuses the hoist pass's length-read collapse, so
  // the per-iteration call SURVIVES for this probe to count: an unguarded
  // loop collapses onto the hoisted length local and carries no len call
  // site at all (opt/condlen-collapse-irshape pins that shape, and
  // opt/condlen-strlen-run pins its leak-freedom).
  ["rc/len-borrow-shape", 'fn main() -> i32 {\n  let mut s = "abcdef";\n  let mut total = 0;\n  let mut i = 0;\n  while i < 100 {\n    total += s.len();\n    if total > 100000 {\n      s = "x";\n    }\n    i += 1;\n  }\n  return total;\n}\n', "RCCOUNT", { want: 600, counts: { rho_dup: 0, rho_str_len: 0, rho_str_len_b: 1 } }],
  // Heap `==` loop between two owned locals: the borrowed twin fires, both
  // operand dups are gone — four RC ops per compare stay zero.
  ["rc/eq-borrow-shape", 'fn main() -> i32 {\n  let a = "hello";\n  let b = "world";\n  let mut hits = 0;\n  let mut i = 0;\n  while i < 100 {\n    if a == b {\n      hits += 1;\n    }\n    i += 1;\n  }\n  return hits;\n}\n', "RCCOUNT", { want: 0, counts: { rho_dup: 0, rho_str_eq: 0, rho_str_eq_borrow: 1 } }],
  // Last-use move: the build loop's element moves into the push (no dup
  // anywhere); the twin below pins the loop-carried veto that keeps a copy.
  ["rc/move-push-shape", 'fn main() -> i32 {\n  let a: Array[string] = Array.new();\n  let mut i = 0;\n  while i < 100 {\n    let s = "xy";\n    a.push(s);\n    i += 1;\n  }\n  return a.len();\n}\n', "RCCOUNT", { want: 100, counts: { rho_dup: 0, rho_array_push: 0, rho_array_push_b: 1 } }],
  // The loop-carried twin: `s` declared OUTSIDE the loop must keep its
  // per-iteration dup (a broken veto pushes nulls from the second iteration
  // on and the module's own leak check catches the stranded copies).
  ["rc/move-carried-shape", 'fn main() -> i32 {\n  let a: Array[string] = Array.new();\n  let s = "carried";\n  let mut i = 0;\n  while i < 100 {\n    a.push(s);\n    i += 1;\n  }\n  return a.len();\n}\n', "RCCOUNT", { want: 100, counts: { rho_dup: 1, rho_array_push_b: 1 } }],
  // The mixed two-operand borrow: a scan comparing an ELEMENT temp
  // (`keep.get(j)`, consumed by the owned call on the old path) against an
  // owned local moves to the borrowed twin — the local's dup is gone and one
  // explicit post-call drop releases the element temp the borrowed twin did
  // not. The remaining rho_dup site is the element read's own
  // materialization (inherent; the get must hand the temp a real reference).
  ["rc/eq-mixed-shape", 'fn main() -> i32 {\n  let keep: Array[string] = Array.new();\n  let mut i = 0;\n  while i < 100 {\n    keep.push("line " + "x");\n    i += 1;\n  }\n  let want = "line x";\n  let mut hits = 0;\n  let mut j = 0;\n  while j < keep.len() {\n    if keep.get(j) == want {\n      hits += 1;\n    }\n    j += 1;\n  }\n  return hits;\n}\n', "RCCOUNT", { want: 100, counts: { rho_str_eq: 0, rho_str_eq_borrow: 1, rho_dup: 1 } }],
  // The float escape loop (the mandel kernel's shape, scaled): every value in
  // the hot loop is an f64/i32 local, so the whole escape iteration carries
  // ZERO RC call sites — no dup, no drop, anywhere in main. This is the fact
  // mandel's rust-parity rests on (the serial f64 chain is the only cost); a
  // future RC change that leaks traffic into float-only loops goes RED here.
  ["rc/f64-escape-loop-no-rc-shape", 'fn main() -> i32 {\n  let mut sum = 0;\n  let dx: f64 = 3.0 / 80.0;\n  let dy: f64 = 2.25 / 50.0;\n  let mut py = 0;\n  while py < 50 {\n    let cy: f64 = -1.125 + py as f64 * dy;\n    let mut px = 0;\n    while px < 80 {\n      let cx: f64 = -2.0 + px as f64 * dx;\n      let mut x: f64 = 0.0;\n      let mut y: f64 = 0.0;\n      let mut x2: f64 = 0.0;\n      let mut y2: f64 = 0.0;\n      let mut iter = 0;\n      while iter < 80 && x2 + y2 <= 4.0 {\n        y = 2.0 * x * y + cy;\n        x = x2 - y2 + cx;\n        x2 = x * x;\n        y2 = y * y;\n        iter += 1;\n      }\n      sum += iter;\n      px += 1;\n    }\n    py += 1;\n  }\n  return sum;\n}\n', "RCCOUNT", { want: 92071, counts: { rho_dup: 0, rho_drop: 0 } }],

  // ---- for loops & ranges ----
  ["for/range-exclusive", 'fn main() -> i32 {\n  let mut s = 0;\n  for x in 0..5 {\n    s += x;\n  }\n  return s;\n}\n', "", 10],
  ["for/range-inclusive", 'fn main() -> i32 {\n  let mut s = 0;\n  for x in 1..=4 {\n    s += x;\n  }\n  return s;\n}\n', "", 10],
  ["for/range-i64", 'fn main() -> i64 {\n  let mut s: i64 = 0;\n  for x in 0i64..3 {\n    s += x;\n  }\n  return s;\n}\n', "", 3n],
  ["for/range-empty", 'fn main() -> i32 {\n  let mut s = 5;\n  for x in 3..3 {\n    s = 99;\n  }\n  return s;\n}\n', "", 5],
  ["for/array", 'fn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  a.push(10);\n  a.push(20);\n  let mut s = 0;\n  for v in a {\n    s += v;\n  }\n  return s;\n}\n', "", 30],
  ["for/array-strings-no-leak", 'fn main() -> i32 {\n  let a: Array[string] = Array.new();\n  a.push("x");\n  a.push("yy");\n  let mut n = 0;\n  for s in a {\n    n += s.len();\n  }\n  return n;\n}\n', "", 3],
  ["for/break-continue", 'fn main() -> i32 {\n  let mut s = 0;\n  for x in 0..10 {\n    if x == 3 {\n      continue;\n    }\n    if x == 6 {\n      break;\n    }\n    s += x;\n  }\n  return s;\n}\n', "", 12],

  // ---- bitwise / shifts / compound assigns / byte law ----
  ["bit/precedence", 'fn main() -> i32 {\n  return 1 | 2 ^ 3 & 4;\n}\n', "", 3],
  ["bit/shift-add", 'fn main() -> i32 {\n  return 1 << 2 + 3;\n}\n', "", 32],
  ["bit/arith-shift", 'fn main() -> i32 {\n  let x: i32 = -8;\n  return x >> 1;\n}\n', "", -4],
  ["bit/i64-xor", 'fn main() -> i64 {\n  let a: i64 = 12;\n  return a ^ 10;\n}\n', "", 6],
  ["compound/all", 'fn main() -> i32 {\n  let mut x = 2;\n  x *= 3;\n  x += 4;\n  x <<= 2;\n  x /= 5;\n  x += 1;\n  x %= 7;\n  return x;\n}\n', "", 2],
  ["compound/byte-law", 'fn main() -> i32 {\n  let mut b: byte = 200;\n  b += 100;\n  return b as i32;\n}\n', "", 44],
  ["compound/byte-shl", 'fn main() -> i32 {\n  let b: byte = 200;\n  return (b << 1) as i32;\n}\n', "", 144],
  ["hex/suffix-byte", 'fn main() -> i32 {\n  let b = 0xFFbyte;\n  return b as i32;\n}\n', "", 255],
  ["hex/suffix-f64", 'fn main() -> i32 {\n  println(0xFFf64);\n  return 0;\n}\n', "255\n", 0],

  // ---- casts ----
  ["cast/i32-to-i64", 'fn main() -> i64 {\n  let x: i32 = -5;\n  return x as i64;\n}\n', "", -5n],
  ["cast/i64-wrap", 'fn main() -> i32 {\n  let x: i64 = 4294967297;\n  return x as i32;\n}\n', "", 1],
  ["cast/float-sat", 'fn main() -> i32 {\n  let f: f64 = 1e300;\n  return f as i32;\n}\n', "", 2147483647],
  ["cast/float-nan", 'fn main() -> i32 {\n  let f: f64 = 0.0 / 0.0;\n  return f as i32;\n}\n', "", 0],
  ["cast/trunc-toward-zero", 'fn main() -> i32 {\n  let f: f64 = -3.9;\n  return f as i32;\n}\n', "", -3],
  ["cast/int-to-float", 'fn main() -> i32 {\n  let x: i32 = 7;\n  let f = x as f64;\n  if f == 7.0 {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  ["cast/into-byte-clamp", 'fn main() -> i32 {\n  let f: f64 = 300.9;\n  return f as byte as i32;\n}\n', "", 255],
  ["cast/int-to-byte-mask", 'fn main() -> i32 {\n  let x: i32 = 300;\n  return x as byte as i32;\n}\n', "", 44],
  ["cast/byte-to-char", 'fn main() -> i32 {\n  let b: byte = 65;\n  let c = b as char;\n  if c == \'A\' {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  // byte -> float rides the UNSIGNED conversion: byte is unsigned 0..255, so
  // 255 lands on 255.0 (never -1.0), bit-exact through toBits in both widths.
  ["cast/byte-to-f32", 'fn main() -> i32 {\n  let b: byte = 255;\n  let zero: byte = 0;\n  if (b as f32).toBits() != 1132396544 {\n    return 1;\n  }\n  if (zero as f32).toBits() != 0 {\n    return 2;\n  }\n  return 3;\n}\n', "", 3],
  ["cast/byte-to-f64", 'fn main() -> i32 {\n  let b: byte = 255;\n  if (b as f64).toBits() != 4643176031446892544i64 {\n    return 1;\n  }\n  if b as f64 != 255.0 {\n    return 2;\n  }\n  return 3;\n}\n', "", 3],

  // ---- checked arithmetic: the Option-returning ops on i32 and i64 ----
  // Each probe folds Some/None to an exact main() value at the boundaries
  // the documentation names: MAX+1 / MIN-1 for add and sub, MIN * -1 (THE
  // multiplication overflow) for mul, the zero divisor and MIN / -1 (the
  // corner the raw operator traps on) for div, and MIN % -1 answering 0 for
  // rem. MIN is spelled `-2147483647 - 1` because the literal itself must
  // fit the type before the minus is a unary operator.
  ["arith/i32-checked-add", 'fn main() -> i32 {\n  let max: i32 = 2147483647;\n  let ok = max.checked_add(-1);\n  let over = max.checked_add(1);\n  let a = match ok {\n    Some(v) => v,\n    None => 0,\n  };\n  let b = match over {\n    Some(_) => 1,\n    None => 2,\n  };\n  return a - 2147483646 + b;\n}\n', "", 2],
  ["arith/i32-checked-sub", 'fn main() -> i32 {\n  let min: i32 = -2147483647 - 1;\n  let over = min.checked_sub(1);\n  let ok = min.checked_sub(min);\n  let b = match over {\n    Some(_) => 1,\n    None => 20,\n  };\n  let c = match ok {\n    Some(v) => v,\n    None => -1,\n  };\n  return b + c;\n}\n', "", 20],
  ["arith/i32-checked-mul", 'fn main() -> i32 {\n  let min: i32 = -2147483647 - 1;\n  let max: i32 = 2147483647;\n  let theOne = min.checked_mul(-1);\n  let ok = max.checked_mul(-1);\n  let a = match theOne {\n    Some(_) => 1,\n    None => 3,\n  };\n  let v = match ok {\n    Some(x) => x,\n    None => 0,\n  };\n  return a * 2 + v + 2147483647;\n}\n', "", 6],
  ["arith/i32-checked-div", 'fn main() -> i32 {\n  let min: i32 = -2147483647 - 1;\n  let impossible = min.checked_div(-1);\n  let byZero = min.checked_div(0);\n  let ok = min.checked_div(2);\n  let a = match impossible {\n    Some(_) => 1,\n    None => 3,\n  };\n  let b = match byZero {\n    Some(_) => 1,\n    None => 5,\n  };\n  let v = match ok {\n    Some(x) => x,\n    None => 0,\n  };\n  let mut r = a * 100 + b * 10;\n  if v == -1073741824 {\n    r += 7;\n  }\n  return r;\n}\n', "", 357],
  ["arith/i32-checked-rem", 'fn main() -> i32 {\n  let min: i32 = -2147483647 - 1;\n  let minNegOne = min.checked_rem(-1);\n  let byZero = min.checked_rem(0);\n  let ok = min.checked_rem(3);\n  let a = match minNegOne {\n    Some(0) => 7,\n    Some(_) => 6,\n    None => 5,\n  };\n  let b = match byZero {\n    Some(_) => 1,\n    None => 50,\n  };\n  let v = match ok {\n    Some(x) => x,\n    None => 0,\n  };\n  let mut r = a + b;\n  if v == -2 {\n    r += 300;\n  }\n  return r;\n}\n', "", 357],
  ["arith/i64-checked", 'fn main() -> i64 {\n  let max: i64 = 9223372036854775807;\n  let min: i64 = -9223372036854775807 - 1;\n  let addOk = max.checked_add(-1);\n  let addOver = max.checked_add(1);\n  let mulTheOne = min.checked_mul(-1);\n  let divTheOne = min.checked_div(-1);\n  let remZero = min.checked_rem(0);\n  let remTheOne = min.checked_rem(-1);\n  let a = match addOver {\n    Some(_) => 1i64,\n    None => 2i64,\n  };\n  let b = match mulTheOne {\n    Some(_) => 1i64,\n    None => 3i64,\n  };\n  let c = match divTheOne {\n    Some(_) => 1i64,\n    None => 5i64,\n  };\n  let d = match remZero {\n    Some(_) => 1i64,\n    None => 7i64,\n  };\n  let e = match remTheOne {\n    Some(0) => 11i64,\n    Some(_) => 1i64,\n    None => 1i64,\n  };\n  let v = match addOk {\n    Some(x) => x,\n    None => 0i64,\n  };\n  return a * 100 + b * 30 + c * 10 + d * 3 + e + (v - 9223372036854775806);\n}\n', "", 372n],

  // ---- float math: the one-instruction intrinsics the doc spells ----
  // ceil rounds toward positive infinity, trunc toward zero (they differ on
  // the negatives), and copysign keeps the magnitude and takes y's sign
  // bit, both directions. f32's table is the same surface at f32 width.
  ["math/f64-ceil-trunc", 'fn main() -> i32 {\n  let a: f64 = 2.1;\n  let b: f64 = -3.9;\n  if a.ceil() != 3.0 {\n    return 1;\n  }\n  if b.ceil() != -3.0 {\n    return 2;\n  }\n  if a.trunc() != 2.0 {\n    return 3;\n  }\n  if b.trunc() != -3.0 {\n    return 4;\n  }\n  return 5;\n}\n', "", 5],
  ["math/f64-copysign", 'fn main() -> i32 {\n  let m: f64 = 3.5;\n  let neg: f64 = -3.5;\n  if m.copysign(-1.0) != -3.5 {\n    return 1;\n  }\n  if neg.copysign(1.0) != 3.5 {\n    return 2;\n  }\n  if neg.copysign(-1.0) != -3.5 {\n    return 3;\n  }\n  if m.copysign(1.0) != 3.5 {\n    return 4;\n  }\n  return 5;\n}\n', "", 5],
  ["math/f32-ceil-trunc", 'fn main() -> i32 {\n  let a: f32 = 2.5f32;\n  let b: f32 = -3.5f32;\n  if a.ceil() != 3.0f32 {\n    return 1;\n  }\n  if b.ceil() != -3.0f32 {\n    return 2;\n  }\n  if a.trunc() != 2.0f32 {\n    return 3;\n  }\n  if b.trunc() != -3.0f32 {\n    return 4;\n  }\n  return 5;\n}\n', "", 5],
  ["math/f32-copysign", 'fn main() -> i32 {\n  let m: f32 = 3.5f32;\n  let neg: f32 = -3.5f32;\n  if m.copysign(-1.0f32) != -3.5f32 {\n    return 1;\n  }\n  if neg.copysign(1.0f32) != 3.5f32 {\n    return 2;\n  }\n  if neg.copysign(-1.0f32) != -3.5f32 {\n    return 3;\n  }\n  return 4;\n}\n', "", 4],

  // ---- match ----
  ["match/i32-lit", 'fn main() -> i32 {\n  let x = 2;\n  match x {\n    1 => {\n      return 10;\n    }\n    2 => {\n      return 20;\n    }\n    _ => {\n      return 30;\n    }\n  }\n}\n', "", 20],
  ["match/string-lit", 'fn main() -> i32 {\n  let s = "hi";\n  match s {\n    "hi" => {\n      return 1;\n    }\n    _ => {\n      return 2;\n    }\n  }\n}\n', "", 1],
  ["match/bool-both", 'fn main() -> i32 {\n  let b = false;\n  match b {\n    true => {\n      return 1;\n    }\n    false => {\n      return 2;\n    }\n  }\n}\n', "", 2],
  ["match/nested", 'enum Inner {\n  A(i32),\n  B\n}\nenum Outer {\n  W(Inner),\n  Z\n}\nfn main() -> i32 {\n  let o = Outer::W(Inner::A(5));\n  match o {\n    Outer::W(Inner::A(n)) => {\n      return n;\n    }\n    Outer::W(Inner::B) => {\n      return 0;\n    }\n    Outer::Z => {\n      return 0;\n    }\n    _ => {\n      return 0;\n    }\n  }\n}\n', "", 5],
  ["match/multi-payload", 'enum E {\n  Two(i32, i32),\n  One(i32)\n}\nfn main() -> i32 {\n  match E::Two(20, 22) {\n    E::Two(a, b) => {\n      return a + b;\n    }\n    E::One(v) => {\n      return v;\n    }\n  }\n}\n', "", 42],
  ["match/multi-payload-heap-no-leak", 'enum E {\n  Pair(string, i32),\n  None2\n}\nfn main() -> i32 {\n  let e = E::Pair("abc", 4);\n  match e {\n    E::Pair(s, n) => {\n      return s.len() + n;\n    }\n    E::None2 => {\n      return 0;\n    }\n  }\n}\n', "", 7],
  // A closure created INSIDE a match arm, capturing the arm's heap payload
  // (the string) and its value payload: the arm's locals flow into the
  // closure env and both die at the arm's exit, so the match join's state
  // merge (distinct from an if/else join) must keep the RC balanced. 50
  // rounds over a 4-element enum array; per round 5 + 2*100+3 + 7 +
  // 3*100+40 = 555.
  ["match/arm-closure-captures-payload", 'enum E {\n  One(i32),\n  Two(string, i32),\n}\nfn main() -> i32 {\n  let es: Array[E] = Array.new();\n  es.push(E::One(5));\n  es.push(E::Two("ab", 3));\n  es.push(E::One(7));\n  es.push(E::Two("cde", 40));\n  let mut total = 0;\n  let mut round = 0;\n  while round < 50 {\n    let mut i = 0;\n    while i < es.len() {\n      total += match es.get(i) {\n        E::One(n) => n,\n        E::Two(s, n) => {\n          let f = fn() -> i32 { s.len() * 100 + n };\n          f()\n        },\n      };\n      i += 1;\n    }\n    round += 1;\n  }\n  return total;\n}\n', "", 27750],
  ["match/nested-literal", 'enum I {\n  V(i32)\n}\nenum O {\n  W(I)\n}\nfn main() -> i32 {\n  let o = O::W(I::V(9));\n  match o {\n    O::W(I::V(9)) => {\n      return 1;\n    }\n    O::W(_) => {\n      return 2;\n    }\n  }\n}\n', "", 1],
  ["match/deep-2000-arms", deepMatchSrc, "", 2],
  // A statement match whose arm blocks end in `return` has no tail, so the
  // lowerer writes a default into the match's i64 carrier. That default must
  // be an i64 zero — an i32 one fails engine-side wasm validation.
  ["match/stmt-return-i64", 'fn pick(n: i64) -> i64 {\n  match n {\n    0 => {\n      return 5;\n    }\n    _ => {\n      return 6;\n    }\n  }\n}\nfn main() -> i64 {\n  return pick(0) + pick(3) * 10;\n}\n', "", 65n],
  // ---- the language-ergonomics surfaces: `loop`, arm-body `return`, ----
  // ---- top-level constants (each probe one claim, leak-checked).     ----

  // The divergence loop: exits through break, counts exactly; a proven-
  // diverging loop (no break) ends the fn without a tail return; the
  // labeled form crosses two loop boundaries and consumes both flags.
  ["loop/break-count", 'fn main() -> i32 {\n  let mut n = 0;\n  loop {\n    if n >= 7 {\n      break;\n    }\n    n += 1;\n  }\n  return n;\n}\n', "", 7],
  ["loop/diverging-no-tail", 'fn spin(pump: i32) -> i32 {\n  loop {\n    let x = pump * 2;\n    if x > 10 {\n      return x;\n    }\n  }\n}\nfn main() -> i32 {\n  spin(6)\n}\n', "", 12],
  ["loop/labeled-nested-exit", 'fn main() -> i32 {\n  let mut k = 0;\n  outer: loop {\n    inner: loop {\n      if k >= 3 {\n        break;\n      }\n      k += 1;\n    }\n    if k > 10 {\n      break outer;\n    }\n    k += 100;\n  }\n  return k;\n}\n', "", 103],
  // A loop {} after a conditional return compiles (divergence proven, no
  // tail owed) and the run answers before the loop.
  ["loop/stop-before-diverge", 'fn stopAt(n: i32) -> i32 {\n  if n > 0 {\n    return n;\n  }\n  loop {}\n}\nfn main() -> i32 {\n  stopAt(5)\n}\n', "", 5],
  ["loop/expr-position-reject", 'fn main() -> i32 {\n  let v = loop { break; };\n  return v;\n}\n', "COMPILE-REJECT", 0],
  ["loop/identifier-now-keyword-reject", 'fn main() -> i32 {\n  let loop = 1;\n  return loop;\n}\n', "COMPILE-REJECT", 0],

  // `return` as a match arm's body: the shorthand parses without braces,
  // the diverging arm rides beside value-carrying arms (its value never
  // observed), and exhaustiveness/type machinery stays intact.
  ["arm-return/shorthand", 'fn classify(n: i32) -> i32 {\n  let v = match n {\n    0 => return -1,\n    1 => 10,\n    _ => 20,\n  };\n  return v;\n}\nfn main() -> i32 {\n  return classify(0) + classify(1) + classify(9);\n}\n', "", 29],
  ["arm-return/guarded", 'fn gate(n: i32) -> i32 {\n  return match n {\n    9 if n > 5 => return 99,\n    _ => 1,\n  };\n}\nfn main() -> i32 {\n  return gate(9) + gate(2);\n}\n', "", 100],
  ["arm-return/block-spelling-too", 'fn f(n: i32) -> i32 {\n  let v = match n {\n    0 => { return 9; }\n    _ => 10,\n  };\n  return v;\n}\nfn main() -> i32 {\n  return f(1);\n}\n', "", 10],
  ["arm-return/disagreement-still-reject", 'fn f(n: i32) -> i32 {\n  let v = match n {\n    0 => 1,\n    _ => "two",\n  };\n  return v;\n}\n', "COMPILE-REJECT", 0],
  ["arm-return/non-exhaustive-still-reject", 'enum E { A, B }\nfn f(e: E) -> i32 {\n  let v = match e {\n    E::A => return 1,\n  };\n  return v;\n}\n', "COMPILE-REJECT", 0],

  // Top-level constants: inlined at every use site like the literal they
  // replace; every scalar literal kind; module constants via import;
  // computed initializers refused (E0217); never an ABI export.
  ["const/scalar-kinds", 'const N: i32 = 42;\nconst NEG: i32 = -7;\nconst PI: f64 = 3.141592653589793;\nconst FLAG: bool = true;\nconst WORD: string = "word";\nfn hit(c: bool) -> i32 {\n  if c { 1 } else { 0 }\n}\nfn main() -> i32 {\n  return N + NEG + hit(PI > 3.1) + hit(FLAG) + hit(WORD == "word");\n}\n', "", 38],
  ["const/inline-at-every-use", 'const K: i32 = 5;\nfn add(v: i32) -> i32 {\n  v + K\n}\nfn main() -> i32 {\n  let f = fn(x: i32) -> i32 { x * K };\n  return add(K) + f(K);\n}\n', "", 35],
  ["const/computed-init-reject", 'fn one() -> i32 { 1 }\nconst X: i32 = one();\nfn main() -> i32 { 0 }\n', "COMPILE-REJECT", 0],
  ["const/fn-name-collision-reject", 'const X: i32 = 1;\nfn X() -> i32 { 0 }\nfn main() -> i32 { 0 }\n', "COMPILE-REJECT", 0],
  ["const/not-callable-reject", 'const SCALE: i32 = 3;\nfn main() -> i32 { SCALE() }\n', "COMPILE-REJECT", 0],
  ["const/annotation-mismatch-reject", 'const X: i32 = 1.5;\nfn main() -> i32 { 0 }\n', "COMPILE-REJECT", 0],
  ["const/module-import", 'MODCONST import "lib";\n\nfn main() -> i32 {\n  lib::scale(lib::SCALE)\n}\n', "", 9],

  // ---- pub: one meaning, every file ----
  // `pub` marks an item as its module's surface on every kind of item. A
  // non-root file's pub struct, enum, trait and const are all usable through
  // the import (construct, match, qualified read, trait method through the
  // module's own impl), leak-free; the root file's own pub items carry no
  // refusal either. Only a root-file `pub fn` exports to the host.
  ["modsurf/pub-surface-import", 'MODSURF import "lib";\n\nfn main() -> i32 {\n  let m = lib::Meter { v: 7 };\n  let u = lib::Unit::M;\n  let rendered = match u { lib::Unit::M => m.labeled(), lib::Unit::Cm => 0 };\n  let scaled = lib::scaled(5);\n  println("${lib::SCALE} ${rendered} ${scaled}");\n  return lib::SCALE + rendered + scaled;\n}\n', "3 7 15\n", 25],
  ["pub/root-surface-kinds", 'pub struct Pt {\n  x: i32\n}\npub enum Side {\n  L,\n  R(i32)\n}\npub trait Spot {\n  fn at(self) -> i32;\n}\npub const K: i32 = 4;\nimpl Spot for Pt {\n  fn at(self) -> i32 {\n    self.x\n  }\n}\nfn main() -> i32 {\n  let p = Pt { x: 6 };\n  let hit = match Side::R(2) {\n    Side::L => 0,\n    Side::R(n) => n,\n  };\n  return p.at() * K + hit;\n}\n', "", 26],

  // Enum-payload arms with early returns exercise the same carrier default.
  ["match/enum-early-return-i64", 'enum Opt {\n  Some(i64),\n  None\n}\nfn unwrap(o: Opt) -> i64 {\n  match o {\n    Opt::Some(v) => {\n      return v;\n    }\n    Opt::None => {\n      return -1;\n    }\n  }\n}\nfn main() -> i64 {\n  return unwrap(Opt::Some(41)) + 1;\n}\n', "", 42n],

  // String character access: iteration, char-indexed lookup, char vs byte
  // counts, the snapshot law, and Bytes keys hashing/comparing by content.
  ["string/for-accents", 'fn main() -> i32 {\n  let mut n = 0;\n  for c in "héllo" {\n    n += c as i32 / 100;\n  }\n  return n;\n}\n', "", 6],
  ["string/char-at-none", 'fn main() -> i32 {\n  let s = "héllo";\n  match s.charAt(1) {\n    Some(c) => {\n      return c as i32;\n    }\n    None => {\n      return 0;\n    }\n  }\n}\n', "", 233],
  ["string/char-at-out-of-range", 'fn main() -> i32 {\n  let s = "hé";\n  match s.charAt(2) {\n    Some(_) => {\n      return 1;\n    }\n    None => {\n      return 2;\n    }\n  }\n}\n', "", 2],
  ["string/chars-count-vs-len", 'fn main() -> i32 {\n  let s = "😀😀";\n  return s.charsCount() * 100 + s.len();\n}\n', "", 208],
  ["string/chars-snapshot", 'fn main() -> i32 {\n  let cs = "aé😀".chars();\n  return cs.len() * 10 + cs.get(1) as i32 / 100;\n}\n', "", 32],
  // The string header's ASCII flag (bit 31 of the capacity word) must tell
  // the truth at every construction site: charAt(i) answers the same
  // character the chars() snapshot yields at i for every index, charsCount
  // answers the enumeration count, and out-of-range or negative indexes stay
  // None. A flag wrongly set on non-ASCII bytes breaks charAt's index math
  // and turns these arms red; a flag left clear only costs the walk.
  // Sites: literals (ASCII, mixed script, astral, combining marks), the
  // concat fold, the in-place += growth in both flag directions,
  // interpolation pieces, and the empty string.
  ["string/ascii-law-sites", `fn probe(s: string) -> i32 {
  let copy = s;
  let cs = copy.chars();
  let n = cs.len();
  let mut i = 0;
  while i < n {
    match s.charAt(i) {
      Some(c) => {
        if c != cs.get(i) {
          return -1;
        }
      }
      None => {
        return -1;
      }
    }
    i += 1;
  }
  match s.charAt(n) {
    Some(_) => {
      return -1;
    }
    None => {}
  }
  match s.charAt(-1) {
    Some(_) => {
      return -1;
    }
    None => {}
  }
  return n;
}
fn main() -> i32 {
  if probe("plain ascii text") != 16 { return 1; }
  if probe("héllo wörld") != 11 { return 2; }
  if probe("😀😀 x") != 4 { return 3; }
  if probe("e\\u0301d") != 3 { return 4; }
  if probe("aé😀b mix") != 8 { return 5; }
  if probe("plain" + "héllo") != 10 { return 6; }
  if probe("héllo" + "😀" + "ok") != 8 { return 7; }
  let mut s = "s";
  s += "é";
  s += "t";
  s += "😀";
  s += "!";
  if probe(s) != 5 { return 8; }
  let mut t = "q";
  t += "w";
  t += "e";
  if probe(t) != 3 { return 9; }
  // In-place growth with a flag FLIP: the doubling fresh-alloc of "abcdef"
  // (6 bytes in a capacity-8 object) leaves spare capacity, so the last
  // append lands IN PLACE on a heap string whose flag is set — the flag
  // rewrite under the copy is what clears it. A stale flag would make
  // charAt read é's bytes (0xc3 0xa9) instead of the character here.
  let mut v = "ab";
  v += "cd";
  v += "ef";
  v += "é";
  if probe(v) != 7 { return 13; }
  if probe("\${'x'}=\${3}\${'😀'}") != 4 { return 10; }
  let lit = "héllo";
  if probe("\${lit} n=\${12} c=\${'É'}") != 14 { return 11; }
  if probe("") != 0 { return 12; }
  return 0;
}
`, "", 0],
  // The from_bytes decoder's flag: strict answers Some only on clean input
  // (ASCII bytes set the flag, any byte >= 0x80 leaves it clear), and lossy
  // builds the replaced string with the flag clear — one U+FFFD per maximal
  // ill-formed subsequence counts as two characters here.
  ["string/ascii-law-from-bytes", `fn probe(s: string) -> i32 {
  let copy = s;
  let cs = copy.chars();
  let n = cs.len();
  let mut i = 0;
  while i < n {
    match s.charAt(i) {
      Some(c) => {
        if c != cs.get(i) {
          return -1;
        }
      }
      None => {
        return -1;
      }
    }
    i += 1;
  }
  return n;
}
fn main() -> i32 {
  let mut g = Bytes.new();
  g.push(104);
  g.push(105);
  g.push(33);
  let a = match string::from_bytes(g) {
    Some(s) => probe(s),
    None => -2,
  };
  if a != 3 {
    return 1;
  }
  let mut e = Bytes.new();
  e.push(0xc3);
  e.push(0xa9);
  let b = match string::from_bytes(e) {
    Some(s) => probe(s),
    None => -2,
  };
  if b != 1 {
    return 2;
  }
  let mut bad = Bytes.new();
  bad.push(0xc0);
  bad.push(0x80);
  let c = probe(string::from_bytes_lossy(bad));
  if c != 2 {
    return 3;
  }
  return 0;
}
`, "", 0],
  // readLine builds its lines through rho_alloc_string (and rho_str_concat
  // across a queue spill), so every line it serves must satisfy the same
  // flag law — short mixed script, a long ASCII line that forces the spill,
  // and a long non-ASCII line whose spill must leave the flag clear.
  // (STDIN marker: the runner feeds the bytes below through fd_read.)
  ["string/ascii-law-read-line", `fn probe(s: string) -> i32 {
  let copy = s;
  let cs = copy.chars();
  let n = cs.len();
  let mut i = 0;
  while i < n {
    match s.charAt(i) {
      Some(c) => {
        if c != cs.get(i) {
          return -1;
        }
      }
      None => {
        return -1;
      }
    }
    i += 1;
  }
  return n;
}
fn main() -> i32 {
  let a = readLine();
  let n1 = probe(a);
  let b = readLine();
  let n2 = probe(b);
  let c = readLine();
  let n3 = probe(c);
  return n1 * 1000000 + n2 * 100 + n3;
}
`, "STDIN", { feed: "héllo ☃\n" + "a".repeat(1100) + "\n" + "é".repeat(600) + "\n", want: 7110600 }],
  // Unicode escapes: \uXXXX (exactly four hex digits) and \u{...} (one to six)
  // decode to the same scalars as the written characters; the brace form
  // reaches astral code points, and char literals take both forms.
  ["escape/u-four-digit", 'fn main() -> i32 {\n  let s = "\\u00e9\\u00C9";\n  if s != "éÉ" {\n    return 1;\n  }\n  return s.len() * 10 + s.charsCount();\n}\n', "", 42],
  ["escape/u-brace-astral", 'fn main() -> i32 {\n  let s = "\\u{1F600}";\n  if s.len() != 4 || s.charsCount() != 1 {\n    return 1;\n  }\n  if s != "😀" {\n    return 2;\n  }\n  return 7;\n}\n', "", 7],
  ["escape/u-char-literal", 'fn main() -> i32 {\n  let c = \'\\u{2949}\';\n  let d = \'\\u2949\';\n  if c != d {\n    return 1;\n  }\n  return c as i32 / 10569;\n}\n', "", 1],
  ["escape/u-interp", 'fn main() -> i32 {\n  let s = "\\u{41}${1 + 1}\\u0042";\n  if s == "A2B" {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  // string <-> bytes: strict from_bytes is None on any ill-formed byte
  // (overlong C0 80, surrogate ED A0 80, above U+10FFFF F4 90 80 80,
  // truncated E2 82 at the end) and Some on clean text; lossy replaces with
  // one U+FFFD per MAXIMAL ill-formed subsequence (C0 80 -> two, ED A0 80 ->
  // three, truncated F0 9F 98 at end -> one); intoBytes moves the bytes and
  // the strict form round-trips them.
  ["str/from-bytes-strict", 'fn main() -> i32 {\n  let mut g = Bytes.new();\n  g.push(104);\n  g.push(105);\n  let mut bad = Bytes.new();\n  bad.push(0xc0);\n  bad.push(0x80);\n  let mut trunc = Bytes.new();\n  trunc.push(0xe2);\n  trunc.push(0x82);\n  let ok = match string::from_bytes(g) {\n    Some(s) => {\n      if s == "hi" {\n        1\n      } else {\n        0\n      }\n    }\n    None => 0,\n  };\n  let no1 = match string::from_bytes(bad) {\n    Some(_) => 1,\n    None => 0,\n  };\n  let no2 = match string::from_bytes(trunc) {\n    Some(_) => 1,\n    None => 0,\n  };\n  return ok * 100 + no1 * 10 + no2;\n}\n', "", 100],
  ["str/from-bytes-lossy", 'fn main() -> i32 {\n  let mut c080 = Bytes.new();\n  c080.push(0xc0);\n  c080.push(0x80);\n  let mut eda080 = Bytes.new();\n  eda080.push(0xed);\n  eda080.push(0xa0);\n  eda080.push(0x80);\n  let mut trunc = Bytes.new();\n  trunc.push(0xf0);\n  trunc.push(0x9f);\n  trunc.push(0x98);\n  let a = string::from_bytes_lossy(c080).len();\n  let b = string::from_bytes_lossy(eda080).len();\n  let c = string::from_bytes_lossy(trunc).len();\n  return a * 100 + b * 10 + c;\n}\n', "", 693],
  ["str/into-bytes-roundtrip", 'fn main() -> i32 {\n  let s = "héllo 😀";\n  let b = s.intoBytes();\n  if b.len() != 11 {\n    return 1;\n  }\n  match string::from_bytes(b) {\n    Some(t) => {\n      if t == s {\n        return 7;\n      }\n      return 2;\n    }\n    None => {\n      return 3;\n    }\n  }\n}\n', "", 7],
  ["bytes/map-key-content-eq", 'fn main() -> i32 {\n  let mut m: Map[Bytes, i32] = Map.new();\n  let mut k1 = Bytes.new();\n  k1.push(104);\n  let mut k2 = Bytes.new();\n  k2.push(104);\n  m.set(k1, 5);\n  m.set(k2, 7);\n  let mut probe = Bytes.new();\n  probe.push(104);\n  match m.get(probe) {\n    Some(v) => {\n      return m.len() * 10 + v;\n    }\n    None => {\n      return 0;\n    }\n  }\n}\n', "", 17],
  // Bytes index write: `b[i] = v` overwrites one byte in place (the store
  // keeps the value's low eight bits, push's law), the 0/255 edges read back
  // exactly, and the buffer ends leak-free.
  ["bytes/index-write-edges", 'fn main() -> i32 {\n  let mut b = Bytes.new();\n  b.push(0);\n  b.push(255);\n  b[0] = 255;\n  b[1] = 0;\n  b.set(0, 0);\n  bytes_set(b, 1, 255);\n  return b[0] + b[1];\n}\n', "", 255],
  // The compound form reads the byte as i32, applies the operator and stores
  // the low eight bits: 250 + 8 wraps to 2 inside a loop (the shape the hoist
  // guards), and the loop ends at zero live objects.
  ["bytes/index-compound-loop", 'fn main() -> i32 {\n  let mut b = Bytes.new();\n  b.push(250);\n  b.push(10);\n  let mut i = 0;\n  while i < 2 {\n    b[i] += 8;\n    i += 1;\n  }\n  return b[0] * 100 + b[1];\n}\n', "", 218],

  // ---- closures & function values ----
  // Method value: `h.op` is a closure over a by-value copy of the receiver.
  ["mval/struct-receiver", 'struct Counter {\n  n: i32\n}\nimpl Counter {\n  fn bump(self) -> i32 {\n    return self.n + 1;\n  }\n}\nfn main() -> i32 {\n  let c = Counter {\n    n: 41\n  };\n  let f = c.bump;\n  return f() + f();\n}\n', "", 84],
  // Mutable capture: the closure and the enclosing function share one cell.
  ["mutcap/increment", 'fn main() -> i32 {\n  let mut x = 0;\n  let inc = fn() -> unit {\n    x += 1;\n  };\n  inc();\n  inc();\n  x = 40;\n  return x;\n}\n', "", 40],
  // Two closures over one cell: writes through either are visible to both.
  ["mutcap/two-closures", 'fn main() -> i32 {\n  let mut x = 0;\n  let inc = fn() -> unit {\n    x += 2;\n  };\n  let get = fn() -> i32 {\n    return x;\n  };\n  inc();\n  inc();\n  let seen = get();\n  x = 41;\n  return seen + get();\n}\n', "", 45],
  // A loop declaration allocates a fresh cell per iteration.
  ["mutcap/loop-cells", 'fn main() -> i32 {\n  let fns: Array[() -> i32] = Array.new();\n  for i in 0..3 {\n    let mut x = i * 10;\n    fns.push(fn() -> i32 {\n      x += 1;\n      return x;\n    });\n  }\n  return fns.get(0)() + fns.get(1)() + fns.get(2)() + fns.get(1)();\n}\n', "", 45],
  // The cell outlives its function inside the closure env; freed with the last env (no leak).
  ["mutcap/escape-no-leak", 'fn makeCounter() -> () -> i32 {\n  let mut n = 0;\n  return fn() -> i32 {\n    n += 1;\n    return n;\n  };\n}\nfn main() -> i32 {\n  let fns: Array[() -> i32] = Array.new();\n  fns.push(makeCounter());\n  fns.push(makeCounter());\n  let a = fns.get(0)();\n  let b = fns.get(0)();\n  let c = fns.get(1)();\n  return a * 100 + b * 10 + c;\n}\n', "", 121],
  ["closure/basic", 'fn main() -> i32 {\n  let f = fn(x: i32) -> i32 {\n    return x * 2;\n  };\n  return f(21);\n}\n', "", 42],
  ["closure/capture-value", 'fn main() -> i32 {\n  let n = 10;\n  let f = fn(x: i32) -> i32 {\n    return x + n;\n  };\n  return f(5);\n}\n', "", 15],
  ["closure/capture-heap-no-leak", 'fn main() -> i32 {\n  let s = "abc";\n  let f = fn() -> i32 {\n    return s.len();\n  };\n  return f();\n}\n', "", 3],
  ["closure/fn-type-field", 'struct Hold {\n  op: (i32) -> i32\n}\nfn main() -> i32 {\n  let h = Hold {\n    op: fn(x: i32) -> i32 {\n      return x + 1;\n    }\n  };\n  return h.op(41);\n}\n', "", 42],
  ["closure/fn-value", 'fn twice(x: i32) -> i32 {\n  return x * 2;\n}\nfn apply(f: (i32) -> i32, v: i32) -> i32 {\n  return f(v);\n}\nfn main() -> i32 {\n  return apply(twice, 8);\n}\n', "", 16],
  ["closure/array-of-fn", 'fn main() -> i32 {\n  let a: Array[(i32) -> i32] = Array.new();\n  a.push(fn(x: i32) -> i32 {\n    return x + 1;\n  });\n  a.push(fn(x: i32) -> i32 {\n    return x * 3;\n  });\n  return a.get(0)(1) + a.get(1)(2);\n}\n', "", 8],

  // ---- generics ----
  ["generic/struct", 'struct Pair[T] {\n  a: T,\n  b: T\n}\nfn main() -> i32 {\n  let p: Pair[i32] = Pair {\n    a: 1,\n    b: 2\n  };\n  return p.a + p.b;\n}\n', "", 3],
  ["generic/struct-heap-no-leak", 'struct Pair[T] {\n  a: T,\n  b: T\n}\nfn main() -> i32 {\n  let p: Pair[string] = Pair {\n    a: "xx",\n    b: "yyy"\n  };\n  return p.a.len() + p.b.len();\n}\n', "", 5],
  ["generic/fn-infer", 'fn id[T](x: T) -> T {\n  return x;\n}\nfn main() -> i32 {\n  return id(5);\n}\n', "", 5],
  ["generic/enum-tree", 'enum Tree[T] {\n  Leaf(T),\n  Node(Tree[T], T)\n}\nfn depth[T](t: Tree[T]) -> i32 {\n  match t {\n    Tree::Leaf(_) => {\n      return 1;\n    }\n    Tree::Node(left, _) => {\n      return 1 + depth(left);\n    }\n  }\n}\nfn main() -> i32 {\n  let t: Tree[i32] = Tree::Node(Tree::Leaf(1), 2);\n  return depth(t);\n}\n', "", 2],
  ["generic/recursive-heap-no-leak", 'enum Tree[T] {\n  Leaf(T),\n  Node(Tree[T], T)\n}\nfn main() -> i32 {\n  let t: Tree[string] = Tree::Node(Tree::Leaf("a"), "b");\n  match t {\n    Tree::Node(l, s) => {\n      return l_depth(l) + s.len();\n    }\n    Tree::Leaf(_) => {\n      return 0;\n    }\n  }\n}\nfn l_depth[T](t: Tree[T]) -> i32 {\n  return 1;\n}\n', "", 2],
  // Explicit type arguments at call sites: the typed generic call pins its
  // parameter, the zero-sample constructor (no argument carries T) runs only
  // through the list, and the typed constructor sugar and variant constructor
  // resolve nominally. Every probe's run ends leak-free by the runner's law.
  ["generic/typed-call-args", 'fn id[T](x: T) -> T {\n  return x;\n}\nfn main() -> i32 {\n  return id[i32](5);\n}\n', "", 5],
  ["generic/typed-args-zero-sample", 'struct Stack[T] {\n  items: Array[T],\n}\nfn newStack[T]() -> Stack[T] {\n  return Stack { items: Array.new() };\n}\nfn main() -> i32 {\n  let s = newStack[i64]();\n  s.items.push(3i64);\n  let m = Map.new[string, i32]();\n  m.set("a", s.items.len());\n  let e = Result::Err[i32, string]("bad");\n  let mut total = 0;\n  match e {\n    Result::Ok(v) => {\n      total += v;\n    }\n    Result::Err(msg) => {\n      total += msg.len();\n    }\n  }\n  match m.get("a") {\n    Option::Some(v) => {\n      total += v;\n    }\n    Option::None => {\n      total += 1;\n    }\n  }\n  return total + s.items.get(0) as i32;\n}\n', "", 7],

  // ---- input ----
  ["io/read-line", 'fn main() -> i32 {\n  let line = readLine();\n  return line.len();\n}\n', "", 0],

  ["match/or-pattern", 'enum E {\n  A(string),\n  B(string),\n  N\n}\nfn pick(e: E) -> string {\n  match e {\n    E::A(s) | E::B(s) => {\n      return s;\n    }\n    E::N => {\n      return "zz";\n    }\n  }\n}\nfn main() -> i32 {\n  let a = pick(E::A("ab"));\n  let b = pick(E::B("cdef"));\n  return a.len() * 10 + b.len() + pick(E::N).len() - 2;\n}\n', "", 24],
  ["match/or-shared-prefix-no-leak", 'enum E {\n  Pair(string, i32),\n  None2\n}\nfn main() -> i32 {\n  let mut total = 0;\n  let e1 = E::Pair("abcd", 2);\n  match e1 {\n    E::Pair(s, 1) | E::Pair(s, 2) => {\n      total += s.len() * 10;\n    }\n    E::Pair(_, _) => {\n      total += 7;\n    }\n    E::None2 => {}\n  }\n  let e2 = E::Pair("zz", 3);\n  match e2 {\n    E::Pair(s, 1) | E::Pair(s, 2) => {\n      total += s.len() * 10;\n    }\n    E::Pair(_, _) => {\n      total += 7;\n    }\n    E::None2 => {}\n  }\n  return total;\n}\n', "", 47],
  ["match/guard-fallthrough", 'fn f(n: i32) -> i32 {\n  match n {\n    x if x > 100 => {\n      return 1;\n    }\n    x if x > 10 => {\n      return 2;\n    }\n    _ => {\n      return 3;\n    }\n  }\n}\nfn main() -> i32 {\n  return f(500) * 100 + f(50) * 10 + f(5);\n}\n', "", 123],
  ["match/guard-heap-binding", 'enum E {\n  S(string),\n  N\n}\nfn f(e: E) -> i32 {\n  match e {\n    E::S(s) if s.len() > 3 => {\n      return 100;\n    }\n    E::S(s) => {\n      return s.len();\n    }\n    E::N => {\n      return 0;\n    }\n  }\n}\nfn main() -> i32 {\n  return f(E::S("abcdef")) * 10 + f(E::S("ab")) + f(E::N);\n}\n', "", 1002],
  ["match/struct-pattern", 'struct Point {\n  x: i32,\n  y: i32\n}\nfn f(p: Point) -> i32 {\n  match p {\n    Point { x, y: yy } => {\n      return x * 10 + yy;\n    }\n  }\n}\nfn main() -> i32 {\n  return f(Point { x: 3, y: 7 });\n}\n', "", 37],
  ["match/range-pattern", 'fn f(n: i32) -> i32 {\n  match n {\n    1..=5 => {\n      return 1;\n    }\n    6..9 => {\n      return 2;\n    }\n    _ => {\n      return 3;\n    }\n  }\n}\nfn g(c: char) -> i32 {\n  match c {\n    \'a\'..=\'m\' => {\n      return 1;\n    }\n    _ => {\n      return 2;\n    }\n  }\n}\nfn main() -> i32 {\n  return f(3) * 1000 + f(5) * 100 + f(6) * 10 + f(9) + f(20) - 3 + g(\'b\') - 1;\n}\n', "", 1123],
  ["match/float-nan-wildcard", 'fn f(v: f64) -> i32 {\n  match v {\n    1.5 => {\n      return 1;\n    }\n    -2.25 => {\n      return 2;\n    }\n    _ => {\n      return 3;\n    }\n  }\n}\nfn main() -> i32 {\n  let nan = 0.0 / 0.0;\n  return f(1.5) * 1000 + f(-2.25) * 100 + f(nan) * 10 + f(0.1);\n}\n', "", 1233],
  ["match/enum-struct-combo", 'struct Point {\n  x: i32,\n  y: i32\n}\nenum Shape {\n  Pt(Point),\n  Other\n}\nfn area(s: Shape) -> i32 {\n  match s {\n    Shape::Pt(Point { x, y }) => {\n      return x * y;\n    }\n    Shape::Other => {\n      return 0;\n    }\n  }\n}\nfn main() -> i32 {\n  return area(Shape::Pt(Point { x: 4, y: 5 })) * 10 + area(Shape::Other);\n}\n', "", 200],

  ["trait/bound-static", `trait Shape {
  fn area(self) -> i32;
}
struct Circle {
  r: i32,
}
impl Shape for Circle {
  fn area(self) -> i32 {
    return 3 * self.r * self.r;
  }
}
struct Square {
  w: i32,
}
impl Shape for Square {
  fn area(self) -> i32 {
    return self.w * self.w;
  }
}
fn draw[T: Shape](s: T) -> i32 {
  return s.area();
}
fn main() -> i32 {
  let c: Circle = Circle {
    r: 2,
  };
  let s: Square = Square {
    w: 5,
  };
  return draw(c) + draw(s);
}
`, "", 37],
  ["trait/bound-generic-recursion", `trait Shape {
  fn area(self) -> i32;
}
struct Leaf {
  n: i32,
}
impl Shape for Leaf {
  fn area(self) -> i32 {
    return self.n;
  }
}
enum Tree[T] {
  Tip(T),
  Fork(Tree[T], Tree[T]),
}
fn total[T: Shape](t: Tree[T]) -> i32 {
  match t {
    Tree::Tip(x) => {
      return x.area();
    }
    Tree::Fork(a, b) => {
      return total(a) + total(b);
    }
  }
}
fn main() -> i32 {
  let t: Tree[Leaf] = Tree::Fork(Tree::Tip(Leaf {
    n: 4,
  }), Tree::Fork(Tree::Tip(Leaf {
    n: 5,
  }), Tree::Tip(Leaf {
    n: 6,
  })));
  return total(t);
}
`, "", 15],
  ["trait/bound-generic-impl", `trait Draw {
  fn draw(self) -> i32;
}
struct Dot {
  n: i32,
}
impl Draw for Dot {
  fn draw(self) -> i32 {
    return self.n;
  }
}
struct Wrap[T: Draw] {
  inner: T,
}
impl Draw for Wrap[T] {
  fn draw(self) -> i32 {
    return self.inner.draw() + 100;
  }
}
fn render[T: Draw](x: T) -> i32 {
  return x.draw();
}
fn main() -> i32 {
  let w: Wrap[Dot] = Wrap {
    inner: Dot {
      n: 7,
    },
  };
  return render(w);
}
`, "", 107],
  ["trait/bound-missing-impl", `trait Shape {
  fn area(self) -> i32;
}
fn draw[T: Shape](s: T) -> i32 {
  return s.area();
}
fn main() -> i32 {
  return draw(5);
}
`, "COMPILE-REJECT", 0],

  ["iter/set", 'fn main() -> i32 {\n  let s: Set[i32] = Set.new();\n  s.add(3);\n  s.add(1);\n  s.add(4);\n  s.add(1);\n  let mut sum = 0;\n  for x in s {\n    sum += x;\n  }\n  return sum;\n}\n', "", 8],
  ["iter/bytes", 'fn main() -> i32 {\n  let b = Bytes.new();\n  b.push(10);\n  b.push(20);\n  b.push(30);\n  b.push(255);\n  b.push(300);\n  let mut sum: i32 = 0;\n  for v in b {\n    sum += v as i32;\n  }\n  return sum;\n}\n', "", 359],
  ["iter/map-keys", 'fn main() -> i32 {\n  let m: Map[i32, i32] = Map.new();\n  m.set(4, 40);\n  m.set(2, 20);\n  m.set(9, 90);\n  m.set(4, 41);\n  let mut sum = 0;\n  for k in m.keys() {\n    sum += k;\n  }\n  for v in m.values() {\n    sum += v;\n  }\n  return sum;\n}\n', "", 166],
  // The in-place update law: set on an existing key overwrites the entry's
  // value slot and keeps its position in the table's slot order (no remove +
  // reinsert), the replaced heap value is released exactly once, and a pair
  // taken out before the update keeps the OLD value readable. A leak would
  // end this probe with live objects; a double release would corrupt the
  // snapshot pair.
  ["map/set-updates-in-place", 'fn main() -> i32 {\n  let m: Map[string, string] = Map.new();\n  m.set("a", "one");\n  m.set("b", "two");\n  m.set("c", "three");\n  m.remove("b");\n  let mut before = 0;\n  for k in m.keys() {\n    before = before * 31 + k.len();\n  }\n  let mut snap: Array[(string, string)] = Array.new();\n  for kv in m {\n    snap.push(kv);\n  }\n  m.set("a", "ONE");\n  m.set("c", "THREE");\n  m.set("a", "uno");\n  let mut after = 0;\n  for k in m.keys() {\n    after = after * 31 + k.len();\n  }\n  if before != after {\n    return 1;\n  }\n  let mut gotA = "";\n  let mut gotC = "";\n  for kv in snap {\n    if kv.0 == "a" {\n      gotA = kv.1;\n    }\n    if kv.0 == "c" {\n      gotC = kv.1;\n    }\n  }\n  if gotA != "one" {\n    return 2;\n  }\n  if gotC != "three" {\n    return 3;\n  }\n  let mut sum = 0;\n  for v in m.values() {\n    sum += v.len();\n  }\n  if sum != 8 {\n    return 4;\n  }\n  return 0;\n}\n', "", 0],
  ["iter/set-string-no-leak", 'fn main() -> i32 {\n  let s: Set[string] = Set.new();\n  s.add("alpha");\n  s.add("beta");\n  s.add("alpha");\n  let mut n = 0;\n  for t in s {\n    n += t.len();\n  }\n  return n;\n}\n', "", 9],
  ["iter/map-keys-no-leak", 'fn main() -> i32 {\n  let m: Map[string, i32] = Map.new();\n  m.set("a", 5);\n  m.set("bb", 7);\n  m.set("ccc", 9);\n  let mut sum = 0;\n  for k in m.keys() {\n    sum += k.len();\n  }\n  return sum;\n}\n', "", 6],

  // ---- Map.getOr: the presence-tested read ----
  // The hand-rolled `m.get(k).unwrapOr(fb)` shape in one call: the value on
  // a present key, the fallback on an absent one, the receiver keeping its
  // value (both spellings — method and bare builtin — answer the same law).
  ["map/get-or-hit-miss", 'fn main() -> i32 {\n  let m: Map[string, i32] = Map.new();\n  m.set("a", 1);\n  let hit = m.getOr("a", 99);\n  let miss = m.getOr("z", 42);\n  let again = m.getOr("a", -1);\n  let bare = map_get_or(m, "z", 7);\n  if hit != 1 || again != 1 || bare != 7 {\n    return 0 - 1;\n  }\n  return hit + miss + again;\n}\n', "", 44],
  // The fallback is an ORDINARY argument — always evaluated, on a hit
  // included: rho has no lazy arguments. The bump closure runs twice (once
  // for the hit, once for the miss); 122 = hit(1)*100 + miss(2)*10 + count(2).
  ["map/get-or-eager-fallback", 'fn main() -> i32 {\n  let m: Map[string, i32] = Map.new();\n  m.set("a", 1);\n  let mut count = 0;\n  let bump = fn() -> i32 { count += 1; return count; };\n  let hit = m.getOr("a", bump());\n  let miss = m.getOr("z", bump());\n  if count != 2 {\n    return 0 - 1;\n  }\n  return hit * 100 + miss * 10 + count;\n}\n', "", 122],
  // Heap values and heap fallbacks move through the branch with the RC
  // discipline: the temp Option dies on both arms, the map keeps its entry.
  ["map/get-or-str-no-leak", 'fn main() -> i32 {\n  let m: Map[string, string] = Map.new();\n  m.set("k", "hello");\n  let hit = m.getOr("k", "fallback");\n  let miss = m.getOr("missing", "fallback2");\n  if hit.charsCount() != 5 || miss != "fallback2" {\n    return 0 - 1;\n  }\n  return hit.charsCount();\n}\n', "", 5],
  // The miss is a READ, never a write: the fallback is not inserted (no
  // setdefault), the zero-length map stays at zero entries, and the same
  // absent key misses again to the new fallback. 41*100 + 0*10 + 7.
  ["map/get-or-miss-no-insert", 'fn main() -> i32 {\n  let m: Map[string, i32] = Map.new();\n  let f1 = m.getOr("gone", 41);\n  let size = m.len();\n  let f2 = m.getOr("gone", 7);\n  return f1 * 100 + size * 10 + f2;\n}\n', "", 4107],
  // Map[Bytes, V] keys read by content, and getOr rides the same lookup
  // get does: a fresh Bytes carrying equal bytes HITS the entry, a
  // different content (the empty buffer) misses. 9*10 + 3.
  ["map/get-or-bytes-key-law", 'fn main() -> i32 {\n  let m: Map[Bytes, i32] = Map.new();\n  let k = Bytes.new();\n  k.push(1);\n  k.push(2);\n  m.set(k, 9);\n  let probe = Bytes.new();\n  probe.push(1);\n  probe.push(2);\n  let hit = m.getOr(probe, 0);\n  let miss = m.getOr(Bytes.new(), 3);\n  return hit * 10 + miss;\n}\n', "", 93],
  // The surface boundary: Set gains no getOr — `has` is its presence test
  // and a set holds no values to default — so the dot call refuses.
  ["map/set-getor-reject", 'fn main() -> i32 {\n  let s: Set[i32] = Set.new();\n  let x = s.getOr(1, 0);\n  return x;\n}\n', "COMPILE-REJECT", 0],

  // ---- free-list reuse (size-class recycling under the RC heap) ----
  // 200k struct alloc/drop cycles: every drop recycles the block, so the
  // checksum is computed over freshly reused memory each iteration; peak
  // memory stays at one page instead of ~5 MB of cumulative objects.
  ["freelist/churn-peak-bound", `struct P {
  x: i32,
  y: i32,
}
fn main() -> i32 {
  let mut acc = 0;
  let mut i = 0;
  while i < 200_000 {
    let p = P {
      x: i,
      y: i * 7,
    };
    acc += p.x ^ p.y;
    i += 1;
  }
  return acc;
}
`, "", 21809280],
  // Mixed size classes churn together; every cycle re-verifies every value,
  // so aliasing or stale-byte reuse across classes would corrupt the result.
  ["freelist/reuse-correctness", `struct Cell {
  a: i32,
  b: i32,
}
fn cycle(i: i32) -> i32 {
  let c = Cell {
    a: i,
    b: i * 3,
  };
  let mut long = "L";
  let mut k = 0;
  while k < 25 {
    long += "0123456789";
    k += 1;
  }
  let a: Array[i32] = Array.new();
  k = 0;
  while k < 20 {
    a.push(i + k);
    k += 1;
  }
  let ok = c.a == i && c.b == i * 3 && a.len() == 20 && a.get(13) == i + 13 && long.len() == 251;
  if ok {
    return a.get(19) + long.len() - 251;
  }
  return 9999;
}
fn main() -> i32 {
  let mut acc = 0;
  let mut i = 0;
  while i < 500 {
    acc += cycle(i);
    i += 1;
  }
  return acc;
}
`, "", 134250],
  // Build a 10k map, drop it whole, rebuild — five times over: the slot
  // arrays and key strings recycle, so the checksum over rebuilt values
  // stays exact and the heap stays near one build's footprint.
  ["freelist/map-churn", `fn build(n: i32) -> i32 {
  let m: Map[string, i32] = Map.new();
  let mut i = 0;
  while i < n {
    m.set("key_\${i}", i * 2);
    i += 1;
  }
  let mut sum = 0;
  let mut i = 0;
  while i < n {
    sum += match m.get("key_\${i}") { Some(v) => v, None => -1 };
    i += 1;
  }
  return sum + m.len();
}
fn main() -> i32 {
  let mut acc = 0;
  let mut r = 0;
  while r < 5 {
    acc += build(10_000);
    r += 1;
  }
  return acc;
}
`, "", 500000000],



  ["i64coll/array-sum", 'fn main() -> i64 {\n  let a: Array[i64] = Array.new();\n  a.push(4294967297i64);\n  a.push(-9223372036854775807i64);\n  a.push(9223372036854775807i64);\n  let mut s: i64 = 0;\n  let mut i = 0;\n  while i < a.len() {\n    s += a.get(i);\n    i += 1;\n  }\n  return s;\n}\n', "", 4294967297n],
  ["i64coll/map-i64-key-roundtrip", 'fn main() -> i64 {\n  let mut m: Map[i64, i64] = Map.new();\n  m.set(1i64, 10i64);\n  m.set(4294967297i64, 20i64);\n  m.set(-9223372036854775807i64, 30i64);\n  let a = match m.get(1i64) { Some(v) => v, None => 0i64 };\n  let b = match m.get(4294967297i64) { Some(v) => v, None => 0i64 };\n  let c = match m.get(-9223372036854775807i64) { Some(v) => v, None => 0i64 };\n  return a + b + c;\n}\n', "", 60n],
  ["i64coll/map-str-i64-values", 'fn main() -> i64 {\n  let mut m: Map[string, i64] = Map.new();\n  m.set("a", 4294967297i64);\n  m.set("bb", 5000000000i64);\n  let vs = m.values();\n  let mut s: i64 = 0;\n  for v in vs {\n    s += v;\n  }\n  return s - (match m.get("bb") { Some(v) => v, None => 0i64 });\n}\n', "", 4294967297n],
  ["i64coll/set-i64", 'fn main() -> i64 {\n  let mut s: Set[i64] = Set.new();\n  s.add(4294967297i64);\n  s.add(4294967297i64);\n  s.add(1i64);\n  let gone = s.remove(1i64);\n  if gone && s.has(4294967297i64) && !s.has(1i64) {\n    return 4294967297i64;\n  }\n  return 0i64;\n}\n', "", 4294967297n],
  ["i64coll/for-array-i64", 'fn main() -> i64 {\n  let a: Array[i64] = Array.new();\n  a.push(4000000000i64);\n  a.push(5000000000i64);\n  let mut s: i64 = 0;\n  for x in a {\n    s += x;\n  }\n  return s;\n}\n', "", 9000000000n],

  ["f64coll/array-ops-exact", 'fn main() -> i32 {\n  let mut a: Array[f64] = Array.new();\n  a.push(0.1);\n  a.push(1e300);\n  a.push(5e-324);\n  a.set(2, 2.75);\n  let p = a.pop();\n  let mut ok = a.len() == 2 && p == 2.75 && a.get(0) == 0.1 && a.get(1) == 1e300;\n  a.set(0, -0.0);\n  let nz = 1.0 / a.get(0);\n  let pz = 1.0 / 0.0;\n  if ok && nz != pz && nz < pz && a.get(0) == 0.0 {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  // The collection NaN/-0.0 membership law (cov7): contains, indexOf and ==
  // over f64 elements run the machine's f64 equality end to end — NaN is
  // found by nothing (contains false, indexOf -1) and -0.0 IS 0.0 (== true,
  // indexOf 0 for either spelling). A bit-equality switch would flip every
  // answer here while every other probe stayed green.
  ["f64coll/nan-negzero-membership", 'fn main() -> i32 {\n  let xs: Array[f64] = [1.0, 2.0];\n  let nan = 0.0 / 0.0;\n  if xs.contains(nan) {\n    return 1;\n  }\n  if xs.indexOf(nan) != -1 {\n    return 2;\n  }\n  let a: Array[f64] = [-0.0, 5.0];\n  let b: Array[f64] = [0.0, 5.0];\n  if !(a == b) {\n    return 3;\n  }\n  let c: Array[f64] = [0.0, 5.0];\n  if c.indexOf(-0.0) != 0 {\n    return 4;\n  }\n  if c.indexOf(0.0) != 0 {\n    return 5;\n  }\n  if !c.contains(-0.0) {\n    return 6;\n  }\n  return 0;\n}\n', "", 0],
  ["f64coll/array-growth-for-sum", 'fn main() -> i32 {\n  let mut a: Array[f64] = Array.new();\n  let mut i = 0;\n  while i < 100 {\n    a.push(0.25 + i as f64);\n    i += 1;\n  }\n  let mut s = 0.0;\n  for x in a {\n    s += x;\n  }\n  if a.len() == 100 && s == 4975.0 {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  ["f64coll/map-str-values-growth", 'fn main() -> i32 {\n  let mut m: Map[string, f64] = Map.new();\n  let mut i = 0;\n  while i < 40 {\n    m.set("key-${i}", 0.5 + i as f64);\n    i += 1;\n  }\n  m.set("key-3", 1000.0);\n  let mut s = 0.0;\n  let mut n = 0;\n  for k in m.keys() {\n    s += match m.get(k) { Some(v) => v, None => 0.0 };\n    n += 1;\n  }\n  if n == 40 && s == 1796.5 && m.len() == 40 {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  ["f64coll/map-i64-keys-nan", 'fn main() -> i32 {\n  let mut m: Map[i64, f64] = Map.new();\n  m.set(4294967297i64, 0.0 / 0.0);\n  m.set(-1i64, -0.0);\n  let nan = match m.get(4294967297i64) { Some(v) => v, None => 1.0 };\n  let nz = 1.0 / match m.get(-1i64) { Some(v) => v, None => 1.0 };\n  let mut hitBig = false;\n  for k in m.keys() {\n    if k == 4294967297i64 {\n      hitBig = true;\n    }\n  }\n  if nan != nan && !(nan == nan) && nz < 0.0 && hitBig && m.len() == 2 {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],

  ["restp/subset-heap-unbound", 'struct Triple {\n  a: i32,\n  b: string,\n  c: i32\n}\nfn f(t: Triple) -> i32 {\n  match t {\n    Triple { a, .. } => {\n      return a;\n    }\n  }\n}\nfn main() -> i32 {\n  let x = f(Triple { a: 3, b: "heapy", c: 7 });\n  let y = f(Triple { a: 5, b: "zz", c: 9 });\n  return x * 10 + y;\n}\n', "", 35],
  ["restp/positions", 'struct Triple {\n  a: i32,\n  b: i32,\n  c: i32\n}\nfn mid(t: Triple) -> i32 {\n  match t {\n    Triple { a, .., c } => {\n      return a * 100 + c;\n    }\n  }\n}\nfn lead(t: Triple) -> i32 {\n  match t {\n    Triple { .., c } => {\n      return c;\n    }\n  }\n}\nfn main() -> i32 {\n  return mid(Triple { a: 3, b: 44, c: 7 }) * 10 + lead(Triple { a: 1, b: 2, c: 9 });\n}\n', "", 3079],
  ["restp/nested-or-guard", 'struct Point {\n  x: i32,\n  y: string\n}\nstruct Wrap {\n  p: Point,\n  tag: i32\n}\nfn g(w: Wrap) -> i32 {\n  match w {\n    Wrap { p: Point { x, .. }, tag } if x > 10 => {\n      return x * 10 + tag;\n    }\n    Wrap { p: Point { x: 1, y, .. }, tag } | Wrap { p: Point { y, x: 2, .. }, tag } => {\n      return y.len() + tag;\n    }\n    Wrap { .. } => {\n      return 0;\n    }\n  }\n}\nfn main() -> i32 {\n  return g(Wrap { p: Point { x: 20, y: "heap" }, tag: 1 }) * 100\n    + g(Wrap { p: Point { x: 1, y: "abcd" }, tag: 2 }) * 10\n    + g(Wrap { p: Point { x: 2, y: "vv" }, tag: 3 })\n    + g(Wrap { p: Point { x: 3, y: "zz" }, tag: 4 });\n}\n', "", 20165],

  ["devirt/hot-loop-capture", 'fn main() -> i32 {\n  let k = 7;\n  let f = fn(x: i32) -> i32 {\n    return x + k;\n  };\n  let mut acc = 1;\n  let mut i = 0;\n  while i < 1_000_000 {\n    acc = f(acc);\n    i += 1;\n  }\n  return acc;\n}\n', "", 7000001],
  ["devirt/reassigned-fallback", 'fn main() -> i32 {\n  let mut g = fn() -> i32 {\n    return 10;\n  };\n  let a = g();\n  g = fn() -> i32 {\n    return 3;\n  };\n  let b = g();\n  return a * 100 + b;\n}\n', "", 1003],
  ["devirt/method-value-frame", 'struct Counter {\n  n: i32\n}\nimpl Counter {\n  fn bump(self) -> i32 {\n    return self.n + 1;\n  }\n}\nfn main() -> i32 {\n  let c = Counter {\n    n: 40\n  };\n  let f = c.bump;\n  return f() * 3 + f();\n}\n', "", 164],
  ["devirt/mutcap-cell-loop", 'fn main() -> i32 {\n  let mut x = 0;\n  let inc = fn() -> unit {\n    x += 1;\n  };\n  let mut i = 0;\n  while i < 100_000 {\n    inc();\n    i += 1;\n  }\n  return x;\n}\n', "", 100000],

  ["borrow/pushpop-churn", 'fn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < 50 {\n    a.push(i);\n    i += 1;\n  }\n  let mut s = 0;\n  while a.len() > 0 {\n    s += a.pop();\n  }\n  return s;\n}\n', "", 1225],
  ["borrow/method-chain", 'fn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  a.push(40);\n  a.push(2);\n  let first = a.get(0);\n  let n = a.len();\n  let mut s = first + n;\n  if a.get(1) == 2 && a.len() == 2 {\n    s += 100;\n  }\n  let m: Map[i32, i32] = Map.new();\n  m.set(7, 70);\n  if m.has(7) {\n    s += 1000;\n  }\n  s += match m.get(7) { Some(v) => v, None => 0 };\n  s += m.len();\n  return s;\n}\n', "", 1213],
  ["borrow/recv-owned-path", 'fn make() -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  a.push(30);\n  return a;\n}\nfn extend(v: Array[i32]) -> i32 {\n  v.push(12);\n  return v.len();\n}\nfn main() -> i32 {\n  make().push(1);\n  let a = make();\n  let n = extend(a);\n  return n * 10 + make().get(0);\n}\n', "", 50],

  // ---- self-tail-recursion elimination ----
  // A tail-recursive run of 1,000,000 iterations must complete in one frame
  // (the recursive call became a loop back-edge; plain recursion overflows).
  ["tco/count-1e6", 'fn count(n: i64, acc: i64) -> i64 {\n  if n == 0i64 { acc } else { count(n - 1i64, acc + 1i64) }\n}\nfn main() -> i64 { count(1000000i64, 0i64) }\n', "", 1000000n],
  // Tail call through a match arm with a heap parameter, leak-free.
  ["tco/match-heap-param", 'enum E {\n  Leaf(i32),\n  Node(i32, E)\n}\nfn walk(e: E, acc: i32) -> i32 {\n  match e {\n    E::Leaf(_) => {\n      return acc;\n    }\n    E::Node(v, rest) => {\n      return walk(rest, acc + v);\n    }\n  }\n}\nfn main() -> i32 {\n  let e = E::Node(1, E::Node(2, E::Node(3, E::Leaf(4))));\n  return walk(e, 0);\n}\n', "", 6],

  // ---- legacy guards ----
  ["legacy/map-key-reject", 'struct P {\n  x: i32\n}\nfn main() -> i32 {\n  let m: Map[P, i32] = Map.new();\n  return 0;\n}\n', "COMPILE-REJECT", 0],
  ["legacy/import-reject", 'import std.io;\nfn main() -> i32 {\n  return 0;\n}\n', "COMPILE-REJECT", 0],

  // ---- adversarial audit: lexer & literal laws ----
  ["lex/char-escape-reject", "fn main() -> i32 {\n  let c = '\\q';\n  return c as i32;\n}\n", "COMPILE-REJECT", 0],
  ["lex/char-escape-set", "fn main() -> i64 {\n  let a = '\\0';\n  let b = '\\x41';\n  let c = '\\'';\n  let d = '\\\\';\n  let bi = (b as i32) as i64 * 10;\n  let ci = (c as i32) as i64;\n  let di = (d as i32) as i64;\n  return (a as i32) as i64 * 1000 + bi + ci + di;\n}\n", "", 781n],
  ["lex/separator-law", 'fn main() -> i32 {\n  return 1__2 + 1_ + 0x_FF;\n}\n', "", 268],
  ["lex/nul-string-len", 'fn main() -> i32 {\n  let s = "a\\x00b";\n  return s.len();\n}\n', "", 3],
  ["lit/i32-wrap-window", 'fn main() -> i32 {\n  let x: i32 = 2147483648;\n  let y: i32 = 4294967295;\n  if x == -2147483648 && y == -1 { return 1; }\n  return 0;\n}\n', "", 1],
  ["byte/edge-wrap", 'fn main() -> i32 {\n  let mut b: byte = 255;\n  b += 1;\n  let up = b as i32;\n  b = 0;\n  b -= 1;\n  let down = b as i32;\n  return up * 1000 + down;\n}\n', "", 255],

  // ---- adversarial audit: weak cycles & drop timing ----
  ["weak/self-cycle-collected", 'struct N {\n  s: Option[weak[N]]\n}\nfn main() -> i32 {\n  let mut n = N { s: None };\n  n.s = Some(weak_new(n));\n  n = N { s: None };\n  return 0;\n}\n', "", 0],
  ["weak/mutual-cycle-none", 'struct A {\n  b: Option[weak[B]]\n}\nstruct B {\n  a: Option[weak[A]]\n}\nfn main() -> i32 {\n  let mut a = A { b: None };\n  let mut b = B { a: Some(weak_new(a)) };\n  a.b = Some(weak_new(b));\n  let w = match b.a { Some(w2) => w2, None => weak_new(A { b: None }) };\n  a = A { b: None };\n  b = B { a: None };\n  return match weak_upgrade(w) { Some(v) => 1, None => 0 };\n}\n', "", 0],
  ["weak/read-then-reassign-none", 'struct S {\n  x: i32\n}\nfn main() -> i32 {\n  let mut s = S { x: 5 };\n  let w = weak_new(s);\n  let r = s.x + 1;\n  s = S { x: 6 };\n  let up = match weak_upgrade(w) { Some(v) => v.x, None => 0 };\n  return up * 100 + r;\n}\n', "", 6],
  // A weak carried inside an Option inside an enum payload, moved out through
  // a match: the move must keep the weak count honest, and the upgrade must
  // fail once the pointee's last strong is gone.
  ["weak/enum-payload-move", 'struct S {\n  x: i32\n}\nenum Box {\n  Held(Option[weak[S]])\n}\nfn main() -> i32 {\n  let mut s = S { x: 5 };\n  let b = Box::Held(Some(weak_new(s)));\n  let w = match b { Box::Held(o) => match o { Some(x) => x, None => weak_new(S { x: 0 }) } };\n  s = S { x: 6 };\n  return match weak_upgrade(w) { Some(v) => v.x, None => 0 };\n}\n', "", 0],
  // A closure env holding a `weak[S]`: each loop iteration allocates a struct,
  // takes the weak, and captures it; the strong dies with the iteration. The
  // second loop calls every closure — every upgrade must answer None (the
  // weak-aware last-use veto keeps `s`'s copy honest, the env drop runs the
  // weak dropField path) — and the program ends leak-free.
  ["weak/closure-env-none", 'struct S {\n  x: i32\n}\nfn main() -> i32 {\n  let fns: Array[() -> i32] = Array.new();\n  let mut i = 0;\n  while i < 10 {\n    let s = S { x: i + 1 };\n    let w = weak_new(s);\n    fns.push(fn() -> i32 {\n      match weak_upgrade(w) { Some(v) => v.x, None => -1 }\n    });\n    i += 1;\n  }\n  let mut total = 0;\n  let mut j = 0;\n  while j < 10 {\n    total += fns.get(j)();\n    j += 1;\n  }\n  return total;\n}\n', "", -10],

  // ---- dyn trait objects: runtime dispatch through vtables ----
  // One Array[dyn Shape] holds two different impls; the loop must pick per
  // element through the box's vtable (Circle 3*3*3 = 27, Square 4*4 = 16).
  ["dyn/heterogeneous-array-dispatch", `trait Shape {
  fn area(self) -> i32;
}
struct Circle {
  r: i32
}
struct Square {
  w: i32
}
impl Shape for Circle {
  fn area(self) -> i32 {
    return 3 * self.r * self.r;
  }
}
impl Shape for Square {
  fn area(self) -> i32 {
    return self.w * self.w;
  }
}
fn main() -> i32 {
  let shapes: Array[dyn Shape] = Array.new();
  array_push(shapes, Circle { r: 3 } as dyn Shape);
  array_push(shapes, Square { w: 4 });
  let mut total = 0;
  for s in shapes {
    total += s.area();
  }
  return total;
}
`, "", 43],
  // A box built in an inner scope must release its payload when it dies:
  // the weak witness still upgrades while the box lives and finds the
  // Circle dead once only the variable's own reference remains.
  ["dyn/drop-scope-payload-freed", `trait T {
  fn v(self) -> i32;
}
struct P {
  a: i32
}
impl T for P {
  fn v(self) -> i32 {
    return self.a;
  }
}
fn alive(w: weak[P]) -> i32 {
  match weak_upgrade(w) {
    Some(_) => {
      return 1;
    }
    None => {
      return 0;
    }
  }
}
fn box_holds_payload(p: P) -> i32 {
  let w = weak_new(p);
  let d: dyn T = p;
  let mut checks = alive(w);
  checks += d.v();
  return checks;
}
fn make_dying_witness() -> weak[P] {
  let p = P { a: 9 };
  let w = weak_new(p);
  let d: dyn T = p;
  return w;
}
fn main() -> i32 {
  // 1 (the box keeps the payload) + 9, then the box dies with the frame.
  let mut checks = box_holds_payload(P { a: 9 });
  // The witness's P died inside the helper: the box's payload slot was the
  // payload's last strong reference, and the box is gone there too.
  let w = make_dying_witness();
  checks += alive(w);
  return checks;
}
`, "", 10],
  // A dyn box carried ACROSS while-loop iterations with reassignment: the
  // loop-carried shape hits the loop-entry dup plus the per-iteration drop
  // of the reassigned box, a path the for-in desugar may bypass. pick(i)
  // alternates Circle (area 3r^2) and Square (area w^2); total accumulates
  // the initial Circle(1) -> 3 plus area(pick(i)) for i in 0..=998 (the last
  // pick is never summed: the reassignment lands after the final iteration).
  ["dyn/while-carried-reassign", `trait Shape {
  fn area(self) -> i32;
}
struct Circle {
  r: i32
}
struct Square {
  w: i32
}
impl Shape for Circle {
  fn area(self) -> i32 {
    return 3 * self.r * self.r;
  }
}
impl Shape for Square {
  fn area(self) -> i32 {
    return self.w * self.w;
  }
}
fn pick(i: i32) -> dyn Shape {
  if i % 2 == 0 {
    return Circle { r: i } as dyn Shape;
  }
  return Square { w: i } as dyn Shape;
}
fn main() -> i32 {
  let mut s = Circle { r: 1 } as dyn Shape;
  let mut total = 0;
  let mut i = 0;
  while i < 1000 {
    total += s.area();
    s = pick(i);
    i += 1;
  }
  return total;
}
`, "", 664169502],
  // A dyn argument satisfies the bound of a generic: the monomorphized
  // instance body dispatches through the box's vtable.
  ["dyn/through-generic-bound", `trait Shape {
  fn area(self) -> i32;
}
struct Circle {
  r: i32
}
struct Square {
  w: i32
}
impl Shape for Circle {
  fn area(self) -> i32 {
    return self.r;
  }
}
impl Shape for Square {
  fn area(self) -> i32 {
    return self.w * 100;
  }
}
fn twice[T: Shape](s: T) -> i32 {
  return s.area() + s.area();
}
fn main() -> i32 {
  let mut acc = 0;
  acc += twice(Circle { r: 7 });
  let d: dyn Shape = Square { w: 3 };
  acc += twice(d);
  return acc;
}
`, "", 614],
  // Upcasts compose with Option payloads and dyn-typed parameters, and a
  // method with extra parameters dispatches with its arguments.
  ["dyn/option-and-params", `trait Op {
  fn apply(self, k: i32, tag: string) -> i32;
}
struct Adder {
  base: i32
}
struct Muler {
  base: i32
}
impl Op for Adder {
  fn apply(self, k: i32, tag: string) -> i32 {
    return self.base + k + tag.len();
  }
}
impl Op for Muler {
  fn apply(self, k: i32, tag: string) -> i32 {
    return self.base * k + tag.len();
  }
}
fn run(op: dyn Op, k: i32) -> i32 {
  return op.apply(k, "ab");
}
fn main() -> i32 {
  let mut acc = 0;
  let opt: Option[dyn Op] = Some(Adder { base: 10 } as dyn Op);
  match opt {
    Some(op) => {
      acc += run(op, 5);
    }
    None => {
      acc += 1000;
    }
  }
  let m = Muler { base: 10 };
  acc += run(m, 5);
  return acc;
}
`, "", 69],
  // A weak[dyn Shape] upgrades to Option[dyn Shape] and dispatches.
  ["dyn/weak-of-dyn", `trait Shape {
  fn area(self) -> i32;
}
struct Square {
  w: i32
}
impl Shape for Square {
  fn area(self) -> i32 {
    return self.w * self.w;
  }
}
fn main() -> i32 {
  let d: dyn Shape = Square { w: 6 };
  let w = weak_new(d);
  match weak_upgrade(w) {
    Some(s) => {
      return s.area();
    }
    None => {
      return -1;
    }
  }
}
`, "", 36],
  // Downcasting is rejected: no runtime type test exists in 0.1.
  ["dyn/downcast-rejected", `trait T {
  fn m(self) -> i32;
}
struct S {
  a: i32
}
impl T for S {
  fn m(self) -> i32 {
    return self.a;
  }
}
fn main() -> i32 {
  let d: dyn T = S { a: 1 };
  let back = d as S;
  return back.m();
}
`, "COMPILE-REJECT", 0],

  // ---- adversarial audit: deep disposal ----
  // A 10k-deep Cons chain built in a plain loop, dropped once at scope end:
  // the disposal walk is iterative, so depth is bounded by memory, not the
  // Wasm call stack (the recursive walk crashed near 7,800).
  ["drop/deep-10k-cons-no-trap", 'enum List {\n  Nil,\n  Cons(i32, List),\n}\nfn main() -> i32 {\n  let mut list: List = List::Nil;\n  for i in 0..10000 {\n    list = List::Cons(i, list);\n  }\n  return 0;\n}\n', "", 0],

  // ---- adversarial audit: ranges ----
  ["range/i64-bottom-edge", 'fn main() -> i64 {\n  let min = -9223372036854775807i64 - 1;\n  let mut count: i64 = 0;\n  for i in min..=(min + 2) {\n    count += 1;\n  }\n  return count;\n}\n', "", 3n],
  ["range/reversed-inclusive-empty", 'fn main() -> i32 {\n  let mut count = 0;\n  for i in 5..=3 {\n    count += 1;\n  }\n  return count;\n}\n', "", 0],

  // ---- adversarial audit: checker laws ----
  ["option/bare-none-with-option-field", 'struct P {\n  s: Option[i32]\n}\nfn main() -> i32 {\n  let p = P { s: None };\n  let o: Option[i32] = None;\n  return match p.s { Some(v) => v, None => 9 } + match o { Some(v) => v, None => 3 };\n}\n', "", 12],
  // The sibling-arm law holds inside a generic body: the None arm resolves
  // once against the body's type parameter, and every instantiation
  // (i32 and string) answers with ITS payload — no Option[i32] default
  // leaks between instantiations, and the string instantiation's None path
  // moves no payload it never had (the churn stays leak-free). Per
  // iteration i: i + 1 + 2 + (3 on even i, 2 on odd) — i + 6 or i + 5.
  ["bare-none/generic-body-per-instantiation", 'fn pick[T](o: Option[T], fb: T) -> T {\n  match o {\n    Option::Some(v) => v,\n    Option::None => fb,\n  }\n}\nfn main() -> i32 {\n  let mut acc = 0;\n  let mut i = 0;\n  while i < 100 {\n    acc += pick(Option::Some(i), -1);\n    acc += pick(Option::None, 1);\n    let s: Option[string] = Option::None;\n    acc += pick(s, "ab").len();\n    acc += pick(if i % 2 == 0 { Option::Some("abc") } else { Option::None }, "zz").len();\n    i += 1;\n  }\n  return acc;\n}\n', "", 5500],

  // ---- type laws: there is no usize ----
  // The integer types are i32, i64 and byte only; spec/overview.md once
  // advertised a `usize` that never existed. Both spellings must be rejected
  // with a clean unknown-type diagnostic.
  ["type/usize-annotation-reject", 'fn main() -> i32 {\n  let u: usize = 0;\n  return 0;\n}\n', "COMPILE-REJECT", 0],
  ["type/usize-cast-reject", 'fn main() -> i32 {\n  let u = 0usize;\n  return u;\n}\n', "COMPILE-REJECT", 0],
  ["type/usize-as-cast-reject", 'fn main() -> i32 {\n  let u = 0 as usize;\n  return u;\n}\n', "COMPILE-REJECT", 0],
  // ---- tuples: build, access, types, destructure, equality, patterns ----
  // A tuple is an anonymous struct: heap object, RC-managed, dropped through
  // the ordinary struct walk. Every probe here ends at zero live objects.
  ["tuple/build-access", 'fn main() -> i32 {\n  let t = (10, "abc");\n  return t.0 + t.1.len();\n}\n', "", 13],
  ["tuple/nested-chain", 'fn main() -> i32 {\n  let t = (1, (2, 3));\n  return t.0 + t.1.0 + t.1.1;\n}\n', "", 6],
  ["tuple/type-positions", 'fn swap(t: (i32, string)) -> (string, i32) {\n  return (t.1, t.0);\n}\nfn main() -> i32 {\n  let s = swap((7, "hey"));\n  return s.1 * 10 + s.0.len();\n}\n', "", 73],
  ["tuple/annotation-adapt", 'fn main() -> i64 {\n  let p: (i64, f64) = (1, 2);\n  let q = (3i64, 4);\n  return p.0 * 100 + (p.1 as i64) * 10 + q.0;\n}\n', "", 123n],
  ["tuple/destructure-leak", 'fn main() -> i32 {\n  let t = (5, "abcdef");\n  let (n, _) = t;\n  let (x, s) = (2, "hey");\n  return n * 100 + x * 10 + s.len();\n}\n', "", 523],
  ["tuple/destructure-nested", 'fn main() -> i32 {\n  let (a, (b, c)) = (1, (2, 3));\n  return a * 100 + b * 10 + c;\n}\n', "", 123],
  ["tuple/eq-and-neq", 'fn main() -> i32 {\n  let a = (1, "x", 3.0);\n  let b = (1, "x", 3.0);\n  let c = (1, "y", 3.0);\n  if a == b && a != c && !(a == c) {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  ["tuple/match-pattern", 'fn classify(t: (i32, string)) -> i32 {\n  match t {\n    (0, s) => {\n      return s.len();\n    }\n    (n, _) => {\n      return n;\n    }\n  }\n}\nfn main() -> i32 {\n  return classify((0, "abcd")) * 100 + classify((7, "y"));\n}\n', "", 407],
  ["tuple/in-aggregates", 'struct Holder {\n  pair: (i32, string)\n}\nenum Shape {\n  Pt((i32, i32)),\n  Origin\n}\nfn main() -> i32 {\n  let h = Holder {\n    pair: (4, "xy")\n  };\n  let arr: Array[(i32, i32)] = Array.new();\n  arr.push((1, 2));\n  arr.push((3, 4));\n  let mut sum = 0;\n  for t in arr {\n    sum += t.0 + t.1;\n  }\n  match Shape::Pt((8, 9)) {\n    Shape::Pt(pt) => {\n      sum += pt.0 * pt.1;\n    }\n    Shape::Origin => {}\n  }\n  return h.pair.0 + h.pair.1.len() + sum;\n}\n', "", 88],
  ["tuple/loop-10k-no-leak", 'fn main() -> i64 {\n  let mut acc: i64 = 0;\n  for i in 0..10000 {\n    let (a, b) = (i, i as i64);\n    acc += a as i64 + b;\n  }\n  return acc;\n}\n', "", 99990000n],
  ["tuple/in-option-payload", 'fn main() -> i32 {\n  let m: Map[i32, (i32, i32)] = Map.new();\n  m.set(1, (10, 2));\n  match m.get(1) {\n    Some((a, b)) => {\n      return a * b;\n    }\n    None => {\n      return 0;\n    }\n  }\n}\n', "", 20],
  ["tuple/field-oob-reject", 'fn main() -> i32 {\n  let t = (1, 2);\n  return t.9;\n}\n', "COMPILE-REJECT", 0],
  ["tuple/single-element-reject", 'fn main() -> i32 {\n  let x = (1,);\n  return x;\n}\n', "COMPILE-REJECT", 0],
  ["tuple/assign-field-reject", 'fn main() -> i32 {\n  let mut t = (1, 2);\n  t.0 = 5;\n  return t.0;\n}\n', "COMPILE-REJECT", 0],

  // ---- operator traits: compile-time dispatch through impl blocks ----
  ["op/add-vec2", 'struct Vec2 {\n  x: i32,\n  y: i32\n}\nimpl Add for Vec2 {\n  fn add(self, other: Vec2) -> Vec2 {\n    return Vec2 {\n      x: self.x + other.x,\n      y: self.y + other.y\n    };\n  }\n}\nfn main() -> i32 {\n  let c = Vec2 {\n    x: 1,\n    y: 2\n  } + Vec2 {\n    x: 10,\n    y: 20\n  };\n  return c.x * 100 + c.y;\n}\n', "", 1122],
  ["op/arith-traits", 'struct N {\n  v: i32\n}\nimpl Sub for N {\n  fn sub(self, other: N) -> N {\n    return N { v: self.v - other.v };\n  }\n}\nimpl Mul for N {\n  fn mul(self, other: N) -> N {\n    return N { v: self.v * other.v };\n  }\n}\nimpl Div for N {\n  fn div(self, other: N) -> N {\n    return N { v: self.v / other.v };\n  }\n}\nimpl Rem for N {\n  fn rem(self, other: N) -> N {\n    return N { v: self.v % other.v };\n  }\n}\nfn main() -> i32 {\n  let a = N { v: 103 };\n  let b = N { v: 10 };\n  let d = (a - b) / b;\n  let r = (a - b) % b;\n  return d.v * 100 + r.v * 10 + (b * b).v;\n}\n', "", 1030],
  ["op/neg", 'struct Balance {\n  cents: i32\n}\nimpl Neg for Balance {\n  fn neg(self) -> Balance {\n    return Balance { cents: -self.cents };\n  }\n}\nfn main() -> i32 {\n  return -Balance { cents: 42 }.cents + 100;\n}\n', "", 58],
  ["op/bitwise-traits", 'struct Flags {\n  bits: i32\n}\nimpl BitAnd for Flags {\n  fn bitand(self, other: Flags) -> Flags {\n    return Flags { bits: self.bits & other.bits };\n  }\n}\nimpl BitOr for Flags {\n  fn bitor(self, other: Flags) -> Flags {\n    return Flags { bits: self.bits | other.bits };\n  }\n}\nimpl BitXor for Flags {\n  fn bxor(self, other: Flags) -> Flags {\n    return Flags { bits: self.bits ^ other.bits };\n  }\n}\nimpl Shl for Flags {\n  fn shl(self, other: Flags) -> Flags {\n    return Flags { bits: self.bits << other.bits };\n  }\n}\nimpl Shr for Flags {\n  fn shr(self, other: Flags) -> Flags {\n    return Flags { bits: self.bits >> other.bits };\n  }\n}\nfn main() -> i32 {\n  let a = Flags { bits: 12 };\n  let b = Flags { bits: 10 };\n  return (a & b).bits * 10000 + (a | b).bits * 100 + (a ^ b).bits + (a >> b).bits * 0 + 1;\n}\n', "", 81407],
  ["op/eq-neq", 'struct Tag {\n  name: string\n}\nimpl Eq for Tag {\n  fn eq(self, other: Tag) -> bool {\n    return self.name == other.name;\n  }\n}\nfn main() -> i32 {\n  let a = Tag { name: "alpha" };\n  let b = Tag { name: "alpha" };\n  let c = Tag { name: "beta" };\n  let mut hits = 0;\n  if a == b {\n    hits += 1;\n  }\n  if a != c {\n    hits += 10;\n  }\n  if a == c {\n    hits = 99;\n  }\n  return hits;\n}\n', "", 11],
  ["op/enum-receiver", 'enum Amount {\n  Val(i32),\n  Zero\n}\nimpl Add for Amount {\n  fn add(self, other: Amount) -> Amount {\n    match self {\n      Amount::Val(v) => {\n        match other {\n          Amount::Val(w) => {\n            return Amount::Val(v + w);\n          }\n          Amount::Zero => {\n            return Amount::Val(v);\n          }\n        }\n      }\n      Amount::Zero => {\n        return other;\n      }\n    }\n  }\n}\nfn total(a: Amount) -> i32 {\n  match a {\n    Amount::Val(v) => {\n      return v;\n    }\n    Amount::Zero => {\n      return 0;\n    }\n  }\n}\nfn main() -> i32 {\n  return total(Amount::Val(4) + Amount::Zero) * 10 + total(Amount::Zero + Amount::Val(3));\n}\n', "", 43],
  ["op/generic-bound", 'struct Vec {\n  x: i32,\n  y: i32\n}\nimpl Add for Vec {\n  fn add(self, other: Vec) -> Vec {\n    return Vec {\n      x: self.x + other.x,\n      y: self.y + other.y\n    };\n  }\n}\nfn twice[T: Add](v: T) -> T {\n  return v + v;\n}\nfn main() -> i32 {\n  let w = twice(Vec { x: 3, y: 4 });\n  return w.x * 10 + w.y;\n}\n', "", 68],
  ["op/generic-trait-impl", 'struct Box[T] {\n  v: T\n}\nimpl Add for Box[T] {\n  fn add(self, other: Box[T]) -> Box[T] {\n    return Box { v: self.v + other.v };\n  }\n}\nfn main() -> i32 {\n  let a: Box[i32] = Box { v: 20 };\n  let b: Box[i32] = Box { v: 22 };\n  return (a + b).v;\n}\n', "", 42],
  ["op/string-result-no-leak", 'struct Name {\n  first: string,\n  last: string\n}\nimpl Add for Name {\n  fn add(self, other: Name) -> Name {\n    return Name {\n      first: self.first + other.first,\n      last: self.last + other.last\n    };\n  }\n}\nfn main() -> i32 {\n  let c = Name {\n    first: "ada",\n    last: "lovelace"\n  } + Name {\n    first: "grace",\n    last: "hopper"\n  };\n  return c.first.len() * 100 + c.last.len();\n}\n', "", 814],
  ["op/primitive-reject", 'impl Add for i32 {\n  fn add(self, other: i32) -> i32 {\n    return self + other;\n  }\n}\nfn main() -> i32 {\n  return 0;\n}\n', "COMPILE-REJECT", 0],

  // ---- Cmp: ordering operators through impl Cmp (cmp returns i32; the ----
  // ---- operators read only its sign), plus the rejections of the law. ----
  // All four ordering operators from one cmp method, leak-checked.
  ["op/cmp-all-four", 'struct V {\n  n: i32\n}\nimpl Cmp for V {\n  fn cmp(self, other: V) -> i32 {\n    if self.n < other.n {\n      return -1;\n    }\n    if self.n > other.n {\n      return 1;\n    }\n    return 0;\n  }\n}\nfn main() -> i32 {\n  let a = V { n: 5 };\n  let b = V { n: 7 };\n  let c = V { n: 5 };\n  let mut acc = 0;\n  if a < b {\n    acc += 1;\n  }\n  if b > a {\n    acc += 10;\n  }\n  if a <= c {\n    acc += 100;\n  }\n  if b >= a {\n    acc += 1000;\n  }\n  if a > b {\n    acc = 99;\n  }\n  return acc;\n}\n', "", 1111],
  // The cmp result may be any negative/zero/positive i32 (here a subtraction).
  ["op/cmp-sign-only", 'struct Temp {\n  tenths: i32\n}\nimpl Cmp for Temp {\n  fn cmp(self, other: Temp) -> i32 {\n    return self.tenths - other.tenths;\n  }\n}\nfn main() -> i32 {\n  let cold = Temp { tenths: -50 };\n  let hot = Temp { tenths: 300 };\n  let mut hits = 0;\n  if cold < hot {\n    hits += 1;\n  }\n  if hot >= hot && cold <= cold {\n    hits += 10;\n  }\n  return hits;\n}\n', "", 11],
  // Ordering with string fields: the impl builds and drops strings, the
  // operator sites stay leak-free.
  ["op/cmp-string-no-leak", 'struct S {\n  name: string\n}\nimpl Cmp for S {\n  fn cmp(self, other: S) -> i32 {\n    if self.name.len() < other.name.len() {\n      return -1;\n    }\n    if self.name.len() > other.name.len() {\n      return 1;\n    }\n    return 0;\n  }\n}\nfn main() -> i32 {\n  let a = S { name: "ab" };\n  let b = S { name: "abcd" };\n  if a < b && b > a && a <= a {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  // A Cmp bound admits the ordering operators on the type parameter.
  ["op/cmp-generic-bound", 'struct V {\n  n: i32\n}\nimpl Cmp for V {\n  fn cmp(self, other: V) -> i32 {\n    if self.n < other.n {\n      return -1;\n    }\n    if self.n > other.n {\n      return 1;\n    }\n    return 0;\n  }\n}\nfn bigger[T: Cmp](x: T, y: T) -> T {\n  if y > x {\n    return y;\n  }\n  return x;\n}\nfn main() -> i32 {\n  let r = bigger(V { n: 4 }, V { n: 9 });\n  return r.n;\n}\n', "", 9],
  // Tuples are equality-only: no ordering on them, with or without intent.
  ["op/tuple-ordering-reject", 'fn main() -> i32 {\n  let a = (1, 2);\n  let b = (3, 4);\n  if a < b {\n    return 1;\n  }\n  return 0;\n}\n', "COMPILE-REJECT", 0],
  // Primitives keep their built-in comparisons: impl Cmp for i32 is rejected.
  ["op/cmp-primitive-reject", 'impl Cmp for i32 {\n  fn cmp(self, other: i32) -> i32 {\n    return self - other;\n  }\n}\nfn main() -> i32 {\n  return 0;\n}\n', "COMPILE-REJECT", 0],
  // The Cmp contract is cmp(self, other: T) -> i32; another return type is
  // rejected by the ordinary trait-completeness check.
  ["op/cmp-return-non-i32-reject", 'struct V {\n  n: i32\n}\nimpl Cmp for V {\n  fn cmp(self, other: V) -> bool {\n    return true;\n  }\n}\nfn main() -> i32 {\n  return 0;\n}\n', "COMPILE-REJECT", 0],

  // ---- Compound assignment on overloaded operator types: x += y lowers ----
  // ---- to the trait call with the result stored back (same RC law as   ----
  // ---- x = x + y); primitives and strings keep their fast paths.       ----
  ["op/compound-add-local", 'struct Name {\n  first: string,\n  last: string\n}\nimpl Add for Name {\n  fn add(self, other: Name) -> Name {\n    return Name {\n      first: self.first + other.first,\n      last: self.last + other.last\n    };\n  }\n}\nfn main() -> i32 {\n  let mut a = Name {\n    first: "ada",\n    last: "lovelace"\n  };\n  let b = Name {\n    first: "grace",\n    last: "hopper"\n  };\n  a += b;\n  return a.first.len() * 100 + a.last.len();\n}\n', "", 814],
  // The old value drops each iteration: 100 appends stay leak-free.
  ["op/compound-add-loop", 'struct Name {\n  first: string\n}\nimpl Add for Name {\n  fn add(self, other: Name) -> Name {\n    return Name { first: self.first + other.first };\n  }\n}\nfn main() -> i32 {\n  let mut a = Name { first: "x" };\n  for i in 0..100 {\n    a += Name { first: "y" };\n  }\n  return a.first.len();\n}\n', "", 101],
  // Compound assignment on a struct field routes through the impl too.
  ["op/compound-add-field", 'struct Acc {\n  n: i32\n}\nimpl Add for Acc {\n  fn add(self, other: Acc) -> Acc {\n    return Acc { n: self.n + other.n };\n  }\n}\nstruct Holder {\n  acc: Acc\n}\nfn main() -> i32 {\n  let mut h = Holder { acc: Acc { n: 10 } };\n  h.acc += Acc { n: 32 };\n  return h.acc.n;\n}\n', "", 42],
  // ...and on a captured 'let mut' variable, whose write goes through the
  // shared cell.
  ["op/compound-add-cell", 'struct Acc {\n  n: i32\n}\nimpl Add for Acc {\n  fn add(self, other: Acc) -> Acc {\n    return Acc { n: self.n + other.n };\n  }\n}\nfn main() -> i32 {\n  let mut x = Acc { n: 10 };\n  let bump = fn() -> unit {\n    x += Acc { n: 32 };\n  };\n  bump();\n  return x.n;\n}\n', "", 42],
  // Shift compound forms route through Shl/Shr like the binary operators.
  ["op/compound-shl-trait", 'struct Flags {\n  bits: i32\n}\nimpl Shl for Flags {\n  fn shl(self, other: Flags) -> Flags {\n    return Flags { bits: self.bits << other.bits };\n  }\n}\nimpl Shr for Flags {\n  fn shr(self, other: Flags) -> Flags {\n    return Flags { bits: self.bits >> other.bits };\n  }\n}\nfn main() -> i32 {\n  let mut f = Flags { bits: 12 };\n  f <<= Flags { bits: 10 };\n  f >>= Flags { bits: 0 };\n  return f.bits;\n}\n', "", 12288],
  // Plain string += keeps its in-place fold: no trait routing for strings.
  ["op/compound-string-fast-path", 'struct Wrap {\n  s: string\n}\nimpl Add for Wrap {\n  fn add(self, other: Wrap) -> Wrap {\n    return Wrap { s: self.s + other.s };\n  }\n}\nfn main() -> i32 {\n  let mut w = Wrap { s: "a" };\n  w += Wrap { s: "b" };\n  let mut s = "x";\n  s += "y";\n  s += "z";\n  return w.s.len() * 10 + s.len();\n}\n', "", 23],
  // No impl, no compound form: the diagnostic names the missing trait.
  ["op/compound-no-impl-reject", 'struct V {\n  n: i32\n}\nfn main() -> i32 {\n  let mut a = V { n: 1 };\n  let b = V { n: 2 };\n  a += b;\n  return a.n;\n}\n', "COMPILE-REJECT", 0],

  // ---- for over Map[K, V]: one rho_map_pairs snapshot, (K, V) pairs ----
  // The loop iterates a snapshot taken at loop entry (hash-table slot order,
  // deliberately unspecified), so mutation inside the body is safe; every
  // pair owns dup'd references to its heap key/value.
  ["formap/pairs-sum", 'fn main() -> i64 {\n  let m: Map[i32, i32] = Map.new();\n  m.set(4, 40);\n  m.set(2, 20);\n  m.set(9, 90);\n  m.set(4, 40);\n  let mut acc: i64 = 0;\n  for (k, v) in m {\n    acc += k as i64 * v as i64;\n  }\n  return acc;\n}\n', "", 1010n],
  ["formap/kv-whole-pair", 'fn main() -> i32 {\n  let m: Map[string, i32] = Map.new();\n  m.set("a", 3);\n  m.set("bb", 7);\n  let mut total = 0;\n  for kv in m {\n    total += kv.1 * kv.0.len();\n  }\n  return total;\n}\n', "", 17],
  ["formap/string-keys-leak", 'fn main() -> i32 {\n  let m: Map[string, string] = Map.new();\n  m.set("alpha", "aa");\n  m.set("beta", "bbb");\n  m.set("alpha", "cc");\n  let mut n = 0;\n  for (k, v) in m {\n    n += k.len() + v.len();\n  }\n  return n;\n}\n', "", 14],
  ["formap/wide-value", 'fn main() -> i64 {\n  let m: Map[string, i64] = Map.new();\n  m.set("x", 100);\n  m.set("yy", 20);\n  let mut acc: i64 = 0;\n  for (k, v) in m {\n    acc += k.len() as i64 * v;\n  }\n  return acc;\n}\n', "", 140n],
  ["formap/i64-key", 'fn main() -> i64 {\n  let m: Map[i64, i32] = Map.new();\n  m.set(10, 4);\n  m.set(20, 5);\n  let mut acc: i64 = 0;\n  for (k, v) in m {\n    acc += k / 10 + v as i64;\n  }\n  return acc;\n}\n', "", 12n],
  ["formap/f64-value", 'fn main() -> i32 {\n  let m: Map[i32, f64] = Map.new();\n  m.set(1, 2.5);\n  m.set(2, 3.5);\n  let mut acc = 0;\n  for (_, v) in m {\n    acc += v as i32;\n  }\n  return acc;\n}\n', "", 5],
  ["formap/mutation-snapshot", 'fn main() -> i32 {\n  let m: Map[i32, i32] = Map.new();\n  m.set(1, 10);\n  m.set(2, 20);\n  let mut count = 0;\n  for (k, v) in m {\n    count += k + v;\n    m.set(100 + count, count);\n  }\n  return count * 10 + m.len();\n}\n', "", 334],
  ["formap/removal-snapshot", 'fn main() -> i32 {\n  let m: Map[i32, i32] = Map.new();\n  for i in 0..20 {\n    m.set(i, i * 2);\n  }\n  let mut seen = 0;\n  let mut sum = 0;\n  for (k, v) in m {\n    seen += 1;\n    sum += v;\n    m.remove(k);\n  }\n  return seen * 1000 + sum;\n}\n', "", 20380],
  ["formap/empty", 'fn main() -> i32 {\n  let m: Map[string, i32] = Map.new();\n  let mut n = 7;\n  for (k, v) in m {\n    n = 99;\n  }\n  for kv in m {\n    n = 99;\n  }\n  return n;\n}\n', "", 7],
  ["formap/nested-destructure", 'fn main() -> i32 {\n  let m: Map[i32, (i32, i32)] = Map.new();\n  m.set(1, (10, 2));\n  m.set(2, (20, 3));\n  let mut acc = 0;\n  for (k, (a, _)) in m {\n    acc += k * a;\n  }\n  return acc;\n}\n', "", 50],
  ["formap/10k-no-leak", 'fn main() -> i64 {\n  let m: Map[i32, i32] = Map.new();\n  for i in 0..10000 {\n    m.set(i, 1);\n  }\n  let mut count: i64 = 0;\n  for (k, v) in m {\n    count += v as i64;\n  }\n  return count;\n}\n', "", 10000n],
  ["formap/map-type-reject", 'fn main() -> i32 {\n  let m: Map[i32, i32] = Map.new();\n  for (k, v, extra) in m {\n    0;\n  }\n  return 0;\n}\n', "COMPILE-REJECT", 0],

  // ---- Show: the one printing contract over user types ----
  // println over every compiler-provided default printer, each probe
  // leak-checked (the printers allocate; the program must end at zero).
  // Struct in source shape, nested string quoted.
  ["show/struct-source-shape", 'struct P {\n  x: i32,\n  tag: string\n}\nfn main() -> i32 {\n  println(P { x: 1, tag: "two" });\n  return 0;\n}\n', 'P { x: 1, tag: "two" }\n', 0],
  // Enum variants: payloadless bare, payload ones parenthesized.
  ["show/enum-source-shape", 'enum Tree {\n  Tip,\n  Fork(Tree, i32, Tree)\n}\nfn main() -> i32 {\n  println(Tree::Fork(Tree::Tip, 20, Tree::Tip));\n  println(Tree::Tip);\n  return 0;\n}\n', "Fork(Tip, 20, Tip)\nTip\n", 0],
  // Tuples and Option/Result render in their constructor shapes.
  ["show/tuple-shape", 'fn main() -> i32 {\n  println((3, "wasm"));\n  return 0;\n}\n', '(3, "wasm")\n', 0],
  ["show/option-result", 'fn main() -> i32 {\n  println(Some(3));\n  println(None);\n  println(Ok(1));\n  println(Err("bad"));\n  return 0;\n}\n', 'Some(3)\nNone\nOk(1)\nErr("bad")\n', 0],
  // Containers: nested arrays, quoted strings (the unambiguity law).
  ["show/array-nested-quoted", 'fn main() -> i32 {\n  println([[1, 2], [3]]);\n  println(["a", "b"]);\n  return 0;\n}\n', '[[1, 2], [3]]\n["a", "b"]\n', 0],
  // Map and Set print in LOOP ORDER (the keys() snapshot order), stated,
  // not sorted: the pins below are the deterministic slot order for these
  // exact tables, not a sorted rendering.
  ["show/map-loop-order", 'fn main() -> i32 {\n  let mut m: Map[string, i32] = Map.new();\n  m.set("rho", 4);\n  m.set("b", 2);\n  println(m);\n  return 0;\n}\n', '{"b": 2, "rho": 4}\n', 0],
  ["show/set-loop-order", 'fn main() -> i32 {\n  let mut s: Set[string] = Set.new();\n  s.add("x");\n  s.add("a");\n  println(s);\n  return 0;\n}\n', '{"x", "a"}\n', 0],
  // Bytes as 0x-prefixed lowercase hex; the empty buffer prints 0x.
  ["show/bytes-hex", 'fn main() -> i32 {\n  let mut b = Bytes.new();\n  b.push(0xde);\n  b.push(0xad);\n  b.push(0xbe);\n  b.push(0xef);\n  println(b);\n  println(Bytes.new());\n  return 0;\n}\n', "0xdeadbeef\n0x\n", 0],
  // The quoting law escapes with the lexer's spellings; control bytes go
  // out as \xNN, so the quoted rendering round-trips through the lexer.
  ["show/quote-escapes", 'fn main() -> i32 {\n  let a = ["a\\u{1}b\\u{7f}c\\nd"];\n  println(a);\n  return 0;\n}\n', '["a\\x01b\\x7fc\\nd"]\n', 0],
  // Interpolation renders composites inline (raw, unquoted).
  ["show/interp-composite", 'struct P {\n  x: i32\n}\nfn main() -> i32 {\n  let p = P { x: 7 };\n  let s = "p is ${p}!";\n  println(s);\n  return 0;\n}\n', "p is P { x: 7 }!\n", 0],
  // A user impl replaces the default at the print site.
  ["show/user-impl-wins", 'struct P {\n  x: i32\n}\nimpl Show for P {\n  fn show(self) -> string {\n    return "custom";\n  }\n}\nfn main() -> i32 {\n  println(P { x: 1 });\n  return 0;\n}\n', "custom\n", 0],
  // dyn Show: the vtable dispatch, two concrete types, leak-checked.
  ["show/dyn-print", 'struct P {\n  x: i32\n}\nimpl Show for P {\n  fn show(self) -> string {\n    return "P";\n  }\n}\nstruct Q {\n  y: i32\n}\nimpl Show for Q {\n  fn show(self) -> string {\n    return "Q";\n  }\n}\nfn main() -> i32 {\n  let a: dyn Show = P { x: 1 };\n  println(a);\n  let b: dyn Show = Q { y: 2 };\n  println(b);\n  return 0;\n}\n', "P\nQ\n", 0],
  // A T: Show bound materializes the printer at the generic call.
  ["show/bound-generic", 'struct P {\n  x: i32\n}\nfn dump[T: Show](v: T) -> i32 {\n  println(v);\n  return 0;\n}\nfn main() -> i32 {\n  return dump(P { x: 5 });\n}\n', "P { x: 5 }\n", 0],
  // Repeated prints in a loop: the printers compose with RC and stay at
  // zero live objects. The expected stdout is generated (100 lines).
  ["show/loop-no-leak", 'struct P {\n  x: i32\n}\nfn main() -> i32 {\n  let mut i = 0;\n  while i < 100 {\n    println(P { x: i });\n    i += 1;\n  }\n  return 0;\n}\n', SHOW_LOOP_OUT, 0],
  // A self-referential enum prints its spine; a true runtime cycle is the
  // call-depth trap's business (the leak check stays the cycle detector).
  ["show/self-referential-enum", 'enum List {\n  Nil,\n  Cons(i32, List)\n}\nfn main() -> i32 {\n  let l = List::Cons(1, List::Cons(2, List::Nil));\n  println(l);\n  return 0;\n}\n', "Cons(1, Cons(2, Nil))\n", 0],
  // The refusals: a shape whose default cannot exist (a weak member has no
  // object to print) is refused with the Show voice at both sites.
  ["show/weak-member-reject", 'struct Other {\n  n: i32\n}\nstruct Holder {\n  w: weak[Other]\n}\nfn main() -> i32 {\n  let o = Other { n: 1 };\n  let h = Holder { w: weak_new(o) };\n  println(h);\n  return 0;\n}\n', "COMPILE-REJECT", 0],
  ["show/no-show-interp-reject", 'struct Other {\n  n: i32\n}\nstruct Holder {\n  w: weak[Other]\n}\nfn main() -> i32 {\n  let o = Other { n: 1 };\n  let h = Holder { w: weak_new(o) };\n  let s = "${h}";\n  return 0;\n}\n', "COMPILE-REJECT", 0],

  // ---- std library load-bearing laws ----
  // std/hash and std/math's whole bit layer rebuilds logical shifts from
  // the arithmetic `>>` with an explicit mask, and i64 halves feed i32
  // fields (`(n >> 32) & 0xFFFFF`). If the mask law breaks, every digest
  // and every IEEE bit reconstruction in std breaks with it.
  ["std-law/shift-mask-logical", 'fn main() -> i32 {\n  let v: i32 = -16777216;\n  return v >> 8 & 0xFFFFFF;\n}\n', "", 16711680],
  // The parse/math test methodology reads floats back through rho's
  // printer: signed zeros, infinities and NaN have exact spellings, and
  // 0.1 must round-trip through the shortest form.
  ["std-law/float-print-shapes", 'fn main() -> i32 {\n  println(-0.0);\n  println(1.0 / 0.0);\n  println(-1.0 / 0.0);\n  println(0.0 / 0.0);\n  println(0.1);\n  return 0;\n}\n', "-0\ninf\n-inf\nnan\n0.1\n", 0],
  // std/parse's grid compares `"${v}"` strings, so interpolation must
  // produce the identical shortest round-trip spelling as println.
  ["std-law/interp-f64-roundtrip", 'fn main() -> i32 {\n  let v = 0.1 + 0.2;\n  if "${v}" == "0.30000000000000004" {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],
  // std/text's ASCII case mapping and whitespace law run on `c as i32`
  // code-point arithmetic and the `(v - 32) as byte as char` chain.
  ["std-law/byte-char-cast-chain", 'fn main() -> i32 {\n  let c = \'d\';\n  let n = c as i32;\n  let up = (n - 32) as byte as char;\n  if up == \'D\' && (\' \' as i32) == 32 {\n    return 1;\n  }\n  return 0;\n}\n', "", 1],

  // ---- bounds-checked element access ----
  // Out-of-bounds is a checked runtime failure: the access fills the fixed
  // trap record (kind, index, length, source offset — see ir.ts) and traps.
  // The TRAP-OOB sentinel below expects the trap and reads the record; its
  // wantRet carries the expected [index, length]. The record's offset is the
  // failing access's byte offset in the source, which the CLI turns into
  // file:line:col — covered by the CLI tests, not duplicated here.
  // index == length is out of bounds too.
  ["bounds/oob-get-record", 'fn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  a.push(1);\n  a.push(2);\n  a.push(3);\n  a.get(12)\n}\n', "TRAP-OOB", [12, 3]],
  // A negative index wraps to a huge unsigned value under the i32.ge_u check
  // and reports the negative value the program computed.
  ["bounds/negative-index-record", 'fn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  a.push(1);\n  let i = 0 - 2;\n  a.get(i)\n}\n', "TRAP-OOB", [-2, 1]],
  // Popping an empty array is out of bounds (len - 1 wraps), with the record
  // naming index -1 against length 0.
  ["bounds/pop-empty-record", 'fn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  a.pop();\n  return 0;\n}\n', "TRAP-OOB", [-1, 0]],
  // The canonical loop elides its checks (range analysis) and still reads and
  // writes every element correctly, leak-free.
  ["bounds/elided-loop-sum", 'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < 10 {\n    a.push(i);\n    i += 1;\n  }\n  let mut s = 0;\n  for j in 0..a.len() {\n    s += a.get(j);\n    a.set(j, s);\n  }\n  let mut t = 0;\n  for j in 0..a.len() {\n    t += a.get(j);\n  }\n  return t;\n}\n', "", 165],
  // The Bytes element write checks like every other access: the record names
  // the whole `b[i]` write site's index against the length.
  ["bounds/bytes-write-oob-record", 'fn main() -> i32 {\n  let mut b = Bytes.new();\n  b.push(1);\n  b[1] = 2;\n  return b[0];\n}\n', "TRAP-OOB", [1, 1]],
  // A negative Bytes write index wraps unsigned under the check and reports
  // the value the program computed.
  ["bounds/bytes-write-negative-record", 'fn main() -> i32 {\n  let mut b = Bytes.new();\n  b.push(1);\n  let i = 0 - 3;\n  b[i] = 9;\n  return b[0];\n}\n', "TRAP-OOB", [-3, 1]],
  // getUnchecked is the proof-carried read: in-bounds it answers exactly
  // what get answers (here: the squares 0..25 and the pushed bytes), with
  // the bounds check elided at the site.
  ["bounds/array-get-unchecked", 'fn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < 6 {\n    a.push(i * i);\n    i += 1;\n  }\n  let mut total = 0;\n  let mut j = 0;\n  while j < a.len() {\n    total += a.getUnchecked(j);\n    j += 1;\n  }\n  return total;\n}\n', "", 55],
  ["bounds/bytes-get-unchecked", 'fn main() -> i32 {\n  let b = Bytes.new();\n  b.push(10);\n  b.push(200);\n  b.push(3);\n  let mut total = 0;\n  let mut i = 0;\n  while i < b.len() {\n    total += b.getUnchecked(i);\n    i += 1;\n  }\n  return total;\n}\n', "", 213],
  // The slice law (bounds elision over slice receivers): the view's len word
  // is a value-struct member no alias can reach, so the counting proof
  // accepts it as a bound and DELETES the inline check group each s[i]
  // lowers to. The for-in shape elides its implicit element check and stays
  // leak-free (the window borrows the owner's storage; the view words are
  // copies).
  ["bounds/slice-forin-elided", 'fn windowSum(v: Slice[i32]) -> i32 {\n  let mut s = 0;\n  for x in v { s += x; }\n  s\n}\nfn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  let mut k = 0;\n  while k < 6 { a.push(k * k); k += 1; }\n  windowSum(a[1..5])\n}\n', "", 30],
  // The slice law's interval half: the CONDITION-spelled bound (`while i <
  // v.len()`) is the same proof — the len word is a condition snapshot whose
  // re-derivation the body walk protects (a view's words can only change by
  // a rebind, refused) — so the condition-spelled walk computes the same
  // values with its inline check group deleted, and the window stays
  // leak-free. The counting-law twin above pins the pre-loaded spelling;
  // this probe pins the condition-spelled bound getting the same
  // elision.
  ["bounds/slice-condlen-elided", 'fn windowSum(v: Slice[i32]) -> i32 {\n  let mut s = 0;\n  let mut i = 0;\n  while i < v.len() { s += v[i] * 2; i += 1; }\n  s\n}\nfn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  let mut k = 0;\n  while k < 6 { a.push(k * k); k += 1; }\n  windowSum(a[1..5])\n}\n', "", 60],
  // The slice law's pre-step gate: the step may have run before the second
  // s[i], whose observed value reaches the window's own length — the kept
  // check must fire there with the record naming both (the pre-step first
  // site still elides, pinned by the IR-shape probe below).
  ["bounds/slice-poststep-traps", 'fn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  a.push(3); a.push(1); a.push(4); a.push(1);\n  let s = a[0..4];\n  let n = s.len();\n  let mut i = 0;\n  let mut acc = 0;\n  while i < n {\n    acc += s[i];\n    i += 1;\n    acc += s[i];\n  }\n  acc\n}\n', "TRAP-OOB", [4, 4]],
  // The field-path twin of the kept-check gate above: the view comes off a
  // struct field (`img.data[..]`), the loop is the same post-step shape,
  // and the kept check must fire with the same record. A red means the
  // elision started deleting checks it cannot prove for field-path views —
  // the security review's field-path elision probe.
  ["bounds/slice-fieldpath-poststep-traps", 'struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let v = img.data[0..4];\n  let n = v.len();\n  let mut i = 0;\n  let mut acc = 0;\n  while i < n {\n    acc += v[i];\n    i += 1;\n    acc += v[i];\n  }\n  acc\n}\n', "TRAP-OOB", [4, 4]],
  // The compound element spelling through a view (`s[j] *= 2`, `v[i] += b`)
  // is the read-modify-write of the slice law: the read carries the element's
  // heap flag (the same three-arg shape `s[i]` and the for-in loop variable
  // read through), the write-back is the plain form's unchecked set, and the
  // counting proof elides both in-loop checks. Root and re-slice legs, the
  // leak counter stays at zero (the read dups, the write releases the slot).
  ["bounds/slice-compound-assign", 'fn bump(v: Slice[i32], by: i32) -> i32 {\n  let mut i = 0;\n  while i < v.len() {\n    v[i] += by;\n    i += 1;\n  }\n  let mut total = 0;\n  for x in v { total += x; }\n  total\n}\nfn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  let mut k = 0;\n  while k < 6 { a.push(k * k); k += 1; }\n  let s = a[1..5];\n  let mut j = 0;\n  while j < s.len() {\n    s[j] *= 2;\n    j += 1;\n  }\n  let t = s[1..4];\n  bump(t, 3) + s[0]\n}\n', "", 69],

  // ---- slice usability: field-path views, root reads, builtin == ----
  // The field-path view: `img.data[a..b]` roots at the OWNER object — the
  // view's owner word is a borrowed read of the field's reference, the path
  // freezes against writes while the view lives, and the region dies with
  // the binding's scope. The pixel-walk shape (image rows over a struct
  // field), leak-checked.
  ["slice/fieldpath-view", 'struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let view = img.data[1..3];\n  let mut sum = 0;\n  for v in view { sum += v; }\n  return sum;\n}\n', "", 50],
  // The freeze is scoped: a per-iteration view of an outer root is legal
  // (the loop rule belongs to the binding move, whose silence is permanent;
  // the field-path freeze ends at the view's scope). The row-walk idiom.
  ["slice/fieldpath-per-iteration", 'struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let img = Image { w: 4, h: 2, data: [1, 2, 3, 4, 5, 6, 7, 8] };\n  let mut total = 0;\n  for row in 0..img.h {\n    let v = img.data[row * img.w..row * img.w + img.w];\n    for px in v { total += px; }\n  }\n  return total;\n}\n', "", 36],
  // Reads observe under a live view: `img.data.len()`, `img.data[i]`, and
  // sibling-slot writes pass; the leak counter stays at zero.
  ["slice/fieldpath-reads-under-view", 'struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let mut img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let view = img.data[1..3];\n  img.w = 3;\n  img.h = img.data.len() + view.len();\n  return img.w + img.h + img.data[0] / 10 + view[0];\n}\n', "", 30],
  // A view through `self.glyphs` in a const method and a mut method; the
  // sibling field write under the view is the freeze's precision.
  ["slice/fieldpath-self-view", 'struct Font { size: i32, glyphs: Array[i32] }\nimpl Font {\n  fn glyphSum(self) -> i32 {\n    let g = self.glyphs[1..3];\n    let mut s = 0;\n    for v in g { s += v; }\n    return s * self.size;\n  }\n  fn bumpSize(mut self) -> i32 {\n    let view = self.glyphs[0..2];\n    self.size = self.size + view.len();\n    return self.size + view[0];\n  }\n}\nfn main() -> i32 {\n  let f = Font { size: 5, glyphs: [10, 20, 30, 40] };\n  let mut f2 = Font { size: 100, glyphs: [11, 22, 33] };\n  return f.glyphSum() + f2.bumpSize();\n}\n', "", 363],
  // The freeze ends at the view's scope: rewriting the struct after the
  // view's block passes, and the new object hosts a fresh view.
  ["slice/fieldpath-scope-pop", 'struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let mut img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let mut n = 0;\n  if true {\n    let view = img.data[1..3];\n    n = view.len();\n  }\n  img = Image { w: 1, h: 1, data: [7, 8, 9] };\n  let v2 = img.data[0..3];\n  return n * 10 + v2.len();\n}\n', "", 23],
  // The root's observing reads: after `let s = xs[a..b]`, `xs.len()` and
  // `xs[i]` read the header and one element through the binding's own slot
  // (they extend nothing); push, set and reassignment still refuse (the
  // refusal probes pin those below, at the checker law section).
  ["slice/root-reads-after-slice", 'fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  xs.push(1); xs.push(2); xs.push(3);\n  let s = xs[0..2];\n  return xs.len() * 100 + xs[2] * 10 + s.len();\n}\n', "", 332],
  // Builtin `==` on Slice[T] over an Eq element: length gate, then the
  // element walk through each view's own bounds check; `!=` negates the
  // shared expansion. Leak-checked (the views hold no reference).
  // One binding yields one root view, so each comparison pairs fresh roots
  // (or re-slices one root view — `sa[2..4] == sb[2..4]` — the idiom the
  // probe pins at slice/eq-regions-roots).
  ["slice/eq-regions", 'fn main() -> i32 {\n  let a1 = [1, 2, 3, 4, 5]; let b1 = [7, 8, 3, 4, 5];\n  let a2 = [1, 2, 3, 4, 5]; let b2 = [7, 8, 3, 4, 9];\n  let a3 = [1, 2, 3, 4, 5]; let b3 = [7, 8, 3, 4, 9];\n  let mut n = 0;\n  if a1[2..4] == b1[2..4] { n += 1; }\n  if a2[2..5] != b2[2..5] { n += 1; }\n  if a3[3..4] == b3[3..4] { n += 1; }\n  return n;\n}\n', "", 3],
  ["slice/eq-regions-roots", 'fn main() -> i32 {\n  let a = [1, 2, 3, 4, 5];\n  let b = [7, 8, 3, 4, 9];\n  let sa = a[0..a.len()];\n  let sb = b[0..b.len()];\n  let mut n = 0;\n  if sa[2..4] == sb[2..4] { n += 1; }\n  if sa[2..5] != sb[2..5] { n += 1; }\n  return n;\n}\n', "", 2],
  // Byte views compare bytewise through the bytes helper; slice parameters
  // compare at the call (the view is a plain three-word value).
  ["slice/eq-bytes-and-params", 'fn sameRegion(a: Slice[i32], b: Slice[i32]) -> bool {\n  a == b\n}\nfn main() -> i32 {\n  let x = Bytes.new();\n  x.push(65); x.push(66); x.push(67);\n  let y = Bytes.new();\n  y.push(88); y.push(66); y.push(67);\n  let mut n = 0;\n  if x[1..3] == y[1..3] { n += 1; }\n  let p = [1, 2, 3];\n  let q = [9, 2, 3];\n  if sameRegion(p[1..3], q[1..3]) { n += 1; }\n  return n;\n}\n', "", 2],
  // The refusals stay: a slice creation over a literal, a second root view
  // over the same field path, an element write through the viewed chain
  // while a view is live, and `==` over a slice of non-Eq elements.
  ["slice/literal-reject", 'fn main() -> i32 {\n  let s = [1, 2][0..1];\n  return 0;\n}\n', "COMPILE-REJECT", 0],
  ["slice/fieldpath-secondview-reject", 'struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let v1 = img.data[0..2];\n  let v2 = img.data[2..4];\n  return v1.len() + v2.len();\n}\n', "COMPILE-REJECT", 0],
  ["slice/fieldpath-write-reject", 'struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let mut img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let view = img.data[1..3];\n  img.data = [0, 0, 0, 0];\n  return view.len();\n}\n', "COMPILE-REJECT", 0],
  ["slice/eq-noneq-elem-reject", 'struct Point { x: i32, y: i32 }\nfn main() -> i32 {\n  let a = [Point { x: 1, y: 2 }];\n  let b = [Point { x: 1, y: 2 }];\n  if a[0..1] == b[0..1] { return 1; }\n  return 0;\n}\n', "COMPILE-REJECT", 0],
  // The counting law's own post-step twin (the gap-spelled bound): the law
  // used to rename by index identity alone and read a[n] unchecked where the
  // contract — and the interval path's twin above in this file — traps. The
  // rename gate now refuses any site a step write may have executed before.
  ["bounds/counting-poststep-traps", 'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  let mut k = 0;\n  while k < 3 { a.push(k * 10); k += 1; }\n  let n = a.len();\n  let mut s = 0;\n  let mut i = 0;\n  while i < n {\n    s += a.get(i);\n    i += 1;\n    s += a.get(i);\n  }\n  s\n}\n', "TRAP-OOB", [3, 3]],
  // The counting law's nested-step twin: a +1 write at nested-while depth
  // runs several times per outer iteration, so the counter passes the bound
  // while sites still see the loop's proof. The law now refuses the loop
  // outright and the fourth visit traps through the live checked helper.
  ["bounds/counting-nested-step-traps", 'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  let mut k = 0;\n  while k < 3 { a.push(k * 10); k += 1; }\n  let n = a.len();\n  let mut s = 0;\n  let mut i = 0;\n  let mut j = 0;\n  while i < n {\n    while j < 5 {\n      s += a.get(i);\n      i += 1;\n      j += 1;\n    }\n  }\n  s\n}\n', "TRAP-OOB", [3, 3]],

  // ---- interval analysis (plain-local bounds, build-law lengths) ----
  // The fir-shaped loop: plain-local bounds (taps, total), the receiver
  // lengths pinned by build loops, and the hot indexes `cs.get(k2)` and
  // `xs.get(idx - k2)` over two nested inductions. The interval analysis
  // renames both sites; the checksum must be exact and the loop leak-free.
  // Values are dyadic f32s with small magnitudes, so f32 arithmetic is exact
  // and the checksum is a fixed integer.
  ["bounds/int-fir-elided", 'fn main() -> i64 {\n  let taps = 8;\n  let total = 40;\n  let mut xs: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < total {\n    xs.push(i as f32 * 0.25 - 2.0);\n    i += 1;\n  }\n  let mut cs: Array[f32] = Array.new();\n  let mut k = 0;\n  while k < taps {\n    cs.push(k as f32 * 0.5 + 1.0);\n    k += 1;\n  }\n  let mut acc: f32 = 0.0;\n  let mut idx = taps - 1;\n  while idx < total {\n    let mut k2 = 0;\n    while k2 < taps {\n      acc = acc + cs.get(k2) * xs.get(idx - k2);\n      k2 += 1;\n    }\n    idx += 1;\n  }\n  (acc * 100.0) as f64 as i64\n}\n', "", 191400n],
  // The checked twin: the same loop with the indexes made non-affine through
  // an identity `| 0`, a shape the interval analysis refuses. No force-checks
  // flag exists, so the twin source is the way to compare outputs — the two
  // probes must return the identical checksum (the elision changed nothing).
  ["bounds/int-fir-checked", 'fn main() -> i64 {\n  let taps = 8;\n  let total = 40;\n  let mut xs: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < total {\n    xs.push(i as f32 * 0.25 - 2.0);\n    i += 1;\n  }\n  let mut cs: Array[f32] = Array.new();\n  let mut k = 0;\n  while k < taps {\n    cs.push(k as f32 * 0.5 + 1.0);\n    k += 1;\n  }\n  let mut acc: f32 = 0.0;\n  let mut idx = taps - 1;\n  while idx < total {\n    let mut k2 = 0;\n    while k2 < taps {\n      acc = acc + cs.get(k2 | 0) * xs.get((idx - k2) | 0);\n      k2 += 1;\n    }\n    idx += 1;\n  }\n  (acc * 100.0) as f64 as i64\n}\n', "", 191400n],
  // The build law end to end: a build loop whose plain-local bound the pass
  // names exactly, then a read loop over the same bound — renamed and
  // leak-free.
  ["bounds/int-build-read", 'fn main() -> i32 {\n  let n = 100;\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i);\n    i += 1;\n  }\n  let mut s = 0;\n  let mut j = 0;\n  while j < n {\n    s += a.get(j);\n    j += 1;\n  }\n  return s;\n}\n', "", 4950],
  // Adversarial, at the interval's edge: the step runs BEFORE the get, so the
  // observed value is one past the body-entry law (entry 0..2, observed
  // 1..3). A proof that ignored the step position would rename this loop and
  // silently read out of bounds; the check must still fire with kind 1.
  ["bounds/int-edge-step-before-site", 'fn main() -> i32 {\n  let n = 3;\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i);\n    i += 1;\n  }\n  let mut s = 0;\n  let mut j = 0;\n  while j < n {\n    j += 1;\n    s += a.get(j);\n  }\n  return s;\n}\n', "TRAP-OOB", [3, 3]],
  // Adversarial, at the interval's edge: the index j * 2 reaches exactly the
  // length (j takes 0..4, so the last visit indexes 8 into 8 elements). The
  // length-minus-index-high difference is 0 — below the required slack — so
  // the site keeps its check and the trap fires with the record naming both.
  ["bounds/int-edge-mul2", 'fn main() -> i32 {\n  let n = 8;\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i);\n    i += 1;\n  }\n  let mut s = 0;\n  let mut j = 0;\n  while j < 5 {\n    s += a.get(j * 2);\n    j += 1;\n  }\n  return s;\n}\n', "TRAP-OOB", [8, 8]],

  // ---- std second batch: laws the new units are built on ----
  // The return-struct mutation pattern (deque/pqueue/bitset): a struct
  // field of Array aliases one backing array, so a helper that mutates via
  // `set` and returns a fresh struct value advances one shared storage.
  ["std2/aliasing-return-struct", 'struct D {\n  a: Array[i32],\n  n: i32,\n}\nfn pushB(d: D, v: i32) -> D {\n  d.a.set(d.n, v);\n  let out = D { a: d.a, n: d.n + 1 };\n  out\n}\nfn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  a.push(0);\n  a.push(0);\n  let d0 = D { a: a, n: 0 };\n  let d1 = pushB(d0, 42);\n  let d2 = pushB(d1, 7);\n  d2.a.get(0) + d2.a.get(1) + d2.n\n}\n', "", 51],
  // Byte reassembly into an i64 by shift-and-or (bytesio/bits reads): the
  // big-endian assembly of 08 07 06 05 04 03 02 01 splits exactly into the
  // two expected 32-bit halves.
  ["std2/i64-byte-reassembly", 'fn main() -> i32 {\n  let mut b = Bytes.new();\n  b.push(8);\n  b.push(7);\n  b.push(6);\n  b.push(5);\n  b.push(4);\n  b.push(3);\n  b.push(2);\n  b.push(1);\n  let mut v: i64 = 0;\n  let mut i = 0;\n  while i < 8 {\n    v = v << 8 | b.get(i) as i64;\n    i += 1;\n  }\n  let hi = v >> 32 & 0xFFFFFFFFi64;\n  let lo = v & 0xFFFFFFFFi64;\n  if hi != 134678021 {\n    return 0;\n  }\n  if lo != 67305985 {\n    return 0;\n  }\n  1\n}\n', "", 1],
  // Amortized string += (base64/hex/fmt output building): 1 MiB assembled
  // from 262144 four-char appends stays fast, exact in length, leak-free.
  ["std2/string-append-1mib", 'fn main() -> i32 {\n  let mut out = "";\n  let mut i = 0;\n  while i < 262144 {\n    out += "ABCD";\n    i += 1;\n  }\n  out.len() % 2000000\n}\n', "", 1048576],

  // ---- float intrinsics & bit casts: the wasm instruction laws ----
  // sqrt is correctly rounded (sqrt(2.25) = 1.5, bits 0x3FF8...); sqrt of a
  // negative is the CANONICAL NaN (payload bits 0x7FF8_0000_0000_0000, read
  // back through toBits); the bits round-trip never touches a bit.
  ["fmath/sqrt-and-canonical-nan", 'fn main() -> i64 {\n  let a = 2.25.sqrt().toBits();\n  let nan = (-1.0).sqrt().toBits();\n  if a != 4609434218613702656i64 {\n    return 1i64;\n  }\n  if nan != 9221120237041090560i64 {\n    return 2i64;\n  }\n  if f64_from_bits(9223372036854775807i64).toBits() != 9223372036854775807i64 {\n    return 3i64;\n  }\n  0i64\n}\n', "", 0n],
  // min/max NaN propagation (either side) and the wasm zero law:
  // min(+0,-0) = -0 (bits 0x8000... = i64 MIN), max(+0,-0) = +0.
  ["fmath/min-max-zero-nan-law", 'fn main() -> i32 {\n  let pz = 0.0;\n  let nz = -0.0;\n  if pz.min(nz).toBits() != -9223372036854775807i64 - 1 {\n    return 1;\n  }\n  if pz.max(nz).toBits() != 0i64 {\n    return 2;\n  }\n  let nan = 0.0 / 0.0;\n  let m = nan.min(2.5);\n  let mx = 2.5.max(nan);\n  if m == m || mx == mx {\n    return 3;\n  }\n  0\n}\n', "", 0],
  // nearest is round-half-to-even (2.5 -> 2, 3.5 -> 4, -2.5 -> -2 — NOT
  // Math.round), -0.5 -> -0 with the sign kept; abs clears only the sign bit
  // (abs(-0) = +0); floor rounds toward -inf.
  ["fmath/nearest-ties-even", 'fn main() -> i32 {\n  let a = 2.5.nearest() as i32;\n  let b = 3.5.nearest() as i32;\n  let c = -2.5.nearest() as i32;\n  if a * 1000 + b * 100 + c * 10 != 2380 {\n    return 1;\n  }\n  if (-0.5).nearest().toBits() != -9223372036854775807i64 - 1 {\n    return 2;\n  }\n  if (-0.0).abs().toBits() != 0i64 {\n    return 3;\n  }\n  if (-1.5).floor() != -2.0 {\n    return 4;\n  }\n  0\n}\n', "", 0],
  // The f32 narrower path: subnormals and the full i32 range survive the bits
  // round-trip exactly, and f32 min carries the same zero law.
  // Classification: the IEEE categories via the four bool methods. NaN fails
  // every comparison; the infinities are their own category (isNormal false);
  // \u00b10 and subnormals fail isNormal; every other finite value passes.
  ["fclass/f64-edges", 'fn main() -> i64 {\n  let nan = 0.0 / 0.0;\n  let inf = 1.0 / 0.0;\n  let ninf = -1.0 / 0.0;\n  let nz = -0.0;\n  let sub = f64_from_bits(1i64);\n  let one = 1.0;\n  return (if nan.isNaN() { 1i64 } else { 0i64 })\n    + (if nan.isFinite() { 10i64 } else { 0i64 })\n    + (if inf.isInfinite() { 100i64 } else { 0i64 })\n    + (if ninf.isInfinite() { 1000i64 } else { 0i64 })\n    + (if ninf.isNormal() { 10000i64 } else { 0i64 })\n    + (if sub.isNormal() { 100000i64 } else { 0i64 })\n    + (if sub.isFinite() { 1000000i64 } else { 0i64 })\n    + (if nz.isNormal() { 10000000i64 } else { 0i64 })\n    + (if nz.isFinite() { 100000000i64 } else { 0i64 })\n    + (if one.isNormal() { 1000000000i64 } else { 0i64 });\n}\n', "", 1101001101],
  ["fclass/f32-edges", 'fn main() -> i32 {\n  let nan = 0.0f32 / 0.0f32;\n  let inf = 1.0f32 / 0.0f32;\n  let sub = f32_from_bits(1i32);\n  let big = f32_from_bits(2139095039i32);\n  return (if nan.isNaN() { 1 } else { 0 })\n    + (if nan.isInfinite() { 10 } else { 0 })\n    + (if inf.isInfinite() { 100 } else { 0 })\n    + (if inf.isFinite() { 1000 } else { 0 })\n    + (if sub.isNormal() { 10000 } else { 0 })\n    + (if sub.isFinite() { 100000 } else { 0 })\n    + (if big.isNormal() { 1000000 } else { 0 });\n}\n', "", 1100101],
  // Checked arithmetic (the std/checked unit, compiled as a real multi-file
  // project through compileProject + the on-disk import resolver): the
  // driver sums 22 boundary flags — 1 = every call answered the documented
  // Option (None on i32/i64 MAX+1, MIN-1, MIN*-1, MIN/-1 and the zero
  // divisors; Some of the exact result everywhere else, including
  // MIN % -1 == Some(0)) — so the only green values are all-ones. The
  // wrap= line pins the wrapping ops to the two wrap points plus the
  // exact wrap-back results (MIN, MAX, MIN*-1 == MIN, and the 64-bit
  // pairs hold), and sat= pins every saturating op to the documented
  // edge (true = clamped/satisfied as documented). sat-mid=/sat-low=/
  // wrap-mid= pin the in-range twins (the mathematical result passes
  // through untouched) and the remaining corners: MIN-1 and MAX--1 clamp
  // to floor/ceiling, MAX^2 clamps, MIN*-1 stays MIN at both widths, and
  // MIN+MIN wraps to 0.
  ["checked/i32-edges", "PROJECT checked", "i32=1111111111,1111 i64=11111111\nwrap=-2147483648,2147483647,-2,true,true,true,true\nsat=true,true,true,true,true,true,true,true,true\nsat-mid=3,-3,-12,3,-3,-12\nsat-low=-2147483648,2147483647,9223372036854775807\nwrap-mid=5,-2147483648,true,true\n", 0],
  ["checked/i64-some", "PROJECT checked", "i32=1111111111,1111 i64=11111111\nwrap=-2147483648,2147483647,-2,true,true,true,true\nsat=true,true,true,true,true,true,true,true,true\nsat-mid=3,-3,-12,3,-3,-12\nsat-low=-2147483648,2147483647,9223372036854775807\nwrap-mid=5,-2147483648,true,true\n", 0],

  // The integer bit intrinsics and unsigned views (one probe per intrinsic
  // per width): each runs through the real pipeline and returns the exact
  // wasm-level answer, leak-free. The laws the doc tables pin — rotate and
  // shift counts masked by the width, clz/ctz answering the width for zero,
  // the unsigned div/rem reading both operands as bit patterns — carry the
  // dedicated law probes at the end of the group.
  ["bits/i32-rotl", 'fn main() -> i32 { return 0x80000001i32.rotl(1); }\n', "", 3],
  ["bits/i32-rotr", 'fn main() -> i32 { return 0x80000001i32.rotr(1); }\n', "", -1073741824],
  ["bits/i32-clz", 'fn main() -> i32 { return 1i32.clz(); }\n', "", 31],
  ["bits/i32-ctz", 'fn main() -> i32 { return 0x80000000i32.ctz(); }\n', "", 31],
  ["bits/i32-popcount", 'fn main() -> i32 { return 0xFFFFFFFFi32.popcount(); }\n', "", 32],
  ["bits/i32-byteswap", 'fn main() -> i32 { return 0x12345678i32.byteswap(); }\n', "", 2018915346],
  ["bits/i32-udiv", 'fn main() -> i32 { return (0 - 1).udiv(2); }\n', "", 2147483647],
  ["bits/i32-urem", 'fn main() -> i32 { return (0 - 1).urem(10); }\n', "", 5],
  ["bits/i32-shr_u", 'fn main() -> i32 { return 0x80000000i32.shr_u(31); }\n', "", 1],
  ["bits/i64-rotl", 'fn main() -> i64 { return (-9223372036854775807i64 - 1).rotl(1); }\n', "", 1],
  ["bits/i64-rotr", 'fn main() -> i64 { return (-9223372036854775807i64 - 1).rotr(1); }\n', "", 4611686018427387904],
  ["bits/i64-clz", 'fn main() -> i64 { return 1i64.clz(); }\n', "", 63],
  ["bits/i64-ctz", 'fn main() -> i64 { return (-9223372036854775807i64 - 1).ctz(); }\n', "", 63],
  ["bits/i64-popcount", 'fn main() -> i64 { return (-1i64).popcount(); }\n', "", 64],
  ["bits/i64-byteswap", 'fn main() -> i64 { return 0x0001020304050607i64.byteswap(); }\n', "", 506097522914230528],
  ["bits/i64-udiv", 'fn main() -> i64 { return (-1i64).udiv(2); }\n', "", 9223372036854775807n],
  ["bits/i64-urem", 'fn main() -> i64 { return (-1i64).urem(10); }\n', "", 5],
  ["bits/i64-shr_u", 'fn main() -> i64 { return (-9223372036854775807i64 - 1).shr_u(63); }\n', "", 1],
  // The count-masking law (wasm masks rotate and shift counts by the width —
  // x.shr_u(32) IS x, never 0) and the negative-count residue, both widths.
  ["bits/i32-count-mask", 'fn main() -> i32 {\n  let x = 0x12345678i32;\n  if x.rotl(32) != x { return 1; }\n  if x.rotr(32) != x { return 2; }\n  if x.shr_u(32) != x { return 3; }\n  if x.rotl(33) != x.rotl(1) { return 4; }\n  if x.shr_u(33) != x.shr_u(1) { return 5; }\n  if x.rotl(0 - 1) != x.rotl(31) { return 6; }\n  if x.shr_u(0 - 1) != x.shr_u(31) { return 7; }\n  return 0;\n}\n', "", 0],
  ["bits/i64-count-mask", 'fn main() -> i64 {\n  let x = 0x123456789abcdefi64;\n  if x.rotl(64) != x { return 1; }\n  if x.rotr(64) != x { return 2; }\n  if x.shr_u(64) != x { return 3; }\n  if x.rotl(65) != x.rotl(1) { return 4; }\n  if x.shr_u(65) != x.shr_u(1) { return 5; }\n  if x.rotl(0 - 1i64) != x.rotl(63) { return 6; }\n  if x.shr_u(0 - 1i64) != x.shr_u(63) { return 7; }\n  return 0;\n}\n', "", 0],
  // The zero laws (clz/ctz answer the width, popcount answers 0) and the
  // byteswap involution, both widths in one probe.
  ["bits/zero-and-involution", 'fn main() -> i32 {\n  if 0i32.clz() != 32 { return 1; }\n  if 0i32.ctz() != 32 { return 2; }\n  if 0i32.popcount() != 0 { return 3; }\n  if 0i64.clz() != 64 { return 4; }\n  if 0i64.ctz() != 64 { return 5; }\n  if 0i64.popcount() != 0 { return 6; }\n  if 0x12345678i32.byteswap().byteswap() != 0x12345678i32 { return 7; }\n  if 0x0001020304050607i64.byteswap().byteswap() != 0x0001020304050607i64 { return 8; }\n  return 0;\n}\n', "", 0],
  // The unsigned ordering views (ult/ule/ugt/uge answer bool from one wasm
  // comparison instruction, ucmp is the branchless -1/0/1 three-way): both
  // operands read as bit patterns, so -1 is ABOVE zero and MIN is above MAX
  // — the two answers the signed operators get backwards, both widths, and
  // the ucmp sign convention (the Cmp spelling a.ucmp(b) < 0 rides).
  ["bits/unsigned-order", 'fn main() -> i32 {\n  let m = 0 - 1;\n  if m.ult(0) { return 1; }\n  if !m.ugt(0) { return 2; }\n  if !m.ule(m) { return 3; }\n  if !m.uge(m) { return 4; }\n  if m.ucmp(0) != 1 { return 5; }\n  if 0.ucmp(m) != 0 - 1 { return 6; }\n  if m.ucmp(m) != 0 { return 7; }\n  if (0x80000000i32).ugt(1) == false { return 8; }\n  let m64 = -1i64;\n  if m64.ult(0i64) { return 9; }\n  if !m64.ugt(0i64) { return 10; }\n  if m64.ucmp(0i64) != 1 { return 11; }\n  if (-9223372036854775807i64 - 1).ucmp(9223372036854775807i64) != 1 { return 12; }\n  if !(-9223372036854775807i64 - 1).ule(m64) { return 13; }\n  return 0;\n}\n', "", 0],
  // std/image (the unit compiled as a real multi-file project): every
  // probe drives std/tests/image_api.rho — the differential PNG fixtures
  // (real zlib streams, one row per filter, every color type, multi-IDAT),
  // the hand-built defilter fixtures and the Paeth known answer, the
  // round-trip and PPM laws, every operation's exact output, and the
  // positioned error class of every failure path. Each pin also requires
  // the driver to end at zero live objects (__rho_live_objects() == 0),
  // so a decode, an encode or an op that leaks goes red here as well.
  ["image/decode-law", "PROJECT image", IMAGE_OUT, 0],
  ["image/ops-law", "PROJECT image", IMAGE_OUT, 0],
  ["image/errors-no-leak", "PROJECT image", IMAGE_OUT, 0],
  // image/rgba-over-law — the blend triple through the real pipeline,
  // leak free: the round-half-up quantize, the exact-at-255 compose, the
  // one source-over channel step (the identity laws at ea 0 and 255
  // included), then a whole-surface `over` of a half-alpha red onto an
  // opaque white surface (the exact composite bytes), the flatten
  // resolving onto black, and the RGBA PNG round trip through
  // encodePngRgba/decodeRgba byte for byte.
  ["image/rgba-over-law", "STDDEP " + `import "std/image";

fn main() -> i32 {
  // The quantize: round-half-up, the boundaries exact.
  if image::alphaOf(0.0) != 0 || image::alphaOf(1.0) != 255 { return 1; }
  if image::alphaOf(0.5) != 128 || image::alphaOf(0.1) != 26 || image::alphaOf(0.4) != 102 { return 2; }
  // The compose: exact whenever either side is opaque.
  if image::combineAlpha(255, 97) != 97 || image::combineAlpha(97, 255) != 97 { return 3; }
  if image::combineAlpha(128, 128) != 64 || image::combineAlpha(200, 100) != 78 { return 4; }
  // The channel step: identity at ea 0 on dst and 255 on src, the pinned
  // blend in between.
  if image::blendChannel(100, 50, 255) != 100 || image::blendChannel(100, 50, 0) != 50 { return 5; }
  if image::blendChannel(200, 10, 128) != 105 || image::blendChannel(128, 0, 128) != 64 || image::blendChannel(128, 255, 128) != 191 { return 6; }
  // The whole-surface over: half-alpha red over opaque white — the exact
  // composite bytes — then the flatten resolving onto black.
  let dst = image::rgbaNew(1, 1);
  dst.pixels[0] = 255;
  dst.pixels[1] = 255;
  dst.pixels[2] = 255;
  dst.pixels[3] = 255;
  let src = image::rgbaNew(1, 1);
  src.pixels[0] = 200;
  src.pixels[3] = 128;
  match image::over(src, dst) {
    Result::Err(_) => {
      return 7;
    },
    Result::Ok(o) => {
      // r = blendChannel(200, 255, 128) = 227, g/b = blendChannel(0, 255,
      // 128) = 127, a = blendChannel(255, 255, 128) = 255.
      if o.pixels[0] != 227 || o.pixels[1] != 127 || o.pixels[2] != 127 || o.pixels[3] != 255 {
        return 8;
      }
      let flat = image::imageFromRgba(o);
      // The flatten: alpha 255 keeps the byte, the alpha byte dropped.
      if flat.width != 1 || flat.height != 1 || flat.pixels[0] != 227 || flat.pixels.len() != 3 { return 9; }
    },
  }
  // The RGBA codec round trip: encode color type 6, decode alpha kept,
  // byte for byte (transparent through opaque).
  let img = image::rgbaNew(2, 2);
  let mut i = 0;
  while i < 4 {
    img.pixels[i * 4] = i * 61 % 256;
    img.pixels[i * 4 + 1] = i * 37 % 256;
    img.pixels[i * 4 + 2] = i * 11 % 256;
    img.pixels[i * 4 + 3] = i * 85 % 256;
    i += 1;
  }
  match image::decodeRgba(image::encodePngRgba(img)) {
    Result::Err(_) => {
      return 10;
    },
    Result::Ok(back) => {
      if !image::rgbaPixelsEqual(back, img) { return 11; }
    },
  }
  0
}
`, "", 0],

  // std/design (the unit compiled as a real multi-file project): every
  // probe drives std/tests/design_api.rho — the blend modes on known
  // pixels through the whole paint law (blend-law), the transform's
  // identity bit-for-bit copy and the quarter-turn's exact texel
  // permutation (transform-exact), the stops' endpoint exactness and
  // the segment lerps (gradient-stops) — plus the layer stack, the
  // shapes, the strokes and the fixture-face text, every refusal's
  // voice, all leak-free.
  ["design/blend-law", "PROJECT design", DESIGN_OUT, 0],
  ["design/transform-exact", "PROJECT design", DESIGN_OUT, 0],
  ["design/gradient-stops", "PROJECT design", DESIGN_OUT, 0],

  // geom/mask-coverage-exact — the coverage fill's exact bytes through
  // the real pipeline: the seam-law rectangle's quarter/half/full grid
  // byte for byte, the hole law through the coverage path (the reversed
  // inner ring cuts the center out exactly), the maskOver union, and the
  // whole anti-aliased paint chain — fillRingsCov -> maskOnto over an
  // opaque background — leak free.
  ["geom/mask-coverage-exact", "STDDEP " + `import "std/geom";
import "std/image";

fn main() -> i32 {
  // The seam-law rectangle (0.5, 0.5)-(2.5, 2.5): the area square cuts
  // every pixel of the 3x3 block it touches — corners a quarter (64),
  // edges half (128), the center full (255).
  let m = image::maskClear(4, 4);
  match geom::fillRingsCov(m, geom::Poly { xy: [0.5, 0.5, 2.5, 0.5, 2.5, 2.5, 0.5, 2.5], ringEnds: [4] }, geom::FillRule::Nonzero) {
    Result::Err(_) => {
      return 1;
    },
    Result::Ok(n) => {
      if n != 9 { return 2; }
    },
  }
  let want: Array[i32] = [64, 128, 64, 0, 128, 255, 128, 0, 64, 128, 64, 0, 0, 0, 0, 0];
  let mut i = 0;
  while i < 16 {
    if image::maskGet(m, i % 4, i / 4) != want[i] { return 3; }
    i += 1;
  }
  // The hole through the coverage path: a whole-pixel-aligned outer
  // square with a reversed inner ring — the band 255, the hole unwritten.
  let mh = image::maskClear(5, 5);
  let outer: Array[f64] = [1.0, 1.0, 5.0, 1.0, 5.0, 5.0, 1.0, 5.0];
  let inner: Array[f64] = [2.0, 2.0, 2.0, 4.0, 4.0, 4.0, 4.0, 2.0];
  let both = geom::Poly { xy: join(outer, inner), ringEnds: [4, 8] };
  match geom::fillRingsCov(mh, both, geom::FillRule::Nonzero) {
    Result::Err(_) => {
      return 4;
    },
    Result::Ok(n) => {
      if n != 12 { return 5; }
    },
  }
  if image::maskGet(mh, 1, 1) != 255 || image::maskGet(mh, 4, 4) != 255 { return 6; }
  if image::maskGet(mh, 2, 2) != 0 || image::maskGet(mh, 3, 3) != 0 { return 7; }
  // The union: pixel-wise max, exact where either byte is exact — the
  // quarter bytes ride in from one side, the band's 255 from the other,
  // the hole stays the max of two zeros; the mismatched pair refuses.
  let mo = image::maskClear(5, 5);
  image::maskSet(mo, 0, 0, 64);
  image::maskSet(mo, 2, 2, 128);
  match image::maskOver(mh, mo) {
    Result::Err(_) => {
      return 8;
    },
    Result::Ok(u) => {
      if image::maskGet(u, 0, 0) != 64 || image::maskGet(u, 2, 2) != 128 || image::maskGet(u, 1, 1) != 255 { return 9; }
    },
  }
  match image::maskOver(mh, image::maskClear(3, 3)) {
    Result::Ok(_) => {
      return 10;
    },
    Result::Err(_) => {},
  }
  // The anti-aliased paint chain end to end: the hole mask onto an
  // opaque slate surface, red at alpha 200 — full coverage composes to
  // exactly 200 and blends the exact bytes, the hole keeps the
  // background, the count answers the written pixels only.
  let bg = image::rgbaNew(5, 5);
  let mut p = 0;
  while p < 25 {
    bg.pixels[p * 4] = 30;
    bg.pixels[p * 4 + 1] = 40;
    bg.pixels[p * 4 + 2] = 50;
    bg.pixels[p * 4 + 3] = 255;
    p += 1;
  }
  let painted = image::maskOnto(bg, mh, 0, 0, 255, 0, 0, 200);
  if painted != 12 { return 11; }
  // Band pixel (1, 1): ea = combineAlpha(255, 200) = 200 exactly;
  // r = blendChannel(255, 30, 200) = 206, g = blendChannel(0, 40, 200) = 9,
  // b = blendChannel(0, 50, 200) = 11, a = 255.
  let b1 = (1 * 5 + 1) * 4;
  if bg.pixels[b1] != 206 || bg.pixels[b1 + 1] != 9 || bg.pixels[b1 + 2] != 11 || bg.pixels[b1 + 3] != 255 { return 12; }
  // Hole pixel (2, 2): untouched.
  let b2 = (2 * 5 + 2) * 4;
  if bg.pixels[b2] != 30 || bg.pixels[b2 + 1] != 40 || bg.pixels[b2 + 2] != 50 || bg.pixels[b2 + 3] != 255 { return 13; }
  0
}

fn join(a: Array[f64], b: Array[f64]) -> Array[f64] {
  let out: Array[f64] = Array.new(a.len() + b.len());
  let mut i = 0;
  while i < a.len() {
    out.push(a[i]);
    i += 1;
  }
  let mut j = 0;
  while j < b.len() {
    out.push(b[j]);
    j += 1;
  }
  out
}
`, "", 0],

  // std/dsp (the unit compiled as a real multi-file project): every probe
  // drives std/tests/dsp_api.rho — the pinned size-4 DFT, the delta's flat
  // spectrum, the FFT peak-bin claim (a bin-centered 1024-point sine
  // peaking at bin 64 and its mirror 960 with magnitude N/2, bare and
  // Hann-windowed), Parseval's identity and the fft->ifft round trip, the
  // convolution against a naive double loop, the biquads' impulse and
  // frequency-response sanity, and the positioned error of every rejected
  // input. Each pin also requires the driver to end at zero live objects.
  // std/inflate's compressor (the DEFLATE encode half): the escape blocks
  // (empty, one byte, one literal code) round-trip through every encoding
  // and both wrappers, the 32 KiB window edge (matches at the maximum
  // distance) survives the best-of path, and a megabyte of LCG bytes goes
  // through compress -> decompress with zero live objects at the end —
  // the allocation-heavy churn the encoder adds to the unit, leak-checked.
  ["deflate/escape-roundtrip", "STDDEP " + `import "std/inflate";

fn eq(a: Bytes, b: Bytes) -> bool {
  if a.len() != b.len() { return false; }
  let mut i = 0;
  while i < a.len() {
    if a[i] != b[i] { return false; }
    i += 1;
  }
  true
}

fn rt(data: Bytes) -> bool {
  let z = inflate::zlibCompress(data);
  let g = inflate::gzipCompress(data);
  let f = inflate::deflateFixedRaw(data);
  let d = inflate::deflateDynamicRaw(data);
  let b = inflate::deflateRaw(data);
  match inflate::inflateZlib(z) {
    Result::Ok(back) => {
      if !eq(back, data) { return false; }
      match inflate::inflateGzip(g) {
        Result::Ok(back2) => {
          if !eq(back2, data) { return false; }
          match inflate::inflateRaw(f) {
            Result::Ok(back3) => {
              if !eq(back3, data) { return false; }
              match inflate::inflateRaw(d) {
                Result::Ok(back4) => {
                  if !eq(back4, data) { return false; }
                  match inflate::inflateRaw(b) {
                    Result::Ok(back5) => eq(back5, data),
                    Result::Err(_) => false,
                  }
                }
                Result::Err(_) => false,
              }
            }
            Result::Err(_) => false,
          }
        }
        Result::Err(_) => false,
      }
    }
    Result::Err(_) => false,
  }
}

fn main() -> i32 {
  // Empty, one byte, and the two escape extremes through every path.
  if !rt(Bytes.new()) { return 1; }
  let one1 = Bytes.new(1);
  one1.push(97);
  if !rt(one1) { return 2; }
  let runs = Bytes.new(4000);
  let mut i = 0;
  while i < 4000 {
    runs.push(255);
    i += 1;
  }
  if !rt(runs) { return 3; }
  let mut s = 1;
  let noise = Bytes.new(300);
  i = 0;
  while i < 300 {
    s = s * 1103515245 + 12345;
    noise.push((s >> 16 & 255) as i32);
    i += 1;
  }
  if !rt(noise) { return 4; }
  0
}
`, "", 0],
  ["deflate/window-edge", "STDDEP " + `import "std/inflate";

fn eq(a: Bytes, b: Bytes) -> bool {
  if a.len() != b.len() { return false; }
  let mut i = 0;
  while i < a.len() {
    if a[i] != b[i] { return false; }
    i += 1;
  }
  true
}

fn textBytes(n: i32, seed0: i64) -> Bytes {
  let out: Bytes = Bytes.new(n);
  let mut seed = seed0;
  let mut wordLen = 0;
  let mut i = 0;
  while i < n {
    if wordLen == 0 {
      if i > 0 {
        out.push(32);
        i += 1;
        if i >= n { break; }
      }
      seed = seed * 1103515245 + 12345;
      if seed >> 8 & 7 == 0 && i + 3 <= n {
        out.push(116);
        out.push(104);
        out.push(101);
        wordLen = 0;
        i += 3;
      } else {
        wordLen = 2 + (seed >> 16 & 7) as i32;
      }
    } else {
      seed = seed * 1103515245 + 12345;
      out.push(97 + (seed >> 16 & 25) as i32);
      wordLen -= 1;
      i += 1;
    }
  }
  out
}

fn main() -> i32 {
  // 32768 bytes of text, then an exact copy: the second half's best
  // matches sit at distance exactly 32768 (the format's maximum), and the
  // best-of path must carry them byte-exactly through the round trip.
  let half = textBytes(32768, 99);
  let whole: Bytes = Bytes.new(65536);
  let mut i = 0;
  while i < 65536 {
    whole.push(half[i % 32768]);
    i += 1;
  }
  let b = inflate::deflateRaw(whole);
  match inflate::inflateRaw(b) {
    Result::Ok(back) => {
      if !eq(back, whole) { return 1; }
    }
    Result::Err(_) => {
      return 2;
    }
  }
  // And the same corpus through the wrapper law: zlib = body + 6.
  let z = inflate::zlibCompress(whole);
  if z.len() != b.len() + 6 { return 3; }
  match inflate::inflateZlib(z) {
    Result::Ok(back) => {
      if !eq(back, whole) { return 4; }
    }
    Result::Err(_) => {
      return 5;
    }
  }
  0
}
`, "", 0],
  ["deflate/megabyte-roundtrip-leakfree", "STDDEP " + `import "std/inflate";

fn eq(a: Bytes, b: Bytes) -> bool {
  if a.len() != b.len() { return false; }
  let mut i = 0;
  while i < a.len() {
    if a[i] != b[i] { return false; }
    i += 1;
  }
  true
}

fn main() -> i32 {
  // One megabyte of LCG bytes: the stored-path boundaries crossed inside
  // deflateStoreRaw, the whole compress -> decompress churn leak-checked
  // by the probe's zero-live-objects law.
  let n = 1000000;
  let r: Bytes = Bytes.new(n);
  let mut s: i64 = 11;
  let mut i = 0;
  while i < n {
    s = s * 1103515245 + 12345;
    r.push((s >> 16 & 255) as i32);
    i += 1;
  }
  let z = inflate::zlibCompress(r);
  // 1000000 bytes + 5 per 65535-byte stored chunk (16 chunks) + 6 envelope.
  if z.len() != 1000086 { return 1; }
  match inflate::inflateZlib(z) {
    Result::Ok(back) => {
      if !eq(back, r) { return 2; }
    }
    Result::Err(_) => {
      return 3;
    }
  }
  // And a compressible megabyte through the Huffman paths.
  let t = inflate::deflateDynamicRaw(runsLike());
  match inflate::inflateRaw(t) {
    Result::Ok(back) => {
      if back.len() != 1000000 { return 4; }
    }
    Result::Err(_) => {
      return 5;
    }
  }
  0
}

fn runsLike() -> Bytes {
  let out: Bytes = Bytes.new(1000000);
  let mut i = 0;
  while i < 1000000 {
    out.push(48 + i % 10);
    i += 1;
  }
  out
}
`, "", 0],
  ["png/compressed-roundtrip-leakfree", "STDDEP " + `import "std/image";

fn main() -> i32 {
  // A 128x96 LCG gradient: encodePng now runs the real DEFLATE compressor,
  // decodePng must give the pixels back, and the compressed file must be
  // smaller than the stored form of the same raster (128 * (96*3+1) + 57).
  let img = image::newImage(128, 96);
  let mut s: i64 = 424242;
  let mut i = 0;
  while i < 128 * 96 {
    s = s * 1103515245 + 12345;
    let v = (s >> 16 & 255) as i32;
    img.pixels[i * 3] = v;
    img.pixels[i * 3 + 1] = v * 2 % 256;
    img.pixels[i * 3 + 2] = v * 3 % 256;
    i += 1;
  }
  let enc = image::encodePng(img);
  if enc.len() >= 128 * (96 * 3 + 1) + 57 { return 1; }
  match image::decodePng(enc) {
    Result::Ok(back) => {
      if !image::pixelsEqual(back, img) { return 2; }
    }
    Result::Err(_) => {
      return 3;
    }
  }
  0
}
`, "", 0],
  // std/svg's pipeline claim: a six-cubic heart path walked by the d
  // parser through std/geom's flatteners and scanline fill onto a std/image
  // canvas, the PNG round trip bit-exact, and the painted count equal to
  // the red-pixel recount — every allocation through the whole
  // parser -> flatten -> fill -> encode -> decode churn released by main's
  // end (the zero-live-objects law below).
  ["svg/heart-pipeline-leakfree", "STDDEP " + `import "std/geom";
import "std/image";
import "std/svg";

fn main() -> i32 {
  let w = 56;
  let h = 50;
  let canvas = image::newImage(w, h);
  match geom::fillPolygon(
    canvas,
    [0.0, 0.0, w as f64, 0.0, w as f64, h as f64, 0.0, h as f64],
    geom::FillRule::Nonzero,
    18,
    24,
    48,
  ) {
    Result::Ok(n) => {
      if n != w * h { return 1; }
    }
    Result::Err(_) => {
      return 2;
    }
  }
  let pen = svg::SvgFill {
    transform: geom::matCompose(geom::matTranslate(3.0, 4.0), geom::matScale(2.0, 2.0)),
    rule: geom::FillRule::Nonzero,
    tol: 0.25,
    r: 215,
    g: 25,
    b: 55,
  };
  let heart = "M 12 21 C 6 15.5 0 11.5 0 6.5 C 0 2.5 3 0 6 0 C 8.2 0 10.5 1.2 12 3.6 C 13.5 1.2 15.8 0 18 0 C 21 0 24 2.5 24 6.5 C 24 11.5 18 15.5 12 21 Z";
  let painted = match svg::fillPath(canvas, heart, pen) {
    Result::Ok(n) => n,
    Result::Err(_) => 0,
  };
  if painted == 0 {
    return 3;
  }
  let png = image::encodePng(canvas);
  match image::decodePng(png) {
    Result::Ok(back) => {
      if !image::pixelsEqual(back, canvas) { return 4; }
    }
    Result::Err(_) => {
      return 5;
    }
  }
  let mut red = 0;
  let mut p = 0;
  while p < w * h {
    let at = p * 3;
    if canvas.pixels[at] == 215 && canvas.pixels[at + 1] == 25 && canvas.pixels[at + 2] == 55 {
      red += 1;
    }
    p += 1;
  }
  if red != painted { return 6; }
  painted
}
`, "", 1360],
  // std/svg round 2: the arc law and the stroke surface through one
  // pipeline — a chord too wide for its radii (the W3C F.6.6 correction
  // makes the half disc), filled and then stroked with round caps and a
  // miter-joined corner, every painted pixel recounted from the canvas,
  // and the refusal law (a flag past 0 or 1) leaving the canvas
  // untouched — every allocation through parse -> walk -> stroke -> fill
  // released by main's end (the zero-live-objects law below).
  ["svg/arc-stroke-pipeline-leakfree", "STDDEP " + `import "std/geom";
import "std/image";
import "std/svg";

fn main() -> i32 {
  let w = 64;
  let h = 64;
  let canvas = image::newImage(w, h);
  // The fill half: radii 12 cannot span the 48-wide chord, so F.6.6
  // scales them to 24 and the arc is the exact half disc over it.
  let pen = svg::SvgFill {
    transform: geom::matIdentity(),
    rule: geom::FillRule::Nonzero,
    tol: 0.25,
    r: 40,
    g: 60,
    b: 80,
  };
  let filled = match svg::fillPath(canvas, "M 8 40 A 12 12 0 0 1 56 40 L 56 56 L 8 56 Z", pen) {
    Result::Ok(n) => n,
    Result::Err(_) => -1,
  };
  if filled < 0 {
    return 1;
  }
  let mut blue = 0;
  let mut p = 0;
  while p < w * h {
    let at = p * 3;
    if canvas.pixels[at] == 40 && canvas.pixels[at + 1] == 60 && canvas.pixels[at + 2] == 80 {
      blue += 1;
    }
    p += 1;
  }
  if blue != filled || filled == 0 {
    return 2;
  }
  // The stroke half: a mitred corner walked open with round caps, at
  // device width 3. The stroke counts too.
  let recipe = svg::SvgStroke {
    transform: geom::matIdentity(),
    tol: 0.25,
    width: 3.0,
    cap: geom::LineCap::Round,
    join: geom::LineJoin::Miter,
    miterLimit: 4.0,
    r: 200,
    g: 30,
    b: 30,
  };
  let stroked = match svg::strokePath(canvas, "M 4 12 L 30 12 L 30 26", recipe) {
    Result::Ok(n) => n,
    Result::Err(_) => -1,
  };
  if stroked < 0 {
    return 3;
  }
  let mut red = 0;
  let mut q = 0;
  while q < w * h {
    let at = q * 3;
    if canvas.pixels[at] == 200 && canvas.pixels[at + 1] == 30 && canvas.pixels[at + 2] == 30 {
      red += 1;
    }
    q += 1;
  }
  if red != stroked || stroked == 0 {
    return 4;
  }
  // A refusal paints nothing: the bad arc flag refuses the whole path
  // and the canvas keeps every byte it had.
  let refused = svg::strokePath(canvas, "M 8 8 A 4 4 0 2 9 20 20", recipe);
  if refused.isOk() {
    return 5;
  }
  let mut red2 = 0;
  let mut r = 0;
  while r < w * h {
    let at = r * 3;
    if canvas.pixels[at] == 200 && canvas.pixels[at + 1] == 30 && canvas.pixels[at + 2] == 30 {
      red2 += 1;
    }
    r += 1;
  }
  if red2 != red {
    return 6;
  }
  filled + stroked
}
`,
  // 1782 -> 1790 at the round-cap sweep fix: the caps now bulge in the
  // direction of travel (SVG's law) instead of biting into the stroke,
  // so the mitred corner's open stroke covers 8 more pixel centers.
  "", 1790],
  // std/case: the simple-mapping tables against spec pairs the probe
  // states inline (the UnicodeData field-12/13 pairs for a spread of
  // Latin-1, Latin Extended, Greek and Cyrillic characters), the
  // documented pass-throughs, and the leak law over a mapped string.
  // std/font — the showcase chain the capability survey asked for: the
  // builder-built fixture (std/font/tools/mkfont.mjs, ground truth) parses, the
  // 'C' glyph's outline (two rings, the hole) walks through
  // pathPolyT's flatten-under-transform, fillRings paints it onto a
  // std/image canvas (the nonzero rule cuts the counter), every painted
  // pixel recounts, the probes pin the hole and the body, and the
  // metrics/advance/kern surface answers its pinned numbers — every
  // allocation through the whole parse -> flatten -> fill churn
  // released by main's end (the zero-live-objects law below).
  ["font/parse-flatten-fill-leakfree", "STDDEP " + `import "std/font";
import "std/geom";
import "std/image";
import "std/base64";

fn main() -> i32 {
  match base64::decode("${toBase64(buildFont())}") {
    Result::Err(_) => {
      return 1;
    },
    Result::Ok(data) => {
      match font::faceNew(data) {
        Result::Err(_) => {
          return 2;
        },
        Result::Ok(face) => {
          if face.numGlyphs != 4 || face.unitsPerEm != 1000 {
            return 3;
          }
          let m = font::metrics(face, 12.0);
          if m.asc != 9.6 || m.desc != -2.4 {
            return 4;
          }
          if font::advance(face, 66) != 800.0 || font::advance(face, 90) != 0.0 {
            return 5;
          }
          if font::kern(face, 65, 66) != -100.0 || font::kern(face, 66, 65) != 0.0 {
            return 6;
          }
          match font::glyphPath(face, 67) {
            Result::Err(_) => {
              return 7;
            },
            Result::Ok(p) => {
              let toCanvas = geom::matCompose(geom::matTranslate(0.0, 50.0), geom::matScale(0.1, -0.1));
              match font::pathPolyT(p, toCanvas, 0.25) {
                Result::Err(_) => {
                  return 8;
                },
                Result::Ok(poly) => {
                  let canvas = image::newImage(60, 56);
                  match geom::fillRings(canvas, poly, geom::FillRule::Nonzero, 255, 10, 10) {
                    Result::Err(_) => {
                      return 9;
                    },
                    Result::Ok(painted) => {
                      if painted != 638 {
                        return 10;
                      }
                      let mut count = 0;
                      let mut i = 0;
                      while i < canvas.pixels.len() {
                        if canvas.pixels[i] == 255 && canvas.pixels[i + 1] == 10 && canvas.pixels[i + 2] == 10 {
                          count += 1;
                        }
                        i += 3;
                      }
                      if count != painted {
                        return 11;
                      }
                      if probe(canvas, 12, 48) != 1 || probe(canvas, 30, 38) != 0 || probe(canvas, 30, 49) != 1 {
                        return 12;
                      }
                      return 0;
                    },
                  }
                },
              }
            },
          }
        },
      }
    },
  }
}

// One pixel painted? 1 or 0 — the hole-and-body probes.
fn probe(img: image::Image, x: i32, y: i32) -> i32 {
  let at = (y * img.width + x) * 3;
  if img.pixels[at] == 255 && img.pixels[at + 1] == 10 && img.pixels[at + 2] == 10 {
    return 1;
  }
  0
}
`, "", 0],
  // std/pdf — the writer chain end to end: the builder
  // appends a page, the fill color state paints a rect, the base-14
  // quick text writes its BT block, writePdf spells the fixed layout
  // (catalog, page tree, font resource, page pair, xref, trailer), a
  // second write is bit-identical, and the whole build -> write churn
  // releases (the zero-live-objects law below). The pinned length and
  // checksum are the JS twin's (tools/pdf-oracle.mjs's writePdfTwin).
  ["pdf/write-parse-leakfree", "STDDEP " + `import "std/pdf";
import "std/color";
import "std/hash";

fn main() -> i32 {
  let doc = pdf::pdfNew();
  match pdf::addPage(doc, 200.0, 100.0) {
    Result::Err(_) => {
      return 1;
    },
    Result::Ok(_) => {},
  }
  match pdf::setFillRgb(doc, 0, color::navy()) {
    Result::Err(_) => {
      return 2;
    },
    Result::Ok(_) => {},
  }
  match pdf::rect(doc, 0, 10.0, 10.0, 180.0, 80.0) {
    Result::Err(_) => {
      return 3;
    },
    Result::Ok(_) => {},
  }
  match pdf::fill(doc, 0) {
    Result::Err(_) => {
      return 4;
    },
    Result::Ok(_) => {},
  }
  match pdf::drawText(doc, 0, 20.0, 50.0, 12.0, "probe") {
    Result::Err(_) => {
      return 5;
    },
    Result::Ok(_) => {},
  }
  let bytes = pdf::writePdf(doc);
  let again = pdf::writePdf(doc);
  let mut det = bytes.len() == again.len();
  let mut i = 0;
  while det && i < bytes.len() {
    if bytes[i] != again[i] {
      det = false;
    }
    i += 1;
  }
  println("pdf len=\${bytes.len()} crc=\${hash::crc32Bytes(bytes)} det=\${det}");
  0
}
`, "pdf len=683 crc=-283127310 det=true\n", 0],
  ["tex/paragraph-typeset-svg-leakfree", "STDDEP " + `import "std/tex";
import "std/hyphen";
import "std/font";
import "std/base64";
import "std/svg";
import "std/geom";

// The whole kernel on the committed fixture: assemble, break (the DP),
// place, render, re-parse every path — leak-free.
fn main() -> i32 {
  match base64::decode("${texFontB64}") {
    Result::Err(_) => {
      return 1;
    },
    Result::Ok(data) => {
      match font::faceNew(data) {
        Result::Err(_) => {
          return 2;
        },
        Result::Ok(face) => {
          match tex::fontNew(face, 10.0) {
            Result::Err(_) => {
              return 3;
            },
            Result::Ok(f) => {
              match tex::typesetNew(f, 300.0, 120.0) {
                Result::Err(_) => {
                  return 4;
                },
                Result::Ok(t) => {
                  let nodes = tex::paraOf(t, "${texCorpus.golden}");
                  if nodes.len() == 0 || nodes.len() % 7 != 0 {
                    return 5;
                  }
                  match tex::breakPara(t, nodes) {
                    Result::Err(_) => {
                      return 6;
                    },
                    Result::Ok(b) => {
                      if tex::overfullCount(b) != 0 || b.at.len() < 2 || b.total <= 0 {
                        return 7;
                      }
                      match tex::layout(t, nodes, b) {
                        Result::Err(_) => {
                          return 8;
                        },
                        Result::Ok(laid) => {
                          if laid.cp.len() == 0 || laid.lineStart.len() != b.at.len() {
                            return 9;
                          }
                          if laid.totalDemerits != b.total {
                            return 10;
                          }
                          let svg = tex::svgOf(t, laid, 0, 24.0);
                          if svg.len() < 1000 {
                            return 11;
                          }
                          // Every emitted path re-parses through std/svg.
                          let paths = countPaths(svg, 0);
                          if paths != laid.cp.len() {
                            return 12;
                          }
                          return 0;
                        },
                      }
                    },
                  }
                },
              }
            },
          }
        },
      }
    },
  }
}

// Count <path d="..."> elements and parse each d.
fn countPaths(svg: string, from: i32) -> i32 {
  let at = indexOfFrom(svg, "<path d=\\\"", from);
  if at < 0 {
    return 0;
  }
  let cs = svg.chars();
  let dStart = at + 9;
  let mut dEnd = dStart;
  while cs[dEnd] as i32 != 34 {
    dEnd += 1;
  }
  let d = sliceOf(svg, dStart, dEnd);
  match svg::pathPoly(d, geom::matIdentity(), 0.25) {
    Result::Err(_) => {
      return -1000000;
    },
    Result::Ok(_) => {},
  }
  1 + countPaths(svg, dEnd)
}

fn indexOfFrom(s: string, needle: string, from: i32) -> i32 {
  let cs = s.chars();
  let nd = needle.chars();
  let mut i = from;
  while i + nd.len() <= cs.len() {
    let mut ok = true;
    let mut k = 0;
    while k < nd.len() {
      if cs[i + k] != nd[k] {
        ok = false;
      }
      k += 1;
    }
    if ok {
      return i;
    }
    i += 1;
  }
  -1
}

fn sliceOf(s: string, from: i32, to: i32) -> string {
  let cs = s.chars();
  let mut out = "";
  let mut i = from;
  while i < to {
    out += "\${cs[i]}";
    i += 1;
  }
  out
}
`, "", 0],
  ["case/simple-pairs-leakfree", "STDDEP " + `import "std/case";
import "std/text";

fn one(s: string) -> i32 {
  let cs = case::upper(s).chars();
  cs.get(0) as i32
}

fn oneLow(s: string) -> i32 {
  let cs = case::lower(s).chars();
  cs.get(0) as i32
}

fn main() -> i32 {
  // Spec pairs: Latin-1, Latin Extended-A/B, Greek, Cyrillic.
  if one("\u{e9}") != 0xC9 { return 1; } // é -> É
  if one("\u{ff}") != 0x178 { return 2; } // ÿ -> Ÿ
  if one("\u{b5}") != 0x39C { return 3; } // µ -> Greek Mu
  if one("\u{101}") != 0x100 { return 4; } // a-macron -> A-macron
  if one("\u{103}") != 0x102 { return 5; } // a-breve -> A-breve
  if oneLow("\u{102}") != 0x103 { return 19; } // and back
  if one("\u{3c9}") != 0x3A9 { return 6; } // omega -> Omega
  if one("\u{436}") != 0x416 { return 7; } // zh -> Zhe
  if oneLow("\u{c9}") != 0xE9 { return 8; }
  if oneLow("\u{178}") != 0xFF { return 9; }
  if oneLow("\u{3a9}") != 0x3C9 { return 10; }
  if oneLow("\u{416}") != 0x436 { return 11; }
  if oneLow("\u{130}") != 0x69 { return 12; } // I-dot simple-lowers to i
  // The documented pass-throughs: no one-to-one mapping, no move.
  if one("\u{df}") != 0xDF { return 13; } // sharp s
  if one("\u{149}") != 0x149 { return 14; } // n preceded by apostrophe
  if one("\u{390}") != 0x390 { return 15; } // greek ides
  if one("a") != 0x41 { return 16; } // ASCII fast path
  if one("3") != 0x33 { return 17; } // digits untouched
  // A mapped string over the leak law: the probe ends at zero live
  // objects with every intermediate string dropped.
  let mut s = "";
  let mut i = 0;
  while i < 200 {
    s += "\u{e9}\u{3c9}\u{436}";
    i += 1;
  }
  let up = case::upper(s);
  let low = case::lower(up);
  if low != s { return 18; }
  0
}
`, "", 0],
  // The error convention (spec/style.md) through real units: the app's
  // own enum lifts std/svg's error through an `impl From` bridge, the
  // `?` crossing needs no mapErr, and a std/geom refusal that entered
  // through std/svg's bridge lands matched-able at the outer type — a
  // transform pushing a finite path point past f64's range refuses
  // inside the flattener and surfaces as the positioned BadArgs.
  ["err/from-bridge-std", "STDDEP " + `import "std/geom";
import "std/image";
import "std/svg";

enum AppErr {
  Svg(svg::SvgErr),
}

impl From[svg::SvgErr] for AppErr {
  fn from(e: svg::SvgErr) -> AppErr {
    return AppErr::Svg(e);
  }
}

fn render() -> Result[i32, AppErr] {
  let fill = svg::SvgFill {
    transform: geom::matScale(1.0e308, 1.0e308),
    rule: geom::FillRule::Nonzero,
    tol: 0.25,
    r: 200,
    g: 20,
    b: 60,
  };
  let n = svg::fillPath(image::newImage(6, 6), "M 3 1 L 4 1 L 4 4 Z", fill)?;
  return Result::Ok(n);
}

fn main() -> i32 {
  match render() {
    Result::Ok(n) => println("painted \${n}"),
    Result::Err(AppErr::Svg(svg::SvgErr::BadArgs(m, p))) => println("refused \${m}@\${p}"),
    Result::Err(_) => println("refused other"),
  }
  0
}
`, "refused non-finite coordinate@0\n", 0],
  // std/random's distributions: the polar gauss pair, the exponential
  // inverse CDF, the bernoulli edges and a Fisher-Yates shuffle over a
  // hundred thousand elements — the allocation-heavy churn (a new array
  // per shuffle, the state structs) leak-checked by the zero-live-objects
  // law; the statistical laws are pinned by the std suite's JS twin, the
  // probe pins the invariants that must hold for ANY seed.
  ["random/dist-laws-leakfree", "STDDEP " + `import "std/random";
import "std/math";

fn main() -> i32 {
  // The bernoulli edges hold for any seed: p <= 0 never fires, p >= 1
  // always fires, NaN never fires.
  let mut cur = random::xoshiro256new(9);
  let mut i = 0;
  while i < 100 {
    let b0 = random::nextBernoulli(cur, 0.0);
    cur = b0.0;
    if b0.1 { return 1; }
    let b1 = random::nextBernoulli(cur, 1.0);
    cur = b1.0;
    if !b1.1 { return 2; }
    let bn = random::nextBernoulli(cur, 0.0 / 0.0);
    cur = bn.0;
    if bn.1 { return 3; }
    i += 1;
  }
  // Every exponential draw is positive; every gauss is finite.
  let mut emin = 1.0 / 0.0;
  let mut gsum: f64 = 0.0;
  i = 0;
  while i < 2000 {
    let ep = random::nextExponential(cur);
    cur = ep.0;
    if ep.1 <= 0.0 { return 4; }
    if ep.1 < emin { emin = ep.1; }
    let gp = random::nextGauss(cur);
    cur = gp.0;
    if gp.1 != gp.1 { return 5; }
    gsum += gp.1;
    i += 1;
  }
  if emin <= 0.0 { return 6; }
  // 2000 gauss draws: the mean stays within 0.1 of zero for this seed.
  if gsum / 2000.0 > 0.1 || gsum / 2000.0 < -0.1 { return 7; }
  // The polar pair's components agree in law: |a| and |b| both sum to
  // the same order of magnitude.
  let g2 = random::nextGaussPair(cur);
  let absg = g2.a * g2.a + g2.b * g2.b;
  if absg <= 0.0 { return 8; }
  // The shuffle: 100000 elements, every value exactly once (the sum of
  // 0..99999 is order-invariant), input untouched.
  let n = 100000;
  let mut items: Array[i32] = Array.new();
  i = 0;
  while i < n {
    items.push(i);
    i += 1;
  }
  let sh = random::shuffle(cur, items);
  let mut total: i64 = 0;
  i = 0;
  while i < n {
    total += sh.items[i] as i64;
    i += 1;
  }
  if total != 4999950000 { return 9; }
  if items[0] != 0 || items[99999] != 99999 { return 10; }
  0
}
`, "", 0],
  // std/random's Rng OBJECT: the equivalence law the object exists for —
  // seeded alike, the mut-self methods and the pure functions answer the
  // identical stream through every method (nextInt, nextF64, nextGauss over
  // two thousand full steps), a mid-stream save carries the exact four
  // words (restore's next draw equals both the object's and the pure
  // path's), and the shuffle-through-the-object spelling (save, the free
  // shuffle, restore) permutes identically to the pure carrier and lands
  // the state where the pure path holds it — leak-checked at zero live
  // objects like every probe.
  ["random/rng-object-equivalence", "STDDEP " + `import "std/random";

fn main() -> i32 {
  let mut r = random::new(424242);
  let mut x = random::xoshiro256new(424242);
  let mut i = 0;
  while i < 2000 {
    let a = r.nextInt(0, 1000000);
    let p = random::nextIntIn(x, 0, 1000000);
    x = p.0;
    if a != p.1 { return 1; }
    let b = r.nextF64();
    let q = random::nextF64(x);
    x = q.0;
    if b != q.1 { return 2; }
    let g = r.nextGauss();
    let gp = random::nextGauss(x);
    x = gp.0;
    if g != gp.1 { return 3; }
    i += 1;
  }
  let snap = r.save();
  let a = r.nextInt(0, 100);
  let p4 = random::nextIntIn(x, 0, 100);
  x = p4.0;
  let mut r2 = random::restore(snap);
  let b = r2.nextInt(0, 100);
  let p = random::nextIntIn(snap, 0, 100);
  if a != b || a != p.1 || a != p4.1 { return 4; }
  let n = 5000;
  let mut xs: Array[i32] = Array.new();
  let mut ys: Array[i32] = Array.new();
  i = 0;
  while i < n {
    xs.push(i);
    ys.push(i);
    i += 1;
  }
  let obj = random::shuffle(r.save(), xs);
  r = random::restore(obj.state);
  let pure = random::shuffle(x, ys);
  i = 0;
  while i < n {
    if obj.items[i] != pure.items[i] { return 5; }
    i += 1;
  }
  let on = r.nextInt(0, 1000000000);
  let pn = random::nextIntIn(pure.state, 0, 1000000000);
  if on != pn.1 { return 6; }
  0
}
`, "", 0],
  ["dsp/fft-peak-bin", "PROJECT dsp", DSP_OUT, 0],
  ["dsp/parseval-roundtrip", "PROJECT dsp", DSP_OUT, 0],
  ["dsp/errors-no-leak", "PROJECT dsp", DSP_OUT, 0],

  // std/video (the unit compiled as a real multi-file project): every
  // probe drives std/tests/video_api.rho — the y4m frame-count claim and
  // the rest of the accepted-subset header law, the per-plane copies, the
  // mean-luma and motion-score analysis numbers (43.375 per frame, 54.75
  // across the walking bar; 255 for the black/white flip), and the
  // positioned error of every malformed stream, all with the driver
  // ending at zero live objects. The writer probe re-runs the driver's
  // write side — the canonical streams built on bytesio's extendFrom,
  // every plane length checked, the reader parsing the writer's output
  // back (facts and plane bytes), the rewrite byte-identical — the leak
  // law under repeated frame writes, still at zero live objects.
  // std/regex (the unit compiled as a real multi-file project): the
  // driver pins the whole documented subset — the vector table JS
  // RegExp re-derives in tools/std.test.mjs, the greedy/lazy upgrade
  // law, captures, split/replace with the $ rules, and every refusal —
  // each probe re-running the driver and ending at zero live objects.
  ["regex/pikevm-match-law", "PROJECT regex", REGEX_OUT, 0],
  ["regex/capture-split-replace-law", "PROJECT regex", REGEX_OUT, 0],
  ["regex/refusals-caps-no-leak", "PROJECT regex", REGEX_OUT, 0],
  ["regex/compile-match-findall-split-replace-leakfree", "STDDEP " + `import "std/regex";
import "std/text";

fn main() -> i32 {
  let mut hay = "";
  let mut i = 0;
  while i < 100 {
    hay += "2026-12-17T10:15:04Z INFO user=kim status=200 x\\n";
    i += 1;
  }
  let mut re = regex::Regex { prog: [], classes: [], nGroups: 0, anchored: false };
  match regex::compile("(\\\\w+)=(\\\\w+)") {
    Result::Ok(r) => { re = r; }
    Result::Err(_) => { return 1; }
  }
  if !regex::isMatch(re, hay) { return 2; }
  match regex::find(re, hay) {
    Option::Some(m) => {
      match regex::group(m, 1) {
        Option::Some(g) => {
          if g != "user" { return 3; }
        }
        Option::None => { return 4; }
      }
    }
    Option::None => { return 5; }
  }
  let ms = regex::findAll(re, hay);
  if ms.len() != 200 { return 6; }
  let mut sep = regex::Regex { prog: [], classes: [], nGroups: 0, anchored: false };
  match regex::compile("=") {
    Result::Ok(r) => { sep = r; }
    Result::Err(_) => { return 7; }
  }
  let parts = regex::split(sep, hay);
  if parts.len() != 201 { return 8; }
  let mut rep = "";
  match regex::replaceAll(re, hay, "$2=$1") {
    Result::Ok(r) => { rep = r; }
    Result::Err(_) => { return 9; }
  }
  if text::indexOf(rep, "kim=user").unwrapOr(-1) != 26 { return 10; }
  // The catastrophic-backtracking shape a backtracking engine dreads,
  // answered in the same linear pass (and correctly false).
  let mut evil = regex::Regex { prog: [], classes: [], nGroups: 0, anchored: false };
  match regex::compile("(a+)+$") {
    Result::Ok(r) => { evil = r; }
    Result::Err(_) => { return 11; }
  }
  if regex::isMatch(evil, hay) { return 12; }
  0
}
`, "", 0],

  ["video/y4m-frame-count", "PROJECT video", VIDEO_OUT, 0],
  ["video/motion-score", "PROJECT video", VIDEO_OUT, 0],
  ["video/errors-no-leak", "PROJECT video", VIDEO_OUT, 0],
  ["video/writer-roundtrip-no-leak", "PROJECT video", VIDEO_OUT, 0],

  // The bare-variant resolution law across units, raw: std/video (bare
  // Some/None over Option[Array[byte]]) compiles next to std/text
  // (Option[i32] here, Option[Utf8Err] in its feed section) and std/hash
  // (pulling text transitively) in one project. Every bare constructor —
  // the root's own `Some(bytes)` included — must resolve by the expected
  // type its site carries; no unit's monomorphized Option may answer
  // another unit's bare name. Historically this triple failed to compile.
  // Leak-checked at zero live objects.
  ["std/bare-variant-payload-law-leakfree", "STDDEP " + `import "std/video";
import "std/text";
import "std/hash";

fn monoStream() -> Bytes {
  let b = Bytes.new();
  let header = "YUV4MPEG2 W6 H4 F8:1 Ip Cmono\\nFRAME\\n";
  let cs = header.chars();
  let mut i = 0;
  while i < cs.len() {
    b.push(cs[i] as i32);
    i += 1;
  }
  let mut n = 0;
  while n < 24 {
    b.push(90);
    n += 1;
  }
  b
}

fn main() -> i32 {
  let mut code = 0;
  match video::read(monoStream()) {
    Result::Ok(v) => {
      // A mono stream: u answers None, the luma plane 24 bytes of 90.
      match video::uPlane(v, 0) {
        Some(_) => { code += 1; },
        None => {},
      }
      match video::yPlane(v, 0) {
        Result::Ok(y) => { if y.len() != 24 { code += 2; } },
        Result::Err(_) => { code += 4; },
      }
    },
    Result::Err(_) => { code += 8; },
  }
  // text's Option[i32], matched bare next door.
  match text::indexOf("y4m frames here", "frames") {
    Some(at) => { if at != 4 { code += 16; } },
    None => { code += 32; },
  }
  // This unit's own bare Some over Option[Array[byte]] while the imported
  // units' instantiations live in the same merged module: it must resolve
  // (and reuse) by expected type, never adopt text's.
  let xs: Array[byte] = Array.new();
  xs.push(7 as byte);
  match Some(xs) {
    Some(b) => { if (b[0] as i32) != 7 { code += 64; } },
    None => { code += 128; },
  }
  if hash::fnv1a32Bytes(monoStream()) != -1754506098 { code += 256; }
  if code != 0 { return code; }
  0
}
`, "", 0],

  // std/audio (the unit compiled as a real multi-file project): every
  // probe drives std/tests/audio_api.rho — the mix clip law, the stereo
  // round trip, the exact fade endpoints, the rms reference, the
  // resample identity and its hand-computed 2:1 case, the absolute-index
  // phase law, the ADSR endpoints, the echo taps, the wav/dsp bridges,
  // and every documented error path. The echo probe re-runs the clip
  // churn (a fresh 9-frame output allocated per call shape) and the
  // resample probe re-runs the interpolating temp (a fresh 4-frame
  // output through the f64 blend), both ending at zero live objects.
  ["audio/echo-buffer-churn", "PROJECT audio", AUDIO_OUT, 0],
  ["audio/resample-temp", "PROJECT audio", AUDIO_OUT, 0],
  // std/image at scale: the largest driver (std/tests/image_scale_api.rho,
  // a generated 512x512 raster, 787 KB encoded) compiled and run
  // leak-free through the real pipeline — the allocation shape where
  // per-row copying or chunk churn would show.
  ["image/scale-512-leakfree", "PROJECT image_scale", IMAGE_SCALE_OUT, 0],

  // std/audio at scale: the largest audio driver (std/tests/
  // audio_scale_api.rho — a 2^21-frame echo output over a 2^20-frame
  // clip, a 44100-frame resample, a 100k-frame ADSR and a 2^16 spectrum)
  // compiled and run leak-free through the real pipeline — the
  // allocation shape where per-sample temp churn would show.
  ["audio/scale-leakfree", "PROJECT audio_scale", AUDIO_SCALE_OUT, 0],

  // std/nn at scale: the blocked matmul's second tile (a 40x33 by 33x37
  // product, two tiles in every dimension with 8 x 1 x 5 remainders)
  // run leak-free and bit-equal to the naive twin, with the ofShape
  // alias, sigmoid infinity and shape laws pinned alongside.
  ["nn/scale-blocked-leakfree", "PROJECT nn_scale", NN_SCALE_OUT, 0],

  // ---- std: the first-class builtin dependency ----
  // The program imports the toolchain's std the way user programs do —
  // `import "std/json";`, extension-less, through the builtin dependency the
  // host registers — and the parsed document's sum pins the route: the
  // module really came from the std directory, compiled and run leak-free.
  ["std/import-json", "STDDEP", "", 176],
    ["fmath/f32-subnormal-bits", 'fn main() -> i32 {\n  let sub = f32_from_bits(1i32);\n  if sub.toBits() != 1 {\n    return 1;\n  }\n  if f32_from_bits(2147483647i32).toBits() != 2147483647 {\n    return 2;\n  }\n  if 7.5f32.min(2.5f32).toBits() != 1075838976 {\n    return 3;\n  }\n  0\n}\n', "", 0],

  // ---- division/remainder by a constant: bit-identical to the runtime div ----
  // 500 seeded operands drive BOTH forms in the same program: the reduced
  // multiply-high+shift (literal divisor 7, the classic add-indicator magic)
  // and the runtime div (array-element divisor). Any divergence returns early.
  ["div/const-i32-magic7-differential", 'fn main() -> i32 {\n  let d = 7;\n  let arr: Array[i32] = Array.new();\n  arr.push(d);\n  let mut s = 12345;\n  let mut i = 0;\n  while i < 500 {\n    let a = s;\n    if a / d != a / arr.get(0) {\n      return 1;\n    }\n    if a % d != a % arr.get(0) {\n      return 2;\n    }\n    s = s * 1103515245 + 12345;\n    i += 1;\n  }\n  0\n}\n', "", 0],
  // i64: the 32-bit-pair mulhs path (no 128-bit multiply) against the runtime
  // div, plus the i64 MIN boundary and the power-of-two shift path (divisor
  // 2 and -2 with negative dividends).
  ["div/const-i64-pairs-differential", 'fn main() -> i64 {\n  let d = 1000003i64;\n  let arr: Array[i64] = Array.new();\n  arr.push(d);\n  let mut s: i64 = 88172645463325252i64;\n  let mut i = 0;\n  while i < 500 {\n    let a = s;\n    if a / d != a / arr.get(0) {\n      return 1i64;\n    }\n    if a % d != a % arr.get(0) {\n      return 2i64;\n    }\n    s = s * 6364136223846793005i64 + 1442695040888963407i64;\n    i += 1;\n  }\n  let mn = -9223372036854775807i64 - 1;\n  if mn / 1000003i64 != mn / arr.get(0) {\n    return 3i64;\n  }\n  let two: Array[i64] = Array.new();\n  two.push(-2i64);\n  if mn / -2i64 != mn / two.get(0) {\n    return 4i64;\n  }\n  if mn % -2i64 != mn % two.get(0) {\n    return 5i64;\n  }\n  0i64\n}\n', "", 0n],
  // Compound assignment forms reduce like the binary operators (local, i64).
  ["div/const-compound-forms", 'fn main() -> i32 {\n  let mut x = 1000000;\n  x /= 7;\n  let a = x;\n  x %= 7;\n  if a != 142857 || x != 1 {\n    return 1;\n  }\n  let mut y: i64 = 4294967297i64;\n  y /= 10i64;\n  y %= 1000i64;\n  if y != 729i64 {\n    return 2;\n  }\n  0\n}\n', "", 0],
  // The trap laws are preserved: constant divisor 0 keeps the trapping
  // runtime div, and i32::MIN / -1 stays plain (the reduced form is used only
  // where it cannot change a trap). The plain div now carries the check, so
  // each fills the trap record (kind 3) before the engine could see the raw
  // instruction.
  ["div/const-zero-traps", 'fn main() -> i32 {\n  let a = 5;\n  return a / 0;\n}\n', "TRAP", 0],
  ["div/min-minus-one-traps", 'fn main() -> i32 {\n  let m = -2147483647 - 1;\n  return m / -1;\n}\n', "TRAP", 0],
  ["div/i64-zero-traps", 'fn main() -> i64 {\n  let a: i64 = 5;\n  return a / 0i64;\n}\n', "TRAP", 0],

  // ---- trap records for the checked runtime failures (kinds 3, 4, 5) ----
  // The TRAP-KIND sentinel compiles the probe (with its optional build
  // options), runs main expecting a trap, and checks the fixed trap record:
  // kind, optionally index/length/msg, and the site offset being a real
  // position in the source. `reentry` calls main a second time on the same
  // instance and checks the SECOND record — the globals-persist contract
  // says a trapped call must not poison re-entry. `zeroRecord` (with
  // depthLimit: false) pins the engine-only path: the module traps without
  // writing any record.
  // A variable zero divisor: the record names divisor 0, dividend 7, and the
  // division site.
  ["trap/div-by-zero-record", 'fn main() -> i32 {\n  let zero = 0;\n  let a = 7;\n  a / zero\n}\n',
    "TRAP-KIND", { kind: 3, index: 0, length: 7 }],
  // The wasm overflow corner MIN / -1: divisor -1, dividend MIN's bits.
  ["trap/min-minus-one-record", 'fn main() -> i32 {\n  let m = -2147483647 - 1;\n  let d = 0 - 1;\n  m / d\n}\n',
    "TRAP-KIND", { kind: 3, index: -1 }],
  // i64 division rides the same kind with its low words.
  ["trap/i64-div-zero-record", 'fn main() -> i64 {\n  let z: i64 = 0;\n  let a: i64 = -12;\n  a / z\n}\n',
    "TRAP-KIND", { kind: 3, index: 0 }],
  // assert success runs clean; assert failure traps kind 5 carrying the
  // message's pool address and length (the runner decodes the bytes).
  ["trap/assert-passes", 'fn main() -> i32 {\n  assert(2 + 2 == 4, "math holds");\n  7\n}\n', "", 7],
  ["trap/assert-fails-with-message", 'fn main() -> i32 {\n  let x = 5;\n  assert(x > 10, "x must be greater than 10");\n  0\n}\n',
    "TRAP-KIND", { kind: 5, msg: "x must be greater than 10" }],
  // debug_assert is silent by default — and its condition is NOT evaluated
  // (boom() would itself trap out-of-bounds if it ran).
  ["trap/debug-assert-off", 'fn boom() -> bool {\n  let a: Array[i32] = Array.new();\n  a.get(9) == 0\n}\nfn main() -> i32 {\n  debug_assert(boom(), "never checked");\n  7\n}\n',
    "", 7],
  // With debug: true the same call checks and traps with its message.
  ["trap/debug-assert-on", 'fn main() -> i32 {\n  debug_assert(1 == 2, "debug only");\n  0\n}\n',
    "TRAP-KIND", { kind: 5, msg: "debug only", build: { debug: true } }],
  // unreachable marks impossibility and reports like an assertion.
  ["trap/unreachable-record", 'fn must(n: i32) -> i32 {\n  if n == 1 { 10 } else { unreachable("n is always 1 here") }\n}\nfn main() -> i32 {\n  must(2)\n}\n',
    "TRAP-KIND", { kind: 5, msg: "n is always 1 here" }],
  // Runaway recursion: the default limit 5000 fires at depth 5001, and the
  // record's offset names the recursive function's declaration.
  ["trap/depth-overflow-record", 'fn spin(n: i32) -> i32 {\n  1 + spin(n - 1)\n}\nfn main() -> i32 {\n  spin(3)\n}\n',
    "TRAP-KIND", { kind: 4, index: 5000, length: 5001 }],
  // Re-entry on the same instance after a depth trap: the second main call
  // starts its count from 0 again and traps with the identical record.
  ["trap/depth-reentry-fresh", 'fn spin(n: i32) -> i32 {\n  1 + spin(n - 1)\n}\nfn main() -> i32 {\n  spin(3)\n}\n',
    "TRAP-KIND", { kind: 4, index: 5000, length: 5001, reentry: true }],
  // depthLimit: false removes the check entirely: the runaway recursion is
  // the engine's own stack overflow, and no record was written (kind 0).
  ["trap/depth-off-engine-trap", 'fn spin(n: i32) -> i32 {\n  1 + spin(n - 1)\n}\nfn main() -> i32 {\n  spin(3)\n}\n',
    "TRAP-KIND", { kind: 0, zeroRecord: true, build: { depthLimit: false } }],

  // ---- Result main's Err: the kind-7 record contract ----
  // The record's index word carries the payload string's address when E is
  // `string` (the host decodes and quotes it — `rho test`'s failure report
  // does), and stays 0 for every other payload: the diagnostic line itself
  // is the payload's carrier there.
  ["errmain/string-payload-record", 'fn main() -> Result[i32, string] {\n  Err("disk full")\n}\n',
    "TRAP-KIND", { kind: 7, indexNonzero: true, payloadText: "disk full" }],
  // An enum payload — however the epilogue renders it, Show printer or the
  // bare variant name — records no address: index 0, offset nonzero.
  ["errmain/enum-payload-record", 'enum IoErr { NotFound(i32) }\nfn main() -> Result[i32, IoErr] {\n  Err(IoErr::NotFound(3))\n}\n',
    "TRAP-KIND", { kind: 7, index: 0 }],
  // The `?` propagation path writes the same kind-7 record at the `?` site.
  ["errmain/qmark-enum-payload-record", 'enum IoErr { Lost(string) }\nfn work() -> Result[i32, IoErr] {\n  Err(IoErr::Lost("gone"))\n}\nfn main() -> Result[i32, IoErr] {\n  work()?;\n  Ok(0)\n}\n',
    "TRAP-KIND", { kind: 7, index: 0 }],

  // ---- extern: host functions declared in rho ----
  // A host function declared with `extern` compiles to a wasm import: the
  // probe provides the JS side through instantiateRho's `imports` option,
  // the call result crosses back, and the leak check confirms the boundary
  // moves plain scalars only.
  ["extern/roundtrip-scalars", 'extern "env" fn add(a: i32, b: i32) -> i32;\nextern "env" fn widen(x: i64) -> i64;\nextern "env" fn scale(f: f64) -> f64;\nfn main() -> i64 {\n  widen(add(20, 2) as i64) + (scale(1.5) as i64)\n}\n',
    "EXTERN-RUN", { env: { add: (a, b) => a + b, widen: (x) => x * 2n, scale: (f) => f * 2 }, want: 47n }],
  // Tree-shaking: an extern nothing calls contributes NO import — the module
  // instantiates with an empty import object (expectImports: []).
  ["extern/unused-import-section-empty", 'extern "env" fn ghost() -> i32;\nfn main() {\n  7;\n}\n',
    "EXTERN-RUN", { env: {}, expectImports: [], want: undefined }],
  // Only the reachable extern appears: the import section names the called
  // one, the dead one is absent, and a JS `other.host` module never materializes.
  ["extern/only-reachable-imports", 'extern "env" fn used() -> i32;\nextern "other.host" fn dead() -> i32;\nfn main() {\n  used();\n}\n',
    "EXTERN-RUN", { env: { used: () => 42 }, expectImports: ["env.used"], want: undefined }],
  // Negative: a signature past the boundary set is rejected with the E0202
  // diagnostic (the rich kinds cross now — the same set the exports take —
  // but a map has no row in the boundary table on either surface).
  ["extern/map-param-reject", 'extern "env" fn shout(m: Map[string, i32]);\nfn main() {\n  0;\n}\n',
    "COMPILE-REJECT", 0],
  // The tree-shaking law crossing the clock namespace: a `rho_clock`
  // extern declared but never CALLED contributes no import at all, so a
  // host merges no clock group and the module instantiates bare. (A called
  // clock extern is the std-law/clock-instant-wall probe's other half.)
  ["clock/uncalled-extern-no-import", 'extern "rho_clock" fn monotonicMs() -> f64;\nfn main() {\n  7;\n}\n',
    "EXTERN-RUN", { env: {}, expectImports: [], want: undefined }],
  // The rich extern boundary (see wasm/abiwrappers.ts): a rich parameter is
  // a BORROW — the host reads the pointer the module passes (one i32, length
  // in the header at +12), the module keeps ownership and releases the
  // object itself. EXTERN-RICH probes: `host(box)` returns the env object,
  // whose functions read the instance exports through `box.ex`.
  ["extern/rich-string-borrow", 'extern "env" fn shout(s: string) -> i32;\nfn main() -> i32 {\n  let s = "héllo!";\n  let n = shout(s);\n  if s != "héllo!" { return -1; }\n  n + s.len()\n}\n',
    "EXTERN-RICH", { host: (box) => ({ shout: (p) => { const { memory } = box.ex; const v = new DataView(memory.buffer); const len = v.getUint32(p + 12, true); return len; } }), want: 14 }],
  ["extern/rich-bytes-result-alloc", 'extern "env" fn fetch(b: Bytes) -> Bytes;\nfn main() -> i32 {\n  let got = fetch(Bytes.new());\n  let mut t = 0;\n  let mut i = 0;\n  while i < got.len() { t += got.get(i) as i32; i += 1; }\n  t\n}\n',
    "EXTERN-RICH", { host: (box) => ({ fetch: () => { const { rho_abi_alloc, memory } = box.ex; const p = rho_abi_alloc(3, 2); new Uint8Array(memory.buffer).set([9, 8, 7], new DataView(memory.buffer).getUint32(p + 20, true)); return p; } }), want: 24 }],
  ["extern/rich-string-result-alloc", 'extern "env" fn greet() -> string;\nfn main() -> i32 {\n  let s = greet() + "!";\n  if s != "rho!" { return -1; }\n  s.len()\n}\n',
    "EXTERN-RICH", { host: (box) => ({ greet: () => { const { rho_abi_alloc, memory } = box.ex; const p = rho_abi_alloc(3, 1); new Uint8Array(memory.buffer).set([114, 104, 111], p + 20); return p; } }), want: 4 }],
  // The failure law: a host that returns 0 for a rich result traps the call
  // with the kind-6 record naming the call site.
  ["extern/rich-zero-result-trap", 'extern "env" fn boom() -> Bytes;\nfn main() {\n  let b = boom();\n  println(b.len());\n}\n',
    "EXTERN-RICH-TRAP", { host: () => ({ boom: () => 0 }), kind: 6 }],
  // A rich extern used nowhere pulls in neither an import nor the helpers.
  ["extern/rich-dead-no-helpers", 'extern "env" fn ghost(s: string) -> Bytes;\nfn main() {\n  7;\n}\n',
    "EXTERN-RUN", { env: {}, expectImports: [], want: undefined }],

  // ---- rich boundary: strings and byte buffers cross as (ptr, len) ----
  // The probes drive the generated glue's exact protocol by hand through the
  // real pipeline: allocate with rho_abi_alloc, fill at ptr+20, pass (ptr,
  // len), copy the result out, release with rho_abi_free. Leak checks pin
  // the ownership law: a parameter buffer is the module's from the call on
  // (no host free, live back to 0), a result is the host's until freed
  // (live 1 before, 0 after; skipping the free leaves the leak in place).
  ["boundary/string-echo", 'pub fn echo(s: string) -> string { s }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: async ({ passText, ex, readText, expect, live }) => {
        const r = ex.echo(passText("héllo → 🎉"));
        expect(live(), 1, "the result is live before its free");
        const out = readText(r);
        expect(out.text, "héllo → 🎉", "echo round trip");
        out.free();
        expect(live(), 0, "param released by the module, result released by the host");
        return out.text;
      },
      want: "héllo → 🎉", endLive: 0 }],
  ["boundary/string-empty", 'pub fn echo(s: string) -> string { s }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ passText, ex, readText, expect }) => {
        const out = readText(ex.echo(passText("")));
        expect(out.text, "", "empty string round trip");
        out.free();
        return out.text;
      },
      want: "", endLive: 0 }],
  ["boundary/string-consumed-by-module", 'pub fn len(s: string) -> i32 { s.len() }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ passText, ex, expect, live }) => {
        const n = ex.len(passText("abc"));
        expect(n, 3, "s.len() byte count");
        expect(live(), 0, "the buffer is the module's from the call on: no host free, nothing leaked");
        return n;
      },
      want: 3, endLive: 0 }],
  ["boundary/string-result-host-owned", 'pub fn shout(s: string) -> string { s + "!" }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ passText, ex, expect, live }) => {
        // The result object is the host's until freed: live 1 before any
        // release, still 1 after a second call, 2 with both leaks held.
        ex.shout(passText("hey"));
        expect(live(), 1, "a freed-later result is live before its free");
        ex.shout(passText("hey"));
        expect(live(), 2, "a second unreleased result adds its own leak");
        return "held";
      },
      want: "held", endLive: 2 }],
  ["boundary/bytes-roundtrip", 'pub fn take(b: Bytes) -> i32 { b.len() }\npub fn make() -> Bytes { let b = Bytes.new(); b.push(1); b.push(2); b.push(255); b }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ pass, ex, copyBuffer, expect }) => {
        expect(ex.take(pass(new Uint8Array([1, 2, 3, 4, 250, 255]), 2)), 6, "Bytes param byte count");
        const out = copyBuffer(ex.make());
        expect([...out.bytes], [1, 2, 255], "Bytes result copied out before the release");
        out.free();
        return [...out.bytes];
      },
      want: [1, 2, 255], endLive: 0 }],
  ["boundary/arraybyte-param", 'pub fn count(a: Array[byte]) -> i32 { a.len() }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ pass, ex, expect }) => {
        const n = ex.count(pass(new Uint8Array([9, 8, 7]), 3));
        expect(n, 3, "Array[byte] param byte count");
        return n;
      },
      want: 3, endLive: 0 }],
  ["boundary/buffer-frees-cleanly", 'pub fn take(b: Bytes) -> i32 { b.len() }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ pass, ex, expect, live }) => {
        const n = ex.take(pass(new Uint8Array(1024 * 1024).fill(7), 2));
        expect(n, 1048576, "a 1 MiB parameter crosses");
        expect(live(), 0, "the module released the host buffer and its own copy");
        return n;
      },
      want: 1048576, endLive: 0 }],

  // `char` rides the boundary's scalar row: a wasm i32 carrying its Unicode
  // scalar value, read back by its own name in the rho_abi section — the
  // glue maps it to the code point number by default and to a
  // one-character string by configuration, but the wasm-level law is the
  // raw scalar both ways. An astral scalar value (U+1F600) crosses as the
  // same number the section spells.
  ["boundary/char-scalar-roundtrip",
    'pub fn code(c: char) -> i32 { c as i32 }\npub fn smile() -> char { \'😀\' }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, expect, live }) => {
        expect(ex.code(0x1f600), 0x1f600, "an astral char parameter rides the i32");
        expect(ex.code(0), 0, "U+0000 crosses");
        expect(ex.smile(), 0x1f600, "an astral char result comes back as its scalar value");
        expect(live(), 0, "scalars cross with nothing to release");
        return ex.code(0x1f600);
      },
      want: 0x1f600, endLive: 0 }],

  // Array[byte] parameters and results are byte-packed like every other
  // byte kind: element i lives at data + i, len/cap in ELEMENTS. A host
  // fills a parameter by writing its bytes contiguously behind the data
  // pointer (the allocator zeroed the region), and reads a result by
  // gathering the same contiguous region.
  ["boundary/arraybyte-elements",
    'pub fn invert(a: Array[byte]) -> Array[byte] {\n  let n = a.len();\n  let mut i = 0;\n  while i < n {\n    a.set(i, 255 - a.get(i));\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ pass, ex, gatherBuffer, expect, live }) => {
        const r = ex.invert(pass(new Uint8Array([0, 1, 250, 255, 127]), 3));
        expect([...gatherBuffer(r)], [255, 254, 5, 0, 128], "element slots cross and return transformed");
        expect(live(), 1, "the result object is the host's until freed");
        return [...gatherBuffer(r)];
      },
      want: [255, 254, 5, 0, 128], endLive: 1 }],

  // The zero-copy view protocol a glue implements for a buffer result: the
  // payload region is read where it lies (len at +12, the data pointer at
  // +20) and the object is released exactly once after — no copy, no leak.
  ["boundary/bytes-view-release",
    'pub fn ramp(n: i32) -> Bytes {\n  let b = Bytes.new();\n  let mut i = 0;\n  while i < n {\n    b.push(i as byte);\n    i += 1;\n  }\n  b\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, viewBuffer, expect, free, live }) => {
        const r = ex.ramp(6);
        const view = viewBuffer(r);
        expect([...view.bytes], [0, 1, 2, 3, 4, 5], "the region read where it lies");
        expect(live(), 1, "the view's object is live before its release");
        free(r);
        expect(live(), 0, "one release, exactly once");
        return [...view.bytes];
      },
      want: [0, 1, 2, 3, 4, 5], endLive: 0 }],

  // ---- the typed scalar arrays (collections by copy) ----
  // Array[i32]/[i64]/[f32]/[f64]/[bool]/[char] cross under the same
  // pointer/length contract, element i at data + width*i (4-byte word
  // slots for i32/f32/bool/char, 8-byte for i64/f64, all under the shared
  // scalar-array tag). The probes drive the raw protocol by hand —
  // rho_abi_alloc(len, kind), one typed set into the data region, gather
  // the result, one rho_abi_free — and pin the ownership law with the
  // leak counter: a parameter object is the module's from the call on (no
  // host free, live back to 0), a result object is the host's until freed.
  ["boundary/array-i32-elements",
    'pub fn sum(xs: Array[i32]) -> i32 {\n  let mut t = 0;\n  let mut i = 0;\n  while i < xs.len() {\n    t += xs.get(i);\n    i += 1;\n  }\n  t\n}\npub fn ramp(n: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, passTyped, gatherTyped, free, expect, live }) => {
        expect(ex.sum(passTyped(new Int32Array([1, 2, 3, -4]), 8, Int32Array)), 2, "word slots sum");
        expect(live(), 0, "the parameter object is the module's from the call on");
        const r = ex.ramp(5);
        expect(live(), 1, "the result object is the host's until freed");
        expect([...gatherTyped(r, Int32Array)], [0, 1, 2, 3, 4], "elements gather at the 4-byte stride");
        free(r);
        const r2 = ex.ramp(3);
        const out = [...gatherTyped(r2, Int32Array)];
        free(r2);
        expect(live(), 0, "one release per result object, exactly once each");
        return out;
      },
      want: [0, 1, 2], endLive: 0 }],

  ["boundary/array-i64-wide-slots",
    'pub fn total(xs: Array[i64]) -> i64 {\n  let mut t: i64 = 0;\n  let mut i = 0;\n  while i < xs.len() {\n    t += xs.get(i);\n    i += 1;\n  }\n  t\n}\npub fn make() -> Array[i64] {\n  let a: Array[i64] = Array.new();\n  a.push(1);\n  a.push(0 - 2);\n  a.push(4611686018427387904);\n  a\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, passTyped, gatherTyped, free, expect, live }) => {
        const big = 4611686018427387904n;
        // BigInts do not JSON-serialize (the `expect` helper stringify's both
        // sides), so the i64 comparisons stay element-wise.
        const total = ex.total(passTyped(new BigInt64Array([1n, 2n, big]), 9, BigInt64Array));
        if (total !== big + 3n) throw new Error(`8-byte slots: ${total}, want ${big + 3n}`);
        expect(live(), 0, "the wide parameter releases inside the call");
        const r = ex.make();
        // BigInts do not JSON-serialize, so the gather compares element-wise.
        const got = [...gatherTyped(r, BigInt64Array)];
        if (got.length !== 3 || got[0] !== 1n || got[1] !== -2n || got[2] !== big) {
          throw new Error(`wide elements: ${got.join(", ")}, want 1, -2, ${big}`);
        }
        free(r);
        expect(live(), 0, "the wide result frees with one rho_abi_free");
        return "i64 wide slots ok";
      },
      want: "i64 wide slots ok", endLive: 0 }],

  ["boundary/array-f32-f64-roundtrip",
    'pub fn scale(xs: Array[f32], k: f32) -> Array[f32] {\n  let a: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < xs.len() {\n    a.push(xs.get(i) * k);\n    i += 1;\n  }\n  a\n}\npub fn squares(xs: Array[f64]) -> Array[f64] {\n  let a: Array[f64] = Array.new();\n  let mut i = 0;\n  while i < xs.len() {\n    a.push(xs.get(i) * xs.get(i));\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, passTyped, gatherTyped, free, expect, live }) => {
        const r = ex.scale(passTyped(new Float32Array([1.0, 2.0, 4.0]), 10, Float32Array), 2.0);
        expect([...gatherTyped(r, Float32Array)], [2.0, 4.0, 8.0], "f32 elements cross at f32 precision");
        free(r);
        const s = ex.squares(passTyped(new Float64Array([1.5, 2.5]), 11, Float64Array));
        expect([...gatherTyped(s, Float64Array)], [2.25, 6.25], "f64 elements cross exactly");
        free(s);
        expect(live(), 0, "both float results freed");
        return "float arrays ok";
      },
      want: "float arrays ok", endLive: 0 }],

  ["boundary/array-bool-words",
    'pub fn count(xs: Array[bool]) -> i32 {\n  let mut t = 0;\n  let mut i = 0;\n  while i < xs.len() {\n    if xs.get(i) {\n      t += 1;\n    }\n    i += 1;\n  }\n  t\n}\npub fn toggle(xs: Array[bool]) -> Array[bool] {\n  let a: Array[bool] = Array.new();\n  let mut i = 0;\n  while i < xs.len() {\n    a.push(!xs.get(i));\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, passBools, gatherBools, free, expect, live }) => {
        expect(ex.count(passBools([true, false, true, true], 12)), 3, "bools read as 0/1 words");
        const r = ex.toggle(passBools([true, false], 12));
        expect(gatherBools(r), [false, true], "bool elements round trip");
        free(r);
        expect(live(), 0, "the bool parameter and result release");
        return "bool words ok";
      },
      want: "bool words ok", endLive: 0 }],

  ["boundary/array-char-codepoints",
    'pub fn codeOf(cs: Array[char]) -> i32 {\n  let mut t = 0;\n  let mut i = 0;\n  while i < cs.len() {\n    t += cs.get(i) as i32;\n    i += 1;\n  }\n  t\n}\npub fn astral() -> char { \'\\u{1F600}\' }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, passTyped, expect, live }) => {
        expect(ex.codeOf(passTyped(new Uint32Array([65, 0x1f600, 0x10ffff]), 13, Uint32Array)), 65 + 0x1f600 + 0x10ffff, "code points ride word slots");
        expect(ex.astral(), 0x1f600, "an astral char result");
        expect(live(), 0, "the char-array parameter releases inside the call");
        return "char arrays ok";
      },
      want: "char arrays ok", endLive: 0 }],

  ["boundary/array-empty",
    'pub fn count(xs: Array[i32]) -> i32 { xs.len() }\npub fn none() -> Array[i32] { Array.new() }\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, passTyped, gatherTyped, free, expect, live }) => {
        expect(ex.count(passTyped(new Int32Array([]), 8, Int32Array)), 0, "an empty parameter crosses");
        expect(live(), 0, "the empty parameter releases");
        const r = ex.none();
        expect(gatherTyped(r, Int32Array).length, 0, "an empty result gathers empty");
        free(r);
        expect(live(), 0, "the empty result releases");
        return 0;
      },
      want: 0, endLive: 0 }],

  ["boundary/array-big-pagebound",
    'pub fn sum(xs: Array[i32]) -> i32 {\n  let mut t = 0;\n  let mut i = 0;\n  while i < xs.len() {\n    t += xs.get(i);\n    i += 1;\n  }\n  t\n}\npub fn ramp(n: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, passTyped, gatherTyped, free, expect, live }) => {
        // 2M elements: the parameter ALLOC grows linear memory mid-call,
        // the module's answer must survive the growth, and the result's
        // 8 MiB gather reads a region past the ORIGINAL page count.
        const big = new Int32Array(2_000_000);
        big[1_999_999] = 7;
        expect(ex.sum(passTyped(big, 8, Int32Array)), 7, "a 2M-element parameter crosses the growth");
        expect(live(), 0, "the big parameter releases inside the call");
        const r = ex.ramp(2_000_000);
        const out = gatherTyped(r, Int32Array);
        expect(out.length, 2_000_000, "the 8 MiB result gathers whole");
        expect(out[1_999_999], 1_999_999, "the last element is exact");
        free(r);
        expect(live(), 0, "the big result releases with one free");
        return out.length;
      },
      want: 2_000_000, endLive: 0 }],

  // ---- typed scalar-array views (the glue's [web.views] law, raw) ----
  // The view cells for the kinds that have a JS typed array: the exact
  // class over the payload region — len at +12, the data pointer at +20,
  // whose buffers come off rho_raw_alloc 8-byte aligned, so the wide
  // i64/f64 classes view as legal as the word-width ones. Array[bool]
  // has no view: JS has no boolean typed array, and a plain boolean[]
  // cannot alias module memory — the copy row stays its only mapping.
  // Three probes pin the glue's law at the raw layer: the module reads
  // the view's writes and the object is host-owned until one
  // rho_abi_free; a growth detaches every held view while the object
  // pointer survives it; and the same function read copy-vs-view
  // answers identically over different backing.
  ["boundary/typed-view-release",
    'pub fn sum(xs: Array[i32]) -> i32 {\n  let mut t = 0;\n  let mut i = 0;\n  while i < xs.len() {\n    t += xs.get(i);\n    i += 1;\n  }\n  t\n}\npub fn ramp(n: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, viewTyped, expect, free, live }) => {
        // A parameter viewed where it lies: writes through the view are
        // exactly what the module reads mid-call.
        const p = ex.rho_abi_alloc(3, 8);
        const pv = viewTyped(p, Int32Array);
        pv[0] = 10; pv[1] = 20; pv[2] = 5;
        expect(ex.sum(p), 35, "the module read the view's writes");
        expect(live(), 0, "the parameter object was the module's from the call on");
        // A result viewed where it lies: the exact class over the payload
        // region, host-owned until its one release.
        const r = ex.ramp(6);
        const rv = viewTyped(r, Int32Array);
        expect([...rv], [0, 1, 2, 3, 4, 5], "the region read where it lies");
        expect(rv.buffer === ex.memory.buffer, true, "the view aliases module memory — a copy never could");
        expect(live(), 1, "the view's object is live before its release");
        const out = [...rv];
        free(r);
        expect(live(), 0, "one release, exactly once");
        return out;
      },
      want: [0, 1, 2, 3, 4, 5], endLive: 0 }],

  ["boundary/typed-view-growth",
    'pub fn ramp(n: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, viewTyped, expect, free, live }) => {
        const held = ex.ramp(4);
        const hv = viewTyped(held, Int32Array);
        expect([...hv], [0, 1, 2, 3], "the held view before any growth");
        // A growth-causing allocation: a 1.2 MB Bytes payload grows linear
        // memory mid-alloc. The growth detaches every ArrayBuffer the old
        // memory backed — the held typed view reads byteLength 0, the
        // same growth-detach law the byte views live by.
        const big = ex.rho_abi_alloc(1200000, 2);
        expect(hv.byteLength, 0, "the growth detached the held view");
        // The object pointer survives the growth: one free each,
        // exactly once.
        free(held);
        free(big);
        // A fresh view rides the memory current now — never detached.
        const fresh = ex.ramp(3);
        expect([...viewTyped(fresh, Int32Array)], [0, 1, 2], "a fresh view over the grown memory");
        free(fresh);
        expect(live(), 0, "every object released exactly once across the growth");
        return 0;
      },
      want: 0, endLive: 0 }],

  ["boundary/typed-view-vs-copy",
    'pub fn twain(first: i64, second: i64) -> Array[i64] {\n  let out: Array[i64] = Array.new();\n  out.push(first);\n  out.push(second);\n  out\n}\nfn main() -> i32 { 0 }\n',
    "BOUNDARY",
    { run: ({ ex, viewTyped, gatherTyped, free, expect, live }) => {
        // The same function read both ways: the copy gather is a fresh
        // JS-owned buffer, the view is the module's own memory — identical
        // values, different backing, the same one-free ownership law over
        // both reads.
        const big = 4611686018427387904n;
        const r1 = ex.twain(5n, big);
        const copied = gatherTyped(r1, BigInt64Array);
        expect(copied.buffer === ex.memory.buffer, false, "the copy does not alias module memory");
        const r2 = ex.twain(5n, big);
        const viewed = viewTyped(r2, BigInt64Array);
        expect(viewed.buffer === ex.memory.buffer, true, "the view is the module's memory");
        // BigInts do not JSON-serialize (the `expect` helper stringify's
        // both sides), so the value comparison stays element-wise.
        if (viewed.length !== 2 || viewed[0] !== 5n || viewed[1] !== big || copied[0] !== viewed[0] || copied[1] !== viewed[1]) {
          throw new Error(`copy-vs-view: copied ${copied.join(", ")}, viewed ${viewed.join(", ")}`);
        }
        free(r1);
        free(r2);
        expect(live(), 0, "both result objects released exactly once");
        return "typed view vs copy ok";
      },
      want: "typed view vs copy ok", endLive: 0 }],

  // ---- user-function inlining ----
  // The INLINE sentinel compiles TWO sources (a helper-call variant and a
  // hand-written twin), runs both, and asserts: identical main() results,
  // zero leaks on both sides, and the function-count law — `helper` is below
  // the body budget, so the with-helper module carries exactly the twin's
  // bodies (the mapped call left no standalone function behind). Set
  // wantRet.expectHelperBody for the negative probe: an over-budget helper
  // must stay a real call, so the with-helper module carries exactly ONE more
  // body than the twin. A red here means the inliner either dropped the
  // arithmetic (checksum mismatch), leaked across the inlined boundary, or
  // wrongly kept/dropped the helper body.
  //
  // A small helper called in a loop: the mapped body joins the loop body and
  // the helper leaves the module entirely.
  ["inline/arithmetic-checksum-loop",
    'fn mix(a: i32, b: i32) -> i32 {\n  let t = a * 31 + b;\n  let u = t & 0x7FFF;\n  return u + 12345;\n}\nfn main() -> i32 {\n  let mut total = 7;\n  for i in 0..20 {\n    total = mix(total + i, i + 3);\n  }\n  return total & 0xFFFF;\n}\n',
    "INLINE",
    { helper: "mix",
      withoutHelper:
        'fn main() -> i32 {\n  let mut total = 7;\n  for i in 0..20 {\n    let t = (total + i) * 31 + (i + 3);\n    let u = t & 0x7FFF;\n    total = u + 12345;\n  }\n  return total & 0xFFFF;\n}\n' }],
  // Early returns: the callee's dispatch ifs wrap in one region and its
  // returns become block exits carrying the call's value; every branch of the
  // checksum (negative, mid, over, boundary) takes a different path.
  ["inline/early-return-checksum",
    'fn clamp(x: i32) -> i32 {\n  if x < 0 {\n    return 0;\n  }\n  if x > 100 {\n    return 100;\n  }\n  x\n}\nfn main() -> i32 {\n  let mut s = 0;\n  s += clamp(0 - 5);\n  s += clamp(42);\n  s += clamp(1000);\n  s += clamp(100);\n  s += clamp(0);\n  return s;\n}\n',
    "INLINE",
    { helper: "clamp",
      withoutHelper:
        'fn clamp2(x: i32) -> i32 {\n  if x < 0 {\n    return 0;\n  }\n  if x > 100 {\n    return 100;\n  }\n  x\n}\nfn main() -> i32 {\n  let mut s = 0;\n  s += clamp2(0 - 5) * 3;\n  s += clamp2(42) * 3;\n  s += clamp2(1000) * 3;\n  s += clamp2(100) * 3;\n  s += clamp2(0) * 3;\n  return s / 3;\n}\n' }],
  // A closure-creating callee inlined into a loop: the closure object
  // allocates (and dies) once per iteration through the inlined region, and
  // its hoisted body is reached through the funcref table exactly as before.
  // Standard probe format — the runner's leak check does the verifying.
  ["inline/closure-callee-in-loop",
    'fn scale(base: i32, times: i32) -> i32 {\n  let f = fn(x: i32) -> i32 {\n    return x * base;\n  };\n  return f(times);\n}\nfn main() -> i32 {\n  let mut s = 0;\n  for i in 0..4 {\n    s += scale(i + 1, 10);\n  }\n  return s;\n}\n',
    "", 100],
  // Negative: a callee above the body budget keeps its call sites.
  ["inline/over-budget-stays-call",
    'fn bigmix(a: i32, b: i32) -> i32 {\n  let t = a * 31 + b;\n  let u = t ^ (t >> 4);\n  let v = u + 12345;\n  let w = v - (v / 97) * 97;\n  let z = w & 0x7FFF;\n  let q = z | (t << 3);\n  let r = q - (q / 251) * 251;\n  let s2 = r & 0xFFFF;\n  let p = s2 + (t / 7);\n  let m = p ^ (p >> 9);\n  let n = m + 424242;\n  return n;\n}\nfn main() -> i32 {\n  let mut total = 7;\n  for i in 0..6 {\n    total = bigmix(total + i, i + 3);\n  }\n  return total & 0xFFFF;\n}\n',
    "INLINE",
    { helper: "bigmix", expectHelperBody: true,
      withoutHelper:
        'fn main() -> i32 {\n  let mut total = 7;\n  for i in 0..6 {\n    let t = (total + i) * 31 + (i + 3);\n    let u = t ^ (t >> 4);\n    let v = u + 12345;\n    let w = v - (v / 97) * 97;\n    let z = w & 0x7FFF;\n    let q = z | (t << 3);\n    let r = q - (q / 251) * 251;\n    let s2 = r & 0xFFFF;\n    let p = s2 + (t / 7);\n    let m = p ^ (p >> 9);\n    let n = m + 424242;\n    total = n;\n  }\n  return total & 0xFFFF;\n}\n' }],

  // ---- collection literals, Type.new() sugar, deferred init ----
  // The lowering law: a literal lowers to exactly the `*_new` + insert
  // sequence the builtin calls spell, so the two spellings must behave
  // identically — the map one near-byte-identically (CODE-EQ; the residual
  // diff is the spans the staged records carry, never the insert logic).
  ["lit/map-literal-eq-builtin",
    'fn main() -> i32 {\n  let m: Map[string, i32] = {"a": 1, "b": 2};\n  return m.len();\n}\n',
    "CODE-EQ",
    { twin: 'fn main() -> i32 {\n  let m: Map[string, i32] = Map.new();\n  m.set("a", 1);\n  m.set("b", 2);\n  return m.len();\n}\n',
      maxDiffBytes: 120 }],
  ["lit/array-literal-push-law",
    'fn main() -> i32 {\n  let a: Array[i32] = [3, 1, 2];\n  let mut lo = a[0];\n  if a[1] < lo { lo = a[1]; }\n  if a[2] < lo { lo = a[2]; }\n  return a.len() * 10 + lo;\n}\n',
    "", 31],
  ["lit/nested-and-inferred",
    'fn main() -> i32 {\n  let grid: Array[Array[i32]] = [[1, 2], [3, 4]];\n  let pairs = {"one": 1, "two": 2};\n  let tags = {"x", "y"};\n  return grid[1][1] * 100 + pairs.len() * 10 + tags.len();\n}\n',
    "", 422],
  ["lit/empty-map-and-one-elem-set",
    'fn main() -> i32 {\n  let m: Map[string, i32] = {};\n  let s: Set[i32] = {7,};\n  return m.len() * 10 + s.len();\n}\n',
    "", 1],
  ["lit/set-dedup-and-mutation",
    'fn main() -> i32 {\n  let s: Set[string] = {"a", "bb", "a"};\n  s.add("ccc");\n  s.remove("a");\n  let mut n = 0;\n  for e in s {\n    n += e.len();\n  }\n  return n;\n}\n',
    "", 5],
  // Statement-leading `{` keeps the block: a scoped binding with a tail,
  // exactly the reading the grammar had before the literals existed.
  ["lit/statement-brace-stays-block",
    'fn main() -> i32 {\n  let outer = 5;\n  {\n    let outer = 1;\n    outer\n  }\n  return outer + 1;\n}\n',
    "", 6],
  ["lit/map-loop-leak-clean",
    'fn main() -> i32 {\n  let mut n = 0;\n  while n < 300 {\n    let m: Map[i32, Array[i32]] = {1: [1, 2], 2: [3]};\n    n += m.len();\n  }\n  return n;\n}\n',
    "", 300],
  // ---- function overloads ----
  // Two candidates, two call sites: each call lands on the member whose exact
  // parameter types match (the i32 member and the string member return
  // unmistakably different values), and the whole run stays leak-free.
  ["ovl/two-members-dispatch",
    'fn f(a: i32) -> i32 { a + 100 }\nfn f(a: string) -> i32 { str_len(a) as i32 + 200 }\nfn main() -> i32 {\n  let mut n = 0;\n  while n < 50 {\n    n += 1;\n  }\n  return f(1) + f("zz") + n;\n}\n',
    "", 353],
  // Arity decides first: three members over one name, all three called.
  ["ovl/arity-dispatch",
    'fn g(a: i32) -> i32 { 1 }\nfn g(a: i32, b: i32) -> i32 { 2 }\nfn g(a: i32, b: i32, c: i32) -> i32 { 3 }\nfn main() -> i32 {\n  return g(0) * 100 + g(0, 0) * 10 + g(0, 0, 0);\n}\n',
    "", 123],
  // A type-less literal re-infers per candidate: [4, 5] can only ride the
  // Array[i32] member, so the string member is not a match and the call
  // dispatches there.
  ["ovl/literal-per-candidate",
    'fn h(a: Array[i32]) -> i32 { 10 }\nfn h(a: string) -> i32 { 20 }\nfn main() -> i32 {\n  return h([4, 5]) + h("x");\n}\n',
    "", 30],
  // The winner's element type drives the literal: [3000000000, 1] spells
  // outside the i32 exact range, and only the Array[i64] member can take it,
  // so the pushed values are the unwrapped i64 spellings (a broken adaptation
  // would wrap the first element and change the sum).
  ["ovl/literal-adapts-element-type",
    'fn w(a: Array[i64]) -> i64 {\n  let mut s: i64 = 0;\n  for v in a { s += v; }\n  return s;\n}\nfn w(a: string) -> i64 { 0 }\nfn main() -> i64 {\n  return w([3000000000, 1]);\n}\n',
    "", 3000000001n],
  // A deferred-init binding as an overload argument: the annotation decides
  // the member before the first assignment exists.
  ["ovl/deferred-init-arg",
    'fn pick(a: i32) -> i32 { a + 1 }\nfn pick(a: i64) -> i32 { a as i32 + 2 }\nfn main() -> i32 {\n  let x: i64;\n  x = 10;\n  return pick(x);\n}\n',
    "", 12],
  // Bare None rides the Option member, not the string member.
  ["ovl/none-per-candidate",
    'fn k(o: Option[i64]) -> i32 { 1 }\nfn k(s: string) -> i32 { 2 }\nfn main() -> i32 {\n  return k(None) + k("a");\n}\n',
    "", 3],
  // Heap-typed members in a churn loop: the set's string and array members
  // take part in 3000 builds+calls and the program still ends with zero live
  // objects (resolution is a checker feature; the RC paths see one callee).
  ["ovl/heap-members-churn-clean",
    'fn pack(v: string) -> Array[string] {\n  let a: Array[string] = [v];\n  return a;\n}\nfn pack(v: i32) -> Array[string] {\n  let a: Array[string] = ["n", "${v}"];\n  return a;\n}\nfn main() -> i32 {\n  let mut n = 0;\n  while n < 3000 {\n    let s = pack("x");\n    let t = pack(n);\n    n += s.len() + t.len();\n  }\n  return n;\n}\n',
    "", 3000],
  ["sugar/map-new-inferred",
    'fn main() -> i32 {\n  let m: Map[string, i32] = Map.new();\n  m.set("k", 41);\n  match m.get("k") {\n    Some(v) => { return v; }\n    None => { return 0; }\n  }\n}\n',
    "", 41],
  ["sugar/all-four-zero-arg",
    'fn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  let m: Map[string, i32] = Map.new();\n  let s: Set[string] = Set.new();\n  let b: Bytes = Bytes.new();\n  a.push(2);\n  m.set("m", 3);\n  s.add("s");\n  b.push(4);\n  return a.len() + m.len() + s.len() + b.len();\n}\n',
    "", 4],
  ["bytes/new-cap-reserves",
    'fn main() -> i32 {\n  let b: Bytes = Bytes.new(4096);\n  let mut i = 0;\n  while i < 4096 {\n    b.push(65);\n    i += 1;\n  }\n  return b.len() - 4096;\n}\n',
    "", 0],
  // The collection constructor family completed: Array.new(n) is the
  // Bytes.new(n) law at the array's own 4-slot starter. The reserve probe
  // pins the value law and the leak law over a hinted head (the array stays
  // EMPTY — the reservation shows only in memory, which the page-claim probe
  // below makes observable); the PAGES twin is the plain form's growth chain
  // vs one reservation. A red here means the hint stopped being honored by
  // the push path or the hinted head leaks.
  ["array/new-cap-reserves",
    'fn main() -> i32 {\n  let a: Array[i32] = Array.new(4096);\n  let mut i = 0;\n  while i < 4096 {\n    a.push(65);\n    i += 1;\n  }\n  return a.len() - 4096;\n}\n',
    "", 0],
  ["array/new-cap-page-claim",
    'fn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < 200000 {\n    a.push(i);\n    i += 1;\n  }\n  return a.len();\n}\n',
    "PAGES",
    { preallocated: 'fn main() -> i32 {\n  let a: Array[i32] = Array.new(200000);\n  let mut i = 0;\n  while i < 200000 {\n    a.push(i);\n    i += 1;\n  }\n  return a.len();\n}\n',
      minPageDelta: 8 }],
  // The capacity HINT's value law: a plain map and a hinted map fed the same
  // 300 entries answer the same fold (sum of key lengths plus values through
  // the keys — order-independent, so the deliberately-unspecified slot order
  // cannot mask a value difference) and the same length. A red here means the
  // hint changed what the table contains, not just when it grows.
  ["map/new-cap-hint-identity",
    'fn fold(hint: bool) -> i32 {\n  let m: Map[string, i32] = if hint { Map.new(256) } else { Map.new() };\n  let mut i = 0;\n  while i < 300 {\n    m.set("k${i}", i * 3);\n    i += 1;\n  }\n  let mut s = 0;\n  for k in m.keys() {\n    match m.get(k) {\n      Some(v) => { s += k.len() + v; }\n      None => { s += 1000000; }\n    }\n  }\n  return s;\n}\nfn main() -> i32 {\n  let p = fold(false);\n  let h = fold(true);\n  if p != h { return 1; }\n  return p;\n}\n',
    "", 135640],
  // The std migration's byte law: the `Type.new()` sugar and the bare
  // `*_new()` spellings it names compile to EXACTLY the same module — same
  // length, not one differing byte (both spellings are 11/9/9/10 chars, so
  // even the embedded source offsets stay put; maxDiffBytes 0 pins that).
  // A red here means the sugar stopped being a pure rename in the lowerer,
  // which would break every byte-identical pin the std migration made.
  ["sugar/rename-byte-identical",
    'fn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  let m: Map[string, i32] = Map.new();\n  let s: Set[string] = Set.new();\n  let b: Bytes = Bytes.new();\n  a.push(2);\n  m.set("m", 3);\n  s.add("s");\n  b.push(4);\n  return a.len() + m.len() + s.len() + b.len();\n}\n',
    "CODE-EQ",
    { twin: 'fn main() -> i32 {\n  let a: Array[i32] = array_new();\n  let m: Map[string, i32] = map_new();\n  let s: Set[string] = set_new();\n  let b: Bytes = bytes_new();\n  a.push(2);\n  m.set("m", 3);\n  s.add("s");\n  b.push(4);\n  return a.len() + m.len() + s.len() + b.len();\n}\n',
      maxDiffBytes: 0 }],
  // The deprecation lint (W0202): the bare constructor spellings still
  // compile and run — the answer is ONE warning naming the Type.new()
  // spelling the style guide prefers, never an error. A red here means the
  // lint started failing compiles, went silent, or its message drifted.
  ["lint/deprecated-bare-warns",
    'fn main() -> i32 {\n  let a: Array[i32] = array_new();\n  a.push(6);\n  return a.len() + a[0];\n}\n',
    "WARN-RUN",
    { code: "W0202", message: "'array_new' is deprecated — write 'Array.new()'", want: 7 }],
  // The set-literal twin of lit/map-literal-eq-builtin, on the shape the
  // showcase migration used (a fixed add-chain becoming one literal): same
  // length, insert call sequence identical, residual bytes are the staging
  // glue the literal front-end shares with the map literal.
  ["sugar/set-literal-eq-add-chain",
    'fn main() -> i32 {\n  let seen: Set[string] = { "wasm", "rho", "wasm" };\n  return seen.len();\n}\n',
    "CODE-EQ",
    { twin: 'fn main() -> i32 {\n  let seen: Set[string] = Set.new();\n  seen.add("wasm");\n  seen.add("rho");\n  seen.add("wasm");\n  return seen.len();\n}\n',
      maxDiffBytes: 120 }],
  // Method sugar on a GENERIC call's result whose argument is a light
  // closure: the receiver's instantiated element type enters the same sugar
  // resolution as any other call result (the closure replays cleanly and its
  // capture record survives the sugar's second receiver check). A red here
  // means the sugar stopped resolving over generic results — the site falls
  // back to the E0206 "call it qualified" hint.
  ["sugar/generic-result-closure", "STDDEP " + `import "std/iter";
import "std/text";

fn main() -> i32 {
  let xs: Array[string] = ["a", "b"];
  let line = iter::map(xs, fn(s) => "\${s}!").join(" ");
  if line != "a! b!" { return 1; }
  return line.len() - 5;
}
`, "", 0],
  // Method sugar on a generic call's result whose closure argument carries
  // only a style warning (W0201 on the closure's parameter): the replay
  // gate reads the closure's check by its ERROR delta, so a body whose only
  // mark is a style lint still sugars — this exact shape was refused with
  // the E0206 "call it qualified" hint before the gate stopped counting
  // warnings, while the spelled-qualified twin compiled. A red here means a
  // warning started refusing the sugar again.
  ["sugar/generic-result-warning-closure", "STDDEP " + `import "std/iter";

fn main() -> i32 {
  let xs: Array[i32] = [1, 2, 3];
  let total = iter::map(xs, fn(snake_x) => snake_x * 2).sum();
  if total != 12 { return 1; }
  return total - 12;
}
`, "", 0],
  // The capacity claim made observable: preallocating 200k appends costs
  // materially fewer memory pages than growing from the 8-byte starter
  // (doubling reallocates ~15 times and briefly holds old + new buffers;
  // the preallocated form touches one buffer). A red here means the
  // reservation stopped being honored by the growth path.
  ["bytes/new-cap-page-claim",
    'fn main() -> i32 {\n  let b: Bytes = Bytes.new();\n  let mut i = 0;\n  while i < 200000 {\n    b.push(65);\n    i += 1;\n  }\n  return b.len();\n}\n',
    "PAGES",
    { preallocated: 'fn main() -> i32 {\n  let b: Bytes = Bytes.new(200000);\n  let mut i = 0;\n  while i < 200000 {\n    b.push(65);\n    i += 1;\n  }\n  return b.len();\n}\n',
      minPageDelta: 4 }],
  // The deflateStoreRaw page claim: std's stored-block writer knows its
  // exact output size before the loop (5 header bytes per 65535-byte chunk,
  // one more for the final partial chunk) and reserves it with Bytes.new.
  // Both programs below run std/inflate's own copy shape over an 8 MiB
  // input; the growing-from-empty twin briefly holds old + new buffers
  // through the doubling chain (~473 pages of high-water at this scale),
  // the reserved one touches one buffer. A red here means the writer went
  // back to growing from the starter (or the reservation stopped being
  // honored), and the avoidable realloc copies came back.
  ["bytes/deflate-storeraw-page-claim",
    'fn main() -> i32 {\n  let n = 8388608;\n  let data: Bytes = Bytes.new(n);\n  let mut i = 0;\n  while i < n {\n    data.push(i & 255);\n    i += 1;\n  }\n  let out: Bytes = Bytes.new();\n  let mut off = 0;\n  while off < n {\n    let room = n - off;\n    let chunk = if room > 65535 { 65535 } else { room };\n    let bfinal = if off + chunk >= n { 1 } else { 0 };\n    out.push(bfinal);\n    out.push(chunk & 0xFF);\n    out.push(chunk >> 8 & 0xFF);\n    let nl = chunk ^ 0xFFFF;\n    out.push(nl & 0xFF);\n    out.push(nl >> 8 & 0xFF);\n    let mut i = 0;\n    while i < chunk {\n      out.push(data[off + i]);\n      i += 1;\n    }\n    off += chunk;\n  }\n  return out.len();\n}\n',
    "PAGES",
    { preallocated: 'fn main() -> i32 {\n  let n = 8388608;\n  let data: Bytes = Bytes.new(n);\n  let mut i = 0;\n  while i < n {\n    data.push(i & 255);\n    i += 1;\n  }\n  let out: Bytes = Bytes.new(n + 5 * ((n + 65534) / 65535 + 1));\n  let mut off = 0;\n  while off < n {\n    let room = n - off;\n    let chunk = if room > 65535 { 65535 } else { room };\n    let bfinal = if off + chunk >= n { 1 } else { 0 };\n    out.push(bfinal);\n    out.push(chunk & 0xFF);\n    out.push(chunk >> 8 & 0xFF);\n    let nl = chunk ^ 0xFFFF;\n    out.push(nl & 0xFF);\n    out.push(nl >> 8 & 0xFF);\n    let mut i = 0;\n    while i < chunk {\n      out.push(data[off + i]);\n      i += 1;\n    }\n    off += chunk;\n  }\n  return out.len();\n}\n',
      minPageDelta: 300 }],
  // The re-entry reuse claim: a host may call main() again after it returned,
  // and the second run must reuse the first run's retired blocks — same
  // result, leak-free after each call, and NOT ONE PAGE more memory after the
  // second call (the free-list law: churn recycles instead of bumping). A red
  // here means cross-run reuse corrupted the heap or stopped recycling.
  ["mem/reentry-reuse",
    'fn churn(n: i32) -> i32 {\n  let mut m: Map[i32, i32] = Map.new();\n  let mut a: Array[i32] = Array.new();\n  let mut base = "reentry-churn";\n  let mut i = 0;\n  while i < n {\n    m.set(i & 255, i);\n    a.push(i);\n    let t = base + "x";\n    i += 1;\n  }\n  let mut sum = 0;\n  let mut j = 0;\n  while j < n {\n    sum += a.get(j);\n    j += 1;\n  }\n  sum + m.len() + a.len()\n}\nfn main() -> i32 {\n  churn(20000) + churn(20000)\n}\n',
    "TWICE",
    { }],
  // The string capacity word's law: an all-scalar interpolation's
  // capacity word must equal its length exactly — the ASCII flag rides bit 31
  // alone, so the drop walk's size recovery (align8(20 + cap)) classifies the
  // block into its birth class. A stray low bit (the bug this pins read cap =
  // len + 1 for even totals) states one class above the block's true capacity
  // under the fine classes, and the free list then hands the undersized block
  // to a bigger request: the reuse zero range spills into the next block,
  // whose recycled header or free-list link is clobbered — a leak on run 1
  // and a wild pointer on re-entry. The law walk below reads the free-list
  // head table (see ir.ts) and asserts no listed block's class size reaches
  // into a later listed block.
  ["mem/string-cap-word-law",
    'fn frame(n: i32) -> string {\n  "[" + "${n}" + "]"\n}\nfn churn(n: i32) -> i32 {\n  let mut s = "churn";\n  let mut a: Array[string] = Array.new();\n  let mut i = 0;\n  while i < n {\n    s += "${i}";\n    s += "-";\n    a.push("${i}${i}");\n    let mut c = "x";\n    let cs = s.chars();\n    c += "${cs[0]}";\n    i += 1;\n  }\n  let mut t = 0;\n  let mut j = 0;\n  while j < a.len() {\n    t += a.get(j).len();\n    j += 1;\n  }\n  t + s.len() + frame(n).len()\n}\nfn main() -> i32 {\n  let line = "${1}${3}${0}${0}";\n  let sum = churn(2000);\n  line.len() * 1000000 + sum\n}\n',
    "TWICE-LAW",
    { }],
  // The grow-to-class cap law: an owned string grown
  // past 64 KiB by one-byte `+=` appends must stay within its page cap. The law: above the fine band the
  // realloc capacity fills the allocator class the request lands in
  // (classSize(idx) - 20, cap word >= length, ASCII bit 31 untouched) instead
  // of doubling into a class twice the need. The final block is the
  // 131072-byte class filled exactly (cap 131052); the old law's final block
  // rode the 262144 class. Peak pages: 13 before, 7 after (the cap the check
  // enforces). The string-cap-word-law TWICE-LAW probe above walks the same
  // law white-box on every listed block; this one pins the WASTE itself.
  ["mem/str-grow-to-class-64k",
    'fn main() -> i32 {\n  let mut s = "a";\n  let mut i = 0;\n  while i < 65537 {\n    s += "b";\n    i += 1;\n  }\n  (s.len() - 65538) + (s.len() - s.len())\n}\n',
    "PAGECAP",
    { ret: 0, maxPages: 7 }],
  // The packed enum variant tag's law: the variant rides the type-tag
  // word's high half, an Option[i32] wrapper is a 16-byte object, and every
  // tag reader (match discrimination, isSome/isNone, the disposal walk's
  // masked dispatch, map_get's hand-built Options) must agree. The program
  // below interleaves every construction shape — scalar wrappers, heap
  // payloads, Option values in a map, ?-operator plumbing — and re-enters
  // main so the shrunken 16-byte blocks recycle across variant boundaries.
  // A red here means a tag word was written or read unpacked somewhere: a
  // wrong arm, a missed child drop (a leak or a wild pointer), or a re-entry
  // that stopped recycling.
  ["mem/enum-tag-pack",
    'fn parse(n: i32) -> Result[i32, string] {\n  if n < 0 {\n    return Result::Err("negative");\n  }\n  Result::Ok(n * 2)\n}\nfn none() -> Option[string] {\n  Option::None\n}\nfn churn(n: i32) -> i32 {\n  let mut m: Map[i32, Option[string]] = Map.new();\n  let mut acc = 0;\n  let mut i = 0;\n  while i < n {\n    let r = parse(i & 63);\n    acc += match r {\n      Ok(v) => v,\n      Err(msg) => str_len(msg),\n    };\n    if (i & 3) == 0 {\n      m.set(i & 255, Some("${i}"));\n    } else {\n      m.set(i & 255, none());\n    }\n    let slot = m.get(i & 255);\n    acc += match slot {\n      Some(inner) => match inner {\n        Some(s) => str_len(s),\n        None => 1,\n      },\n      None => 3,\n    };\n    let cell = Some(i);\n    acc += if cell.isSome() { 1 } else { 2 };\n    i += 1;\n  }\n  let mut k = 0;\n  while k < 256 {\n    let slot = m.get(k);\n    acc += match slot {\n      Some(inner) => match inner {\n        Some(s) => str_len(s),\n        None => 1,\n      },\n      None => 3,\n    };\n    k += 1;\n  }\n  acc + m.len()\n}\nfn main() -> i32 {\n  churn(8000) + churn(8000)\n}\n',
    "TWICE",
    { }],
  // The packed tag's WEAK-RETIRE law (packaudit): a weak handle over a
  // payload-carrying enum retires through rho_weak_drop, whose size-class
  // recovery must mask the variant out of the +8 word before matching (an
  // unpacked tag matches NO enum branch, states objSize 0 and abandons the
  // block — a leak per retire; a wrong mask misclassifies the block and the
  // free list then hands an undersized one to a bigger alloc). The program
  // alternates the upgrade law's two answers at n=4000 scale: values held
  // alive upgrade to Some and read the wide slot back, values whose strong
  // died inside weak_new answer None and retire every churn iteration, and
  // TWICE re-entry recycles the retired 16/24-byte classes across runs.
  ["mem/enum-tag-weak-retire",
    'enum Frame { Empty, Node(string, i32), Big(i64) }\nfn pick(i: i32) -> Frame {\n  if (i & 3) == 0 { Frame::Big(9000000000i64 + i as i64) }\n  else if (i & 3) == 1 { Frame::Node("node", i) }\n  else { Frame::Empty }\n}\nfn churn(n: i32) -> i32 {\n  let mut acc = 0;\n  let mut i = 0;\n  while i < n {\n    if (i & 1) == 0 {\n      let f = pick(i);\n      let w = weak_new(f);\n      acc += match weak_upgrade(w) {\n        Some(frame) => match frame {\n          Frame::Empty => 1,\n          Frame::Node(s, v) => str_len(s) + v,\n          Frame::Big(v) => if v > 8000000000i64 { 7 } else { 70 },\n        },\n        None => 900,\n      };\n    } else {\n      let w = weak_new(pick(i));\n      acc += match weak_upgrade(w) {\n        Some(_) => 9000,\n        None => 2,\n      };\n    }\n    i += 1;\n  }\n  acc\n}\nfn main() -> i32 { churn(4000) + churn(4000) }\n',
    "TWICE",
    { }],
  // Deferred initialization: reads before the initializing assignment are
  // compile errors on every path shape (DIAG probes pin the pointed
  // message); the sound paths compile, run and leak nothing.
  ["defer/use-before-assign",
    'fn main() -> i32 {\n  let x: i32;\n  return x;\n}\n',
    "DIAG",
    { message: "not assigned yet" }],
  ["defer/if-join-unassigned",
    'fn main() -> i32 {\n  let x: i32;\n  if 1 < 2 {\n    x = 1;\n  }\n  return x;\n}\n',
    "DIAG",
    { message: "not assigned yet" }],
  ["defer/while-body-never-counts",
    'fn main() -> i32 {\n  let x: i32;\n  while 1 < 2 {\n    x = 1;\n  }\n  return x;\n}\n',
    "DIAG",
    { message: "not assigned yet" }],
  ["defer/double-init-immutable",
    'fn main() -> i32 {\n  let x: i32;\n  x = 1;\n  x = 2;\n  return x;\n}\n',
    "DIAG",
    { message: "immutable variable 'x'" }],
  ["defer/compound-is-a-read",
    'fn main() -> i32 {\n  let x: i32;\n  x += 1;\n  return x;\n}\n',
    "DIAG",
    { message: "not assigned yet" }],
  ["defer/branch-both-assigned-runs",
    'fn main() -> i32 {\n  let x: i32;\n  if 1 < 2 {\n    x = 10;\n  } else {\n    x = 20;\n  }\n  return x;\n}\n',
    "", 10],
  ["defer/early-return-path-runs",
    'fn main() -> i32 {\n  let x: i32;\n  if 2 > 1 {\n    return 9;\n  }\n  x = 3;\n  return x;\n}\n',
    "", 9],
  ["defer/heap-aggregates-leak-clean",
    'fn main() -> i32 {\n  let mut n = 0;\n  while n < 200 {\n    let a: Array[i32];\n    a = [1, 2, 3];\n    let m: Map[string, i32];\n    m = {"x": n};\n    let b: Bytes;\n    b = Bytes.new(16);\n    n += a.len() + m.len() + b.len();\n  }\n  return n;\n}\n',
    "", 200],
  ["defer/one-assignment-non-mut",
    'fn main() -> i32 {\n  let x: i32;\n  x = 41;\n  return x + 1;\n}\n',
    "", 42],

  // ---- The negative-path matrix as permanent pins ----
  // Literals: the empty spellings. `[]` is the empty array (context-typed,
  // riding annotations, returns and arguments), while `{}` under a Set
  // annotation is a pointed type error — the empty set is Set.new() only.
  ["cov/lit/empty-array-sites",
    'fn make() -> Array[string] {\n  return [];\n}\nfn take(xs: Array[i64]) -> i32 {\n  xs.len()\n}\nfn main() -> i32 {\n  let a: Array[i32] = [];\n  a.push(41);\n  let s = make();\n  s.push("x");\n  let mut n = take([]);\n  n += take([1i64, 2i64]);\n  return a.len() * 1000 + s.len() * 100 + n;\n}\n',
    "", 1102],
  ["cov/lit/empty-set-is-not-braces",
    'fn main() -> i32 {\n  let s: Set[i32] = {};\n  return 0;\n}\n',
    "DIAG",
    { message: "expected 'Set[i32]', found 'Map[i32, i32]'" }],
  // The statement law: a `{` that leads a statement is never a literal — a
  // comma chain there dies as an expression statement followed by a comma.
  ["cov/lit/statement-brace-comma-is-error",
    'fn main() -> i32 {\n  { 1, 2 };\n  return 0;\n}\n',
    "DIAG",
    { message: "expected ';' or '}' after expression, found ','" }],
  // The bounded scan: the same brace one padding element apart flips
  // between set literal and block (see scanSrc above).
  ["cov/lit/scan-256-inside-is-literal", scanSrc(126), "", 2],
  ["cov/lit/scan-256-outside-is-block", scanSrc(127),
    "DIAG",
    { message: "expected ';' or '}' after expression, found ','" }],
  // The map key law: only hashable keys are legal, and an unhashable
  // annotation names the rule.
  ["cov/lit/map-key-hash-law",
    'fn main() -> i32 {\n  let m: Map[f64, i32] = Map.new();\n  return 0;\n}\n',
    "DIAG",
    { message: "'f64' cannot be hashed" }],
  // An array literal is not a matchable scrutinee: the pointed type error.
  ["cov/lit/array-scrutinee-refused",
    'fn main() -> i32 {\n  match [1, 2] {\n    _ => {\n      return 0;\n    }\n  }\n}\n',
    "DIAG",
    { message: "match scrutinee must be an enum, a struct or a matchable primitive type" }],

  // Deferred init: the branch, loop and `?` shapes, plus the never-assigned
  // heap binding's scope-exit soundness (all five slots release nothing —
  // the leak check below is the law).
  ["cov/defer/nested-if-one-sided",
    'fn main() -> i32 {\n  let x: i32;\n  if 1 < 2 {\n    if 2 < 3 {\n      x = 10;\n    }\n  } else {\n    x = 30;\n  }\n  return x;\n}\n',
    "DIAG",
    { message: "not assigned yet" }],
  ["cov/defer/read-in-non-assigning-branch",
    'fn main() -> i32 {\n  let x: i32;\n  if 1 < 2 {\n    x = 1;\n    return x;\n  } else {\n    return x;\n  }\n}\n',
    "DIAG",
    { message: "not assigned yet" }],
  ["cov/defer/break-path-never-survives",
    'fn main() -> i32 {\n  let x: i32;\n  let mut n = 0;\n  while n < 5 {\n    x = n * 2;\n    if n == 2 {\n      break;\n    }\n    n += 1;\n  }\n  return x;\n}\n',
    "DIAG",
    { message: "not assigned yet" }],
  ["cov/defer/never-assigned-heap-exit-clean",
    'fn main() -> i32 {\n  let a: Array[i32];\n  let s: Set[string];\n  let m: Map[string, i32];\n  let b: Bytes;\n  let t: (i32, i32);\n  return 0;\n}\n',
    "", 0],
  ["cov/defer/question-assign-runs",
    'fn inner(ok: bool) -> Result[i32, string] {\n  if ok {\n    return Ok(5);\n  }\n  return Err("bad");\n}\nfn load(ok: bool) -> Result[i32, string] {\n  let x: i32;\n  x = inner(ok)?;\n  Ok(x)\n}\nfn main() -> i32 {\n  let ok = match load(true) { Ok(v) => v, Err(_) => 0 - 1 };\n  let errLen = match load(false) { Ok(_) => 0, Err(e) => str_len(e) as i32 };\n  return ok * 10 + errLen;\n}\n',
    "", 53],
  ["cov/defer/read-through-question",
    'fn inner() -> Result[i32, string] {\n  Ok(1)\n}\nfn load() -> Result[i32, string] {\n  let r: Result[i32, string];\n  let v = r?;\n  Ok(v)\n}\n',
    "DIAG",
    { message: "not assigned yet" }],

  // Overloads: the precedence law where the two orders disagree (a 1-arg
  // call resolves onto the arity-1 member even though the 2-arg member's
  // first parameter could take the literal — arity filters FIRST), and the
  // args-checked-once law as an RC churn probe: a double check would plan a
  // second release of the freshly built string/array and corrupt the
  // free-list mid-loop.
  ["cov/overload/arity-first-discriminator",
    'fn f(a: i32, b: i32) -> i32 {\n  10\n}\nfn f(a: i64) -> i32 {\n  20\n}\nfn main() -> i32 {\n  return f(1);\n}\n',
    "", 20],
  ["cov/overload/args-once-rc-churn",
    'fn f(a: string) -> i32 {\n  str_len(a)\n}\nfn f(a: Array[i32]) -> i32 {\n  a.len()\n}\nfn main() -> i32 {\n  let mut total = 0;\n  let mut i = 0;\n  while i < 500 {\n    let s = "iter " + "x";\n    total += f(s);\n    let arr: Array[i32] = [i, i + 1];\n    total += f(arr);\n    i += 1;\n  }\n  return total;\n}\n',
    "", 4000],

  // ---- The ambiguity and label boundaries as pins ----
  // Overload ambiguity: an unsuffixed literal that fits two same-arity
  // numeric candidates refuses (the pointed fix is an explicit type), and an
  // empty `[]` between two array-typed members refuses the same way — the
  // literal re-inference law's two named consequences.
  ["cov2/overload/unsuffixed-literal-ambiguous",
    'fn f(a: i32) -> i32 {\n  1\n}\nfn f(a: i64) -> i32 {\n  2\n}\nfn main() -> i32 {\n  f(1)\n}\n',
    "DIAG",
    { message: "call to 'f' is ambiguous between 'f(i32) -> i32' and 'f(i64) -> i32'" }],
  ["cov2/overload/empty-literal-ambiguous",
    'fn f(a: Array[i32]) -> i32 {\n  1\n}\nfn f(a: Array[i64]) -> i32 {\n  2\n}\nfn main() -> i32 {\n  f([])\n}\n',
    "DIAG",
    { message: "call to 'f' is ambiguous between 'f(Array[i32]) -> i32' and 'f(Array[i64]) -> i32'" }],
  // Same arity AND same parameter types is a redefinition, not an overload —
  // the return type cannot distinguish members.
  ["cov2/overload/same-params-redefinition",
    'fn f(a: i32) -> i32 {\n  1\n}\nfn f(a: i32) -> i32 {\n  2\n}\nfn main() -> i32 {\n  f(1)\n}\n',
    "DIAG",
    { message: "already defined with the same parameter types (i32) -> i32" }],
  // Deferred init: a closure captures at CREATION, so capturing the binding
  // before its assignment is the same use error as a plain read.
  ["cov2/defer/closure-capture-unassigned",
    'fn main() -> i32 {\n  let x: i32;\n  let f = fn() -> i32 {\n    x\n  };\n  x = 1;\n  return f();\n}\n',
    "DIAG",
    { message: "not assigned yet" }],
  // Loop labels: an unresolved label names the enclosing-loop rule with the
  // `label: while` spelling, a same-named loop nested inside another refuses
  // (uniqueness down the nesting), and the sibling-reuse law the uniqueness
  // rule implies stays legal and runs.
  ["cov2/label/break-unresolved",
    'fn main() -> i32 {\n  for i in 0..2 {\n    break nowhere;\n  }\n  0\n}\n',
    "DIAG",
    { message: "'break' label 'nowhere' names no enclosing loop" }],
  ["cov2/label/continue-unresolved",
    'fn main() -> i32 {\n  for i in 0..2 {\n    continue ghost;\n  }\n  0\n}\n',
    "DIAG",
    { message: "'continue' label 'ghost' names no enclosing loop" }],
  ["cov2/label/duplicate-nested",
    'fn main() -> i32 {\n  a: for i in 0..2 {\n    a: for j in 0..2 {\n      break a;\n    }\n  }\n  0\n}\n',
    "DIAG",
    { message: "label 'a' is already used by an enclosing loop" }],
  ["cov2/label/sibling-names-reuse-runs",
    'fn main() -> i32 {\n  let mut dup = 0;\n  twin: for i in 0..2 {\n    dup += i + 1;\n  }\n  twin: for j in 0..3 {\n    dup += j + 1;\n  }\n  return dup;\n}\n',
    "", 9],
  // Collection literal type mismatches: each element slot names its row —
  // the array element, the map key, the map value, the set element.
  ["cov2/lit/array-element-mismatch",
    'fn main() -> i32 {\n  let a: Array[i32] = [1, "x"];\n  0\n}\n',
    "DIAG",
    { message: "array literal element: expected 'i32', found 'string'" }],
  ["cov2/lit/map-key-mismatch",
    'fn main() -> i32 {\n  let m: Map[string, i32] = { 1: 2 };\n  0\n}\n',
    "DIAG",
    { message: "map literal key: expected 'string', found 'i32'" }],
  ["cov2/lit/map-value-mismatch",
    'fn main() -> i32 {\n  let m: Map[string, i32] = { "k": "v" };\n  0\n}\n',
    "DIAG",
    { message: "map literal value: expected 'i32', found 'string'" }],
  ["cov2/lit/set-element-mismatch",
    'fn main() -> i32 {\n  let s: Set[i32] = { 1, "x" };\n  0\n}\n',
    "DIAG",
    { message: "set literal element: expected 'i32', found 'string'" }],

  // Bytes.new(n) clamps: the counts below the 8-byte starter (0, negative,
  // 1, 7) behave exactly like the plain form — one shared checksum, one len.
  ["cov/bytes/new-clamp-edges",
    'fn fill(n: i32) -> i64 {\n  let b: Bytes = Bytes.new(n);\n  let mut i = 0;\n  while i < 9 {\n    b.push(i % 251);\n    i += 1;\n  }\n  let mut s: i64 = 0;\n  for x in b {\n    s += x as i64;\n  }\n  return s * 100 + b.len() as i64;\n}\nfn main() -> i32 {\n  let a = fill(0);\n  let b = fill(0 - 1);\n  let c = fill(1);\n  let d = fill(7);\n  if a == b && b == c && c == d {\n    return 1;\n  }\n  return 0;\n}\n',
    "", 1],
  // The wrap law through every spelling: the store keeps the value's low
  // eight bits — 256 -> 0, 300 -> 44, -1 -> 255, compound += wraps
  // 255 + 1 -> 0 and 0 - 1 -> 255, and set(0, 257) stores 1.
  ["cov/bytes/set-wrap-law",
    'fn main() -> i32 {\n  let mut b = Bytes.new();\n  b.push(0);\n  b[0] = 256;\n  let a = b[0];\n  b[0] = 300;\n  let c = b[0];\n  b[0] = 0 - 1;\n  let d = b[0];\n  b[0] = 255;\n  b[0] += 1;\n  let e = b[0];\n  b[0] = 0;\n  b[0] -= 1;\n  let g = b[0];\n  b.set(0, 257);\n  let h = b[0];\n  return a * 100000 + c * 10000 + d * 1000 + e * 100 + g * 10 + h;\n}\n',
    "", 697551],
  // The write sugar evaluates its index and value expressions exactly once:
  // the pop() index lands the write on the popped element and the array
  // keeps one element — a second evaluation would land on element 0.
  ["cov/bytes/write-side-effect-once",
    'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(0);\n  a.push(1);\n  let mut b = Bytes.new();\n  b.push(0);\n  b.push(0);\n  b[a.pop()] = 7;\n  return b[1] * 10 + a.len() + b[0];\n}\n',
    "", 71],
  // The unchecked hatch agrees with the checked set wherever both are in
  // range (same final state), and its value law is the same low-8-bits
  // store.
  ["cov/bytes/set-unchecked-law",
    'fn fill(hatch: bool) -> i32 {\n  let b: Bytes = Bytes.new(16);\n  b.push(1);\n  b.push(2);\n  if hatch {\n    b.setUnchecked(0, 10);\n    b.setUnchecked(1, 20);\n  } else {\n    b.set(0, 10);\n    b.set(1, 20);\n  }\n  return b[0] * 100 + b[1];\n}\nfn main() -> i32 {\n  let viaSet = fill(false);\n  let viaHatch = fill(true);\n  if viaSet != viaHatch {\n    return 1;\n  }\n  return viaSet * 10;\n}\n',
    "", 10200],

  // ---- optimizer recognition: the perf claims stay structurally true ----
  // The OPT sentinel compiles a program whose shape an optimizer must
  // rewrite and a semantically identical twin whose shape it must refuse,
  // then pins the structural difference: the body-count delta and the code
  // section's byte gap. No timing — a red here means the recognizer stopped
  // firing (silent perf rot) or fired wrongly (a miscompile).
  //
  // The bulk-fill rewrite: a fresh array + a counting push loop storing one
  // constant becomes one fill_new call. The loop's bound must come from
  // BEFORE the allocation (a parameter here — the recognition refuses any
  // span write outside the counter's own init chain, so a `let n = 200`
  // between the alloc and the loop refuses). The twin's pushed value is
  // COMPUTED, which the recognition refuses — a memory.fill paints one
  // byte, so only a uniform constant is expressible. The perf12 computed-fill
  // pre-sizing pass DOES take that twin (it is exactly the computed-fill
  // family), so the twin no longer carries the push helper bodies and the
  // body sets now tie; the remaining byte gap isolates the one-instruction
  // memory.fill against the twin's store loop (measured 2026-12-17, contended
  // box; pages and bytes are deterministic so the number is exact).
  ["opt/bulkfill-fires",
    'fn fill(len: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let a = fill(200);\n  let mut sum = 0;\n  for i in 0..200 {\n    sum += a.get(i);\n  }\n  return sum;\n}\n',
    "OPT",
    { twin:
        'fn fill(len: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(i * 0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let a = fill(200);\n  let mut sum = 0;\n  for i in 0..200 {\n    sum += a.get(i);\n  }\n  return sum;\n}\n',
      maxBodyDelta: 0, wantTwinBytesMore: 20 }],
  // The computed-fill pre-sizing rewrite (presize.ts): a fresh array + a
  // counting push loop storing one COMPUTED scalar per iteration becomes one
  // exact-capacity constructor call (`*_new_cap`) plus bounds-proven element
  // stores, with the length written once after the loop. This is the shape
  // bulkfill refuses (a computed value cannot paint through memory.fill) —
  // the lab fir/fnv fills — and its twin refuses the rewrite the same way
  // bulkfill's own recognition does: the bound is written between the
  // allocation and the loop, so the constructor's capacity argument would not
  // be the value the condition sees. The firing side retires the push helper
  // bodies the twin keeps; the store loop it gains is emitter-inlined per
  // site, so the code-section gap is measured, not assumed (the LCG
  // recurrence unroll also composes on the firing side only when the value
  // rides an LCG recurrence — the value below is deliberately recurrence-free
  // so this probe pins presize alone; the unroll's own composition law rides
  // the presize test suite's value-identity twin).
  ["opt/presize-fires",
    'fn fill(len: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(i * 2 - 1);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let a = fill(200);\n  let mut sum = 0;\n  for i in 0..200 {\n    sum += a.get(i);\n  }\n  return sum;\n}\n',
    "OPT",
    { twin:
        'fn fill(len: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let bound = len;\n  let mut i = 0;\n  while i < bound {\n    a.push(i * 2 - 1);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let a = fill(200);\n  let mut sum = 0;\n  for i in 0..200 {\n    sum += a.get(i);\n  }\n  return sum;\n}\n',
      maxBodyDelta: -1 }],
  // Induction-address strength reduction: the affine site (`a.get(i)`, hoist
  // claimed, index m*i+R) reads one address register; the twin's index is
  // data-dependent (`(i * 7) % 200` — the modulo leaves affine form), so its
  // address chain stays and it carries the extra index computation besides.
  // The array is all zeros either way, so the sums agree exactly.
  ["opt/strength-fires",
    'fn fill(len: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let a = fill(200);\n  let mut sum = 0;\n  for i in 0..200 {\n    sum += a.get(i);\n  }\n  return sum;\n}\n',
    "OPT",
    { twin:
        'fn fill(len: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let a = fill(200);\n  let mut sum = 0;\n  for i in 0..200 {\n    sum += a.get((i * 7) % 200);\n  }\n  return sum;\n}\n',
      wantBodiesDelta: 0, wantTwinBytesMore: 16 }],
  // The frozen-copy law (strength.ts): a write-once copy of the induction
  // created BEFORE the loop (`let j = i`) snapped the induction's ENTRY
  // value, so the site's index never steps — the register walk must refuse
  // it and the per-access address must stay. resolve() used to descend
  // through the copy, alias the live induction, and walk the frozen site at
  // the induction's rate: this program then read a[1],a[2],a[3] (60) instead
  // of a[1] three times (30).
  ["opt/strength-frozen-copy-refused",
    'fn fill(len: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut t = 0;\n  while t < len {\n    a.push(t * 10);\n    t += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let a = fill(6);\n  let mut i = 1;\n  let j = i;\n  let mut s = 0;\n  while i < 4 {\n    s += a.get(j);\n    i += 1;\n  }\n  s\n}\n',
    "", 30],
  // The frozen base in a COMBINATION index (`a.get(base + i)`): the base
  // atom stays a loop-invariant prologue term while only `i` steps, so the
  // register walks at 1x from base. resolve() used to fold the frozen copy
  // into the live induction and walk at 2x from the entry, reading past the
  // true indices: this program must read a[2],a[3],a[4] = 90.
  ["opt/strength-frozen-base-value",
    'fn fill(len: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut t = 0;\n  while t < len {\n    a.push(t * 10);\n    t += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let a = fill(6);\n  let mut i = 1;\n  let base = i;\n  let mut s = 0;\n  while i < 4 {\n    s += a.get(base + i);\n    i += 1;\n  }\n  s\n}\n',
    "", 90],
  // The perf half of the frozen-base case, pinned structurally: the frozen
  // atom must keep the site ELIGIBLE — the combination's register fires and
  // the rewritten site carries an addrLocal. A regression that simply
  // refuses frozen atoms (behaviorally safe — the value probe above stays
  // green) would silently drop the walk; this shape check catches it.
  ["opt/strength-frozen-base-irshape",
    'fn fill(len: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut t = 0;\n  while t < len {\n    a.push(t * 10);\n    t += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let a = fill(6);\n  let mut i = 1;\n  let base = i;\n  let mut s = 0;\n  while i < 4 {\n    s += a.get(base + i);\n    i += 1;\n  }\n  s\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const main = ir.funcs.find((f) => f.name === "main");
        expect(main !== undefined, true, "main present");
        let annotated = 0;
        let total = 0;
        const walk = (instrs) => {
          for (const instr of instrs) {
            if (instr.k === "call" && instr.func.includes("array_get")) {
              total += 1;
              if (instr.addrLocal !== undefined) annotated += 1;
            }
            if (instr.k === "if") walk(instr.then), walk(instr.else);
            if (instr.k === "while") walk(instr.condInstrs), walk(instr.body);
            if (instr.k === "blockScope") walk(instr.body);
          }
        };
        walk(main.body);
        expect(total, 1, "one array_get site in main");
        expect(annotated, 1, "the frozen-base combination site keeps its register (addrLocal)");
      } }],
  // The for spellings are recognized: `for v in a` const-initializes its
  // cursor temp and `for i in a..b` copies the start temp in — spellings the
  // counting proof always chased but the interval law and the strength pass
  // used to refuse. The firing side elides AND strength-reduces the implicit
  // element read; the twin's computed index refuses both, keeping the check
  // and the index arithmetic. The twin's bound is a LOCAL so both sides
  // unroll (unroll.ts refuses a const bound) and the byte gap isolates the
  // elision+strength work instead of mixing in the unroll's duplication
  // (measured gap 214 bytes with both unrolled; pinned at 150).
  ["opt/forin-recognized",
    'fn fill(len: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let a = fill(200);\n  let mut sum = 0;\n  for v in a {\n    sum += v;\n  }\n  return sum;\n}\n',
    "OPT",
    { twin:
        'fn fill(len: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let a = fill(200);\n  let mut sum = 0;\n  let n = 200;\n  let mut k = 0;\n  while k < n {\n    sum += a.get((k * 7) % 200);\n    k += 1;\n  }\n  return sum;\n}\n',
      wantBodiesDelta: 0, wantTwinBytesMore: 150 }],

  // The const-bound range loop: `for i in 0..200` elides through the build
  // law + interval recognition of the copy-init cursor. No byte pin here on
  // purpose: the elided check and the strength register's prologue nearly
  // cancel (measured gap 3 bytes either way), so the claim this probe pins
  // is structural — same body count, the twin's `| 0` spelling refusing —
  // with the rename itself pinned by the bounds suite.
  ["opt/for-range-recognized",
    'fn fill(len: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let a = fill(200);\n  let mut sum = 0;\n  for i in 0..200 {\n    sum += a.get(i);\n  }\n  return sum;\n}\n',
    "OPT",
    { twin:
        'fn fill(len: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let a = fill(200);\n  let mut sum = 0;\n  for i in 0..200 {\n    sum += a.get(i | 0);\n  }\n  return sum;\n}\n',
      wantBodiesDelta: 0 }],
  // The zip conjunction: `k < a.len() && k < b.len()` lowers to a
  // short-circuit `if` in the condition block, and the min law it implies —
  // every body entry observed both comparisons true, either receiver's own
  // length bounds its sites — renames the pre-step bare-counter sites on
  // both receivers. The twin's `| 0` index refuses, keeping both checks
  // (measured gap 60 bytes; pinned at 40). The POST-step refusal twin is the
  // trap probe in the bounds suite, which must still trap.
  ["opt/zip-fires",
    'fn fill(len: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let a = fill(200);\n  let b = fill(200);\n  let mut sum = 0;\n  let mut k = 0;\n  while k < a.len() && k < b.len() {\n    sum += a.get(k) + b.get(k);\n    k += 1;\n  }\n  return sum;\n}\n',
    "OPT",
    { twin:
        'fn fill(len: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let a = fill(200);\n  let b = fill(200);\n  let mut sum = 0;\n  let mut k = 0;\n  while k < a.len() && k < b.len() {\n    sum += a.get(k | 0) + b.get(k | 0);\n    k += 1;\n  }\n  return sum;\n}\n',
      wantBodiesDelta: 0, wantTwinBytesMore: 40 }],
  // The length-read collapse (hoist.ts): a condition-spelled
  // `while k < a.len()` qualifies the header-neutrality hoist, and the
  // per-iteration len call in the condition is REPLACED by a copy of the
  // hoisted length local — after coalescing the comparison names the
  // hoisted local directly and no call survives inside the condition (the
  // shape the hand-hoisted `let n = a.len(); while i < n` spelling emits).
  // The IR-shape check reads the compile result's IR; a red means the
  // collapse stopped firing (the per-iteration call is back: silent perf
  // rot) or the comparison drifted off the hoisted word (a miscompile).
  ["opt/condlen-collapse-irshape",
    'fn fill(len: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let a = fill(200);\n  let mut sum = 0;\n  let mut k = 0;\n  while k < a.len() {\n    sum += a.get(k);\n    k += 1;\n  }\n  return sum;\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const main = ir.funcs.find((f) => f.name === "main");
        const loop = main.body.find((ins) => ins.k === "while");
        expect(loop !== undefined, true, "the read loop is present");
        const scan = (instrs, out) => {
          for (const ins of instrs) {
            if (ins.k === "call") out.push(ins);
            if (ins.k === "if") scan(ins.then, out), scan(ins.else, out);
            if (ins.k === "while") scan(ins.condInstrs, out), scan(ins.body, out);
            if (ins.k === "blockScope") scan(ins.body, out);
          }
        };
        const condCalls = [];
        scan(loop.condInstrs, condCalls);
        expect(condCalls.length, 0, "no call survives in the collapsed condition");
        const hoisted = main.body.find((ins) => ins.k === "loadField" && ins.offset === 12);
        expect(hoisted !== undefined, true, "the prologue hoists the length word");
        const cmp = loop.condInstrs.find((ins) => ins.k === "binop" && ins.op === "lt");
        expect(cmp !== undefined, true, "the condition keeps its comparison");
        expect(cmp.lhs === hoisted.dst || cmp.rhs === hoisted.dst, true,
          "the comparison reads the hoisted length local directly");
        const bodyCalls = [];
        scan(loop.body, bodyCalls);
        const get = bodyCalls.find((c) => c.func.includes("array_get"));
        expect(get !== undefined, true, "the element access stays (the emitter expands it)");
        expect(get.func.includes("_unchecked"), true, "the access is bounds-elided");
        expect(get.hoistedLen, hoisted.dst, "the access reads the same hoisted word");
      } }],
  // The refusal twin: one guarded push in the body (the guard keeps the
  // program terminating) means the loop can change a header, so the hoist
  // refuses it wholesale and the condition's len call keeps re-reading the
  // live length every iteration. A red means the refusal stopped working —
  // the collapse firing here would freeze a length the loop grows.
  ["opt/condlen-push-keeps-call",
    'fn fill(len: i32) -> Array[i32] {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let a = fill(200);\n  let mut sum = 0;\n  let mut k = 0;\n  while k < a.len() {\n    sum += a.get(k);\n    if sum > 1000000 {\n      a.push(1);\n    }\n    k += 1;\n  }\n  return sum;\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const main = ir.funcs.find((f) => f.name === "main");
        const loop = main.body.find((ins) => ins.k === "while");
        const scan = (instrs, out) => {
          for (const ins of instrs) {
            if (ins.k === "call") out.push(ins);
            if (ins.k === "if") scan(ins.then, out), scan(ins.else, out);
            if (ins.k === "while") scan(ins.condInstrs, out), scan(ins.body, out);
            if (ins.k === "blockScope") scan(ins.body, out);
          }
        };
        const condCalls = [];
        scan(loop.condInstrs, condCalls);
        expect(condCalls.length, 1, "the condition keeps its per-iteration len call");
        expect(condCalls[0].func, "rho_array_len_b", "the len call survives");
        expect(condCalls[0].borrowRecv, true, "borrowed, as rc-insert picked it");
        const allCalls = [];
        scan(main.body, allCalls);
        expect(allCalls.some((c) => c.hoistedLen !== undefined || c.hoistedPtr !== undefined), false,
          "no hoist annotation anywhere in the refused loop");
      } }],
  // The string flavor: `rho_str_len` is the one collection len the emitter
  // does not expand in place, so a condition-spelled string loop used to pay
  // a real runtime call every iteration. The collapse turns it into one
  // prologue load — this probe pins the VALUE and the zero-leak law (the
  // deleted call was borrowed, so no drop moved): 100 characters, hits =
  // sum(0..99).
  ["opt/condlen-strlen-run",
    'fn count(s: string) -> i32 {\n  let mut hits = 0;\n  let mut i = 0;\n  while i < s.len() {\n    hits += i;\n    i += 1;\n  }\n  hits\n}\nfn main() -> i32 {\n  let mut s = "";\n  let mut k = 0;\n  while k < 10 {\n    s = s + "abcdefghij";\n    k += 1;\n  }\n  count(s)\n}\n',
    "", 4950],
  // Const-at-use inlining: write-once const temps ride the reader's operand
  // position (shift amounts, element-set values, call arguments) instead of
  // round-tripping through a local. The value law, not the byte count, is
  // the guard here: a planned-away const whose slot some site still reads
  // would store or compute a zero — 15844108 decays to noise immediately.
  // The channel shape is the fill loops' (state >> 16) & 255 with the 16
  // produced into a temp the pair fold cannot serve (non-commutative rhs).
  ["opt/const-use-fires",
    'fn channel(state: i32) -> i32 { (state >> 16) & 255 }\nfn fill(len: i32, seed: i32) -> i64 {\n  let mut buf: Array[byte] = Array.new();\n  let mut state = seed;\n  let mut i = 0;\n  while i < len {\n    state = state * 1664525 + 1013904223;\n    buf.push((state >> 16 & 255) as byte);\n    i += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < len { s += buf.get(j) as i64; j += 1; }\n  s\n}\nfn main() -> i32 {\n  let b: Bytes = Bytes.new();\n  b.push(1);\n  b.set(0, 300);\n  let xs: Array[i32] = Array.new();\n  xs.push(5); xs.push(6);\n  xs.set(1, 80);\n  return channel(-1214321559) * 100000 + (b.get(0) as i32) * 1000 + xs.get(1) + fill(10, 42) as i32 % 97;\n}\n',
    "", 15844108],
  // Set/setBytes value reposition (the perfcoal3 lane): the store's value
  // operand is the tip of a straight-line single-use chain (the mask
  // `state >> 16 & 255` -> byte-cast chain), and the whole chain re-emits
  // inside the store expansion at the value operand position, after the
  // address push — the per-channel set/get round-trip disappears. This
  // probe pins the firing side against its refusal twin: the twin spells
  // the same value through a user local (`let v = ...; buf.set(i2, v)`),
  // which is not a temp, so nothing repositions there and both sides must
  // produce the identical checksum with zero leaks. The firing side is the
  // SMALLER module: the twin keeps the chain tip's set/get round-trip per
  // store (measured gap 20 bytes; pinned at 12). A red means the
  // reposition stopped firing (silent perf rot) or changed a value
  // (miscompile).
  ["opt/setride-fires",
    'fn fill(len: i32) -> i64 {\n  let mut buf: Array[byte] = Array.new();\n  let mut i = 0;\n  while i < len {\n    buf.push(0);\n    i += 1;\n  }\n  let mut state: i32 = 123456789;\n  let mut i2 = 0;\n  while i2 < len {\n    state = state * 1664525 + 1013904223;\n    buf.set(i2, (state >> 16 & 255) as byte);\n    i2 += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < len {\n    s += buf.get(j) as i64;\n    j += 1;\n  }\n  return s + state as i64;\n}\nfn main() -> i32 {\n  let x = fill(100);\n  if x == 0i64 {\n    return 1;\n  }\n  return 0;\n}\n',
    "OPT",
    { twin:
        'fn fill(len: i32) -> i64 {\n  let mut buf: Array[byte] = Array.new();\n  let mut i = 0;\n  while i < len {\n    buf.push(0);\n    i += 1;\n  }\n  let mut state: i32 = 123456789;\n  let mut i2 = 0;\n  while i2 < len {\n    state = state * 1664525 + 1013904223;\n    let v = (state >> 16 & 255) as byte;\n    buf.set(i2, v);\n    i2 += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < len {\n    s += buf.get(j) as i64;\n    j += 1;\n  }\n  return s + state as i64;\n}\nfn main() -> i32 {\n  let x = fill(100);\n  if x == 0i64 {\n    return 1;\n  }\n  return 0;\n}\n',
      wantBodiesDelta: 0, wantTwinBytesMore: 12 }],
  // The chain ride's widened walk (the perf11 lane): the fill group's
  // recurrence chains (`state * 1664525 + 1013904223` per channel) ride
  // WHOLE into each store's expansion — the walk crosses the sibling
  // channels' pure segments and the earlier unchecked stores, so channels
  // one to three lose their `local.set`/`local.get` round-trip entirely
  // (the last channel keeps it: the loop tail's `state` write-back reads
  // its temp, which the member law refuses). This probe pins the firing
  // side against the same user-local twin as opt/setride-fires, at a
  // length whose second group iteration must cross a store: the twin must
  // be at least 24 bytes larger (measured gap 32; without the crossing the
  // gap collapses to ~8, so a red here means the widened walk stopped
  // crossing stores — silent perf rot).
  ["opt/chainride-fires",
    'fn fill(len: i32) -> i64 {\n  let mut buf: Array[byte] = Array.new();\n  let mut i = 0;\n  while i < len {\n    buf.push(0);\n    i += 1;\n  }\n  let mut state: i32 = 123456789;\n  let mut i2 = 0;\n  while i2 < len {\n    state = state * 1664525 + 1013904223;\n    buf.set(i2, (state >> 16 & 255) as byte);\n    i2 += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < len {\n    s += buf.get(j) as i64;\n    j += 1;\n  }\n  return s + state as i64;\n}\nfn main() -> i32 {\n  let x = fill(16);\n  if x == 0i64 {\n    return 1;\n  }\n  return 0;\n}\n',
    "OPT",
    { twin:
        'fn fill(len: i32) -> i64 {\n  let mut buf: Array[byte] = Array.new();\n  let mut i = 0;\n  while i < len {\n    buf.push(0);\n    i += 1;\n  }\n  let mut state: i32 = 123456789;\n  let mut i2 = 0;\n  while i2 < len {\n    state = state * 1664525 + 1013904223;\n    let v = (state >> 16 & 255) as byte;\n    buf.set(i2, v);\n    i2 += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < len {\n    s += buf.get(j) as i64;\n    j += 1;\n  }\n  return s + state as i64;\n}\nfn main() -> i32 {\n  let x = fill(16);\n  if x == 0i64 {\n    return 1;\n  }\n  return 0;\n}\n',
      wantBodiesDelta: 0, wantTwinBytesMore: 24 }],
  // The LCG recurrence rewrite: `state = state * 1664525 + 1013904223` plus
  // one byte-element store in a counting loop becomes a 4x group advanced by
  // the exact a^k/c^k i32-ring constants plus a verbatim tail — the
  // attribution lab's first-ranked lever (luma -34% measured at source
  // level). This probe pins the CORRECTNESS half: both sides must produce
  // the identical checksum with zero leaks. No byte pin on purpose — the
  // rewrite is a RUNTIME shape and deliberately duplicates the store segment
  // (the firing side is ~500 bytes larger here); the structural fingerprint
  // (4 group stores + 1 tail store) is pinned by lcgunroll.test.ts, and the
  // twin — the multiplier read through a call — is the shape the constants
  // derivation refuses.
  ["opt/lcg-fires",
    'fn fill(len: i32) -> i64 {\n  let mut buf: Array[byte] = Array.new();\n  let mut i = 0;\n  while i < len {\n    buf.push(0);\n    i += 1;\n  }\n  let mut state: i32 = 123456789;\n  let mut i2 = 0;\n  while i2 < len {\n    state = state * 1664525 + 1013904223;\n    buf.set(i2, (state >> 16 & 255) as byte);\n    i2 += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < len {\n    s += buf.get(j) as i64;\n    j += 1;\n  }\n  return s + state as i64;\n}\nfn main() -> i32 {\n  let x = fill(100);\n  if x == 0i64 {\n    return 1;\n  }\n  return 0;\n}\n',
    "OPT",
    { twin:
        'fn fill(len: i32) -> i64 {\n  let mut buf: Array[byte] = Array.new();\n  let mut i = 0;\n  while i < len {\n    buf.push(0);\n    i += 1;\n  }\n  let mut state: i32 = 123456789;\n  let mut i2 = 0;\n  while i2 < len {\n    state = state * mult() + 1013904223;\n    buf.set(i2, (state >> 16 & 255) as byte);\n    i2 += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < len {\n    s += buf.get(j) as i64;\n    j += 1;\n  }\n  return s + state as i64;\n}\nfn mult() -> i32 {\n  return 1664525;\n}\nfn main() -> i32 {\n  let x = fill(100);\n  if x == 0i64 {\n    return 1;\n  }\n  return 0;\n}\n',
      wantBodiesDelta: 0 }],
  // The counting-loop 2x unroll: a fir-shaped reduction loop (`s += x * y`
  // over element gets in a counting loop) becomes a group loop with both body
  // copies under one condition and one `k += 2`, plus the verbatim tail —
  // the perf-attribution lab's second-ranked lever. This probe pins the
  // SHAPE half: the firing side must actually duplicate the body (its code
  // section is larger than the refused twin's — the unroll trades bytes for
  // loop control), with no new function bodies (the growth is the loop body,
  // not helpers), and both sides must produce the identical checksum with
  // zero leaks (the copies preserve the exact op order, so f32 sums are
  // bit-exact). The twin's never-taken `break` makes the body non-flat, which
  // the shape law refuses; the coalescing and strength passes still fire on
  // BOTH sides (they are orthogonal levers), so the gap here isolates the
  // unroll. Measured gap 147 bytes; pinned at 100.
  ["opt/tap-unroll-fires",
    'fn sum(n: i32) -> i64 {\n  let a: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i as f32);\n    i += 1;\n  }\n  let mut s: f32 = 0.0;\n  let mut k = 0;\n  while k < n {\n    s = s + a.get(k) * a.get(n - 1 - k);\n    k += 1;\n  }\n  let bits = s.toBits();\n  let mut b: i64 = bits as i64;\n  if bits < 0 {\n    b += 4294967296;\n  }\n  b\n}\nfn main() -> i32 {\n  let x = sum(200);\n  if x == 0 {\n    return 1;\n  }\n  return 0;\n}\n',
    "OPT",
    { twin:
        'fn sum(n: i32) -> i64 {\n  let a: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i as f32);\n    i += 1;\n  }\n  let mut s: f32 = 0.0;\n  let mut k = 0;\n  while k < n {\n    s = s + a.get(k) * a.get(n - 1 - k);\n    if k == 2147483647 {\n      break;\n    }\n    k += 1;\n  }\n  let bits = s.toBits();\n  let mut b: i64 = bits as i64;\n  if bits < 0 {\n    b += 4294967296;\n  }\n  b\n}\nfn main() -> i32 {\n  let x = sum(200);\n  if x == 0 {\n    return 1;\n  }\n  return 0;\n}\n',
      // wantSelfBytesMore re-taken 2026-12-19 (const-at-use inlining): the
      // fold removes a const+set+get round-trip per constant site, and the
      // unrolled side carries far more of them (32 tap copies) than the
      // guarded twin, so the duplication delta moved 100 -> 97. The unroll
      // still duplicates (bodies delta 0 pinned below); 90 keeps the same
      // tripwire with the fold's savings banked.
      wantBodiesDelta: 0, wantSelfBytesMore: 90 }],
  // The cloned group's coalesced shape (the temp-local coalescing lever the
  // fill clones used to block): the group clones now privately own every
  // non-heap temp they write, so the write-once law holds and coalescing
  // folds every copy — the group body carries NO loadLocal and exactly ONE
  // state write (the s4 store-back; the first cut cloned the recurrence's
  // step chain into every element segment: four dead `state = ...` writes
  // per group reading an UNINITIALIZED temp, ~56 dead wasm ops per 4 bytes
  // in luma and fir's fills). A red means the clone shape regressed to
  // aliased temps (silent perf rot) or the dead step chain returned.
  // The slice bounds elision's firing shape (bounds.ts's slice law): the
  // gap-spelled `let n = s.len(); while i < n` loop over a view DELETES the
  // inline check group — the module's ONLY __rho_trap call left is the
  // view creation's bounds check, no trap sits inside any while body, and
  // the unchecked element read survives. A red means either the recognizer
  // stopped firing (the check groups came back: silent perf rot) or it
  // deletes beyond its proof (the creation check vanished: a miscompile).
  // The kept-check twin's live trap is bounds/slice-poststep-traps above.
  ["opt/slicebounds-irshape",
    'fn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  a.push(3); a.push(1); a.push(4); a.push(1);\n  let s = a[0..4];\n  let n = s.len();\n  let mut i = 0;\n  let mut acc = 0;\n  while i < n {\n    acc += s[i];\n    i += 1;\n  }\n  acc * 10 + s.len()\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const main = ir.funcs.find((f) => f.name === "main");
        expect(main !== undefined, true, "main present");
        let loopTraps = 0;
        let totalTraps = 0;
        let uncheckedGets = 0;
        const walk = (instrs, inLoop) => {
          for (const ins of instrs) {
            if (ins.k === "call") {
              if (ins.func === "__rho_trap") { totalTraps++; if (inLoop) loopTraps++; }
              if (String(ins.func).startsWith("rho_array_get_unchecked")) uncheckedGets++;
            } else if (ins.k === "if") { walk(ins.then, inLoop); walk(ins.else, inLoop); }
            else if (ins.k === "while") { walk(ins.condInstrs, true); walk(ins.body, true); }
            else if (ins.k === "blockScope") walk(ins.body, inLoop);
          }
        };
        walk(main.body, false);
        expect(loopTraps, 0, "no check group inside any while body");
        expect(uncheckedGets >= 1, true, "the unchecked element read remains");
        expect(totalTraps, 1, "exactly the view creation's bounds check remains");
      } }],
  // The field-path twin of opt/slicebounds-irshape: the view comes off a
  // struct field, and the elision must fire on it the same way — one trap
  // total (the creation check), none inside any while body, the unchecked
  // read surviving. A red means field-path views lost the elision (silent
  // perf rot) or the creation check vanished (a miscompile). The kept-check
  // twin's live trap is bounds/slice-fieldpath-poststep-traps above.
  ["opt/slicebounds-fieldpath-irshape",
    'struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let s = img.data[0..4];\n  let n = s.len();\n  let mut i = 0;\n  let mut acc = 0;\n  while i < n {\n    acc += s[i];\n    i += 1;\n  }\n  return acc * 10 + s.len();\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const main = ir.funcs.find((f) => f.name === "main");
        expect(main !== undefined, true, "main present");
        let loopTraps = 0;
        let totalTraps = 0;
        let uncheckedGets = 0;
        const walk = (instrs, inLoop) => {
          for (const ins of instrs) {
            if (ins.k === "call") {
              if (ins.func === "__rho_trap") { totalTraps++; if (inLoop) loopTraps++; }
              if (String(ins.func).startsWith("rho_array_get_unchecked")) uncheckedGets++;
            } else if (ins.k === "if") { walk(ins.then, inLoop); walk(ins.else, inLoop); }
            else if (ins.k === "while") { walk(ins.condInstrs, true); walk(ins.body, true); }
            else if (ins.k === "blockScope") walk(ins.body, inLoop);
          }
        };
        walk(main.body, false);
        expect(loopTraps, 0, "no check group inside any while body");
        expect(uncheckedGets >= 1, true, "the unchecked element read remains");
        expect(totalTraps, 1, "exactly the field-path creation's bounds check remains");
      } }],
  ["opt/lcg-coalesced-irshape",
    'fn fill(len: i32) -> i64 {\n  let mut buf: Array[byte] = Array.new();\n  let mut i = 0;\n  while i < len {\n    buf.push(0);\n    i += 1;\n  }\n  let mut state: i32 = 123456789;\n  let mut i2 = 0;\n  while i2 < len {\n    state = state * 1664525 + 1013904223;\n    buf.set(i2, (state >> 16 & 255) as byte);\n    i2 += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < len {\n    s += buf.get(j) as i64;\n    j += 1;\n  }\n  return s + state as i64;\n}\nfn main() -> i32 {\n  let x = fill(100);\n  if x == 0i64 {\n    return 1;\n  }\n  return 0;\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const fn = ir.funcs.find((f) => f.name === "fill");
        expect(fn !== undefined, true, "fill present");
        const stateLocal = fn.locals.findIndex((l) => l.name === "state");
        expect(stateLocal >= 0, true, "the state local present");
        let group = null;
        const walk = (instrs) => {
          for (const instr of instrs) {
            if (instr.k !== "while") continue;
            let sets = 0;
            const scan = (list) => {
              for (const i of list) {
                if (i.k === "call" && String(i.func).includes("array_set")) sets++;
                if (i.k === "while") { scan(i.condInstrs); scan(i.body); }
                if (i.k === "if") { scan(i.then); scan(i.else); }
              }
            };
            scan(instr.body);
            if (sets === 4) group = instr;
            walk(instr.condInstrs);
            walk(instr.body);
          }
        };
        walk(fn.body);
        expect(group !== null, true, "the 4-store group loop present");
        expect(group.body.filter((i) => i.k === "storeLocal" && i.dst === stateLocal).length, 1,
          "exactly one state write in the group (the s4 store-back)");
        expect(group.body.filter((i) => i.k === "loadLocal").length, 0,
          "every copy in the group folded: no loadLocal survives coalescing");
      } }],
  // The sign-fix fold: `b = x as i64; if x < 0 { b += 2^32 }`
  // IS i64.extend_i32_u — the comparison, its zero constant and the whole
  // if are not emitted, so the branch (a coin flip on random data) leaves
  // the loop. The twin spells the identical value with `bits <= -1`, which
  // the fold's law (lt against the constant zero) refuses, so the twin
  // keeps the branch and must be the LARGER module. A red means the fold
  // stopped firing (silent perf rot) or changed a value (miscompile).
  ["opt/signfix-fires",
    'fn sum(n: i32) -> i64 {\n  let mut total: i64 = 0;\n  let mut i = 0;\n  while i < n {\n    let f: f32 = i as f32 * 1.5 - 100.0;\n    let bits = f.toBits();\n    let mut b: i64 = bits as i64;\n    if bits < 0 {\n      b += 4294967296;\n    }\n    total += b;\n    i += 1;\n  }\n  total\n}\nfn main() -> i32 {\n  let x = sum(50);\n  if x == 0 {\n    return 1;\n  }\n  return 0;\n}\n',
    "OPT",
    { twin:
        'fn sum(n: i32) -> i64 {\n  let mut total: i64 = 0;\n  let mut i = 0;\n  while i < n {\n    let f: f32 = i as f32 * 1.5 - 100.0;\n    let bits = f.toBits();\n    let mut b: i64 = bits as i64;\n    if bits <= -1 {\n      b += 4294967296;\n    }\n    total += b;\n    i += 1;\n  }\n  total\n}\nfn main() -> i32 {\n  let x = sum(50);\n  if x == 0 {\n    return 1;\n  }\n  return 0;\n}\n',
      wantTwinBytesMore: 20 }],
  // The walker-sharing law: two element-access sites whose
  // address forms differ only by a constant share one strength-reduced
  // register, the delta folded into the memarg offset (ir.ts addrOffset),
  // anchored at the group's smallest constant so every offset is
  // non-negative (a wrapped-negative memarg offset reads ~4 GiB ahead and
  // traps). The unrolled 2-tap loop offers exactly the shape: two register
  // walkers, and precisely the +4 offsets of the second tap of each pair.
  // The IR-shape check reads the compile result's annotations; a red means
  // the grouping stopped firing or an offset went negative (the trap law).
  // The loop bound is the RUNTIME parameter on purpose: the
  // full constant-trip unroll dissolves a `while k < 16` tap loop into
  // straight-line copies whose constant-index sites the strength pass's
  // static fold serves instead (no register exists — there is no loop), so
  // the sharing law is pinned on the 2x-unrolled runtime-bound shape where
  // the registers live.
  // The constant-folding pass: without it, `x += k()` where
  // `k() = 360.0 * pi() / 180.0` compiles ~35% larger than the literal
  // spelling because nothing folds the inlined constants.
  // The firing side is exactly that shape; the twin keeps BOTH f64 binops by
  // making the multiplicand a loop-written opaque (the fold's own law refuses
  // it), so the pair differs exactly where the fold fired. Both sides must
  // return the same checksum with zero leaks (the folded constant is
  // bit-for-bit what the runtime mul/div answers — 360*pi/180 === 2*pi in
  // IEEE doubles), and the folded loop must be measurably SMALLER code than
  // the mul/div twin (measured gap 50 bytes; pinned at 35). A red means the
  // fold stopped firing (silent perf rot) or folded to a different value
  // (miscompile).
  // The accumulator-chain fusion (emit plan skipStore + producer-less
  // skipGet pairs): a run of `acc = acc + p` sums keeps the running value on
  // the operand stack — one `local.get acc` at the run's head, one
  // `local.set acc` at its tail, the intermediate set/get round-trips gone.
  // The twin interleaves a second (zero-valued, opaque) accumulator: the
  // span between a skipped store and its consumer would then park the other
  // chain's deferred sums, which fold into nothing of the next member —
  // the INTERLEAVED-ACCUMULATORS law (the operand stack is LIFO across
  // chains; the second chain's producer-less pop would grab the wrong
  // chain's ride) refuses every step, so the twin keeps every round-trip.
  // Both sides answer the same checksum with zero leaks; the fused side must
  // be measurably smaller code (measured gap 225 bytes; pinned at 100).
  ["opt/accfuse-fires",
    'fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  xs.push(3); xs.push(5); xs.push(7);\n  let mut acc: i32 = 0;\n  acc += xs.get(0);\n  acc += xs.get(1);\n  acc += xs.get(2);\n  return acc;\n}\n',
    "OPT",
    { twin:
        'fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  xs.push(3); xs.push(5); xs.push(7); xs.push(0); xs.push(0);\n  let mut acc: i32 = 0;\n  let mut n: i32 = 0;\n  acc += xs.get(0);\n  n += xs.get(3);\n  acc += xs.get(1);\n  n += xs.get(4);\n  acc += xs.get(2);\n  return acc + n;\n}\n',
      maxBodyDelta: 0, wantTwinBytesMore: 100 }],
  // The INTER-ACCUMULATOR transfer law: `a = a + x; s = s + a` matches the
  // next-member shape through the commutative rhs, but the run's last kept
  // store writes the OTHER accumulator — the head accumulator would never be
  // written back and every later read of it would go stale. The plan scan
  // refuses it (the tail store must write the same accumulator the head
  // store writes). This exact shape is why the law exists: the pre-revert
  // compiler fused it and answered 14 (a stale `a`) where the spelling
  // demands 56*10+6 = 126 — recorded here so the refusal is a claim, not a
  // memory.
  ["opt/acc-transfer-refused",
    'fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  xs.push(2); xs.push(2); xs.push(2);\n  let mut a: i32 = 0;\n  let mut s: i32 = 0;\n  a += xs.get(0);\n  s += a;\n  a += xs.get(1);\n  s += a;\n  a += xs.get(2);\n  s += a;\n  return s * 10 + a;\n}\n',
    "", 126],
  // The interleaved-accumulators refusal, as a value: three chains stepping
  // in alternation keep every set/get round-trip (the span law refuses each
  // chain), so the answers are the un-fused arithmetic — n=3, s=9.
  ["opt/acc-interleave-refused",
    'fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  xs.push(1); xs.push(3); xs.push(1); xs.push(3); xs.push(1); xs.push(3);\n  let mut n: i32 = 0;\n  let mut s: i32 = 0;\n  n += xs.get(0);\n  s += xs.get(1);\n  n += xs.get(2);\n  s += xs.get(3);\n  n += xs.get(4);\n  s += xs.get(5);\n  return n * 10 + s;\n}\n',
    "", 39],
  // The while-condition inversion (emit plan invertCmp): the if-less while's
  // condition producer emits inverted so the branch test drops its
  // `i32.eqz` — one op per loop iteration in every kernel. The twin spells
  // the same loop over f32: float `lt` and `ge` disagree on NaN operands
  // (both false), so a float lt keeps its comparison and its eqz — the
  // NaN law the inversion must respect. Both sides answer the same trip
  // count; the inverted side must be measurably smaller code (measured gap
  // 23 bytes; pinned at 12). A red means the inversion stopped firing or a
  // float comparison started inverting (the NaN law broke).
  ["opt/condinvert-fires",
    'fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  xs.push(10);\n  let mut i: i32 = 0;\n  let mut t: i32 = 0;\n  while i < xs.get(0) {\n    t += 1;\n    i += 1;\n  }\n  return t;\n}\n',
    "OPT",
    { twin:
        'fn main() -> i32 {\n  let xs: Array[f32] = Array.new();\n  xs.push(10.0);\n  let mut i: f32 = 0.0;\n  let mut t: i32 = 0;\n  while i < xs.get(0) {\n    t += 1;\n    i += 1.0;\n  }\n  return t;\n}\n',
      maxBodyDelta: 0, wantTwinBytesMore: 12 }],
  // The NaN half of the inversion law, as a value: a while whose float-lt
  // condition is NaN at entry answers zero trips (NaN < 3.0 is false, the
  // same answer the un-inverted eqz spelling gives). A build that inverted
  // the float lt would spin until the program's own guard trips and answer
  // 5 — red.
  ["opt/condinvert-nan-refused",
    'fn main() -> i32 {\n  let xs: Array[f32] = Array.new();\n  xs.push(0.0);\n  let nan: f32 = 0.0 / xs.get(0);\n  let mut t: i32 = 0;\n  while nan < 3.0 {\n    t += 1;\n    if t > 5 { break; }\n  }\n  return t;\n}\n',
    "", 0],
  ["opt/constprop-folds",
    'fn pi() -> f64 { 3.141592653589793 }\nfn deg2rad() -> f64 { 360.0 * pi() / 180.0 }\nfn main() -> i32 {\n  let mut x = 0.0;\n  let mut i = 0;\n  while i < 1000 { x += deg2rad(); i += 1; }\n  x as i32\n}\n',
    "OPT",
    { twin:
        'fn pi() -> f64 { 3.141592653589793 }\nfn deg2rad(d: f64) -> f64 { d * pi() / 180.0 }\nfn main() -> i32 {\n  let mut x = 0.0;\n  let mut d = 360.0;\n  let mut i = 0;\n  while i < 1000 { x += deg2rad(d); d += 0.0; i += 1; }\n  x as i32\n}\n',
      wantTwinBytesMore: 35 }],
  // The folded IR shape of the same tax case, pinned exactly: main carries
  // NO f64 mul/div anywhere (both folded), the one f64 constant the fold
  // answers is 2*pi bit-exact (the correctly rounded double, not an
  // intermediate), and no f64 const is writer-only — the pass's bounded
  // cleanup must have removed the fold's own orphans (pi's literal and its
  // carrier chain), leaving every remaining constant a reader. A red means
  // the fold regressed to keeping the arithmetic or the orphan cleanup
  // stopped cascading.
  ["opt/constprop-irshape",
    'fn pi() -> f64 { 3.141592653589793 }\nfn deg2rad() -> f64 { 360.0 * pi() / 180.0 }\nfn main() -> i32 {\n  let mut x = 0.0;\n  let mut i = 0;\n  while i < 5 { x += deg2rad(); i += 1; }\n  x as i32\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const main = ir.funcs.find((f) => f.name === "main");
        expect(main !== undefined, true, "main present");
        const instrs = [];
        const walk = (list) => {
          for (const instr of list) {
            instrs.push(instr);
            if (instr.k === "if") walk(instr.then), walk(instr.else);
            if (instr.k === "while") walk(instr.condInstrs), walk(instr.body);
            if (instr.k === "blockScope") walk(instr.body);
          }
        };
        walk(main.body);
        expect(instrs.some((i) => i.k === "binop" && i.wasm === "f64" && (i.op === "mul" || i.op === "div")), false,
          "no f64 mul/div survives in main");
        const f64consts = instrs.filter((i) => i.k === "const" && i.wasm === "f64").map((i) => i.value);
        expect(f64consts.some((v) => Object.is(v, 6.283185307179586)), true,
          "the folded 2*pi constant present, consts " + JSON.stringify(f64consts));
        const reads = new Set();
        for (const instr of instrs) {
          for (const l of [instr.src, instr.lhs, instr.rhs, instr.init, instr.cond]) {
            if (typeof l === "number") reads.add(l);
          }
          for (const a of instr.args ?? []) reads.add(a);
        }
        const writersOnly = instrs
          .filter((i) => i.k === "const" && i.wasm === "f64" && !reads.has(i.dst))
          .map((i) => i.value);
        expect(writersOnly, [], "no writer-only f64 consts (the orphan cleanup ran), got " + JSON.stringify(writersOnly));
      } }],
  ["opt/walker-share-irshape",
    'fn sum(n: i32) -> i64 {\n  let a: Array[f32] = array_new();\n  let mut i = 0;\n  while i < n {\n    a.push(i as f32 * 0.25 - 4.0);\n    i += 1;\n  }\n  let mut s: f32 = 0.0;\n  let mut k = 0;\n  while k < n {\n    s = s + a.get(k) * a.get(n - 1 - k);\n    k += 1;\n  }\n  let bits = s.toBits();\n  let mut b: i64 = bits as i64;\n  if bits < 0 {\n    b += 4294967296;\n  }\n  b\n}\nfn main() -> i32 {\n  let x = sum(64);\n  if x == 0 {\n    return 1;\n  }\n  return 0;\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        // The perf12 computed-fill pre-sizing pass rewrites the fill loop's
        // push into element stores, so the FILL loop now carries its own
        // strength-annotated site (its own walker). This probe's law is the
        // TAP loop's sharing — the two `a.get` sites on `a` walk two
        // registers, not four — so the scan walks the tap loop's body only.
        const sites = [];
        const walk = (instrs) => {
          for (const instr of instrs) {
            if (instr.k === "call" && instr.addrLocal !== undefined) sites.push(instr);
            if (instr.k === "if") walk(instr.then), walk(instr.else);
            if (instr.k === "while") walk(instr.condInstrs), walk(instr.body);
            if (instr.k === "blockScope") walk(instr.body);
          }
        };
        const loops = [];
        const findLoops = (instrs) => {
          for (const instr of instrs) {
            if (instr.k === "while") loops.push(instr);
            if (instr.k === "if") findLoops(instr.then), findLoops(instr.else);
            if (instr.k === "blockScope") findLoops(instr.body);
          }
        };
        for (const fn of ir.funcs) findLoops(fn.body);
        const taps = loops.find((l) => l.body.some((ins) => ins.k === "call" && ins.func.includes("array_get")));
        expect(taps !== undefined, true, "the tap loop is present");
        sites.length = 0;
        walk(taps.condInstrs, sites);
        walk(taps.body, sites);
        expect(sites.length, 4, "four strength-annotated sites in the tap loop (2 taps x 2 arrays)");
        expect(new Set(sites.map((x) => x.addrLocal)).size, 2, "two walkers, not four");
        const offs = sites.map((x) => x.addrOffset ?? 0).sort((a, b) => a - b);
        expect(JSON.stringify(offs), JSON.stringify([0, 0, 4, 4]), "offsets [0,0,4,4] — shared, non-negative");
      } }],
  // The push fast path: a scalar push loop's capacity check + store + length
  // bump expand in place (the perf-attribution lab's third-ranked lever,
  // ~-10% on fir); only a FULL array pays the runtime call, and the grow
  // path stays in the callee. This probe pins the CORRECTNESS half: the
  // firing side and the twin produce identical results with zero leaks, and
  // neither side grows the module's body set (the expansion is in-place, no
  // helper bodies move). No byte pin on purpose: the refused twin must push
  // HEAP values (the expander's own gate — only scalar pushes expand), and a
  // heap-valued twin drags in different runtime machinery, so any code-section
  // gap mixes the type difference with the rewrite. (The expansion's own
  // byte cost is small: fir's two push sites measure +96 bytes.)
  ["opt/push-inline-fires",
    'fn fill(n: i32) -> i64 {\n  let a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i * 3);\n    i += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < n {\n    s += a.get(j) as i64;\n    j += 1;\n  }\n  s\n}\nfn main() -> i32 {\n  let x = fill(100);\n  if x == 0 {\n    return 1;\n  }\n  return 0;\n}\n',
    "OPT",
    { twin:
        'fn fill(n: i32) -> i64 {\n  let a: Array[string] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push("x" + "y");\n    i += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < n {\n    s += a.get(j).len() as i64;\n    j += 1;\n  }\n  s\n}\nfn main() -> i32 {\n  let x = fill(100);\n  if x == 0 {\n    return 1;\n  }\n  return 0;\n}\n',
      maxBodyDelta: 0 }],
  // The SIMD operand-copy fold (coalescing x std/simd): every v128/scalar
  // operand temp is a write-once loadLocal copy the coalescing pass renames
  // onto its producer's dst, so a splat/extract/replace-bearing body keeps
  // ZERO loadLocal instructions and all three SIMD kinds read their
  // operands directly. The enumeration MUST stay mirrored between the
  // pass's two switches (splat/extract read src, replace reads src AND
  // value): a count-without-rename or rename-without-count asymmetry could
  // delete a copy while a read survives — a read of a never-written local —
  // so the probe also pins the soundness invariant over EVERY function of
  // the module (no local is read but never written; params exempt). A red
  // means the fold stopped firing (the copies are back: silent perf rot) or
  // the invariant broke (a deleted copy left a dangling read: miscompile).
  ["opt/simd-coalesce-irshape",
    'fn main() -> i32 {\n  let mut xs: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < 8 {\n    xs.push((i + 1) as f32);\n    i = i + 1;\n  }\n  let s = xs.loadF32x4(0);\n  let m = s.f32x4Mul(s);\n  let one = 2.0f32.f32x4Splat();\n  let a = m.f32x4Add(one);\n  let k = (7).i32x4Splat().i32x4ReplaceLane(1, 9);\n  (a.f32x4ExtractLane(0) + a.f32x4ExtractLane(3)) as i32 + k.i32x4ExtractLane(1)\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const countKinds = (fn) => {
          const counts = {};
          const walk = (instrs) => {
            for (const instr of instrs) {
              counts[instr.k] = (counts[instr.k] ?? 0) + 1;
              if (instr.k === "if") walk(instr.then), walk(instr.else);
              if (instr.k === "while") walk(instr.condInstrs), walk(instr.body);
              if (instr.k === "blockScope") walk(instr.body);
            }
          };
          walk(fn.body);
          return counts;
        };
        const main = ir.funcs.find((f) => f.name === "main");
        const counts = countKinds(main);
        expect(counts.loadLocal, undefined, "no operand copy survives in main");
        expect(counts.simdSplat, 2, "f32 splat + i32 splat present");
        expect(counts.simdReplaceLane, 1, "replace present");
        expect(counts.simdExtractLane, 3, "three extracts present");
        // The soundness invariant, every function: each read local is a
        // param or written somewhere in the same function.
        for (const fn of ir.funcs) {
          const written = new Set(fn.params.map((p) => p.index));
          const reads = [];
          const walk = (instrs) => {
            for (const instr of instrs) {
              const w = instr.dst;
              if (w !== undefined && ["const", "loadStaticString", "loadLocal", "storeLocal", "dup", "binop", "unop", "simdSplat", "simdExtractLane", "simdReplaceLane", "convert", "reinterpret", "convertInt", "enumTag", "loadField", "loadPayload", "concatN", "allocStruct", "allocEnum", "allocClosure", "allocDyn"].includes(instr.k)) written.add(w);
              if (instr.k === "declareLocal") written.add(instr.local);
              if (instr.k === "call" || instr.k === "callIndirect") { if (instr.dst !== undefined) written.add(instr.dst); }
              const note = (l) => { if (l !== undefined) reads.push(l); };
              switch (instr.k) {
                case "loadLocal": case "storeLocal": case "unop": case "convert": case "reinterpret": case "convertInt": case "simdSplat": case "simdExtractLane": note(instr.src); break;
                case "simdReplaceLane": note(instr.src); note(instr.value); break;
                case "declareLocal": note(instr.init); break;
                case "binop": note(instr.lhs); note(instr.rhs); break;
                case "enumTag": case "loadField": case "loadPayload": case "drop": case "dropField": note(instr.local); break;
                case "storeField": note(instr.local); note(instr.src); break;
                case "dupReg": note(instr.reg); break;
                case "dup": note(instr.src); break;
                case "call": for (const a of instr.args) note(a); break;
                case "callIndirect": note(instr.callee); note(instr.slot); for (const a of instr.args) note(a); break;
                case "if": case "while": note(instr.cond); break;
                case "return": note(instr.src); break;
                case "concatN": for (const p of instr.pieces) note(p); break;
                case "allocStruct": for (const f of instr.fields) note(f.src); break;
                case "allocEnum": for (const p of instr.payloads) note(p.src); break;
                case "allocClosure": for (const c of instr.captures) note(c.src); break;
                case "allocDyn": note(instr.payload); break;
                default: break;
              }
              if (instr.k === "if") walk(instr.then), walk(instr.else);
              if (instr.k === "while") walk(instr.condInstrs), walk(instr.body);
              if (instr.k === "blockScope") walk(instr.body);
            }
          };
          walk(fn.body);
          const dangling = [...new Set(reads)].filter((r) => !written.has(r));
          expect(dangling, [], `${fn.name}: no read of a never-written local`);
        }
      } }],
  // The bulk copy rewrite (perf9 lane): the std/image row-copy idiom
  // `cur[x] = inflated[rowStart + 1 + x]` in a bounds-proven loop becomes one
  // `__rho_bytes_copy` call (memory.copy, with the helper keeping the scalar's
  // own order for the one overlap direction memmove would get wrong). This
  // probe pins the byte comparison: the firing side and a semantically
  // identical twin whose copy loop sits behind a parameter bound (its sites
  // keep their checks, so the rewrite refuses and no helper body is included)
  // must run to the same value with zero leaks, the twin keeping the scalar
  // loop makes it the LARGER module (measured gap ~90 bytes; pinned at 40),
  // and the firing side may add exactly one body — the helper itself. A red
  // means the recognizer stopped firing (silent perf rot) or fired on the
  // wrong shape (a miscompile the checksum catches).
  ["opt/bytecopy-fires",
    'fn main() -> i32 {\n  let inflated = Bytes.new();\n  let mut k = 0;\n  while k < 100 {\n    inflated.push(k as byte);\n    k += 1;\n  }\n  let cur = Bytes.new();\n  let mut f = 0;\n  while f < 50 {\n    cur.push(0);\n    f += 1;\n  }\n  let rowBytes = 50;\n  let rowStart = 0;\n  let mut x = 0;\n  while x < rowBytes {\n    cur[x] = inflated[rowStart + 1 + x];\n    x += 1;\n  }\n  let mut bad = 0;\n  let mut j = 0;\n  while j < 50 {\n    if cur[j] as i32 != j + 1 {\n      bad += 1;\n    }\n    j += 1;\n  }\n  return bad;\n}\n',
    "OPT",
    { twin:
        'fn copy(inflated: Bytes, cur: Bytes, rowBytes: i32, rowStart: i32) -> i32 {\n  let mut x = 0;\n  while x < rowBytes {\n    cur[x] = inflated[rowStart + 1 + x];\n    x += 1;\n  }\n  let mut bad = 0;\n  let mut j = 0;\n  while j < rowBytes {\n    if cur[j] as i32 != j + 1 {\n      bad += 1;\n    }\n    j += 1;\n  }\n  bad\n}\nfn main() -> i32 {\n  let inflated = Bytes.new();\n  let mut k = 0;\n  while k < 100 {\n    inflated.push(k as byte);\n    k += 1;\n  }\n  let cur = Bytes.new();\n  let mut f = 0;\n  while f < 50 {\n    cur.push(0);\n    f += 1;\n  }\n  return copy(inflated, cur, 50, 0);\n}\n',
      maxBodyDelta: 1, wantTwinBytesMore: 40 }],
  // The overlap-safety behavior probe: the one direction where memmove and
  // the ascending scalar loop DIFFER — destination window above the source
  // window, overlapping — is exactly the case `__rho_bytes_copy` branches on,
  // reproducing the scalar's byte order (the smear). The firing side here
  // runs the helper's smear branch; the twin is the same self-copy behind a
  // parameter bound (scalar loop with checks, rewrite refused). Both sides
  // must run to the SAME accumulator with zero leaks — a red means the
  // helper's branch law drifted from the scalar twin (a miscompile memmove
  // would hide, since the memmove direction agrees either way).
  ["opt/bytecopy-overlap",
    'fn main() -> i32 {\n  let buf = Bytes.new();\n  let mut k = 0;\n  while k < 64 {\n    buf.push(k as byte);\n    k += 1;\n  }\n  let mut i = 0;\n  while i < 32 {\n    buf[i + 4] = buf[i];\n    i += 1;\n  }\n  let mut acc = 0;\n  let mut j = 0;\n  while j < 64 {\n    acc += buf[j] as i32;\n    j += 1;\n  }\n  return acc;\n}\n',
    "OPT",
    { twin:
        'fn smear(buf: Bytes, n: i32) -> i32 {\n  let mut i = 0;\n  while i < n {\n    buf[i + 4] = buf[i];\n    i += 1;\n  }\n  let mut acc = 0;\n  let mut j = 0;\n  while j < 64 {\n    acc += buf[j] as i32;\n    j += 1;\n  }\n  acc\n}\nfn main() -> i32 {\n  let buf = Bytes.new();\n  let mut k = 0;\n  while k < 64 {\n    buf.push(k as byte);\n    k += 1;\n  }\n  return smear(buf, 32);\n}\n',
      maxBodyDelta: 1, wantTwinBytesMore: 40 }],
  // The bulk-copy fire's IR shape: the rewrite replaces the loop with ONE
  // borrowed runtime call — borrowArgs (receivers and the fill value read
  // without consuming, so rc-insert sees an ordinary borrowed read), five
  // args (dst, src, dst offset, src offset, byte count) — and the function
  // keeps NO scalar byte access in the rewritten loop. A red means the
  // emitted call shape drifted (the borrow law is what the balance verifier
  // and the emitter's dup logic lean on).
  ["opt/bytecopy-irshape",
    'fn main() -> i32 {\n  let inflated = Bytes.new();\n  let mut k = 0;\n  while k < 100 {\n    inflated.push(k as byte);\n    k += 1;\n  }\n  let cur = Bytes.new();\n  let mut f = 0;\n  while f < 50 {\n    cur.push(0);\n    f += 1;\n  }\n  let rowBytes = 50;\n  let rowStart = 0;\n  let mut x = 0;\n  while x < rowBytes {\n    cur[x] = inflated[rowStart + 1 + x];\n    x += 1;\n  }\n  let mut bad = 0;\n  let mut j = 0;\n  while j < 50 {\n    if cur[j] as i32 != j + 1 {\n      bad += 1;\n    }\n    j += 1;\n  }\n  return bad;\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const copies = [];
        const scalar = [];
        const walk = (instrs) => {
          for (const instr of instrs) {
            if (instr.k === "call") {
              if (instr.func === "__rho_bytes_copy") copies.push(instr);
              if (instr.func === "rho_bytes_get_unchecked" || instr.func === "rho_bytes_set_unchecked" || instr.func === "rho_bytes_get" || instr.func === "rho_bytes_set") scalar.push(instr.func);
            }
            if (instr.k === "if") walk(instr.then), walk(instr.else);
            if (instr.k === "while") walk(instr.condInstrs), walk(instr.body);
            if (instr.k === "blockScope") walk(instr.body);
          }
        };
        for (const fn of ir.funcs) walk(fn.body);
        expect(copies.length, 1, "one __rho_bytes_copy call");
        expect(copies[0].borrowArgs, true, "the call borrows its receivers");
        expect(copies[0].args.length, 5, "dst, src, dst offset, src offset, byte count");
        expect(JSON.stringify(scalar), JSON.stringify([]), "no scalar byte access left in the rewritten function");
      } }],

  // The scalar-append fire: `s += "${c}"` (one char piece) lowers to ONE
  // rho_str_concat_char call — no rho_fmt_char, no rho_str_concat in the
  // function — where the generic `s = s + "${c}"` spelling keeps the
  // format-then-concat chain and the fresh one-value string it allocates.
  // Both sides must hash the same 60-char accumulator with zero leaks, and
  // the firing side must not carry MORE runtime bodies (one helper replaces
  // the formatter pair). The work removed is pinned by the irshape probe
  // below (the formatter's absence), not by code bytes: the char helper's
  // UTF-8 ladder is bigger than the formatter body it replaces, so the
  // firing module is bytes-larger while doing strictly less work per append
  // (measured: firing side +99 code bytes, one allocation+drop fewer per
  // appended character).
  ["opt/scalarappend-fires",
    'fn main() -> i32 {\n  let mut s = "";\n  let mut i = 0;\n  while i < 60 {\n    let c: char = (97 + i % 26) as byte as char;\n    s += "${c}";\n    i += 1;\n  }\n  let mut h = 0;\n  for ch in s {\n    h = h * 131 + ch as i32;\n  }\n  return h;\n}\n',
    "OPT",
    { twin:
        'fn main() -> i32 {\n  let mut s = "";\n  let mut i = 0;\n  while i < 60 {\n    let c: char = (97 + i % 26) as byte as char;\n    s = s + "${c}";\n    i += 1;\n  }\n  let mut h = 0;\n  for ch in s {\n    h = h * 131 + ch as i32;\n  }\n  return h;\n}\n',
      maxBodyDelta: 0 }],
  // The append lever's IR shape: the whole function carries ONE
  // rho_str_concat_char call consuming the accumulator, and no formatter
  // call anywhere — the intermediate one-value string is the thing the lever
  // deletes, so a surviving rho_fmt_char means the intercept stopped firing
  // (silent regression back to the old shape).
  ["opt/scalarappend-irshape",
    'fn main() -> i32 {\n  let mut s = "";\n  let mut i = 0;\n  while i < 60 {\n    let c: char = (97 + i % 26) as byte as char;\n    s += "${c}";\n    i += 1;\n  }\n  let mut h = 0;\n  for ch in s {\n    h = h * 131 + ch as i32;\n  }\n  return h;\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const appends = [];
        const fmts = [];
        const walk = (instrs) => {
          for (const instr of instrs) {
            if (instr.k === "call") {
              if (instr.func === "rho_str_concat_char") appends.push(instr);
              if (instr.func.startsWith("rho_fmt_")) fmts.push(instr.func);
            }
            if (instr.k === "if") walk(instr.then), walk(instr.else);
            if (instr.k === "while") walk(instr.condInstrs), walk(instr.body);
            if (instr.k === "blockScope") walk(instr.body);
          }
        };
        for (const fn of ir.funcs) walk(fn.body);
        expect(appends.length, 1, "one rho_str_concat_char call");
        expect(JSON.stringify(fmts), JSON.stringify([]), "no formatter call — no intermediate string");
      } }],
  // The digit twin: an i32 append fires rho_str_concat_i32 (digits formatted
  // straight into the accumulator) against the generic `+` twin, same value.
  ["opt/scalarappend-digit-fires",
    'fn main() -> i32 {\n  let mut s = "";\n  let mut i = 0;\n  while i < 40 {\n    s += "${i % 10}";\n    i += 1;\n  }\n  return s.len();\n}\n',
    "OPT",
    { twin:
        'fn main() -> i32 {\n  let mut s = "";\n  let mut i = 0;\n  while i < 40 {\n    s = s + "${i % 10}";\n    i += 1;\n  }\n  return s.len();\n}\n',
      maxBodyDelta: 0, wantTwinBytesMore: 40 }],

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
  // leak the README's "reusable but never pristine" contract describes — a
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
        expect(recordKind(), 1, "the record stays pending across clean exported calls (only main's prologue clears it)");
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
    'pub fn greet() -> string { "lit-base" + "!" }\npub fn stamp(a: Array[byte]) -> i32 { a.set(0, 77); a.get(0) as i32 + a.len() }\nfn main() -> i32 { 0 }\n',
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
  // plain wasmtime / empty imports" surface the README pins.
  ["interop/library-empty-imports",
    'pub fn add(a: i32, b: i32) -> i32 { a + b }\npub fn shout(s: string) -> string { s + "!" }\n',
    "EMPTY-IMPORTS",
    { exports: ["__rho_live_objects", "add", "memory", "rho_abi_alloc", "rho_abi_free", "shout"],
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

  // std/nn (the unit compiled as a real multi-file project): every probe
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

  // std/nn's training half (the unit compiled as a real multi-file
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
  ["simd/v128-loop-leak-free", 'fn main() -> i32 {\n  let mut xs: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < 32 {\n    xs.push(2.0);\n    i = i + 1;\n  }\n  let n = xs.len();\n  let mut acc = 0.0f32;\n  let mut p = 0;\n  while p < n - 4 {\n    let s = xs.loadF32x4(p);\n    acc = acc + s.f32x4Add(s).f32x4ExtractLane(1);\n    p = p + 1;\n  }\n  let mut q = 0;\n  while q < n - 4 {\n    let s2 = xs.loadF32x4(q);\n    xs.storeF32x4(q, s2.f32x4Mul(s2));\n    q = q + 4;\n  }\n  let k = (7).i32x4Splat().i32x4ReplaceLane(1, 9);\n  let kk = k.i32x4Add(k);\n  let laneSum = kk.i32x4ExtractLane(0) + kk.i32x4ExtractLane(1) + kk.i32x4ExtractLane(3);\n  let accI = acc as i32;\n  let head = xs.get(0) as i32;\n  return accI * 1000 + head * 10 + laneSum;\n}\n', "", 112086],
  ["simd/extern-v128-reject", 'extern "env" fn take(v: V128) -> unit;\nfn main() -> i32 {\n  return 0;\n}\n', "DIAG", { message: "takes a V128 parameter" }],
  // Every heap placement refuses with its own pointed message: a struct
  // field here (the vector never lives behind a pointer).
  ["simd/struct-field-reject", 'struct Lane {\n  v: V128\n}\nfn main() -> i32 {\n  return 0;\n}\n', "DIAG", { message: "field 'v' of struct 'Lane'" }],
  // Array and Bytes window bounds: trap parity with element access — same
  // trap kind, the failing index and the length in the record.
  ["simd/window-trap-record", 'fn main() -> i32 {\n  let mut xs: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < 8 {\n    xs.push(1.0);\n    i = i + 1;\n  }\n  let v = xs.loadF32x4(5);\n  return 0;\n}\n', "TRAP-OOB", [5, 8]],
  // The STORE side of the same law (2026 coverage audit): a checked store
  // past the window end records the identical OOB shape its load twin would.
  ["simd/store-window-trap-record", 'fn main() -> i32 {\n  let mut is: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < 8 {\n    is.push(0);\n    i = i + 1;\n  }\n  is.storeI32x4(6, (9).i32x4Splat());\n  return 0;\n}\n', "TRAP-OOB", [6, 8]],
  // A NEGATIVE window index cannot slip past `idx + width <= len`: the
  // check compares unsigned, so the record carries the signed -2 against
  // the length, exactly like element access.
  ["simd/window-negative-trap", 'fn main() -> i32 {\n  let mut xs: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < 8 {\n    xs.push(1.0);\n    i = i + 1;\n  }\n  let neg = 0 - 2;\n  let v = xs.loadF32x4(neg);\n  return 0;\n}\n', "TRAP-OOB", [-2, 8]],
  // Bytes windows carry NO alignment requirement: a 16-byte window at odd
  // byte indexes (5 and 9) stores and reads back bit-exactly, Unchecked
  // spellings included. 1.5f32 = 0x3FC00000 (little-endian word 1069547520,
  // /1024 = 1044480); 16909060 = 0x01020304. The compose is
  // 1044480 + 16909060 + 1*2 + 16909060 = 34862602.
  ["simd/bytes-unaligned-window", 'fn main() -> i32 {\n  let mut bs = Bytes.new();\n  let mut i = 0;\n  while i < 32 {\n    bs.push(0);\n    i = i + 1;\n  }\n  bs.storeF32x4(5, (1.5f32).f32x4Splat());\n  bs.storeI32x4(9, (16909060).i32x4Splat());\n  let w5 = bs.get(5) + bs.get(6) * 256 + bs.get(7) * 65536 + bs.get(8) * 16777216;\n  let w9 = bs.get(9) + bs.get(10) * 256 + bs.get(11) * 65536 + bs.get(12) * 16777216;\n  let back = bs.loadF32x4(5).f32x4ExtractLane(0);\n  let iback = bs.loadI32x4Unchecked(9).i32x4ExtractLane(3);\n  w5 / 1024 + w9 + back as i32 * 2 + iback\n}\n', "", 34862602],
  // A length NOT a multiple of 4: the fitting tail window (index 2 on len 6)
  // answers identically through both spellings, and both stores land — the
  // Unchecked spelling is the same access minus the check, not a different
  // access. Lane values: window at 2 = [3,4,5,6] (lane 1 = 4, twice -> 8);
  // the unchecked store of 8s at 0 then the checked store of 7s at 2 leave
  // get(1)=8, get(4)=7 -> 8*100 + 15 = 815.
  ["simd/unchecked-tail-parity", 'fn main() -> i32 {\n  let mut xs: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < 6 {\n    xs.push((i + 1) as f32);\n    i = i + 1;\n  }\n  let checked = xs.loadF32x4(2);\n  let unchecked = xs.loadF32x4Unchecked(2);\n  xs.storeF32x4Unchecked(0, (8.0f32).f32x4Splat());\n  xs.storeF32x4(2, (7.0f32).f32x4Splat());\n  let c = checked.f32x4ExtractLane(1) + unchecked.f32x4ExtractLane(1);\n  let written = xs.get(1) + xs.get(4);\n  (c as i32) * 100 + written as i32\n}\n', "", 815],
  // The pub-EXPORT boundary refuses V128 too (E0201's own raise path,
  // distinct from the extern wording E0202 pins above).
  ["simd/pub-export-v128-reject", "pub fn kern(v: V128) -> V128 { return v; }\nfn main() -> i32 {\n  return 0;\n}\n", "DIAG", { message: "takes a V128 parameter" }],
  // ---- std/nn's four-lane walks: the differential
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
  ["nn/elementwise-vector-bits", "STDDEP " + `import "std/nn";

fn lcgValue(seed: i32, i: i32) -> f32 {
  let mut state = seed ^ (i * 2654435761 + 12345);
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
  let out: Array[f32] = Array.new();
  let mut i = 0;
  while i < n {
    out.push(lcgValue(seed, i));
    i += 1;
  }
  out
}

fn asMat(arr: Array[f32], n: i32) -> nn::Matrix {
  match nn::ofShape(1, n, arr) {
    Result::Ok(m) => m,
    Result::Err(_) => nn::Matrix { rows: 1, cols: 1, data: mkArr(1, 7) },
  }
}

fn cellDev(m: nn::Matrix, a: Array[f32], b: Array[f32], which: i32) -> i32 {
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
    match nn::add(ma, mb) {
      Result::Ok(m) => { dev += cellDev(m, a, b, 0); }
      Result::Err(_) => { dev += 1000; }
    }
    match nn::sub(ma, mb) {
      Result::Ok(m) => { dev += cellDev(m, a, b, 1); }
      Result::Err(_) => { dev += 1000; }
    }
    match nn::hadamard(ma, mb) {
      Result::Ok(m) => { dev += cellDev(m, a, b, 2); }
      Result::Err(_) => { dev += 1000; }
    }
    dev += cellDev(nn::scale(ma, 0.7071067811865476), a, b, 3);
    n += 1;
  }
  let big = mkArr(1001, 424242424);
  let b2 = mkArr(1001, 987654321);
  let m = asMat(big, 1001);
  let mb = asMat(b2, 1001);
  match nn::add(m, mb) {
    Result::Ok(added) => {
      let mut i = 0;
      while i < 1001 {
        if added.data[i].toBits() != (big[i] + b2[i]).toBits() { dev += 1; }
        i += 1;
      }
    }
    Result::Err(_) => { dev += 1000; }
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
  ["nn/sgd-step-vector-bits", "STDDEP " + `import "std/nn";

fn lcgValue(seed: i32, i: i32) -> f32 {
  let mut state = seed ^ (i * 2654435761 + 12345);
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
  let out: Array[f32] = Array.new();
  let mut i = 0;
  while i < n {
    out.push(lcgValue(seed, i));
    i += 1;
  }
  out
}

fn asMat(arr: Array[f32], n: i32) -> nn::Matrix {
  match nn::ofShape(1, n, arr) {
    Result::Ok(m) => m,
    Result::Err(_) => nn::Matrix { rows: 1, cols: 1, data: mkArr(1, 7) },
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
  match nn::sgdStep(p, pg, lr) {
    Result::Ok(out) => {
      let mut i = 0;
      while i < n {
        if out.data[i].toBits() != (a[i] - lr * g[i]).toBits() { dev += 1; }
        i += 1;
      }
    }
    Result::Err(_) => { dev += 1000; }
  }
  match nn::sgdMomentumStep(p, pg, pv, lr, mu) {
    Result::Ok(pair) => {
      let (nextP, nextV) = pair;
      let mut i = 0;
      while i < n {
        let vel = mu * v[i] + g[i];
        if nextV.data[i].toBits() != vel.toBits() { dev += 1; }
        if nextP.data[i].toBits() != (a[i] - lr * vel).toBits() { dev += 1; }
        i += 1;
      }
    }
    Result::Err(_) => { dev += 1000; }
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
  let first = nn::sgdMomentumStep(asMat(a, 1001), asMat(g, 1001), asMat(v, 1001), 0.01, 0.9);
  let second = nn::sgdMomentumStep(asMat(a, 1001), asMat(g, 1001), asMat(v, 1001), 0.01, 0.9);
  match first {
    Result::Ok(f) => {
      match second {
        Result::Ok(s2) => {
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
        Result::Err(_) => { dev += 1000; }
      }
    }
    Result::Err(_) => { dev += 1000; }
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
  ["nn/densebackward-db-vector-bits", "STDDEP " + `import "std/nn";

fn lcgValue(seed: i32, i: i32) -> f32 {
  let mut state = seed ^ (i * 2654435761 + 12345);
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
  let out: Array[f32] = Array.new();
  let mut i = 0;
  while i < n {
    out.push(lcgValue(seed, i));
    i += 1;
  }
  out
}

fn asMat(arr: Array[f32], rows: i32, cols: i32) -> nn::Matrix {
  match nn::ofShape(rows, cols, arr) {
    Result::Ok(m) => m,
    Result::Err(_) => nn::Matrix { rows: 1, cols: 1, data: mkArr(1, 7) },
  }
}

fn dbDev(inRows: i32, inCols: i32, outCols: i32, seedBase: i32) -> i32 {
  let input = asMat(mkArr(inRows * inCols, seedBase), inRows, inCols);
  let weights = asMat(mkArr(inCols * outCols, seedBase + 1), inCols, outCols);
  let gradOut = asMat(mkArr(inRows * outCols, seedBase + 2), inRows, outCols);
  let mut dev = 0;
  match nn::denseBackward(input, weights, gradOut) {
    Result::Ok(triple) => {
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
    Result::Err(_) => { dev += 1000; }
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
  let mut f = fmt::spec();
  f.prec = 2;
  println(fmt::f64(0 - 0.001, f));
  println(fmt::fixed(0 - 0.001, 2));
  println(fmt::f64(0 - 1.5, f));
  println(fmt::fixed(0 - 1.5, 2));
  println(fmt::fixed(0 - 0.5, 0));
  println(fmt::fixed(0 - 0.4, 0));
  println(fmt::fixed(0.0, 2));
  println(fmt::fixed(0.0 * -1.0, 2));
  println(fmt::fixed(1234.5678, 2));
  println(fmt::fixed(1e21, 2));
  println(fmt::fixed(3.14159, 0));
  println(fmt::fixed(0.5, 27));
  println(fmt::fixed(0.0 / 0.0, 2));
  println(fmt::fixed(1.0 / 0.0, 2));
  println(fmt::fixed(-1.0 / 0.0, 2));
  0
}
`, "-0.00\n0.00\n-1.50\n-1.50\n-1\n0\n0.00\n0.00\n1234.57\n1000000000000000000000.00\n3\n0.500000000000000000000000000\nnan\ninf\n-inf\n", 0],

  // std/text 1.5's signature law, end to end: the ASCII predicates take
  // `char`, and the byte-scanner shape std/json and demo/tools/rholex use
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
  let b = Bytes.new();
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
    let c = bytesio::peek(b, i) as byte as char;
    if text::isAsciiDigit(c) { dg += "1"; } else { dg += "0"; }
    if text::isAsciiAlpha(c) { al += "1"; } else { al += "0"; }
    if text::isAsciiHex(c) { hx += "1"; } else { hx += "0"; }
    if text::isAsciiWhitespace(c) { ws += "1"; } else { ws += "0"; }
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
    let c = bytesio::peek(b, i) as byte as char;
    if text::isAsciiUpper(c) { up += "1"; } else { up += "0"; }
    if text::isAsciiLower(c) { lo += "1"; } else { lo += "0"; }
    if text::isAsciiAlnum(c) { an += "1"; } else { an += "0"; }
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
    if text::isAsciiDigit(c) { sd += "1"; } else { sd += "0"; }
    if text::isAsciiAlpha(c) { sa += "1"; } else { sa += "0"; }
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
  println(text::join(text::lineBreaks(paragraph, 10, fn(s) => s.charsCount()), "|"));
  // The termination law: a width smaller than one CJK character answers
  // the characters, never an infinite loop, chunks may exceed maxWidth.
  println(text::join(text::lineBreaks(paragraph, 3, fn(s) => s.charsCount()), "|"));
  0
}
`, "rho はコンパイラ|で wasm を出力|する\nrho|はコン|パイラ|で|wasm|を出力|する\n", 0],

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

fn at(r: Result[i32, parse::ParseErr]) -> string {
  match r {
    Result::Ok(v) => "ok \${v}",
    Result::Err(e) => "\${e.msg}@\${e.pos}",
  }
}

fn at64(r: Result[i64, parse::ParseErr]) -> string {
  match r {
    Result::Ok(v) => "ok \${v}",
    Result::Err(e) => "\${e.msg}@\${e.pos}",
  }
}

fn main() -> i32 {
  // Shape baseline: the offending character's index.
  println(at(parse::parseI32("12x")));
  // Range errors name the digit that crossed the limit.
  println(at(parse::parseI32("2147483648")));
  println(at(parse::parseI32("-2147483649")));
  println(at(parse::parseI32In("-80000001", 16)));
  println(at64(parse::parseI64("9223372036854775808")));
  println(at64(parse::parseI64("-9223372036854775809")));
  println(at64(parse::parseI64In("ffffffffffffffff", 16)));
  // Mid-run overflow: the scan stops at the crossing digit; the digits
  // after it, and any junk following them, are never examined.
  println(at64(parse::parseI64("99999999999999999999")));
  println(at64(parse::parseI64("99999999999999999999x")));
  // Shape errors keep their positions.
  println(at(parse::parseI32("")));
  println(at(parse::parseI32("+")));
  println(at(parse::parseI32In("ffg", 16)));
  // Float overflow is a value, not an error: no pos exists.
  match parse::parseF64("1e999") {
    Result::Ok(v) => println("ok \${v}"),
    Result::Err(e) => println("err \${e.msg}@\${e.pos}"),
  }
  // The leak-law churn: a corpus through the whole conversion surface.
  let corpus: Array[string] = Array.new();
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
      if !parse::parseI32(corpus[k]).isOk() {
        hits += 1;
      }
      if !parse::parseI64(corpus[k]).isOk() {
        hits += 1;
      }
      hits += match parse::parseF64(corpus[k]) {
        Result::Ok(v) => {
          if v > 1e308 {
            1
          } else {
            0
          }
        },
        Result::Err(_) => 0,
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
  // restored, the cross-render byte-equality against std/svg's own
  // renderer, the determinism replay, 16 positioned refusals), the
  // golden checksum line per design (PNG bytes/crc32/xxh64 + the SVG
  // twin's size/checksum), and the site driver's @@-marked base64 PNGs
  // the landing page embeds — each compiled as a real multi-file
  // project, each leak-free.
  ["imgkit/pipeline-law", "SHOWCASE imgkit pipeline_api", "A.quant ok\nA.combine-id ok\nA.combine ok\nA.blend-id ok\nA.blend ok\nA.lerp ok\nA.mid ok\nA.pixel ok\nT.rot-square ok\nT.rot-90 ok\nT.scale ok\nT.trans ok\nT.compose ok\nZ.cover ok\nZ.blend ok\nG.exact ok\nG.dir ok\nW.nonzero ok\nW.evenodd ok\nW.seam ok\nE.area ok\nE.shape ok\nS.band ok\nS.cap ok\nCR true\nDET true\nR.layer a shape needs a layer above it (write 'layer' first) @19 L2\nR.head the scene starts with 'canvas W H', not 'layer' @0 L1\nR.op op out of range (0..1) @54 L3\nR.dup duplicate attribute 'fill' @51 L3\nR.attr unknown attribute 'fills' (a shape's attrs: fill op rule rot scale trans stroke cap join limit) @38 L3\nR.line unknown line 'circle' (the scene's lines: canvas layer rect ellipse ngon star poly line) @25 L3\nR.hex bad fill: a color is #rgb or #rrggbb @46 L3\nR.openfill an open line takes no fill (a closed path fills nothing) @25 L3\nR.nothing a shape paints nothing: give it 'fill' or 'stroke' @25 L3\nR.ngon ngon n must be at least 3 @36 L3\nR.canvas2 canvas twice (one scene, one canvas) @19 L2\nR.num 'abc' is not a number @30 L3\nR.pair poly wants at least 3 x,y points @30 L3\nR.strokegrad a stroke takes a solid color (the svg subset strokes no gradients) @47 L3\nR.empty the scene has no canvas (start with 'canvas W H') @0 L1\nR.positive rect w and h must be positive @34 L3\n", 0],
  ["imgkit/golden-png-bytes", "SHOWCASE imgkit golden_png", "nightlaunch png=5057 crc=10555e1b xxh=5c0294d549c27544 svg=13858 scrc=8acbdbd3\ndunes png=4513 crc=ac88adbd xxh=8259bda3569d6999 svg=2456 scrc=f0af0f70\norbit png=13289 crc=b3981a5b xxh=d54e779a50dc4a03 svg=5577 scrc=0cc6767d\nkitcard png=4286 crc=ffbbc49f xxh=e1742a0fd1685cf0 svg=3626 scrc=6e66e1e9\n", 0],
  ["imgkit/site-art-no-leak", "SHOWCASE imgkit site_art", "@@nightlaunch 480x680\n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\n@@dunes 640x400\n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\n@@orbit 512x512\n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\n@@kitcard 480x320\niVBORw0KGgoAAAANSUhEUgAAAeAAAAFACAIAAADrqjgsAAAQhUlEQVR4Ae3cyZIc13WAYT8IA2MD6NDONj3IlGHYsmyJEicRJMUJHESR4gCO4iTOFCnJg0y/gB6CW7+EN954y/DCC2/MCO+dXUUkCp3VndWZee85VflFfBstUMmre+8fJ6q78w/+73//G4CEBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZISaICkBBogKYEGSEqgAZJKF+jb9q4AhAgPoEADrBceQIEGWC88gAINsF54ALMHGoAlgQZISqABkhJogKQEGiApgQZISqABkhJogKQEGiApgQZISqABkhJogKQEGiApgQZISqABkhJogKQEGiApgQZISqABkhJogKQEGiApgQZISqABkhJogKQEGiApgQZISqABkhJogKQEGiApgQZISqABkhJogKQEGiApgQZISqABkhJogKQEGiApgQZISqABkhJogKQEGiApgQZISqABkhJogKTSBfp//us/toJV5GEVecxhFTUJtINoFSlYRR7hGWwJtINoFSlYRR7hGWwJtINoFSlYRR7hGWwJtINoFSlYRR7hGWwJtINoFSlYRR7hGWwJtINoFSlYRR7hGWwJtINoFSdz/Y5rjW1fxW7sRcgqatrWQH919fIhqbYw/ITlXMXXX97e2PZVCPTMV1HTVga6W+ejOIhJVrFM86ptXMWSQM98FTXteKDLVXsOB3Gqp3TrPG2ja+7Fss4lGu1E5RGewdYcAz1JtedwEMd//lFpnjbTNfdiZwJ9296VxuQfO4d7UZNAD6z2HA7imE/eJM1TZbrmXgh0qlUUEp7BlkAPbPQcDuKwzzxpmsdnutperNZ58kbXPFHLOpdo9BzuRU0CnTfQF9995+Lbb114880Lr79x4dXXL7z86t6Lr+w9f33vuZfO/+yFnNdpTJ0HN7paFHYj0Kt1nrzR1VZRVHgGWwKdK9CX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\n", 0],

  // ---- the probe-less std units: one probe per unit, each pinning the ----
  // ---- unit header's stated laws through the real pipeline. The 557  ----
  // ---- probes above covered 29 of the 45 std units; these close the  ----
  // ---- gap for csv, ini, hex, bigint, bits, bitset, deque, omap,     ----
  // ---- pqueue, props, sort, test, time, wav, clock, bench and simd.  ----

  // std/csv's RFC 4180 grammar law: a quoted field holds commas, newlines
  // and "" escapes; a blank line is a record with one empty field; a
  // trailing comma promises an empty final field; the BOM is skipped with
  // byte offsets still counting from the document start; and the strict
  // errors — a quote inside an unquoted field, garbage after a closing
  // quote, an unterminated field, a record deviating from the header's
  // field count — come back positioned (line/col, the row named), never as
  // a trap. The writer re-emits the canonical form; the whole plan walk is
  // leak-free at 200 rounds.
  ["std-law/csv-quoted-grammar", "STDDEP " + `import "std/csv";

fn doc(s: string) -> Bytes {
  let b = Bytes.new();
  for c in s {
    b.push(c as i32);
  }
  b
}

fn field(src: Bytes, p: csv::CsvPlan, r: i32, f: i32) -> string {
  match string::from_bytes(csv::fieldBytes(src, p, r, f)) {
    Some(s) => s,
    None => "?",
  }
}

fn show(b: Bytes) -> string {
  match string::from_bytes(b) {
    Some(s) => s,
    None => "?",
  }
}

fn main() -> i32 {
  // A quoted field carries a comma, an escaped quote and a newline; the
  // record after it stays aligned.
  let quoted = doc("a,\\"b,c\\"\\"x\\nl\\",d\\n1,2,3\\n");
  match csv::parse(quoted) {
    Result::Ok(p) => {
      if csv::recordCount(p) != 2 { return 1; }
      if csv::fieldCount(p, 0) != 3 { return 2; }
      if field(quoted, p, 0, 0) != "a" { return 3; }
      if field(quoted, p, 0, 1) != "b,c\\"x\\nl" { return 4; }
      if field(quoted, p, 0, 2) != "d" { return 5; }
      if field(quoted, p, 1, 2) != "3" { return 6; }
      // The writer re-emits the canonical quoting of the same document.
      if show(csv::writeCsv(quoted, p)) != "a,\\"b,c\\"\\"x\\nl\\",d\\n1,2,3\\n" { return 7; }
    },
    Result::Err(_) => { return 8; },
  }
  // A blank line between records is a record with one empty field.
  let blank = doc("a\\n\\n1\\n");
  match csv::parse(blank) {
    Result::Ok(p) => {
      if csv::recordCount(p) != 3 || csv::fieldCount(p, 1) != 1 { return 9; }
      if field(blank, p, 1, 0) != "" { return 10; }
    },
    Result::Err(_) => { return 11; },
  }
  // A trailing comma ends the record with an empty final field; empty
  // input parses to zero records.
  let trail = doc("a,b\\n1,\\n");
  match csv::parse(trail) {
    Result::Ok(p) => {
      if csv::recordCount(p) != 2 || csv::fieldCount(p, 1) != 2 { return 12; }
      if field(trail, p, 1, 1) != "" { return 13; }
    },
    Result::Err(_) => { return 14; },
  }
  match csv::parse(doc("")) {
    Result::Ok(p) => { if csv::recordCount(p) != 0 { return 15; } },
    Result::Err(_) => { return 16; },
  }
  // The BOM is skipped and the byte offsets still count from the document
  // start — fieldBytes answers through the mark (the mark itself pushed
  // as its three real bytes).
  let bom = Bytes.new();
  bom.push(0xEF);
  bom.push(0xBB);
  bom.push(0xBF);
  for c in "a,b\\n1,2\\n" {
    bom.push(c as i32);
  }
  match csv::parse(bom) {
    Result::Ok(p) => {
      if csv::recordCount(p) != 2 { return 17; }
      if field(bom, p, 0, 0) != "a" || field(bom, p, 1, 1) != "2" { return 18; }
    },
    Result::Err(_) => { return 19; },
  }
  // STRICTNESS: a quote inside an unquoted field, garbage after a closing
  // quote, an unterminated field — each a positioned error, never a trap.
  match csv::parse(doc("a,b\\"c\\n")) {
    Result::Ok(_) => { return 20; },
    Result::Err(e) => {
      if e.msg != "unexpected '\\"' in unquoted field" || e.line != 1 || e.col != 4 { return 21; }
    },
  }
  match csv::parse(doc("a,\\"x\\"y\\n")) {
    Result::Ok(_) => { return 22; },
    Result::Err(e) => {
      if e.msg != "unexpected text after closing quote" || e.col != 6 { return 23; }
    },
  }
  match csv::parse(doc("a,\\"x\\n")) {
    Result::Ok(_) => { return 24; },
    Result::Err(e) => {
      if e.msg != "unterminated quoted field" || e.line != 1 || e.col != 3 { return 25; }
    },
  }
  // A record deviating from the header's field count is an error NAMING
  // ITS ROW (complete-document-or-nothing for a caller that prints on Ok).
  match csv::parse(doc("a,b\\n1\\n")) {
    Result::Ok(_) => { return 26; },
    Result::Err(e) => {
      if e.msg != "row 2 has 1 fields, header has 2" || e.line != 2 || e.col != 1 { return 27; }
    },
  }
  // The churn law: 200 parse/field/writer rounds end leak-free.
  let mut i = 0;
  while i < 200 {
    match csv::parse(quoted) {
      Result::Ok(p) => {
        if field(quoted, p, 0, 1) != "b,c\\"x\\nl" { return 28; }
        if show(csv::writeCsv(quoted, p)) != "a,\\"b,c\\"\\"x\\nl\\",d\\n1,2,3\\n" { return 29; }
      },
      Result::Err(_) => { return 30; },
    }
    i += 1;
  }
  0
}
`, "", 0],

  // std/ini's plan law: keys before any section land under "" (first);
  // a duplicate key keeps its FIRST position and takes the LAST value;
  // a reopened section merges into its first position; a double-quoted
  // value unescapes \\n while a single-quoted one keeps the backslash as
  // literal data; and writeIni re-quotes what would not survive (a value
  // starting with ';'), so the document round-trips. Malformed lines
  // answer positioned IniErrs.
  ["std-law/ini-dup-key-quoting", "STDDEP " + `import "std/ini";

fn cat(b: Bytes, s: string) {
  for c in s {
    b.push(c as i32);
  }
}

fn show(b: Bytes) -> string {
  match string::from_bytes(b) {
    Some(s) => s,
    None => "?",
  }
}

fn iniDoc() -> Bytes {
  let b = Bytes.new();
  cat(b, "top = before\\n");
  cat(b, "[one]\\n");
  cat(b, "k = first\\n");
  cat(b, "path = 'C:");
  b.push(0x5C);
  cat(b, "raw'\\n");
  cat(b, "[one]\\n");
  cat(b, "k = last\\n");
  cat(b, "cmd = \\";x\\"\\n");
  cat(b, "[two]\\n");
  cat(b, "msg = \\"a");
  b.push(0x5C);
  cat(b, "nb\\"\\n");
  b
}

fn main() -> i32 {
  let src = iniDoc();
  match ini::parse(src) {
    Result::Ok(p) => {
      // Three sections: "" (keys before any header land there, first),
      // then one, then two.
      if p.secNameStart.len() != 3 { return 1; }
      if p.secItems[0].len() != 1 { return 2; }
      if show(ini::keyBytes(src, p, 0, 0)) != "top" { return 3; }
      if show(ini::valueBytes(src, p, 0, 0)) != "before" { return 4; }
      // The reopened section merged into its first position; the
      // duplicate key kept its FIRST slot and took the LAST value.
      if p.secItems[1].len() != 3 { return 5; }
      if show(ini::keyBytes(src, p, 1, 0)) != "k" { return 6; }
      if show(ini::valueBytes(src, p, 1, 0)) != "last" { return 7; }
      // Single quotes: no escape processing, the backslash is data.
      let raw = ini::valueBytes(src, p, 1, 1);
      if raw.len() != 6 || raw[2] != 0x5C { return 8; }
      if show(ini::keyBytes(src, p, 1, 1)) != "path" { return 9; }
      if show(ini::keyBytes(src, p, 1, 2)) != "cmd" { return 10; }
      let semi = ini::valueBytes(src, p, 1, 2);
      if semi.len() != 2 || semi[0] != 0x3B { return 11; }
      // The double-quoted \\n unescaped to one real newline byte.
      let msg = ini::valueBytes(src, p, 2, 0);
      if msg.len() != 3 || msg[1] != 0x0A { return 12; }
      // writeIni re-quotes what would not survive: the ';' value comes
      // back double-quoted, and the whole document round-trips.
      let out = ini::writeIni(src, p);
      let mut sawQuotedSemi = false;
      let mut i = 0;
      while i + 1 < out.len() {
        if out[i] == 0x22 && out[i + 1] == 0x3B {
          sawQuotedSemi = true;
        }
        i += 1;
      }
      if !sawQuotedSemi { return 13; }
      match ini::parse(out) {
        Result::Ok(p2) => {
          if show(ini::valueBytes(out, p2, 1, 0)) != "last" { return 14; }
          if show(ini::valueBytes(out, p2, 1, 2)) != ";x" { return 15; }
          let m2 = ini::valueBytes(out, p2, 2, 0);
          if m2.len() != 3 || m2[1] != 0x0A { return 16; }
        },
        Result::Err(_) => { return 17; },
      }
    },
    Result::Err(_) => { return 18; },
  }
  // Malformed lines answer positioned errors: a line with no '=', text
  // after a closing quote, an empty section name.
  match ini::parse("justkey\\n".intoBytes()) {
    Result::Ok(_) => { return 19; },
    Result::Err(e) => {
      if e.msg != "expected '='" || e.line != 1 { return 20; }
    },
  }
  match ini::parse("a = \\"x\\" y\\n".intoBytes()) {
    Result::Ok(_) => { return 21; },
    Result::Err(e) => {
      if e.msg != "unexpected text after value" { return 22; }
    },
  }
  match ini::parse("[]\\n".intoBytes()) {
    Result::Ok(_) => { return 23; },
    Result::Err(e) => {
      if e.msg != "empty section name" { return 24; }
    },
  }
  // The churn law: 200 parse/access rounds end leak-free.
  let mut i = 0;
  while i < 200 {
    match ini::parse(src) {
      Result::Ok(p) => {
        if show(ini::valueBytes(src, p, 1, 0)) != "last" { return 25; }
      },
      Result::Err(_) => { return 26; },
    }
    i += 1;
  }
  0
}
`, "", 0],

  // std/hex's encoding law: two digits per byte, MSB nibble first, lower
  // (default) or upper; encodeStr hexes the string's UTF-8 bytes so both
  // entry points answer identically; decoding is STRICT — either case per
  // digit mixed freely, odd length an error at charsCount, a bad digit an
  // error at its own index, no prefixes or whitespace — and the empty
  // input round-trips both ways, 200 rounds leak-free.
  ["std-law/hex-strict-decode", "STDDEP " + `import "std/hex";

fn pushAll(b: Bytes, vals: Array[i32]) {
  for v in vals {
    b.push(v);
  }
}

fn main() -> i32 {
  let mut b = Bytes.new();
  pushAll(b, [0x00, 0xDE, 0xAD, 0xBE, 0xEF, 0xFF]);
  if hex::encode(b, false) != "00deadbeefff" { return 1; }
  if hex::encode(b, true) != "00DEADBEEFFF" { return 2; }
  // encodeStr hexes the UTF-8 bytes: same text, same answer either way.
  if hex::encodeStr("héllo", false) != hex::encode("héllo".intoBytes(), false) { return 3; }
  if hex::encodeStr("é", false) != "c3a9" { return 4; }
  // Decoding accepts either case per digit, mixed freely.
  match hex::decode("Ff0a") {
    Result::Ok(d) => {
      if d.len() != 2 || d[0] != 0xFF || d[1] != 0x0A { return 5; }
    },
    Result::Err(_) => { return 6; },
  }
  // Odd length fails at charsCount — where the missing digit would sit.
  match hex::decode("abc") {
    Result::Ok(_) => { return 7; },
    Result::Err(e) => {
      if e.msg != "odd length" || e.pos != 3 { return 8; }
    },
  }
  // A non-hex digit fails at its own character index.
  match hex::decode("zz") {
    Result::Ok(_) => { return 9; },
    Result::Err(e) => {
      if e.msg != "invalid hex digit" || e.pos != 0 { return 10; }
    },
  }
  // The invalid digit needs an even length (odd length answers first,
  // at charsCount): the space at index 2 is the offender.
  match hex::decode("aa z") {
    Result::Ok(_) => { return 11; },
    Result::Err(e) => {
      if e.msg != "invalid hex digit" || e.pos != 2 { return 12; }
    },
  }
  // The digit table: both sides of every range, either case; the
  // characters just outside answer -1.
  if hex::digitVal('0' as i32) != 0 || hex::digitVal('9' as i32) != 9 { return 13; }
  if hex::digitVal('A' as i32) != 10 || hex::digitVal('F' as i32) != 15 { return 14; }
  if hex::digitVal('a' as i32) != 10 || hex::digitVal('f' as i32) != 15 { return 15; }
  if hex::digitVal('g' as i32) != -1 || hex::digitVal('/' as i32) != -1 || hex::digitVal(':' as i32) != -1 { return 16; }
  // The whole literal only: "0x" prefixes fail like any bad digit.
  match hex::decode("0xFF") {
    Result::Ok(_) => { return 17; },
    Result::Err(e) => {
      if e.pos != 1 { return 18; }
    },
  }
  // Round trips in both directions, empty included, under churn.
  let mut i = 0;
  while i < 200 {
    let s = hex::encode(b, i % 2 == 0);
    match hex::decode(s) {
      Result::Ok(back) => {
        if back != b { return 19; }
      },
      Result::Err(_) => { return 20; },
    }
    i += 1;
  }
  if hex::encode(Bytes.new(), false) != "" { return 21; }
  match hex::decode("") {
    Result::Ok(d) => { if d.len() != 0 { return 22; } },
    Result::Err(_) => { return 23; },
  }
  0
}
`, "", 0],

  // std/bigint's magnitude law: zero IS the empty array (and
  // fromI64 of a negative lands on it); compare orders by VALUE, not
  // limb count; add/sub carry every bit at any size; sub below zero
  // answers the zero magnitude (magnitudes cannot go negative); the
  // decimal conversions are exact both ways and strict on parse;
  // divmodSmall out of its domain answers (zero, 0); toI64 answers None
  // past i64 — and none of it ever traps.
  ["std-law/bigint-magnitude-laws", "STDDEP " + `import "std/bigint";

fn main() -> i32 {
  // Zero is the empty array; a negative i64 yields the zero magnitude.
  if bigint::fromI64(0).len() != 0 { return 1; }
  if bigint::fromI64(-5).len() != 0 { return 2; }
  // Value order over limb count: 1 < 2^100 even though 2^100 has the
  // longer array.
  let one = bigint::fromI64(1);
  let big = bigint::pow2(100);
  if bigint::compare(one, big) != -1 { return 3; }
  if bigint::compare(big, one) != 1 { return 4; }
  if bigint::compare(big, big) != 0 { return 5; }
  // 2^100 exact — a value no i64 can hold.
  if bigint::toDecimalString(big) != "1267650600228229401496703205376" { return 6; }
  // add carries every bit: 2^100 + 2^100 IS 2^101.
  if bigint::compare(bigint::add(big, big), bigint::pow2(101)) != 0 { return 7; }
  // sub below zero answers the ZERO magnitude; a - a trims to it too.
  if bigint::sub(one, big).len() != 0 { return 8; }
  if bigint::sub(big, big).len() != 0 { return 9; }
  // mul carries every bit: 20! exact through the loop.
  let mut f = one;
  let mut k = 2;
  while k <= 20 {
    f = bigint::mul(f, bigint::fromI64(k as i64));
    k += 1;
  }
  if bigint::toDecimalString(f) != "2432902008176640000" { return 10; }
  // fromDecimalString round-trips and refuses non-decimal text.
  match bigint::fromDecimalString("2432902008176640000") {
    Some(v) => {
      if bigint::toDecimalString(v) != "2432902008176640000" { return 11; }
    },
    None => { return 12; },
  }
  match bigint::fromDecimalString("12x3") {
    Some(_) => { return 13; },
    None => {},
  }
  // divmodSmall: 2^100 / 10 floor with remainder 6, quotient exact.
  let dm = bigint::divmodSmall(big, 10i64);
  if dm.1 != 6 { return 14; }
  if bigint::toDecimalString(dm.0) != "126765060022822940149670320537" { return 15; }
  // Out of the divisor domain: (zero, 0), never a trap.
  let bad = bigint::divmodSmall(big, 0i64);
  if bad.0.len() != 0 || bad.1 != 0 { return 16; }
  // toI64 answers None past i64, Some inside it.
  match bigint::toI64(big) {
    Some(_) => { return 17; },
    None => {},
  }
  match bigint::toI64(f) {
    Some(v) => { if v != 2432902008176640000 { return 18; } },
    None => { return 19; },
  }
  // Churn: 200 doublings ride to 2^200 — beyond any machine word, still
  // exact — and the run ends leak-free.
  let mut acc = one;
  let mut i = 0;
  while i < 200 {
    acc = bigint::mul(acc, bigint::fromI64(2));
    i += 1;
  }
  if bigint::compare(acc, bigint::pow2(200)) != 0 { return 20; }
  0
}
`, "", 0],

  // std/bits' bit-order law: MSB-first walks bit 7 first and flush
  // zero-pads the LOW bits of the final byte; LSB-first walks bit 0
  // first and pads the HIGH bits; putBits writes v's LOW n bits (the
  // mask law, n = 0 writes nothing); a wide put produces exactly the
  // one-bit-at-a-time sequence; 33..64-bit fields ride the 64-bit
  // spellings; and a read past the end — or at a negative cursor —
  // fails "exhausted" at the cursor it was asked at, never a trap.
  ["std-law/bits-msb-lsb-orders", "STDDEP " + `import "std/bits";

fn main() -> i32 {
  // MSB-first: 101 then 11111111 packs as A0 FF.
  let w2 = bits::putBitsMSB(bits::putBitsMSB(bits::writerMSB(), 5, 3), 255, 8);
  if bits::bitTell(w2) != 11 { return 1; }
  let out = bits::flushBits(w2);
  if out.len() != 2 || out[0] != 0xBF || out[1] != 0xE0 { return 2; }
  // Reading walks the same order, cursor advancing with the value.
  match bits::readBitsMSB(out, 0, 3) {
    Result::Ok(t) => {
      if t.0 != 5 || t.1 != 3 { return 3; }
    },
    Result::Err(_) => { return 4; },
  }
  match bits::readBitsMSB(out, 3, 8) {
    Result::Ok(t) => {
      if t.0 != 255 || t.1 != 11 { return 5; }
    },
    Result::Err(_) => { return 6; },
  }
  // LSB-first: the same value lands mirrored, flush pads the HIGH bits.
  let lout = bits::flushBits(bits::putBitsLSB(bits::writerLSB(), 5, 3));
  if lout.len() != 1 || lout[0] != 0x05 { return 7; }
  match bits::readBitsLSB(lout, 0, 3) {
    Result::Ok(t) => {
      if t.0 != 5 { return 8; }
    },
    Result::Err(_) => { return 9; },
  }
  // The mask law: only v's low 4 bits reach the buffer (0xDF -> F0).
  let mout = bits::flushBits(bits::putBitsMSB(bits::writerMSB(), 0xDF, 4));
  if mout.len() != 1 || mout[0] != 0xF0 { return 10; }
  // n = 0 writes nothing at all.
  let z = bits::putBitsMSB(bits::writerMSB(), 255, 0);
  if bits::bitTell(z) != 0 || bits::flushBits(z).len() != 0 { return 11; }
  // A 12-bit put IS the one-bit-at-a-time sequence (the spill law).
  let wout = bits::flushBits(bits::putBitsMSB(bits::writerMSB(), 0x9DE, 12));
  if wout.len() != 2 || wout[0] != 0x9D || wout[1] != 0xE0 { return 12; }
  let mut bitByBit = bits::writerMSB();
  let mut k = 11;
  while k >= 0 {
    bitByBit = bits::putBitsMSB(bitByBit, (0x9DE >> k) & 1, 1);
    k -= 1;
  }
  let bout = bits::flushBits(bitByBit);
  if bout.len() != 2 || bout[0] != wout[0] || bout[1] != wout[1] { return 13; }
  // 33..64 bits ride the 64-bit spellings, masked to their width.
  let qout = bits::flushBits(bits::putBits64MSB(bits::writerMSB(), 0x123456789Ai64, 36));
  if qout.len() != 5 { return 14; }
  match bits::readBits64MSB(qout, 0, 36) {
    Result::Ok(t) => {
      if t.0 != 0x23456789Ai64 || t.1 != 36 { return 15; }
    },
    Result::Err(_) => { return 16; },
  }
  match bits::readBitsMSB(qout, 0, 32) {
    Result::Ok(t) => {
      if t.0 != 0x23456789 { return 17; }
    },
    Result::Err(_) => { return 18; },
  }
  // No function traps: a read past the end — or at a negative cursor —
  // fails "exhausted" at the bitPos it was asked at.
  match bits::readBitsMSB(out, 16, 1) {
    Result::Ok(_) => { return 19; },
    Result::Err(e) => {
      if e.msg != "exhausted" || e.pos != 16 { return 20; }
    },
  }
  match bits::readBitsMSB(out, -1, 1) {
    Result::Ok(_) => { return 21; },
    Result::Err(e) => {
      if e.msg != "exhausted" { return 22; }
    },
  }
  // The helpers: remaining bits to the buffer end, next byte boundary.
  if bits::bitRemaining(qout, 5) != 35 { return 23; }
  if bits::bitsAlign(5) != 8 || bits::bitsAlign(8) != 8 { return 24; }
  // Churn: 300 put/flush/read rounds of a 16-bit counter, leak-free.
  let mut i = 0;
  let mut sum = 0;
  while i < 300 {
    let ob = bits::flushBits(bits::putBitsMSB(bits::writerMSB(), i, 16));
    match bits::readBitsMSB(ob, 0, 16) {
      Result::Ok(t) => { sum += t.0; },
      Result::Err(_) => { return 25; },
    }
    i += 1;
  }
  if sum != 299 * 300 / 2 { return 26; }
  0
}
`, "", 0],

  // std/bitset's layout law: words grow by whole zero words and stay
  // TRIMMED (never ending in an all-zero word), so equality is the
  // structural one the impl Eq spells; complement flips only the
  // ALLOCATED span (complement of empty is empty; complement of
  // {0,1,2} over one allocated word sets exactly bits 3..63); negative
  // indices never trap; ranges clamp and grow to hi - 1; the set
  // operations return NEW bitsets with the inputs unchanged; and bits()
  // answers the indices ascending.
  ["std-law/bitset-trim-universe", "STDDEP " + `import "std/bitset";

fn main() -> i32 {
  let s0 = bitset::new();
  if !bitset::isEmpty(s0) || bitset::count(s0) != 0 { return 1; }
  // Words grow by whole zero words: bits 0, 65, 130 span three words.
  let s1 = bitset::set(bitset::set(bitset::set(s0, 0), 65), 130);
  if bitset::count(s1) != 3 || bitset::allocatedWords(s1) != 3 { return 2; }
  // TRIMMED: clearing the high bits shrinks the allocation back to one.
  let s2 = bitset::clear(bitset::clear(s1, 130), 65);
  if bitset::count(s2) != 1 || bitset::allocatedWords(s2) != 1 { return 3; }
  // Structural equality on the trimmed arrays.
  let t1 = bitset::set(bitset::set(bitset::new(), 0), 65);
  let t2 = bitset::set(bitset::set(bitset::new(), 0), 65);
  if t1 != t2 { return 4; }
  // THE UNIVERSE LAW: complement(empty) is empty; complement of
  // {0,1,2} flips exactly the allocated window (bits 3..63 = 61 bits).
  if !bitset::isEmpty(bitset::complement(bitset::new())) { return 5; }
  let three = bitset::set(bitset::set(bitset::set(bitset::new(), 0), 1), 2);
  let c3 = bitset::complement(three);
  if bitset::count(c3) != 61 { return 6; }
  if !bitset::test(c3, 5) || bitset::test(c3, 0) { return 7; }
  // NEGATIVE INDICES never trap: test is false, set/flip leave the
  // bitset unchanged, ranges clamp their low end.
  if bitset::test(s1, -1) { return 8; }
  let neg = bitset::flip(bitset::set(s0, 3), -7);
  if neg != bitset::set(s0, 3) { return 9; }
  let rng = bitset::setRange(bitset::new(), -3, 2);
  if bitset::count(rng) != 2 || !bitset::test(rng, 0) || !bitset::test(rng, 1) { return 10; }
  // setRange grows to cover hi - 1: bits 10..69 span two words.
  let sr = bitset::setRange(bitset::new(), 10, 70);
  if bitset::count(sr) != 60 || bitset::allocatedWords(sr) != 2 { return 11; }
  // Set operations return NEW bitsets; neither argument is modified.
  let a = bitset::set(bitset::set(bitset::new(), 1), 2);
  let b = bitset::set(bitset::set(bitset::new(), 2), 3);
  let u = bitset::union(a, b);
  let x = bitset::intersection(a, b);
  let df = bitset::difference(a, b);
  if bitset::count(u) != 3 || bitset::count(x) != 1 || bitset::count(df) != 1 { return 12; }
  if a != bitset::set(bitset::set(bitset::new(), 1), 2) { return 13; }
  if b != bitset::set(bitset::set(bitset::new(), 2), 3) { return 14; }
  // bits() answers the indices ASCENDING — the iteration story.
  let idx = bitset::bits(u);
  if idx.len() != 3 || idx[0] != 1 || idx[1] != 2 || idx[2] != 3 { return 15; }
  // Churn: complement ∩ the set itself is empty, 200 rounds, leak-free.
  let mut i = 0;
  while i < 200 {
    let p = bitset::setRange(bitset::new(), i, i + 64);
    if !bitset::isEmpty(bitset::intersection(bitset::complement(p), p)) { return 16; }
    i += 1;
  }
  0
}
`, "", 0],

  // std/deque's ring law: from lays out front-to-back with the first
  // power-of-two capacity; the ring wraps at the power-of-two
  // boundaries (pop two off the front, push two onto the back — the
  // back walks off the end and lands at index 0); growth doubles and
  // re-lays-out with the front at index 0 (capacity 16 after ten
  // pushes); the empty ends answer None and leave the deque unchanged;
  // a copied value is another view of the SAME deque (one storage, one
  // cursor — the stdalias law); and the snapshot toFrontArray is the
  // iteration story, front to back.
  ["std-law/deque-ring-wraparound", "STDDEP " + `import "std/deque";

fn eqArr(a: Array[i32], b: Array[i32]) -> bool {
  if a.len() != b.len() {
    return false;
  }
  let mut i = 0;
  while i < a.len() {
    if a[i] != b[i] {
      return false;
    }
    i += 1;
  }
  true
}

fn main() -> i32 {
  let d0 = deque::from([1, 2, 3, 4]);
  if d0.len() != 4 || d0.capacity() != 4 { return 1; }
  // The ring wraps: head moves to 2, the back walks off the end of the
  // four slots and lands at index 0.
  let mut d = d0;
  match d.popFront() {
    Some(v) => { if v != 1 { return 2; } },
    None => { return 3; },
  }
  match d.popFront() {
    Some(v) => { if v != 2 { return 4; } },
    None => { return 5; },
  }
  d.pushBack(5);
  d.pushBack(6);
  if !eqArr(d.toFrontArray(), [3, 4, 5, 6]) { return 6; }
  // pushFront past the front edge re-lays-out (front back at index 0).
  d.pushFront(0);
  if !eqArr(d.toFrontArray(), [0, 3, 4, 5, 6]) { return 7; }
  // Growth across the doublings keeps the front-to-back order; ten
  // pushes from capacity 4 land on 16 (amortized O(1), never shrinks).
  let mut d2 = deque::new(0);
  let mut i = 1;
  while i <= 10 {
    d2.pushBack(i);
    i += 1;
  }
  if !eqArr(d2.toFrontArray(), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) { return 8; }
  if d2.capacity() != 16 { return 9; }
  // The empty ends answer None and leave the deque unchanged.
  let mut e = deque::new(0);
  match e.popFront() {
    Some(_) => { return 10; },
    None => {},
  }
  match e.popBack() {
    Some(_) => { return 11; },
    None => {},
  }
  if !e.isEmpty() { return 12; }
  // One storage: the value copied before the push sees it too.
  let mut h = deque::from([1, 2]);
  let alias = h;
  h.pushBack(9);
  if !eqArr(alias.toFrontArray(), [1, 2, 9]) { return 13; }
  // The drain spells while-let over the Option pops, front to back.
  let mut dd = deque::from([7, 8, 9]);
  let mut sum = 0;
  while let Option::Some(v) = dd.popFront() {
    sum += v;
  }
  if sum != 24 || !dd.isEmpty() { return 14; }
  // Churn: 300 rounds pushing and popping across the wrap, leak-free.
  let mut r = 0;
  while r < 300 {
    let mut q = deque::new(0);
    let mut k = 0;
    while k < 6 {
      q.pushBack(k);
      q.pushFront(k);
      k += 1;
    }
    if q.len() != 12 { return 15; }
    r += 1;
  }
  0
}
`, "", 0],

  // std/omap's storage law: keys iterate in KEY order (the closure
  // ordering, not insertion order); an insert of a key ALREADY present
  // replaces its value IN PLACE in the shared array — the old map value
  // sees the replacement; an insert of a NEW key and a remove COPY the
  // arrays — the old map value keeps its old content (the honest
  // snapshot cost); removing an ABSENT key returns the map unchanged;
  // a duplicate insert replaces the value and keeps the position; and
  // the min/max and lower/upper bounds land on the sorted slots.
  ["std-law/omap-replace-snapshot", "STDDEP " + `import "std/omap";

fn lessInt(a: i32, b: i32) -> bool {
  a < b
}

fn main() -> i32 {
  let m0 = omap::omapNew(0, lessInt);
  if omap::omapLen(m0) != 0 { return 1; }
  // Insertion order 5, 1, 4 — the keys iterate in KEY order.
  let m1 = omap::omapInsert(omap::omapInsert(omap::omapInsert(m0, 5, 50), 1, 10), 4, 40);
  let ks = omap::omapKeys(m1);
  if ks.len() != 3 || ks[0] != 1 || ks[1] != 4 || ks[2] != 5 { return 2; }
  let vs = omap::omapValues(m1);
  if vs.len() != 3 || vs[0] != 10 || vs[1] != 40 || vs[2] != 50 { return 3; }
  match omap::omapGet(m1, 4) {
    Some(v) => { if v != 40 { return 4; } },
    None => { return 5; },
  }
  match omap::omapGet(m1, 99) {
    Some(_) => { return 6; },
    None => {},
  }
  // THE STORAGE LAW, replace half: the insert of a present key replaces
  // IN PLACE — the old map value sees the replacement, no new entry.
  let m2 = omap::omapInsert(m1, 4, 44);
  match omap::omapGet(m1, 4) {
    Some(v) => { if v != 44 { return 7; } },
    None => { return 8; },
  }
  if omap::omapLen(m1) != 3 { return 9; }
  // THE STORAGE LAW, snapshot half: a NEW key copies the arrays — the
  // old map value keeps its old content.
  let m3 = omap::omapInsert(m2, 9, 90);
  match omap::omapGet(m2, 9) {
    Some(_) => { return 10; },
    None => {},
  }
  if omap::omapLen(m2) != 3 || omap::omapLen(m3) != 4 { return 11; }
  // Remove of an ABSENT key returns the map unchanged; remove of a
  // PRESENT key snapshots too.
  let m4 = omap::omapRemove(m3, 77);
  if omap::omapLen(m4) != 4 { return 12; }
  let m5 = omap::omapRemove(m3, 4);
  match omap::omapGet(m3, 4) {
    Some(v) => { if v != 44 { return 13; } },
    None => { return 14; },
  }
  match omap::omapGet(m5, 4) {
    Some(_) => { return 15; },
    None => {},
  }
  // min/max ride the ordering; the bounds land on the sorted slots.
  match omap::omapMin(m5) {
    Some(p) => {
      if p.0 != 1 || p.1 != 10 { return 16; }
    },
    None => { return 17; },
  }
  match omap::omapMax(m5) {
    Some(p) => {
      if p.0 != 9 || p.1 != 90 { return 18; }
    },
    None => { return 19; },
  }
  if omap::omapLowerBound(m5, 5) != 1 || omap::omapUpperBound(m5, 5) != 2 { return 20; }
  if omap::omapLowerBound(m5, 0) != 0 || omap::omapLowerBound(m5, 100) != 3 { return 21; }
  // A duplicate insert REPLACES the value and keeps the position.
  let m6 = omap::omapInsert(m5, 9, 99);
  let ks6 = omap::omapKeys(m6);
  if ks6.len() != 3 || ks6[2] != 9 { return 22; }
  match omap::omapGet(m6, 9) {
    Some(v) => { if v != 99 { return 23; } },
    None => { return 24; },
  }
  // Churn: 200 fresh-key inserts (the O(n) copy path) end leak-free.
  let mut m = m6;
  let mut i = 0;
  while i < 200 {
    m = omap::omapInsert(m, i, i * 2);
    i += 1;
  }
  if omap::omapLen(m) != 200 { return 25; }
  0
}
`, "", 0],

  // std/pqueue's heap law: the minimum is always peekable at slot 0;
  // the drain pops in ascending order (distinct keys — ties carry no
  // documented order); the empty pop answers None and leaves the heap
  // unchanged; a value copied before a push is another view of the SAME
  // heap (one storage — the stdalias law); and 500 seeded pushes with
  // duplicate keys drain non-decreasing, leak-free.
  ["std-law/pqueue-drain-order", "STDDEP " + `import "std/pqueue";

fn lessInt(a: i32, b: i32) -> bool {
  a < b
}

fn main() -> i32 {
  let mut h = pqueue::new(lessInt);
  if !h.isEmpty() { return 1; }
  h.push(5);
  h.push(3);
  h.push(8);
  h.push(1);
  h.push(9);
  h.push(2);
  if h.len() != 6 { return 2; }
  // The minimum sits at the root; peek answers it and leaves the heap.
  match h.peek() {
    Some(v) => { if v != 1 { return 3; } },
    None => { return 4; },
  }
  // The drain pops ascending.
  let mut last = 0;
  let mut n = 0;
  while let Option::Some(v) = h.pop() {
    if n > 0 && v <= last { return 5; }
    last = v;
    n += 1;
  }
  if n != 6 || last != 9 { return 6; }
  // The empty pop answers None and leaves the heap unchanged.
  match h.pop() {
    Some(_) => { return 7; },
    None => {},
  }
  if !h.isEmpty() { return 8; }
  // One storage: the value copied before the push sees it.
  let mut h2 = pqueue::new(lessInt);
  h2.push(4);
  let alias = h2;
  h2.push(0);
  match alias.peek() {
    Some(v) => { if v != 0 { return 9; } },
    None => { return 10; },
  }
  // Churn: 500 seeded pushes (duplicates included) drain non-decreasing.
  let mut big = pqueue::new(lessInt);
  let mut i = 0;
  while i < 500 {
    big.push((i * 7919) % 503);
    i += 1;
  }
  let mut prev = -1;
  let mut count = 0;
  while let Option::Some(v) = big.pop() {
    if count > 0 && v < prev { return 11; }
    prev = v;
    count += 1;
  }
  if count != 500 { return 12; }
  0
}
`, "", 0],

  // std/props' runner law: check draws 'iterations' values from ONE
  // seeded stream (attempts answers the count), a passing run leaves
  // failure and shrunk empty, a failing run SHRINKS toward the origin —
  // genI32's chain of first-failing-candidates lands ANY negative
  // counterexample at exactly -1 — and the whole report is exactly
  // reproducible: the same seed replays the same draws (verified here by
  // replaying std/random's stream by hand), the same failure, the same
  // verdict.
  ["std-law/props-seeded-shrink", "STDDEP " + `import "std/props";
import "std/random";

fn main() -> i32 {
  // A passing run: attempts == iterations, no failure recorded.
  let always = fn(v: i32) -> bool { v == v };
  let r1 = props::check(always, props::genI32(), 20, 42);
  if !r1.pass || r1.attempts != 20 { return 1; }
  match r1.failure {
    Some(_) => { return 2; },
    None => {},
  }
  // The failing run: prop v >= 0 fails on the first negative draw, and the
  // report carries the failing draw itself with attempts < iterations.
  let nonneg = fn(v: i32) -> bool { v >= 0 };
  let f1 = props::check(nonneg, props::genI32(), 40, 7);
  if f1.pass || f1.attempts > 40 { return 3; }
  let failedV = match f1.failure {
    Some(v) => v,
    None => { return 4; },
  };
  if failedV >= 0 { return 5; }
  // THE SHRINK LAW: integers shrink toward 0 — the first failing
  // candidate repeatedly — so any negative counterexample lands on
  // exactly -1 (-1's own candidates all pass the prop).
  match f1.shrunk {
    Some(v) => { if v != -1 { return 6; } },
    None => { return 7; },
  }
  // Same seed, same values: replay the seeded stream by hand — the
  // first negative draw of xoshiro256new(7) IS the failure value.
  let mut st = random::xoshiro256new(7);
  let mut replay = 0;
  let mut found = false;
  let mut i = 0;
  while i < 40 && !found {
    let p = random::nextXo(st);
    st = p.0;
    let v = p.1 as i32;
    if v < 0 {
      replay = v;
      found = true;
    }
    i += 1;
  }
  if !found || replay != failedV { return 8; }
  // The whole report is reproducible: run it again, same everything.
  let f2 = props::check(nonneg, props::genI32(), 40, 7);
  if f2.pass || f2.attempts != f1.attempts { return 9; }
  match f2.failure {
    Some(v) => { if v != failedV { return 10; } },
    None => { return 11; },
  }
  match f2.shrunk {
    Some(v) => { if v != -1 { return 12; } },
    None => { return 13; },
  }
  // A different seed answers a different stream; when it too fails, the
  // shrink law holds there as well.
  let f3 = props::check(nonneg, props::genI32(), 40, 8);
  if !f3.pass {
    match f3.shrunk {
      Some(v) => { if v != -1 { return 14; } },
      None => { return 15; },
    }
  }
  // Bytes shrink toward empty: a too-long buffer lands at exactly three
  // bytes (the shortest length the prop still refuses).
  let shortEnough = fn(b: Bytes) -> bool { b.len() <= 2 };
  let fb = props::check(shortEnough, props::genBytes(), 30, 11);
  if !fb.pass {
    match fb.shrunk {
      Some(b) => {
        if b.len() != 3 { return 16; }
      },
      None => { return 17; },
    }
    match fb.failure {
      Some(b) => {
        if b.len() <= 2 { return 18; }
      },
      None => { return 19; },
    }
  }
  0
}
`, "", 0],

  // std/sort's ordering law: sortBy is the stable merge sort (ties keep
  // their input order — the left half's element goes first) and answers
  // a NEW array; byCmp drives the same sort from the SIGN convention;
  // the binary searches pin lowerBound at the first equivalent slot and
  // upperBound one past the last, empty input included; dedupAdjacent
  // compacts runs; and the two documented in-place exceptions — fill
  // overwriting a range, retain compacting — are visible through a
  // copied value (shared storage) and answer the touched count.
  ["std-law/sort-stability-inplace", "STDDEP " + `import "std/sort";

fn lessKey(a: (i32, i32), b: (i32, i32)) -> bool {
  a.0 < b.0
}

fn cmpDesc(a: i32, b: i32) -> i32 {
  if a > b {
    -1
  } else {
    if a < b {
      1
    } else {
      0
    }
  }
}

fn main() -> i32 {
  // STABILITY: ties keep their input order.
  let pairs: Array[(i32, i32)] = [(1, 100), (0, 101), (1, 102), (0, 103), (1, 104)];
  let sorted = sort::sortBy(pairs, lessKey);
  if sorted.len() != 5 { return 1; }
  if sorted[0].1 != 101 || sorted[1].1 != 103 { return 2; }
  if sorted[2].1 != 100 || sorted[3].1 != 102 || sorted[4].1 != 104 { return 3; }
  // A NEW array: the input keeps its original order.
  if pairs[0].1 != 100 || pairs[1].1 != 101 || pairs[4].1 != 104 { return 4; }
  // byCmp: the sign closure answers negative when a orders first —
  // descending here — through the same stable merge.
  let desc = sort::byCmp([5, 1, 4, 2, 3], cmpDesc);
  if desc[0] != 5 || desc[1] != 4 || desc[2] != 3 || desc[3] != 2 || desc[4] != 1 { return 5; }
  // The searches: lowerBound the first equivalent slot, upperBound one
  // past the last; binarySearch hits the only slot of a dup-free array
  // and answers None for an absent key.
  let dup: Array[i32] = [1, 2, 2, 2, 3];
  if sort::lowerBound(dup, 2, fn(a, b) => a < b) != 1 { return 6; }
  if sort::upperBound(dup, 2, fn(a, b) => a < b) != 4 { return 7; }
  let uni: Array[i32] = [1, 3, 5, 7];
  match sort::binarySearch(uni, 5, fn(a, b) => a < b) {
    Some(ix) => { if ix != 2 { return 8; } },
    None => { return 9; },
  }
  match sort::binarySearch(uni, 4, fn(a, b) => a < b) {
    Some(_) => { return 10; },
    None => {},
  }
  // Empty in, empty out; searches on empty never trap.
  if sort::lowerBound([], 1, fn(a, b) => a < b) != 0 { return 11; }
  if sort::upperBound([], 1, fn(a, b) => a < b) != 0 { return 12; }
  match sort::binarySearch([], 1, fn(a, b) => a < b) {
    Some(_) => { return 13; },
    None => {},
  }
  // dedupAdjacent compacts runs to one; reverse is the one permutation.
  let d = sort::dedupAdjacent([1, 1, 2, 2, 2, 3], fn(a, b) => a == b);
  if d.len() != 3 || d[0] != 1 || d[1] != 2 || d[2] != 3 { return 14; }
  let rv = sort::reverse([1, 2, 3]);
  if rv[0] != 3 || rv[1] != 2 || rv[2] != 1 { return 15; }
  // The TWO in-place exceptions answer the touched count and are seen
  // through a copied value (shared storage).
  let mut f: Array[i32] = [0, 0, 0, 0];
  let alias = f;
  let touched = sort::fill(f, 9, 1, 3);
  if touched != 2 || alias[1] != 9 || alias[2] != 9 || alias[0] != 0 { return 16; }
  let mut g: Array[i32] = [1, 2, 3, 4, 5];
  let kept = sort::retain(g, fn(v) => v % 2 == 1);
  if kept != 3 || g[0] != 1 || g[1] != 3 || g[2] != 5 { return 17; }
  // Churn: 40 fresh 200-element sorts, each exact and leak-free.
  let mut r = 0;
  while r < 40 {
    let mut a: Array[i32] = Array.new();
    let mut i = 0;
    while i < 200 {
      a.push((i * 977 + r * 13) % 503);
      i += 1;
    }
    let s2 = sort::sortBy(a, fn(x, y) => x < y);
    if s2.len() != 200 { return 18; }
    let mut k = 1;
    while k < s2.len() {
      if s2[k - 1] > s2[k] { return 19; }
      k += 1;
    }
    r += 1;
  }
  0
}
`, "", 0],

  // std/test's Suite law: checks thread the suite value and count up
  // without ever stopping the run; eqF64 is IEEE equality plus the NaN
  // clause (the two NaN spellings must not fail an equality check, +0
  // == -0, infinity equals itself); a failing check records ONE line
  // naming the label with want and got spelled; the failures array is
  // ONE shared storage (a suite value taken BEFORE the failing check
  // reports it, while the checks counter stays a per-view value); and
  // the exit status is 0 clean, 1 failed.
  ["std-law/test-suite-nan-alias", "STDDEP " + `import "std/test";

fn main() -> i32 {
  let nan = 0.0 / 0.0;
  let s0 = test::suiteNew();
  if test::failed(s0) || test::exitCode(s0) != 0 { return 1; }
  // Checks thread the suite value; passing answers stay silent.
  let s1 = test::eqI32(s0, "add", 4, 2 + 2);
  let s2 = test::eqStr(s1, "text", "abc", "a" + "bc");
  if test::failed(s2) || test::checked(s2) != 2 || test::report(s2) != "" { return 2; }
  // THE F64 LAWS: +0 == -0 as IEEE says; the two NaN spellings pass the
  // equality check; infinity equals itself.
  let s3 = test::eqF64(s2, "zero signs", 0.0, -0.0);
  let s4 = test::eqF64(s3, "nan==nan", nan, nan);
  let s5 = test::eqF64(s4, "inf", 1.0 / 0.0, 1.0 / 0.0);
  if test::failed(s5) || test::checked(s5) != 5 { return 3; }
  // THE ALIASING LAW: take a view BEFORE the failing check — it shares
  // the failures array, and the checks counter stays a per-view value.
  let early = s4;
  let s6 = test::eqF64(s5, "off by two", 1.0, 2.0);
  if !test::failed(s6) || test::exitCode(s6) != 1 { return 4; }
  if test::checked(s6) != 6 { return 5; }
  // The early view saw the failure (shared array) at its OWN count.
  if !test::failed(early) { return 6; }
  if test::checked(early) != 4 { return 7; }
  // The failure line spells the label, want and got (shortest floats).
  if test::report(s6) != "off by two: want 1, got 2" { return 8; }
  // The suite composes: both failures sit in one run, newline-joined,
  // and the run never stopped.
  let s7 = test::isTrue(test::eqI32(s6, "still counting", 2, 2), "cond", false);
  if test::checked(s7) != 8 { return 9; }
  if test::report(s7) != "off by two: want 1, got 2\\ncond: want true, got false" { return 10; }
  // eqF64 still refuses genuinely different values.
  let s8 = test::eqF64(s7, "distinct", 1.5, 2.5);
  if !test::failed(s8) { return 11; }
  0
}
`, "", 0],

  // std/time's calendar law: the proleptic Gregorian leap rule (2000 and
  // 2400 leap, 1900 and 2100 not); Hinnant's day conversions exact in
  // both directions, negatives included; dayAndWall floors (a negative
  // instant lands on the previous day's late times); RFC 3339 renders
  // the millisecond fraction only when nonzero, always three digits,
  // with the offset form local = instant + offset (whole minutes only,
  // else the empty string); parseRfc3339 is the strict inverse (dot or
  // comma fractions, T or t, Z or z, real calendar validation, the leap
  // second refused); and Duration keeps canonical nanos with checked
  // arithmetic None at the i64 ends, mulChecked's documented 1e9 bound,
  // and divModBy's FLOOR remainder (unit 0 never traps).
  ["std-law/time-calendar-rfc3339", "STDDEP " + `import "std/time";

fn main() -> i32 {
  // THE LEAP RULE.
  if !time::isLeapYear(2000) || !time::isLeapYear(2400) || !time::isLeapYear(2024) { return 1; }
  if time::isLeapYear(1900) || time::isLeapYear(2100) || time::isLeapYear(2023) { return 2; }
  if time::daysInMonth(2000, 2) != 29 || time::daysInMonth(1900, 2) != 28 { return 3; }
  if time::daysInMonth(2026, 12) != 31 || time::daysInMonth(2023, 4) != 30 { return 4; }
  // Hinnant's era-based conversions, exact both ways, negatives in.
  if time::daysFromCivil(1970, 1, 1) != 0 { return 5; }
  let c0 = time::civilFromDays(0);
  if c0.0 != 1970 || c0.1 != 1 || c0.2 != 1 { return 6; }
  let cm = time::civilFromDays(-1);
  if cm.0 != 1969 || cm.1 != 12 || cm.2 != 31 { return 7; }
  if time::daysFromCivil(1969, 12, 31) != -1 { return 8; }
  let c1 = time::civilFromDays(11017);
  if c1.0 != 2000 || c1.1 != 3 || c1.2 != 1 { return 9; }
  if time::daysFromCivil(2000, 3, 1) != 11017 { return 10; }
  // Far past the 1900..2100 window, both directions.
  let far = time::daysFromCivil(2920, 5, 18);
  let cb = time::civilFromDays(far);
  if cb.0 != 2920 || cb.1 != 5 || cb.2 != 18 { return 11; }
  // dayAndWall floors: -1s is 1969-12-31T23:59:59.
  let dw = time::dayAndWall(-1);
  if dw.0 != -1 || dw.1 != 86399 { return 12; }
  let dw2 = time::dayAndWall(86400);
  if dw2.0 != 1 || dw2.1 != 0 { return 13; }
  // RFC 3339 out: the fraction only when nonzero, always three digits.
  if time::formatRfc3339(0, 0) != "1970-01-01T00:00:00Z" { return 14; }
  if time::formatRfc3339(1000000000, 0) != "2001-09-09T01:46:40Z" { return 15; }
  if time::formatRfc3339(1000000000, 500) != "2001-09-09T01:46:40.500Z" { return 16; }
  // The offset form: local = instant + offset, whole minutes only.
  if time::formatRfc3339Offset(0, 0, 7200) != "1970-01-01T02:00:00+02:00" { return 17; }
  if time::formatRfc3339Offset(0, 0, -3600) != "1969-12-31T23:00:00-01:00" { return 18; }
  if time::formatRfc3339Offset(0, 0, 7261) != "" { return 19; }
  // Strict parse: one- and two-digit fractions pad to milliseconds,
  // comma or dot, T or t, Z or z; the offset rides along.
  match time::parseRfc3339("2001-09-09T01:46:40.5Z") {
    Result::Ok(t) => {
      if t.0 != 1000000000 || t.1 != 500 { return 20; }
    },
    Result::Err(_) => { return 21; },
  }
  match time::parseRfc3339("2001-09-09t01:46:40,25z") {
    Result::Ok(t) => {
      if t.0 != 1000000000 || t.1 != 250 { return 22; }
    },
    Result::Err(_) => { return 23; },
  }
  match time::parseRfc3339("1970-01-01T02:00:00+02:00") {
    Result::Ok(t) => {
      if t.0 != 0 || t.1 != 0 { return 24; }
    },
    Result::Err(_) => { return 25; },
  }
  // Real calendar validation: Feb 30 named, hour 24 refused, the leap
  // second refused.
  match time::parseRfc3339("2021-02-30T00:00:00Z") {
    Result::Ok(_) => { return 26; },
    Result::Err(e) => {
      if e.msg != "bad day" { return 27; }
    },
  }
  match time::parseRfc3339("2021-01-01T24:00:00Z") {
    Result::Ok(_) => { return 28; },
    Result::Err(_) => {},
  }
  match time::parseRfc3339("1990-12-31T23:59:60Z") {
    Result::Ok(_) => { return 29; },
    Result::Err(_) => {},
  }
  // DURATION: checked arithmetic None at the i64 ends, saturating clamps.
  let big = time::ofSeconds(9223372036854775807i64);
  match time::addChecked(big, time::ofSeconds(1)) {
    Some(_) => { return 30; },
    None => {},
  }
  let sat = time::addSat(big, time::ofSeconds(1));
  if sat.seconds != 9223372036854775807i64 { return 31; }
  // mulChecked's documented bound: |k| <= 1e9 accepted, larger None.
  match time::mulChecked(time::ofSeconds(1), 1000000000) {
    Some(_) => {},
    None => { return 32; },
  }
  match time::mulChecked(time::ofSeconds(1), 1000000001) {
    Some(_) => { return 33; },
    None => {},
  }
  // divModBy floors: -90s by 60s units is -2 pieces plus 30s (the
  // remainder always in [0, unit)); unit 0 answers (0, d), never a trap.
  let dm = time::divModBy(time::ofSeconds(-90), 60);
  if dm.0 != -2 || dm.1.seconds != 30 { return 34; }
  let dm0 = time::divModBy(time::ofSeconds(90), 0);
  if dm0.0 != 0 || dm0.1.seconds != 90 { return 35; }
  // Churn: 200 format/parse round trips (fraction and none), leak-free.
  let base: i64 = 1760000000;
  let mut i = 0;
  while i < 200 {
    let ms = if i % 2 == 0 { 123 } else { 0 };
    let stamp = time::formatRfc3339(base + i as i64, ms);
    match time::parseRfc3339(stamp) {
      Result::Ok(t) => {
        if t.0 != base + i as i64 || t.1 != ms { return 36; }
      },
      Result::Err(_) => { return 37; },
    }
    i += 1;
  }
  0
}
`, "", 0],

  // std/wav's normalization law: samples surface LEFT-ALIGNED into 32
  // bits — every width's full scale spans the full i32 range (8-bit
  // byte b becomes (b - 128) << 24, 16-bit v << 16, 24-bit v << 8,
  // 32-bit stays) — and write takes each sample's top bits back with an
  // arithmetic shift, so a left-aligned sample round-trips bit-exactly
  // at every width. The writer emits exactly the canonical RIFF file,
  // and malformed input answers a positioned WavErr, never a trap.
  ["std-law/wav-normalization-roundtrip", "STDDEP " + `import "std/wav";

fn main() -> i32 {
  // 16-bit stereo: full-scale negative, full-scale positive, a value
  // with nonzero low bits (they must survive: 16-bit samples ARE the
  // top half), and zero.
  let samples: Array[i32] = [-2147483647 - 1, 0x7FFF0000, 0x12340000, 0];
  let file = wav::write(8000, 2, 16, samples);
  // The canonical writer: RIFF...WAVE, nothing else.
  if file[0] != 0x52 || file[1] != 0x49 || file[2] != 0x46 || file[3] != 0x46 { return 1; }
  if file[8] != 0x57 || file[9] != 0x41 || file[10] != 0x56 || file[11] != 0x45 { return 2; }
  match wav::read(file) {
    Result::Ok(d) => {
      if d.channels != 2 || d.sampleRate != 8000 || d.bits != 16 { return 3; }
      if d.samples.len() != 4 || wav::frameCount(d) != 2 { return 4; }
      let mut i = 0;
      while i < 4 {
        if d.samples[i] != samples[i] { return 5; }
        i += 1;
      }
    },
    Result::Err(_) => { return 6; },
  }
  // 8-bit rides the (b - 128) << 24 law: the left-aligned samples round
  // trip bit-exactly through the unsigned bytes.
  let s8: Array[i32] = [0, 127 << 24, -128 << 24];
  match wav::read(wav::write(44100, 1, 8, s8)) {
    Result::Ok(d) => {
      if d.bits != 8 || d.channels != 1 || d.sampleRate != 44100 { return 7; }
      let mut i = 0;
      while i < 3 {
        if d.samples[i] != s8[i] { return 8; }
        i += 1;
      }
    },
    Result::Err(_) => { return 9; },
  }
  // 24-bit: v << 8, round trip exact for low-24-zero samples.
  let s24: Array[i32] = [0x12345600, -2147483647 - 1];
  match wav::read(wav::write(8000, 1, 24, s24)) {
    Result::Ok(d) => {
      if d.bits != 24 || d.samples.len() != 2 { return 10; }
      if d.samples[0] != s24[0] || d.samples[1] != s24[1] { return 11; }
    },
    Result::Err(_) => { return 12; },
  }
  // 32-bit: identity for every value.
  let s32: Array[i32] = [2147483647, -2147483647 - 1, 0x01020304, -1];
  match wav::read(wav::write(8000, 1, 32, s32)) {
    Result::Ok(d) => {
      if d.bits != 32 { return 13; }
      let mut i = 0;
      while i < 4 {
        if d.samples[i] != s32[i] { return 14; }
        i += 1;
      }
    },
    Result::Err(_) => { return 15; },
  }
  // STRICTNESS: not a riff, and too short to even carry the header —
  // each a positioned WavErr, never a trap.
  match wav::read("nope".intoBytes()) {
    Result::Ok(_) => { return 16; },
    Result::Err(e) => {
      if e.msg != "not a riff file" || e.pos != 0 { return 17; }
    },
  }
  let mut short = Bytes.new();
  let mut i = 0;
  while i < 8 {
    short.push(0x52);
    i += 1;
  }
  match wav::read(short) {
    Result::Ok(_) => { return 18; },
    Result::Err(_) => {},
  }
  // Churn: 100 write/read rounds stay leak-free.
  let mut r = 0;
  while r < 100 {
    match wav::read(wav::write(8000, 2, 16, samples)) {
      Result::Ok(_) => {},
      Result::Err(_) => { return 19; },
    }
    r += 1;
  }
  0
}
`, "", 0],

  // std/clock's law: instants compare only through the helpers and the
  // span is the exact f64 difference (reversed pairs negate exactly, a
  // span against itself is zero); the monotonic clock never answers a
  // negative span; the wall view stamps through std/time with the
  // millisecond fraction rendered only when nonzero — and a module that
  // reads the clock rides the host's built-in rho_clock pair (this
  // probe instantiates with it, exactly what `rho run` supplies).
  ["std-law/clock-instant-wall", "STDDEP " + `import "std/clock";
import "std/time";

fn main() -> i32 {
  // THE INSTANT LAW: readings in hand from atMs, compared only through
  // the helpers; the difference is exact both ways.
  let a = clock::atMs(1000.0);
  let b = clock::atMs(2500.0);
  if clock::betweenMs(a, b) != 1500.0 { return 1; }
  if clock::betweenMs(b, a) != -1500.0 { return 2; }
  if clock::betweenMs(a, b) + clock::betweenMs(b, a) != 0.0 { return 3; }
  if clock::betweenMs(a, a) != 0.0 { return 4; }
  // The host's monotonic clock: a later reading is never earlier;
  // sinceMs reads the clock once and subtracts.
  let t0 = clock::now();
  let t1 = clock::now();
  if clock::betweenMs(t0, t1) < 0.0 { return 5; }
  if clock::sinceMs(t0) < 0.0 { return 6; }
  // since answers a canonical Duration, never negative.
  let d = clock::since(t0);
  if d.seconds < 0 { return 7; }
  // toDuration splits whole seconds from milliseconds.
  let td = clock::toDuration(1500.0);
  if td.seconds != 1 || td.nanos != 500000000 { return 8; }
  // THE WALL VIEW: whole milliseconds since the epoch; the stamp is the
  // std/time formatter's answer for that instant, fraction only when
  // nonzero — and it parses back to the same moment.
  let now = clock::epochMs();
  if now < 1600000000000 { return 9; }
  if clock::epochRfc3339(0) != "1970-01-01T00:00:00Z" { return 10; }
  if clock::epochRfc3339(1600000000123) != "2020-09-13T12:26:40.123Z" { return 11; }
  if clock::epochRfc3339(1600000000000) != "2020-09-13T12:26:40Z" { return 12; }
  match time::parseRfc3339(clock::epochRfc3339(now)) {
    Result::Ok(t) => {
      let frac = now % 1000;
      if t.0 != now / 1000 || t.1 != frac as i32 { return 13; }
    },
    Result::Err(_) => { return 14; },
  }
  // nowRfc3339 is the wall reading of now: parsing it back lands within
  // two seconds of the epoch reading taken beside it (a wall clock may
  // step; the margin only absorbs the read boundary).
  match time::parseRfc3339(clock::nowRfc3339()) {
    Result::Ok(t) => {
      let diff = t.0 - now / 1000;
      if diff < -2 || diff > 2 { return 15; }
    },
    Result::Err(_) => { return 16; },
  }
  0
}
`, "", 0],

  // std/bench's measurement law: `bench` runs five batches of exactly
  // `iters` calls each (a counting body proves the call shape, not a
  // timing), benchBatches spells the batch count, counts below 1 run as
  // 1, every span is >= 0 with minMs <= medianMs <= totalMs, nsPerOp is
  // the documented ms * 1e6 / iters recompute, and summarize renders
  // the one plain line naming the counts (a display helper, never a
  // wall number). A module that benchmarks rides the host clock exactly
  // like std/clock.
  ["std-law/bench-span-order", "STDDEP " + `import "std/bench";

fn main() -> i32 {
  // THE CALL-COUNT LAW: five default batches, exactly iters calls each.
  let mut calls = 0;
  let body = fn() -> unit { calls += 1; };
  let r = bench::bench("probe", 20, body);
  if calls != 100 { return 1; }
  if r.batches != 5 || r.iters != 20 || r.name != "probe" { return 2; }
  // THE SPAN LAWS: every span >= 0, the minimum never above the lower
  // median, the total carrying every batch.
  if r.minMs < 0.0 || r.medianMs < 0.0 || r.totalMs < 0.0 { return 3; }
  if r.minMs > r.medianMs { return 4; }
  if r.totalMs < r.medianMs { return 5; }
  // nsPerOp: the documented scaling, recomputed bit-exactly.
  if bench::nsPerOpMin(r) != r.minMs * 1000000.0 / 20.0 { return 6; }
  if bench::nsPerOpMedian(r) != r.medianMs * 1000000.0 / 20.0 { return 7; }
  // benchBatches spells the batch count: 3 x 7 = 21 calls.
  let mut calls2 = 0;
  let body2 = fn() -> unit { calls2 += 1; };
  let r2 = bench::benchBatches("batched", 3, 7, body2);
  if calls2 != 21 || r2.batches != 3 || r2.iters != 7 { return 8; }
  // Counts below 1 run as 1 — one batch of one call.
  let mut calls3 = 0;
  let body3 = fn() -> unit { calls3 += 1; };
  let r3 = bench::benchBatches("coerced", 0, 0, body3);
  if calls3 != 1 || r3.batches != 1 || r3.iters != 1 { return 9; }
  // summarize renders one plain line naming the counts (the spans are
  // the machine's; the prefix is not).
  let line = bench::summarize(r);
  let pre = "probe: batches=5 iters=20 min=";
  let cs = line.chars();
  let pcs = pre.chars();
  if cs.len() < pcs.len() { return 10; }
  let mut i = 0;
  while i < pcs.len() {
    if cs[i] != pcs[i] { return 11; }
    i += 1;
  }
  0
}
`, "", 0],

  // std/simd's module-spelling law: the same one-instruction lanes the
  // method spellings carry, driven through the module's free functions —
  // splat is the only constructor, the arithmetic is per-lane exact,
  // bitwise and/or/xor are bitwise, and the window loads/stores over
  // Array[f32]/Array[i32] and Bytes move whole 4-lane windows (the
  // checked forms trap, the module's spellings included). A V128 stays
  // a pure value: locals, parameters and returns, never the heap.
  ["std-law/simd-module-spellings", "STDDEP " + `import "std/simd";

fn main() -> i32 {
  // Splat is the only scalar-to-vector constructor; the lane reads are
  // the immediate-index methods.
  let a = simd::i32x4Splat(10);
  let b = simd::i32x4Splat(3);
  let sum = simd::i32x4Add(a, b);
  if sum.i32x4ExtractLane(0) != 13 || sum.i32x4ExtractLane(3) != 13 { return 1; }
  let prod = simd::i32x4Mul(a, b);
  if prod.i32x4ExtractLane(1) != 30 { return 2; }
  let dif = simd::i32x4Sub(a, b);
  if dif.i32x4ExtractLane(2) != 7 { return 3; }
  // Bitwise lanes.
  let m = simd::i32x4Splat(0xF0F0);
  let n = simd::i32x4Splat(0x0FF0);
  if simd::i32x4And(m, n).i32x4ExtractLane(0) != 0x00F0 { return 4; }
  if simd::i32x4Or(m, n).i32x4ExtractLane(0) != 0xFFF0 { return 5; }
  if simd::i32x4Xor(m, n).i32x4ExtractLane(0) != 0xFF00 { return 6; }
  // f32 lanes: exact through toBits (no float equality in the check).
  let x = simd::f32x4Splat(2.0);
  let y = simd::f32x4Splat(0.5);
  let q = simd::f32x4Div(x, y);
  if (q.f32x4ExtractLane(0) as i32) != 4 { return 7; }
  let r = simd::f32x4Sqrt(simd::f32x4Splat(16.0));
  if (r.f32x4ExtractLane(1) as i32) != 4 { return 8; }
  let neg = simd::f32x4Neg(simd::f32x4Splat(1.5));
  if (neg.f32x4ExtractLane(2) as i32) != -1 { return 9; }
  // The window spellings over an Array[i32]: store, load back.
  let mut xs: Array[i32] = Array.new();
  let mut i = 0;
  while i < 8 {
    xs.push(i);
    i += 1;
  }
  simd::storeI32x4(xs, 4, simd::i32x4Splat(99));
  let back = simd::loadI32x4(xs, 4);
  if back.i32x4ExtractLane(0) != 99 || xs[4] != 99 || xs[7] != 99 { return 10; }
  if xs[3] != 3 || xs.get(3) != 3 { return 11; }
  // The Bytes windows at a byte index (unaligned lands fine).
  let mut bs = Bytes.new();
  let mut k = 0;
  while k < 24 {
    bs.push(0);
    k += 1;
  }
  simd::storeBytesI32x4(bs, 4, simd::i32x4Splat(7));
  let bb = simd::loadBytesI32x4(bs, 4);
  if bb.i32x4ExtractLane(1) != 7 { return 12; }
  if bs[4] != 7 || bs[5] != 0 || bs[8] != 7 || bs[12] != 7 || bs[16] != 7 || bs[20] != 0 { return 13; }
  0
}
`, "", 0],

  // ---- spec-law pins: the "evaluated exactly once" and snapshot laws ----
  // Each probe holds one sentence of spec/overview.md to an exact value: a
  // lowering that re-evaluates or re-reads what the spec names "once" flips
  // the digit that counts the observations. The side-effect counter is a
  // pushed element (no call-counting closure machinery beyond a light fn).
  // `for x in lo..hi`: both bounds evaluate exactly once before the loop.
  // The sum is 0+1+2 = 6, two pushes (lo, hi) -> 302.
  ["evalorder/range-bounds-once", 'fn main() -> i32 {\n  let calls: Array[i32] = Array.new();\n  let lo = fn() -> i32 { calls.push(1); 0 };\n  let hi = fn() -> i32 { calls.push(1); 3 };\n  let mut s = 0;\n  for x in lo()..hi() {\n    s += x;\n  }\n  return s * 100 + calls.len();\n}\n', "", 302],
  // A match evaluates its scrutinee once: the arms read the value, they do
  // not re-run the expression. arm 7 taken, one call -> 21.
  ["evalorder/match-scrutinee-once", 'fn main() -> i32 {\n  let calls: Array[i32] = Array.new();\n  let mk = fn() -> i32 { calls.push(1); 7 };\n  let v = match mk() {\n    0 => 1,\n    7 => 2,\n    _ => 3,\n  };\n  return v * 10 + calls.len();\n}\n', "", 21],
  // Set iteration visits ONE snapshot of the live elements: adds and the
  // removal of the current element inside the body cannot extend or shift
  // what the running loop visits. Three original elements -> 3.
  ["evalorder/set-snapshot-under-mutation", 'fn main() -> i32 {\n  let s: Set[i32] = Set.new();\n  s.add(1);\n  s.add(2);\n  s.add(3);\n  let mut n = 0;\n  for x in s {\n    n += 1;\n    s.add(100 + n);\n    s.remove(x);\n  }\n  return n;\n}\n', "", 3],
  // Array iteration reads the element count once at loop entry: pushes
  // inside the body do not extend the walk. 1+2+3 = 6, 3+3 elements -> 606.
  ["evalorder/array-count-once-at-entry", 'fn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  a.push(1);\n  a.push(2);\n  a.push(3);\n  let mut n = 0;\n  for x in a {\n    n += x;\n    a.push(10 * x);\n  }\n  return n * 100 + a.len();\n}\n', "", 606],
  // Bytes iteration: the same count-once law ("like for arrays"). Bytes are
  // pushed inside the body and the walk stays at the entry length.
  ["evalorder/bytes-count-once-at-entry", 'fn main() -> i32 {\n  let b = Bytes.new();\n  b.push(1);\n  b.push(2);\n  b.push(3);\n  let mut n = 0;\n  for v in b {\n    n += v as i32;\n    b.push(10);\n  }\n  return n * 100 + b.len();\n}\n', "", 606],
  // Shadowing: the new binding's initializer evaluates in the OLD scope, so
  // a closure written there captures the shadowed binding. get() reads x=1,
  // the new x is 2 -> 12.
  ["shadow/initializer-captures-shadowed", 'fn main() -> i32 {\n  let x = 1;\n  let get = fn() -> i32 { x };\n  let x = x + 1;\n  return get() * 10 + x;\n}\n', "", 12],
  // An immutable capture of a mutable collection takes a second owning
  // reference to the SAME table: a set/push through the closure is visible
  // through the outer binding. got=5, both reads 5, one element -> 551.
  ["closure/immutable-capture-aliases-table", 'fn main() -> i32 {\n  let m: Map[string, i32] = Map.new();\n  let put = fn(k: string, v: i32) -> i32 { m.set(k, v); 0 };\n  put("a", 5);\n  let got = match m.get("a") {\n    Some(v) => v,\n    None => 0,\n  };\n  let xs: Array[i32] = Array.new();\n  let push1 = fn(v: i32) -> i32 { xs.push(v); 0 };\n  push1(7);\n  return got * 100 + m.get("a").unwrapOr(0) * 10 + xs.len();\n}\n', "", 551],

];

function typeEq(a, b) {
  if (typeof a === "bigint" || typeof b === "bigint") return BigInt(a) === BigInt(b);
  return a === b;
}

/** The rich-boundary helper set over one instance's exports: the protocol
 * wasm/abiwrappers.ts spells (allocate with rho_abi_alloc, fill at ptr+20,
 * read len at +12, release with rho_abi_free) plus the leak counter and the
 * expect() asserter every surprise goes through. BOUNDARY drives one host;
 * INSTANCES and EMPTY-IMPORTS hand their run() the same shape. */
function boundaryHost(ex) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const h = {
    ex,
    // A rich value is the object pointer; the length sits in the object
    // header at +12 (rho_abi_alloc(len, kind) wrote it, the callee reads
    // it). kind is the section's own code: 1 string, 2 Bytes, 3
    // Array[byte]. A string's payload is inline at ptr+20; a Bytes
    // payload lives behind the data pointer at obj+20, byte-packed; an
    // Array[byte] payload is byte-packed the same way — one byte per
    // element behind the same pointer (the allocator zeroed the
    // region), so every kind fills with one contiguous set.
    pass: (bytes, kind) => {
      const ptr = ex.rho_abi_alloc(bytes.length, kind);
      const u8 = new Uint8Array(ex.memory.buffer);
      const at = kind === 1 ? ptr + 20 : new DataView(ex.memory.buffer).getUint32(ptr + 20, true);
      u8.set(bytes, at);
      return ptr;
    },
    passText: (text) => h.pass(encoder.encode(text), 1),
    // A rich result is the object's pointer; the length sits in the
    // object header at +12 (a string's bytes inline at +20, a buffer
    // kind's data pointer at +20).
    readText: (ptr) => {
      const dv = new DataView(ex.memory.buffer);
      const len = dv.getUint32(ptr + 12, true);
      return decoder.decode(new Uint8Array(ex.memory.buffer).subarray(ptr + 20, ptr + 20 + len)).length > 0 || len === 0
        ? { text: decoder.decode(new Uint8Array(ex.memory.buffer).subarray(ptr + 20, ptr + 20 + len)), len, free: () => ex.rho_abi_free(ptr, len) }
        : { text: "", len, free: () => ex.rho_abi_free(ptr, len) };
    },
    copyBuffer: (ptr) => {
      const dv = new DataView(ex.memory.buffer);
      const len = dv.getUint32(ptr + 12, true);
      const data = dv.getUint32(ptr + 20, true);
      return { bytes: new Uint8Array(ex.memory.buffer).slice(data, data + len), len, free: () => ex.rho_abi_free(ptr) };
    },
    // An Array[byte] result's payload: byte-packed, element i sits at
    // data + i — the same contiguous region a Bytes result owns.
    gatherBuffer: (ptr) => {
      const dv = new DataView(ex.memory.buffer);
      const len = dv.getUint32(ptr + 12, true);
      const data = dv.getUint32(ptr + 20, true);
      return new Uint8Array(ex.memory.buffer).slice(data, data + len);
    },
    // The zero-copy view of a buffer result: the payload region read
    // where it lies, nothing copied. The caller releases the object
    // with `free` when done — the object stays host-owned until then.
    viewBuffer: (ptr) => {
      const dv = new DataView(ex.memory.buffer);
      const len = dv.getUint32(ptr + 12, true);
      const data = dv.getUint32(ptr + 20, true);
      return { bytes: new Uint8Array(ex.memory.buffer).subarray(data, data + len), len, free: () => ex.rho_abi_free(ptr) };
    },
    // The typed scalar arrays (rho_abi kinds 8..13): element i sits at
    // data + width*i — 4-byte word slots for i32/f32/bool/char, 8-byte
    // slots for i64/f64 (rho_raw_alloc's buffers are 8-byte aligned, so
    // every width views legally). A parameter fills through one typed set
    // (bool word by word, 0/1); a result gathers the same way.
    passTyped: (values, kind, Ctor) => {
      const ptr = ex.rho_abi_alloc(values.length, kind);
      const dv = new DataView(ex.memory.buffer);
      const data = dv.getUint32(ptr + 20, true);
      new Ctor(ex.memory.buffer, data, values.length).set(values);
      return ptr;
    },
    passBools: (values, kind) => {
      const ptr = ex.rho_abi_alloc(values.length, kind);
      const dv = new DataView(ex.memory.buffer);
      const data = dv.getUint32(ptr + 20, true);
      for (let i = 0; i < values.length; i++) dv.setUint32(data + 4 * i, values[i] ? 1 : 0, true);
      return ptr;
    },
    gatherTyped: (ptr, Ctor) => {
      const dv = new DataView(ex.memory.buffer);
      const len = dv.getUint32(ptr + 12, true);
      const data = dv.getUint32(ptr + 20, true);
      return new Ctor(ex.memory.buffer, data, len).slice();
    },
    // The typed scalar-array VIEW: the exact class over the payload
    // region where it lies — nothing copied (the glue's [web.views]
    // result law for kinds 8..11 and 13, driven by hand). The caller
    // releases the object with `free` when done — the object stays
    // host-owned until then.
    viewTyped: (ptr, Ctor) => {
      const dv = new DataView(ex.memory.buffer);
      const len = dv.getUint32(ptr + 12, true);
      const data = dv.getUint32(ptr + 20, true);
      return new Ctor(ex.memory.buffer, data, len);
    },
    gatherBools: (ptr) => {
      const dv = new DataView(ex.memory.buffer);
      const len = dv.getUint32(ptr + 12, true);
      const data = dv.getUint32(ptr + 20, true);
      const out = [];
      for (let i = 0; i < len; i++) out.push(dv.getUint32(data + 4 * i, true) !== 0);
      return out;
    },
    free: (ptr) => ex.rho_abi_free(ptr),
    live: () => ex.__rho_live_objects(),
    expect: (got, want, what) => {
      if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
    },
  };
  return h;
}

/** Parse a module's code section and count its function bodies. */
function bodyCount(wasm) {
  const readU32 = (b, p) => {
    let r = 0, s = 0;
    for (;;) {
      const x = b[p++];
      r |= (x & 0x7f) << s;
      if ((x & 0x80) === 0) break;
      s += 7;
    }
    return [r >>> 0, p];
  };
  let p = 8;
  let codePayload = -1;
  while (p < wasm.length) {
    const id = wasm[p++];
    const [size, after] = readU32(wasm, p);
    p = after;
    if (id === 10) codePayload = p;
    p += size;
  }
  return readU32(wasm, codePayload)[0];
}

/**
 * Call sites per callee name inside one function (default `main`): parse the
 * name custom section (function indices include imports) and the code
 * section, then count `call` instructions by resolved name. The white-box
 * half of the rc/*-shape probes — a regression that reverts an elision shows
 * up as the owned call's sites reappearing, even though the program still
 * runs clean.
 */
function callCounts(wasm, fnName = "main") {
  const readU32 = (b, p) => {
    let r = 0, s = 0;
    for (;;) {
      const x = b[p++];
      r |= (x & 0x7f) << s;
      if ((x & 0x80) === 0) break;
      s += 7;
    }
    return [r >>> 0, p];
  };
  let p = 8;
  let codeRange = null;
  const names = new Map();
  let imports = 0;
  while (p < wasm.length) {
    const id = wasm[p++];
    const [size, after] = readU32(wasm, p);
    if (id === 2) {
      let body = after;
      const [nImp, b1] = readU32(wasm, body);
      body = b1;
      for (let i = 0; i < nImp; i++) {
        const [mLen, m1] = readU32(wasm, body);
        body = m1 + mLen;
        const [nLen, n1] = readU32(wasm, body);
        body = n1 + nLen;
        const kind = wasm[body++];
        if (kind === 0x00) { const [, k1] = readU32(wasm, body); body = k1; imports++; }
        else if (kind === 0x01) { body += 1; const [, k2] = readU32(wasm, body); body = k2; }
        else if (kind === 0x02) { body += 1 + 1; const [, k3] = readU32(wasm, body); body = k3; const fl = wasm[body++]; if (fl === 0x70 || fl === 0x6f) body += 1; }
        else if (kind === 0x03) { body += 2; }
      }
    }
    if (id === 10) codeRange = [after, after + size];
    if (id === 0) {
      const payloadStart = after;
      const secEnd = after + size;
      const [nl, n1] = readU32(wasm, payloadStart);
      let body = n1;
      const secName = new TextDecoder().decode(wasm.subarray(body, body + nl));
      body += nl;
      if (secName === "name") {
        while (body < secEnd) {
          const sub = wasm[body++];
          const [subSize, s2] = readU32(wasm, body);
          const subEnd = s2 + subSize;
          if (sub === 1) {
            const [count, c1] = readU32(wasm, s2);
            let q = c1;
            for (let i = 0; i < count; i++) {
              const [idx, i1] = readU32(wasm, q);
              const [len, i2] = readU32(wasm, i1);
              names.set(idx, new TextDecoder().decode(wasm.subarray(i2, i2 + len)));
              q = i2 + len;
            }
          }
          body = subEnd;
        }
      }
    }
    p = after + size;
  }
  const counts = {};
  let q = codeRange[0];
  const [count, c1] = readU32(wasm, q);
  q = c1;
  for (let i = 0; i < count; i++) {
    const [size, s1] = readU32(wasm, q);
    const bodyStart = s1;
    const end = bodyStart + size;
    const [nl, l1] = readU32(wasm, bodyStart);
    let b = l1;
    for (let j = 0; j < nl; j++) { const [, x] = readU32(wasm, b); b = x + 1; }
    const fname = names.get(imports + i) ?? `f${i}`;
    if (fname === fnName) {
      while (b < end) {
        const op = wasm[b++];
        if (op === 0x10) {
          const [f, qq] = readU32(wasm, b);
          b = qq;
          const n = names.get(f) ?? `f${f}`;
          counts[n] = (counts[n] ?? 0) + 1;
          continue;
        }
        if (op === 0x1c) { const [n, qq] = readU32(wasm, b); b = qq + n * 2; continue; }
        if (op === 0xfc) { const [sub, qq] = readU32(wasm, b); b = qq;
          if (sub === 0x0a || sub === 0x0b) b += 2;
          else if (sub === 0x0c || sub === 0x0e || sub === 0x11) b += 4;
          else if (sub === 0x0d || sub === 0x12) b += 8;
          else if (sub === 0x0f) b += 1;
          else if (sub === 0x10) b += 2;
          continue; }
        if (op >= 0x28 && op <= 0x3e) { b += 2; continue; }
        if (op === 0x3f || op === 0x40) { b += 1; continue; }
        if (op >= 0x41 && op <= 0x44) {
          if (op === 0x41 || op === 0x42) { const [, qq] = readU32(wasm, b); b = qq; }
          else b += op === 0x43 ? 4 : 8;
          continue;
        }
        if (op >= 0x20 && op <= 0x24) { const [, qq] = readU32(wasm, b); b = qq; continue; }
        if (op === 0x11) { b += 3; continue; }
        if (op === 0xd2 || op === 0x14 || op === 0x15) { const [, qq] = readU32(wasm, b); b = qq; continue; }
        if (op === 0x02 || op === 0x03 || op === 0x04 || op === 0x06) {
          const bt = wasm[b++];
          if (bt === 0x40) continue;
          if (bt >= 0x70 && bt <= 0x7f) continue;
          const [, qq] = readU32(wasm, b - 1);
          b = qq;
          continue;
        }
        if (op === 0x05 || op === 0x0b) continue;
        if (op === 0x0c || op === 0x0d) { const [, qq] = readU32(wasm, b); b = qq; continue; }
        if (op === 0x0e) {
          const [n, qq] = readU32(wasm, b);
          b = qq;
          for (let j = 0; j <= n; j++) { const [, q2] = readU32(wasm, b); b = q2; }
          continue;
        }
      }
    }
    q = end;
  }
  return counts;
}

/** Size of a module's code section payload in bytes (the bodies' weight). */
function codeBytes(wasm) {
  const readU32 = (b, p) => {
    let r = 0, s = 0;
    for (;;) {
      const x = b[p++];
      r |= (x & 0x7f) << s;
      if ((x & 0x80) === 0) break;
      s += 7;
    }
    return [r >>> 0, p];
  };
  let p = 8;
  let codeSize = -1;
  while (p < wasm.length) {
    const id = wasm[p++];
    const [size, after] = readU32(wasm, p);
    p = after;
    if (id === 10) codeSize = size;
    p += size;
  }
  return codeSize;
}

let green = 0, red = 0, skip = 0;
const reds = [];
for (const [name, src, wantOut, wantRet] of P) {
  if (process.argv[2] && !name.includes(process.argv[2])) { skip++; continue; }
  // PROJECT probes: std-unit claims through the real multi-file pipeline.
  // `src` is "PROJECT <unit>": compile std/tests/<unit>_api.rho (or, when
  // only the plain name exists, std/tests/<unit>.rho — the training
  // driver's spelling) importing the std source from disk, then the same
  // result/stdout/leak checks as below.
  if (src.startsWith("PROJECT ")) {
    const unit = src.slice("PROJECT ".length);
    let driver = join(claimDir, "..", "std", "tests", unit + "_api.rho");
    if (!existsSync(driver)) {
      driver = join(claimDir, "..", "std", "tests", unit + ".rho");
    }
    const pc = compileProject(readFileSync(driver, "utf8"), {
      path: driver,
      resolve: (p, importingFile) => {
        try { return readFileSync(join(dirname(importingFile), p), "utf8"); } catch { return null; }
      },
    });
    if (!pc.result.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    if (!pc.result.rcVerify?.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — rc verify failed");
      continue;
    }
    try {
      let pout = "";
      const pinst = await instantiateRho(pc.result.wasm.slice(), (t) => { pout += t; });
      const pret = pinst.exports.main();
      const plive = pinst.exports.__rho_live_objects();
      if (!typeEq(pret, wantRet)) {
        red++; reds.push(name);
        console.log("RED " + name + " — main()=" + pret + ", want " + wantRet);
      } else if (pout !== wantOut) {
        red++; reds.push(name);
        console.log("RED " + name + " — stdout=" + JSON.stringify(pout) + ", want " + JSON.stringify(wantOut));
      } else if (plive !== 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — leaked " + plive + " objects");
      } else {
        green++;
        console.log("OK  " + name + " -> " + pret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // SHOWCASE probes: the showcase/mathpaper typesetter — the same
  // driver shape as PROJECT, but the driver lives under
  // showcase/mathpaper/tests and the project imports both the builtin
  // std dependency and the showcase module root (registered as the `mp`
  // dependency, exactly the way tools/showcase.test.mjs does).
  if (src.startsWith("SHOWCASE ")) {
    // "SHOWCASE <driver>" names the mathpaper driver; "SHOWCASE <module>
    // <driver>" names another showcase module's driver (the module dir
    // registers as a dependency so a driver may import either relatively
    // or through the module root).
    const spec = src.slice("SHOWCASE ".length).split(/\s+/);
    const module = spec.length === 2 ? spec[0] : "mathpaper";
    const driverName = spec.length === 2 ? spec[1] : spec[0];
    const depName = module === "mathpaper" ? "mp" : module.slice(0, 2);
    const driver = join(claimDir, "..", "showcase", module, "tests", driverName + ".rho");
    const pc = compileProject(readFileSync(driver, "utf8"), {
      path: driver,
      scopes: [{
        dir: dirname(driver),
        dependencies: [
          { name: "std", root: join(claimDir, "..", "std") },
          { name: depName, root: join(claimDir, "..", "showcase", module) },
        ],
      }],
      resolve: (p2, importingFile) => {
        const target = p2.startsWith("/") ? p2 : join(dirname(importingFile), p2);
        try { return readFileSync(target, "utf8"); } catch { return null; }
      },
    });
    if (!pc.result.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    if (!pc.result.rcVerify?.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — rc verify failed");
      continue;
    }
    try {
      let pout = "";
      const pinst = await instantiateRho(pc.result.wasm.slice(), (t) => { pout += t; });
      const pret = pinst.exports.main();
      const plive = pinst.exports.__rho_live_objects();
      if (!typeEq(pret, wantRet)) {
        red++; reds.push(name);
        console.log("RED " + name + " — main()=" + pret + ", want " + wantRet);
      } else if (pout !== wantOut) {
        red++; reds.push(name);
        console.log("RED " + name + " — stdout=" + JSON.stringify(pout).slice(0, 120) + ", want " + JSON.stringify(wantOut).slice(0, 120));
      } else if (plive !== 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — leaked " + plive + " objects");
      } else {
        green++;
        console.log("OK  " + name + " -> " + pret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // STDDEP probe: the first-class std import. The host — this probe, exactly
  // like the CLI — registers the builtin `std` dependency whose root is the
  // toolchain's std directory, so `import "std/json";` routes there; the
  // resolver answers the dependency route's rooted candidates and the routed
  // unit's own relative sibling imports, nothing else. "STDDEP <source>"
  // generalizes the same route to an inline probe program. The host also
  // reads the clock like `rho run` does: a module whose externs name the
  // `rho_clock` namespace (std/clock, std/bench) instantiates against the
  // built-in pair; a module that never reads the clock declares no such
  // import and gets no group — the same dead-extern tree-shaking law every
  // host applies.
  if (src === "STDDEP" || src.startsWith("STDDEP ")) {
    const stdRoot = join(claimDir, "..", "std");
    const pc = compileProject(src === "STDDEP" ? stdImportSrc : src.slice("STDDEP ".length), {
      path: join(claimDir, "std-import.rho"),
      resolve: (p, importingFile) => {
        const target = p.startsWith("/") ? p : join(dirname(importingFile), p);
        try { return readFileSync(target, "utf8"); } catch { return null; }
      },
      scopes: [{ dir: claimDir, dependencies: [{ name: "std", root: stdRoot }] }],
    });
    if (!pc.result.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    if (!pc.result.rcVerify?.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — rc verify failed");
      continue;
    }
    try {
      let pout = "";
      const clockGroup = rhoClockGroupFor(pc.result.wasm.slice());
      const pinst = await instantiateRho(pc.result.wasm.slice(), (t) => { pout += t; }, () => null,
        clockGroup === undefined ? undefined : { imports: clockGroup });
      const pret = pinst.exports.main();
      const plive = pinst.exports.__rho_live_objects();
      if (!typeEq(pret, wantRet)) {
        red++; reds.push(name);
        console.log("RED " + name + " — main()=" + pret + ", want " + wantRet);
      } else if (pout !== wantOut) {
        red++; reds.push(name);
        console.log("RED " + name + " — stdout=" + JSON.stringify(pout) + ", want " + JSON.stringify(wantOut));
      } else if (plive !== 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — leaked " + plive + " objects");
      } else {
        green++;
        console.log("OK  " + name + " -> " + pret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // MODCONST probes: the module-constant claim through the real multi-file
  // pipeline. "MODCONST <main-source>" compiles the source importing an
  // inline module that declares `pub const SCALE` and uses it unqualified —
  // the module's own code reads the bare name, the root file reads it
  // qualified, both inline the literal — then the usual result/leak checks.
  if (src.startsWith("MODCONST ")) {
    const main = src.slice("MODCONST ".length);
    const lib = "pub const SCALE: i32 = 3;\n\npub fn scale(n: i32) -> i32 {\n  n * SCALE\n}\n";
    const pc = compileProject(main, {
      path: join(claimDir, "modconst-main.rho"),
      resolve: (p) => (p === "lib" ? lib : null),
    });
    if (!pc.result.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    if (!pc.result.rcVerify?.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — rc verify failed");
      continue;
    }
    try {
      const pinst = await instantiateRho(pc.result.wasm.slice(), () => {});
      const pret = pinst.exports.main();
      const plive = pinst.exports.__rho_live_objects();
      if (!typeEq(pret, wantRet) || plive !== 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — main()=" + pret + " want " + wantRet + ", live=" + plive);
      } else {
        green++;
        console.log("OK  " + name + " -> " + pret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // MODSURF probes: the one-meaning `pub` claim through the real multi-file
  // pipeline. "MODSURF <main-source>" compiles the source importing an
  // inline module whose pub struct, pub enum, pub trait and pub const are
  // all the module's surface — the root constructs the struct, matches the
  // enum's variants, reads the constant qualified and calls the trait
  // method through the module's own impl — then the usual result/leak
  // checks. Only a root-file `pub fn` exports to the host; nothing here
  // carries a refusal.
  if (src.startsWith("MODSURF ")) {
    const main = src.slice("MODSURF ".length);
    const lib = [
      "pub struct Meter { v: i32 }",
      "",
      "pub enum Unit { M, Cm }",
      "",
      "pub const SCALE: i32 = 3;",
      "",
      "pub trait Labeled {",
      "  fn labeled(self) -> i32;",
      "}",
      "",
      "impl Labeled for Meter {",
      "  fn labeled(self) -> i32 { self.v }",
      "}",
      "",
      "pub fn scaled(n: i32) -> i32 {",
      "  n * SCALE",
      "}",
      "",
    ].join("\n");
    const pc = compileProject(main, {
      path: join(claimDir, "modsurf-main.rho"),
      resolve: (p) => (p === "lib" ? lib : null),
    });
    if (!pc.result.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    if (!pc.result.rcVerify?.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — rc verify failed");
      continue;
    }
    try {
      let pout = "";
      const pinst = await instantiateRho(pc.result.wasm.slice(), (t) => { pout += t; });
      const pret = pinst.exports.main();
      const plive = pinst.exports.__rho_live_objects();
      if (!typeEq(pret, wantRet) || pout !== wantOut || plive !== 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — main()=" + pret + " want " + wantRet + ", stdout=" + JSON.stringify(pout) + ", live=" + plive);
      } else {
        green++;
        console.log("OK  " + name + " -> " + pret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // TRAP-KIND and EXTERN-RUN probes carry their own build options.
  const c = compile(src, (wantOut === "TRAP-KIND" || wantOut === "EXTERN-RUN") && wantRet.build !== undefined ? { build: wantRet.build } : undefined);
  // EXTERN-RUN: the module declares host functions with `extern`; the probe
  // supplies them through instantiateRho's `imports` option (under the
  // `env` module the declarations name), then checks main()'s result, the
  // stdout and the leak count, and — when `wantRet.expectImports` is an
  // array — pins the import section to exactly those (module, field) pairs.
  // An EMPTY array instantiates with an empty import object, which is the
  // tree-shaking law: an extern nothing calls contributes no import.
  if (wantOut === "EXTERN-RUN") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    try {
      let out = "";
      const emptyImports = Array.isArray(wantRet.expectImports) && wantRet.expectImports.length === 0;
      const instance = await instantiateRho(
        c.wasm.slice(),
        (t) => { out += t; },
        () => null,
        emptyImports ? {} : { imports: { env: wantRet.env } },
      );
      const ret = instance.exports.main();
      const live = instance.exports.__rho_live_objects();
      const pairs = WebAssembly.Module.imports(await WebAssembly.compile(c.wasm))
        .filter((imp) => imp.kind === "function")
        .map((imp) => imp.module + "." + imp.name)
        .sort();
      const why = [];
      if (!typeEq(ret, wantRet.want)) why.push("main()=" + ret + ", want " + wantRet.want);
      if (out !== (wantRet.out ?? "")) why.push("stdout=" + JSON.stringify(out) + ", want " + JSON.stringify(wantRet.out ?? ""));
      if (live !== 0) why.push("leaked " + live + " objects");
      if (Array.isArray(wantRet.expectImports) &&
          JSON.stringify(pairs) !== JSON.stringify([...wantRet.expectImports].sort())) {
        why.push("imports " + JSON.stringify(pairs) + ", want " + JSON.stringify([...wantRet.expectImports].sort()));
      }
      if (why.length > 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — " + why.join("; "));
      } else {
        green++;
        console.log("OK  " + name + " -> " + ret + (pairs.length > 0 ? ", imports " + pairs.join(", ") : ", no imports"));
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // EXTERN-RICH: the rich extern boundary. `host(box)` builds the env
  // object; the box's `ex` (assigned between instantiation and the first
  // main call) gives the host its rho_abi_alloc and memory views, exactly
  // the protocol wasm/abiwrappers.ts spells: parameters borrowed (module
  // keeps ownership), results allocated through the module's own allocator.
  if (wantOut === "EXTERN-RICH") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    try {
      const box = { ex: null };
      const env = wantRet.host(box);
      const instance = await instantiateRho(c.wasm.slice(), () => {}, () => null, { imports: { env } });
      box.ex = instance.exports;
      const ret = instance.exports.main();
      const live = instance.exports.__rho_live_objects();
      const why = [];
      if (ret !== wantRet.want) why.push("main()=" + ret + ", want " + wantRet.want);
      if (live !== 0) why.push("leaked " + live + " objects");
      if (why.length > 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — " + why.join("; "));
      } else {
        green++;
        console.log("OK  " + name + " -> " + ret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // EXTERN-RICH-TRAP: the host returns 0 for a rich result; the call site's
  // zero-check must trap with the given trap-record kind (6) and leave the
  // record readable in the exported memory.
  if (wantOut === "EXTERN-RICH-TRAP") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    try {
      const instance = await instantiateRho(c.wasm.slice(), () => {}, () => null, { imports: { env: wantRet.host({ ex: null }) } });
      let trapped = false;
      try {
        instance.exports.main();
      } catch {
        trapped = true;
      }
      const kind = new DataView(instance.exports.memory.buffer).getUint32(TRAP_RECORD_ADDR, true);
      const live = instance.exports.__rho_live_objects();
      if (!trapped || kind !== wantRet.kind || live !== 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — trapped=" + trapped + " kind=" + kind + " live=" + live);
      } else {
        green++;
        console.log("OK  " + name + " -> trap kind " + kind + ", clean heap");
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // BOUNDARY: the probe drives the rich boundary's raw protocol through the
  // real pipeline — the host allocates a parameter buffer with
  // `rho_abi_alloc`, writes at ptr+20, passes (ptr, len), copies a (ptr,
  // len) result out, releases it with `rho_abi_free` — and pins the
  // ownership law with the leak counter. `run(h)` performs the calls; its
  // return value must equal `want` (a string compares directly, an array
  // compares element-wise), and the final `__rho_live_objects()` must equal
  // `endLive` (default 0: leak-free). Any surprise inside run() throws, and
  // the runner reports the message as a red.
  if (wantOut === "BOUNDARY") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    try {
      const instance = await instantiateRho(c.wasm.slice());
      const h = boundaryHost(instance.exports);
      const got = await wantRet.run(h);
      const why = [];
      if (wantRet.want !== undefined && JSON.stringify(got) !== JSON.stringify(wantRet.want)) {
        why.push(`result ${JSON.stringify(got)}, want ${JSON.stringify(wantRet.want)}`);
      }
      const endLive = wantRet.endLive ?? 0;
      if (h.live() !== endLive) why.push(`end live ${h.live()}, want ${endLive}`);
      if (why.length > 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — " + why.join("; "));
      } else {
        green++;
        console.log("OK  " + name + " -> " + (typeof got === "string" ? JSON.stringify(got) : Array.isArray(got) ? "buffer[" + got.length + "]" : String(got)) +
          (endLive === 0 ? ", leak-free" : `, end live ${endLive} (the leak the contract warns about)`));
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 140));
    }
    continue;
  }
  // INSTANCES: the two-instances-of-one-module claim. Both instantiate from
  // the SAME bytes; run(a, b) receives the full boundary helper set over each
  // instance's exports and pins every independence law it checks (its own
  // throws become the red). Each instance must end at its endLive (default 0).
  if (wantOut === "INSTANCES") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    try {
      const a = boundaryHost((await instantiateRho(c.wasm.slice())).exports);
      const b = boundaryHost((await instantiateRho(c.wasm.slice())).exports);
      const got = await wantRet.run(a, b);
      const why = [];
      if (wantRet.want !== undefined && JSON.stringify(got) !== JSON.stringify(wantRet.want)) {
        why.push(`result ${JSON.stringify(got)}, want ${JSON.stringify(wantRet.want)}`);
      }
      const endLiveA = wantRet.endLiveA ?? 0;
      const endLiveB = wantRet.endLiveB ?? 0;
      if (a.live() !== endLiveA) why.push(`A end live ${a.live()}, want ${endLiveA}`);
      if (b.live() !== endLiveB) why.push(`B end live ${b.live()}, want ${endLiveB}`);
      if (why.length > 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — " + why.join("; "));
      } else {
        green++;
        console.log("OK  " + name + " -> " + got + ", both instances leak-free, independent heaps");
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 140));
    }
    continue;
  }
  // EMPTY-IMPORTS: the empty-import-object production claim. The module is
  // compiled and instantiated through the PLAIN engine APIs — no
  // instantiateRho, no WASI shim: WebAssembly.Module.imports() must be
  // exactly [], `new WebAssembly.Instance(module, {})` must work, and run(h)
  // drives the raw instance's exports through the same boundary helpers. A
  // library build must not export main, and its export surface is pinned
  // exactly (wantRet.exports, sorted).
  if (wantOut === "EMPTY-IMPORTS") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    try {
      const module = await WebAssembly.compile(c.wasm);
      const imports = WebAssembly.Module.imports(module);
      const raw = new WebAssembly.Instance(module, {});
      const h = boundaryHost(raw.exports);
      const got = await wantRet.run(h);
      const why = [];
      if (imports.length !== 0) why.push("import section " + JSON.stringify(imports) + ", want []");
      if (raw.exports.main !== undefined) why.push("a library build must not export main");
      if (Array.isArray(wantRet.exports) &&
          JSON.stringify(Object.keys(raw.exports).sort()) !== JSON.stringify([...wantRet.exports].sort())) {
        why.push("exports " + JSON.stringify(Object.keys(raw.exports).sort()) + ", want " + JSON.stringify([...wantRet.exports].sort()));
      }
      const endLive = wantRet.endLive ?? 0;
      if (h.live() !== endLive) why.push(`end live ${h.live()}, want ${endLive}`);
      if (why.length > 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — " + why.join("; "));
      } else {
        green++;
        console.log("OK  " + name + " -> " + got + ", imports [], empty import object, exports " + Object.keys(raw.exports).sort().join(","));
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 140));
    }
    continue;
  }
  // MEMCFG: memory config pins. The same source builds three ways (default
  // auto-fit, wantRet.capped's initialPages/maxPages, wantRet.fixed's
  // fixedMemory); every build answers main() identically and reports its
  // declared limits through the engine's own memory object: the buffer's
  // byteLength is the minimum, growth within the maximum succeeds (one page
  // per successful grow), and a grow past the maximum is refused (spec: -1;
  // engines may throw) without touching the buffer size. A default build has
  // no maximum: the host may grow freely.
  if (wantOut === "MEMCFG") {
    const PAGE = 65536;
    // The spec's grow failure signal is -1; an engine may also throw past a
    // declared maximum (V8 does). Both count as refused.
    const tryGrow = (mem, delta) => {
      try {
        return mem.grow(delta);
      } catch {
        return -1;
      }
    };
    const builds = [
      ["default", compile(src), undefined],
      ["capped", compile(src, { build: wantRet.capped }), wantRet.capped],
      ["fixed", compile(src, { build: wantRet.fixed }), wantRet.fixed],
    ];
    const why = [];
    const seen = [];
    for (const [label, cc, opts] of builds) {
      if (!cc.ok) {
        why.push(label + " compile: " + (cc.diagnostics[0] ? cc.diagnostics[0].message.slice(0, 90) : "?"));
        continue;
      }
      const inst = await instantiateRho(cc.wasm.slice());
      const mem = inst.exports.memory;
      const startPages = mem.buffer.byteLength / PAGE;
      seen.push(label + " " + startPages + "p");
      if (!typeEq(inst.exports.main(), wantRet.want)) {
        why.push(label + " main()=" + inst.exports.main() + ", want " + wantRet.want);
        continue;
      }
      if (label === "default") {
        if (startPages !== 1) why.push(label + " auto-fit starts at " + startPages + " pages, want 1");
        if (tryGrow(mem, 1) === -1) why.push(label + " refused grow(1) with no maximum declared");
        if (mem.buffer.byteLength !== (startPages + 1) * PAGE) {
          why.push(label + " grow(1) did not add exactly one page: " + mem.buffer.byteLength / PAGE + "p");
        }
      } else if (label === "capped") {
        if (startPages !== opts.initialPages) why.push(label + " starts at " + startPages + " pages, want " + opts.initialPages);
        // Grow within the maximum, reach it exactly, then refuse past it.
        if (tryGrow(mem, 1) === -1) why.push(label + " refused the first grow within maxPages");
        if (tryGrow(mem, 1) === -1) why.push(label + " refused the grow that reaches maxPages exactly");
        if (mem.buffer.byteLength !== opts.maxPages * PAGE) {
          why.push(label + " sits at " + mem.buffer.byteLength / PAGE + " pages, want maxPages " + opts.maxPages);
        }
        if (tryGrow(mem, 1) !== -1) why.push(label + " grew past its declared maxPages");
        if (mem.buffer.byteLength !== opts.maxPages * PAGE) {
          why.push(label + "'s refused grow still changed the buffer: " + mem.buffer.byteLength / PAGE + "p");
        }
      } else {
        if (tryGrow(mem, 1) !== -1) why.push(label + " allowed growth past its pinned maximum");
        if (mem.buffer.byteLength !== startPages * PAGE) {
          why.push(label + "'s refused grow still changed the buffer: " + mem.buffer.byteLength / PAGE + "p");
        }
      }
    }
    if (why.length > 0) {
      red++; reds.push(name);
      console.log("RED " + name + " — " + why.join("; "));
    } else {
      green++;
      console.log("OK  " + name + " -> " + seen.join(", ") + " (default grows, capped clamps at maxPages, fixed frozen)");
    }
    continue;
  }
  // TRAP-KIND: the probe must trap with the given kind in the fixed trap
  // record, carrying the given index/length (when given), a resolvable site
  // offset, and — for kind 5 — the message bytes at the record's msgPtr.
  // `reentry` checks the SECOND main call's record (fresh depth), and
  // `zeroRecord` pins a trap that leaves the record untouched (kind 0).
  if (wantOut === "TRAP-KIND") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    const callAndRead = async (times) => {
      const instance = await instantiateRho(c.wasm.slice(), () => {});
      let record = undefined;
      let trapped = 0;
      for (let i = 0; i < times; i++) {
        try {
          instance.exports.main();
        } catch {
          trapped += 1;
          record = instance;
        }
      }
      return { instance, trapped, record };
    };
    const calls = wantRet.reentry === true ? 2 : 1;
    try {
      const { instance, trapped, record } = await callAndRead(calls);
      if (wantRet.zeroRecord === true) {
        if (trapped === 0) {
          red++; reds.push(name);
          console.log("RED " + name + " — expected an engine trap (check off), ran clean");
        } else {
          const view = new DataView(record.exports.memory.buffer);
          const kind = view.getUint32(TRAP_RECORD_ADDR, true);
          if (kind !== wantRet.kind) {
            red++; reds.push(name);
            console.log("RED " + name + " — record kind " + kind + ", want " + wantRet.kind + " (no checked path may write)");
          } else {
            green++;
            console.log("OK  " + name + " — engine trap, record untouched");
          }
        }
        continue;
      }
      if (trapped !== calls) {
        red++; reds.push(name);
        console.log("RED " + name + " — expected " + calls + " trap(s), saw " + trapped);
        continue;
      }
      const view = new DataView(record.exports.memory.buffer);
      const kind = view.getUint32(TRAP_RECORD_ADDR, true);
      const index = view.getInt32(TRAP_RECORD_ADDR + 4, true);
      const length = view.getUint32(TRAP_RECORD_ADDR + 8, true);
      const offset = view.getUint32(TRAP_RECORD_ADDR + 12, true);
      const msgPtr = view.getUint32(TRAP_RECORD_ADDR + 16, true);
      const msgLen = view.getUint32(TRAP_RECORD_ADDR + 20, true);
      const why = [];
      if (kind !== wantRet.kind) why.push("kind " + kind + ", want " + wantRet.kind);
      if (wantRet.index !== undefined && index !== wantRet.index) why.push("index " + index + ", want " + wantRet.index);
      // A Result main's Err record (kind 7): `indexNonzero` pins that the
      // payload string's address rode the record (E is `string`),
      // `payloadText` decodes that inline rho string (len at +12, data at
      // +20) and pins the exact payload the host may quote.
      if (wantRet.indexNonzero === true && index <= 0) why.push("index " + index + ", want a nonzero payload address");
      if (wantRet.payloadText !== undefined) {
        if (index <= 0 || index + 20 + view.getUint32(index + 12, true) > record.exports.memory.buffer.byteLength) {
          why.push("payload address " + index + " unreadable");
        } else {
          const plen = view.getUint32(index + 12, true);
          const ptext = new TextDecoder().decode(new Uint8Array(record.exports.memory.buffer, index + 20, plen));
          if (plen !== wantRet.payloadText.length || ptext !== wantRet.payloadText) {
            why.push("payload " + JSON.stringify(ptext) + ", want " + JSON.stringify(wantRet.payloadText));
          }
        }
      }
      if (wantRet.length !== undefined && length !== wantRet.length) why.push("length " + length + ", want " + wantRet.length);
      if (wantRet.kind !== 0 && offset === 0) why.push("no site offset");
      if (wantRet.msg !== undefined) {
        const bytes = new Uint8Array(record.exports.memory.buffer, msgPtr, msgLen);
        const text = new TextDecoder().decode(bytes);
        if (msgLen !== wantRet.msg.length || text !== wantRet.msg) {
          why.push("msg " + JSON.stringify(text) + ", want " + JSON.stringify(wantRet.msg));
        }
      } else if (wantRet.kind !== 0 && wantRet.zeroRecord !== true && (wantRet.msg === undefined && msgLen !== 0 && kind !== 5)) {
        why.push("unexpected message words");
      }
      if (why.length > 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — record { kind: " + kind + ", index: " + index + ", length: " + length +
          ", offset: " + offset + ", msgLen: " + msgLen + " }: " + why.join("; ") +
          (wantRet.reentry === true ? " (second call's record)" : ""));
      } else {
        green++;
        console.log("OK  " + name + " — record { kind: " + kind + ", index: " + index + ", length: " + length +
          ", offset: " + offset + (wantRet.msg !== undefined ? ", msg: " + JSON.stringify(wantRet.msg) : "") + " }" +
          (wantRet.reentry === true ? " (fresh after re-entry)" : ""));
      }
      continue;
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
      continue;
    }
  }
  // TRAP-OOB: the probe must trap with kind 1 (index out of bounds) in the
  // fixed trap record, carrying the expected index and length (wantRet).
  if (wantOut === "TRAP-OOB") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    let instance;
    try {
      instance = await instantiateRho(c.wasm.slice(), () => {});
      instance.exports.main();
      red++; reds.push(name);
      console.log("RED " + name + " — expected a trap, ran clean");
      continue;
    } catch (e) {
      if (instance === undefined || !String(e).includes("unreachable")) {
        red++; reds.push(name);
        console.log("RED " + name + " — wrong trap: " + String(e).slice(0, 100));
        continue;
      }
      const view = new DataView(instance.exports.memory.buffer);
      const kind = view.getUint32(TRAP_RECORD_ADDR, true);
      const index = view.getInt32(TRAP_RECORD_ADDR + 4, true);
      const length = view.getUint32(TRAP_RECORD_ADDR + 8, true);
      const offset = view.getUint32(TRAP_RECORD_ADDR + 12, true);
      if (kind !== 1 || index !== wantRet[0] || length !== wantRet[1] || offset === 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — record { kind: " + kind + ", index: " + index + ", length: " + length + ", offset: " + offset + " }, want kind 1, index " + wantRet[0] + ", length " + wantRet[1]);
      } else {
        green++;
        console.log("OK  " + name + " — record { index: " + index + ", length: " + length + ", offset: " + offset + " }");
      }
      continue;
    }
  }
  if (wantOut === "COMPILE-REJECT") {
    if (!c.ok) { green++; console.log("OK  " + name + " (rejected: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 60) : "?") + ")"); }
    else { red++; reds.push(name); console.log("RED " + name + " — expected rejection, compiled fine"); }
    continue;
  }
  // TRAP: the probe must compile and then trap when main is called (an
  // integer division by zero or overflow today).
  if (wantOut === "TRAP") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    try {
      const instance = await instantiateRho(c.wasm.slice(), () => {});
      instance.exports.main();
      red++; reds.push(name);
      console.log("RED " + name + " — expected a trap, ran clean");
    } catch (e) {
      green++;
      console.log("OK  " + name + " — trapped as expected (" + String(e).slice(0, 60) + ")");
    }
    continue;
  }
  // INLINE: run the helper-call variant against its hand-written twin, then
  // pin the function-count law (see the probe comments above).
  if (wantOut === "INLINE") {
    const twin = compile(wantRet.withoutHelper);
    if (!c.ok || !twin.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile failed: " +
        (!c.ok ? c.diagnostics[0]?.message : twin.diagnostics[0]?.message));
      continue;
    }
    let ok = true;
    const why = [];
    const results = [];
    for (const [label, cc] of [["helper", c], ["twin", twin]]) {
      let out = "";
      const instance = await instantiateRho(cc.wasm.slice(), (t) => { out += t; });
      const ret = instance.exports.main();
      const live = instance.exports.__rho_live_objects();
      if (live !== 0) { ok = false; why.push(label + " leaked " + live); }
      if (out !== "") { ok = false; why.push(label + " printed " + JSON.stringify(out)); }
      results.push(ret);
    }
    if (!typeEq(results[0], results[1])) {
      ok = false;
      why.push("checksum mismatch: helper main()=" + results[0] + ", twin main()=" + results[1]);
    }
    const wantBodies = bodyCount(twin.wasm) + (wantRet.expectHelperBody === true ? 1 : 0);
    const gotBodies = bodyCount(c.wasm);
    if (gotBodies !== wantBodies) {
      ok = false;
      why.push("body count " + gotBodies + ", want " + wantBodies +
        (wantRet.expectHelperBody === true
          ? " (the over-budget helper must stay a real call)"
          : " (the inlined helper must leave the module)"));
    }
    if (ok) {
      green++;
      console.log("OK  " + name + " -> " + results[0] + ", bodies " + gotBodies +
        (wantRet.expectHelperBody === true ? " (call kept)" : " (helper gone)"));
    } else {
      red++; reds.push(name);
      console.log("RED " + name + " — " + why.join("; "));
    }
    continue;
  }
  // RCCOUNT probes: an RC-elision claim, white-box. `wantRet` is
  // { want, counts }: the program runs (exact main() result, zero leaks) and
  // main's emitted call sites are counted per callee name — the counts pin
  // the elision law exactly (a borrowed twin present, its owned twin and the
  // dup sites absent). A red means an elision stopped firing (silent perf
  // rot the timing-free suites cannot see) or fired on the wrong shape (a
  // miscompile the result and leak checks catch).
  if (wantOut === "RCCOUNT") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    let ok = true;
    const why = [];
    try {
      let out = "";
      const instance = await instantiateRho(c.wasm.slice(), (t) => { out += t; });
      const ret = instance.exports.main();
      const live = instance.exports.__rho_live_objects();
      if (!typeEq(ret, wantRet.want)) { ok = false; why.push("main()=" + ret + ", want " + wantRet.want); }
      if (out !== "") { ok = false; why.push("stdout=" + JSON.stringify(out)); }
      if (live !== 0) { ok = false; why.push("leaked " + live + " objects"); }
      const got = callCounts(c.wasm, "main");
      for (const [callee, wantN] of Object.entries(wantRet.counts)) {
        const gotN = got[callee] ?? 0;
        if (gotN !== wantN) { ok = false; why.push(`main call sites ${callee}=${gotN}, want exactly ${wantN}`); }
      }
    } catch (e) {
      ok = false;
      why.push("runtime: " + String(e).slice(0, 90));
    }
    if (ok) {
      green++;
      console.log("OK  " + name + " -> " + wantRet.want + ", call sites pinned (" +
        Object.entries(wantRet.counts).map(([k, v]) => `${k}=${v}`).join(", ") + ")");
    } else {
      red++; reds.push(name);
      console.log("RED " + name + " — " + why.join("; "));
    }
    continue;
  }
  // OPT probes: an optimizer-recognition claim. `wantRet` is
  // { twin, wantBodiesDelta? | maxBodyDelta?, wantTwinBytesMore?,
  //   wantSelfBytesMore? }: `twin`
  // is a semantically identical program whose shape the optimizer must
  // REFUSE, so the compiled pair differs exactly where the rewrite fired.
  // The probe runs both sides (identical main() results, zero leaks), pins
  // the body-count delta — exact (`wantBodiesDelta`) or an upper bound
  // (`maxBodyDelta`: firing may retire now-unreachable push helpers, so the
  // firing side can be MORE than one body smaller) — and, when
  // wantTwinBytesMore is set, pins that the firing side's code section is at
  // least that many bytes SMALLER than the refused twin's — the rewrite must
  // remove real work, not just rename it. A red here means the recognizer
  // stopped firing (silent perf rot the timing-free suites cannot see) or
  // fired on the wrong shape (a miscompile the checksum catches).
  if (wantOut === "OPT") {
    const twin = compile(wantRet.twin);
    if (!c.ok || !twin.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile failed: " +
        (!c.ok ? c.diagnostics[0]?.message : twin.diagnostics[0]?.message));
      continue;
    }
    let ok = true;
    const why = [];
    const results = [];
    for (const [label, cc] of [["opt", c], ["twin", twin]]) {
      let out = "";
      const instance = await instantiateRho(cc.wasm.slice(), (t) => { out += t; });
      const ret = instance.exports.main();
      const live = instance.exports.__rho_live_objects();
      if (live !== 0) { ok = false; why.push(label + " leaked " + live); }
      if (out !== "") { ok = false; why.push(label + " printed " + JSON.stringify(out)); }
      results.push(ret);
    }
    if (!typeEq(results[0], results[1])) {
      ok = false;
      why.push("checksum mismatch: opt main()=" + results[0] + ", twin main()=" + results[1]);
    }
    const delta = bodyCount(c.wasm) - bodyCount(twin.wasm);
    if (wantRet.wantBodiesDelta !== undefined && delta !== wantRet.wantBodiesDelta) {
      ok = false;
      why.push("body delta " + delta + ", want exactly " + wantRet.wantBodiesDelta);
    }
    if (wantRet.maxBodyDelta !== undefined && delta > wantRet.maxBodyDelta) {
      ok = false;
      why.push("body delta " + delta + ", want <= " + wantRet.maxBodyDelta +
        " (firing must not GROW the module's body set)");
    }
    if (wantRet.wantTwinBytesMore !== undefined) {
      const gap = codeBytes(twin.wasm) - codeBytes(c.wasm);
      if (gap < wantRet.wantTwinBytesMore) {
        ok = false;
        why.push("code bytes: twin only " + gap + " larger, want >= " + wantRet.wantTwinBytesMore +
          " (the rewrite must remove real work)");
      }
    }
    // A shape whose rewrite DUPLICATES work in place (the counting-loop 2x
    // unroll): the firing side must be at least this many bytes LARGER than
    // the refused twin — the rewrite must actually double the body, not just
    // leave the loop alone. Paired with `wantBodiesDelta: 0` (no new function
    // bodies) it pins the growth to the loop body itself.
    if (wantRet.wantSelfBytesMore !== undefined) {
      const gap = codeBytes(c.wasm) - codeBytes(twin.wasm);
      if (gap < wantRet.wantSelfBytesMore) {
        ok = false;
        why.push("code bytes: firing side only " + gap + " larger, want >= " + wantRet.wantSelfBytesMore +
          " (the unroll must actually duplicate the body)");
      }
    }
    if (ok) {
      green++;
      console.log("OK  " + name + " -> " + results[0] + ", bodies " +
        bodyCount(c.wasm) + "/" + bodyCount(twin.wasm) + ", bytes " +
        codeBytes(c.wasm) + "/" + codeBytes(twin.wasm));
    } else {
      red++; reds.push(name);
      console.log("RED " + name + " — " + why.join("; "));
    }
    continue;
  }
  // IRSHAPE probes: a white-box annotation check. `wantRet` is { run }: the
  // handler receives the compile result's IR module plus an
  // expect(actual, want, label) helper and pins the pass annotations exactly
  // (the perf-lane's shape laws as claims). A red means the annotated shape
  // drifted — the timing-free guard for a strength/plan law the checksums
  // cannot see.
  if (wantOut === "IRSHAPE") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    let ok = true;
    const why = [];
    try {
      let checks = 0;
      const expect = (got, want, label) => {
        checks++;
        if (JSON.stringify(got) !== JSON.stringify(want)) {
          throw new Error(label + ": got " + JSON.stringify(got) + ", want " + JSON.stringify(want));
        }
      };
      wantRet.run(c.ir, expect);
      if (checks === 0) { ok = false; why.push("run made no expect calls"); }
    } catch (e) {
      ok = false;
      why.push(String(e.message ?? e).slice(0, 120));
    }
    if (ok) {
      green++;
      console.log("OK  " + name + " -> shape pinned");
    } else {
      red++; reds.push(name);
      console.log("RED " + name + " — " + why.join("; "));
    }
    continue;
  }
  // STDIN probes: `wantRet` is { feed, want }. The `read` callback yields the
  // feed's UTF-8 bytes and then null (EOF), so readLine's queue laws — the
  // newline cut, the spill through rho_alloc_string + rho_str_concat — run on
  // real content.
  if (wantOut === "STDIN") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    const feed = new TextEncoder().encode(wantRet.feed);
    let fed = false;
    try {
      let out = "";
      // The read contract hands back chunks (Uint8Array) until null; the host
      // keeps a chunk's unread remainder for the next fd_read, so one
      // whole-feed chunk serves the run.
      const instance = await instantiateRho(c.wasm.slice(), (t) => { out += t; }, () => {
        if (fed) return null;
        fed = true;
        return feed;
      });
      const ret = instance.exports.main();
      const live = instance.exports.__rho_live_objects();
      if (!typeEq(ret, wantRet.want)) {
        red++; reds.push(name);
        console.log("RED " + name + " — main()=" + ret + ", want " + wantRet.want);
      } else if (out !== "") {
        red++; reds.push(name);
        console.log("RED " + name + " — printed " + JSON.stringify(out));
      } else if (live !== 0) {
        red++; reds.push(name);
        console.log("RED " + name + " — leaked " + live + " objects");
      } else {
        green++;
        console.log("OK  " + name + " -> " + ret);
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // DIAG: the claim is a COMPILE ERROR. The program must be rejected with
  // one diagnostic carrying the pinned message fragment — a red here means
  // the rule stopped being enforced (or its wording drifted).
  if (wantOut === "DIAG") {
    if (c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compiled, expected rejection with '" + wantRet.message + "'");
      continue;
    }
    const hit = c.diagnostics.some((d) => d.message.includes(wantRet.message));
    if (!hit) {
      red++; reds.push(name);
      console.log("RED " + name + " — diagnostics " + JSON.stringify(c.diagnostics.map((d) => d.message)) + ", want fragment '" + wantRet.message + "'");
    } else {
      green++;
      console.log("OK  " + name + " -> rejected: " + wantRet.message);
    }
    continue;
  }
  // WARN-RUN: the claim is a WARNING (never an error). The program must
  // compile (ok true), carry exactly one diagnostic with the pinned code
  // whose message includes the pinned fragment, and still run — main()
  // answers `want` and the heap ends clean. A red here means the lint
  // started failing compiles, went silent, or its wording drifted.
  if (wantOut === "WARN-RUN") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — failed to compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    const hits = c.diagnostics.filter((d) => d.code === wantRet.code);
    const why = [];
    if (hits.length !== 1) why.push("want exactly 1 " + wantRet.code + ", got " + hits.length);
    if (hits.length === 1 && !hits[0].message.includes(wantRet.message)) {
      why.push("message " + JSON.stringify(hits[0].message) + ", want fragment " + JSON.stringify(wantRet.message));
    }
    if (c.diagnostics.some((d) => d.severity === "error")) why.push("compile carried an error");
    if (why.length > 0) {
      red++; reds.push(name);
      console.log("RED " + name + " — " + why.join("; "));
      continue;
    }
    try {
      let out = "";
      const instance = await instantiateRho(c.wasm.slice(), (chunk) => { out += chunk; });
      const ret = instance.exports.main();
      const live = instance.exports.__rho_live_objects();
      if (!typeEq(ret, wantRet.want) || live !== 0 || out !== "") {
        red++; reds.push(name);
        console.log("RED " + name + " — main()=" + ret + ", want " + wantRet.want + ", live " + live + ", out " + JSON.stringify(out));
      } else {
        green++;
        console.log("OK  " + name + " -> " + wantRet.code + " warning + runs clean (" + ret + ")");
      }
    } catch (e) {
      red++; reds.push(name);
      console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
    }
    continue;
  }
  // CODE-EQ: the claim is structural near-identity between a literal and the
  // builtin-call sequence it lowers to. Both programs must compile, run to
  // the same result, end leak-free, produce byte-equal module LENGTHS, and
  // differ in at most maxDiffBytes (the staged spans/trap offsets; the
  // insert logic must be byte-identical for the claim to hold).
  if (wantOut === "CODE-EQ") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    const t = compile(wantRet.twin);
    if (!t.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — twin compile: " + (t.diagnostics[0] ? t.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    let diff = 0;
    if (c.wasm.length === t.wasm.length) {
      for (let i = 0; i < c.wasm.length; i++) if (c.wasm[i] !== t.wasm[i]) diff++;
    } else {
      diff = Infinity;
    }
    let aout = "", bout = "";
    const ia = await instantiateRho(c.wasm.slice(), (s) => { aout += s; });
    const ib = await instantiateRho(t.wasm.slice(), (s) => { bout += s; });
    const ra = ia.exports.main();
    const rb = ib.exports.main();
    const la = ia.exports.__rho_live_objects();
    const lb = ib.exports.__rho_live_objects();
    if (diff > wantRet.maxDiffBytes) {
      red++; reds.push(name);
      console.log("RED " + name + " — " + (diff === Infinity ? "lengths differ" : diff + " bytes differ") + " (max " + wantRet.maxDiffBytes + ")");
    } else if (!typeEq(ra, rb) || la !== 0 || lb !== 0) {
      red++; reds.push(name);
      console.log("RED " + name + " — run " + ra + "/" + rb + " live " + la + "/" + lb);
    } else {
      green++;
      console.log("OK  " + name + " -> byte-equal lengths, " + diff + " differing bytes, both leak-free");
    }
    continue;
  }
  // TWICE: the re-entry reuse claim. main() runs twice on the same instance;
  // both runs return the same value, both end leak-free, and the second call
  // must not grow linear memory by even one page (the second run recycles the
  // first run's retired blocks instead of bumping fresh ones).
  if (wantOut === "TWICE") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    let out = "";
    const inst = await instantiateRho(c.wasm.slice(), (chunk) => { out += chunk; });
    const pagesBefore = inst.exports.memory.buffer.byteLength;
    const r1 = inst.exports.main();
    const live1 = inst.exports.__rho_live_objects();
    const pages1 = inst.exports.memory.buffer.byteLength;
    const r2 = inst.exports.main();
    const live2 = inst.exports.__rho_live_objects();
    const pages2 = inst.exports.memory.buffer.byteLength;
    if (r1 !== r2 || live1 !== 0 || live2 !== 0 || pages2 > pages1) {
      red++; reds.push(name);
      console.log("RED " + name + " — runs " + r1 + "/" + r2 + ", live " + live1 + "/" + live2 +
        ", pages " + pages1 / 65536 + "->" + pages2 / 65536 + (out ? ", out " + JSON.stringify(out) : ""));
    } else {
      green++;
      console.log("OK  " + name + " -> re-entry clean: " + r1 + "/" + r2 + ", leak-free twice, pages flat at " + pages1 / 65536);
    }
    continue;
  }
  // TWICE-LAW: the mem/reentry-reuse checks plus the free-list capacity law,
  // walked white-box after each run: every listed block's class size must end
  // at or before the next listed block (a block is never listed at a class
  // above its true capacity — see the allocator law in wasm/emit.ts).
  if (wantOut === "TWICE-LAW") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    const classSize = (cl) =>
      cl < 6 ? 16 + cl * 8 : cl < 11 ? 64 + (cl - 6) * 16 : cl < 14 ? 160 + (cl - 11) * 32 : 1 << (cl - 6);
    const lawWalk = (inst) => {
      const dv = new DataView(inst.exports.memory.buffer);
      const listed = [];
      for (let cl = 0; cl < 32; cl++) {
        let p = dv.getUint32(3712 + cl * 4, true); // FREE_HEADS (ir.ts)
        let guard = 0;
        while (p !== 0 && guard++ < 100000) {
          if (p % 8 !== 0) throw new Error(`class ${cl}: link ${p} not 8-aligned`);
          listed.push({ p, cl });
          p = dv.getUint32(p, true); // the link rides the block's first word
        }
      }
      listed.sort((a, b) => a.p - b.p);
      for (let k = 0; k + 1 < listed.length; k++) {
        const end = listed[k].p + classSize(listed[k].cl);
        if (end > listed[k + 1].p) {
          throw new Error(`block ${listed[k].p} listed at class ${listed[k].cl} ` +
            `(${classSize(listed[k].cl)} B) reaches into block ${listed[k + 1].p}`);
        }
      }
      return listed.length;
    };
    let out = "";
    const inst = await instantiateRho(c.wasm.slice(), (chunk) => { out += chunk; });
    const pagesBefore = inst.exports.memory.buffer.byteLength;
    let r1, r2, live1, live2, pages1, pages2, lawErr = null, listed1 = 0, listed2 = 0;
    try {
      r1 = inst.exports.main();
      live1 = inst.exports.__rho_live_objects();
      pages1 = inst.exports.memory.buffer.byteLength;
      listed1 = lawWalk(inst);
      r2 = inst.exports.main();
      live2 = inst.exports.__rho_live_objects();
      pages2 = inst.exports.memory.buffer.byteLength;
      listed2 = lawWalk(inst);
    } catch (e) {
      lawErr = e;
    }
    if (lawErr !== null || r1 !== r2 || live1 !== 0 || live2 !== 0 || pages2 > pages1) {
      red++; reds.push(name);
      console.log("RED " + name + " — " + (lawErr ? lawErr.message : "runs " + r1 + "/" + r2 + ", live " + live1 + "/" + live2 + ", pages " + pages1 / 65536 + "->" + pages2 / 65536));
    } else {
      green++;
      console.log("OK  " + name + " -> re-entry clean (" + r1 + "/" + r2 + "), capacity law holds on " + listed1 + "/" + listed2 + " listed blocks");
    }
    continue;
  }
  // PAGES: the capacity claim. Both programs run to the same length; the
  // preallocated one must end at least minPageDelta fewer 64 KiB pages than
  // the growing one, and both stay leak-free.
  if (wantOut === "PAGES") {
    if (!c.ok || true) {
      // compiled below — the plain form was already compiled above as `c`
    }
    const t = compile(wantRet.preallocated);
    if (!c.ok || !t.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile failed");
      continue;
    }
    const pages = (inst) => inst.exports.memory.buffer.byteLength / 65536;
    let aout = "", bout = "";
    const ia = await instantiateRho(c.wasm.slice(), (s) => { aout += s; });
    const ib = await instantiateRho(t.wasm.slice(), (s) => { bout += s; });
    const ra = ia.exports.main();
    const rb = ib.exports.main();
    const la = ia.exports.__rho_live_objects();
    const lb = ib.exports.__rho_live_objects();
    const delta = pages(ia) - pages(ib);
    if (!typeEq(ra, rb)) {
      red++; reds.push(name);
      console.log("RED " + name + " — runs differ: " + ra + " vs " + rb);
    } else if (la !== 0 || lb !== 0) {
      red++; reds.push(name);
      console.log("RED " + name + " — leaked " + la + "/" + lb + " objects");
    } else if (delta < wantRet.minPageDelta) {
      red++; reds.push(name);
      console.log("RED " + name + " — page delta " + delta + " < " + wantRet.minPageDelta + " (reservation not honored)");
    } else {
      green++;
      console.log("OK  " + name + " -> pages " + pages(ia) + " plain vs " + pages(ib) + " preallocated (delta " + delta + ")");
    }
    continue;
  }
  // PAGECAP: the grow-to-class cap law (mem candidate 3).
  // The program grows one string past 64 KiB by one-byte `+=` appends and
  // must stay at or under maxPages pages of
  // peak linear memory. The old doubling law landed 13 pages here (its
  // final block alone was 256 KiB for 64 KiB of bytes: a doubled cap
  // straddling the power-of-two class boundary); the class-filled growth
  // lands 7 (the final block fills the 128 KiB class exactly). A red here
  // means the cap law regressed to straddling pow2 classes.
  if (wantOut === "PAGECAP") {
    if (!c.ok) {
      red++; reds.push(name);
      console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
      continue;
    }
    let out = "";
    const inst = await instantiateRho(c.wasm.slice(), (chunk) => { out += chunk; });
    const r = inst.exports.main();
    const live = inst.exports.__rho_live_objects();
    const pages = inst.exports.memory.buffer.byteLength / 65536;
    if (r !== wantRet.ret) {
      red++; reds.push(name);
      console.log("RED " + name + " — main()=" + r + ", want " + wantRet.ret);
    } else if (out !== "") {
      red++; reds.push(name);
      console.log("RED " + name + " — stdout=" + JSON.stringify(out) + ", want \"\"");
    } else if (live !== 0) {
      red++; reds.push(name);
      console.log("RED " + name + " — leaked " + live + " objects");
    } else if (pages > wantRet.maxPages) {
      red++; reds.push(name);
      console.log("RED " + name + " — peak " + pages + " pages > cap " + wantRet.maxPages + " (pow2-class straddle came back)");
    } else {
      green++;
      console.log("OK  " + name + " -> " + r + ", leak-free, peak " + pages + " pages (cap " + wantRet.maxPages + ")");
    }
    continue;
  }
  if (!c.ok) {
    red++; reds.push(name);
    console.log("RED " + name + " — compile: " + (c.diagnostics[0] ? c.diagnostics[0].message.slice(0, 90) : "?"));
    continue;
  }
  try {
    let out = "";
    const instance = await instantiateRho(c.wasm.slice(), (t) => { out += t; });
    const ret = instance.exports.main();
    const live = instance.exports.__rho_live_objects();
    if (!typeEq(ret, wantRet)) {
      red++; reds.push(name);
      console.log("RED " + name + " — main()=" + ret + ", want " + wantRet);
    } else if (out !== wantOut) {
      red++; reds.push(name);
      console.log("RED " + name + " — stdout=" + JSON.stringify(out) + ", want " + JSON.stringify(wantOut));
    } else if (live !== 0) {
      red++; reds.push(name);
      console.log("RED " + name + " — leaked " + live + " objects");
    } else {
      green++;
      console.log("OK  " + name + " -> " + ret + (out ? " out=" + JSON.stringify(out) : ""));
    }
  } catch (e) {
    red++; reds.push(name);
    console.log("RED " + name + " — runtime: " + String(e).slice(0, 100));
  }
}

// ---------------------------------------------------------------------------
// ASCII flag: the immortal literals' capacity words carry the compile-time
// flag. White-box check over the emitted data segment: every pool object's
// bit 31 of the word at +16 must equal "all bytes below 0x80" — set on an
// ASCII literal, clear on any byte at or above 0x80. The heap constructors
// (concat, concatN, from_bytes, rho_alloc_string) are pinned behaviorally by
// the string/ascii-law-* probes above; this pins the literals themselves.
// ---------------------------------------------------------------------------
{
  const src = 'fn main() -> i32 {\n  let a = "plain";\n  let b = "héllo";\n  let c = "";\n  let d = "\\u{1F600}";\n  return a.len() + b.len() + c.len() + d.len();\n}\n';
  const cc = compile(src);
  const STRING_POOL_BASE = 4096; // the pool's fixed low-memory address
  const IMMORTAL_RC = 0x7fffffff; // the literal strong-rc sentinel (lower.ts)
  const poolOk = (() => {
    if (!cc.ok) return "compile failed";
    const u8 = cc.wasm;
    const readU32 = (b, p) => {
      let r = 0, s = 0;
      for (;;) {
        const x = b[p++];
        r |= (x & 0x7f) << s;
        if ((x & 0x80) === 0) break;
        s += 7;
      }
      return [r >>> 0, p];
    };
    let p = 8;
    while (p < u8.length) {
      const id = u8[p++];
      const [size, after] = readU32(u8, p);
      p = after;
      if (id === 11) {
        // Data section: one count, then per segment flags(u32) offset-expr
        // (i32.const addr end) size(u32) bytes.
        const [count, q0] = readU32(u8, p);
        let q = q0;
        for (let s = 0; s < count; s++) {
          const [flags, q1] = readU32(u8, q);
          const [addr, q2] = readU32(u8, q1 + 1); // skip 0x41, const byte follows
          const [segSize, q3] = readU32(u8, q2 + 1); // skip 0x0b
          const bytesAt = q3; // the segment's bytes start here
          q = q3 + segSize;
          if (flags !== 0 || addr !== STRING_POOL_BASE) continue;
          const dv = new DataView(u8.buffer, u8.byteOffset + bytesAt, segSize);
          let ptr = 0;
          let checked = 0;
          for (;;) {
            if (ptr + 20 > segSize) break; // past the pool bytes
            const rc = dv.getUint32(ptr, true);
            if (rc !== IMMORTAL_RC) break; // past the pool
            const len = dv.getUint32(ptr + 12, true);
            const capWord = dv.getUint32(ptr + 16, true);
            let ascii = true;
            for (let i = 0; i < len; i++) {
              if (dv.getUint8(ptr + 20 + i) >= 0x80) {
                ascii = false;
                break;
              }
            }
            const flag = (capWord & 0x80000000) !== 0;
            if (flag !== ascii) {
              return `literal #${checked} (len ${len}): flag ${flag ? "set" : "clear"}, bytes ${ascii ? "all ASCII" : "not ASCII"}`;
            }
            checked++;
            ptr += 20 + len;
            while (ptr % 4 !== 0) ptr += 1;
          }
          return checked === 4 ? null : `expected 4 literals, checked ${checked}`;
        }
      }
      p += size;
    }
    return "no pool segment found";
  })();
  if (poolOk === null) {
    green++;
    console.log("OK  string/ascii-law-pool-segment -> 4 literals, flag = bytes (white-box)");
  } else {
    red++; reds.push("string/ascii-law-pool-segment");
    console.log("RED string/ascii-law-pool-segment — " + poolOk);
  }
}

// DTS-NAMES: the ABI v2 parameter-name claim. A library module's `rho_abi`
// section carries each exported fn's SOURCE parameter names (and its
// externs'), the declarations spell them (never a positional argN), and the
// generated header states the multi-module naming law — the three facts a
// TypeScript consumer of two libraries depends on.
{
  const name = "dts/named-params";
  const src = [
    'extern "env" fn gain(sample: i32, factor: i32) -> i32;',
    "pub fn amplify(sample: i32, factor: i32) -> i32 {",
    "  gain(sample, factor)",
    "}",
    "",
    "pub fn delayRange(low: i64, high: i64) -> i64 {",
    "  high - low",
    "}",
    "",
  ].join("\n");
  const c = compile(src, { build: { library: true, moduleName: "dsp" } });
  const abi = c.ok ? readRhoAbi(c.wasm) : undefined;
  const dts = c.ok ? generateDeclarations(c.wasm, { moduleName: "dsp" }) : undefined;
  const amplify = abi?.exports.find((e) => e.name === "amplify");
  const delayRange = abi?.exports.find((e) => e.name === "delayRange");
  const gain = abi?.imports.find((i) => i.name === "gain");
  const why = [];
  if (abi === undefined) why.push("no readable rho_abi section");
  if (abi?.version !== 3) why.push("abi version " + abi?.version + ", want 3 (the param-name + slot-offset layout)");
  if (JSON.stringify(amplify?.paramNames) !== JSON.stringify(["sample", "factor"])) {
    why.push("amplify paramNames " + JSON.stringify(amplify?.paramNames) + ', want ["sample","factor"]');
  }
  if (JSON.stringify(delayRange?.paramNames) !== JSON.stringify(["low", "high"])) {
    why.push("delayRange paramNames " + JSON.stringify(delayRange?.paramNames));
  }
  if (JSON.stringify(gain?.paramNames) !== JSON.stringify(["sample", "factor"])) {
    why.push("extern gain paramNames " + JSON.stringify(gain?.paramNames));
  }
  if (!dts?.text.includes("export declare function amplify(sample: number, factor: number): number;")) {
    why.push("the d.ts does not spell the source parameter names");
  }
  if (!dts?.text.includes("export declare function delayRange(low: bigint, high: bigint): bigint;")) {
    why.push("the d.ts does not spell delayRange's names");
  }
  if (!dts?.text.includes('"gain"(sample: number, factor: number): number;')) {
    why.push("the imports interface does not spell the extern's names");
  }
  if (!dts?.text.includes("carry the module's name as a prefix")) {
    why.push("the d.ts header does not state the multi-module naming law");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> ABI v2 names ride the section; amplify(sample, factor), delayRange(low, high), extern gain(sample, factor) all declared by name");
  }
}

// IFLET: the sugar compiles and runs end to end through the match machinery.
// if let / else if let chains over Option[string] (heap payloads), a while
// let walk over charAt with a labeled break from inside the body, and the
// whole thing leak-free: the bindings the test tree declared drop with the
// scopes the sugar wraps around them.
{
  const name = "iflet/e2e-scopes-and-loops";
  const src = [
    "fn pick(m: Map[string, i32], k: string) -> i32 {",
    "  if let Some(v) = m.get(k) {",
    "    v * 2",
    "  } else if let Some(w) = m.get(\"base\") {",
    "    w * 3",
    "  } else {",
    "    -1",
    "  }",
    "}",
    "",
    "fn main() -> i32 {",
    "  let stock: Map[string, i32] = { \"pin\": 10, \"base\": 7 };",
    "  let mut acc = pick(stock, \"pin\") + pick(stock, \"nope\") + pick(stock, \"none\");",
    "  // A while let walk: charAt answers Option[char], the None past the",
    "  // end ends the loop; a labeled break from inside the body still",
    "  // targets this loop.",
    "  outer: while let Some(c) = \"abcd\".charAt(0) {",
    "    acc += c as i32;",
    "    break outer;",
    "  }",
    "  let mut it = 0;",
    "  while let Some(c) = \"hi\".charAt(it) {",
    "    acc += c as i32;",
    "    it += 1;",
    "  }",
    "  acc",
    "}",
  ].join("\n");
  const c = compile(src);
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // 'pin'->20, 'nope'->base*3=21, 'none'->base*3=21 (the chain's middle
    // arm answers every miss); 'a' (labeled break, one pass); 'h'+'i'.
    // 20 + 21 + 21 + 97 + 104 + 105 = 368.
    if (instance.exports.main() !== 368) {
      why.push("main()=" + instance.exports.main() + ", want 368");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> if let chains + while let walks run through the match machinery, leak-free (368)");
  }
}

// RESULT-MAIN OK: the Ok payload relays as the scalar main result the same
// way a plain main's would — the value a quiet host prints, the status
// _start hands proc_exit — and the Result object itself drops with the
// frame (leak-free). i64 payloads keep their width.
{
  const name = "main/result-ok-relay";
  const src = [
    "fn work(n: i64) -> Result[i64, string] {",
    "  if n > 0 { Result::Ok(n * 2) } else { Result::Err(\"n must be positive\") }",
    "}",
    "",
    "fn main() -> Result[i64, string] {",
    "  work(2600)",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-result-ok.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    let out = "";
    const instance = await instantiateRho(c.wasm.slice(), (t) => { out += t; });
    if (instance.exports.main() !== 5200n) {
      why.push("main()=" + instance.exports.main() + ", want 5200n");
    }
    // The quiet-print of the value is the HOST's law (rho run echoes a
    // quiet main's return); the module itself writes nothing.
    if (out !== "") why.push("stdout " + JSON.stringify(out) + ", want \"\"");
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> Ok relays the i64 (5200 as main's value), module stdout quiet, leak-free");
  }
}

// RESULT-MAIN UNIT-OK: a `Result[unit, E]` main returns nothing on the Ok
// path (no stray scalar), the run succeeds quietly.
{
  const name = "main/result-unit-ok";
  const src = [
    "fn may(n: i32) -> Result[unit, string] {",
    "  if n >= 0 { Result::Ok(()) } else { Result::Err(\"negative\") }",
    "}",
    "",
    "fn main() -> Result[unit, string] {",
    "  may(1)?;",
    "  Result::Ok(())",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-result-unit.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    let out = "";
    const instance = await instantiateRho(c.wasm.slice(), (t) => { out += t; });
    if (instance.exports.main() !== undefined) {
      why.push("unit main()=" + String(instance.exports.main()) + ", want undefined");
    }
    if (out !== "") why.push("stdout " + JSON.stringify(out) + ", want \"\"");
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> unit Ok returns nothing, quiet, leak-free");
  }
}

// RESULT-MAIN ERR: the law of the failed run. The module prints ONE line to
// stderr — `error: <payload> at <file>:<line>:<col>` — with the site of the
// return that produced the Err, then the trap record carries kind 7 with
// the payload string's address and the site offset. A `?` site propagating
// a helper's Err points at the `?`.
{
  const name = "main/result-err-line";
  const src = [
    "fn work(n: i64) -> Result[i64, string] {",
    "  if n > 0 { Result::Ok(n * 2) } else { Result::Err(\"n must be positive\") }",
    "}",
    "",
    "fn main() -> Result[i64, string] {",
    "  work(-5)?;",
    "  Result::Ok(0)",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-result-err.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    let stderrText = "";
    let stdoutText = "";
    let instance;
    try {
      instance = await instantiateRho(c.wasm.slice(), (t, fd) => {
        if (fd === 2) stderrText += t;
        else stdoutText += t;
      });
      instance.exports.main();
      why.push("main() did not trap");
    } catch {
      // The trap is the expected end of the run.
    }
    if (instance !== undefined) {
      // The line the module printed: payload, the file the compile named,
      // and the `?` site at main's first statement (line 6, column 3).
      const wantLine = "error: n must be positive at probe-result-err.rho:6:3\n";
      if (stderrText !== wantLine) {
        why.push("stderr " + JSON.stringify(stderrText) + ", want " + JSON.stringify(wantLine));
      }
      if (stdoutText !== "") why.push("stdout " + JSON.stringify(stdoutText) + ", want \"\"");
      const dv = new DataView(instance.exports.memory.buffer);
      const kind = dv.getUint32(TRAP_RECORD_ADDR, true);
      if (kind !== 7) {
        why.push("record kind " + kind + ", want 7");
      } else {
        const ptr = dv.getInt32(TRAP_RECORD_ADDR + 4, true);
        const offset = dv.getInt32(TRAP_RECORD_ADDR + 12, true);
        if (ptr === 0) {
          why.push("record carries no payload string address");
        } else {
          // A rho string keeps its bytes INLINE: len at +12, data at +20.
          const len = dv.getUint32(ptr + 12, true);
          const bytes = new Uint8Array(instance.exports.memory.buffer, ptr + 20, len);
          const got = new TextDecoder().decode(bytes);
          if (got !== "n must be positive") why.push("payload bytes " + JSON.stringify(got));
        }
        if (offset <= 0) why.push("record offset " + offset + ", want the ? site");
      }
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> Err prints `error: n must be positive at probe-result-err.rho:6:3` on stderr, kind-7 record carries payload + ? site");
  }
}

// RESULT-MAIN ERR ENUM: an enum error type renders the payload in the Show
// source shape (`Over(3)` — the value, not just the variant), rc-verified
// through the real pipeline, and an explicit `return Result::Err(..)` site
// points at the return.
{
  const name = "main/result-err-enum-payload-shape";
  const src = [
    "enum Load { Fine, Over(i32) }",
    "",
    "fn main() -> Result[unit, Load] {",
    "  return Result::Err(Load::Over(3));",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-result-enum.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else if (!c.rcVerify?.ok) {
    why.push("rc verify failed");
  } else {
    let stderrText = "";
    try {
      const instance = await instantiateRho(c.wasm.slice(), (t, fd) => {
        if (fd === 2) stderrText += t;
      });
      instance.exports.main();
      why.push("main() did not trap");
    } catch {
      // The trap is the expected end of the run.
    }
    const wantLine = "error: Over(3) at probe-result-enum.rho:4:3\n";
    if (stderrText !== wantLine) {
      why.push("stderr " + JSON.stringify(stderrText) + ", want " + JSON.stringify(wantLine));
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> enum Err renders the payload in the Show source shape (`error: Over(3) at ...`), rc-verified, the return site named");
  }
}


// MATH CONSTANTS: std/math's named constants — pure fns, since the language
// has no `pub const` in 0.1.x — answer the exact doubles: pi equals
// acos(-1.0) bit for bit, e is its own literal, and both print in the
// shortest-digits form the host spells.
{
  const name = "math/pi-e-constants";
  const src = [
    'import "../std/math.rho";',
    "",
    "fn main() -> i32 {",
    "  let samePi = if math::pi() == math::acos(-1.0) { 1 } else { 0 };",
    "  let eOk = if math::e() == 2.718281828459045 { 1 } else { 0 };",
    "  print(\"pi=\${math::pi()} e=\${math::e()}\");",
    "  samePi + eOk * 10",
    "}",
  ].join("\n");
  const pc = compileProject(src, {
    path: join(claimDir, "probe-math.rho"),
    resolve: (imp) => {
      const target = imp.startsWith("/") ? imp : join(dirname(join(claimDir, "probe-math.rho")), imp);
      try { return readFileSync(target, "utf8"); } catch { return null; }
    },
  });
  const why = [];
  if (!pc.result.ok) {
    why.push("compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message : "?"));
  } else {
    let out = "";
    const inst = await instantiateRho(pc.result.wasm.slice(), (t) => { out += t; });
    if (inst.exports.main() !== 11) why.push("main()=" + inst.exports.main() + ", want 11");
    if (out !== "pi=3.141592653589793 e=2.718281828459045") {
      why.push("stdout " + JSON.stringify(out));
    }
    if (inst.exports.__rho_live_objects() !== 0) why.push("leaked");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " \u2014 " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> math::pi() == acos(-1.0), math::e() == its literal, both print (11)");
  }
}


// OPTION/RESULT METHODS: the builtin method surface — isSome/isNone/isOk/
// isErr answer the tag, unwrapOr answers payload-or-fallback with the
// receiver kept whole, map/mapErr rebuild the enum around the function's
// answer, andThen chains it — every path leak-free, heap payloads included.
{
  const name = "optres/methods-e2e";
  const src = [
    "fn half(v: i32) -> Result[i32, string] {",
    "  if v % 2 == 0 { Result::Ok(v / 2) } else { Result::Err(\"odd\") }",
    "}",
    "",
    "fn main() -> i32 {",
    "  let m: Map[string, string] = Map.new();",
    "  m.set(\"k\", \"hello\");",
    "  // unwrapOr: the receiver keeps its value — two reads and an is* on",
    "  // the same bindings stay valid.",
    "  let hit = m.get(\"k\");",
    "  let miss = m.get(\"z\");",
    "  let a = hit.unwrapOr(\"fallback\");",
    "  let b = miss.unwrapOr(\"fallback\");",
    "  if !hit.isSome() || !miss.isNone() { return -1; }",
    "  // map over a heap payload building another heap payload; andThen",
    "  // through a function the chain calls only on the carrying arm.",
    "  let lens = m.get(\"k\").map(fn(s: string) -> i32 { s.charsCount() });",
    "  let chained = m.get(\"k\").andThen(fn(s: string) -> Option[i32] { Some(s.charsCount()) });",
    "  let missChain = miss.andThen(fn(s: string) -> Option[i32] { Some(s.charsCount()) });",
    "  // Result: map keeps the Err, mapErr re-renders it, andThen propagates",
    "  // the payload it copied.",
    "  let r = Result::Ok(20).andThen(fn(v: i32) -> Result[i32, string] { half(v) });",
    "  let e = half(3).mapErr(fn(msg: string) -> string { \"was: ${msg}\" });",
    "  let okHalf = r.unwrapOr(0);",
    "  if !e.isErr() { return -2; }",
    "  if a != \"hello\" || b != \"fallback\" { return -3; }",
    "  let l = lens.unwrapOr(0);",
    "  let c = chained.unwrapOr(0);",
    "  if missChain.isSome() { return -4; }",
    "  a.charsCount() * 100000 + b.charsCount() * 10000 + l * 1000 + c * 100 + okHalf * 10 + if e.isErr() { 1 } else { 0 }",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-optres-methods.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // 5*100000 + 8*10000 + 5*1000 + 5*100 + 10*10 + 1 = 585601.
    if (instance.exports.main() !== 585601) {
      why.push("main()=" + instance.exports.main() + ", want 585601");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> Option/Result methods answer payload-or-fallback, rebuild, and chain, receiver kept, leak-free (585601)");
  }
}

// ? ON OPTION: the same-kind ride — Some(v) unwraps to v, None early-returns
// the function's own None, heap payloads move through both arms under the
// ordinary RC discipline, and a nested Option[Option[T]] peels one layer per
// `?`. Leak-free on every path.
{
  const name = "optres/try-on-option-e2e";
  const src = [
    "fn find(xs: Array[i32], v: i32) -> Option[i32] {",
    "  for i, x in xs {",
    "    if x == v { return Some(i); }",
    "  }",
    "  Option::None",
    "}",
    "",
    "fn spell(xs: Array[i32]) -> Option[string] {",
    "  let i = find(xs, 3)?;",
    "  Some(\"at ${i}\")",
    "}",
    "",
    "fn peel(v: Option[Option[i32]]) -> Option[i32] {",
    "  let inner = v?;",
    "  inner",
    "}",
    "",
    "fn main() -> i32 {",
    "  let hit = spell([1, 3, 5]);",
    "  let miss = spell([1, 2, 4]);",
    "  if !hit.isSome() || !miss.isNone() { return -1; }",
    "  // The Some arm's heap payload survives the ride (unwrap reads it back);",
    "  // the None arm's early return drops the operand cleanly.",
    "  let h = hit.unwrap();",
    "  let nested = peel(Some(Some(7)));",
    "  let outerNone = peel(Some(Option::None));",
    "  let allNone = peel(Option::None);",
    "  if nested.unwrapOr(-1) != 7 { return -2; }",
    "  if !outerNone.isNone() { return -3; }",
    "  if !allNone.isNone() { return -4; }",
    "  let mut score = 0;",
    "  if h == \"at 1\" { score += 1000; }",
    "  if miss.isNone() { score += 100; }",
    "  score",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-try-option.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    if (instance.exports.main() !== 1100) {
      why.push("main()=" + instance.exports.main() + ", want 1100");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> ? rides Option same-kind: Some unwraps, None early-returns, nested peel, leak-free (1100)");
  }
}

// STRUCT UPDATE: `P { listed, ..base }` — listed inits override in written
// order, the rest copies field-wise (heap fields dup, never move), and the
// base binding stays exactly it was.
{
  const name = "struct/update-syntax";
  const src = [
    "struct P { x: i32, y: i32, tag: string }",
    "",
    "fn main() -> i32 {",
    "  let a = P { x: 1, y: 2, tag: \"orig\" };",
    "  let b = P { y: 40, ..a };",
    "  let c = P { ..b };",
    "  // The base is read, not consumed: every earlier binding stays whole.",
    "  if a.tag != \"orig\" || b.tag != \"orig\" || c.tag != \"orig\" { return -1; }",
    "  if a.y != 2 || b.y != 40 || c.y != 40 || c.x != 1 { return -2; }",
    "  a.x + a.y + b.x + b.y + c.x + c.y",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-struct-update.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // 1+2 + 1+40 + 1+40 = 85.
    if (instance.exports.main() !== 85) {
      why.push("main()=" + instance.exports.main() + ", want 85");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> struct update copies field-wise, base not consumed, leak-free (85)");
  }
}

// STRUCT UPDATE OVER A CALL BASE: `P { listed, ..f(...) }` — the base is a
// function RESULT, so the update hoists it to a temp, reads the unlisted
// fields from it field-wise (the heap field copies like `base.field` reads),
// and drops the temp. This is the options idiom the std teaches for optional
// knobs (`Spec { prec: 3, ..fmt::spec() }`): the defaults come from a call,
// no constant needed.
{
  const name = "struct/update-call-base";
  const src = [
    "struct P { x: i32, tag: string }",
    "",
    "fn base(x: i32, tag: string) -> P {",
    "  P { x: x, tag: tag }",
    "}",
    "",
    "fn main() -> i32 {",
    "  let a = P { x: 7, ..base(1, \"orig\") };",
    "  let b = P { tag: \"two\", ..base(1, \"gone\") };",
    "  if a.tag != \"orig\" || a.x != 7 { return -1; }",
    "  if b.x != 1 || b.tag != \"two\" { return -2; }",
    "  a.x + a.tag.len() + b.x + b.tag.len()",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-struct-update-call-base.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // 7+4 + 1+3 = 15: the listed init overrides, the unlisted field copies
    // from the call result in both directions (a drops base's x, b drops
    // base's tag).
    if (instance.exports.main() !== 15) {
      why.push("main()=" + instance.exports.main() + ", want 15");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> struct update over a call base reads the result field-wise, drops the temp, leak-free (15)");
  }
}

// CHAR STRING-IFICATION AND APPEND: `c as string` builds the UTF-8 string
// through the formatter's own helper; `s += c` appends the bare scalar; and
// `s + c` still refuses with the spellings that work named.
{
  const name = "char/as-string-and-append";
  const src = [
    "fn main() -> i32 {",
    "  let mut s = \"ab\";",
    "  s += 'c';",
    "  let d = 'd';",
    "  s += d;",
    "  let t = '\u{1f600}' as string;",
    "  if t.len() != 4 { return -1; }",
    "  if s != \"abcd\" { return -2; }",
    "  println(s + t);",
    "  s.charsCount() * 10 + t.charsCount()",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-char-string.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    let out = "";
    const instance = await instantiateRho(c.wasm.slice(), (t, fd) => { if (fd === 1) out += t; });
    if (instance.exports.main() !== 41) {
      why.push("main()=" + instance.exports.main() + ", want 41");
    }
    if (out !== "abcd\u{1f600}\n") why.push("stdout " + JSON.stringify(out));
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> `c as string` renders the scalar, `s += c` appends it, leak-free (41)");
  }
}


// VALUE STRUCTS: the value lane's leak/scope law. A value struct is never
// born on the heap — the literal assembles fields into consecutive wasm
// locals, every copy is those locals' plain copies, and scope end destroys
// trivially (nothing to drop). The probe compiles copies, re-binds, member
// writes, an argument pass (each field one wasm parameter), a nested value
// struct, and a scope exit, checks the results, and pins the leak counter
// at 0 through every stage.
{
  const name = "valuestruct/copy-and-scope-law";
  const src = [
    "value struct Point { x: i32, y: i32 }",
    "",
    "value struct Seg { a: Point, b: Point, w: i64 }",
    "",
    "fn dot(p: Point, q: Point) -> i32 {",
    "  p.x * q.x + p.y * q.y",
    "}",
    "",
    "fn mutate(p: Point) -> i32 {",
    "  let mut local = p;",
    "  local.x = 1000;",
    "  local.x + local.y",
    "}",
    "",
    "fn main() -> i32 {",
    "  let a = Point { x: 3, y: 4 };",
    "  {",
    "    let mut b = a;",
    "    b.x = 30;",
    "    if a.x != 3 || b.x != 30 { return -1; }",
    "    let c = b;",
    "    b.y = 40;",
    "    if c.y != 4 || b.y != 40 { return -2; }",
    "    let mid = mutate(b);",
    "    if mid != 1040 { return -3; }",
    "    if b.x != 30 { return -4; }",
    "  }",
    "  let seg = Seg { a: a, b: Point { x: 7, y: 8 }, w: 12 };",
    "  if dot(seg.a, seg.b) != 53 { return -5; }",
    "  if seg.w != 12 { return -6; }",
    "  dot(a, a)",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-valuestruct-copy-scope.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // dot(a, a) = 3*3 + 4*4 = 25: every copy stayed independent and every
    // scope exit dropped nothing (there is nothing to drop).
    if (instance.exports.main() !== 25) {
      why.push("main()=" + instance.exports.main() + ", want 25");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0 (a value struct never allocates)");
    // The wasm-text law, pinned cheaply: no allocation call anywhere.
    if (c.ir !== undefined) {
      let allocs = 0;
      for (const f of c.ir.funcs) {
        if (f.extern !== undefined) continue;
        for (const ins of f.body) {
          if (ins.k === "call" && ins.func === "rho_alloc") allocs++;
          if (ins.k === "allocStruct" || ins.k === "allocEnum") allocs++;
        }
      }
      if (allocs !== 0) why.push(allocs + " heap allocations survived, want 0");
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> value-struct copies are field-wise, scopes destroy trivially, zero heap allocations, leak counter 0 (25)");
  }
}

// FIXED ARRAYS: the third lane of the data-layout trio. A `[T; N]` is an
// anonymous value struct — N same-typed members stored inline (no heap
// object, no RC), copies are member-wise, and the E0215 index law proves
// every index a compile-time literal. The probe compiles a literal, a
// whole-array copy (independence checked), element writes, a parameter pass
// (the flattened ABI), a nested array, a fixed array of value structs, and
// an unrolled `for` (break and continue), checks the results, and pins the
// leak counter and the IR allocation scan at 0.
{
  const name = "fixarr/inline-copy-and-index-law";
  const src = [
    "value struct P { x: i32, y: i32 }",
    "",
    "fn sum3(a: [i32; 3]) -> i32 {",
    "  a[0] + a[1] + a[2]",
    "}",
    "",
    "fn main() -> i32 {",
    "  let mut a: [i32; 3] = [1, 2, 3];",
    "  let b = a;",
    "  a[1] = 20;",
    "  if b[1] != 2 || a[1] != 20 { return -1; }",
    "  let mut t = sum3(b);",
    "  for v in a { t += v; }",
    "  let mut grid: [[i32; 2]; 2] = [[1, 2], [3, 4]];",
    "  grid[1][0] = 30;",
    "  grid[0] = [8, 9];",
    "  for pair in grid {",
    "    if pair[0] + pair[1] == 5 { continue; }",
    "    t = t * 10 + pair[0] + pair[1];",
    "  }",
    "  let mut pts: [P; 2] = [P { x: 1, y: 2 }, P { x: 3, y: 4 }];",
    "  pts[0].x = 30;",
    "  if pts[1].x != 3 { return -2; }",
    "  for p in pts { t += p.x * 10 + p.y; }",
    "  t",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-fixarr-inline-copy-index.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // sum3(b)=6; the unrolled for over a=[1,20,3] adds 24 (t=30); the grid:
    // pair [8,9] (sum 17) makes t=30*10+17=317, pair [30,4] (sum 34) makes
    // t=317*10+34=3204; pts adds 30*10+2=302 and 3*10+4=34 (t=3540). Every
    // copy stayed independent, every index was a compile-time constant, and
    // nothing ever touched the heap.
    if (instance.exports.main() !== 3540) {
      why.push("main()=" + instance.exports.main() + ", want 3540");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0 (a fixed array never allocates)");
    // The wasm-text law, pinned cheaply: no allocation call anywhere.
    if (c.ir !== undefined) {
      let allocs = 0;
      for (const f of c.ir.funcs) {
        if (f.extern !== undefined) continue;
        for (const ins of f.body) {
          if (ins.k === "call" && ins.func === "rho_alloc") allocs++;
          if (ins.k === "allocStruct" || ins.k === "allocEnum") allocs++;
        }
      }
      if (allocs !== 0) why.push(allocs + " heap allocations survived, want 0");
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> fixed-array copies are element-wise, indexes are compile-time constants, zero heap allocations, leak counter 0 (3540)");
  }
}

// SLICES: the view's no-allocation and outlives law. A slice is three
// scalar words (owner, start, len) copied out of the source binding — no
// heap object, no RC traffic, nothing for the leak counter to see — and it
// never outlives the owner whose scope protects it: the move law silences
// the source binding, the loop rule refuses a fresh view of an outer
// binding, and the outlives comparison refuses a view bound into a
// shallower scope. The probe compiles the full surface (creation over an
// array and over Bytes, re-slices, element reads/writes through the view,
// a slice parameter, for-in, the empty range), checks the results, scans
// the IR for allocation shapes the views must not contribute, and pins the
// leak counter at 0.
{
  const name = "slices/view-no-alloc-outlives";
  const src = [
    "fn sum(v: Slice[i32]) -> i32 {",
    "  let mut total = 0;",
    "  for x in v { total += x; }",
    "  return total;",
    "}",
    "",
    "fn window(v: Slice[i32]) -> i32 {",
    "  let w = v[1..3];",
    "  w[0] * 10 + w[1]",
    "}",
    "",
    "fn main() -> i32 {",
    "  let xs: Array[i32] = Array.new();",
    "  xs.push(1); xs.push(2); xs.push(3); xs.push(4);",
    "  let ys = xs;",
    "  let s = xs[0..xs.len()];",
    "  s[0] = 10;",
    "  let mut acc = sum(s) * 100 + window(s) * 10 + s.len();",
    "  let none = s[2..2];",
    "  acc += none.len();",
    "  acc += ys.get(0) + ys.get(1);",
    "  let buf = Bytes.new();",
    "  buf.push(200); buf.push(30);",
    "  let b = buf[0..2];",
    "  acc += (b[0] as i32) + (b[1] as i32) + b.len();",
    "  acc",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-slices.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].code + " " + c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // sum(s) = 10+2+3+4 = 19 -> 1900; window: s[1..3] = [2,3] -> 23 -> 230;
    // s.len() = 4 -> acc = 2134; + 0 (empty view) + ys.get(0)+ys.get(1) =
    // 10+2 -> 2146; bytes 200+30+2 -> 2378.
    if (instance.exports.main() !== 2378) {
      why.push("main()=" + instance.exports.main() + ", want 2378");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0 (a view never allocates; the owner arrays are dropped at scope end)");
    // The IR law, pinned like the value-struct probe's: no allocation shape
    // anywhere (the arrays grow inside the runtime helpers; the views
    // contribute no allocStruct/allocEnum/rho_alloc of their own).
    if (c.ir !== undefined) {
      let allocs = 0;
      for (const f of c.ir.funcs) {
        if (f.extern !== undefined) continue;
        for (const ins of f.body) {
          if (ins.k === "call" && ins.func === "rho_alloc") allocs++;
          if (ins.k === "allocStruct" || ins.k === "allocEnum") allocs++;
        }
      }
      if (allocs !== 0) why.push(allocs + " heap allocations survived, want 0");
    }
    // The outlives law through the real checker: the dangling shapes refuse
    // with E0216.
    const refused = compile(
      "fn main() -> i32 {\n  let t: Slice[i32];\n  if true {\n    let xs: Array[i32] = Array.new();\n    t = xs[0..1];\n  }\n  return 0;\n}",
      { path: "probe-slices-outlives.rho" },
    );
    if (refused.ok || !refused.diagnostics.some((d) => d.code === "E0216")) {
      why.push("outlives refusal missing: ok=" + refused.ok);
    }
    const loopRule = compile(
      "fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  let mut n = 0;\n  while n < 2 {\n    let s = xs[0..1];\n    n += s.len();\n  }\n  return n;\n}",
      { path: "probe-slices-loop.rho" },
    );
    if (loopRule.ok || !loopRule.diagnostics.some((d) => d.code === "E0216")) {
      why.push("loop-rule refusal missing: ok=" + loopRule.ok);
    }
    const moved = compile(
      "fn main() -> i32 {\n  let xs: Array[i32] = Array.new();\n  xs.push(1);\n  let s = xs[0..1];\n  xs.push(2);\n  return s.len();\n}",
      { path: "probe-slices-move.rho" },
    );
    if (moved.ok) {
      why.push("the move law did not silence the sliced binding");
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> views are three words at zero allocation, the move/loop/outlives laws refuse the dangling shapes, leak counter 0 (2378)");
  }
}

// DTS-POINTER-LAW: the raw --dts flavor's rich rows claim. A pub fn whose
// signature carries string / Bytes / Array[byte] / Array[i32] / struct /
// enum / Option / Result declares every one of them `number` — the heap
// object's pointer, the same law the import side and the composites always
// spelled — and never the JS row (`string`, `Uint8Array`, the array
// unions): a direct WebAssembly.Instance host passes a pointer, and a JS
// value into that slot silently coerces (a string becomes ToNumber's NaN,
// i.e. pointer 0). The header states the law; the i64 row keeps bigint.
{
  const name = "dts/pointer-law";
  const src2 = [
    "struct Point {",
    "  x: i32,",
    "  y: i32,",
    "}",
    "",
    "enum Shape {",
    "  Unit,",
    "}",
    "",
    "pub fn greet(name: string, times: i32) -> string {",
    "  let mut out = \"\";",
    "  for i in 0..times { out = out + name; }",
    "  out",
    "}",
    "",
    "pub fn bytesLen(b: Bytes) -> i32 { b.len() as i32 }",
    "",
    "pub fn double(a: Array[i32]) -> Array[i32] {",
    "  let out: Array[i32] = Array.new();",
    "  for v in a { out.push(v * 2); }",
    "  out",
    "}",
    "",
    "pub fn mkPoint(x: i32, y: i32) -> Point { Point { x: x, y: y } }",
    "",
    "pub fn area(s: Shape) -> i32 { 0 }",
    "",
    "pub fn maybe(flag: bool) -> Option[string] { if flag { Some(\"y\") } else { None } }",
    "",
    "pub fn wide(v: i64) -> i64 { v }",
    "",
    "fn main() -> i32 { 0 }",
    "",
  ].join("\n");
  const c = compile(src2, { build: { library: true, moduleName: "rich" } });
  const dts = c.ok ? generateDeclarations(c.wasm, { moduleName: "rich" }) : undefined;
  const why = [];
  if (!c.ok) why.push("the rich-surface library did not compile: " + c.diagnostics.map((d) => d.message).join("; "));
  if (dts === undefined) why.push("no declarations generated");
  const wantRows = [
    "export declare function greet(name: number, times: number): number;",
    "export declare function bytesLen(b: number): number;",
    "export declare function double(a: number): number;",
    "export declare function mkPoint(x: number, y: number): number;",
    "export declare function area(s: number): number;",
    "export declare function maybe(flag: boolean): number;",
    "export declare function wide(v: bigint): bigint;",
  ];
  for (const row of wantRows) {
    if (!dts?.text.includes(row)) why.push("missing pointer row: " + row);
  }
  for (const banned of ['string): string', "b: Uint8Array", "a: number[] | Int32Array", "RichPoint", "RichShape"]) {
    if (dts?.text.includes(banned)) why.push("the JS row leaked into the raw flavor: " + banned);
  }
  if (!dts?.text.includes("Non-scalar values cross as one number")) {
    why.push("the header does not state the pointer law");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> rich rows spell the pointer: greet/bytesLen/double/mkPoint/area/maybe all `number`, i64 keeps bigint, no JS row leaks, header states the law");
  }
}


// ERRGO: the From-conversion path through the real pipeline. A `?` whose
// operand's error type differs from the function's consults the project's
// `impl From[E] for F` header (one `fn from(e: E) -> F`, no self) and the
// early-return carries the CONVERTED value; the same program exercises the
// other two sugars the pipeline composes with — a single-payload variant
// standing where the fn type `(string) -> NetErr` is expected, and a
// light `fn(a, b) => ...` closure typed by its parameter's known fn type.
// The refusal shape (no From impl in scope) must answer through the same
// pipeline with the pointed diagnostic naming both types. Every run is
// leak-checked; the From bridge moves heap payloads (a string) across the
// conversion, so this is where an RC imbalance would show.
{
  const name = "errgo/from-conversion";
  const src = [
    "enum ParseErr {",
    "  BadStart(char),",
    "}",
    "",
    "enum NetErr {",
    "  Offline(string),",
    "  BadAt(ParseErr, i32),",
    "}",
    "",
    "impl From[ParseErr] for NetErr {",
    "  fn from(e: ParseErr) -> NetErr {",
    "    return NetErr::BadAt(e, 3);",
    "  }",
    "}",
    "",
    "fn inner() -> Result[i32, ParseErr] {",
    "  return Result::Err(ParseErr::BadStart('x'));",
    "}",
    "",
    "fn outer(s: string) -> Result[i32, NetErr] {",
    "  let v = inner()?;",
    "  return Result::Ok(v);",
    "}",
    "",
    "fn lift(r: Result[i32, ParseErr]) -> Result[i32, NetErr] {",
    "  let v = r?;",
    "  return Result::Ok(v);",
    "}",
    "",
    "fn score(v: Result[i32, NetErr]) -> i32 {",
    "  return match v {",
    "    Ok(n) => n,",
    "    Err(e) => match e {",
    "      NetErr::Offline(h) => h.len(),",
    "      NetErr::BadAt(p, at) => at * 100,",
    "    },",
    "  };",
    "}",
    "",
    "fn build(f: (string) -> NetErr, s: string) -> NetErr {",
    "  return f(s);",
    "}",
    "",
    "fn apply(f: (i32, i32) -> i32, a: i32, b: i32) -> i32 {",
    "  return f(a, b);",
    "}",
    "",
    "fn main() -> i32 {",
    "  let a = score(lift(inner()));",
    '  let b = score(Result::Err(build(NetErr::Offline, "abcd")));',
    "  let c = apply(fn(p, q) => p * 10 + q, 4, 2);",
    "  return a + b + c;",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-errgo.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].code + " " + c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // a: the ? hit, the From bridge wrapped the error with the stage tag 3
    //   -> 300; b: the variant-as-constructor built the Offline error, and
    //   the score ladder read its payload -> 4; c: the light closure typed
    //   by the parameter's fn type ran through call_indirect -> 42.
    if (instance.exports.main() !== 346) {
      why.push("main()=" + instance.exports.main() + ", want 346");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0 (the From bridge must move the payload, not leak it)");
  }
  // The refusal: the same ? without any From impl in scope names both
  // error types and the header that would bridge them (E0200, the ? site).
  const bad = compile(src.replace("impl From[ParseErr] for NetErr {", "impl From[ParseErr] for NetErrX {"), { path: "probe-errgo-neg.rho" });
  if (bad.ok) {
    why.push("the mismatched ? compiled without any From[ParseErr] for NetErr impl");
  } else {
    const hit = bad.diagnostics.find((d) => d.message.includes("no From[ParseErr] for NetErr"));
    if (!hit) why.push("the refusal did not name the missing pair: " + JSON.stringify(bad.diagnostics.map((d) => d.message)));
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> the ? crossing error enums converts through impl From[E] for F, the early return carries the converted value, the variant constructor and light closure compose, leak counter 0 (346); the no-impl shape refuses naming both types");
  }
}

// MUTATING METHODS (mut self): the receiver rides the borrowed ABI — the
// callee reads the caller's own pointer (no retain at the site, no drop in
// the callee), writes fields through it, and the caller's binding stays
// fully usable. The probe runs a counter through plain calls, a field-chain
// receiver (`m.stats.add(...)`), a reborrow inside a mut body (`self.bump()`
// via a helper), a `let` alias observing every write, and `weak_upgrade`
// DURING the call (the object must still be alive — a callee-side drop would
// have killed it). Then the white-box IR check: the mut call site performs
// zero RC operations on the receiver (its producer is a `borrowed` load, no
// dup), the callee's borrowed parameter is never dropped, and the run ends
// leak-free.
{
  const name = "mutself/borrowed-receiver-leakfree";
  const src = [
    "struct Stats { n: i64, hits: i32 }",
    "",
    "struct Meter { stats: Stats }",
    "",
    "impl Stats {",
    "  fn add(mut self, v: i64) {",
    "    self.n = self.n + v;",
    "    self.hits = self.hits + 1;",
    "  }",
    "}",
    "",
    "impl Meter {",
    "  fn bump(mut self) { self.stats.add(10); }",
    "  fn bumpTwice(mut self) {",
    "    self.bump();",
    "    self.bump();",
    "  }",
    "}",
    "",
    "fn main() -> i64 {",
    "  let mut m = Meter { stats: Stats { n: 0, hits: 0 } };",
    "  let w = weak_new(m);",
    "  let alias = m;",
    "  m.bump();",
    "  m.stats.add(5);",
    "  m.bumpTwice();",
    "  let up = weak_upgrade(w);",
    "  let alive = if up.isSome() { 100i64 } else { 0i64 };",
    "  if alias.stats.n != 35 || alias.stats.hits != 4 { return -1; }",
    "  return m.stats.n + alive;",
    "}",
  ];
  const c = compile(src.join("\n"), { path: "probe-mutself-borrowed-recv.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // n: 10 + 5 + 10 + 10 = 35; the weak upgrade during the same frame
    // answers Some (+100); hits = 4. The alias sees every write — the
    // mutation landed in the caller's object, never in a copy.
    if (instance.exports.main() !== 135n) {
      why.push("main()=" + instance.exports.main() + ", want 135");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
    // The white-box RC law, pinned cheaply on the lowered module: the mut
    // call site's receiver producer is a `borrowed` load (no dup feeding
    // the call, `borrowRecv` on the call), and the callee's borrowed param
    // slot is never dropped.
    if (c.ir !== undefined) {
      const collect = (instrs, out) => {
        for (const ins of instrs) {
          out.push(ins);
          for (const key of ["then", "else", "body", "condInstrs"]) {
            if (ins[key]) collect(ins[key], out);
          }
        }
        return out;
      };
      for (const f of c.ir.funcs) {
        const all = collect(f.body, []);
        if (f.name === "main") {
          const call = all.find((i) => i.k === "call" && i.func === "Meter__bump" && i.borrowRecv === true);
          if (call === undefined) {
            why.push("the mut call site carries no borrowRecv");
            continue;
          }
          const recvTmp = call.args[0];
          const producer = all.find((i) => i.k === "loadLocal" && i.dst === recvTmp);
          if (producer === undefined || producer.borrow !== true) {
            why.push("the mut call's receiver was not read as a borrowed load (no borrowing loadLocal producer)");
          }
          const dupFeed = all.find((i) => i.k === "dup" && i.dst === recvTmp);
          if (dupFeed !== undefined) why.push("a dup feeds the mut call's receiver temp");
        }
        if (f.name === "Meter__bump" && f.params[0]?.borrowedRecv !== true) {
          why.push("Meter__bump's receiver param is not marked borrowedRecv");
        }
        if (f.name === "Meter__bump" || f.name === "Meter__bumpTwice" || f.name === "Stats__add") {
          const dropped = collect(f.body, []).some((i) => i.k === "drop" && i.local === 0);
          if (dropped) why.push(f.name + " drops its borrowed receiver param");
        }
      }
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> mutation through the borrowed view: alias-visible, weak_upgrade answers during the call, site reads a borrowed load (no dup), callee never drops the receiver, leak-free (135)");
  }
}

// MUTSELF x STD: the stateful std wrappers run their whole push/pop pipeline
// through the mut-self methods — the survey W-9 shape (`h.push(v)`, the
// while-let drain over `h.pop()`) against the REAL std/pqueue.rho and
// std/deque.rho units via a multi-file project compile, mirrored on the JS
// side (pqueue pops ascending under `less`; the deque drain pairs shift/pop
// exactly as rho's popFront/popBack do). The claim is the borrowed-receiver
// pipeline at scale: growth, wraparound and 400 method calls end leak-free
// with the mirror's exact sums — no compat free fn is involved anywhere.
{
  const name = "mutself/std-wrapper-push-pop";
  const src = [
    'import "../std/pqueue.rho";',
    'import "../std/deque.rho";',
    "",
    "fn lessInt(a: i32, b: i32) -> bool {",
    "  a < b",
    "}",
    "",
    "fn main() -> i32 {",
    "  let mut h = pqueue::new(lessInt);",
    "  let mut i = 0;",
    "  while i < 200 {",
    "    h.push(i % 17);",
    "    i += 1;",
    "  }",
    "  let mut sum = 0;",
    "  let mut pops = 0;",
    "  while let Option::Some(v) = h.pop() {",
    "    sum += v;",
    "    pops += 1;",
    "  }",
    "  if !h.isEmpty() || pops != 200 {",
    "    return -1;",
    "  }",
    "  let mut d = deque::new(0);",
    "  let mut j = 0;",
    "  while j < 100 {",
    "    d.pushBack(j);",
    "    d.pushFront(j);",
    "    j += 1;",
    "  }",
    "  while let Option::Some(v) = d.popFront() {",
    "    match d.popBack() {",
    "      Option::Some(w) => {",
    "        sum += v - w;",
    "      },",
    "      Option::None => {",
    "        return -2;",
    "      },",
    "    }",
    "  }",
    "  if !d.isEmpty() {",
    "    return -3;",
    "  }",
    "  return sum + pops;",
    "}",
  ];
  const pc = compileProject(src.join("\n"), {
    path: join(claimDir, "stdmut-probe.rho"),
    resolve: (p, importingFile) => {
      const target = p.startsWith("/") ? p : join(dirname(importingFile), p);
      try {
        return readFileSync(target, "utf8");
      } catch {
        return null;
      }
    },
  });
  const why = [];
  if (!pc.result.ok) {
    why.push("compile: " + (pc.result.diagnostics[0] ? pc.result.diagnostics[0].message : "?"));
  } else if (!pc.result.rcVerify?.ok) {
    why.push("rc verify failed");
  } else {
    // The JS twin: pqueue's multiset pops ascending; the deque drain pops
    // front/back pairs in the same interleaving rho spells.
    let want = 0;
    const heapMirror = [];
    for (let i = 0; i < 200; i++) heapMirror.push(i % 17);
    heapMirror.sort((a, b) => a - b);
    for (const v of heapMirror) want += v;
    const dequeMirror = [];
    for (let j = 0; j < 100; j++) {
      dequeMirror.push(j);
      dequeMirror.unshift(j);
    }
    while (dequeMirror.length > 0) {
      want += dequeMirror.shift() - dequeMirror.pop();
    }
    want += 200; // pops
    const instance = await instantiateRho(pc.result.wasm.slice());
    const got = instance.exports.main();
    if (got !== want) {
      why.push("main()=" + got + ", want " + want);
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> the std wrappers' push/pop run through the mut-self methods against the real units: mirror-exact sums (pqueue drain + deque both-ends), growth and wraparound included, leak-free");
  }
}

// ERRGO: the From-conversion path through the real pipeline. A `?` whose
// operand's error type differs from the function's consults the project's
// `impl From[E] for F` header (one `fn from(e: E) -> F`, no self) and the
// early-return carries the CONVERTED value; the same program exercises the
// other two sugars the pipeline composes with — a single-payload variant
// standing where the fn type `(string) -> NetErr` is expected, and a
// light `fn(a, b) => ...` closure typed by its parameter's known fn type.
// The refusal shape (no From impl in scope) must answer through the same
// pipeline with the pointed diagnostic naming both types. Every run is
// leak-checked; the From bridge moves heap payloads (a string) across the
// conversion, so this is where an RC imbalance would show.
{
  const name = "errgo/from-conversion";
  const src = [
    "enum ParseErr {",
    "  BadStart(char),",
    "}",
    "",
    "enum NetErr {",
    "  Offline(string),",
    "  BadAt(ParseErr, i32),",
    "}",
    "",
    "impl From[ParseErr] for NetErr {",
    "  fn from(e: ParseErr) -> NetErr {",
    "    return NetErr::BadAt(e, 3);",
    "  }",
    "}",
    "",
    "fn inner() -> Result[i32, ParseErr] {",
    "  return Result::Err(ParseErr::BadStart('x'));",
    "}",
    "",
    "fn outer(s: string) -> Result[i32, NetErr] {",
    "  let v = inner()?;",
    "  return Result::Ok(v);",
    "}",
    "",
    "fn lift(r: Result[i32, ParseErr]) -> Result[i32, NetErr] {",
    "  let v = r?;",
    "  return Result::Ok(v);",
    "}",
    "",
    "fn score(v: Result[i32, NetErr]) -> i32 {",
    "  return match v {",
    "    Ok(n) => n,",
    "    Err(e) => match e {",
    "      NetErr::Offline(h) => h.len(),",
    "      NetErr::BadAt(p, at) => at * 100,",
    "    },",
    "  };",
    "}",
    "",
    "fn build(f: (string) -> NetErr, s: string) -> NetErr {",
    "  return f(s);",
    "}",
    "",
    "fn apply(f: (i32, i32) -> i32, a: i32, b: i32) -> i32 {",
    "  return f(a, b);",
    "}",
    "",
    "fn main() -> i32 {",
    "  let a = score(lift(inner()));",
    '  let b = score(Result::Err(build(NetErr::Offline, "abcd")));',
    "  let c = apply(fn(p, q) => p * 10 + q, 4, 2);",
    "  return a + b + c;",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-errgo.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].code + " " + c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // a: the ? hit, the From bridge wrapped the error with the stage tag 3
    //   -> 300; b: the variant-as-constructor built the Offline error, and
    //   the score ladder read its payload -> 4; c: the light closure typed
    //   by the parameter's fn type ran through call_indirect -> 42.
    if (instance.exports.main() !== 346) {
      why.push("main()=" + instance.exports.main() + ", want 346");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0 (the From bridge must move the payload, not leak it)");
  }
  // The refusal: the same ? without any From impl in scope names both
  // error types and the header that would bridge them (E0200, the ? site).
  const bad = compile(src.replace("impl From[ParseErr] for NetErr {", "impl From[ParseErr] for NetErrX {"), { path: "probe-errgo-neg.rho" });
  if (bad.ok) {
    why.push("the mismatched ? compiled without any From[ParseErr] for NetErr impl");
  } else {
    const hit = bad.diagnostics.find((d) => d.message.includes("no From[ParseErr] for NetErr"));
    if (!hit) why.push("the refusal did not name the missing pair: " + JSON.stringify(bad.diagnostics.map((d) => d.message)));
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> the ? crossing error enums converts through impl From[E] for F, the early return carries the converted value, the variant constructor and light closure compose, leak counter 0 (346); the no-impl shape refuses naming both types");
  }
}

// FIELD PUNNING: `P { x, y }` is sugar for `P { x: x, y: y }` — the parser
// desugars each pun to the longhand ident at the name's span, so the
// checker, the RC pass and the lowering see exactly the expression the pun
// abbreviates and the balance verifier has nothing new to see. The probe
// compiles a punning-heavy construction path through the real pipeline:
// plain literals, the struct update's listed fields, nested mixed
// punned/longhand literals, a generic struct body, a value struct's
// copy law, and the move law staying put (`vx` reads back 30 after `v.x`
// is written — the pun copied, it did not alias). It also pins the
// formatter's canonical form: punned prints punned, longhand `x: x` stays
// longhand, fmt-of-fmt is a fixpoint.
{
  const name = "structlit/field-punning-law";
  const src = [
    "struct P {",
    "  x: i32,",
    "  y: i32,",
    "}",
    "",
    "struct Inner { a: i32, b: i32 }",
    "",
    "struct Outer { in: Inner, tag: string }",
    "",
    "struct Pair[T] { lo: T, hi: T }",
    "",
    "value struct V { x: i32, y: i32 }",
    "",
    "fn main() -> i32 {",
    "  let x = 3;",
    "  let y = 4;",
    "  let p = P { x, y };",
    "  let b = P { y, x: 10, ..p };",
    "  if b.x != 10 || b.y != 4 { return -1; }",
    "  let a = 5;",
    "  let tag = \"t\";",
    "  let o = Outer { in: Inner { a, b: 9 }, tag };",
    "  if o.in.a + o.in.b != 14 || o.tag != \"t\" { return -2; }",
    "  let lo = 1;",
    "  let hi = 2;",
    "  let pr = Pair { lo, hi };",
    "  if pr.lo + pr.hi != 3 { return -3; }",
    "  let vx = 30;",
    "  let vy = 40;",
    "  let mut v = V { x: vx, y: vy };",
    "  v.x = 300;",
    "  if v.x != 300 || vx != 30 { return -4; }",
    "  p.x * 10000 + p.y * 1000 + b.x + b.y + v.x + v.y",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-structlit-field-punning.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // 30000 + 4000 + 10 + 4 + 300 + 40 = 34354.
    if (instance.exports.main() !== 34354) {
      why.push("main()=" + instance.exports.main() + ", want 34354");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
    // The longhand-identity law, pinned on the IR: the punned program's
    // function bodies must equal its longhand twin's byte-for-byte.
    const longhand = src
      .replace("P { x, y }", "P { x: x, y: y }")
      .replace("P { y, x: 10, ..p }", "P { y: y, x: 10, ..p }")
      .replace("Inner { a, b: 9 }", "Inner { a: a, b: 9 }")
      .replace("Pair { lo, hi }", "Pair { lo: lo, hi: hi }");
    const c2 = compile(longhand, { path: "probe-structlit-field-punning-longhand.rho" });
    if (!c2.ok) {
      why.push("longhand twin did not compile: " + c2.diagnostics.map((d) => d.message).join("; "));
    } else if (c.ir !== undefined && c2.ir !== undefined) {
      const shape = (ir) => JSON.stringify(ir.funcs.filter((f) => f.extern === undefined).map((f) => f.body));
      if (shape(c.ir) !== shape(c2.ir)) {
        why.push("the punned IR differs from the longhand twin's IR");
      }
    }
    // The formatter's canonical form: punned stays punned, longhand stays
    // longhand, and reformatting the output is a fixpoint.
    const fmt = formatResult(src);
    if (fmt.unplacedComments !== 0) why.push("formatter lost a comment");
    if (fmt.changed && fmt.text !== formatResult(fmt.text).text) {
      why.push("fmt-of-fmt is not idempotent");
    }
    if (fmt.text.includes("P { x: x") || fmt.text.includes("lo: lo")) {
      why.push("the formatter normalized a punned field to longhand");
    }
    const fmtLonghand = formatResult(longhand);
    if (fmtLonghand.text.includes("P { x, y }") || fmtLonghand.text.includes("Pair { lo, hi }")) {
      why.push("the formatter normalized a longhand field to punned");
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> puns construct, update, nest and instantiate like their longhands (34354), the IR is the longhand twin's byte-for-byte, the formatter's canonical form holds, leak counter 0");
  }
}


// The indexed place: a field write through an index path over a mutable,
// place-addressable base compiles. The place lowers as a bounds-checked
// borrowed element read (the get site flagged borrowRecv + borrowResult, the
// array place read as a borrowed load — zero RC operations on the chain)
// with the store through the shared element object, so an alias sees the
// write, a weak on the replaced field's old object answers None after the
// overwrite, and the run ends leak-free.
{
  const name = "place/indexed-field-write-leakfree";
  const src = [
    "struct Inner { v: i32 }",
    "",
    "struct Item { n: i32, inner: Inner }",
    "",
    "struct Grid { rows: Array[Item] }",
    "",
    "fn main() -> i32 {",
    "  let mut items: Array[Item] = Array.new();",
    "  items.push(Item { n: 1, inner: Inner { v: 2 } });",
    "  items.push(Item { n: 3, inner: Inner { v: 4 } });",
    "  let w = weak_new(items[1].inner);",
    "  // single index over the mut Array binding",
    "  items[0].n = 7;",
    "  // index step, then a heap-struct field step; compound on top",
    "  items[1].inner.v = 11;",
    "  items[1].inner.v += 1;",
    "  // the whole heap field overwrite through the place: the old Inner's",
    "  // last strong reference releases exactly once (the weak proves it)",
    "  items[1].inner = Inner { v: 41 };",
    "  let up = weak_upgrade(w);",
    "  let oldGone = if up.isNone() { 1 } else { 0 };",
    "  // field step over the mut root, then the index step",
    "  let mut grid = Grid { rows: items };",
    "  grid.rows[0].n += 1;",
    "  // nested index steps",
    "  let mut outer: Array[Array[Inner]] = Array.new();",
    "  let mut row: Array[Inner] = Array.new();",
    "  row.push(Inner { v: 13 });",
    "  outer.push(row);",
    "  outer[0][0].v = 15;",
    "  // an alias taken before the writes reads every one of them",
    "  let alias = grid.rows;",
    "  let sum = alias[0].n + alias[1].inner.v + outer[0][0].v;",
    "  if sum != 7 + 1 + 41 + 15 { return -1; }",
    "  return sum + oldGone;",
    "}",
  ];
  const c = compile(src.join("\n"), { path: "probe-indexed-place.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // 8 + 41 + 15 = 64, +1 for the weak proving the replaced Inner released.
    if (instance.exports.main() !== 65) {
      why.push("main()=" + instance.exports.main() + ", want 65");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
    // The white-box RC law, pinned on the lowered module: every indexed
    // place's element read is a borrowResult get whose receiver was read as
    // a borrowed load; no dup feeds any place chain, the borrowed element
    // temps are never dup'd or dropped, and the heap-field overwrite carries
    // its dropField.
    if (c.ir !== undefined) {
      const collect = (instrs, out) => {
        for (const ins of instrs) {
          out.push(ins);
          for (const key of ["then", "else", "body", "condInstrs"]) {
            if (ins[key]) collect(ins[key], out);
          }
        }
        return out;
      };
      const gets = [];
      for (const f of c.ir.funcs) {
        const all = collect(f.body, []);
        for (const ins of all) {
          if (ins.k === "call" && ins.func === "rho_array_get" && ins.borrowResult === true) {
            gets.push({ f: f.name, ins, all });
          }
        }
        if (f.name === "main") {
          const dropFields = all.filter((i) => i.k === "dropField");
          if (dropFields.length !== 1) {
            why.push("the heap-field overwrite carries " + dropFields.length + " dropField(s), want exactly 1");
          }
        }
      }
      if (gets.length < 5) {
        why.push("only " + gets.length + " borrowResult element reads, want the five write sites' reads");
      }
      for (const { f, ins, all } of gets) {
        const recvTmp = ins.args[0];
        // The receiver is a borrowed read: a `loadLocal borrow` (the root
        // binding), a `loadField borrowed` step (a field chain over the
        // root), or another borrowResult get's result (a nested index chain
        // — each element read rides the previous one).
        const borrowedLoad = all.some((i) => i.k === "loadLocal" && i.dst === recvTmp && i.borrow === true);
        const borrowedField = all.some((i) => i.k === "loadField" && i.borrowed === true && i.dst === recvTmp);
        const chainedGet = all.some((i) => i.k === "call" && i.borrowResult === true && i.dst === recvTmp && i !== ins);
        if (!borrowedLoad && !borrowedField && !chainedGet) {
          why.push(f + ": the place's array receiver was not read as a borrowed place");
        }
        const elemTmp = ins.dst;
        if (all.some((i) => (i.k === "dup" && i.dst === recvTmp) || (i.k === "dup" && i.dst === elemTmp))) {
          why.push(f + ": a dup rides the place chain");
        }
        if (all.some((i) => i.k === "drop" && i.local === elemTmp)) {
          why.push(f + ": the borrowed element pointer is dropped (it is not this frame's)");
        }
      }
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> field writes through indexed places: single index, index-then-field, field-then-index and nested indexes all land in the shared element (alias reads them back), the replaced field's weak answers None, every place read is a borrowed get with zero chain RC ops, leak counter 0 (65)");
  }
}


// POST-INLINE CLOSURE DEVIRTUALIZATION: a closure value passed as an argument
// kills the lowerer's devirt fact, but when the argument-receiving function
// inlines, its parameter becomes a plain local of the caller's frame holding
// the caller's closure object — and the inlined body's dispatch is statically
// known again (src/devirt.ts, immediately after the inliner). The probe runs
// the shape in a loop (checksum, leak-free) and white-boxes the module: zero
// `callIndirect` instructions anywhere, and main carries exactly one direct
// call to the hoisted body (one loop-body site). A red means the pass stopped
// firing on this shape (silent perf rot the timing-free suites cannot see)
// or rewrote a site it should not have (the loop-carried-reassignment shapes
// in packages/compiler/test/devirt.test.ts pin the refusals).
{
  const name = "devirt/post-inline-inlined-caller";
  const src = [
    "fn twice(x: i32) -> i32 { return x * 2; }",
    "",
    "fn apply(f: (i32) -> i32, v: i32) -> i32 {",
    "  return f(v);",
    "}",
    "",
    "fn main() -> i32 {",
    "  let mut acc = 0;",
    "  let mut i = 0;",
    "  while i < 5 {",
    "    acc = acc + apply(twice, i);",
    "    i += 1;",
    "  }",
    "  acc",
    "}",
  ].join("\n");
  const c = compile(src, { path: "probe-devirt.rho" });
  const why = [];
  if (!c.ok) {
    why.push("compile: " + (c.diagnostics[0] ? c.diagnostics[0].code + " " + c.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(c.wasm.slice());
    // 2*(0+1+2+3+4): every iteration dispatches through the inlined apply's
    // parameter, each to twice's own hoisted body.
    if (instance.exports.main() !== 20) {
      why.push("main()=" + instance.exports.main() + ", want 20");
    }
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) why.push("end live " + live + ", want 0");
    const main = c.ir.funcs.find((f) => f.name === "main");
    const indirect = [];
    let directFnref = 0;
    // main is the reachable root here (apply's pre-inline copy stays in the
    // IR but the emitter's reachability walk drops it from the module).
    const stack = [main.body];
    while (stack.length > 0) {
      for (const ins of stack.pop()) {
        if (ins.k === "callIndirect") indirect.push("main");
        else if (ins.k === "call" && ins.func.startsWith("fnref$twice$")) directFnref += 1;
        else if (ins.k === "if") stack.push(ins.then, ins.else);
        else if (ins.k === "while") stack.push(ins.condInstrs, ins.body);
        else if (ins.k === "blockScope") stack.push(ins.body);
      }
    }
    if (indirect.length > 0) why.push("callIndirect survived in " + indirect.join(", "));
    if (directFnref !== 1) why.push("direct fnref$twice$ sites " + directFnref + ", want exactly 1");
  }
  // The refusal twin: the same shape with the callee reassigned inside the
  // loop keeps its dispatch indirect (the back-edge can put a different
  // object in the slot) and still answers its own value.
  const reassigned = compile(src.replace(
    "    i += 1;",
    "    if i == 0 { acc = acc + apply(fn(x: i32) -> i32 { return x * 3; }, 1); }\n    i += 1;",
  ), { path: "probe-devirt-mixed.rho" });
  if (!reassigned.ok) {
    why.push("mixed compile: " + (reassigned.diagnostics[0] ? reassigned.diagnostics[0].message : "?"));
  } else {
    const instance = await instantiateRho(reassigned.wasm.slice());
    if (instance.exports.main() !== 23) {
      why.push("mixed main()=" + instance.exports.main() + ", want 23");
    }
  }
  if (why.length > 0) {
    red++; reds.push(name);
    console.log("RED " + name + " — " + why.join("; "));
  } else {
    green++;
    console.log("OK  " + name + " -> the closure passed through an inlined caller dispatches direct inside the loop (20, one fnref$twice$ site, zero callIndirect in the module), leak counter 0; the mixed-reassignment twin stays correct (23)");
  }
}


console.log("\nGREEN=" + green + " RED=" + red + (skip ? " SKIP=" + skip : ""));
if (reds.length) console.log("RED LIST: " + reds.join(", "));
