// native117_consumer.rs — D2f cut 2's RUST consumer: the same
// rho-compiled dylib the C consumer dlopens, linked through
// Rust's ORDINARY C interoperability path (the #[link] extern
// "C" block + rustc's -L/-l) — the vertical proof's fourth row
// ("call the same exported ABI from Rust or Go through its
// ordinary C interoperability path"). "rust consumer ok" +
// exit 0 is the smoke's expected pair.
#[link(name = "mac117")]
extern "C" {
    fn rho_add(x: i64, y: i64) -> i64;
    fn rho_scale(x: i64, k: i64) -> i64;
}

fn main() {
    unsafe {
        let a = rho_add(2, 5);
        let s = rho_scale(3, 4);
        if a == 7 && s == 12 {
            println!("rust consumer ok");
            return;
        }
        eprintln!("rho_add(2,5)={}, rho_scale(3,4)={}", a, s);
    }
    std::process::exit(1);
}
