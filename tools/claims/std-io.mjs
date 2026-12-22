// The IO claims: the std/io trait layer's laws over the in-memory
// adapters, the standard doors (the builtin readLine's Option end and the
// stream sinks through the host's own fd shims), and the fs seam's
// no-root law — every path call answers BadFd when the host preopens
// nothing — beside the seam-law refusal (the raw address vocabulary is
// the two seam units' alone). Each probe runs through the real pipeline
// with the builtin `std` dependency (the STDDEP pass), pinned to its
// exact stdout and leak-free.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

export const stdIo = [
  // The trait laws: a bytesReader's short reads are not the end (only 0
  // after asking again is), readLines keeps the no-pushback law over a
  // bytesCursor, readAll assembles into Bytes, writeAll loops over short
  // writes, countingReader meters what passed, limitReader cuts the
  // source at its limit, multiWriter fans one write out to many sinks,
  // bufReader chunks a byte-at-a-time source, and discard swallows. The
  // composition answers its exact numbers, leak-free.
  [
    "io/traits-laws",
    `STDDEP import "std/io";

fn main() -> i32 {
  let mut r = io.bytesReader("alpha\\nbeta\\ngamma".intoBytes());
  match io.readLines(r) {
    Result.Ok(ls) => println("\${ls.len()}:\${ls[0]}:\${ls[1]}:\${ls[2]}"),
    Result.Err(e) => println("ls ERR \${io.errMsg(e)}"),
  }
  let mut r2 = io.bytesReader("0123456789".intoBytes());
  let mut limited = io.limitReader(r2, 4);
  let all = match io.readAll(limited, 100) {
    Result.Ok(b) => b,
    Result.Err(_) => Bytes.new(),
  };
  println("lim=\${all.len()}:\${string.fromBytesLossy(all)}");
  let mut meter = io.countingReader(io.bytesReader("xx\\n".intoBytes()));
  match io.readLine(meter) {
    Result.Ok(Option.Some(l)) => println("m=\${l}:\${meter.count()}"),
    _ => println("m=BAD"),
  }
  let w1 = io.bytesWriter();
  let w2 = io.bytesWriter();
  let sinks: Array[dyn io.Writer] = [w1, w2];
  let mut fan = io.multiWriter(sinks);
  match io.writeAll(fan, "hey".intoBytes()) {
    Result.Ok(_) => println("fan=3:\${w1.intoBytes().len()}:\${w2.intoBytes().len()}"),
    Result.Err(e) => println("fan ERR \${io.errMsg(e)}"),
  }
  let mut sink = io.discard();
  match sink.write("gone".intoBytes()) {
    Result.Ok(n) => println("d=\${n}"),
    Result.Err(_) => println("d=BAD"),
  }
  let mut chunked = io.bufReader(io.bytesReader("abcdefghij".intoBytes()));
  let whole = match io.readAll(chunked, 100) {
    Result.Ok(b) => b,
    Result.Err(_) => Bytes.new(),
  };
  println("buf=\${whole.len()}:\${string.fromBytesLossy(whole)}");
  0
}
`,
    "3:alpha:beta:gamma\nlim=4:0123\nm=xx:3\nfan=3:3:3\nd=4\nbuf=10:abcdefghij\n",
    0,
  ],

  // The standard doors: at end of input the builtin readLine() answers
  // None (the empty line is Some("")), io.readLine over stream.stdin()
  // answers Ok(None) the same way, a stdout write reaches the host's fd 1
  // collector and a stderr write fd 2 — the raw seam's one host call per
  // sink, leak-free.
  [
    "io/doors-stdin-stdout",
    `STDDEP import "std/io";
import "std/stream";

fn main() -> i32 {
  match readLine() {
    Option.None => println("builtin=None"),
    Option.Some(s) => println("builtin=\${s}"),
  }
  let mut r = stream.stdin();
  match io.readLine(r) {
    Result.Ok(Option.None) => println("trait=None"),
    Result.Ok(Option.Some(s)) => println("trait=\${s}"),
    Result.Err(e) => println("trait ERR \${io.errMsg(e)}"),
  }
  match io.writeAll(stream.stdout(), "out1\\n".intoBytes()) {
    Result.Ok(_) => println("w=5"),
    Result.Err(e) => println("w ERR \${io.errMsg(e)}"),
  }
  match io.writeAll(stream.stderr(), "err1\\n".intoBytes()) {
    Result.Ok(_) => {},
    Result.Err(_) => {},
  }
  0
}
`,
    "builtin=None\ntrait=None\nout1\nw=5\nerr1\n",
    0,
  ],

  // The fs seam under a host that preopens nothing: every path call
  // answers the BadFd refusal with position 0 (the declared seam law),
  // exists answers false, and nothing traps.
  [
    "io/fs-no-root",
    `STDDEP import "std/fs";
import "std/io";

fn show(e: io.IoError) -> string {
  "\${io.errMsg(e)}@\${io.errPos(e)}"
}

fn main() -> i32 {
  match fs.openRead("whatever.txt") {
    Result.Err(e) => println("open=\${show(e)}"),
    Result.Ok(_) => println("open=BAD"),
  }
  match fs.readFile("whatever.txt", 100) {
    Result.Err(e) => println("read=\${show(e)}"),
    Result.Ok(_) => println("read=BAD"),
  }
  match fs.writeFile("whatever.txt", "x".intoBytes()) {
    Result.Err(e) => println("write=\${show(e)}"),
    Result.Ok(n) => println("write=\${n}"),
  }
  match fs.stat("whatever.txt") {
    Result.Err(e) => println("stat=\${show(e)}"),
    Result.Ok(_) => println("stat=BAD"),
  }
  match fs.listDir(".") {
    Result.Err(e) => println("ls=\${show(e)}"),
    Result.Ok(_) => println("ls=BAD"),
  }
  println("exists=\${fs.exists("whatever.txt")}");
  0
}
`,
    "open=bad file descriptor@0\nread=bad file descriptor@0\nwrite=bad file descriptor@0\nstat=bad file descriptor@0\nls=bad file descriptor@0\nexists=false\n",
    0,
  ],

  // The seam law: the raw address vocabulary is the two seam units' own —
  // a program of any other file calling raw_bytes_ptr refuses with the
  // unknown-function diagnostic naming the core route and the seam units.
  [
    "io/seam-refusal",
    `STDDEP import "std/io";

fn main() -> i32 {
  let b = Bytes.new();
  println(raw_bytes_ptr(b));
  0
}
`,
    "COMPILE-REJECT raw_bytes_ptr",
    0,
  ],
];
