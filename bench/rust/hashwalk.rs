// G1's twin: the same hash walk, the idiomatic core HashMap
use std::collections::HashMap;
fn main() {
    let mut m: HashMap<i64, i64> = HashMap::new();
    for i in 0i64..400000 {
        m.insert(i * 31 + 7, i);
    }
    let mut sum = 0i64;
    for p in 0i64..400000 {
        if let Some(v) = m.get(&(p * 31 + 7)) {
            sum += v;
        }
    }
    println!("{} {}", sum, m.len());
}
