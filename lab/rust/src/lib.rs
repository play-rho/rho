//! Rust reference implementations of the performance-lab kernels.
//!
//! Each export runs the same algorithm, the same deterministic input
//! generation (the shared 32-bit LCG) and the same checksum definition as
//! its rho and JavaScript counterparts under `lab/kernels/`; the op order
//! must stay identical or the float kernels stop being bit-identical.
//!
//! Built for `wasm32-unknown-unknown` with `cargo build --release
//! --offline`; the exports instantiate with an empty import object.

mod perfref;

/// Mandelbrot escape counts, f64. Checksum: the integer sum of every
/// pixel's escape iteration count (exact).
#[no_mangle]
pub extern "C" fn mandel_checksum(width: i32, height: i32, max_iter: i32) -> i64 {
    let mut sum: i64 = 0;
    let dx: f64 = 3.0 / width as f64;
    let dy: f64 = 2.25 / height as f64;
    let mut py = 0;
    while py < height {
        let cy: f64 = -1.125 + py as f64 * dy;
        let mut px = 0;
        while px < width {
            let cx: f64 = -2.0 + px as f64 * dx;
            let mut x: f64 = 0.0;
            let mut y: f64 = 0.0;
            let mut x2: f64 = 0.0;
            let mut y2: f64 = 0.0;
            let mut iter = 0;
            while iter < max_iter && x2 + y2 <= 4.0 {
                y = 2.0 * x * y + cy;
                x = x2 - y2 + cx;
                x2 = x * x;
                y2 = y * y;
                iter += 1;
            }
            sum += iter as i64;
            px += 1;
        }
        py += 1;
    }
    sum
}

/// 32-tap FIR filter, f32. Checksum: the sum over outputs of the raw f32
/// bit patterns read as u32 (bit-exact). Inputs and coefficients are exact
/// f32 values from the shared LCG, so the sum is an exact i64.
#[no_mangle]
pub extern "C" fn fir_checksum(n_samples: i32) -> i64 {
    const TAPS: usize = 32;
    let total = (n_samples as usize) + TAPS - 1;

    // Samples in [-1, 1): (state >>> 8) * 2^-23 - 1, all steps exact.
    let mut samples = Vec::<f32>::with_capacity(total);
    let mut state: i32 = 123456789;
    for _ in 0..total {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        let u = (state >> 8) & 0x00ff_ffff;
        samples.push(u as f32 * (1.0 / 8388608.0) - 1.0);
    }

    // Coefficients in [-1, 1): (n - 2^19) * 2^-19, all steps exact.
    let mut coeffs = Vec::<f32>::with_capacity(TAPS);
    let mut cstate: i32 = 987654321;
    for _ in 0..TAPS {
        cstate = cstate.wrapping_mul(1664525).wrapping_add(1013904223);
        let n = (cstate >> 12) & 0x000f_ffff;
        coeffs.push((n - 524288) as f32 * (1.0 / 524288.0));
    }

    let mut sum: i64 = 0;
    for idx in TAPS - 1..total {
        let mut acc: f32 = 0.0;
        for k in 0..TAPS {
            acc = acc + coeffs[k] * samples[idx - k];
        }
        sum += f32::to_bits(acc) as i64;
    }
    sum
}

// --- Profiling variants: the fill-only and MAC-only fir checksums ---
// Same fill, same checksum shapes as the rho profiling variants, so the
// fill / MAC / checksum split can be compared A/B across implementations.

#[no_mangle]
pub extern "C" fn fir_fillonly_checksum(n_samples: i32) -> i64 {
    const TAPS: usize = 32;
    let total = (n_samples as usize) + TAPS - 1;
    let mut samples = Vec::<f32>::with_capacity(total);
    let mut state: i32 = 123456789;
    for _ in 0..total {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        let u = (state >> 8) & 0x00ff_ffff;
        samples.push(u as f32 * (1.0 / 8388608.0) - 1.0);
    }
    let mut coeffs = Vec::<f32>::with_capacity(TAPS);
    let mut cstate: i32 = 987654321;
    for _ in 0..TAPS {
        cstate = cstate.wrapping_mul(1664525).wrapping_add(1013904223);
        let n = (cstate >> 12) & 0x000f_ffff;
        coeffs.push((n - 524288) as f32 * (1.0 / 524288.0));
    }
    let mut sum: i64 = f32::to_bits(samples[0]) as i64
        + f32::to_bits(samples[total - 1]) as i64;
    for k in 0..TAPS {
        sum += f32::to_bits(coeffs[k]) as i64;
    }
    sum
}

#[no_mangle]
pub extern "C" fn fir_checksumonly_checksum(n_samples: i32) -> i64 {
    const TAPS: usize = 32;
    let total = (n_samples as usize) + TAPS - 1;
    let mut samples = Vec::<f32>::with_capacity(total);
    let mut state: i32 = 123456789;
    for _ in 0..total {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        let u = (state >> 8) & 0x00ff_ffff;
        samples.push(u as f32 * (1.0 / 8388608.0) - 1.0);
    }
    let mut sum: i64 = 0;
    for j in 0..total {
        sum += f32::to_bits(samples[j]) as i64;
    }
    sum
}

#[no_mangle]
pub extern "C" fn fir_taps8_checksum(n_samples: i32) -> i64 {
    const TAPS: usize = 8;
    let total = (n_samples as usize) + TAPS - 1;
    let mut samples = Vec::<f32>::with_capacity(total);
    let mut state: i32 = 123456789;
    for _ in 0..total {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        let u = (state >> 8) & 0x00ff_ffff;
        samples.push(u as f32 * (1.0 / 8388608.0) - 1.0);
    }
    let mut coeffs = Vec::<f32>::with_capacity(TAPS);
    let mut cstate: i32 = 987654321;
    for _ in 0..TAPS {
        cstate = cstate.wrapping_mul(1664525).wrapping_add(1013904223);
        let n = (cstate >> 12) & 0x000f_ffff;
        coeffs.push((n - 524288) as f32 * (1.0 / 524288.0));
    }
    let mut sum: i64 = 0;
    for idx in TAPS - 1..total {
        let mut acc: f32 = 0.0;
        for k in 0..TAPS {
            acc = acc + coeffs[k] * samples[idx - k];
        }
        sum += f32::to_bits(acc) as i64;
    }
    sum
}

#[no_mangle]
pub extern "C" fn fir_unroll32_checksum(n_samples: i32) -> i64 {
    const TAPS: usize = 32;
    let total = (n_samples as usize) + TAPS - 1;
    let mut samples = Vec::<f32>::with_capacity(total);
    let mut state: i32 = 123456789;
    for _ in 0..total {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        let u = (state >> 8) & 0x00ff_ffff;
        samples.push(u as f32 * (1.0 / 8388608.0) - 1.0);
    }
    let mut coeffs = Vec::<f32>::with_capacity(TAPS);
    let mut cstate: i32 = 987654321;
    for _ in 0..TAPS {
        cstate = cstate.wrapping_mul(1664525).wrapping_add(1013904223);
        let n = (cstate >> 12) & 0x000f_ffff;
        coeffs.push((n - 524288) as f32 * (1.0 / 524288.0));
    }
    macro_rules! tap {
        ($acc:ident, $idx:ident, $k:expr) => {
            $acc = $acc + coeffs[$k] * samples[$idx - $k];
        };
    }
    let mut sum: i64 = 0;
    for idx in TAPS - 1..total {
        let mut acc: f32 = 0.0;
        tap!(acc, idx, 0);
        tap!(acc, idx, 1);
        tap!(acc, idx, 2);
        tap!(acc, idx, 3);
        tap!(acc, idx, 4);
        tap!(acc, idx, 5);
        tap!(acc, idx, 6);
        tap!(acc, idx, 7);
        tap!(acc, idx, 8);
        tap!(acc, idx, 9);
        tap!(acc, idx, 10);
        tap!(acc, idx, 11);
        tap!(acc, idx, 12);
        tap!(acc, idx, 13);
        tap!(acc, idx, 14);
        tap!(acc, idx, 15);
        tap!(acc, idx, 16);
        tap!(acc, idx, 17);
        tap!(acc, idx, 18);
        tap!(acc, idx, 19);
        tap!(acc, idx, 20);
        tap!(acc, idx, 21);
        tap!(acc, idx, 22);
        tap!(acc, idx, 23);
        tap!(acc, idx, 24);
        tap!(acc, idx, 25);
        tap!(acc, idx, 26);
        tap!(acc, idx, 27);
        tap!(acc, idx, 28);
        tap!(acc, idx, 29);
        tap!(acc, idx, 30);
        tap!(acc, idx, 31);
        sum += f32::to_bits(acc) as i64;
    }
    sum
}

/// Luma reduce over an RGBA8 buffer, integer BT.601 weights scaled by 1000
/// with truncating division. One buffer, filled once and rewritten per
/// frame in place. Checksum: the sum of the luma bytes (exact).
#[no_mangle]
pub extern "C" fn luma_checksum(width: i32, height: i32, frames: i32) -> i64 {
    let pixels = (width * height) as usize;
    let len = pixels * 4;
    let mut buf = vec![0u8; len];
    let mut sum: i64 = 0;
    for f in 0..frames {
        let mut state: i32 = 123456789i32.wrapping_add(f.wrapping_mul(40503));
        for byte in buf.iter_mut() {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            *byte = ((state >> 16) & 0xff) as u8;
        }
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

/// FNV-1a 64 over a pseudo-random byte buffer. The hash wraps modulo 2^64
/// via u64 wrapping arithmetic; the returned i64 is the signed reading,
/// which is what every implementation prints.
#[no_mangle]
pub extern "C" fn fnv_checksum(n_bytes: i32) -> i64 {
    let mut state: i32 = 123456790;
    let mut buf = Vec::<u8>::with_capacity(n_bytes as usize);
    for _ in 0..n_bytes {
        state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        buf.push(((state >> 16) & 0xff) as u8);
    }
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in &buf {
        hash = (hash ^ b as u64).wrapping_mul(1099511628211);
    }
    hash as i64
}
