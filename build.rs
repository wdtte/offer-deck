fn main() {
    println!("cargo:rerun-if-changed=frontend");
    println!("cargo:rerun-if-changed=package-lock.json");
    assert!(std::process::Command::new("npm").args(["run","build"]).status()
        .expect("Install Node.js and run npm ci").success(), "Run npm ci to install UI dependencies");
    println!("cargo:rerun-if-changed=src/pdf.swift");
    println!("cargo:rerun-if-changed=ui");
    let dest = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("pdf");
    let mut swift = std::process::Command::new("swiftc");
    // The helper is embedded into each Rust slice, including cross-compiled Intel builds.
    println!("cargo:rerun-if-env-changed=MACOSX_DEPLOYMENT_TARGET");
    if let Ok(minimum) = std::env::var("MACOSX_DEPLOYMENT_TARGET") {
        let arch = match std::env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
            "aarch64" => "arm64",
            "x86_64" => "x86_64",
            _ => panic!("unsupported macOS architecture"),
        };
        swift.args(["-target", &format!("{arch}-apple-macosx{minimum}")]);
    }
    assert!(swift
        .args(["src/pdf.swift", "-o"])
        .arg(dest)
        .status()
        .unwrap()
        .success());
    tauri_build::build()
}
