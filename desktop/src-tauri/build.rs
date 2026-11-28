fn main() {
    // Declaring the app commands makes each one need an explicit permission (allow-bridge).
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["bridge"])),
    )
    .expect("failed to run tauri-build");
}
