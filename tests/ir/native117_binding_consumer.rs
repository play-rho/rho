// native117_binding_consumer.rs — D2e cut 2's consumer: the
// GENERATED Rust binding consumed as-is. The smoke copies the
// artifact's own <stem>.rs beside this file's include path
// (the include names the artifact directory's file directly —
// the smoke's TMP), the #[link] name comes from the artifact's
// own metadata (the .pc's name row), and the calls answer
// across the ABI. "generated binding ok" + exit 0 is the
// smoke's expected pair.
include!("mac117.rs");

fn main() {
    unsafe {
        let a = rho_dylib::rho_add(2, 5);
        let s = rho_dylib::rho_scale(3, 4);
        if a == 7 && s == 12 {
            println!("generated binding ok");
            return;
        }
        eprintln!("rho_add(2,5)={}, rho_scale(3,4)={}", a, s);
    }
    std::process::exit(1);
}
