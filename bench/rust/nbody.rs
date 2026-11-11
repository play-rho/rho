// G1's twin: the same n-body, rustc-direct wasm32-wasip1 (the
// idiomatic core: native f64::sqrt)
fn advance(xs: &mut [f64], vs: &mut [f64], dt: f64) {
    let n = 5usize;
    for i in 0..n {
        for j in (i + 1)..n {
            let dx = xs[i * 3] - xs[j * 3];
            let dy = xs[i * 3 + 1] - xs[j * 3 + 1];
            let dz = xs[i * 3 + 2] - xs[j * 3 + 2];
            let d2 = dx * dx + dy * dy + dz * dz + 0.01;
            let mag = dt / (d2 * d2.sqrt());
            vs[i * 3] -= dx * mag;
            vs[i * 3 + 1] -= dy * mag;
            vs[i * 3 + 2] -= dz * mag;
            vs[j * 3] += dx * mag;
            vs[j * 3 + 1] += dy * mag;
            vs[j * 3 + 2] += dz * mag;
        }
    }
    for k in 0..n * 3 {
        xs[k] += dt * vs[k];
    }
}
fn main() {
    let mut xs: [f64; 15] = [0.0; 15];
    xs[3] = 4.84143144246472090e+00; xs[4] = -1.16032004402742839e+00; xs[5] = -1.03622044471123109e-01;
    xs[6] = 8.34336671824457987e+00; xs[7] = 4.12479856412430479e+00; xs[8] = -4.03523417114321381e-01;
    xs[9] = 1.28943695621391310e+01; xs[10] = -1.51111514016986312e+01; xs[11] = -2.23307578892655734e-01;
    xs[12] = 1.53796971148509165e+01; xs[13] = -2.59193146099879641e+01; xs[14] = 1.79258772950371181e-01;
    let mut vs: [f64; 15] = [0.0; 15];
    let mut s = 0.0f64;
    for _ in 0..500000 {
        advance(&mut xs, &mut vs, 0.01);
        s += xs[3];
    }
    println!("{:.6}", s);
}
