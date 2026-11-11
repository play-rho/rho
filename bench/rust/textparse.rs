// G1's twin: the same text-parse walk — 200k lines, split and
// scan (the core str lane)
fn main() {
    let mut src = String::new();
    for i in 0..200000 {
        src.push_str(&format!("{},val,{}\n", i, (i * 7) % 1000));
    }
    let mut sum = 0i64;
    let lines = src.lines().count();
    for line in src.lines() {
        for f in line.split(',') {
            if let Ok(v) = f.parse::<i64>() { sum += v; }
        }
    }
    println!("{} {}", sum, lines);
}
