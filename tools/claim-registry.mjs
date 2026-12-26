// The claimcheck registry, shared: one probe per language claim, and the
// probe-data constants the probe sources embed. tools/claimcheck.mjs runs the
// probes through the real pipeline (compile + run + leak check); the status
// page (tools/status-page.mjs, checked by tools/status-page.test.mjs) reads
// the same P array, so docs/status.md lists exactly the probes this registry
// defines — a claim without a probe cannot reach the page, and a probe cannot
// dodge it. This module is data only: importing it runs no probe.
//
// The probes live in tools/claims/<area>.mjs, one file per area of the
// registry; this file assembles the one P array from them, in registry
// order, and carries the shared std-import source the STDDEP pass embeds.
//
// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT",
// "WEB-DYN", "LIB-SHARED")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

import { core } from "./claims/core.mjs";
import { runtime } from "./claims/runtime.mjs";
import { traits } from "./claims/traits.mjs";
import { numeric } from "./claims/numeric.mjs";
import { stdMedia } from "./claims/std-media.mjs";
import { stdDrivers } from "./claims/std-drivers.mjs";
import { pipeline } from "./claims/pipeline.mjs";
import { collections } from "./claims/collections.mjs";
import { refusals } from "./claims/refusals.mjs";
import { optimizer } from "./claims/optimizer.mjs";
import { instance } from "./claims/instance.mjs";
import { stdUnits } from "./claims/std-units.mjs";
import { stdIo } from "./claims/std-io.mjs";
import { debug } from "./claims/debug.mjs";
import { stdExtras } from "./claims/std-extras.mjs";
import { stdSerial } from "./claims/std-serial.mjs";
import { stdWebcodecs } from "./claims/std-webcodecs.mjs";
import { stdWebgl } from "./claims/std-webgl.mjs";
import { stdWebgpu } from "./claims/std-webgpu.mjs";
import { slices } from "./claims/slices.mjs";
import { assoc } from "./claims/assoc.mjs";
import { idxconv } from "./claims/idxconv.mjs";
import { variadics } from "./claims/variadics.mjs";
import { genmethods } from "./claims/genmethods.mjs";
import { panichook } from "./claims/panichook.mjs";
import { aliastgt } from "./claims/aliastgt.mjs";
import { stdPlatform } from "./claims/std-platform.mjs";
import { dynamic } from "./claims/dynamic.mjs";
import { libshared } from "./claims/libshared.mjs";
import { comptime } from "./claims/comptime.mjs";
import { tailrec } from "./claims/tailrec.mjs";
import { formatspec } from "./claims/formatspec.mjs";
import { simdtyped } from "./claims/simdtyped.mjs";
import { simdoff } from "./claims/simdoff.mjs";
import { submodmerge } from "./claims/submodmerge.mjs";
import { ndarrayProbes } from "./claims/ndarray.mjs";

// The first-class std import claim: the program says `import "std/json";`
// and the host — this probe, exactly like the CLI — registers the builtin
// `std` dependency pointing at the toolchain's std directory, so the
// extension-less spelling routes there (the `.rho` spelling works too). The
// probe compiles + runs through the real multi-file pipeline and stays
// leak-free; 3 + 14 + 159 pins that the parsed document is really read.
export const stdImportSrc = `import "std/json";

fn sumArr(v: json.Json) -> i32 {
  let mut total = 0;
  let mut i = 0;
  while i < v.arrLen() {
    let item = match v.at( i) {
      Some(x) => x,
      None => json.Json.Null,
    };
    let n = match item.asInt() {
      Some(n) => n,
      None => 0i64,
    };
    total += n as i32;
    i += 1;
  }
  return total;
}

fn main() -> i32 {
  let parsed = json.parse("[3, 14, 159]".intoBytes());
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

export const P = [
  ...core,
  ...runtime,
  ...traits,
  ...numeric,
  ...stdMedia,
  ...stdDrivers,
  ...pipeline,
  ...collections,
  ...refusals,
  ...optimizer,
  ...instance,
  ...stdUnits,
  ...stdIo,
  ...debug,
  ...stdExtras,
  ...stdSerial,
  ...stdWebcodecs,
  ...stdWebgl,
  ...stdWebgpu,
  ...stdPlatform,
  ...slices,
  ...assoc,
  ...idxconv,
  ...variadics,
  ...genmethods,
  ...panichook,
  ...aliastgt,
  ...dynamic,
  ...libshared,
  ...comptime,
  ...tailrec,
  ...formatspec,
  ...simdtyped,
  ...simdoff,
  ...submodmerge,
  ...ndarrayProbes,
];

