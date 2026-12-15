fn main() {
    // release.yml sets the CI run number; a build without one is a development build (see updater.rs)
    println!("cargo:rerun-if-env-changed=OPENSTUDIO_BUILD");
    tauri_build::build()
}
