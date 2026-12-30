fn main() {
    // Listing commands here makes Tauri deny them unless a capability allows them.
    let manifest = tauri_build::AppManifest::new().commands(&["desktop_info"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("failed to run the Tauri build script");
}
