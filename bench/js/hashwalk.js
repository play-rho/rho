// G1's twin: the same hash walk, hand-written V8 JS (the Map
// core)
const m = new Map();
for (let i = 0; i < 400000; i++) m.set(i * 31 + 7, i);
let sum = 0;
for (let p = 0; p < 400000; p++) {
  const v = m.get(p * 31 + 7);
  if (v !== undefined) sum += v;
}
console.log(sum + " " + m.size);
