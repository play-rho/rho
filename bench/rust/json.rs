// G1's twin: the same json round-trip, hand-rolled (rustc-direct
// carries no crates) — the same 20k records, encode, parse, sum
use std::collections::HashMap;
fn main() {
    let mut doc = String::new();
    doc.push('[');
    let mut checksum_src: Vec<(usize, i64)> = Vec::new();
    for i in 0..20000usize {
        let qty = (i % 97) as i64;
        checksum_src.push((i, qty));
        if i > 0 { doc.push(','); }
        doc.push_str(&format!("{{\"id\":{},\"name\":\"item-{}\",\"qty\":{}}}", i, i, qty));
    }
    doc.push(']');
    // the parse pass: the qty fields
    let mut sum = 0i64;
    let bytes = doc.as_bytes();
    let mut p = 0usize;
    while p < bytes.len() {
        if bytes[p] == b'q' && p + 5 < bytes.len() && &doc[p..p + 4] == "qty" {
            let mut q = p + 5;
            let start = q;
            while q < bytes.len() && bytes[q].is_ascii_digit() { q += 1; }
            if q > start {
                sum += doc[start..q].parse::<i64>().unwrap_or(0);
            }
        }
        p += 1;
    }
    let items = checksum_src.len();
    let mut m: HashMap<usize, i64> = HashMap::new();
    for (id, qty) in checksum_src { m.insert(id, qty); }
    let mut s2 = 0i64;
    for v in m.values() { s2 += v; }
    println!("{} {} {} {}", sum, s2, items, doc.len());
}
