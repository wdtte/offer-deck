fn main() {
    println!("cargo:rerun-if-changed=src/pdf.swift");
    println!("cargo:rerun-if-changed=ui");
    let dest = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("pdf");
    assert!(std::process::Command::new("swiftc")
        .args(["src/pdf.swift", "-o"])
        .arg(dest)
        .status()
        .unwrap()
        .success());
    tauri_build::build()
}
