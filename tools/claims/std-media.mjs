// The raster and vector format units' driver laws: image, design, geom,
// deflate, png and svg. Each PROJECT probe pins the exact stdout its
// std/tests driver prints (the JS oracles live in the std test suites, tools/std-tests-*.test.mjs).
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

// graphics/image's driver law table: the exact stdout the image probes pin
// (the JS oracle recomputing every fixture lives in tools/std-tests-image.test.mjs).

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
  // Node's zlib in tools/std-tests-image.test.mjs).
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
  // -- the media fill-ins (1.2.0): every line recomputed by the JS
  //    oracles in tools/std-tests-image.test.mjs; blursep is the separability law's
  //    own in-driver byte equality against boxDirect, the driver's naive
  //    direct 2D box walk --
  "blurid=true", // radius 0: the fresh-copy identity
  "blursep=true,true", // two passes == the direct box sum, bit for bit
  "blur1 sum=19468 head=181,145,158,172,119,154,142,142,141,112,166,131",
  "blur2 sum=19351",
  "blurneg args blur radius must sit in 0..23169@0",
  // The 5x5 field with the 200-square center: the boundary laws by hand.
  "erode5 c=200,0 sum=600",
  "dilate5 c=200,200 sum=15000",
  "open5 c=200,0 sum=5400",
  "close5 c=200,200 sum=15000",
  "morphconst=true,true,true,true",
  "speck openzero=true closefull=true",
  "erode6 sum=3535 head=58,28,23,58,28,23,75,28,12,43,51,12",
  "dilate6 sum=19709 head=165,119,164,235,151,164,235,197,164,237,215,217",
  "histg len=256 b76=4 b149=3 b29=3 b255=2 total=12",
  "histr len=768 rt=12 gt=12 bt=12 r255=6 g0=7 b255=5",
  "yuv red=76,85,255 green=150,44,21 blue=29,255,107 white=255,128,128 gray=128,128,128",
  "yuvinv 254,0,0 0,255,1 0,0,254 255,255,255",
  "yuvsweep max=1,1,1 grayexact=true",
  "bicid=true",
  "bicconst=true",
  "bic4 sum=5128 head=0,0,255,18,9,237,72,36,183,90,45,165 corners=true",
  "bicup sum=47508",
  "bicdown sum=2604",
  "biczero args resize needs a positive size@0",
].join("\n") + "\n";

// graphics/design's driver law table: the exact stdout the design probes pin
// (the JS oracle lives in tools/std-tests-gfx.test.mjs — the same 43 lines, one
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
  "X.unmapped 0 0.0",
  "X.err the text size must be positive and finite",
  "F.clip 4 0",
  "F.alpha0 0",
  "F.mask true",
  // fillPolyShader: the triangle's quarter-row coverage through the
  // paint law (the hypotenuse cuts both pixels off whole).
  "F.poly 2 191,0,0,191 64,0,0,64",
  "E.err a b c",
  "E.err composite needs a non-empty canvas size",
].join("\n") + "\n";

export const stdMedia = [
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
  ["image/rgba-over-law", "STDDEP " + `import "graphics/image";

fn main() -> i32 {
  // The quantize: round-half-up, the boundaries exact.
  if image.alphaOf(0.0) != 0 || image.alphaOf(1.0) != 255 { return 1; }
  if image.alphaOf(0.5) != 128 || image.alphaOf(0.1) != 26 || image.alphaOf(0.4) != 102 { return 2; }
  // The compose: exact whenever either side is opaque.
  if image.combineAlpha(255, 97) != 97 || image.combineAlpha(97, 255) != 97 { return 3; }
  if image.combineAlpha(128, 128) != 64 || image.combineAlpha(200, 100) != 78 { return 4; }
  // The channel step: identity at ea 0 on dst and 255 on src, the pinned
  // blend in between.
  if image.blendChannel(100, 50, 255) != 100 || image.blendChannel(100, 50, 0) != 50 { return 5; }
  if image.blendChannel(200, 10, 128) != 105 || image.blendChannel(128, 0, 128) != 64 || image.blendChannel(128, 255, 128) != 191 { return 6; }
  // The whole-surface over: half-alpha red over opaque white — the exact
  // composite bytes — then the flatten resolving onto black.
  let mut dst = image.rgbaNew(1, 1);
  dst.pixels[0] = 255;
  dst.pixels[1] = 255;
  dst.pixels[2] = 255;
  dst.pixels[3] = 255;
  let mut src = image.rgbaNew(1, 1);
  src.pixels[0] = 200;
  src.pixels[3] = 128;
  match image.over(src, dst) {
    Result.Err(_) => {
      return 7;
    },
    Result.Ok(o) => {
      // r = blendChannel(200, 255, 128) = 227, g/b = blendChannel(0, 255,
      // 128) = 127, a = blendChannel(255, 255, 128) = 255.
      if o.pixels[0] != 227 || o.pixels[1] != 127 || o.pixels[2] != 127 || o.pixels[3] != 255 {
        return 8;
      }
      let flat = image.imageFromRgba(o);
      // The flatten: alpha 255 keeps the byte, the alpha byte dropped.
      if flat.width != 1 || flat.height != 1 || flat.pixels[0] != 227 || flat.pixels.len() != 3 { return 9; }
    },
  }
  // The RGBA codec round trip: encode color type 6, decode alpha kept,
  // byte for byte (transparent through opaque).
  let mut img = image.rgbaNew(2, 2);
  let mut i = 0;
  while i < 4 {
    img.pixels[i * 4] = i * 61 % 256;
    img.pixels[i * 4 + 1] = i * 37 % 256;
    img.pixels[i * 4 + 2] = i * 11 % 256;
    img.pixels[i * 4 + 3] = i * 85 % 256;
    i += 1;
  }
  match image.decodeRgba(image.encodePngRgba(img)) {
    Result.Err(_) => {
      return 10;
    },
    Result.Ok(back) => {
      if !image.rgbaPixelsEqual(back, img) { return 11; }
    },
  }
  0
}
`, "", 0],

  // image/blur-separable-law — the box blur through the real pipeline,
  // leak free: the seeded 9x7 field blurred at radii 0 (the fresh-copy
  // identity), 1 and 3, each answer byte-equal against boxDirect, the
  // probe's own naive direct 2D box walk (the whole clamped window per
  // pixel, one round-half-up division at the end) — the separability law
  // two implementations agree on — plus the radius refusals.
  ["image/blur-separable-law", "STDDEP " + `import "graphics/image";

fn fillSeed(mut img: image.Image, seed0: i32, gm: i32, bm: i32) -> image.Image {
  let mut seed = seed0;
  let n = img.width * img.height;
  let mut i = 0;
  while i < n {
    seed = seed * 1103515245 + 12345;
    let v = seed >> 16 & 255;
    img.pixels[i * 3] = v;
    img.pixels[i * 3 + 1] = v * gm % 256;
    img.pixels[i * 3 + 2] = v * bm % 256;
    i += 1;
  }
  img
}

fn boxDirect(img: image.Image, radius: i32) -> image.Image {
  let mut out = image.newImage(img.width, img.height);
  let k = 2 * radius + 1;
  let count: i64 = k as i64 * k as i64;
  let mut y = 0;
  while y < img.height {
    let mut x = 0;
    while x < img.width {
      let mut c = 0;
      while c < 3 {
        let mut sum: i64 = 0;
        let mut dy = 0 - radius;
        while dy <= radius {
          let ny = if y + dy < 0 { 0 } else { if y + dy >= img.height { img.height - 1 } else { y + dy } };
          let mut dx = 0 - radius;
          while dx <= radius {
            let nx = if x + dx < 0 { 0 } else { if x + dx >= img.width { img.width - 1 } else { x + dx } };
            sum += img.pixels[(ny * img.width + nx) * 3 + c] as i64;
            dx += 1;
          }
          dy += 1;
        }
        out.pixels[(y * img.width + x) * 3 + c] = ((sum * 2 + count) / (count * 2)) as i32;
        c += 1;
      }
      x += 1;
    }
    y += 1;
  }
  out
}

fn refused(r: Result[image.Image, image.ImageErr]) -> bool {
  match r {
    Result.Err(e) => {
      match e {
        image.ImageErr.BadArgs(_, _) => true,
        _ => false,
      }
    },
    Result.Ok(_) => false,
  }
}

fn main() -> i32 {
  let img = fillSeed(image.newImage(9, 7), 13371337, 3, 7);
  // Radius 0: the fresh-copy identity.
  match image.blurBox(img, 0) {
    Result.Err(_) => {
      return 1;
    },
    Result.Ok(b0) => {
      if !image.pixelsEqual(b0, img) { return 2; }
    },
  }
  // The separability law: the two-pass answer IS the direct box sum.
  match image.blurBox(img, 1) {
    Result.Err(_) => {
      return 3;
    },
    Result.Ok(b1) => {
      if !image.pixelsEqual(b1, boxDirect(img, 1)) { return 4; }
    },
  }
  match image.blurBox(img, 3) {
    Result.Err(_) => {
      return 5;
    },
    Result.Ok(b3) => {
      if !image.pixelsEqual(b3, boxDirect(img, 3)) { return 6; }
    },
  }
  if !refused(image.blurBox(img, 0 - 1)) { return 7; }
  if !refused(image.blurBox(img, 23170)) { return 8; }
  0
}
`, "", 0],

  // image/morphology-boundary-law — the 3x3 min/max through the real
  // pipeline, leak free: the 5x5 field with the 200-square center pins
  // the boundary laws by hand (erosion keeps the center pixel alone,
  // dilation floods the field, opening restores the square exactly,
  // closing keeps the flood), a constant image rides all four unchanged,
  // and the speck laws hold (opening kills an isolated bright speck,
  // closing fills an isolated dark hole).
  ["image/morphology-boundary-law", "STDDEP " + `import "graphics/image";

fn sumOf(img: image.Image) -> i64 {
  let mut sum: i64 = 0;
  let mut i = 0;
  while i < img.pixels.len() {
    sum += img.pixels[i] as i64;
    i += 1;
  }
  sum
}

fn main() -> i32 {
  let mut sq = image.newImage(5, 5);
  let mut y = 1;
  while y <= 3 {
    let mut x = 1;
    while x <= 3 {
      sq.pixels[(y * 5 + x) * 3] = 200;
      sq.pixels[(y * 5 + x) * 3 + 1] = 200;
      sq.pixels[(y * 5 + x) * 3 + 2] = 200;
      x += 1;
    }
    y += 1;
  }
  // Erosion: the center pixel alone (600 = three 200 bytes).
  let er = image.erode3x3(sq);
  if er.pixels[36] != 200 || er.pixels[0] != 0 { return 1; }
  if sumOf(er) != 600 { return 2; }
  // Dilation: the flood (every pixel 200).
  let di = image.dilate3x3(sq);
  if di.pixels[0] != 200 || di.pixels[36] != 200 { return 3; }
  if sumOf(di) != 15000 { return 4; }
  // Opening: the square restored exactly.
  let op = image.open3x3(sq);
  if op.pixels[36] != 200 || op.pixels[0] != 0 { return 5; }
  if sumOf(op) != 5400 { return 6; }
  // Closing: the flood kept.
  let cl = image.close3x3(sq);
  if cl.pixels[0] != 200 || sumOf(cl) != 15000 { return 7; }
  // A constant image rides all four unchanged.
  let mut konst = image.newImage(7, 4);
  let mut i = 0;
  while i < 7 * 4 * 3 {
    konst.pixels[i] = 77;
    i += 1;
  }
  if !image.pixelsEqual(image.erode3x3(konst), konst) { return 8; }
  if !image.pixelsEqual(image.dilate3x3(konst), konst) { return 9; }
  if !image.pixelsEqual(image.open3x3(konst), konst) { return 10; }
  if !image.pixelsEqual(image.close3x3(konst), konst) { return 11; }
  // The speck laws: opening kills the bright speck, closing fills the
  // dark hole.
  let mut speck = image.newImage(3, 3);
  speck.pixels[12] = 255;
  speck.pixels[13] = 255;
  speck.pixels[14] = 255;
  let spOpen = image.open3x3(speck);
  let mut j = 0;
  while j < 27 {
    if spOpen.pixels[j] != 0 { return 12; }
    j += 1;
  }
  let mut dark = image.newImage(3, 3);
  let mut k = 0;
  while k < 27 {
    dark.pixels[k] = 255;
    k += 1;
  }
  dark.pixels[12] = 0;
  dark.pixels[13] = 0;
  dark.pixels[14] = 0;
  let darkClose = image.close3x3(dark);
  j = 0;
  while j < 27 {
    if darkClose.pixels[j] != 255 { return 13; }
    j += 1;
  }
  0
}
`, "", 0],

  // image/histogram-total-law — the fixed-bin counts through the real
  // pipeline, leak free: the seeded 12x9 field's gray bins answer exactly
  // 256 entries totaling the pixel count, the RGB answer exactly 768 with
  // each channel run totaling the pixel count too, and the crafted 4x3
  // pattern (four red, three green, three blue, two white) pins the luma
  // bins where toGray's weights put them (76/149/29/255) and the exact
  // channel counts.
  ["image/histogram-total-law", "STDDEP " + `import "graphics/image";

fn fillSeed(mut img: image.Image, seed0: i32, gm: i32, bm: i32) -> image.Image {
  let mut seed = seed0;
  let n = img.width * img.height;
  let mut i = 0;
  while i < n {
    seed = seed * 1103515245 + 12345;
    let v = seed >> 16 & 255;
    img.pixels[i * 3] = v;
    img.pixels[i * 3 + 1] = v * gm % 256;
    img.pixels[i * 3 + 2] = v * bm % 256;
    i += 1;
  }
  img
}

fn main() -> i32 {
  let img = fillSeed(image.newImage(12, 9), 5501212, 3, 11);
  let hg = image.histogramGray(img);
  if hg.len() != 256 { return 1; }
  let mut total = 0;
  let mut i = 0;
  while i < 256 {
    total += hg[i];
    i += 1;
  }
  if total != 12 * 9 { return 2; }
  let hr = image.histogramRgb(img);
  if hr.len() != 768 { return 3; }
  let mut rt = 0;
  let mut gt = 0;
  let mut bt = 0;
  i = 0;
  while i < 256 {
    rt += hr[i];
    gt += hr[256 + i];
    bt += hr[512 + i];
    i += 1;
  }
  if rt != 108 || gt != 108 || bt != 108 { return 4; }
  // The crafted pattern: four red, three green, three blue, two white.
  let mut pat = image.newImage(4, 3);
  let mut p = 0;
  while p < 12 {
    if p < 4 {
      pat.pixels[p * 3] = 255;
    } else {
      if p < 7 {
        pat.pixels[p * 3 + 1] = 255;
      } else {
        if p < 10 {
          pat.pixels[p * 3 + 2] = 255;
        } else {
          pat.pixels[p * 3] = 255;
          pat.pixels[p * 3 + 1] = 255;
          pat.pixels[p * 3 + 2] = 255;
        }
      }
    }
    p += 1;
  }
  let pg = image.histogramGray(pat);
  if pg[76] != 4 || pg[149] != 3 || pg[29] != 3 || pg[255] != 2 { return 5; }
  let pr = image.histogramRgb(pat);
  if pr[255] != 6 || pr[256] != 7 || pr[512 + 255] != 5 || pr[512] != 7 { return 6; }
  0
}
`, "", 0],

  // image/yuv-roundtrip-law — the BT.601 full-range conversion through
  // the real pipeline, leak free: the primaries and gray at their pinned
  // fixed-point vectors, the inverse's own vectors, the whole step-17
  // cube sweep held to the stated +-1 round-trip law, and the gray
  // exactness at both ends (every (v, v, v) converts to (v, 128, 128)
  // and back exactly).
  ["image/yuv-roundtrip-law", "STDDEP " + `import "graphics/image";

fn main() -> i32 {
  // The pinned vectors.
  let red = image.yuvFromRgb(255, 0, 0);
  if red.0 != 76 || red.1 != 85 || red.2 != 255 { return 1; }
  let green = image.yuvFromRgb(0, 255, 0);
  if green.0 != 150 || green.1 != 44 || green.2 != 21 { return 2; }
  let blue = image.yuvFromRgb(0, 0, 255);
  if blue.0 != 29 || blue.1 != 255 || blue.2 != 107 { return 3; }
  let white = image.yuvFromRgb(255, 255, 255);
  if white.0 != 255 || white.1 != 128 || white.2 != 128 { return 4; }
  // The inverse's own vectors (the round trip's worst step included).
  let inv = image.rgbFromYuv(76, 85, 255);
  if inv.0 != 254 || inv.1 != 0 || inv.2 != 0 { return 5; }
  let invW = image.rgbFromYuv(255, 128, 128);
  if invW.0 != 255 || invW.1 != 255 || invW.2 != 255 { return 6; }
  // The sweep: every step-17 color round-trips within ONE per channel.
  let mut r = 0;
  while r <= 255 {
    let mut g = 0;
    while g <= 255 {
      let mut b = 0;
      while b <= 255 {
        let t = image.yuvFromRgb(r, g, b);
        let back = image.rgbFromYuv(t.0, t.1, t.2);
        let dr = if back.0 - r < 0 { r - back.0 } else { back.0 - r };
        let dg = if back.1 - g < 0 { g - back.1 } else { back.1 - g };
        let db = if back.2 - b < 0 { b - back.2 } else { back.2 - b };
        if dr > 1 || dg > 1 || db > 1 { return 7; }
        b += 17;
      }
      g += 17;
    }
    r += 17;
  }
  // Gray exactness, both directions.
  let mut v = 0;
  while v <= 255 {
    let f = image.yuvFromRgb(v, v, v);
    if f.0 != v || f.1 != 128 || f.2 != 128 { return 8; }
    let back = image.rgbFromYuv(v, 128, 128);
    if back.0 != v || back.1 != v || back.2 != v { return 9; }
    v += 7;
  }
  0
}
`, "", 0],

  // image/bicubic-grid-points-law — the Catmull-Rom resampler through the
  // real pipeline, leak free: the identity resize reproduces the seeded
  // 8x6 field bit for bit (the grid law — a sample landing on a source
  // pixel reads weights (0, 1, 0, 0)), a constant image rides an upscale
  // unchanged (the tone law), the 1x1 upscale keeps its pixel, the 2x2's
  // corners stay byte-exact, and a non-positive size is the BadArgs
  // refusal.
  ["image/bicubic-grid-points-law", "STDDEP " + `import "graphics/image";

fn fillSeed(mut img: image.Image, seed0: i32, gm: i32, bm: i32) -> image.Image {
  let mut seed = seed0;
  let n = img.width * img.height;
  let mut i = 0;
  while i < n {
    seed = seed * 1103515245 + 12345;
    let v = seed >> 16 & 255;
    img.pixels[i * 3] = v;
    img.pixels[i * 3 + 1] = v * gm % 256;
    img.pixels[i * 3 + 2] = v * bm % 256;
    i += 1;
  }
  img
}

fn refused(r: Result[image.Image, image.ImageErr]) -> bool {
  match r {
    Result.Err(e) => {
      match e {
        image.ImageErr.BadArgs(_, _) => true,
        _ => false,
      }
    },
    Result.Ok(_) => false,
  }
}

fn main() -> i32 {
  let img = fillSeed(image.newImage(8, 6), 13371337, 3, 7);
  // The grid law: the identity resize reproduces the input bit for bit.
  match image.resizeBicubic(img, 8, 6) {
    Result.Err(_) => {
      return 1;
    },
    Result.Ok(id) => {
      if !image.pixelsEqual(id, img) { return 2; }
    },
  }
  // The tone law: a constant image rides an upscale unchanged.
  let mut konst = image.newImage(5, 7);
  let mut i = 0;
  while i < 5 * 7 {
    konst.pixels[i * 3] = 13;
    konst.pixels[i * 3 + 1] = 200;
    konst.pixels[i * 3 + 2] = 251;
    i += 1;
  }
  match image.resizeBicubic(konst, 9, 12) {
    Result.Err(_) => {
      return 3;
    },
    Result.Ok(up) => {
      if up.width != 9 || up.height != 12 { return 4; }
      let mut j = 0;
      while j < 9 * 12 {
        if up.pixels[j * 3] != 13 || up.pixels[j * 3 + 1] != 200 || up.pixels[j * 3 + 2] != 251 {
          return 5;
        }
        j += 1;
      }
    },
  }
  // The 1x1 upscale: the single pixel's window is all clamps, the answer
  // every pixel back.
  let mut one = image.newImage(1, 1);
  one.pixels[0] = 200;
  one.pixels[1] = 201;
  one.pixels[2] = 202;
  match image.resizeBicubic(one, 3, 3) {
    Result.Err(_) => {
      return 6;
    },
    Result.Ok(up1) => {
      let mut j = 0;
      while j < 9 {
        if up1.pixels[j * 3] != 200 || up1.pixels[j * 3 + 1] != 201 || up1.pixels[j * 3 + 2] != 202 {
          return 7;
        }
        j += 1;
      }
    },
  }
  // The 2x2's corners stay byte-exact through a 4x4 upscale.
  let mut b4 = image.newImage(2, 2);
  b4.pixels[0] = 0;
  b4.pixels[1] = 0;
  b4.pixels[2] = 255;
  b4.pixels[3] = 90;
  b4.pixels[4] = 45;
  b4.pixels[5] = 165;
  b4.pixels[6] = 180;
  b4.pixels[7] = 90;
  b4.pixels[8] = 75;
  b4.pixels[9] = 255;
  b4.pixels[10] = 127;
  b4.pixels[11] = 0;
  match image.resizeBicubic(b4, 4, 4) {
    Result.Err(_) => {
      return 8;
    },
    Result.Ok(r4) => {
      if r4.pixels[0] != 0 || r4.pixels[1] != 0 || r4.pixels[2] != 255 { return 9; }
      if r4.pixels[9] != 90 || r4.pixels[10] != 45 || r4.pixels[11] != 165 { return 10; }
      if r4.pixels[36] != 180 || r4.pixels[37] != 90 || r4.pixels[38] != 75 { return 11; }
      if r4.pixels[45] != 255 || r4.pixels[46] != 127 || r4.pixels[47] != 0 { return 12; }
    },
  }
  if !refused(image.resizeBicubic(img, 0, 5)) { return 13; }
  if !refused(image.resizeBicubic(img, 5, 0)) { return 14; }
  0
}
`, "", 0],

  // graphics/design (the unit compiled as a real multi-file project): every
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
  ["geom/mask-coverage-exact", "STDDEP " + `import "graphics/geom";
import "graphics/image";

fn main() -> i32 {
  // The seam-law rectangle (0.5, 0.5)-(2.5, 2.5): the area square cuts
  // every pixel of the 3x3 block it touches — corners a quarter (64),
  // edges half (128), the center full (255).
  let m = image.maskClear(4, 4);
  match geom.fillRingsCov(m, geom.Poly { xy: [0.5, 0.5, 2.5, 0.5, 2.5, 2.5, 0.5, 2.5], ringEnds: [4] }, geom.FillRule.Nonzero) {
    Result.Err(_) => {
      return 1;
    },
    Result.Ok(n) => {
      if n != 9 { return 2; }
    },
  }
  let want: Array[i32] = [64, 128, 64, 0, 128, 255, 128, 0, 64, 128, 64, 0, 0, 0, 0, 0];
  let mut i = 0;
  while i < 16 {
    if image.maskGet(m, i % 4, i / 4) != want[i] { return 3; }
    i += 1;
  }
  // The hole through the coverage path: a whole-pixel-aligned outer
  // square with a reversed inner ring — the band 255, the hole unwritten.
  let mh = image.maskClear(5, 5);
  let outer: Array[f64] = [1.0, 1.0, 5.0, 1.0, 5.0, 5.0, 1.0, 5.0];
  let inner: Array[f64] = [2.0, 2.0, 2.0, 4.0, 4.0, 4.0, 4.0, 2.0];
  let both = geom.Poly { xy: join(outer, inner), ringEnds: [4, 8] };
  match geom.fillRingsCov(mh, both, geom.FillRule.Nonzero) {
    Result.Err(_) => {
      return 4;
    },
    Result.Ok(n) => {
      if n != 12 { return 5; }
    },
  }
  if image.maskGet(mh, 1, 1) != 255 || image.maskGet(mh, 4, 4) != 255 { return 6; }
  if image.maskGet(mh, 2, 2) != 0 || image.maskGet(mh, 3, 3) != 0 { return 7; }
  // The union: pixel-wise max, exact where either byte is exact — the
  // quarter bytes ride in from one side, the band's 255 from the other,
  // the hole stays the max of two zeros; the mismatched pair refuses.
  let mo = image.maskClear(5, 5);
  image.maskSet(mo, 0, 0, 64);
  image.maskSet(mo, 2, 2, 128);
  match image.maskOver(mh, mo) {
    Result.Err(_) => {
      return 8;
    },
    Result.Ok(u) => {
      if image.maskGet(u, 0, 0) != 64 || image.maskGet(u, 2, 2) != 128 || image.maskGet(u, 1, 1) != 255 { return 9; }
    },
  }
  match image.maskOver(mh, image.maskClear(3, 3)) {
    Result.Ok(_) => {
      return 10;
    },
    Result.Err(_) => {},
  }
  // The anti-aliased paint chain end to end: the hole mask onto an
  // opaque slate surface, red at alpha 200 — full coverage composes to
  // exactly 200 and blends the exact bytes, the hole keeps the
  // background, the count answers the written pixels only.
  let mut bg = image.rgbaNew(5, 5);
  let mut p = 0;
  while p < 25 {
    bg.pixels[p * 4] = 30;
    bg.pixels[p * 4 + 1] = 40;
    bg.pixels[p * 4 + 2] = 50;
    bg.pixels[p * 4 + 3] = 255;
    p += 1;
  }
  let painted = image.maskOnto(bg, mh, 0, 0, 255, 0, 0, 200);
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
  let mut out: Array[f64] = Array.new(a.len() + b.len());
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

  // audio/dsp (the unit compiled as a real multi-file project): every probe
  // drives std/tests/dsp_api.rho — the pinned size-4 DFT, the delta's flat
  // spectrum, the FFT peak-bin claim (a bin-centered 1024-point sine
  // peaking at bin 64 and its mirror 960 with magnitude N/2, bare and
  // Hann-windowed), Parseval's identity and the fft->ifft round trip, the
  // convolution against a naive double loop, the biquads' impulse and
  // frequency-response sanity, and the positioned error of every rejected
  // input. Each pin also requires the driver to end at zero live objects.
  // binary/inflate's compressor (the DEFLATE encode half): the escape blocks
  // (empty, one byte, one literal code) round-trip through every encoding
  // and both wrappers, the 32 KiB window edge (matches at the maximum
  // distance) survives the best-of path, and a megabyte of LCG bytes goes
  // through compress -> decompress with zero live objects at the end —
  // the allocation-heavy churn the encoder adds to the unit, leak-checked.
  ["deflate/escape-roundtrip", "STDDEP " + `import "binary/inflate";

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
  let z = inflate.zlibCompress(data);
  let g = inflate.gzipCompress(data);
  let f = inflate.deflateFixedRaw(data);
  let d = inflate.deflateDynamicRaw(data);
  let b = inflate.deflateRaw(data);
  match inflate.inflateZlib(z) {
    Result.Ok(back) => {
      if !eq(back, data) { return false; }
      match inflate.inflateGzip(g) {
        Result.Ok(back2) => {
          if !eq(back2, data) { return false; }
          match inflate.inflateRaw(f) {
            Result.Ok(back3) => {
              if !eq(back3, data) { return false; }
              match inflate.inflateRaw(d) {
                Result.Ok(back4) => {
                  if !eq(back4, data) { return false; }
                  match inflate.inflateRaw(b) {
                    Result.Ok(back5) => eq(back5, data),
                    Result.Err(_) => false,
                  }
                }
                Result.Err(_) => false,
              }
            }
            Result.Err(_) => false,
          }
        }
        Result.Err(_) => false,
      }
    }
    Result.Err(_) => false,
  }
}

fn main() -> i32 {
  // Empty, one byte, and the two escape extremes through every path.
  if !rt(Bytes.new()) { return 1; }
  let mut one1 = Bytes.new(1);
  one1.push(97);
  if !rt(one1) { return 2; }
  let mut runs = Bytes.new(4000);
  let mut i = 0;
  while i < 4000 {
    runs.push(255);
    i += 1;
  }
  if !rt(runs) { return 3; }
  let mut s = 1;
  let mut noise = Bytes.new(300);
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
  ["deflate/window-edge", "STDDEP " + `import "binary/inflate";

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
  let mut out: Bytes = Bytes.new(n);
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
  let mut whole: Bytes = Bytes.new(65536);
  let mut i = 0;
  while i < 65536 {
    whole.push(half[i % 32768]);
    i += 1;
  }
  let b = inflate.deflateRaw(whole);
  match inflate.inflateRaw(b) {
    Result.Ok(back) => {
      if !eq(back, whole) { return 1; }
    }
    Result.Err(_) => {
      return 2;
    }
  }
  // And the same corpus through the wrapper law: zlib = body + 6.
  let z = inflate.zlibCompress(whole);
  if z.len() != b.len() + 6 { return 3; }
  match inflate.inflateZlib(z) {
    Result.Ok(back) => {
      if !eq(back, whole) { return 4; }
    }
    Result.Err(_) => {
      return 5;
    }
  }
  0
}
`, "", 0],
  ["deflate/megabyte-roundtrip-leakfree", "STDDEP " + `import "binary/inflate";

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
  let mut r: Bytes = Bytes.new(n);
  let mut s: i64 = 11;
  let mut i = 0;
  while i < n {
    s = s * 1103515245 + 12345;
    r.push((s >> 16 & 255) as i32);
    i += 1;
  }
  let z = inflate.zlibCompress(r);
  // 1000000 bytes + 5 per 65535-byte stored chunk (16 chunks) + 6 envelope.
  if z.len() != 1000086 { return 1; }
  match inflate.inflateZlib(z) {
    Result.Ok(back) => {
      if !eq(back, r) { return 2; }
    }
    Result.Err(_) => {
      return 3;
    }
  }
  // And a compressible megabyte through the Huffman paths.
  let t = inflate.deflateDynamicRaw(runsLike());
  match inflate.inflateRaw(t) {
    Result.Ok(back) => {
      if back.len() != 1000000 { return 4; }
    }
    Result.Err(_) => {
      return 5;
    }
  }
  0
}

fn runsLike() -> Bytes {
  let mut out: Bytes = Bytes.new(1000000);
  let mut i = 0;
  while i < 1000000 {
    out.push(48 + i % 10);
    i += 1;
  }
  out
}
`, "", 0],
  ["png/compressed-roundtrip-leakfree", "STDDEP " + `import "graphics/image";

fn main() -> i32 {
  // A 128x96 LCG gradient: encodePng now runs the real DEFLATE compressor,
  // decodePng must give the pixels back, and the compressed file must be
  // smaller than the stored form of the same raster (128 * (96*3+1) + 57).
  let mut img = image.newImage(128, 96);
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
  let enc = image.encodePng(img);
  if enc.len() >= 128 * (96 * 3 + 1) + 57 { return 1; }
  match image.decodePng(enc) {
    Result.Ok(back) => {
      if !image.pixelsEqual(back, img) { return 2; }
    }
    Result.Err(_) => {
      return 3;
    }
  }
  0
}
`, "", 0],
  // graphics/svg's pipeline claim: a six-cubic heart path walked by the d
  // parser through graphics/geom's flatteners and scanline fill onto a graphics/image
  // canvas, the PNG round trip bit-exact, and the painted count equal to
  // the red-pixel recount — every allocation through the whole
  // parser -> flatten -> fill -> encode -> decode churn released by main's
  // end (the zero-live-objects law below).
  ["svg/heart-pipeline-leakfree", "STDDEP " + `import "graphics/geom";
import "graphics/image";
import "graphics/svg";

fn main() -> i32 {
  let w = 56;
  let h = 50;
  let canvas = image.newImage(w, h);
  match geom.fillPolygon(
    canvas,
    [0.0, 0.0, w as f64, 0.0, w as f64, h as f64, 0.0, h as f64],
    geom.FillRule.Nonzero,
    18,
    24,
    48,
  ) {
    Result.Ok(n) => {
      if n != w * h { return 1; }
    }
    Result.Err(_) => {
      return 2;
    }
  }
  let pen = svg.SvgFill {
    transform: geom.matCompose(geom.matTranslate(3.0, 4.0), geom.matScale(2.0, 2.0)),
    rule: geom.FillRule.Nonzero,
    tol: 0.25,
    r: 215,
    g: 25,
    b: 55,
  };
  let heart = "M 12 21 C 6 15.5 0 11.5 0 6.5 C 0 2.5 3 0 6 0 C 8.2 0 10.5 1.2 12 3.6 C 13.5 1.2 15.8 0 18 0 C 21 0 24 2.5 24 6.5 C 24 11.5 18 15.5 12 21 Z";
  let painted = match svg.fillPath(canvas, heart, pen) {
    Result.Ok(n) => n,
    Result.Err(_) => 0,
  };
  if painted == 0 {
    return 3;
  }
  let png = image.encodePng(canvas);
  match image.decodePng(png) {
    Result.Ok(back) => {
      if !image.pixelsEqual(back, canvas) { return 4; }
    }
    Result.Err(_) => {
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
  // graphics/svg round 2: the arc law and the stroke surface through one
  // pipeline — a chord too wide for its radii (the W3C F.6.6 correction
  // makes the half disc), filled and then stroked with round caps and a
  // miter-joined corner, every painted pixel recounted from the canvas,
  // and the refusal law (a flag past 0 or 1) leaving the canvas
  // untouched — every allocation through parse -> walk -> stroke -> fill
  // released by main's end (the zero-live-objects law below).
];

