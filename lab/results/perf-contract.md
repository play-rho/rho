# perf-contract — the per-operation contract

Generated from `lab/results/perf-census.json` by `lab/perf-system/contract.mjs` — never hand-edited; the drift guard fails when this file and the record disagree.

The group's rule (the numeric surface record, section 18): **floors 1 and 2 are the promise floors and hold the cut**; the others are worked to and reported. Compute-heavy rows carry the Rust-wasm band (floor 3) whose reference is a later wave — those rows read `reference pending`.

| family | row | dtype | class | bulk n | parity off/js (V8) | gain off/on (V8) | gain (wasmtime) | small-array | other floors | verdict |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| kernels-vector-f64 | add | f64 | elementwise | 4096 | 0.551x pass | 4.43x pass (gain) | 5.07x | miss (39.23x > 3x) | small: miss (39.23x > 3x) | promise rows met |
| kernels-vector-f64 | mul | f64 | elementwise | 4096 | 0.099x pass | 4.38x pass (gain) | 5.09x | miss (45.50x > 3x) | small: miss (45.50x > 3x) | promise rows met |
| kernels-vector-f64 | div | f64 | elementwise | 4096 | 0.096x pass | 4.15x pass (gain) | 5.09x | miss (45.77x > 3x) | small: miss (45.77x > 3x) | promise rows met |
| kernels-vector-f64 | scale | f64 | elementwise | 4096 | 0.651x pass | 2.09x pass (copy floor, 0.39x per byte) | 5.16x | miss (38.19x > 3x) | small: miss (38.19x > 3x) | promise rows met |
| kernels-vector-f64 | addScalar | f64 | elementwise | 4096 | 0.031x pass | 2.47x pass (copy floor, 0.39x per byte) | 3.48x | miss (53.47x > 3x) | small: miss (53.47x > 3x) | promise rows met |
| kernels-vector-f64 | axpy | f64 | elementwise | 4096 | 0.481x pass | 1.70x pass (copy floor, 0.42x per byte) | 1.96x | miss (33.65x > 3x) | small: miss (33.65x > 3x) | promise rows met |
| kernels-vector-f64 | copy | f64 | elementwise | 4096 | 3.877x miss | 2.04x pass (copy floor, 0.38x per byte) | 3.84x | miss (48.53x > 3x) | small: miss (48.53x > 3x) | see columns |
| kernels-vector-f64 | fill | f64 | elementwise | 4096 | 0.774x pass | 1.84x pass (copy floor, 0.36x per byte) | 1.96x | miss (5.93x > 3x) | small: miss (5.93x > 3x) | promise rows met |
| kernels-vector-f64 | sqrt | f64 | elementwise | 4096 | 3980.459x miss | 5.17x pass (gain) | 1.08x | miss (6907.97x > 3x) | small: miss (6907.97x > 3x) | see columns |
| kernels-vector-f64 | exp | f64 | elementwise | 4096 | 0.476x pass | 0.88x miss (gain 0.88x) | 1.05x | miss (89.35x > 3x) | small: miss (89.35x > 3x) | see columns |
| kernels-vector-f64 | min | f64 | reduction | 4096 | 0.530x pass | 2.25x miss (gain 2.25x) | 2.00x | miss (5.72x > 3x) | small: miss (5.72x > 3x) | see columns |
| kernels-vector-f64 | sum | f64 | reduction | 4096 | 0.835x pass | n/a | n/a | miss (8.83x > 3x) | small: miss (8.83x > 3x) | promise rows met |
| kernels-vector-f64 | dot | f64 | reduction | 4096 | 20.106x miss | n/a | n/a | miss (37.25x > 3x) | small: miss (37.25x > 3x) | see columns |
| kernels-vector-f64 | map-neg | f64 | elementwise | 4096 | 0.050x pass | n/a | n/a | miss (104.20x > 3x) | small: miss (104.20x > 3x) | promise rows met |
| kernels-vectorf32 | add | f32 | elementwise | 4096 | 0.044x pass | 8.38x pass (gain) | 8.15x | miss (40.40x > 3x) | small: miss (40.40x > 3x) | promise rows met |
| kernels-vectorf32 | mul | f32 | elementwise | 4096 | 0.034x pass | 8.06x pass (gain) | 8.37x | miss (46.73x > 3x) | small: miss (46.73x > 3x) | promise rows met |
| kernels-vectorf32 | div | f32 | elementwise | 4096 | 0.036x pass | 8.03x pass (gain) | 8.21x | miss (47.97x > 3x) | small: miss (47.97x > 3x) | promise rows met |
| kernels-vectorf32 | scale | f32 | elementwise | 4096 | 0.537x pass | 3.86x pass (gain) | 8.29x | miss (38.51x > 3x) | small: miss (38.51x > 3x) | promise rows met |
| kernels-vectorf32 | axpy | f32 | elementwise | 4096 | 0.448x pass | 3.19x pass (gain) | 3.20x | miss (34.62x > 3x) | small: miss (34.62x > 3x) | promise rows met |
| kernels-vectorf32 | copy | f32 | elementwise | 4096 | 8.675x miss | 4.73x pass (gain) | 7.74x | miss (37.37x > 3x) | small: miss (37.37x > 3x) | see columns |
| kernels-vectorf32 | sqrt | f32 | elementwise | 4096 | 146.154x miss | 0.29x miss (copy floor, 175.90x per byte) | 1.07x | miss (6831.46x > 3x) | small: miss (6831.46x > 3x) | see columns |
| kernels-vectorf32 | exp | f32 | elementwise | 4096 | 0.720x pass | 0.46x miss (gain 0.46x) | 1.21x | miss (94.07x > 3x) | small: miss (94.07x > 3x) | see columns |
| kernels-vectorf32 | sum | f32 | reduction | 4096 | 0.242x pass | n/a | n/a | miss (3.31x > 3x) | small: miss (3.31x > 3x) | promise rows met |
| kernels-vectorf32 | dot | f32 | reduction | 4096 | 0.297x pass | n/a | n/a | miss (47.75x > 3x) | small: miss (47.75x > 3x) | promise rows met |
| kernels-intvector | add | i32 | elementwise | 4096 | 1.208x miss | 8.77x pass (gain) | 3.06x | miss (34.40x > 3x) | small: miss (34.40x > 3x) | see columns |
| kernels-intvector | mul | i32 | elementwise | 4096 | 1.203x miss | 8.73x pass (gain) | 4.91x | miss (40.30x > 3x) | small: miss (40.30x > 3x) | see columns |
| kernels-intvector | copy | i32 | elementwise | 4096 | 8.590x miss | 4.01x pass (gain) | 5.43x | miss (31.89x > 3x) | small: miss (31.89x > 3x) | see columns |
| kernels-intvector | addScalar | i32 | elementwise | 4096 | 0.973x pass | 6.34x pass (gain) | 5.02x | miss (31.55x > 3x) | small: miss (31.55x > 3x) | promise rows met |
| kernels-intvector | divScalar | i32 | elementwise | 4096 | 0.747x pass | n/a | n/a | miss (32.79x > 3x) | small: miss (32.79x > 3x) | promise rows met |
| kernels-intvector | min | i32 | reduction | 4096 | 0.644x pass | 2.55x pass (gain) | 4.30x | miss (6.29x > 3x) | small: miss (6.29x > 3x) | promise rows met |
| kernels-intvector | countEq | i32 | reduction | 4096 | 0.501x pass | 2.65x pass (gain) | 7.35x | miss (6.06x > 3x) | small: miss (6.06x > 3x) | promise rows met |
| kernels-intvector | sum | i32 | reduction | 4096 | 0.749x pass | n/a | n/a | miss (3.38x > 3x) | small: miss (3.38x > 3x) | promise rows met |
| kernels-reduce-f64 | sum | f64 | reduction | 4096 | 0.655x pass | 1.00x miss (gain 1.00x) | 1.00x | miss (57.56x > 3x) | small: miss (57.56x > 3x) | see columns |
| kernels-reduce-f64 | sumSequential | f64 | reduction | 4096 | 0.985x pass | n/a | n/a | miss (54.49x > 3x) | small: miss (54.49x > 3x) | promise rows met |
| kernels-reduce-f64 | product | f64 | reduction | 4096 | 0.501x pass | 1.00x miss (gain 1.00x) | 1.00x | miss (54.64x > 3x) | small: miss (54.64x > 3x) | see columns |
| kernels-reduce-f64 | mean | f64 | reduction | 4096 | 0.728x pass | 1.00x miss (gain 1.00x) | 1.16x | miss (55.10x > 3x) | small: miss (55.10x > 3x) | see columns |
| kernels-reduce-f64 | norm2 | f64 | reduction | 4096 | 1.239x miss | 1.00x miss (gain 1.00x) | 1.00x | miss (880.89x > 3x) | small: miss (880.89x > 3x) | see columns |
| kernels-reduce-f64 | argmin | f64 | reduction | 4096 | 1.516x miss | 1.00x miss (gain 1.00x) | 0.77x | miss (54.48x > 3x) | small: miss (54.48x > 3x) | see columns |
| kernels-reduce-f64 | count | f64 | reduction | 4096 | 0.746x pass | 1.06x miss (gain 1.06x) | 1.00x | miss (52.29x > 3x) | small: miss (52.29x > 3x) | see columns |
| kernels-reduce-f64 | dot | f64 | reduction | 4096 | 1.585x miss | 1.00x miss (gain 1.00x) | 1.00x | miss (57.71x > 3x) | small: miss (57.71x > 3x) | see columns |
| kernels-mask-f64 | eq | f64 | mask | 4096 | 1.149x miss | 1.00x miss (copy floor, 2.43x per byte) | 1.00x | miss (51.58x > 3x) | small: miss (51.58x > 3x) | see columns |
| kernels-mask-f64 | lt | f64 | mask | 4096 | 1.563x miss | 0.95x miss (copy floor, 3.87x per byte) | 1.01x | miss (53.22x > 3x) | small: miss (53.22x > 3x) | see columns |
| kernels-mask-f64 | select | f64 | mask | 4096 | 0.911x pass | n/a | n/a | miss (54.29x > 3x) | small: miss (54.29x > 3x) | promise rows met |
| kernels-mask-f64 | countMask | f64 | mask | 4096 | 0.781x pass | 1.01x miss (gain 1.01x) | 1.01x | pass (1.82x <= 3x) | small: pass (1.82x <= 3x) | see columns |
| kernels-broadcast-f64 | add | f64 | broadcast | 16384 | 1.642x miss | 0.87x miss (copy floor, 7.01x per byte at the copy's nearest measured size n=4096) | 0.92x | miss (283.35x > 3x) | small: miss (283.35x > 3x) | see columns |
| kernels-broadcast-f64 | mul | f64 | broadcast | 16384 | 0.167x pass | 1.00x miss (copy floor, 6.10x per byte at the copy's nearest measured size n=4096) | 0.93x | miss (284.50x > 3x) | small: miss (284.50x > 3x) | see columns |
| kernels-bytes | fill | byte | bytes | 4096 | 0.373x pass | 0.98x pass (copy floor, 0.06x per byte) | 1.02x | miss (23.51x > 3x) | small: miss (23.51x > 3x) | promise rows met |
| kernels-bytes | copy | byte | bytes | 4096 | 37.667x miss | 15.84x pass (gain) | 19.49x | miss (25.99x > 3x) | small: miss (25.99x > 3x) | see columns |
| kernels-bytes | add | byte | bytes | 4096 | 1.720x miss | 32.19x pass (gain) | 26.94x | miss (38.30x > 3x) | small: miss (38.30x > 3x) | see columns |
| kernels-bytes | pack | byte | bytes | 4096 | 3.846x miss | 94.76x pass (gain) | 67.29x | miss (57.38x > 3x) | small: miss (57.38x > 3x) | see columns |
| kernels-smallint-byte | addWrap | byte | smallint | 4096 | 1.601x miss | 1.00x miss (copy floor, 2.89x per byte) | 1.00x | miss (102.95x > 3x) | small: miss (102.95x > 3x) | see columns |
| kernels-smallint-byte | satAdd | byte | smallint | 4096 | 1.861x miss | 0.99x miss (copy floor, 4.30x per byte) | 0.97x | miss (105.50x > 3x) | small: miss (105.50x > 3x) | see columns |
| kernels-smallint-byte | widen | byte | smallint | 4096 | 1.069x pass | 1.00x pass (copy floor, 1.30x per byte) | 1.00x | miss (43.38x > 3x) | small: miss (43.38x > 3x) | promise rows met |
| kernels-smallint-byte | q15Mul | byte | smallint | 4096 | 1.385x miss | 1.00x miss (copy floor, 1.90x per byte) | 1.00x | miss (28.38x > 3x) | small: miss (28.38x > 3x) | see columns |
| kernels-convert | f16ToF32 | f16/bf16/f8 | conversion | 4096 | 0.155x pass | 1.54x miss (copy floor, 1.95x per byte) | 1.70x | miss (32.19x > 3x) | small: miss (32.19x > 3x); conv: off 15.50x (<= 2x), on 10.04x (<= 1.5x) | see columns |
| kernels-convert | f32ToF16 | f16/bf16/f8 | conversion | 4096 | 0.198x pass | 1.71x miss (copy floor, 2.56x per byte) | 1.67x | miss (37.86x > 3x) | small: miss (37.86x > 3x); conv: off 22.50x (<= 2x), on 13.17x (<= 1.5x) | see columns |
| kernels-convert | bf16ToF32 | f16/bf16/f8 | conversion | 4096 | 0.190x pass | 1.82x miss (copy floor, 1.55x per byte) | 1.96x | miss (33.86x > 3x) | small: miss (33.86x > 3x); conv: off 14.57x (<= 2x), on 7.99x (<= 1.5x) | see columns |
| kernels-convert | f32ToBf16 | f16/bf16/f8 | conversion | 4096 | 0.129x pass | 1.50x miss (copy floor, 1.61x per byte) | 1.92x | miss (33.58x > 3x) | small: miss (33.58x > 3x); conv: off 12.44x (<= 2x), on 8.28x (<= 1.5x) | see columns |
| kernels-convert | f8e4m3ToF32 | f16/bf16/f8 | conversion | 4096 | 0.240x pass | 2.25x miss (copy floor, 1.75x per byte) | 3.81x | miss (36.66x > 3x) | small: miss (36.66x > 3x); conv: off 20.31x (<= 2x), on 9.03x (<= 1.5x) | see columns |
| kernels-cmath-c128 | mulC128 | complex128 | complex | 4096 | 0.691x pass | 0.57x miss (gain 0.57x) | 0.49x | miss (48.59x > 3x) | small: miss (48.59x > 3x) | see columns |
| kernels-cmath-c128 | macC128 | complex128 | complex | 4096 | 1.064x pass | 0.63x miss (gain 0.63x) | 0.53x | miss (63.62x > 3x) | small: miss (63.62x > 3x) | see columns |
| kernels-cmath-c128 | magnitudeC128 | complex128 | complex | 4096 | 2161.391x miss | 45.69x pass (gain) | 80.28x | miss (12355.19x > 3x) | small: miss (12355.19x > 3x) | see columns |
| kernels-conv-f32 | fir-32x4096 | f32 | convolution | 4096 | 1.183x miss | 0.51x miss (gain 0.51x) | 1.00x | miss (281807.72x > 2x) | small: miss (281807.72x > 2x) | reference pending (Rust band) |
| kernels-conv-f32 | conv2dValid-64x64x3x3 | f32 | convolution | 4096 | 1.492x miss | 1.03x miss (gain 1.03x) | 1.03x | miss (93939.46x > 2x) | small: miss (93939.46x > 2x) | reference pending (Rust band) |
| kernels-conv-f32 | conv2dValid-128x128x3x3 | f32 | convolution | 16384 | 1.518x miss | 1.04x miss (gain 1.04x) | 1.03x | miss (389289.56x > 2x) | small: miss (389289.56x > 2x) | reference pending (Rust band) |
| kernels-conv-f32 | conv2dSame-64x64x5x5 | f32 | convolution | 4096 | 0.758x pass | 1.00x miss (gain 1.00x) | 1.10x | miss (263954.87x > 2x) | small: miss (263954.87x > 2x) | reference pending (Rust band) |
| kernels-gemm | matmul-f64-64 | f64/f32 | matmul | 4096 | 1.409x miss | 8.52x pass (gain) | 9.83x | miss (377741.63x > 2x) | small: miss (377741.63x > 2x) | reference pending (Rust band) |
| kernels-gemm | matmul-f64-128 | f64/f32 | matmul | 16384 | 1.358x miss | 8.19x pass (gain) | 9.72x | miss (2884924.05x > 2x) | small: miss (2884924.05x > 2x) | reference pending (Rust band) |
| kernels-gemm | matmul-f64-ns | f64/f32 | matmul | 6240 | 1.535x miss | 6.83x pass (gain) | 7.21x | miss (157743.98x > 2x) | small: miss (157743.98x > 2x) | reference pending (Rust band) |
| kernels-gemm | matmulF32-64 | f64/f32 | matmul | 4096 | 0.637x pass | 16.88x pass (gain) | 18.31x | miss (379569.30x > 2x) | small: miss (379569.30x > 2x) | reference pending (Rust band) |
| kernels-gemm | matmulF32-128 | f64/f32 | matmul | 16384 | 0.526x pass | 16.40x pass (gain) | 17.05x | miss (2878855.55x > 2x) | small: miss (2878855.55x > 2x) | reference pending (Rust band) |
| kernels-gemm | matmulF32-rem | f64/f32 | matmul | 4095 | 0.757x pass | 3.63x pass (gain) | 3.48x | miss (50039.03x > 2x) | small: miss (50039.03x > 2x) | reference pending (Rust band) |
| kernels-gemm | plain-loop-f64-64 | f64/f32 | matmul | 4096 | 0.426x pass | n/a | n/a | miss (113656.79x > 2x) | small: miss (113656.79x > 2x) | reference pending (Rust band) |
| kernels-mixed | gemmF16-64 | f16/bf16 | mixed-gemm | 4096 | 0.289x pass | 1.60x miss (gain 1.60x) | 1.63x | miss (932799.11x > 3x) | small: miss (932799.11x > 3x); mixed: miss (26.001x > 0.75x of the same-shape f32 kernel) | reference pending (Rust band) |
| kernels-mixed | gemmBf16-64 | f16/bf16 | mixed-gemm | 4096 | 0.052x pass | 0.52x miss (gain 0.52x) | 0.70x | miss (228603.56x > 3x) | small: miss (228603.56x > 3x); mixed: miss (19.427x > 0.75x of the same-shape f32 kernel) | reference pending (Rust band) |
| kernels-quant | quantI8 | f32/i8 | quant | 4096 | 0.266x pass | 1.00x miss (gain 1.00x) | 1.00x | miss (2121.17x > 3x) | small: miss (2121.17x > 3x) | see columns |
| kernels-quant | dequantI8 | f32/i8 | quant | 4096 | 1.224x miss | 1.00x miss (gain 1.00x) | 0.99x | miss (1418.57x > 3x) | small: miss (1418.57x > 3x) | see columns |
| ndarray-dense-f64 | add | f64 | elementwise | 4096 | 1.065x pass | 2.15x pass (copy floor, 1.26x per byte) | 2.15x | miss (162.47x > 3x) | small: miss (162.47x > 3x) | promise rows met |
| ndarray-dense-f64 | mul | f64 | elementwise | 4096 | 0.148x pass | 2.03x pass (copy floor, 1.31x per byte) | 2.15x | miss (167.90x > 3x) | small: miss (167.90x > 3x) | promise rows met |
| ndarray-dense-f64 | addScalar | f64 | elementwise | 4096 | 0.849x pass | 1.26x pass (copy floor, 1.19x per byte) | 1.23x | miss (124.13x > 3x) | small: miss (124.13x > 3x) | promise rows met |
| ndarray-dense-f64 | addInto | f64 | elementwise | 4096 | 1.191x miss | 4.39x pass (gain) | 3.99x | miss (80.90x > 3x) | small: miss (80.90x > 3x) | see columns |
| ndarray-dense-f64 | mulAddInto | f64 | elementwise | 4096 | 2.133x miss | 1.06x miss (copy floor, 3.60x per byte) | 1.02x | miss (61.70x > 3x) | small: miss (61.70x > 3x) | see columns |
| ndarray-dense-f64 | scaleInPlace | f64 | elementwise | 4096 | 0.864x pass | 1.76x pass (copy floor, 0.36x per byte) | 1.68x | miss (33.91x > 3x) | small: miss (33.91x > 3x) | promise rows met |
| ndarray-dense-f64 | sum | f64 | reduction | 4096 | 0.823x pass | 0.99x miss (gain 0.99x) | 1.00x | miss (5.98x > 3x) | small: miss (5.98x > 3x) | see columns |
| ndarray-dense-f64 | dot | f64 | reduction | 4096 | 0.955x pass | 1.00x miss (gain 1.00x) | 1.00x | miss (60.74x > 3x) | small: miss (60.74x > 3x) | see columns |
| ndarray-dense-f64 | min | f64 | reduction | 4096 | 0.538x pass | 2.05x miss (gain 2.05x) | 1.99x | miss (8.28x > 3x) | small: miss (8.28x > 3x) | see columns |
| ndarray-dense-f64 | transpose-64 | f64 | structural | 4096 | 4.790x miss | n/a | n/a | miss (20185.35x > 3x) | small: miss (20185.35x > 3x) | see columns |
| ndarray-dense-f64 | matmul-64 | f64 | matmul | 4096 | 0.618x pass | 8.16x pass (gain) | 9.23x | miss (374913.24x > 2x) | small: miss (374913.24x > 2x) | reference pending (Rust band) |
| ndarray-dense-f64 | matmul-128 | f64 | matmul | 16384 | 0.582x pass | 8.03x pass (gain) | 9.34x | miss (2879494.34x > 2x) | small: miss (2879494.34x > 2x) | reference pending (Rust band) |
| ndarray-dense-f64 | addBroadcast-1000x3 | f64 | broadcast | 3000 | 7.593x miss | 1.01x miss (copy floor, 22.66x per byte at the copy's nearest measured size n=2050) | 0.99x | miss (35373.13x > 3x) | small: miss (35373.13x > 3x) | see columns |
| ndarray-densef32-f32 | add | f32 | elementwise | 4096 | 1.490x miss | 2.61x pass (gain) | 2.37x | miss (168.34x > 3x) | small: miss (168.34x > 3x) | see columns |
| ndarray-densef32-f32 | addInto | f32 | elementwise | 4096 | 1.218x miss | 7.69x pass (gain) | 5.82x | miss (76.98x > 3x) | small: miss (76.98x > 3x) | see columns |
| ndarray-densef32-f32 | sum | f32 | reduction | 4096 | 0.244x pass | 1.00x miss (gain 1.00x) | 0.98x | miss (5.21x > 3x) | small: miss (5.21x > 3x) | see columns |
| ndarray-densef32-f32 | matmul-64 | f32 | matmul | 4096 | 0.264x pass | 15.08x pass (gain) | 16.27x | miss (376410.82x > 2x) | small: miss (376410.82x > 2x) | reference pending (Rust band) |
| ndarray-densef32-f32 | matmul-128 | f32 | matmul | 16384 | 0.419x pass | 15.64x pass (gain) | 17.30x | miss (2881077.90x > 2x) | small: miss (2881077.90x > 2x) | reference pending (Rust band) |
| ndarray-fft | transformC128-64 | complex128 | fft | 64 | 4.657x miss | 1.02x miss (gain 1.02x) | 1.00x | miss (3180.15x > 2x) | small: miss (3180.15x > 2x) | reference pending (Rust band) |
| ndarray-fft | transformC128-1024 | complex128 | fft | 1024 | 4.688x miss | 1.03x miss (gain 1.03x) | 1.00x | miss (71006.39x > 2x) | small: miss (71006.39x > 2x) | reference pending (Rust band) |
| ndarray-fft | transformC128-4096 | complex128 | fft | 4096 | 4.597x miss | 0.98x miss (gain 0.98x) | 1.00x | miss (323935.97x > 2x) | small: miss (323935.97x > 2x) | reference pending (Rust band) |
| ndarray-fft | transformC128-16384 | complex128 | fft | 16384 | 4.006x miss | 0.95x miss (gain 0.95x) | 1.00x | miss (1458209.60x > 2x) | small: miss (1458209.60x > 2x) | reference pending (Rust band) |
| ndarray-linalg-f64 | lu-solve-64 | f64 | linalg | 16384 | 1.718x miss | 1.42x miss (gain 1.42x) | 1.32x | miss (146678.73x > 2x) | small: miss (146678.73x > 2x) | reference pending (Rust band) |
| ndarray-linalg-f64 | lu-solve-128 | f64 | linalg | 16384 | 1.745x miss | 1.43x miss (gain 1.43x) | 1.37x | miss (146080.73x > 2x) | small: miss (146080.73x > 2x) | reference pending (Rust band) |
| ndarray-linalg-f64 | cholesky-solve-64 | f64 | linalg | 16384 | 1.939x miss | 1.57x miss (gain 1.57x) | 1.83x | miss (82345.42x > 2x) | small: miss (82345.42x > 2x) | reference pending (Rust band) |
| ndarray-linalg-f64 | cholesky-solve-128 | f64 | linalg | 16384 | 1.908x miss | 1.59x miss (gain 1.59x) | 1.81x | miss (78014.08x > 2x) | small: miss (78014.08x > 2x) | reference pending (Rust band) |
| ndarray-sort-f64 | sort-64 | f64 | sort | 64 | 2.912x miss | n/a | n/a | miss (2410.56x > 3x) | small: miss (2410.56x > 3x) | see columns |
| ndarray-sort-f64 | sort-1000 | f64 | sort | 1000 | 15.243x miss | n/a | n/a | miss (291363.91x > 3x) | small: miss (291363.91x > 3x) | see columns |
| ndarray-sort-f64 | sort-4096 | f64 | sort | 4096 | 36.263x miss | n/a | n/a | miss (4613211.46x > 3x) | small: miss (4613211.46x > 3x) | see columns |

## Findings

- promise-parity miss without a filed gap: kernels-vector-f64/sqrt at n=4096 reads 3980.459x
- acceleration promise miss: kernels-vector-f64/exp at n=4096 — miss (gain 0.88x); wasmtime 1.05x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-vector-f64/min at n=4096 — miss (gain 2.25x); wasmtime 2.00x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- promise-parity miss without a filed gap: kernels-vector-f64/dot at n=4096 reads 20.106x
- promise-parity miss without a filed gap: kernels-vectorf32/sqrt at n=4096 reads 146.154x
- acceleration promise miss: kernels-vectorf32/sqrt at n=4096 — miss (copy floor, 175.90x per byte); wasmtime 1.07x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-vectorf32/exp at n=4096 — miss (gain 0.46x); wasmtime 1.21x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-reduce-f64/sum at n=4096 — miss (gain 1.00x); wasmtime 1.00x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-reduce-f64/product at n=4096 — miss (gain 1.00x); wasmtime 1.00x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-reduce-f64/mean at n=4096 — miss (gain 1.00x); wasmtime 1.16x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-reduce-f64/norm2 at n=4096 — miss (gain 1.00x); wasmtime 1.00x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-reduce-f64/argmin at n=4096 — miss (gain 1.00x); wasmtime 0.77x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-reduce-f64/count at n=4096 — miss (gain 1.06x); wasmtime 1.00x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-reduce-f64/dot at n=4096 — miss (gain 1.00x); wasmtime 1.00x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-mask-f64/eq at n=4096 — miss (copy floor, 2.43x per byte); wasmtime 1.00x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-mask-f64/lt at n=4096 — miss (copy floor, 3.87x per byte); wasmtime 1.01x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-mask-f64/countMask at n=4096 — miss (gain 1.01x); wasmtime 1.01x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-broadcast-f64/add at n=16384 — miss (copy floor, 7.01x per byte at the copy's nearest measured size n=4096); wasmtime 0.92x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-broadcast-f64/mul at n=16384 — miss (copy floor, 6.10x per byte at the copy's nearest measured size n=4096); wasmtime 0.93x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- promise-parity miss without a filed gap: kernels-bytes/pack at n=4096 reads 3.846x
- acceleration promise miss: kernels-smallint-byte/addWrap at n=4096 — miss (copy floor, 2.89x per byte); wasmtime 1.00x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-smallint-byte/satAdd at n=4096 — miss (copy floor, 4.30x per byte); wasmtime 0.97x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-smallint-byte/q15Mul at n=4096 — miss (copy floor, 1.90x per byte); wasmtime 1.00x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-convert/f16ToF32 at n=4096 — miss (copy floor, 1.95x per byte); wasmtime 1.70x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-convert/f32ToF16 at n=4096 — miss (copy floor, 2.56x per byte); wasmtime 1.67x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-convert/bf16ToF32 at n=4096 — miss (copy floor, 1.55x per byte); wasmtime 1.96x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-convert/f32ToBf16 at n=4096 — miss (copy floor, 1.61x per byte); wasmtime 1.92x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-convert/f8e4m3ToF32 at n=4096 — miss (copy floor, 1.75x per byte); wasmtime 3.81x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-cmath-c128/mulC128 at n=4096 — miss (gain 0.57x); wasmtime 0.49x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-cmath-c128/macC128 at n=4096 — miss (gain 0.63x); wasmtime 0.53x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- promise-parity miss without a filed gap: kernels-cmath-c128/magnitudeC128 at n=4096 reads 2161.391x
- promise-parity miss without a filed gap: kernels-conv-f32/fir-32x4096 at n=4096 reads 1.183x
- acceleration promise miss: kernels-conv-f32/fir-32x4096 at n=4096 — miss (gain 0.51x); wasmtime 1.00x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- promise-parity miss without a filed gap: kernels-conv-f32/conv2dValid-64x64x3x3 at n=4096 reads 1.492x
- acceleration promise miss: kernels-conv-f32/conv2dValid-64x64x3x3 at n=4096 — miss (gain 1.03x); wasmtime 1.03x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- promise-parity miss without a filed gap: kernels-conv-f32/conv2dValid-128x128x3x3 at n=16384 reads 1.518x
- acceleration promise miss: kernels-conv-f32/conv2dValid-128x128x3x3 at n=16384 — miss (gain 1.04x); wasmtime 1.03x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-conv-f32/conv2dSame-64x64x5x5 at n=4096 — miss (gain 1.00x); wasmtime 1.10x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- promise-parity miss without a filed gap: kernels-gemm/matmul-f64-64 at n=4096 reads 1.409x
- promise-parity miss without a filed gap: kernels-gemm/matmul-f64-128 at n=16384 reads 1.358x
- promise-parity miss without a filed gap: kernels-gemm/matmul-f64-ns at n=6240 reads 1.535x
- acceleration promise miss: kernels-mixed/gemmF16-64 at n=4096 — miss (gain 1.60x); wasmtime 1.63x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-mixed/gemmBf16-64 at n=4096 — miss (gain 0.52x); wasmtime 0.70x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-quant/quantI8 at n=4096 — miss (gain 1.00x); wasmtime 1.00x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: kernels-quant/dequantI8 at n=4096 — miss (gain 1.00x); wasmtime 0.99x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: ndarray-dense-f64/mulAddInto at n=4096 — miss (copy floor, 3.60x per byte); wasmtime 1.02x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: ndarray-dense-f64/sum at n=4096 — miss (gain 0.99x); wasmtime 1.00x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: ndarray-dense-f64/dot at n=4096 — miss (gain 1.00x); wasmtime 1.00x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: ndarray-dense-f64/min at n=4096 — miss (gain 2.05x); wasmtime 1.99x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- promise-parity miss without a filed gap: ndarray-dense-f64/transpose-64 at n=4096 reads 4.790x
- acceleration promise miss: ndarray-dense-f64/addBroadcast-1000x3 at n=3000 — miss (copy floor, 22.66x per byte at the copy's nearest measured size n=2050); wasmtime 0.99x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- acceleration promise miss: ndarray-densef32-f32/sum at n=4096 — miss (gain 1.00x); wasmtime 0.98x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- promise-parity miss without a filed gap: ndarray-fft/transformC128-64 at n=64 reads 4.657x
- acceleration promise miss: ndarray-fft/transformC128-64 at n=64 — miss (gain 1.02x); wasmtime 1.00x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- promise-parity miss without a filed gap: ndarray-fft/transformC128-1024 at n=1024 reads 4.688x
- acceleration promise miss: ndarray-fft/transformC128-1024 at n=1024 — miss (gain 1.03x); wasmtime 1.00x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- promise-parity miss without a filed gap: ndarray-fft/transformC128-4096 at n=4096 reads 4.597x
- acceleration promise miss: ndarray-fft/transformC128-4096 at n=4096 — miss (gain 0.98x); wasmtime 1.00x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- promise-parity miss without a filed gap: ndarray-fft/transformC128-16384 at n=16384 reads 4.006x
- acceleration promise miss: ndarray-fft/transformC128-16384 at n=16384 — miss (gain 0.95x); wasmtime 1.00x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- promise-parity miss without a filed gap: ndarray-linalg-f64/lu-solve-64 at n=16384 reads 1.718x
- acceleration promise miss: ndarray-linalg-f64/lu-solve-64 at n=16384 — miss (gain 1.42x); wasmtime 1.32x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- promise-parity miss without a filed gap: ndarray-linalg-f64/lu-solve-128 at n=16384 reads 1.745x
- acceleration promise miss: ndarray-linalg-f64/lu-solve-128 at n=16384 — miss (gain 1.43x); wasmtime 1.37x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- promise-parity miss without a filed gap: ndarray-linalg-f64/cholesky-solve-64 at n=16384 reads 1.939x
- acceleration promise miss: ndarray-linalg-f64/cholesky-solve-64 at n=16384 — miss (gain 1.57x); wasmtime 1.83x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- promise-parity miss without a filed gap: ndarray-linalg-f64/cholesky-solve-128 at n=16384 reads 1.908x
- acceleration promise miss: ndarray-linalg-f64/cholesky-solve-128 at n=16384 — miss (gain 1.59x); wasmtime 1.81x (an operation that meets neither half of floor 2 is not advertised as accelerated)
- promise-parity miss without a filed gap: ndarray-sort-f64/sort-64 at n=64 reads 2.912x
- promise-parity miss without a filed gap: ndarray-sort-f64/sort-1000 at n=1000 reads 15.243x
- promise-parity miss without a filed gap: ndarray-sort-f64/sort-4096 at n=4096 reads 36.263x

## The gap-to-row mapping

Generated from the probes' measured taxes (a promise row that misses and has no gap filed against it is itself a finding, listed above):

| row | parity | gap tag | evidence |
| --- | --- | --- | --- |
| kernels-vector-f64/copy@4096 | 3.877x | codegen | row 328.80ns/cell, local loop 782.73ns/cell — the row sits at the plain in-driver loop's floor (within the 35% match band of the local-binding mac loop); the excess over JS is wasm-scalar vs TurboFan codegen, not a compiler tax |
| kernels-vector-f64/sqrt@4096 | 3980.459x | unattributed | row 6656772.85ns/cell, local loop 782.73ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| kernels-vector-f64/dot@4096 | 20.106x | unattributed | row 35438.31ns/cell, local loop 782.73ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| kernels-vectorf32/copy@4096 | 8.675x | codegen | row 398.30ns/cell, local loop 782.73ns/cell — the row sits at the plain in-driver loop's floor (within the 35% match band of the local-binding mac loop); the excess over JS is wasm-scalar vs TurboFan codegen, not a compiler tax |
| kernels-vectorf32/sqrt@4096 | 146.154x | unattributed | row 942305.47ns/cell, local loop 782.73ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| kernels-intvector/add@4096 | 1.208x | codegen | row 789.99ns/cell, local loop 782.73ns/cell — the row sits at the plain in-driver loop's floor (within the 35% match band of the local-binding mac loop); the excess over JS is wasm-scalar vs TurboFan codegen, not a compiler tax |
| kernels-intvector/mul@4096 | 1.203x | codegen | row 789.39ns/cell, local loop 782.73ns/cell — the row sits at the plain in-driver loop's floor (within the 35% match band of the local-binding mac loop); the excess over JS is wasm-scalar vs TurboFan codegen, not a compiler tax |
| kernels-intvector/copy@4096 | 8.590x | codegen | row 347.53ns/cell, local loop 782.73ns/cell — the row sits at the plain in-driver loop's floor (within the 35% match band of the local-binding mac loop); the excess over JS is wasm-scalar vs TurboFan codegen, not a compiler tax |
| kernels-reduce-f64/norm2@4096 | 1.239x | codegen | row 838.68ns/cell, local loop 782.73ns/cell — the row sits at the plain in-driver loop's floor (within the 35% match band of the local-binding mac loop); the excess over JS is wasm-scalar vs TurboFan codegen, not a compiler tax |
| kernels-reduce-f64/argmin@4096 | 1.516x | codegen | row 806.50ns/cell, local loop 782.73ns/cell — the row sits at the plain in-driver loop's floor (within the 35% match band of the local-binding mac loop); the excess over JS is wasm-scalar vs TurboFan codegen, not a compiler tax |
| kernels-reduce-f64/dot@4096 | 1.585x | integer division walk | row 1084.99ns/cell — the row's hot walk pays the checked integer division |
| kernels-mask-f64/eq@4096 | 1.149x | codegen | row 1034.41ns/cell, local loop 782.73ns/cell — the row sits at the plain in-driver loop's floor (within the 35% match band of the local-binding mac loop); the excess over JS is wasm-scalar vs TurboFan codegen, not a compiler tax |
| kernels-mask-f64/lt@4096 | 1.563x | integer division walk | row 1564.81ns/cell — the row's hot walk pays the checked integer division |
| kernels-broadcast-f64/add@16384 | 1.642x | integer division walk | row 1145.62ns/cell — the row's hot walk pays the checked integer division |
| kernels-bytes/copy@4096 | 37.667x | codegen | row 437.14ns/cell, local loop 782.73ns/cell — the row sits at the plain in-driver loop's floor (within the 35% match band of the local-binding mac loop); the excess over JS is wasm-scalar vs TurboFan codegen, not a compiler tax |
| kernels-bytes/add@4096 | 1.720x | codegen | row 1028.63ns/cell, local loop 782.73ns/cell — the row sits at the plain in-driver loop's floor (within the 35% match band of the local-binding mac loop); the excess over JS is wasm-scalar vs TurboFan codegen, not a compiler tax |
| kernels-bytes/pack@4096 | 3.846x | unattributed | row 4140.45ns/cell, local loop 782.73ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| kernels-smallint-byte/addWrap@4096 | 1.601x | integer division walk | row 1231.66ns/cell — the row's hot walk pays the checked integer division |
| kernels-smallint-byte/satAdd@4096 | 1.861x | integer division walk | row 1814.78ns/cell — the row's hot walk pays the checked integer division |
| kernels-smallint-byte/q15Mul@4096 | 1.385x | codegen | row 809.87ns/cell, local loop 782.73ns/cell — the row sits at the plain in-driver loop's floor (within the 35% match band of the local-binding mac loop); the excess over JS is wasm-scalar vs TurboFan codegen, not a compiler tax |
| kernels-cmath-c128/magnitudeC128@4096 | 2161.391x | unattributed | row 1672494.69ns/cell, local loop 782.73ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| kernels-conv-f32/fir-32x4096@4096 | 1.183x | unattributed | row 53852.33ns/cell, local loop 782.73ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| kernels-conv-f32/conv2dValid-64x64x3x3@4096 | 1.492x | unattributed | row 17951.46ns/cell, local loop 782.73ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| kernels-conv-f32/conv2dValid-128x128x3x3@16384 | 1.518x | unattributed | row 18597.92ns/cell, local loop 782.73ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| kernels-gemm/matmul-f64-64@4096 | 1.409x | unattributed | row 72184.92ns/cell, local loop 782.73ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| kernels-gemm/matmul-f64-128@16384 | 1.358x | unattributed | row 137824.37ns/cell, local loop 782.73ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| kernels-gemm/matmul-f64-ns@6240 | 1.535x | unattributed | row 19786.99ns/cell, local loop 782.73ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| kernels-quant/dequantI8@4096 | 1.224x | codegen | row 992.89ns/cell, local loop 782.73ns/cell — the row sits at the plain in-driver loop's floor (within the 35% match band of the local-binding mac loop); the excess over JS is wasm-scalar vs TurboFan codegen, not a compiler tax |
| ndarray-dense-f64/addInto@4096 | 1.191x | codegen | row 784.86ns/cell, local loop 782.73ns/cell — the row sits at the plain in-driver loop's floor (within the 35% match band of the local-binding mac loop); the excess over JS is wasm-scalar vs TurboFan codegen, not a compiler tax |
| ndarray-dense-f64/mulAddInto@4096 | 2.133x | integer division walk | row 1628.07ns/cell — the row's hot walk pays the checked integer division |
| ndarray-dense-f64/transpose-64@4096 | 4.790x | unattributed | row 3857.34ns/cell, local loop 782.73ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| ndarray-dense-f64/addBroadcast-1000x3@3000 | 7.593x | per-call trait dispatch | row 9229.19ns/cell — the row's hot walk pays a per-element call through a monomorphized trait method with the array as an argument (T.load(buf, i) shape) |
| ndarray-densef32-f32/add@4096 | 1.490x | integer division walk | row 1160.73ns/cell — the row's hot walk pays the checked integer division |
| ndarray-densef32-f32/addInto@4096 | 1.218x | codegen | row 785.60ns/cell, local loop 782.73ns/cell — the row sits at the plain in-driver loop's floor (within the 35% match band of the local-binding mac loop); the excess over JS is wasm-scalar vs TurboFan codegen, not a compiler tax |
| ndarray-fft/transformC128-64@64 | 4.657x | unattributed | row 42957.03ns/cell, local loop 864.50ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| ndarray-fft/transformC128-1024@1024 | 4.688x | unattributed | row 54523.52ns/cell, local loop 786.30ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| ndarray-fft/transformC128-4096@4096 | 4.597x | unattributed | row 61902.87ns/cell, local loop 782.73ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| ndarray-fft/transformC128-16384@16384 | 4.006x | unattributed | row 69664.51ns/cell, local loop 782.73ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| ndarray-linalg-f64/lu-solve-64@16384 | 1.718x | unattributed | row 52302.47ns/cell, local loop 782.73ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| ndarray-linalg-f64/lu-solve-128@16384 | 1.745x | unattributed | row 52221.09ns/cell, local loop 782.73ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| ndarray-linalg-f64/cholesky-solve-64@16384 | 1.939x | unattributed | row 35185.91ns/cell, local loop 782.73ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| ndarray-linalg-f64/cholesky-solve-128@16384 | 1.908x | unattributed | row 35133.36ns/cell, local loop 782.73ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| ndarray-sort-f64/sort-64@64 | 2.912x | unattributed | row 32561.52ns/cell, local loop 864.50ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| ndarray-sort-f64/sort-1000@1000 | 15.243x | unattributed | row 229098.47ns/cell, local loop 786.30ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
| ndarray-sort-f64/sort-4096@4096 | 36.263x | unattributed | row 881566.32ns/cell, local loop 782.73ns/cell — no measured tax's excess matches the row's; this finding needs its own probe |
