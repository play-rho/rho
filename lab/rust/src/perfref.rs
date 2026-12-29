//! The retired perf-system lane's compute-heavy-band Rust-wasm reference
//! arms, kept for the per-lane records they took (the unified numerical
//! system rides `lab/numerics/rust`; these exports answer nothing at the
//! cut).
//!
//! One export per census kernel family, all shaped the same way: the
//! caller (the harness) bump-allocates the input and output buffers out
//! of this module's arena with `rk_alloc`, fills the inputs bit-exactly
//! the way the census's JS twins fill them (the shared 32-bit LCG
//! through typed views into linear memory), then calls the export with
//! a rep count; the export returns the checksum accumulator's f64 bits
//! as i64 and parks the pair (checksum, last cell) in a fixed two-word
//! result block read through `rk_result_ptr`.
//!
//! Exactness law, per kernel family (stated in
//! `lab/results/perf-rustref-*.json`):
//! - gemm, fir/conv2d, mixed-gemm, lu/cholesky: the same f64/f32
//!   operation order as the census's JS twins (no reassociation, no
//!   fused multiply-add — Rust never contracts implicitly), so their
//!   checksums are expected bit-identical; the harness law rides the
//!   house 1e-6 relative tolerance regardless.
//! - fft: the twiddles come from this module's own `cos`/`sin` (Rust's
//!   libm), which may differ from V8's by an ulp; the row's checksum
//!   rides the tolerance, exactly like the census's own fft rows.
//! - qr: no census row this wave (the rho side ships `qr`/`qrSolve`);
//!   the reference is carried so the band's Rust-reference rows have it.

const ARENA_WORDS: usize = 1 << 21; // 16 MiB of u64 words
static mut ARENA: [u64; ARENA_WORDS] = [0; ARENA_WORDS];
static mut ARENA_USED: usize = 0;
static mut RESULT: [u64; 2] = [0; 2]; // [0] = checksum bits, [1] = last-cell bits

#[inline]
fn arena_base() -> *mut u8 {
    core::ptr::addr_of_mut!(ARENA) as *mut u8
}

/// Reset the bump allocator (the harness calls this once per setup).
#[no_mangle]
pub extern "C" fn rk_reset() {
    unsafe { core::ptr::addr_of_mut!(ARENA_USED).write(0) };
}

/// Bump-allocate `n_bytes` 16-byte-aligned into the arena; answers the
/// byte offset RELATIVE TO THE ARENA BASE (add `rk_arena_ptr` for the
/// absolute address the JS views need), or -1 on exhaustion.
#[no_mangle]
pub extern "C" fn rk_alloc(n_bytes: i32) -> i32 {
    unsafe {
        let aligned = (ARENA_USED + 15) & !15usize;
        let end = aligned + n_bytes as usize;
        if end > ARENA_WORDS * 8 {
            return -1;
        }
        core::ptr::addr_of_mut!(ARENA_USED).write(end);
        aligned as i32
    }
}

/// The arena's absolute byte address in linear memory (the base the
/// `rk_alloc` offsets ride on).
#[no_mangle]
pub extern "C" fn rk_arena_ptr() -> i32 {
    arena_base() as usize as i32
}

/// The byte address of the two-word result block (checksum, last cell).
#[no_mangle]
pub extern "C" fn rk_result_ptr() -> i32 {
    (core::ptr::addr_of_mut!(RESULT) as *mut u8 as usize) as i32
}

fn finish(ck: f64, cell: f64) -> i64 {
    unsafe {
        RESULT[0] = ck.to_bits();
        RESULT[1] = cell.to_bits();
    }
    ck.to_bits() as i64
}

unsafe fn f64_at(off: i32, len: usize) -> &'static mut [f64] {
    core::slice::from_raw_parts_mut(arena_base().add(off as usize) as *mut f64, len)
}

unsafe fn f32_at(off: i32, len: usize) -> &'static mut [f32] {
    core::slice::from_raw_parts_mut(arena_base().add(off as usize) as *mut f32, len)
}

unsafe fn u16_at(off: i32, len: usize) -> &'static mut [u16] {
    core::slice::from_raw_parts_mut(arena_base().add(off as usize) as *mut u16, len)
}

// ------------------------------------------------------------ kernels --

/// Row-major dense GEMM, f64 storage, wide accumulation: z = a·b per
/// rep over an i-k-j walk (the same per-cell accumulation order as the
/// census's plain p-loop, so the checksum is expected bit-identical).
pub fn gemm_f64(a: &[f64], b: &[f64], z: &mut [f64], m: usize, k: usize, n: usize, reps: usize) -> (f64, f64) {
    let mn = m * n;
    let mut acc = 0.0f64;
    let mut cell = 0.0f64;
    for _ in 0..reps {
        z[..mn].fill(0.0);
        for i in 0..m {
            let zrow = &mut z[i * n..(i + 1) * n];
            for p in 0..k {
                let aip = a[i * k + p];
                let brow = &b[p * n..(p + 1) * n];
                for j in 0..n {
                    zrow[j] += aip * brow[j];
                }
            }
        }
        acc += z[0];
        cell = z[mn - 1];
    }
    (acc, cell)
}

/// The f32 twin: f32 storage and f32 accumulation per step (no fusion),
/// the same per-cell order as the census's f32 matmul line.
pub fn gemm_f32(a: &[f32], b: &[f32], z: &mut [f32], m: usize, k: usize, n: usize, reps: usize) -> (f64, f64) {
    let mn = m * n;
    let mut acc = 0.0f32;
    let mut cell = 0.0f32;
    for _ in 0..reps {
        z[..mn].fill(0.0);
        for i in 0..m {
            let zrow = &mut z[i * n..(i + 1) * n];
            for p in 0..k {
                let aip = a[i * k + p];
                let brow = &b[p * n..(p + 1) * n];
                for j in 0..n {
                    zrow[j] += aip * brow[j];
                }
            }
        }
        acc += z[0];
        cell = z[mn - 1];
    }
    (acc as f64, cell as f64)
}

/// The full FIR convolution, f32 storage: wide f64 accumulation over
/// the taps in ascending order, one round-to-f32 at the store — the
/// census row's exact law. `out` holds nt + ns - 1 cells and is fully
/// rewritten per rep.
pub fn fir_f32(taps: &[f32], sig: &[f32], out: &mut [f32], nt: usize, ns: usize, reps: usize) -> (f64, f64) {
    let out_len = nt + ns - 1;
    let mut acc = 0.0f32;
    let mut cell = 0.0f32;
    for _ in 0..reps {
        for i in 0..out_len {
            let mut s = 0.0f64;
            for t in 0..nt {
                let si = i as i64 - t as i64;
                if si >= 0 && (si as usize) < ns {
                    s += taps[t] as f64 * sig[si as usize] as f64;
                }
            }
            out[i] = s as f32;
        }
        acc += out[0];
        cell = out[out_len - 1];
    }
    (acc as f64, cell as f64)
}

/// The valid 2-D convolution, f32 storage: wide f64 accumulation over
/// (ki, kj) in ascending order, one f32 store per output cell.
pub fn conv2d_valid_f32(
    inp: &[f32], ker: &[f32], out: &mut [f32],
    irows: usize, icols: usize, krows: usize, kcols: usize, reps: usize,
) -> (f64, f64) {
    let orows = irows - krows + 1;
    let ocols = icols - kcols + 1;
    let mut acc = 0.0f32;
    let mut cell = 0.0f32;
    for _ in 0..reps {
        for i in 0..orows {
            for j in 0..ocols {
                let mut s = 0.0f64;
                for ki in 0..krows {
                    for kj in 0..kcols {
                        s += inp[(i + ki) * icols + (j + kj)] as f64 * ker[ki * kcols + kj] as f64;
                    }
                }
                out[i * ocols + j] = s as f32;
            }
        }
        acc += out[0];
        cell = out[orows * ocols - 1];
    }
    (acc as f64, cell as f64)
}

/// The same-mode 2-D convolution, f32 storage: zero padding spelled as
/// the census row spells it — a tap whose source falls outside the
/// image contributes nothing; the surviving taps accumulate in f64 in
/// the same (ki, kj) order, one f32 store per output cell.
pub fn conv2d_same_f32(
    inp: &[f32], ker: &[f32], out: &mut [f32],
    irows: usize, icols: usize, krows: usize, kcols: usize, reps: usize,
) -> (f64, f64) {
    let pad_r = (krows - 1) >> 1;
    let pad_c = (kcols - 1) >> 1;
    let mut acc = 0.0f32;
    let mut cell = 0.0f32;
    for _ in 0..reps {
        for i in 0..irows {
            for j in 0..icols {
                let mut s = 0.0f64;
                for ki in 0..krows {
                    for kj in 0..kcols {
                        let si = i as i64 + ki as i64 - pad_r as i64;
                        let sj = j as i64 + kj as i64 - pad_c as i64;
                        if si >= 0 && si < irows as i64 && sj >= 0 && sj < icols as i64 {
                            s += inp[(si as usize) * icols + sj as usize] as f64
                                * ker[ki * kcols + kj] as f64;
                        }
                    }
                }
                out[i * icols + j] = s as f32;
            }
        }
        acc += out[0];
        cell = out[irows * icols - 1];
    }
    (acc as f64, cell as f64)
}

// ---- the mixed-precision codecs, bit-for-bit the census's laws ----

/// f16 decode: normals re-bias, subnormals normalize through the exact
/// value, NaNs answer the canonical quiet NaN.
pub fn f16_decode(h: u16) -> f32 {
    let sign = h & 0x8000;
    let exp = ((h >> 10) & 31) as u32;
    let man = (h & 1023) as u32;
    if exp == 0 {
        if man == 0 {
            return if sign != 0 { -0.0 } else { 0.0 };
        }
        // man * 2^-24 is exact in f64 and representable in f32.
        let v = ((man as f64) * (1.0 / 16777216.0)) as f32;
        return if sign != 0 { -v } else { v };
    }
    if exp == 31 {
        if man == 0 {
            return if sign != 0 { f32::NEG_INFINITY } else { f32::INFINITY };
        }
        return f32::NAN;
    }
    let v = f32::from_bits(((exp + 112) << 23) | (man << 13));
    if sign != 0 { -v } else { v }
}

/// f16 encode, round-to-nearest-even — the compiler's inline law
/// (`packages/compiler/src/lower/halffloat.ts`): the normal band is the
/// RNE add-trick over the 13 dropped mantissa bits (spelled here in the
/// equivalent compare form), the subnormal band rounds the 24-bit
/// significand at the variable cut s = 126 - exp (the generalized RNE
/// trick). NOTE: the retired perf-system lane's JS twin (`encodeF16Bits`;
/// its codec law lives on in `lab/numerics/table-convert.mjs`) spelled
/// the subnormal cut as 125 - exp — an off-by-one against this law that
/// doubled every f16 subnormal on re-encode; it was corrected to the
/// compiler's cut (within-tolerance noise in the committed census
/// record's convert rows; the compiler itself was always right).
pub fn f16_encode(x: f32) -> u16 {
    let bits = x.to_bits();
    let sign = (bits >> 16) & 0x8000;
    if x.is_nan() {
        return (sign | 0x7e00) as u16;
    }
    let abs = bits & 0x7fff_ffff;
    if abs == 0 {
        return sign as u16;
    }
    let exp = abs >> 23;
    let man = abs & 0x007f_ffff;
    let mut out = 0u32;
    if exp >= 143 {
        // The overflow band: every value from 2^16 up rounds to infinity.
        out = 0x7c00;
    } else if exp >= 113 {
        // The normals: exp16 = exp - 112, the mantissa rounds at the
        // fixed cut 13, a full subnormal field carries into the exponent.
        let mut e16 = exp - 112;
        let mut m16 = man >> 13;
        let rem = man & 0x1fff;
        if rem > 0x1000 || (rem == 0x1000 && (m16 & 1) == 1) {
            m16 += 1;
        }
        if m16 == 1024 {
            m16 = 0;
            e16 += 1;
        }
        out = if e16 > 30 { 0x7c00 } else { (e16 << 10) | m16 };
    } else if exp >= 102 {
        // The subnormals: round the 24-bit significand at s = 126 - exp
        // (RNE generalized to the variable shift).
        let m = man | 0x0080_0000;
        let s = 126 - exp;
        let q = m >> s;
        let rem = m & ((1u32 << s) - 1);
        let half = 1u32 << (s - 1);
        let mut qq = q;
        if rem > half || (rem == half && (q & 1) == 1) {
            qq += 1;
        }
        out = qq;
    }
    (sign | out) as u16
}

/// bf16 decode: a 16-bit left shift of the pattern (every bf16 value is
/// an f32 value); NaNs answer the canonical quiet NaN.
pub fn bf16_decode(h: u16) -> f32 {
    let sign = ((h & 0x8000) as u32) << 16;
    let exp = ((h >> 7) & 255) as u32;
    let man = (h & 127) as u32;
    if exp == 255 && man != 0 {
        return f32::from_bits(sign | 0x7fc0_0000);
    }
    f32::from_bits(sign | (exp << 23) | (man << 16))
}

/// bf16 encode, round-to-nearest-even over the dropped 16 bits.
pub fn bf16_encode(x: f32) -> u16 {
    let bits = x.to_bits();
    let sign = (bits >> 16) & 0x8000;
    if x.is_nan() {
        return (sign | 0x7fc0) as u16;
    }
    let abs = bits & 0x7fff_ffff;
    if abs == 0 {
        return sign as u16;
    }
    let mut hi = abs >> 16;
    let lo = abs & 0xffff;
    if lo > 0x8000 || (lo == 0x8000 && (hi & 1) == 1) {
        hi += 1;
    }
    (sign | (hi & 0x7fff)) as u16
}

/// The mixed-precision GEMM over one half-width storage row: decode,
/// f32 multiply-accumulate per step (no fusion), encode at the store;
/// the checksum accumulates the decoded output head in f64, the census
/// row's exact law. `f16` selects the codec pair.
pub fn mixed_gemm(
    ha: &[u16], hb: &[u16], out: &mut [u16],
    m: usize, k: usize, n: usize, reps: usize, f16: bool,
) -> (f64, f64) {
    let mut acc = 0.0f64;
    for _ in 0..reps {
        for i in 0..m {
            for j in 0..n {
                let mut s = 0.0f32;
                for p in 0..k {
                    let (x, y) = if f16 {
                        (f16_decode(ha[i * k + p]), f16_decode(hb[p * n + j]))
                    } else {
                        (bf16_decode(ha[i * k + p]), bf16_decode(hb[p * n + j]))
                    };
                    s += x * y;
                }
                out[i * n + j] = if f16 { f16_encode(s) } else { bf16_encode(s) };
            }
        }
        acc += if f16 { f16_decode(out[0]) as f64 } else { bf16_decode(out[0]) as f64 };
    }
    (acc, 0.0)
}

// ---- the complex128 radix-2 transform ----

/// Build the transform's twiddle tables (n/2 cos/sin pairs) and the
/// bit-reversal permutation; called once per plan, outside the timed
/// window on every side. The cos/sin answers ride Rust's libm — the
/// one deliberate numeric difference from V8's twiddles, covered by
/// the row's tolerance (never bit identity).
pub fn fft_twiddles(wr: &mut [f64], wi: &mut [f64], rev: &mut [i32], n: usize) {
    for i in 0..n / 2 {
        let ang = -2.0 * core::f64::consts::PI * (i as f64) / (n as f64);
        wr[i] = ang.cos();
        wi[i] = ang.sin();
    }
    let mut bits = 0usize;
    let mut t = n;
    while t > 1 {
        bits += 1;
        t >>= 1;
    }
    for i in 0..n {
        let mut x = i;
        let mut r = 0usize;
        for _ in 0..bits {
            r = (r << 1) | (x & 1);
            x >>= 1;
        }
        rev[i] = r as i32;
    }
}

/// The in-place radix-2 Cooley-Tukey transform arm: per rep, fill the
/// split re/im arrays with the census's interleaved LCG law RE-SEEDED
/// from `seed` every pass (the rho row's body spells the fill helper
/// with the literal seed at the top of each pass and the JS twin calls
/// its fill with the seed per rep — a stream continued across reps
/// would see different data after the first). The fill rides INSIDE
/// the window on this row — the transform overwrites its input, so
/// every pass re-fills.
pub fn fft_c128(
    re: &mut [f64], im: &mut [f64], wr: &[f64], wi: &[f64], rev: &[i32],
    n: usize, seed: i32, reps: usize,
) -> (f64, f64) {
    let mut acc = 0.0f64;
    let mut cell = 0.0f64;
    for _ in 0..reps {
        let mut state: i32 = seed;
        for i in 0..n {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            re[i] = (((state >> 8) & 0xffff) as f64) / 32768.0 - 1.0;
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            im[i] = (((state >> 8) & 0xffff) as f64) / 32768.0 - 1.0;
        }
        for i in 0..n {
            let j = rev[i] as usize;
            if j > i {
                re.swap(i, j);
                im.swap(i, j);
            }
        }
        let mut len = 2usize;
        while len <= n {
            let half = len >> 1;
            let step = n / len;
            let mut i = 0usize;
            while i < n {
                for j in 0..half {
                    let k = j * step;
                    let wkr = wr[k];
                    let wki = wi[k];
                    let even_r = re[i + j];
                    let even_i = im[i + j];
                    let odd_r0 = re[i + j + half];
                    let odd_i0 = im[i + j + half];
                    let odd_r = odd_r0 * wkr - odd_i0 * wki;
                    let odd_i = odd_r0 * wki + odd_i0 * wkr;
                    re[i + j] = even_r + odd_r;
                    im[i + j] = even_i + odd_i;
                    re[i + j + half] = even_r - odd_r;
                    im[i + j + half] = even_i - odd_i;
                }
                i += len;
            }
            len <<= 1;
        }
        acc += re[0];
        cell = re[n - 1];
    }
    (acc, cell)
}

// ---- the dense f64 factorizations and solves ----

/// LU with partial pivoting + forward/back substitution per rep. The
/// originals ride `a0`/`b0`; per rep the factorization re-copies them
/// into `a`/`b` (the restore rides inside the window exactly as the
/// census's twin spells it), factors in place, and solves. The
/// checksum accumulates the solution's last cell in f64.
pub fn lu_solve_f64(
    a0: &[f64], b0: &[f64], a: &mut [f64], b: &mut [f64], x: &mut [f64],
    m: usize, reps: usize,
) -> (f64, f64) {
    let mut acc = 0.0f64;
    for _ in 0..reps {
        a[..m * m].copy_from_slice(&a0[..m * m]);
        b[..m].copy_from_slice(&b0[..m]);
        // Elimination with partial pivoting, the census twin's order.
        for col in 0..m {
            let mut best = col;
            let mut best_v = a[col * m + col].abs();
            for row in col + 1..m {
                let v = a[row * m + col].abs();
                if v > best_v {
                    best_v = v;
                    best = row;
                }
            }
            if best != col {
                for j in 0..m {
                    a.swap(col * m + j, best * m + j);
                }
                b.swap(col, best);
            }
            let d = a[col * m + col];
            for row in col + 1..m {
                let f = a[row * m + col] / d;
                a[row * m + col] = f;
                for j in col + 1..m {
                    a[row * m + j] -= f * a[col * m + j];
                }
                b[row] -= f * b[col];
            }
        }
        // Back substitution.
        for row in (0..m).rev() {
            let mut s = b[row];
            for j in row + 1..m {
                s -= a[row * m + j] * x[j];
            }
            x[row] = s / a[row * m + row];
        }
        acc += x[m - 1];
    }
    (acc, 0.0)
}

/// The Cholesky L·Lᵀ factorization + solve per rep over a fixed SPD
/// matrix (`a0` is read-only; `l`, `y`, `x` are scratch). The lower
/// factor builds column-major-fashion in place, then forward with L and
/// back with Lᵀ — the census twin's exact operation order.
pub fn chol_solve_f64(
    a0: &[f64], b0: &[f64], l: &mut [f64], y: &mut [f64], x: &mut [f64],
    m: usize, reps: usize,
) -> (f64, f64) {
    let mut acc = 0.0f64;
    for _ in 0..reps {
        for i in 0..m {
            for j in 0..=i {
                let mut s = a0[i * m + j];
                for p in 0..j {
                    s -= l[i * m + p] * l[j * m + p];
                }
                l[i * m + j] = if i == j { s.sqrt() } else { s / l[j * m + j] };
            }
        }
        // Forward substitution with L.
        for i in 0..m {
            let mut s = b0[i];
            for p in 0..i {
                s -= l[i * m + p] * y[p];
            }
            y[i] = s / l[i * m + i];
        }
        // Back substitution with Lᵀ.
        for i in (0..m).rev() {
            let mut s = y[i];
            for p in i + 1..m {
                s -= l[p * m + i] * x[p];
            }
            x[i] = s / l[i * m + i];
        }
        acc += x[m - 1];
    }
    (acc, 0.0)
}

/// Householder QR (no column pivoting, tall m×n) + the triangular
/// least-squares solve per rep. Per rep: re-copy `a0`/`b0` into the
/// working buffers, annihilate below the diagonal column by column
/// (the reflector's v rides `v`), then back-substitute the n×n top
/// panel. The checksum accumulates the solution's last cell in f64.
/// No census row this wave; carried for the band's Rust-reference rows.
pub fn qr_solve_f64(
    a0: &[f64], b0: &[f64], aw: &mut [f64], bw: &mut [f64], v: &mut [f64], x: &mut [f64],
    m: usize, n: usize, reps: usize,
) -> (f64, f64) {
    let mut acc = 0.0f64;
    for _ in 0..reps {
        aw[..m * n].copy_from_slice(&a0[..m * n]);
        bw[..m].copy_from_slice(&b0[..m]);
        let cols = if n < m - 1 { n } else { m - 1 };
        for j in 0..cols {
            // The reflector's norm over column j at and below the diagonal.
            let mut norm2 = 0.0f64;
            for i in j..m {
                let aij = aw[i * n + j];
                norm2 += aij * aij;
            }
            let normx = norm2.sqrt();
            if normx == 0.0 {
                continue;
            }
            let x0 = aw[j * n + j];
            let beta = if x0 > 0.0 { -normx } else { normx };
            // v = x - beta·e1, stored in `v` (v[0] = x0 - beta).
            for i in j..m {
                v[i] = aw[i * n + j];
            }
            v[j] = x0 - beta;
            let mut vtv = 0.0f64;
            for i in j..m {
                vtv += v[i] * v[i];
            }
            if vtv == 0.0 {
                continue;
            }
            // Apply P = I - 2vvᵀ/vᵀv to the trailing columns and to b.
            for c in j..n {
                let mut dot = 0.0f64;
                for i in j..m {
                    dot += v[i] * aw[i * n + c];
                }
                let f = 2.0 * dot / vtv;
                for i in j..m {
                    aw[i * n + c] -= f * v[i];
                }
            }
            {
                let mut dot = 0.0f64;
                for i in j..m {
                    dot += v[i] * bw[i];
                }
                let f = 2.0 * dot / vtv;
                for i in j..m {
                    bw[i] -= f * v[i];
                }
            }
            // The column is annihilated: park R's diagonal, zero below.
            aw[j * n + j] = beta;
            for i in j + 1..m {
                aw[i * n + j] = 0.0;
            }
        }
        // Back substitution over R's top n×n panel.
        for row in (0..n).rev() {
            let mut s = bw[row];
            for c in row + 1..n {
                s -= aw[row * n + c] * x[c];
            }
            x[row] = s / aw[row * n + row];
        }
        acc += x[n - 1];
    }
    (acc, 0.0)
}

// ---- the exports ----

/// GEMM f64: a, b, z are rk_alloc offsets (m·k, k·n, m·n cells).
#[no_mangle]
pub extern "C" fn rk_gemm_f64(a: i32, b: i32, z: i32, m: i32, k: i32, n: i32, reps: i32) -> i64 {
    unsafe {
        let (m, k, n) = (m as usize, k as usize, n as usize);
        let (ck, cell) = gemm_f64(f64_at(a, m * k), f64_at(b, k * n), f64_at(z, m * n), m, k, n, reps as usize);
        finish(ck, cell)
    }
}

/// GEMM f32: same shape, f32 buffers.
#[no_mangle]
pub extern "C" fn rk_gemm_f32(a: i32, b: i32, z: i32, m: i32, k: i32, n: i32, reps: i32) -> i64 {
    unsafe {
        let (m, k, n) = (m as usize, k as usize, n as usize);
        let (ck, cell) = gemm_f32(f32_at(a, m * k), f32_at(b, k * n), f32_at(z, m * n), m, k, n, reps as usize);
        finish(ck, cell)
    }
}

/// FIR full convolution f32: taps (nt), signal (ns), out (nt+ns-1).
#[no_mangle]
pub extern "C" fn rk_fir_f32(taps: i32, sig: i32, out: i32, nt: i32, ns: i32, reps: i32) -> i64 {
    unsafe {
        let (nt, ns) = (nt as usize, ns as usize);
        let (ck, cell) = fir_f32(f32_at(taps, nt), f32_at(sig, ns), f32_at(out, nt + ns - 1), nt, ns, reps as usize);
        finish(ck, cell)
    }
}

/// Valid 2-D convolution f32.
#[no_mangle]
pub extern "C" fn rk_conv2d_valid_f32(
    inp: i32, ker: i32, out: i32, irows: i32, icols: i32, krows: i32, kcols: i32, reps: i32,
) -> i64 {
    unsafe {
        let (irows, icols, krows, kcols) = (irows as usize, icols as usize, krows as usize, kcols as usize);
        let (ck, cell) = conv2d_valid_f32(
            f32_at(inp, irows * icols),
            f32_at(ker, krows * kcols),
            f32_at(out, (irows - krows + 1) * (icols - kcols + 1)),
            irows, icols, krows, kcols, reps as usize,
        );
        finish(ck, cell)
    }
}

/// Same-mode 2-D convolution f32.
#[no_mangle]
pub extern "C" fn rk_conv2d_same_f32(
    inp: i32, ker: i32, out: i32, irows: i32, icols: i32, krows: i32, kcols: i32, reps: i32,
) -> i64 {
    unsafe {
        let (irows, icols, krows, kcols) = (irows as usize, icols as usize, krows as usize, kcols as usize);
        let (ck, cell) = conv2d_same_f32(
            f32_at(inp, irows * icols),
            f32_at(ker, krows * kcols),
            f32_at(out, irows * icols),
            irows, icols, krows, kcols, reps as usize,
        );
        finish(ck, cell)
    }
}

/// Mixed-precision GEMM f16: ha, hb, out are u16 pattern buffers.
#[no_mangle]
pub extern "C" fn rk_gemm_f16(ha: i32, hb: i32, out: i32, m: i32, k: i32, n: i32, reps: i32) -> i64 {
    unsafe {
        let (m, k, n) = (m as usize, k as usize, n as usize);
        let (ck, cell) = mixed_gemm(u16_at(ha, m * k), u16_at(hb, k * n), u16_at(out, m * n), m, k, n, reps as usize, true);
        finish(ck, cell)
    }
}

/// Mixed-precision GEMM bf16: same shape as the f16 export.
#[no_mangle]
pub extern "C" fn rk_gemm_bf16(ha: i32, hb: i32, out: i32, m: i32, k: i32, n: i32, reps: i32) -> i64 {
    unsafe {
        let (m, k, n) = (m as usize, k as usize, n as usize);
        let (ck, cell) = mixed_gemm(u16_at(ha, m * k), u16_at(hb, k * n), u16_at(out, m * n), m, k, n, reps as usize, false);
        finish(ck, cell)
    }
}

/// FFT twiddles: wr, wi (n/2 f64 each) and rev (n i32) — plan
/// construction, outside the timed window.
#[no_mangle]
pub extern "C" fn rk_fft_twiddles(wr: i32, wi: i32, rev: i32, n: i32) {
    unsafe {
        let n = n as usize;
        fft_twiddles(f64_at(wr, n / 2), f64_at(wi, n / 2), core::slice::from_raw_parts_mut(
            arena_base().add(rev as usize) as *mut i32, n,
        ), n);
    }
}

/// FFT transform arm: per rep the LCG fill rides inside the window,
/// then the in-place transform. seed is the census row's seed a.
#[no_mangle]
pub extern "C" fn rk_fft_c128(re: i32, im: i32, wr: i32, wi: i32, rev: i32, n: i32, seed: i32, reps: i32) -> i64 {
    unsafe {
        let n = n as usize;
        let (ck, cell) = fft_c128(
            f64_at(re, n),
            f64_at(im, n),
            f64_at(wr, n / 2),
            f64_at(wi, n / 2),
            core::slice::from_raw_parts(arena_base().add(rev as usize) as *const i32, n),
            n, seed, reps as usize,
        );
        finish(ck, cell)
    }
}

/// LU factor + solve: a0/b0 originals, a/b/x scratch.
#[no_mangle]
pub extern "C" fn rk_lu_solve_f64(a0: i32, b0: i32, a: i32, b: i32, x: i32, m: i32, reps: i32) -> i64 {
    unsafe {
        let m = m as usize;
        let (ck, cell) = lu_solve_f64(
            f64_at(a0, m * m), f64_at(b0, m), f64_at(a, m * m), f64_at(b, m), f64_at(x, m),
            m, reps as usize,
        );
        finish(ck, cell)
    }
}

/// Cholesky + solve: a0/b0 originals, l/y/x scratch.
#[no_mangle]
pub extern "C" fn rk_chol_solve_f64(a0: i32, b0: i32, l: i32, y: i32, x: i32, m: i32, reps: i32) -> i64 {
    unsafe {
        let m = m as usize;
        let (ck, cell) = chol_solve_f64(
            f64_at(a0, m * m), f64_at(b0, m), f64_at(l, m * m), f64_at(y, m), f64_at(x, m),
            m, reps as usize,
        );
        finish(ck, cell)
    }
}

/// QR (Householder, tall) + least-squares solve: a0/b0 originals,
/// aw/bw/v/x scratch.
#[no_mangle]
pub extern "C" fn rk_qr_solve_f64(
    a0: i32, b0: i32, aw: i32, bw: i32, v: i32, x: i32, m: i32, n: i32, reps: i32,
) -> i64 {
    unsafe {
        let (m, n) = (m as usize, n as usize);
        let (ck, cell) = qr_solve_f64(
            f64_at(a0, m * n), f64_at(b0, m), f64_at(aw, m * n), f64_at(bw, m), f64_at(v, m), f64_at(x, n),
            m, n, reps as usize,
        );
        finish(ck, cell)
    }
}

// ------------------------------------------------------------ tests --

#[cfg(test)]
mod tests {
    use super::*;

    /// The arena and the result block are process-global statics, and
    /// the harness drives them through offsets — tests that touch them
    /// must not interleave, so every arena-touching test holds this
    /// lock for its whole body.
    static ARENA_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// The census's float LCG fill (jsarms.fillFloat, shift 0, div
    /// 32768), f64 exact: v = u16/32768 - 1.
    fn fill_lcg_f64(buf: &mut [f64], seed: i32) {
        let mut state = seed;
        for cellv in buf.iter_mut() {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            *cellv = (((state >> 8) & 0xffff) as f64) / 32768.0 - 1.0;
        }
    }

    /// The f32 twin: every stored cell rounds to f32 (Math.fround).
    fn fill_lcg_f32(buf: &mut [f32], seed: i32) {
        let mut state = seed;
        for cellv in buf.iter_mut() {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            let v = (((state >> 8) & 0xffff) as f64) / 32768.0 - 1.0;
            *cellv = v as f32;
        }
    }

    /// The linalg rows' SPD input (makeSpd, the census's exact law).
    fn make_spd(m: usize, seed: i32) -> Vec<f64> {
        let mut raw = vec![0.0f64; m * m];
        fill_lcg_f64(&mut raw, seed);
        let mut a = vec![0.0f64; m * m];
        for i in 0..m {
            for j in 0..m {
                a[i * m + j] = (raw[i * m + j] + raw[j * m + i]) / 2.0;
            }
            a[i * m + i] += m as f64; // diagonal dominance
        }
        a
    }

    fn result() -> (f64, f64) {
        unsafe {
            let bits = core::ptr::addr_of!(RESULT).read();
            (f64::from_bits(bits[0]), f64::from_bits(bits[1]))
        }
    }

    fn rel(a: f64, b: f64) -> f64 {
        (a - b).abs() / b.abs().max(1e-300)
    }

    /// The kernel's butterfly walk, driven directly over a caller-filled
    /// buffer (the known-answer tests bypass the arm's LCG fill).
    fn butterfly_walk(re: &mut [f64], im: &mut [f64], wr: &[f64], wi: &[f64], rev: &[i32], n: usize) {
        for i in 0..n {
            let j = rev[i] as usize;
            if j > i {
                re.swap(i, j);
                im.swap(i, j);
            }
        }
        let mut len = 2usize;
        while len <= n {
            let half = len >> 1;
            let step = n / len;
            let mut i = 0usize;
            while i < n {
                for j in 0..half {
                    let k = j * step;
                    let wkr = wr[k];
                    let wki = wi[k];
                    let even_r = re[i + j];
                    let even_i = im[i + j];
                    let odd_r0 = re[i + j + half];
                    let odd_i0 = im[i + j + half];
                    let odd_r = odd_r0 * wkr - odd_i0 * wki;
                    let odd_i = odd_r0 * wki + odd_i0 * wkr;
                    re[i + j] = even_r + odd_r;
                    im[i + j] = even_i + odd_i;
                    re[i + j + half] = even_r - odd_r;
                    im[i + j + half] = even_i - odd_i;
                }
                i += len;
            }
            len <<= 1;
        }
    }

    fn plan(n: usize) -> (Vec<f64>, Vec<f64>, Vec<i32>) {
        let mut wr = vec![0.0f64; n / 2];
        let mut wi = vec![0.0f64; n / 2];
        let mut rev = vec![0i32; n];
        fft_twiddles(&mut wr, &mut wi, &mut rev, n);
        (wr, wi, rev)
    }

    // ---- gemm ----

    #[test]
    fn gemm_f64_hand_computed() {
        let _arena = ARENA_LOCK.lock().unwrap();
        rk_reset();
        let (a, b, z) = (rk_alloc(4 * 8), rk_alloc(4 * 8), rk_alloc(4 * 8));
        unsafe {
            f64_at(a, 4).copy_from_slice(&[1.0, 2.0, 3.0, 4.0]);
            f64_at(b, 4).copy_from_slice(&[5.0, 6.0, 7.0, 8.0]);
        }
        rk_gemm_f64(a, b, z, 2, 2, 2, 1);
        let (ck, cell) = result();
        assert_eq!((ck, cell), (19.0, 50.0), "2x2 hand product, exact");

        // A 2x3 times 3x4 hand case, all integers exact.
        rk_reset();
        let (a, b, z) = (rk_alloc(6 * 8), rk_alloc(12 * 8), rk_alloc(8 * 8));
        unsafe {
            f64_at(a, 6).copy_from_slice(&[1.0, 2.0, 3.0, 4.0, 5.0, 6.0]);
            f64_at(b, 12).copy_from_slice(&[
                7.0, 8.0, 9.0, 10.0, 11.0, 12.0, 13.0, 14.0, 15.0, 16.0, 17.0, 18.0,
            ]);
        }
        rk_gemm_f64(a, b, z, 2, 3, 4, 1);
        let (ck, cell) = result();
        assert_eq!((ck, cell), (74.0, 218.0), "2x3x4 hand product head/tail, exact");
    }

    #[test]
    fn gemm_f64_matches_naive_order_bit_for_bit() {
        // The i-k-j walk's per-cell accumulation order is the plain
        // p-loop's, so a 64^3 LCG product must be bit-identical to an
        // independently spelled naive triple loop.
        let (m, k, n) = (64usize, 64usize, 64usize);
        let mut a = vec![0.0f64; m * k];
        let mut b = vec![0.0f64; k * n];
        fill_lcg_f64(&mut a, 101);
        fill_lcg_f64(&mut b, 202);
        let mut z = vec![0.0f64; m * n];
        let (ck, cell) = gemm_f64(&a, &b, &mut z, m, k, n, 1);
        let mut naive = vec![0.0f64; m * n];
        for i in 0..m {
            for j in 0..n {
                let mut s = 0.0f64;
                for p in 0..k {
                    s += a[i * k + p] * b[p * n + j];
                }
                naive[i * n + j] = s;
            }
        }
        assert_eq!(z[..m * n], naive[..], "the walk is the naive order, bit-identical");
        assert_eq!((ck, cell), (naive[0], naive[m * n - 1]), "checksum cells");
    }

    #[test]
    fn gemm_f32_hand_and_tolerance() {
        let _arena = ARENA_LOCK.lock().unwrap();
        rk_reset();
        let (a, b, z) = (rk_alloc(4 * 4), rk_alloc(4 * 4), rk_alloc(4 * 4));
        unsafe {
            f32_at(a, 4).copy_from_slice(&[1.0, 2.0, 3.0, 4.0]);
            f32_at(b, 4).copy_from_slice(&[5.0, 6.0, 7.0, 8.0]);
        }
        rk_gemm_f32(a, b, z, 2, 2, 2, 1);
        let (ck, cell) = result();
        assert_eq!((ck, cell), (19.0, 50.0), "f32 small-int product, exact");

        // 64^3 LCG product: f32 accumulation against an f64 reference.
        // Tolerance: 1e-4 relative — k=64 f32 steps carry ~k·eps error.
        let (m, k, n) = (64usize, 64usize, 64usize);
        let mut a = vec![0.0f32; m * k];
        let mut b = vec![0.0f32; k * n];
        fill_lcg_f32(&mut a, 303);
        fill_lcg_f32(&mut b, 404);
        let mut z = vec![0.0f32; m * n];
        let _ = gemm_f32(&a, &b, &mut z, m, k, n, 1);
        let mut wide = vec![0.0f64; m * n];
        for i in 0..m {
            for j in 0..n {
                let mut s = 0.0f64;
                for p in 0..k {
                    s += a[i * k + p] as f64 * b[p * n + j] as f64;
                }
                wide[i * n + j] = s;
            }
        }
        // Bound: the k·eps accumulated-rounding room of 64 f32 steps at
        // this scale — worst |z - ref| <= 2e-4 absolute (the measured
        // bound sits near 1.5e-4; per-cell relative alone is the wrong
        // yardstick under cancellation).
        let mut worst = 0.0f64;
        for idx in 0..m * n {
            worst = worst.max((z[idx] as f64 - wide[idx]).abs());
        }
        assert!(worst <= 2e-4, "f32 accumulation within 2e-4 absolute of the f64 reference (worst {worst})");
    }

    // ---- fir / conv2d ----

    #[test]
    fn fir_hand_computed() {
        let _arena = ARENA_LOCK.lock().unwrap();
        // taps [1,2,3,4] * signal [1,0,-1,2] -> out [1,2,2,4,1,2,8],
        // every value an exact f32 integer.
        rk_reset();
        let (taps, sig, out) = (rk_alloc(4 * 4), rk_alloc(4 * 4), rk_alloc(7 * 4));
        unsafe {
            f32_at(taps, 4).copy_from_slice(&[1.0, 2.0, 3.0, 4.0]);
            f32_at(sig, 4).copy_from_slice(&[1.0, 0.0, -1.0, 2.0]);
        }
        rk_fir_f32(taps, sig, out, 4, 4, 1);
        let (ck, cell) = result();
        assert_eq!((ck, cell), (1.0, 8.0), "fir hand head/tail");
        unsafe {
            assert_eq!(f32_at(out, 7), &[1.0, 2.0, 2.0, 4.0, 1.0, 2.0, 8.0], "fir full output");
        }
    }

    #[test]
    fn conv2d_valid_hand_computed() {
        let _arena = ARENA_LOCK.lock().unwrap();
        // 3x3 input [1..9], 2x2 kernel [1,0,0,1] -> out [6,8,12,14].
        rk_reset();
        let (inp, ker, out) = (rk_alloc(9 * 4), rk_alloc(4 * 4), rk_alloc(4 * 4));
        unsafe {
            f32_at(inp, 9).copy_from_slice(&[1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0]);
            f32_at(ker, 4).copy_from_slice(&[1.0, 0.0, 0.0, 1.0]);
        }
        rk_conv2d_valid_f32(inp, ker, out, 3, 3, 2, 2, 1);
        let (ck, cell) = result();
        assert_eq!((ck, cell), (6.0, 14.0), "valid conv hand head/tail");
        unsafe {
            assert_eq!(f32_at(out, 4), &[6.0, 8.0, 12.0, 14.0]);
        }
    }

    #[test]
    fn conv2d_same_hand_computed() {
        let _arena = ARENA_LOCK.lock().unwrap();
        // 3x3 input [1..9], 3x3 kernel with a single center 1 -> identity.
        rk_reset();
        let (inp, ker, out) = (rk_alloc(9 * 4), rk_alloc(9 * 4), rk_alloc(9 * 4));
        unsafe {
            f32_at(inp, 9).copy_from_slice(&[1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0]);
            f32_at(ker, 9).copy_from_slice(&[0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0]);
        }
        rk_conv2d_same_f32(inp, ker, out, 3, 3, 3, 3, 1);
        let (ck, cell) = result();
        assert_eq!((ck, cell), (1.0, 9.0), "same conv identity head/tail");
        unsafe {
            assert_eq!(f32_at(out, 9), &[1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0]);
        }
    }

    #[test]
    fn conv_lcg_matches_naive_order_bit_for_bit() {
        // The kernels' wide-accumulate-store law against an
        // independently spelled naive walk over LCG inputs.
        let (irows, icols, krows, kcols) = (16usize, 16usize, 3usize, 3usize);
        let mut inp = vec![0.0f32; irows * icols];
        let mut ker = vec![0.0f32; krows * kcols];
        fill_lcg_f32(&mut inp, 505);
        fill_lcg_f32(&mut ker, 606);
        let mut out = vec![0.0f32; irows * icols];
        let (ck, cell) = conv2d_same_f32(&inp, &ker, &mut out, irows, icols, krows, kcols, 1);
        let mut naive = vec![0.0f32; irows * icols];
        let pad = 1i64;
        for i in 0..irows {
            for j in 0..icols {
                let mut s = 0.0f64;
                for ki in 0..krows {
                    for kj in 0..kcols {
                        let si = i as i64 + ki as i64 - pad;
                        let sj = j as i64 + kj as i64 - pad;
                        if si >= 0 && sj >= 0 && si < irows as i64 && sj < icols as i64 {
                            s += inp[(si as usize) * icols + sj as usize] as f64
                                * ker[ki * kcols + kj] as f64;
                        }
                    }
                }
                naive[i * icols + j] = s as f32;
            }
        }
        assert_eq!(out[..], naive[..], "same-conv walk is the naive order, bit-identical");
        assert_eq!((ck, cell), (naive[0] as f64, naive[out.len() - 1] as f64));
    }

    // ---- mixed-precision codecs ----

    fn is_neg_zero(v: f32) -> bool {
        v == 0.0 && v.is_sign_negative()
    }

    #[test]
    fn f16_codec_pins() {
        assert_eq!(f16_decode(0x3c00), 1.0);
        assert_eq!(f16_decode(0x3800), 0.5);
        assert_eq!(f16_decode(0x0400), 2f32.powi(-14));
        assert_eq!(f16_decode(0x0001), 2f32.powi(-24));
        assert!(is_neg_zero(f16_decode(0x8000)));
        assert_eq!(f16_decode(0x7c00), f32::INFINITY);
        assert_eq!(f16_decode(0xfc00), f32::NEG_INFINITY);
        assert!(f16_decode(0x7e00).is_nan());
        assert_eq!(f16_encode(1.0), 0x3c00);
        assert_eq!(f16_encode(0.5), 0x3800);
        assert_eq!(f16_encode(65504.0), 0x7bff);
        assert_eq!(f16_encode(65520.0), 0x7c00, "overflow to infinity");
        assert_eq!(f16_encode(2f32.powi(-24)), 0x0001, "the min subnormal, exact");
        // decode∘encode is the identity over every non-NaN pattern.
        for h in 0u16..=u16::MAX {
            let exp = (h >> 10) & 31;
            let man = h & 1023;
            if exp == 31 && man != 0 {
                continue;
            }
            assert_eq!(f16_encode(f16_decode(h)), h, "f16 roundtrip 0x{h:04x}");
        }
    }

    #[test]
    fn bf16_codec_pins() {
        assert_eq!(bf16_decode(0x3f80), 1.0);
        assert!(is_neg_zero(bf16_decode(0x8000)));
        assert_eq!(bf16_encode(1.0), 0x3f80);
        assert_eq!(bf16_encode(f32::from_bits(0x3f80_1000)), 0x3f80, "lo below half, down");
        assert_eq!(bf16_encode(f32::from_bits(0x3f80_8000)), 0x3f80, "tie with even hi, stays");
        assert_eq!(bf16_encode(f32::from_bits(0x3f80_8001)), 0x3f81, "tie with odd hi, up");
        assert_eq!(bf16_encode(f32::from_bits(0x3f80_ffff)), 0x3f81);
        assert_eq!(bf16_encode(f32::from_bits(0x7f7f_ffff)), 0x7f80, "overflow to infinity");
        // decode∘encode is the identity over every non-NaN pattern.
        for h in 0u16..=u16::MAX {
            let exp = (h >> 7) & 255;
            let man = h & 127;
            if exp == 255 && man != 0 {
                continue;
            }
            assert_eq!(bf16_encode(bf16_decode(h)), h, "bf16 roundtrip 0x{h:04x}");
        }
    }

    #[test]
    fn mixed_gemm_hand_computed() {
        // A = [[1,2],[3,4]], B = [[1,0.5],[-1,2]] — every value exact in
        // f16 and bf16, every product and sum exact in f32.
        let mut ha = [0u16; 4];
        let mut hb = [0u16; 4];
        let mut out = [0u16; 4];
        for (idx, v) in [1.0f32, 2.0, 3.0, 4.0].into_iter().enumerate() {
            ha[idx] = f16_encode(v);
            hb[idx] = f16_encode([1.0, 0.5, -1.0, 2.0][idx]);
        }
        let (ck, cell) = mixed_gemm(&ha, &hb, &mut out, 2, 2, 2, 1, true);
        let got: Vec<f32> = out.iter().map(|&h| f16_decode(h)).collect();
        assert_eq!(got, [-1.0, 4.5, -1.0, 9.5], "f16 gemm hand product");
        assert_eq!((ck, cell), (-1.0, 0.0), "f16 gemm checksum head, cell pinned 0");
        for (idx, v) in [1.0f32, 2.0, 3.0, 4.0].into_iter().enumerate() {
            ha[idx] = bf16_encode(v);
            hb[idx] = bf16_encode([1.0, 0.5, -1.0, 2.0][idx]);
        }
        let (ck, cell) = mixed_gemm(&ha, &hb, &mut out, 2, 2, 2, 1, false);
        let got: Vec<f32> = out.iter().map(|&h| bf16_decode(h)).collect();
        assert_eq!(got, [-1.0, 4.5, -1.0, 9.5], "bf16 gemm hand product");
        assert_eq!((ck, cell), (-1.0, 0.0), "bf16 gemm checksum head, cell pinned 0");
    }

    // ---- fft ----

    #[test]
    fn fft_impulse_and_known_dft() {
        // Impulse: every bin of [1,0,0,...] transforms to 1 (n=8).
        let n = 8usize;
        let (wr, wi, rev) = plan(n);
        let mut re = vec![0.0f64; n];
        let mut im = vec![0.0f64; n];
        re[0] = 1.0;
        butterfly_walk(&mut re, &mut im, &wr, &wi, &rev, n);
        for k in 0..n {
            assert!((re[k] - 1.0).abs() <= 1e-12, "impulse re[{k}] = 1");
            assert!(im[k].abs() <= 1e-12, "impulse im[{k}] = 0");
        }

        // Known DFT: [1,2,3,4] -> [10, -2+2i, -2, -2-2i] (forward,
        // e^{-i...} convention), tolerance 1e-9 (twiddle ulp room).
        let n = 4usize;
        let (wr, wi, rev) = plan(n);
        let mut re = vec![1.0, 2.0, 3.0, 4.0];
        let mut im = vec![0.0f64; 4];
        butterfly_walk(&mut re, &mut im, &wr, &wi, &rev, n);
        let want_re = [10.0, -2.0, -2.0, -2.0];
        let want_im = [0.0, 2.0, 0.0, -2.0];
        for k in 0..n {
            assert!((re[k] - want_re[k]).abs() <= 1e-9, "dft re[{k}] = {}", want_re[k]);
            assert!((im[k] - want_im[k]).abs() <= 1e-9, "dft im[{k}] = {}", want_im[k]);
        }
    }

    #[test]
    fn fft_parseval_and_arm_checksum() {
        let _arena = ARENA_LOCK.lock().unwrap();
        // Parseval over an LCG-filled 1024: sum |x|^2 == sum |X|^2 / n,
        // relative tolerance 1e-10.
        let n = 1024usize;
        let (wr, wi, rev) = plan(n);
        let mut re = vec![0.0f64; n];
        let mut im = vec![0.0f64; n];
        fill_lcg_f64(&mut re, 424242);
        fill_lcg_f64(&mut im, 424243);
        let energy: f64 = re.iter().zip(&im).map(|(&a, &b)| a * a + b * b).sum();
        butterfly_walk(&mut re, &mut im, &wr, &wi, &rev, n);
        let spectrum: f64 = re.iter().zip(&im).map(|(&a, &b)| a * a + b * b).sum::<f64>() / n as f64;
        assert!(rel(spectrum, energy) <= 1e-10, "parseval holds (worst {})", rel(spectrum, energy));

        // The arm's checksum over 2 reps: the kernel RE-SEEDS its LCG
        // from the seed every rep (the census row's counting basis),
        // and bin 0's real part is the block's re-sum, so ck is twice
        // the one-block sum of the seed's re values.
        rk_reset();
        let (rep, imp, twr, twi, trv) = (
            rk_alloc(n as i32 * 8),
            rk_alloc(n as i32 * 8),
            rk_alloc((n / 2) as i32 * 8),
            rk_alloc((n / 2) as i32 * 8),
            rk_alloc(n as i32 * 4),
        );
        rk_fft_twiddles(twr, twi, trv, n as i32);
        let bits0 = rk_fft_c128(rep, imp, twr, twi, trv, n as i32, 424242, 2);
        let (ck, cell) = result();
        assert_eq!(bits0, ck.to_bits() as i64, "the export answers the checksum bits");
        let mut block_sum = 0.0f64;
        let mut state = 424242i32;
        for _ in 0..n {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            block_sum += (((state >> 8) & 0xffff) as f64) / 32768.0 - 1.0;
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
        }
        let expect_acc = 2.0 * block_sum;
        assert!(
            (ck - expect_acc).abs() <= 1e-6 * expect_acc.abs().max(1.0),
            "re-seeded per-rep bin-0 sum (ck {ck} vs {expect_acc})",
        );
        let _ = cell; // the cell rides the tolerance law at the harness
    }

    // ---- linalg ----

    #[test]
    fn lu_hand_computed() {
        let _arena = ARENA_LOCK.lock().unwrap();
        rk_reset();
        // A = [[4,2],[2,3]], b = [6,7] -> x = [0.5, 2.0] (exact).
        let (a0, b0, a, b, x) = (
            rk_alloc(4 * 8), rk_alloc(2 * 8), rk_alloc(4 * 8), rk_alloc(2 * 8), rk_alloc(2 * 8),
        );
        unsafe {
            f64_at(a0, 4).copy_from_slice(&[4.0, 2.0, 2.0, 3.0]);
            f64_at(b0, 2).copy_from_slice(&[6.0, 7.0]);
        }
        rk_lu_solve_f64(a0, b0, a, b, x, 2, 1);
        let (ck, cell) = result();
        unsafe {
            let xs = f64_at(x, 2);
            assert!((xs[0] - 0.5).abs() <= 1e-12 && (xs[1] - 2.0).abs() <= 1e-12, "lu hand x = [0.5, 2] (got {xs:?})");
        }
        assert_eq!((ck, cell), (2.0, 0.0), "lu checksum rides x[m-1], cell pinned 0");

        // A pivot-forcing case: [[0,1],[1,0]] b = [3,4] -> x = [4,3].
        rk_reset();
        let (a0, b0, a, b, x) = (
            rk_alloc(4 * 8), rk_alloc(2 * 8), rk_alloc(4 * 8), rk_alloc(2 * 8), rk_alloc(2 * 8),
        );
        unsafe {
            f64_at(a0, 4).copy_from_slice(&[0.0, 1.0, 1.0, 0.0]);
            f64_at(b0, 2).copy_from_slice(&[3.0, 4.0]);
        }
        rk_lu_solve_f64(a0, b0, a, b, x, 2, 1);
        unsafe {
            let xs = f64_at(x, 2);
            assert!((xs[0] - 4.0).abs() <= 1e-12 && (xs[1] - 3.0).abs() <= 1e-12, "pivot swap x = [4, 3] (got {xs:?})");
        }
    }

    #[test]
    fn lu_residual_on_spd() {
        let _arena = ARENA_LOCK.lock().unwrap();
        // LCG SPD 64x64 and 128x128: ||Ax - b||_inf <= 1e-8 * ||b||_inf.
        for (m, seed_a, seed_b) in [(64usize, 909, 926), (128usize, 911, 928)] {
            let a = make_spd(m, seed_a);
            let mut b0 = vec![0.0f64; m];
            fill_lcg_f64(&mut b0, seed_b);
            let mut aw = vec![0.0f64; m * m];
            let mut bw = vec![0.0f64; m];
            let mut x = vec![0.0f64; m];
            let _ = lu_solve_f64(&a, &b0, &mut aw, &mut bw, &mut x, m, 1);
            let mut worst = 0.0f64;
            let mut bnorm = 0.0f64;
            for i in 0..m {
                let mut s = 0.0f64;
                for j in 0..m {
                    s += a[i * m + j] * x[j];
                }
                worst = worst.max((s - b0[i]).abs());
                bnorm = bnorm.max(b0[i].abs());
            }
            assert!(worst <= 1e-8 * bnorm, "m={m} residual {worst} <= 1e-8*||b|| {bnorm}");
        }
    }

    #[test]
    fn chol_hand_computed() {
        let _arena = ARENA_LOCK.lock().unwrap();
        rk_reset();
        // A = [[4,2],[2,10]], b = [6,16] -> L = [[2,0],[1,3]], x = [7/9, 13/9].
        let (a0, b0, l, y, x) = (
            rk_alloc(4 * 8), rk_alloc(2 * 8), rk_alloc(4 * 8), rk_alloc(2 * 8), rk_alloc(2 * 8),
        );
        unsafe {
            f64_at(a0, 4).copy_from_slice(&[4.0, 2.0, 2.0, 10.0]);
            f64_at(b0, 2).copy_from_slice(&[6.0, 16.0]);
        }
        rk_chol_solve_f64(a0, b0, l, y, x, 2, 1);
        let (ck, cell) = result();
        unsafe {
            let ls = f64_at(l, 4);
            assert!((ls[0] - 2.0).abs() <= 1e-12 && ls[1] == 0.0 && (ls[2] - 1.0).abs() <= 1e-12 && (ls[3] - 3.0).abs() <= 1e-12, "chol L = [[2,0],[1,3]] (got {ls:?})");
            let xs = f64_at(x, 2);
            assert!((xs[0] - 7.0 / 9.0).abs() <= 1e-12 && (xs[1] - 13.0 / 9.0).abs() <= 1e-12, "chol hand x = [7/9, 13/9] (got {xs:?})");
        }
        assert_eq!((ck, cell), (13.0 / 9.0, 0.0), "chol checksum rides x[m-1], cell pinned 0");
    }

    #[test]
    fn chol_residual_on_spd() {
        let _arena = ARENA_LOCK.lock().unwrap();
        // LCG SPD 128x128: ||L L^T - A||_inf <= 1e-10 * ||A||_inf and
        // ||Ax - b||_inf <= 1e-8 * ||b||_inf.
        let (m, seed_a, seed_b) = (128usize, 717, 734);
        let a = make_spd(m, seed_a);
        let mut b0 = vec![0.0f64; m];
        fill_lcg_f64(&mut b0, seed_b);
        let mut l = vec![0.0f64; m * m];
        let mut y = vec![0.0f64; m];
        let mut x = vec![0.0f64; m];
        let _ = chol_solve_f64(&a, &b0, &mut l, &mut y, &mut x, m, 1);
        let mut anorm = 0.0f64;
        for &v in a.iter() {
            anorm = anorm.max(v.abs());
        }
        // L·Lᵀ must reconstruct A at every cell, upper triangle included
        // (A is symmetric; the reconstruction walks the stored rows).
        let mut llt_worst = 0.0f64;
        for i in 0..m {
            for j in 0..m {
                let mut s = 0.0f64;
                for p in 0..=i.min(j) {
                    s += l[i * m + p] * l[j * m + p];
                }
                llt_worst = llt_worst.max((s - a[i * m + j]).abs());
            }
        }
        assert!(llt_worst <= 1e-10 * anorm, "L·Lᵀ - A residual {llt_worst} <= 1e-10*||A|| {anorm}");
        let mut worst = 0.0f64;
        let mut bnorm = 0.0f64;
        for i in 0..m {
            let mut s = 0.0f64;
            for j in 0..m {
                s += a[i * m + j] * x[j];
            }
            worst = worst.max((s - b0[i]).abs());
            bnorm = bnorm.max(b0[i].abs());
        }
        assert!(worst <= 1e-8 * bnorm, "chol solve residual {worst} <= 1e-8*||b|| {bnorm}");
    }

    #[test]
    fn qr_hand_computed() {
        let _arena = ARENA_LOCK.lock().unwrap();
        rk_reset();
        // A (3x2) = [[1,0],[0,1],[1,1]], b = [1,1,2] -> least-squares
        // x = [1,1] exactly (the normal equations are integer-solved).
        let (a0, b0, aw, bw, v, x) = (
            rk_alloc(6 * 8), rk_alloc(3 * 8), rk_alloc(6 * 8), rk_alloc(3 * 8), rk_alloc(3 * 8), rk_alloc(2 * 8),
        );
        unsafe {
            f64_at(a0, 6).copy_from_slice(&[1.0, 0.0, 0.0, 1.0, 1.0, 1.0]);
            f64_at(b0, 3).copy_from_slice(&[1.0, 1.0, 2.0]);
        }
        rk_qr_solve_f64(a0, b0, aw, bw, v, x, 3, 2, 1);
        let (ck, cell) = result();
        unsafe {
            let xs = f64_at(x, 2);
            assert!((xs[0] - 1.0).abs() <= 1e-12 && (xs[1] - 1.0).abs() <= 1e-12, "qr lsq x = [1,1] (got {xs:?})");
            let rs = f64_at(aw, 6);
            // R is upper-triangular: R[1][0] annihilated; since
            // AᵀA = RᵀR, |det R| = sqrt(det AᵀA) = sqrt(3) — the
            // diagonal product's magnitude up to the sign convention.
            assert_eq!(rs[2], 0.0, "R[1][0] annihilated");
            let diag = rs[0] * rs[3];
            assert!((diag.abs() - (3.0f64).sqrt()).abs() <= 1e-12, "|R diag product| = sqrt(3) (got {})", diag.abs());
        }
        assert_eq!((ck, cell), (1.0, 0.0), "qr checksum rides x[n-1], cell pinned 0");
    }

    #[test]
    fn qr_residual_on_spd_square() {
        let _arena = ARENA_LOCK.lock().unwrap();
        // Square SPD 64x64 through the QR least-squares path:
        // ||Ax - b||_inf <= 1e-8 * ||b||_inf (A is square invertible,
        // so the LS answer is the exact solve).
        let (m, seed_a, seed_b) = (64usize, 515, 532);
        let a = make_spd(m, seed_a);
        let mut b0 = vec![0.0f64; m];
        fill_lcg_f64(&mut b0, seed_b);
        let mut aw = vec![0.0f64; m * m];
        let mut bw = vec![0.0f64; m];
        let mut v = vec![0.0f64; m];
        let mut x = vec![0.0f64; m];
        let _ = qr_solve_f64(&a, &b0, &mut aw, &mut bw, &mut v, &mut x, m, m, 1);
        let mut worst = 0.0f64;
        let mut bnorm = 0.0f64;
        for i in 0..m {
            let mut s = 0.0f64;
            for j in 0..m {
                s += a[i * m + j] * x[j];
            }
            worst = worst.max((s - b0[i]).abs());
            bnorm = bnorm.max(b0[i].abs());
        }
        assert!(worst <= 1e-8 * bnorm, "qr residual {worst} <= 1e-8*||b|| {bnorm}");
    }

    // ---- the arena + result block ----

    #[test]
    fn arena_alloc_aligns_and_exhausts() {
        let _arena = ARENA_LOCK.lock().unwrap();
        rk_reset();
        let first = rk_alloc(1);
        assert_eq!(first % 16, 0, "16-byte aligned");
        let second = rk_alloc(1);
        assert!(second >= first + 16, "the next block sits past alignment");
        rk_reset();
        // Exhaust: -1 on overrun, and the arena recovers after reset.
        let big = rk_alloc(i32::MAX - 1);
        assert_eq!(big, -1, "overrun answers -1");
        assert!(rk_alloc(8) >= 0, "reset recovers");
    }
}

