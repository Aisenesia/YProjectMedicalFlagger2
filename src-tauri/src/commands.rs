// src-tauri/src/commands.rs
// All #[tauri::command] handlers callable from the frontend.

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::csv_util::{backup, find_row, first_row_is_data, prepend_header, read_csv, upsert_row, write_csv};

// ─────────────────────────────────────────────────────────────────────────────
// Types sent to / received from the JS frontend
// ─────────────────────────────────────────────────────────────────────────────

/// One patient-level annotation row.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct PatientRecord {
    pub name: String,
    /// Free-text values keyed by category name, in category order.
    pub fields: Vec<String>,
    pub notes: String,
}

/// One image-level annotation row.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ImageRecord {
    pub image_name: String,
    /// Boolean flags, one per image category.
    pub flags: Vec<bool>,
    pub notes: String,
}

/// App-wide settings (persisted as settings.json next to files/).
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct Settings {
    pub auto_save_on_navigate: bool,
    /// Column name used as patient identifier displayed in the UI (default "name").
    pub patient_id_column: String,
    /// Whether an AI-inferred CSV is present and should be shown as contrast.
    pub show_ai_overlay: bool,
    /// Absolute path to the AI-inferred CSV file.
    pub ai_csv_path: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            auto_save_on_navigate: false,
            patient_id_column: "name".into(),
            show_ai_overlay: false,
            ai_csv_path: None,
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Path helpers
// ─────────────────────────────────────────────────────────────────────────────

fn files_dir(app: &tauri::AppHandle) -> PathBuf {
    app.path()
        .resource_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("files")
}

fn patients_csv(files: &Path) -> PathBuf {
    files.join("Hastalar.csv")
}

fn image_categories_csv(files: &Path) -> PathBuf {
    files.join("Kategoriler.csv")
}

fn settings_path(files: &Path) -> PathBuf {
    files.join("settings.json")
}

fn patient_dir(files: &Path, patient: &str) -> PathBuf {
    files.join(patient)
}

fn images_csv(patient_dir: &Path) -> PathBuf {
    patient_dir.join("Resimler.csv")
}

/// Build the expected header for a Resimler.csv given the current image categories.
fn resimler_header(img_cats: &[String]) -> Vec<String> {
    let mut h = vec!["image_name".to_string()];
    h.extend_from_slice(img_cats);
    h.push("notes".to_string());
    h
}

/// Ensure Resimler.csv has a proper header row, migrating legacy headerless files.
/// This is idempotent — safe to call every time before reading or writing.
fn ensure_resimler_header(csv: &Path, img_cats: &[String]) -> std::io::Result<()> {
    if first_row_is_data(csv)? {
        let header = resimler_header(img_cats);
        prepend_header(csv, &header)?;
    }
    Ok(())
}

// ─────────────────────────────────────────────────────────────────────────────
// Commands
// ─────────────────────────────────────────────────────────────────────────────

/// Return a sorted list of patient directory names under files/.
#[tauri::command]
pub fn list_patients(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let dir = files_dir(&app);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let mut patients: Vec<String> = fs::read_dir(&dir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_dir())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();

    patients.sort();
    Ok(patients)
}

/// Return the ordered list of patient-level category column names.
#[tauri::command]
pub fn get_patient_categories(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let dir = files_dir(&app);
    let csv = patients_csv(&dir);
    if !csv.exists() {
        return Ok(vec![]);
    }
    let (headers, _) = read_csv(&csv).map_err(|e| e.to_string())?;
    // Skip first column ("name") and last column ("notes").
    if headers.len() <= 2 {
        return Ok(vec![]);
    }
    Ok(headers[1..headers.len() - 1].to_vec())
}

/// Return the ordered list of image-level category column names.
#[tauri::command]
pub fn get_image_categories(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let dir = files_dir(&app);
    let csv = image_categories_csv(&dir);
    if !csv.exists() {
        return Ok(vec![]);
    }
    let (headers, _) = read_csv(&csv).map_err(|e| e.to_string())?;
    if headers.len() <= 2 {
        return Ok(vec![]);
    }
    Ok(headers[1..headers.len() - 1].to_vec())
}

/// Return the stored PatientRecord for a patient, or a blank one if not yet annotated.
#[tauri::command]
pub fn get_patient_data(
    app: tauri::AppHandle,
    patient_name: String,
) -> Result<PatientRecord, String> {
    let dir = files_dir(&app);
    let csv = patients_csv(&dir);

    if !csv.exists() {
        return Ok(PatientRecord {
            name: patient_name,
            fields: vec![],
            notes: String::new(),
        });
    }

    let (headers, rows) = read_csv(&csv).map_err(|e| e.to_string())?;
    let n_cats = headers.len().saturating_sub(2); // minus "name" and "notes"

    if let Some(row) = find_row(&rows, &patient_name) {
        let fields: Vec<String> = row
            .iter()
            .skip(1)
            .take(n_cats)
            .cloned()
            .collect();
        let notes = row.last().cloned().unwrap_or_default();
        Ok(PatientRecord {
            name: patient_name,
            fields,
            notes,
        })
    } else {
        Ok(PatientRecord {
            name: patient_name,
            fields: vec!["".to_string(); n_cats],
            notes: String::new(),
        })
    }
}

/// Persist a PatientRecord. Creates a backup of the CSV before writing.
#[tauri::command]
pub fn save_patient_data(
    app: tauri::AppHandle,
    record: PatientRecord,
) -> Result<(), String> {
    let dir = files_dir(&app);
    let csv = patients_csv(&dir);

    if !csv.exists() {
        return Err("Hastalar.csv does not exist. Create categories first.".into());
    }

    backup(&csv).map_err(|e| e.to_string())?;

    let mut row = vec![record.name];
    row.extend(record.fields);
    row.push(record.notes);

    upsert_row(&csv, &row).map_err(|e| e.to_string())?;
    Ok(())
}

/// Return image file names (sorted) for a patient. Only .png/.jpg/.jpeg.
#[tauri::command]
pub fn list_images(
    app: tauri::AppHandle,
    patient_name: String,
) -> Result<Vec<String>, String> {
    let dir = files_dir(&app);
    let pdir = patient_dir(&dir, &patient_name);

    if !pdir.exists() {
        return Ok(vec![]);
    }

    let mut images: Vec<String> = fs::read_dir(&pdir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .filter(|e| {
            let p = e.path();
            let ext = p
                .extension()
                .and_then(|x| x.to_str())
                .unwrap_or("")
                .to_lowercase();
            ext == "png" || ext == "jpg" || ext == "jpeg"
        })
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();

    images.sort();
    Ok(images)
}

/// Return image data for a specific image, or blank record if not yet annotated.
#[tauri::command]
pub fn get_image_data(
    app: tauri::AppHandle,
    patient_name: String,
    image_name: String,
) -> Result<ImageRecord, String> {
    let dir = files_dir(&app);
    let pdir = patient_dir(&dir, &patient_name);
    let csv = images_csv(&pdir);
    let img_cats = get_image_categories(app.clone())?;
    let n_cats = img_cats.len();

    if !csv.exists() {
        return Ok(ImageRecord {
            image_name,
            flags: vec![false; n_cats],
            notes: String::new(),
        });
    }

    // Auto-migrate legacy headerless Resimler.csv from the C# app.
    ensure_resimler_header(&csv, &img_cats).map_err(|e| e.to_string())?;

    let (_, rows) = read_csv(&csv).map_err(|e| e.to_string())?;

    if let Some(row) = find_row(&rows, &image_name) {
        let flags: Vec<bool> = row
            .iter()
            .skip(1)
            .take(n_cats)
            .map(|s| s.eq_ignore_ascii_case("true"))
            .collect();
        let padded_flags = {
            let mut v = flags;
            v.resize(n_cats, false);
            v
        };
        let notes = row.last().cloned().unwrap_or_default();
        Ok(ImageRecord {
            image_name,
            flags: padded_flags,
            notes,
        })
    } else {
        Ok(ImageRecord {
            image_name,
            flags: vec![false; n_cats],
            notes: String::new(),
        })
    }
}

/// Persist an ImageRecord. Creates a backup before writing.
#[tauri::command]
pub fn save_image_data(
    app: tauri::AppHandle,
    patient_name: String,
    record: ImageRecord,
) -> Result<(), String> {
    let dir = files_dir(&app);
    let pdir = patient_dir(&dir, &patient_name);

    // Ensure the per-patient images CSV exists with correct headers.
    let img_cats = get_image_categories(app.clone())?;
    let csv = images_csv(&pdir);

    if !csv.exists() {
        let headers = resimler_header(&img_cats);
        write_csv(&csv, &headers, &[]).map_err(|e| e.to_string())?;
    } else {
        // Auto-migrate legacy headerless Resimler.csv from the C# app.
        ensure_resimler_header(&csv, &img_cats).map_err(|e| e.to_string())?;
    }

    backup(&csv).map_err(|e| e.to_string())?;

    let mut row = vec![record.image_name];
    row.extend(record.flags.iter().map(|b| b.to_string()));
    row.push(record.notes);

    upsert_row(&csv, &row).map_err(|e| e.to_string())?;
    Ok(())
}

/// Return a base64-encoded image (data-URI ready) given patient + file name.
#[tauri::command]
pub fn get_image_base64(
    app: tauri::AppHandle,
    patient_name: String,
    image_name: String,
) -> Result<String, String> {
    let dir = files_dir(&app);
    let path = patient_dir(&dir, &patient_name).join(&image_name);

    let bytes = fs::read(&path).map_err(|e| format!("Cannot read image {}: {}", image_name, e))?;
    let ext = Path::new(&image_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_lowercase();
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        _ => "image/png",
    };
    let b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &bytes);
    Ok(format!("data:{};base64,{}", mime, b64))
}

// ── Category management (admin) ───────────────────────────────────────────────

/// Overwrite patient-level categories. Preserves existing data rows by
/// re-mapping by column name where possible; new columns start empty.
#[tauri::command]
pub fn set_patient_categories(
    app: tauri::AppHandle,
    categories: Vec<String>,
) -> Result<(), String> {
    let dir = files_dir(&app);
    let csv = patients_csv(&dir);

    // Build new headers
    let mut new_headers = vec!["name".to_string()];
    new_headers.extend(categories.iter().cloned());
    new_headers.push("notes".to_string());

    if !csv.exists() {
        write_csv(&csv, &new_headers, &[]).map_err(|e| e.to_string())?;
        return Ok(());
    }

    backup(&csv).map_err(|e| e.to_string())?;
    let (old_headers, old_rows) = read_csv(&csv).map_err(|e| e.to_string())?;

    // Re-map rows: for each new category, find its old column index (if any).
    let new_rows: Vec<Vec<String>> = old_rows
        .iter()
        .map(|old_row| {
            let mut new_row = vec![old_row.get(0).cloned().unwrap_or_default()];
            for cat in &categories {
                if let Some(pos) = old_headers.iter().position(|h| h == cat) {
                    new_row.push(old_row.get(pos).cloned().unwrap_or_default());
                } else {
                    new_row.push(String::new());
                }
            }
            // notes: last column of old row
            new_row.push(old_row.last().cloned().unwrap_or_default());
            new_row
        })
        .collect();

    write_csv(&csv, &new_headers, &new_rows).map_err(|e| e.to_string())?;
    Ok(())
}

/// Overwrite image-level categories in Kategoriler.csv.
#[tauri::command]
pub fn set_image_categories(
    app: tauri::AppHandle,
    categories: Vec<String>,
) -> Result<(), String> {
    let dir = files_dir(&app);
    let csv = image_categories_csv(&dir);

    let mut headers = vec!["header".to_string()];
    headers.extend(categories.iter().cloned());
    headers.push("notes".to_string());

    // Kategoriler.csv is just a header file; no data rows needed.
    write_csv(&csv, &headers, &[]).map_err(|e| e.to_string())?;
    Ok(())
}

// ── Settings ──────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn get_settings(app: tauri::AppHandle) -> Result<Settings, String> {
    let dir = files_dir(&app);
    let path = settings_path(&dir);
    if !path.exists() {
        return Ok(Settings::default());
    }
    let raw = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&raw).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_settings(app: tauri::AppHandle, settings: Settings) -> Result<(), String> {
    let dir = files_dir(&app);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = settings_path(&dir);
    let raw = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    fs::write(&path, raw).map_err(|e| e.to_string())?;
    Ok(())
}

// ── Migration ────────────────────────────────────────────────────────────────

#[derive(Serialize, Debug)]
pub struct MigrationStatus {
    pub patients_needing_migration: Vec<String>,
    pub already_migrated: Vec<String>,
}

/// Check which patient Resimler.csv files are still in the legacy headerless format.
#[tauri::command]
pub fn check_migration_status(app: tauri::AppHandle) -> Result<MigrationStatus, String> {
    let dir = files_dir(&app);
    let mut needing: Vec<String> = vec![];
    let mut done: Vec<String> = vec![];

    let patients = list_patients(app.clone())?;
    for p in &patients {
        let pdir = patient_dir(&dir, p);
        let csv = images_csv(&pdir);
        if csv.exists() {
            match first_row_is_data(&csv) {
                Ok(true)  => needing.push(p.clone()),
                Ok(false) => done.push(p.clone()),
                Err(_)    => {}
            }
        }
    }
    Ok(MigrationStatus {
        patients_needing_migration: needing,
        already_migrated: done,
    })
}

/// Migrate ALL legacy headerless Resimler.csv files in one shot.
/// Returns a list of patient names that were migrated.
#[tauri::command]
pub fn run_migration(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let dir = files_dir(&app);
    let img_cats = get_image_categories(app.clone())?;
    let patients = list_patients(app.clone())?;
    let mut migrated: Vec<String> = vec![];

    for p in &patients {
        let pdir = patient_dir(&dir, p);
        let csv = images_csv(&pdir);
        if csv.exists() {
            let needs = first_row_is_data(&csv).map_err(|e| e.to_string())?;
            if needs {
                ensure_resimler_header(&csv, &img_cats).map_err(|e| {
                    format!("Failed to migrate {}: {}", p, e)
                })?;
                migrated.push(p.clone());
            }
        }
    }
    Ok(migrated)
}

/// Open the files/ directory in the OS file explorer (useful for locating data).
#[tauri::command]
pub fn open_files_dir(app: tauri::AppHandle) -> Result<(), String> {
    let dir = files_dir(&app);
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(dir.to_str().unwrap_or("."))
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(dir.to_str().unwrap_or("."))
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(dir.to_str().unwrap_or("."))
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Return the inferred ImageRecord for a specific image from an external CSV.
/// The CSV must have the same semicolon-separated format as Resimler.csv.
/// Returns None if the CSV path is not configured, not found, or the image has no row.
#[tauri::command]
pub fn get_inferred_image_data(
    app: tauri::AppHandle,
    image_name: String,
) -> Result<Option<ImageRecord>, String> {
    let dir = files_dir(&app);
    let settings_path = settings_path(&dir);

    // Load settings to get the ai_csv_path
    let settings: Settings = if settings_path.exists() {
        let raw = fs::read_to_string(&settings_path).map_err(|e| e.to_string())?;
        serde_json::from_str(&raw).map_err(|e| e.to_string())?
    } else {
        Settings::default()
    };

    let csv_path = match &settings.ai_csv_path {
        Some(p) if !p.is_empty() => PathBuf::from(p),
        _ => return Ok(None),
    };

    if !csv_path.exists() {
        return Ok(None);
    }

    let img_cats = get_image_categories(app)?;
    let n_cats = img_cats.len();

    // The inferred CSV may or may not have a header; try to parse it the same way.
    let raw = fs::read_to_string(&csv_path).map_err(|e| e.to_string())?;
    for line in raw.lines() {
        let fields: Vec<&str> = line.split(';').collect();
        if fields.is_empty() { continue; }
        if fields[0].trim() == image_name {
            let flags: Vec<bool> = fields.iter()
                .skip(1)
                .take(n_cats)
                .map(|s| s.trim().eq_ignore_ascii_case("true"))
                .collect();
            let mut padded = flags;
            padded.resize(n_cats, false);
            let notes = fields.last().cloned().unwrap_or("").to_string();
            return Ok(Some(ImageRecord { image_name, flags: padded, notes }));
        }
    }

    Ok(None)
}
