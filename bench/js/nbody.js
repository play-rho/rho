// G1's twin: the same n-body, hand-written V8 JS (Math.sqrt —
// the idiomatic core)
function advance(xs, vs, dt) {
  const n = 5;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const dx = xs[i * 3] - xs[j * 3];
      const dy = xs[i * 3 + 1] - xs[j * 3 + 1];
      const dz = xs[i * 3 + 2] - xs[j * 3 + 2];
      const d2 = dx * dx + dy * dy + dz * dz + 0.01;
      const mag = dt / (d2 * Math.sqrt(d2));
      vs[i * 3] -= dx * mag;
      vs[i * 3 + 1] -= dy * mag;
      vs[i * 3 + 2] -= dz * mag;
      vs[j * 3] += dx * mag;
      vs[j * 3 + 1] += dy * mag;
      vs[j * 3 + 2] += dz * mag;
    }
  }
  for (let k = 0; k < n * 3; k++) xs[k] += dt * vs[k];
}
const xs = new Float64Array(15);
xs[3] = 4.84143144246472090e+0; xs[4] = -1.16032004402742839e+0; xs[5] = -1.03622044471123109e-1;
xs[6] = 8.34336671824457987e+0; xs[7] = 4.12479856412430479e+0; xs[8] = -4.03523417114321381e-1;
xs[9] = 1.28943695621391310e+1; xs[10] = -1.51111514016986312e+1; xs[11] = -2.23307578892655734e-1;
xs[12] = 1.53796971148509165e+1; xs[13] = -2.59193146099879641e+1; xs[14] = 1.79258772950371181e-1;
const vs = new Float64Array(15);
let s = 0.0;
for (let it = 0; it < 500000; it++) {
  advance(xs, vs, 0.01);
  s += xs[3];
}
console.log(s.toFixed(6));
