// G1's twin: the same json round-trip, the idiomatic core
// (JSON.stringify + JSON.parse — the V8 column's own)
const items = [];
for (let i = 0; i < 20000; i++) {
  items.push({ id: i, name: "item-" + i, qty: i % 97 });
}
const doc = JSON.stringify(items);
const back = JSON.parse(doc);
let sum = 0;
for (const it of back) sum += it.qty;
console.log(sum + " " + doc.length);
