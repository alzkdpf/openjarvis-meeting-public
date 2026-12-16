fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&["ask_cli"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("failed to configure meeting app permissions");
}
