// G1's twin: the same text-parse walk, hand-written V8 JS
let src = "";
for (let i = 0; i < 200000; i++) src += i + ",val," + ((i * 7) % 1000) + "\n";
let sum = 0;
const ls = src.split("\n");
for (const line of ls) {
  if (!line) continue;
  const fields = line.split(",");
  for (const f of fields) {
    const v = parseInt(f, 10);
    if (!Number.isNaN(v)) sum += v;
  }
}
// the trailing newline yields one empty tail piece after split("\n");
// rho's lines() reports 200000 (the terminator closes the last line,
// it does not open a new one) — count the non-empty pieces so the
// column measures the same task
let n = 0;
for (const line of ls) if (line) n++;
console.log(sum + " " + n);
