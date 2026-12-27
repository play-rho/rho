//! The Rust-to-wasm reference implementations for the unified numerical
//! harness's compute-heavy rows.
//!
//! Every export runs the same algorithm, the same deterministic fill and
//! the same per-cell accumulation order as its rho and JavaScript
//! counterparts in `lab/numerics/table-*.mjs` — the checksum is the
//! 64-bit wrapping sum of the raw element bit patterns of the LAST pass's
//! output, so any divergence between the implementations is a real
//! semantic difference and fails the run. No FMA: the builds are plain
//! `opt-level=3` without fast-math, so `a * b + c` stays two IEEE
//! operations, exactly the chain the rho cores and the JS arms spell.
//!
//! Exports (the timed forms take the rep count first):
//!   - `matmul_f64_timed(reps, m, k, n) -> i64`
//!   - `matmul_f32_timed(reps, m, k, n) -> i64`
//!   - `conv2d_valid_f32_timed(reps, h, w, k) -> i64`
//!   - `axpy_f32_timed(reps, n) -> i64`
//!   - `fft_timed(points, reps) -> i64`
//!   - `*_clocked(...)` (wasm32-wasip1 only): print `ms=<f64> ck=<i64>`.

use std::time::Instant;

/// The LCG the rho drivers spell: state = state * 1664525 + 1013904223
/// (wrapping i32), byte samples `(state >> 8) & 0xFF`.
fn lcg(state: &mut i32) -> i32 {
    *state = state.wrapping_mul(1664525).wrapping_add(1013904223);
    *state
}

// ------------------------------------------------------------ matmul --

/// The matmul pass: `a` (m x k, filled 1.25) times `b` (k x n, filled
/// 0.5) into `out` (m x n, zeroed every pass); each output cell
/// accumulates over k ascending, one IEEE multiply and one IEEE add per
/// term — the same chain the rho cores and the JS arms spell.
macro_rules! matmul_arm {
    ($ty:ty, $fill_a:expr, $fill_b:expr, $bits:expr, $name:ident) => {
        fn $name(reps: usize, m: usize, k: usize, n: usize) -> i64 {
            let a = vec![$fill_a; m * k];
            let b = vec![$fill_b; k * n];
            let mut out = vec![0.0 as $ty; m * n];
            for _ in 0..reps {
                for cell in out.iter_mut() {
                    *cell = 0.0;
                }
                for i in 0..m {
                    let a_base = i * k;
                    let o_base = i * n;
                    for p in 0..k {
                        let v = a[a_base + p];
                        let b_base = p * n;
                        for j in 0..n {
                            out[o_base + j] = out[o_base + j] + v * b[b_base + j];
                        }
                    }
                }
            }
            let mut ck: i64 = 0;
            for cell in out.iter() {
                ck = ck.wrapping_add(($bits)(*cell));
            }
            ck
        }
    };
}

matmul_arm!(f64, 1.25, 0.5, |c: f64| c.to_bits() as i64, matmul_f64_checksum);
matmul_arm!(f32, 1.25f32, 0.5f32, |c: f32| c.to_bits() as i64, matmul_f32_checksum);

#[no_mangle]
pub extern "C" fn matmul_f64_timed(reps: i32, m: i32, k: i32, n: i32) -> i64 {
    matmul_f64_checksum(reps as usize, m as usize, k as usize, n as usize)
}

#[no_mangle]
pub extern "C" fn matmul_f32_timed(reps: i32, m: i32, k: i32, n: i32) -> i64 {
    matmul_f32_checksum(reps as usize, m as usize, k as usize, n as usize)
}

// ------------------------------------------------------- convolution --

/// The 2-D valid convolution over f32: input (h x w, filled 1.25), a k x k
/// kernel filled 0.5, output ((h-k+1) x (w-k+1)); each output cell
/// accumulates the ky-then-kx ascending multiply-add chain.
fn conv2d_valid_pass(out: &mut [f32], input: &[f32], in_rows: usize, in_cols: usize, kernel: &[f32], k: usize) {
    let out_rows = in_rows - k + 1;
    let out_cols = in_cols - k + 1;
    for oy in 0..out_rows {
        for ox in 0..out_cols {
            let mut acc: f32 = 0.0;
            for ky in 0..k {
                let i_base = (oy + ky) * in_cols + ox;
                let k_base = ky * k;
                for kx in 0..k {
                    acc += kernel[k_base + kx] * input[i_base + kx];
                }
            }
            out[oy * out_cols + ox] = acc;
        }
    }
}

fn conv2d_valid_checksum(reps: i32, h: i32, w: i32, k: i32) -> i64 {
    let (h, w, k) = (h as usize, w as usize, k as usize);
    let input = vec![1.25f32; h * w];
    let kernel = vec![0.5f32; k * k];
    let cells = (h - k + 1) * (w - k + 1);
    let mut out = vec![0.0f32; cells];
    for _ in 0..reps {
        conv2d_valid_pass(&mut out, &input, h, w, &kernel, k);
    }
    let mut ck: i64 = 0;
    for cell in out.iter() {
        ck = ck.wrapping_add(cell.to_bits() as i64);
    }
    ck
}

#[no_mangle]
pub extern "C" fn conv2d_valid_f32_timed(reps: i32, h: i32, w: i32, k: i32) -> i64 {
    conv2d_valid_checksum(reps, h, w, k)
}

// --------------------------------------------------------------- axpy --

/// The axpy pass over f32: `z[i] = 1.25 * a[i] + b[i]`, the memory-bound
/// like-for-like reference (a = 1.25, b = 0.5, the same fills).
fn axpy_checksum(reps: i32, n: i32) -> i64 {
    let n = n as usize;
    let a = vec![1.25f32; n];
    let b = vec![0.5f32; n];
    let mut z = vec![0.0f32; n];
    for _ in 0..reps {
        for i in 0..n {
            z[i] = 1.25 * a[i] + b[i];
        }
    }
    let mut ck: i64 = 0;
    for cell in z.iter() {
        ck = ck.wrapping_add(cell.to_bits() as i64);
    }
    ck
}

#[no_mangle]
pub extern "C" fn axpy_f32_timed(reps: i32, n: i32) -> i64 {
    axpy_checksum(reps, n)
}

// ----------------------------------------------------------------- fft --

/// The radix-2 Cooley-Tukey FFT over f64 re/im, ported statement for
/// statement from `lab/kernels/fft.rho` (bit-reversal permutation, then
/// the butterfly stages over the n/2-entry twiddle table). The twiddle
/// table is built without trig, exactly like the rho and JS twins: sqrt
/// half-angle bisection from the exact quarter turn plus the
/// angle-doubling identities — every operation correctly rounded, so the
/// tables are bit-identical. The n=8 self-check rides every pass, like
/// the rho kernel's.
fn fft_pass(re: &mut [f64], im: &mut [f64], w_re: &[f64], w_im: &[f64]) {
    let n = re.len();
    let mut j = 0usize;
    let mut i = 1usize;
    while i < n {
        let mut bit = n >> 1;
        while (j & bit) != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
        i += 1;
    }
    let mut len = 2usize;
    while len <= n {
        let half = len >> 1;
        let step = n / len;
        let mut i2 = 0usize;
        while i2 < n {
            let mut j2 = 0usize;
            while j2 < half {
                let kk = j2 * step;
                let wr = w_re[kk];
                let wi = w_im[kk];
                let ip = i2 + j2 + half;
                let xr = re[ip];
                let xi = im[ip];
                let tr = xr * wr - xi * wi;
                let ti = xr * wi + xi * wr;
                let ar = re[i2 + j2];
                let ai = im[i2 + j2];
                re[ip] = ar - tr;
                im[ip] = ai - ti;
                re[i2 + j2] = ar + tr;
                im[i2 + j2] = ai + ti;
                j2 += 1;
            }
            i2 += len;
        }
        len <<= 1;
    }
}

fn fill_twiddles(n: usize, w_re: &mut Vec<f64>, w_im: &mut Vec<f64>) {
    let mut t = 0usize;
    let mut m = n;
    while m > 1 {
        m >>= 1;
        t += 1;
    }
    let mut c: f64 = 0.0;
    let mut s: f64 = 1.0;
    let mut h = 0usize;
    while h + 2 < t {
        let c2 = ((1.0 + c) * 0.5).sqrt();
        let s2 = ((1.0 - c) * 0.5).sqrt();
        c = c2;
        s = s2;
        h += 1;
    }
    let wr = c;
    let wi = 0.0 - s;
    w_re.push(1.0);
    w_im.push(0.0);
    for k in 1..n / 2 {
        if k & 1 == 0 {
            let a = w_re[k / 2];
            let b = w_im[k / 2];
            w_re.push(a * a - b * b);
            w_im.push(2.0 * a * b);
        } else {
            let pr = w_re[k - 1];
            let pi = w_im[k - 1];
            w_re.push(pr * wr - pi * wi);
            w_im.push(pr * wi + pi * wr);
        }
    }
}

fn fft_self_check() {
    let n = 8usize;
    let half_n = n / 2;
    let scale = 1.0 / 8388608.0;
    let mut re = Vec::<f64>::with_capacity(n);
    let mut im = Vec::<f64>::with_capacity(n);
    let mut state: i32 = 42;
    for _ in 0..n {
        let s0 = lcg(&mut state);
        re.push((((s0 >> 8) & 0xff_ffff) as f64) * scale - 1.0);
        let s1 = lcg(&mut state);
        im.push((((s1 >> 8) & 0xff_ffff) as f64) * scale - 1.0);
    }
    let mut w_re = Vec::<f64>::new();
    let mut w_im = Vec::<f64>::new();
    fill_twiddles(n, &mut w_re, &mut w_im);
    let mut d_re = vec![0.0f64; n];
    let mut d_im = vec![0.0f64; n];
    for k in 0..n {
        let mut sr = 0.0f64;
        let mut si = 0.0f64;
        for j in 0..n {
            let idx = (j * k) & 7;
            let sgn = if idx < half_n { 1.0 } else { 0.0 - 1.0 };
            let wr = w_re[idx - (idx & half_n)] * sgn;
            let wi = w_im[idx - (idx & half_n)] * sgn;
            sr += re[j] * wr - im[j] * wi;
            si += re[j] * wi + im[j] * wr;
        }
        d_re[k] = sr;
        d_im[k] = si;
    }
    fft_pass(&mut re, &mut im, &w_re, &w_im);
    let mut diff_sum = 0.0f64;
    for k in 0..n {
        let dr = d_re[k] - re[k];
        let di = d_im[k] - im[k];
        diff_sum += dr * dr;
        diff_sum += di * di;
    }
    assert!(diff_sum < 1e-18, "fft reference: the n=8 transform disagrees with the direct DFT (diffSum {diff_sum})");
}

fn fft_checksum(points: usize, reps: usize) -> i64 {
    let scale = 1.0 / 8388608.0;
    let half = points / 2;
    let mut w_re = Vec::<f64>::with_capacity(half);
    let mut w_im = Vec::<f64>::with_capacity(half);
    fill_twiddles(points, &mut w_re, &mut w_im);
    let mut last: i64 = 0;
    for _ in 0..reps {
        // The LCG input is regenerated per pass, the self-check rides
        // every pass — the same work the rho kernel's and the JS twin's
        // checksum spell.
        let mut re = Vec::<f64>::with_capacity(points);
        let mut im = Vec::<f64>::with_capacity(points);
        let mut state: i32 = 20260117;
        for _ in 0..points {
            let s0 = lcg(&mut state);
            re.push((((s0 >> 8) & 0xff_ffff) as f64) * scale - 1.0);
            let s1 = lcg(&mut state);
            im.push((((s1 >> 8) & 0xff_ffff) as f64) * scale - 1.0);
        }
        fft_self_check();
        fft_pass(&mut re, &mut im, &w_re, &w_im);
        let mut ck: i64 = 0;
        for k in 0..points {
            ck = ck.wrapping_add(re[k].to_bits() as i64);
            ck = ck.wrapping_add(im[k].to_bits() as i64);
        }
        last = ck;
    }
    last
}

#[no_mangle]
pub extern "C" fn fft_timed(points: i32, reps: i32) -> i64 {
    fft_checksum(points as usize, reps.max(1) as usize)
}

// ------------------------------------------------- the wasip1 clocks --

fn monotonic_ms<F: FnOnce() -> T, T>(f: F) -> (f64, T) {
    let t0 = Instant::now();
    let out = f();
    let ms = t0.elapsed().as_secs_f64() * 1000.0;
    (ms, out)
}

/// Clocked matmul (wasm32-wasip1): prints `ms=<f64> ck=<i64>`.
#[no_mangle]
pub extern "C" fn matmul_f32_clocked(reps: i32, m: i32, k: i32, n: i32) -> i64 {
    let (ms, ck) = monotonic_ms(|| matmul_f32_checksum(reps as usize, m as usize, k as usize, n as usize));
    println!("ms={ms:.3} ck={ck}");
    ck
}

#[no_mangle]
pub extern "C" fn matmul_f64_clocked(reps: i32, m: i32, k: i32, n: i32) -> i64 {
    let (ms, ck) = monotonic_ms(|| matmul_f64_checksum(reps as usize, m as usize, k as usize, n as usize));
    println!("ms={ms:.3} ck={ck}");
    ck
}

/// Clocked valid convolution (wasm32-wasip1).
#[no_mangle]
pub extern "C" fn conv2d_valid_f32_clocked(reps: i32, h: i32, w: i32, k: i32) -> i64 {
    let (ms, ck) = monotonic_ms(|| conv2d_valid_checksum(reps, h, w, k));
    println!("ms={ms:.3} ck={ck}");
    ck
}

/// Clocked axpy (wasm32-wasip1).
#[no_mangle]
pub extern "C" fn axpy_f32_clocked(reps: i32, n: i32) -> i64 {
    let (ms, ck) = monotonic_ms(|| axpy_checksum(reps, n));
    println!("ms={ms:.3} ck={ck}");
    ck
}

/// Clocked FFT (wasm32-wasip1).
#[no_mangle]
pub extern "C" fn fft_clocked(points: i32, reps: i32) -> i64 {
    let (ms, ck) = monotonic_ms(|| fft_checksum(points as usize, reps.max(1) as usize));
    println!("ms={ms:.3} ck={ck}");
    ck
}
