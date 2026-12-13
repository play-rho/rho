// Scratch probes (measurement only, not part of the repo):
// per-tap slopes and pure dependency-chain floors for the fir kernel.

const A: i32 = 1664525;
const C: i32 = 1013904223;

fn lcg_fill(n: usize, mut state: i32) -> Vec<f32> {
    let mut v = Vec::<f32>::with_capacity(n);
    for _ in 0..n {
        state = state.wrapping_mul(A).wrapping_add(C);
        let u = (state >> 8) & 0x00ff_ffff;
        v.push(u as f32 * (1.0 / 8388608.0) - 1.0);
    }
    v
}

/// Bit-exact clone of the lab fir_checksum, taps a parameter.
#[no_mangle]
pub extern "C" fn fir_taps(n_samples: i32, taps: usize) -> i64 {
    let total = (n_samples as usize) + taps - 1;
    let samples = lcg_fill(total, 123456789);
    let mut coeffs = Vec::<f32>::with_capacity(taps);
    let mut cs: i32 = 987654321;
    for _ in 0..taps {
        cs = cs.wrapping_mul(A).wrapping_add(C);
        let n = (cs >> 12) & 0x000f_ffff;
        coeffs.push((n - 524288) as f32 * (1.0 / 524288.0));
    }
    let mut sum: i64 = 0;
    for idx in taps - 1..total {
        let mut acc: f32 = 0.0;
        for k in 0..taps {
            acc = acc + coeffs[k] * samples[idx - k];
        }
        sum += f32::to_bits(acc) as i64;
    }
    sum
}

/// Pure serial f32 FADD chain: taps dependent adds whose operand is
/// loop-invariant per output; the chain feeds the next output's operand, so
/// LLVM cannot constant-fold or reassociate (no fast-math).
#[no_mangle]
pub extern "C" fn chain_floor(n_outputs: i32, taps: usize, phase: f32) -> i64 {
    let mut sum: i64 = 0;
    let mut seed: f32 = phase;
    for _ in 0..n_outputs {
        let mut acc: f32 = 0.0f32;
        let mut k = 0;
        while k < taps {
            acc = acc + seed;
            k += 1;
        }
        sum += f32::to_bits(acc) as i64;
        seed = acc;
    }
    sum
}

/// Chain with a memory operand per add (load + fadd per tap), tap count fixed
/// at 32 so LLVM could but need not unroll; loads are of loop-invariant data.
#[no_mangle]
pub extern "C" fn chain_load(n_outputs: i32, taps: usize) -> i64 {
    let mut coeffs = Vec::<f32>::with_capacity(taps);
    let mut cs: i32 = 987654321;
    for _ in 0..taps {
        cs = cs.wrapping_mul(A).wrapping_add(C);
        let n = (cs >> 12) & 0x000f_ffff;
        coeffs.push((n - 524288) as f32 * (1.0 / 524288.0));
    }
    let mut sum: i64 = 0;
    for _ in 0..n_outputs {
        let mut acc: f32 = 0.0f32;
        let mut k = 0;
        while k < taps {
            acc = acc + coeffs[k];
            k += 1;
        }
        sum += f32::to_bits(acc) as i64;
    }
    sum
}

/// Fill-only: the lab luma fill loop shape over len bytes, returns a checksum.
#[no_mangle]
pub extern "C" fn luma_fill_only(len: i32, frames: i32) -> i64 {
    let len = len as usize;
    let mut buf = vec![0u8; len];
    let mut sum: i64 = 0;
    for f in 0..frames {
        let mut state: i32 = 123456789i32.wrapping_add(f.wrapping_mul(40503));
        for byte in buf.iter_mut() {
            state = state.wrapping_mul(A).wrapping_add(C);
            *byte = ((state >> 16) & 0xff) as u8;
        }
        sum += buf[len - 1] as i64;
    }
    sum
}

/// Reduce-only clone: a filled buffer, then the lab reduce loop per frame.
#[no_mangle]
pub extern "C" fn luma_reduce_only(width: i32, height: i32, frames: i32) -> i64 {
    let pixels = (width * height) as usize;
    let len = pixels * 4;
    let mut buf = vec![0u8; len];
    let mut sum: i64 = 0;
    for p in 0..pixels {
        let base = p * 4;
        buf[base] = (p & 0xff) as u8;
        buf[base + 1] = ((p >> 2) & 0xff) as u8;
        buf[base + 2] = ((p >> 5) & 0xff) as u8;
    }
    for _ in 0..frames {
        for p in 0..pixels {
            let base = p * 4;
            let r = buf[base] as i32;
            let g = buf[base + 1] as i32;
            let b = buf[base + 2] as i32;
            sum += ((r * 299 + g * 587 + b * 114) / 1000) as i64;
        }
    }
    sum
}
