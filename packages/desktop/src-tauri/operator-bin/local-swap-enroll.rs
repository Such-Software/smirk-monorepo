//! No GUI or engine is launched. Enrollment accepts credentials on an inherited
//! FD. The separately enabled operator subcommand uses the enrolled native seal.
fn main() {
    if let Err(error) = smirk_desktop::local_swap::enrollment_main() {
        eprintln!("local swap tool refused: {error}");
        std::process::exit(1);
    }
}
