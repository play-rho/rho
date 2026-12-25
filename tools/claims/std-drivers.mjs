// The remaining std unit driver laws: font, pdf, tex, case mapping,
// unicode, random, crypto, securerandom, dsp, regex, video, audio, and
// the scale drivers (image, audio and nn at their largest inputs).
// Each PROJECT probe pins the exact stdout its driver prints; the font
// and tex probes embed the fixture font.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

import { buildFont, toBase64 } from "../../tools/fonttools/mkfont.mjs";
import { texFontB64, corpus as texCorpus } from "../texfixture.mjs";

// audio/dsp's driver law table: the exact stdout the dsp probes pin (the
// size-4 DFT pairs, the bin-centered sine at bin 64 and its mirror, the
// seeded Parseval and round-trip numbers, the convolution twin, the
// pinned Hann values, the RBJ biquad sanity, and every positioned error).

const DSP_OUT = [
  "dft4=true re=10.0,-2.0,-2.0,-1.9999999999999998 im=0.0,2.0,0.0,-2.0 mag=10.0,2.8284271247461903,2.0,2.82842712474619",
  "delta=true",
  "sine peak=64 mirror=960 mag=512.0 off=true windowed=64,960",
  "roundtrip=true dev=2.5299207173645755e-14 parseval=true",
  "conv=0.0,1.0,2.5,4.0,1.5 dev=0.0 commute=true scale=true",
  "hann8=0.0,0.1882550990706332,0.6112604669781572,0.9504844339512095,0.9504844339512095,0.6112604669781573,0.1882550990706333,0.0 mean=true",
  "biquad y0=true dcLp=true dcHp=true fcLp=true fcHp=true nyq=true",
  "err: length must be a power of two err: re and im lengths differ err: re and im lengths differ untouched=true err: sample rate must be positive err: cutoff must be inside (0, sample rate / 2) err: cutoff must be inside (0, sample rate / 2) err: q must be positive",
].join("\n") + "\n";

// audio/video's driver law table: every y4m byte synthesized in the driver
// (no binary fixture), the accepted subset decoded field by field, the
// plane copies and the moving-bar analysis numbers pinned exactly, the
// positioned error of every malformed stream, and the writer's canonical
// bytes round-tripping through the reader (the header law documented
// from ffmpeg-generated reference files, pinned in tools/std-tests-media.test.mjs).

const VIDEO_OUT = [
  "ok 10x8 25:1 mono=false prog=true frames=3",
  "y0 len=80 mean=100.0",
  "u0 len=20 mean=50.0",
  "v0 len=20 mean=200.0",
  "score1=0.0",
  "ok 6x4 8:1 mono=true prog=true frames=2",
  "u0 none",
  "v1 none",
  "y1 len=24 mean=90.0",
  "score2=60.0",
  "ok 4x4 10:1 mono=false prog=true frames=1",
  "u0 len=4 mean=128.0",
  "ok 7x5 30000:1001 mono=false prog=false frames=2",
  "u0 len=12 mean=128.0",
  "y1 len=35 mean=16.0",
  "ok 12x8 25:1 mono=false prog=true frames=3",
  "y0 len=96 mean=43.375",
  "y1 len=96 mean=43.375",
  "y2 len=96 mean=43.375",
  "score5=54.75",
  "flip=255.0",
  "y5 err frame out of range",
  "empty=0 score=0.0",
  "y0 err frame out of range",
  "chroma c00=0 c11=1 c44=4 c75=12 c93=10",
  "chromatie s1=true s4=true",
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
// tools/std-tests-text.test.mjs twin additionally recomputes the vector table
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
  // The empty-match replace law: findAll's one-character advance bounds
  // every replace spelling, so an always-empty pattern splices once per
  // position with the text's own characters riding between, a greedy star
  // keeps its middle match between the framing empties, replaceFirst
  // answers one splice before the untouched tail, the empty text answers
  // its one splice, and a 1000-character haystack under the always-empty
  // pattern returns identical — termination, never a loop.
  "repEmptyAll=-a-b-",
  "repEmptyKeep=-a--",
  "repEmptyFirst=-ab",
  "repEmptyText=-",
  "repEmptyLoop=true",
  // The scratch-reuse pin: the same rows the battery appends, asserted
  // here because the probes re-run the whole driver.
  "reuse snapshot=1",
  "reuse isMatch20=20 hits=20",
  "reuse find20=80 groups=40",
  "reuse findAll20=160 pieces=60",
  "reuse repFirstNone20=40 same=20",
  "reuse liveFlat=true snapLen=1",
  // The cross-document reuse row: 200 distinct documents through one
  // Regex, each held to its own value (sum 19900 = 0+..+199).
  "reuse crossDocs=200 sum=19900",
].join("\n") + "\n";

// std/regex's leak law, stated in one raw probe: compile, isMatch, find
// with group extraction, findAll over a generated haystack, split and
// replaceAll with a $2=$1 expansion, plus the pathological (a+)+$
// answering in the same linear pass (the no-backtracking law) — every
// intermediate dropped, zero live objects at exit.

// audio/audio's driver law table: the mix clip law, the stereo round trip,
// the exact fade endpoints (linear factors and the 60 dB exponential
// floor), the rms reference, the resample identity and hand-computed 2:1
// case, the absolute-index phase law, the ADSR endpoints, the echo taps
// as powers of two, the wav/dsp bridges, and every documented error.

const AUDIO_OUT = [
  "mix=0.5,1.0,-1.0 into=true kept=true",
  "stereo dup=true avg=true twin=true odd=params",
  "gain=0.5,-1.0 norm=0.33333334,-1.0 peak=-1.0 silent=params",
  "fade in=0.0 1.0 0.53333336 out=0.0 1.0 0.46666667 expin=1.0 0.001 expout=0.001 1.0 long=params",
  "meter half=0.5 exact=true dev=1.1298126101344508e-8 dbfs=-6.0206 dev=7.120809097926895e-8 peak=0.9975891",
  "resample id=3 exact=true up=16000:0.0,0.5,1.0,1.0 zero=params wrap=params huge=params up44=44100:16",
  "concat=0.25,0.5,-0.25 rate=8000 mm=rates ch=params",
  "tone ident=true drift=2.4492937051703357e-16 0.0 pk=1.0 sq=1.0 1.0 1.0 -1.0 range=saw=-1.0 0.0 tripeak=1.0 nyq=params",
  "adsr=0.0 0.5 0.5 0.0 over=params",
  "adsrrel head=0.0 pre=0.5 tail=0.0",
  "effects sc=0.24491866 -0.7615942 len=9 taps=1.0 0.5 0.25 0.125 0.0625 rest=true zero=params",
  "bridge wav rate=8000 ch=1 worst=3.0517578125e-5 ok=true spec bins=128 peak=16 mag=63.999999452343324 odd=params",
  // The i32 lane twin, direct: the f32-grid scale saturating at the i32
  // bounds (the PCM asymmetry), the empty clip's EmptyBuffer.
  "lane-run lane=2147483647,1073741824,-2147483648,2147483647,-2147483648 empty=empty",
  "errors empty rates params params params params params params empty params params params",
].join("\n") + "\n";

// graphics/image's scale-driver law table: the generated 512x512 LCG raster
// through the real encode/decode pipeline — the largest allocation shape
// any std driver exercises. tools/std-tests-image.test.mjs's JS twin recomputes every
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

// nn/nn's scale-driver law table: the blocked matmul's second tile
// (gridM(40,33) x gridM(33,37), remainders 8 x 1 x 5 over the 32-wide
// grid so every clamp edge fires), bit-equal to the naive twin and
// pinned cell for cell from the JS side, plus the ofShape alias law,
// the sigmoid infinities and the shape accessor.

const NN_SCALE_OUT = [
  "gen aSum=30.0 bSum=0.0",
  "blocked diff=0 plain=0 shape=40x37 sum=108.0625 head=5.125,-6.875,6.0625,1.9375,-7.4375,5.5,1.375,-8.0,2.3125,-7.0625,5.875,1.75",
  "laws alias=true sig=1.0,0.0 shape=40x33",
].join("\n") + "\n";

// audio/audio's scale-driver law table: the 8000 -> 44100 resample over one
// second of seeded signal (the JS twin recomputes every f32 blend), the
// echo taps across the 2^20 frame boundary, the 100k-frame ADSR seams,
// and the 2^16 spectrum through audio's f32 lane.

const AUDIO_SCALE_OUT = [
  "gen n=8000 sum=-55.554473876953125 head=-0.010223389,-0.86325073,0.14968872,-0.5010376,-0.15377808,-0.7258606,0.21731567,0.5662842",
  "rs rate=44100 n=44100 sum=-309.50052951580074 head=-0.010223389,-0.16496758,-0.31971177,-0.47445595,-0.62920016,-0.7839443,-0.77367103,-0.58991784",
  "echo n=2097152 taps=1.0 0.5 0.25 0.125 0.0625 last=0.0 silent=true",
  "adsr n=100000 pins=0.0 0.0001 0.9999 1.0 0.250075 0.25 0.25 0.0",
  "spec bins=65536 peak=64512 mirror=1024 mag=32767.99974372074",
].join("\n") + "\n";

export const stdDrivers = [
  // The futex pattern library's single-threaded laws through the real
  // threads pipeline: the handoff's woken count (no waiters), the
  // generation wait's fast path in both widths, and the barrier's rounds
  // (one party releases every round, the sense flips 0 -> 1 -> 0 -> 1,
  // the parties cell stores). The cross-thread proofs are
  // tools/threads.test.mjs's — this probe pins the library's laws as
  // claims of the toolchain itself, leak-free under the tier's build.
  ["threads/futex-patterns", "THREADS " + `import "std/atomic";

#[cfg(threads)]
fn probe() -> i32 {
  let base = atomic.regionBase();
  // The handoff: store, then notify — the woken count answers zero
  // waiters.
  let woke = atomic.handoffI32(base + 0, 41, 1);
  // The generation counter: the fast path answers fresh in both widths.
  // The wide cell is handed over first — a poll whose cell still holds
  // the seen value parks forever under the wait's infinite timeout.
  let wokeW = atomic.handoffI64(base + 8, 4242i64, 1);
  let gen = atomic.waitPastI32(base + 0, 0);
  let genW = atomic.waitPastI64(base + 8, 0i64);
  // The barrier: one party is always the last; the sense flips every
  // round and the parties cell stores 1.
  atomic.barrierInit(base + 16, 1);
  let s1 = atomic.barrierWait(base + 16, 0);
  let s2 = atomic.barrierWait(base + 16, s1);
  let s3 = atomic.barrierWait(base + 16, s2);
  let parties = atomic.loadI32(base + 24);
  woke + wokeW + (gen - 41) + (genW as i32 - 4242) + (s1 - 1) + s2 + (s3 - 1) + (parties - 1)
}

fn main() -> i32 {
  probe()
}
`, "", 0],
  // The width matrix as a claim (a single-threaded run's cells live in the
  // region exactly as a pool run's would, which is what lets the
  // primitives drive here): a narrow store TRUNCATES its i32 operand to
  // the byte or half it writes and a narrow load ZERO-EXTENDS the answer
  // (0x1FF stored reads 255, 0x1FFFF stored reads 65535); the 32-bit rmw
  // family answers the OLD value each step (add, sub, and, or, xor, xchg)
  // and the 64-bit family answers wide the same way.
  ["threads/atomic-width-matrix", "THREADS " + `import "std/atomic";

#[cfg(threads)]
fn probe() -> i32 {
  let base = atomic.regionBase();
  atomic.storeI8(base + 0, 0x1FF);
  let b = atomic.loadI8(base + 0);
  atomic.storeI16(base + 2, 0x1FFFF);
  let h = atomic.loadI16(base + 2);
  atomic.storeI32(base + 4, 10);
  let a1 = atomic.addI32(base + 4, 5);
  let a2 = atomic.subI32(base + 4, 3);
  let a3 = atomic.andI32(base + 4, 0xF);
  let a4 = atomic.orI32(base + 4, 0x10);
  let a5 = atomic.xorI32(base + 4, 0x1);
  let a6 = atomic.xchgI32(base + 4, 99);
  let a7 = atomic.loadI32(base + 4);
  atomic.storeI64(base + 8, 1000i64);
  let w1 = atomic.addI64(base + 8, 33i64);
  let w2 = atomic.xchgI64(base + 8, 7i64);
  let w3 = atomic.loadI64(base + 8);
  let mut score = 0;
  if b == 255 { score += 1; }
  if h == 65535 { score += 2; }
  if a1 == 10 && a2 == 15 && a3 == 12 && a4 == 12 && a5 == 28 && a6 == 29 && a7 == 99 {
    score += 4;
  }
  if w1 == 1000i64 && w2 == 1033i64 && w3 == 7i64 {
    score += 8;
  }
  return score;
}

fn main() -> i32 {
  probe()
}
`, "", 15],
  // The cas law: a compare-exchange CLAIMS exactly once — the hit answers
  // the old value and moves the cell, the retry with the stale expected
  // answers the moved value and leaves the cell alone, in both widths.
  ["threads/cas-claims-once", "THREADS " + `import "std/atomic";

#[cfg(threads)]
fn probe() -> i32 {
  let base = atomic.regionBase();
  atomic.storeI32(base + 0, 41);
  let hit = atomic.casI32(base + 0, 41, 77);
  let miss = atomic.casI32(base + 0, 41, 5);
  let now = atomic.loadI32(base + 0);
  atomic.storeI64(base + 8, 9i64);
  let wHit = atomic.casI64(base + 8, 9i64, 11i64);
  let wMiss = atomic.casI64(base + 8, 9i64, 13i64);
  let wNow = atomic.loadI64(base + 8);
  let ok = hit == 41 && miss == 77 && now == 77 && wHit == 9i64 && wMiss == 11i64 && wNow == 11i64;
  return if ok { 3 } else { 1 };
}

fn main() -> i32 {
  probe()
}
`, "", 3],
  ["svg/arc-stroke-pipeline-leakfree", "STDDEP " + `import "graphics/geom";
import "graphics/image";
import "graphics/svg";

fn main() -> i32 {
  let w = 64;
  let h = 64;
  let canvas = image.newImage(w, h);
  // The fill half: radii 12 cannot span the 48-wide chord, so F.6.6
  // scales them to 24 and the arc is the exact half disc over it.
  let pen = svg.SvgFill {
    transform: geom.matIdentity(),
    rule: geom.FillRule.Nonzero,
    tol: 0.25,
    r: 40,
    g: 60,
    b: 80,
  };
  let filled = match svg.fillPath(canvas, "M 8 40 A 12 12 0 0 1 56 40 L 56 56 L 8 56 Z", pen) {
    Result.Ok(n) => n,
    Result.Err(_) => -1,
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
  let recipe = svg.SvgStroke {
    transform: geom.matIdentity(),
    tol: 0.25,
    width: 3.0,
    cap: geom.LineCap.Round,
    join: geom.LineJoin.Miter,
    miterLimit: 4.0,
    r: 200,
    g: 30,
    b: 30,
  };
  let stroked = match svg.strokePath(canvas, "M 4 12 L 30 12 L 30 26", recipe) {
    Result.Ok(n) => n,
    Result.Err(_) => -1,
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
  let refused = svg.strokePath(canvas, "M 8 8 A 4 4 0 2 9 20 20", recipe);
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
  // graphics/font — the showcase chain the capability survey asked for: the
  // builder-built fixture (tools/fonttools/mkfont.mjs, ground truth) parses, the
  // 'C' glyph's outline (two rings, the hole) walks through
  // pathPolyT's flatten-under-transform, fillRings paints it onto a
  // graphics/image canvas (the nonzero rule cuts the counter), every painted
  // pixel recounts, the probes pin the hole and the body, and the
  // metrics/advance/kern surface answers its pinned numbers — every
  // allocation through the whole parse -> flatten -> fill churn
  // released by main's end (the zero-live-objects law below).
  ["font/parse-flatten-fill-leakfree", "STDDEP " + `import "graphics/font";
import "graphics/geom";
import "graphics/image";
import "std/base64";

fn main() -> i32 {
  match base64.decode("${toBase64(buildFont())}") {
    Result.Err(_) => {
      return 1;
    },
    Result.Ok(data) => {
      match font.faceNew(data) {
        Result.Err(_) => {
          return 2;
        },
        Result.Ok(face) => {
          if face.numGlyphs != 4 || face.unitsPerEm != 1000 {
            return 3;
          }
          let m = font.metrics(face, 12.0);
          if m.asc != 9.6 || m.desc != -2.4 {
            return 4;
          }
          if font.advance(face, 66) != 800.0 || font.advance(face, 90) != 0.0 {
            return 5;
          }
          if font.kern(face, 65, 66) != -100.0 || font.kern(face, 66, 65) != 0.0 {
            return 6;
          }
          match font.glyphPath(face, 67) {
            Result.Err(_) => {
              return 7;
            },
            Result.Ok(p) => {
              let toCanvas = geom.matCompose(geom.matTranslate(0.0, 50.0), geom.matScale(0.1, -0.1));
              match font.pathPolyT(p, toCanvas, 0.25) {
                Result.Err(_) => {
                  return 8;
                },
                Result.Ok(poly) => {
                  let canvas = image.newImage(60, 56);
                  match geom.fillRings(canvas, poly, geom.FillRule.Nonzero, 255, 10, 10) {
                    Result.Err(_) => {
                      return 9;
                    },
                    Result.Ok(painted) => {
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
fn probe(img: image.Image, x: i32, y: i32) -> i32 {
  let at = (y * img.width + x) * 3;
  if img.pixels[at] == 255 && img.pixels[at + 1] == 10 && img.pixels[at + 2] == 10 {
    return 1;
  }
  0
}
`, "", 0],
  // graphics/pdf — the writer chain end to end: the builder
  // appends a page, the fill color state paints a rect, the base-14
  // quick text writes its BT block, writePdf spells the fixed layout
  // (catalog, page tree, font resource, page pair, xref, trailer), a
  // second write is bit-identical, and the whole build -> write churn
  // releases (the zero-live-objects law below). The pinned length and
  // checksum are the JS twin's (tools/pdf-oracle.mjs's writePdfTwin).
  ["pdf/write-parse-leakfree", "STDDEP " + `import "graphics/pdf";
import "graphics/color";
import "std/hash";

fn main() -> i32 {
  let doc = pdf.pdfNew();
  match pdf.addPage(doc, 200.0, 100.0) {
    Result.Err(_) => {
      return 1;
    },
    Result.Ok(_) => {},
  }
  match pdf.setFillRgb(doc, 0, color.navy()) {
    Result.Err(_) => {
      return 2;
    },
    Result.Ok(_) => {},
  }
  match pdf.rect(doc, 0, 10.0, 10.0, 180.0, 80.0) {
    Result.Err(_) => {
      return 3;
    },
    Result.Ok(_) => {},
  }
  match pdf.fill(doc, 0) {
    Result.Err(_) => {
      return 4;
    },
    Result.Ok(_) => {},
  }
  match pdf.drawText(doc, 0, 20.0, 50.0, 12.0, "probe") {
    Result.Err(_) => {
      return 5;
    },
    Result.Ok(_) => {},
  }
  let bytes = pdf.writePdf(doc);
  let again = pdf.writePdf(doc);
  let mut det = bytes.len() == again.len();
  let mut i = 0;
  while det && i < bytes.len() {
    if bytes[i] != again[i] {
      det = false;
    }
    i += 1;
  }
  println("pdf len=\${bytes.len()} crc=\${hash.crc32Bytes(bytes)} det=\${det}");
  0
}
`, "pdf len=683 crc=-283127310 det=true\n", 0],
  ["tex/paragraph-typeset-svg-leakfree", "STDDEP " + `import "graphics/tex";
import "graphics/hyphen";
import "graphics/font";
import "std/base64";
import "graphics/svg";
import "graphics/geom";

// The whole kernel on the committed fixture: assemble, break (the DP),
// place, render, re-parse every path — leak-free.
fn main() -> i32 {
  match base64.decode("${texFontB64}") {
    Result.Err(_) => {
      return 1;
    },
    Result.Ok(data) => {
      match font.faceNew(data) {
        Result.Err(_) => {
          return 2;
        },
        Result.Ok(face) => {
          match tex.fontNew(face, 10.0) {
            Result.Err(_) => {
              return 3;
            },
            Result.Ok(f) => {
              match tex.typesetNew(f, 300.0, 120.0) {
                Result.Err(_) => {
                  return 4;
                },
                Result.Ok(t) => {
                  let nodes = tex.paraOf(t, "${texCorpus.golden}");
                  if nodes.len() == 0 || nodes.len() % 7 != 0 {
                    return 5;
                  }
                  match tex.breakPara(t, nodes) {
                    Result.Err(_) => {
                      return 6;
                    },
                    Result.Ok(b) => {
                      if tex.overfullCount(b) != 0 || b.at.len() < 2 || b.total <= 0 {
                        return 7;
                      }
                      match tex.layout(t, nodes, b) {
                        Result.Err(_) => {
                          return 8;
                        },
                        Result.Ok(laid) => {
                          if laid.cp.len() == 0 || laid.lineStart.len() != b.at.len() {
                            return 9;
                          }
                          if laid.totalDemerits != b.total {
                            return 10;
                          }
                          let page = tex.svgOf(t, laid, 0, 24.0);
                          if page.len() < 1000 {
                            return 11;
                          }
                          // Every emitted path re-parses through graphics/svg.
                          let paths = countPaths(page, 0);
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

// Count <path d="..."> elements and parse each d — a loop: a page of
// glyphs is one frame per path, and the stack budget is bytes, not calls.
fn countPaths(doc: string, from: i32) -> i32 {
  let mut count = 0;
  let mut at = indexOfFrom(doc, "<path d=\\\"", from);
  while at >= 0 {
    let cs = doc.chars();
    let dStart = at + 9;
    let mut dEnd = dStart;
    while cs[dEnd] as i32 != 34 {
      dEnd += 1;
    }
    let d = sliceOf(doc, dStart, dEnd);
    match svg.pathPoly(d, geom.matIdentity(), 0.25) {
      Result.Err(_) => {
        return -1000000;
      },
      Result.Ok(_) => {},
    }
    count += 1;
    at = indexOfFrom(doc, "<path d=\\\"", dEnd);
  }
  count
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
  let cs = case.upper(s).chars();
  cs.get(0) as i32
}

fn oneLow(s: string) -> i32 {
  let cs = case.lower(s).chars();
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
  let up = case.upper(s);
  let low = case.lower(up);
  if low != s { return 18; }
  0
}
`, "", 0],
  // std/unicode's laws over the generated UCD tables: the canonical forms
  // (the composition round trip, the Hangul algorithmic pair, the composition
  // EXCLUSION staying decomposed, idempotence), the extended grapheme
  // clusters (the CR x LF pair, the ZWJ family, the regional-indicator pair
  // and its odd-run tail, the GB9c virama conjunct, a lone ZWJ breaking, the
  // starts law) and the East Asian width column — then the allocation-heavy
  // churn (every call parses the table blobs into fresh arrays) leak-checked
  // by the zero-live-objects law. The vectors' exact answers are pinned by
  // the std suite's host oracle; this probe pins the laws in the language.
  ["unicode/forms-graphemes-width-leakfree", "STDDEP " + `import "std/unicode";

fn main() -> i32 {
  // The forms: the decomposed spelling composes, the composed answer
  // decomposes back, and the Hangul syllable rides its algorithmic law.
  if unicode.nfc("e\\u{0301}") != "\\u{00E9}" { return 1; }
  if unicode.nfd("\\u{00E9}") != "e\\u{0301}" { return 2; }
  if unicode.nfd("\\u{AC01}") != "\\u{1100}\\u{1161}\\u{11A8}" { return 3; }
  if unicode.nfc(unicode.nfd("\\u{AC01}")) != "\\u{AC01}" { return 4; }
  // The composition exclusion stays decomposed under NFC, and NFC is
  // idempotent.
  let deva = unicode.nfd("\\u{0958}");
  if unicode.nfc(deva) != deva { return 5; }
  let mixed = "\\u{1F468}\\u{200D}\\u{1F469} \\u{AC01} e\\u{0301} \\u{1F1EB}\\u{1F1F7}";
  if unicode.nfc(unicode.nfc(mixed)) != unicode.nfc(mixed) { return 6; }
  // The grapheme clusters: the family through two ZWJs, the CR x LF pair,
  // the flag pair, the odd-run tail, the virama conjunct; a lone ZWJ breaks,
  // and the starts answer 0 first, ascending, bounded.
  if unicode.graphemeCount("\\u{1F468}\\u{200D}\\u{1F469}\\u{200D}\\u{1F467}") != 1 { return 7; }
  if unicode.graphemeCount("\\r\\n") != 1 { return 8; }
  if unicode.graphemeCount("\\u{1F1EB}\\u{1F1F7}") != 1 { return 9; }
  if unicode.graphemeCount("\\u{1F1EB}\\u{1F1F7}\\u{1F1EB}") != 2 { return 10; }
  if unicode.graphemeCount("\\u{0915}\\u{094D}\\u{0915}") != 1 { return 11; }
  if unicode.graphemeCount("a\\u{200D}b") != 2 { return 12; }
  let starts = unicode.graphemeStarts("a\\u{0301}b");
  if starts.len() != 2 || starts[0] != 0 || starts[1] != 2 { return 13; }
  // The concatenation law: the clusters rebuild the string exactly.
  let pieces = unicode.graphemes(mixed);
  let mut rebuilt = "";
  let mut k = 0;
  while k < pieces.len() {
    rebuilt += pieces[k];
    k += 1;
  }
  if rebuilt != mixed { return 14; }
  // NFC keeps the cluster count.
  if unicode.graphemeCount(unicode.nfc(mixed)) != unicode.graphemeCount(mixed) { return 15; }
  // The width column: the ideograph is two cells, Latin one, the emoji two,
  // the empty string zero; the wide flag answers the spot code points.
  if unicode.columnWidth("\\u{6F22}A") != 3 { return 16; }
  if unicode.columnWidth("\\u{1F600}x") != 3 { return 17; }
  if unicode.columnWidth("") != 0 { return 18; }
  if unicode.isWideChar('A') { return 19; }
  if !unicode.isWideChar('\\u{6F22}') { return 20; }
  if unicode.isWideChar('\\u{1F600}') != true { return 21; }
  // The churn: forms, clusters and widths over growing strings, every
  // intermediate dropped — the probe ends at zero live objects.
  let mut i = 0;
  let mut churn = "";
  while i < 60 {
    churn += "\\u{1F468}\\u{200D}\\u{1F469}\\u{1F1EB}\\u{1F1F7}e\\u{0301}\\u{AC00}\\u{6F22}";
    let f = unicode.nfc(churn);
    let d = unicode.nfd(churn);
    let g = unicode.graphemeCount(f);
    let w = unicode.columnWidth(d);
    if g <= 0 || w <= 0 { return 22; }
    i += 1;
  }
  0
}
`, "", 0],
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
  let mut cur = random.xoshiro256new(9);
  let mut i = 0;
  while i < 100 {
    let b0 = random.nextBernoulli(cur, 0.0);
    cur = b0.0;
    if b0.1 { return 1; }
    let b1 = random.nextBernoulli(cur, 1.0);
    cur = b1.0;
    if !b1.1 { return 2; }
    let bn = random.nextBernoulli(cur, 0.0 / 0.0);
    cur = bn.0;
    if bn.1 { return 3; }
    i += 1;
  }
  // Every exponential draw is positive; every gauss is finite.
  let mut emin = 1.0 / 0.0;
  let mut gsum: f64 = 0.0;
  i = 0;
  while i < 2000 {
    let ep = random.nextExponential(cur);
    cur = ep.0;
    if ep.1 <= 0.0 { return 4; }
    if ep.1 < emin { emin = ep.1; }
    let gp = random.nextGauss(cur);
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
  let g2 = random.nextGaussPair(cur);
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
  let sh = random.shuffle(cur, items);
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

  // crypto/crypto: the canonical specification vectors held IN CODE — the
  // FIPS 180-4 published digests for both hashes (the std suite pins the
  // same values against node:crypto; these probes re-check the unit's
  // surface through the pipeline on its own), RFC 4231's published HMAC
  // test cases for both widths (test case 5's RFC value is its 128-bit
  // truncation: the first 16 bytes of the full tag checked here), and
  // ctEqual's laws over fixed digests — equal contents true, a first-byte
  // and a last-byte mismatch false (the fold never short-circuits), a
  // length mismatch false up front, the empty pair true.
  ["crypto/sha2-fips-vectors", "STDDEP " + `import "crypto/crypto";
import "std/hex";

fn is(got: Bytes, want: string) -> bool {
  hex.encode(got, false) == want
}

fn main() -> i32 {
  // SHA-256: the published FIPS 180-4 vectors.
  if !is(crypto.sha256(Bytes.new()), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855") { return 1; }
  if !is(crypto.sha256Str("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad") { return 2; }
  if !is(crypto.sha256Str("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"), "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1") { return 3; }
  if !is(crypto.sha256Str("abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu"), "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1") { return 4; }
  // SHA-512: the same published shapes.
  if !is(crypto.sha512(Bytes.new()), "cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e") { return 5; }
  if !is(crypto.sha512Str("abc"), "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f") { return 6; }
  if !is(crypto.sha512Str("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"), "204a8fc6dda82f0a0ced7beb8e08a41657c16ef468b228a8279be331a703c33596fd15c13b1b07f9aa1d3bea57789ca031ad85c7a71dd70354ec631238ca3445") { return 7; }
  if !is(crypto.sha512Str("abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu"), "8e959b75dae313da8cf4f72814fc143f8f7779c6eb9f7fa17299aeadb6889018501d289e4900f7e4331b99dec4b5433ac7d329eeb6dd26545e96e55b874be909") { return 8; }
  // The block-boundary pair: 55 bytes of 0x61 pad to exactly one block,
  // 56 to two — the lengths the padding law turns on.
  let mut b55: Bytes = Bytes.new(55);
  let mut i = 0;
  while i < 55 {
    b55.push(97);
    i += 1;
  }
  let mut b56: Bytes = Bytes.new(56);
  i = 0;
  while i < 56 {
    b56.push(97);
    i += 1;
  }
  if !is(crypto.sha256(b55), "9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318") { return 9; }
  if !is(crypto.sha256(b56), "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a") { return 10; }
  0
}
`, "", 0],
  ["crypto/hmac-rfc4231", "STDDEP " + `import "crypto/crypto";
import "std/hex";

fn is(got: Bytes, want: string) -> bool {
  hex.encode(got, false) == want
}

fn fill(n: i32, v: i32) -> Bytes {
  let mut b: Bytes = Bytes.new(n);
  let mut i = 0;
  while i < n {
    b.push(v);
    i += 1;
  }
  b
}

fn rangeKey() -> Bytes {
  let mut b: Bytes = Bytes.new(25);
  let mut i = 1;
  while i <= 25 {
    b.push(i);
    i += 1;
  }
  b
}

fn tc7Msg() -> Bytes {
  match hex.decode("5468697320697320612074657374207573696e672061206c6172676572207468616e20626c6f636b2d73697a65206b657920616e642061206c6172676572207468616e20626c6f636b2d73697a6520646174612e20546865206b6579206e6565647320746f20626520686173686564206265666f7265206265696e6720757365642062792074686520484d414320616c676f726974686d2e") {
    Result.Ok(b) => b,
    Result.Err(_) => Bytes.new(),
  }
}

fn main() -> i32 {
  // RFC 4231 HMAC-SHA-256: test cases 1, 3, 4, 5, 6, 7 (case 2 rides the
  // twin check below through the Str entry points; case 5's RFC value is
  // its 128-bit truncation, the first 16 bytes of the full tag checked
  // here).
  match hex.decode("4869205468657265") {
    Result.Ok(hiThere) => {
      if !is(crypto.hmacSha256(fill(20, 0x0B), hiThere), "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7") { return 1; }
    },
    Result.Err(_) => { return 19; },
  }
  if !is(crypto.hmacSha256(fill(20, 0xAA), fill(50, 0xDD)), "773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe") { return 2; }
  if !is(crypto.hmacSha256(rangeKey(), fill(50, 0xCD)), "82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b") { return 3; }
  match hex.decode("546573742057697468205472756e636174696f6e") {
    Result.Ok(truncation) => {
      if !is(crypto.hmacSha256(fill(20, 0x0C), truncation), "a3b6167473100ee06e0c796c2955552bfa6f7c0a6a8aef8b93f860aab0cd20c5") { return 4; }
    },
    Result.Err(_) => { return 20; },
  }
  match hex.decode("54657374205573696e67204c6172676572205468616e20426c6f636b2d53697a65204b6579202d2048617368204b6579204669727374") {
    Result.Ok(largerKey) => {
      if !is(crypto.hmacSha256(fill(131, 0xAA), largerKey), "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54") { return 5; }
    },
    Result.Err(_) => { return 21; },
  }
  if !is(crypto.hmacSha256(fill(131, 0xAA), tc7Msg()), "9b09ffa71b942fcb27635fbcd5b0e944bfdc63644f0713938a7f51535c3a35e2") { return 6; }
  // HMAC-SHA-512: the same cases.
  match hex.decode("4869205468657265") {
    Result.Ok(hiThere) => {
      if !is(crypto.hmacSha512(fill(20, 0x0B), hiThere), "87aa7cdea5ef619d4ff0b4241a1d6cb02379f4e2ce4ec2787ad0b30545e17cdedaa833b7d6b8a702038b274eaea3f4e4be9d914eeb61f1702e696c203a126854") { return 11; }
    },
    Result.Err(_) => { return 22; },
  }
  if !is(crypto.hmacSha512(fill(20, 0xAA), fill(50, 0xDD)), "fa73b0089d56a284efb0f0756c890be9b1b5dbdd8ee81a3655f83e33b2279d39bf3e848279a722c806b485a47e67c807b946a337bee8942674278859e13292fb") { return 12; }
  if !is(crypto.hmacSha512(rangeKey(), fill(50, 0xCD)), "b0ba465637458c6990e5a8c5f61d4af7e576d97ff94b872de76f8050361ee3dba91ca5c11aa25eb4d679275cc5788063a5f19741120c4f2de2adebeb10a298dd") { return 13; }
  match hex.decode("546573742057697468205472756e636174696f6e") {
    Result.Ok(truncation) => {
      if !is(crypto.hmacSha512(fill(20, 0x0C), truncation), "415fad6271580a531d4179bc891d87a650188707922a4fbb36663a1eb16da008711c5b50ddd0fc235084eb9d3364a1454fb2ef67cd1d29fe6773068ea266e96b") { return 14; }
    },
    Result.Err(_) => { return 23; },
  }
  match hex.decode("54657374205573696e67204c6172676572205468616e20426c6f636b2d53697a65204b6579202d2048617368204b6579204669727374") {
    Result.Ok(largerKey) => {
      if !is(crypto.hmacSha512(fill(131, 0xAA), largerKey), "80b24263c7c1a3ebb71493c1dd7be8b49b46d1f41b4aeec1121b013783f8f3526b56d037e05f2598bd0fd2215d6a1e5295e64f73f63f0aec8b915a985d786598") { return 15; }
    },
    Result.Err(_) => { return 24; },
  }
  if !is(crypto.hmacSha512(fill(131, 0xAA), tc7Msg()), "e37b6a775dc87dbaa4dfa9f96e5e3ffddebd71f8867289865df5a32d20cdc944b6022cac3c4982b10d5eeb55c3e4de15134676fb6de0446065c97440fa8c6a58") { return 16; }
  // Test case 2 through the Str entry points, both widths (the twin
  // check: the string path digests the same UTF-8 bytes).
  if !is(crypto.hmacSha256Str("Jefe", "what do ya want for nothing?"), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843") { return 17; }
  if !is(crypto.hmacSha512Str("Jefe", "what do ya want for nothing?"), "164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea2505549758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737") { return 18; }
  0
}
`, "", 0],
  ["crypto/ct-compare-laws", "STDDEP " + `import "crypto/crypto";

fn twisted(seed: Bytes, flipAt: i32) -> Bytes {
  let mut b: Bytes = Bytes.new(seed.len());
  let mut i = 0;
  while i < seed.len() {
    if i == flipAt {
      b.push(seed[i] ^ 1);
    } else {
      b.push(seed[i]);
    }
    i += 1;
  }
  b
}

fn main() -> i32 {
  // Equal contents true; a FIRST-byte and a LAST-byte mismatch false (the
  // fold never short-circuits — both costs are the walk); a length
  // mismatch false up front (the documented boundary law); the empty pair
  // true.
  let tag = crypto.sha256Str("abc");
  if !crypto.ctEqual(tag, tag) { return 1; }
  if crypto.ctEqual(tag, twisted(tag, 0)) { return 2; }
  if crypto.ctEqual(tag, twisted(tag, tag.len() - 1)) { return 3; }
  if crypto.ctEqual(tag, crypto.sha512Str("abc")) { return 4; }
  if !crypto.ctEqual(Bytes.new(), Bytes.new()) { return 5; }
  0
}
`, "", 0],
  // std/securerandom through the real unit, the probe host's deterministic
  // draw table (call k answers n bytes holding k+i mod 251): the clamp
  // arm answers empty WITHOUT reaching the host (a host call for the zero
  // and negative draws would show table bytes, not emptiness), the first
  // real draw carries exactly the table's run, and the next draw continues
  // it — the marshaled bytes are the host's, in order, at the length asked.
  ["securerandom/host-bytes-through-abi", "STDDEP " + `import "std/securerandom";

fn main() -> i32 {
  if securerandom.secureBytes(0).len() != 0 { return 1; }
  if securerandom.secureBytes(0 - 7).len() != 0 { return 2; }
  let a = securerandom.secureBytes(5);
  if a.len() != 5 { return 3; }
  let mut i = 0;
  while i < 5 {
    if a[i] != i { return 4; }
    i += 1;
  }
  let b = securerandom.secureBytes(3);
  if b.len() != 3 { return 5; }
  if b[0] != 1 || b[1] != 2 || b[2] != 3 { return 6; }
  0
}
`, "", 0],
  ["dsp/fft-peak-bin", "PROJECT dsp", DSP_OUT, 0],
  ["dsp/parseval-roundtrip", "PROJECT dsp", DSP_OUT, 0],
  ["dsp/errors-no-leak", "PROJECT dsp", DSP_OUT, 0],

  // audio/video (the unit compiled as a real multi-file project): every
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
  // RegExp re-derives in tools/std-tests-text.test.mjs, the greedy/lazy upgrade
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
  let re = match regex.compile("(\\\\w+)=(\\\\w+)") {
    Result.Ok(r) => { r }
    Result.Err(_) => { return 1; }
  };
  if !regex.isMatch(re, hay) { return 2; }
  match regex.find(re, hay) {
    Option.Some(m) => {
      match regex.group(m, 1) {
        Option.Some(g) => {
          if g != "user" { return 3; }
        }
        Option.None => { return 4; }
      }
    }
    Option.None => { return 5; }
  }
  let ms = regex.findAll(re, hay);
  if ms.len() != 200 { return 6; }
  let sep = match regex.compile("=") {
    Result.Ok(r) => { r }
    Result.Err(_) => { return 7; }
  };
  let parts = regex.split(sep, hay);
  if parts.len() != 201 { return 8; }
  let mut rep = "";
  match regex.replaceAll(re, hay, "$2=$1") {
    Result.Ok(r) => { rep = r; }
    Result.Err(_) => { return 9; }
  }
  if text.indexOf(rep, "kim=user").unwrapOr(-1) != 26 { return 10; }
  // The catastrophic-backtracking shape a backtracking engine dreads,
  // answered in the same linear pass (and correctly false).
  let evil = match regex.compile("(a+)+$") {
    Result.Ok(r) => { r }
    Result.Err(_) => { return 11; }
  };
  if regex.isMatch(evil, hay) { return 12; }
  0
}
`, "", 0],

  ["video/y4m-frame-count", "PROJECT video", VIDEO_OUT, 0],
  ["video/motion-score", "PROJECT video", VIDEO_OUT, 0],
  ["video/errors-no-leak", "PROJECT video", VIDEO_OUT, 0],
  ["video/writer-roundtrip-no-leak", "PROJECT video", VIDEO_OUT, 0],

  // The bare-variant resolution law across units, raw: audio/video (bare
  // Some/None over Option[Array[byte]]) compiles next to std/text
  // (Option[i32] here, Option[Utf8Err] in its feed section) and std/hash
  // (pulling text transitively) in one project. Every bare constructor —
  // the root's own `Some(bytes)` included — must resolve by the expected
  // type its site carries; no unit's monomorphized Option may answer
  // another unit's bare name. The triple pins the law.
  // Leak-checked at zero live objects.
  ["std/bare-variant-payload-law-leakfree", "STDDEP " + `import "audio/video";
import "std/text";
import "std/hash";

fn monoStream() -> Bytes {
  let mut b = Bytes.new();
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
  match video.read(monoStream()) {
    Result.Ok(v) => {
      // A mono stream: u answers None, the luma plane 24 bytes of 90.
      match video.uPlane(v, 0) {
        Some(_) => { code += 1; },
        None => {},
      }
      match video.yPlane(v, 0) {
        Result.Ok(y) => { if y.len() != 24 { code += 2; } },
        Result.Err(_) => { code += 4; },
      }
    },
    Result.Err(_) => { code += 8; },
  }
  // text's Option[i32], matched bare next door.
  match text.indexOf("y4m frames here", "frames") {
    Some(at) => { if at != 4 { code += 16; } },
    None => { code += 32; },
  }
  // This unit's own bare Some over Option[Array[byte]] while the imported
  // units' instantiations live in the same merged module: it must resolve
  // (and reuse) by expected type, never adopt text's.
  let mut xs: Array[byte] = Array.new();
  xs.push(7 as byte);
  match Some(xs) {
    Some(b) => { if (b[0] as i32) != 7 { code += 64; } },
    None => { code += 128; },
  }
  if hash.fnv1a32Bytes(monoStream()) != -1754506098 { code += 256; }
  if code != 0 { return code; }
  0
}
`, "", 0],

  // audio/audio (the unit compiled as a real multi-file project): every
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
  // graphics/image at scale: the largest driver (std/tests/image_scale_api.rho,
  // a generated 512x512 raster, 787 KB encoded) compiled and run
  // leak-free through the real pipeline — the allocation shape where
  // per-row copying or chunk churn would show.
  ["image/scale-512-leakfree", "PROJECT image_scale", IMAGE_SCALE_OUT, 0],

  // audio/audio at scale: the largest audio driver (std/tests/
  // audio_scale_api.rho — a 2^21-frame echo output over a 2^20-frame
  // clip, a 44100-frame resample, a 100k-frame ADSR and a 2^16 spectrum)
  // compiled and run leak-free through the real pipeline — the
  // allocation shape where per-sample temp churn would show.
  ["audio/scale-leakfree", "PROJECT audio_scale", AUDIO_SCALE_OUT, 0],

  // nn/nn at scale: the blocked matmul's second tile (a 40x33 by 33x37
  // product, two tiles in every dimension with 8 x 1 x 5 remainders)
  // run leak-free and bit-equal to the naive twin, with the ofShape
  // alias, sigmoid infinity and shape laws pinned alongside.
  ["nn/scale-blocked-leakfree", "PROJECT nn_scale", NN_SCALE_OUT, 0],

];

