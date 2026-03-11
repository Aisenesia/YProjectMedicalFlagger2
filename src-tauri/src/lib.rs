// src-tauri/src/lib.rs
// All Tauri commands for the Medical Flagger application.

mod csv_util;
mod commands;

use tauri::Manager;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .setup(|app| {
            // Ensure the "files" directory exists next to the executable
            let resource_dir = app.path().resource_dir().unwrap_or_default();
            let files_dir = resource_dir.join("files");
            std::fs::create_dir_all(&files_dir).ok();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_patients,
            commands::get_patient_categories,
            commands::get_image_categories,
            commands::get_patient_data,
            commands::save_patient_data,
            commands::list_images,
            commands::get_image_data,
            commands::save_image_data,
            commands::get_image_base64,
            commands::set_patient_categories,
            commands::set_image_categories,
            commands::get_settings,
            commands::save_settings,
            commands::open_files_dir,
            commands::check_migration_status,
            commands::run_migration,
            commands::get_inferred_image_data,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
