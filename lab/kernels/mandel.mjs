/**
 * Mandelbrot escape counts, f64 — the JavaScript reference implementation.
 *
 * Same algorithm and op order as `mandel.rho` and the Rust crate: the
 * statement sequence inside the iteration loop must not be reordered, or the
 * escape counts (and therefore the checksum) diverge on boundary pixels.
 *
 * Checksum: the integer sum of every pixel's escape iteration count. Exact,
 * so all three implementations must agree bit for bit.
 */

export function checksum(width, height, maxIter) {
  let sum = 0;
  const dx = 3.0 / width;
  const dy = 2.25 / height;
  for (let py = 0; py < height; py++) {
    const cy = -1.125 + py * dy;
    for (let px = 0; px < width; px++) {
      const cx = -2.0 + px * dx;
      let x = 0.0;
      let y = 0.0;
      let x2 = 0.0;
      let y2 = 0.0;
      let iter = 0;
      while (iter < maxIter && x2 + y2 <= 4.0) {
        y = 2.0 * x * y + cy;
        x = x2 - y2 + cx;
        x2 = x * x;
        y2 = y * y;
        iter += 1;
      }
      sum += iter;
    }
  }
  return sum;
}
