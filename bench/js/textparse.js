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
console.log(sum + " " + ls.length);
