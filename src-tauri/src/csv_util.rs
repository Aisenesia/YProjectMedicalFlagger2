// src-tauri/src/csv_util.rs
// Low-level CSV helpers using semicolon as the delimiter (matching original app).
// The header row structure:
//   patients file:  name;cat1;cat2;...;notes
//   image file:     image_name;cat1;cat2;...;notes
//   image-category: <placeholder>;cat1;cat2;...;<placeholder>
//
// Legacy format (C# PatientFlagger2):
//   Resimler.csv — NO header row; every line is data: image_name;bool;...;notes
//   Kategoriler.csv — SINGLE line of just category names (first=placeholder, last=placeholder)

use std::{
    fs,
    io::Write,
    path::Path,
};

pub const SEP: char = ';';

// ─────────────────────────────────────────────────────────────────────────────
// Legacy / headerless CSV detection and migration
// ─────────────────────────────────────────────────────────────────────────────

/// Returns `true` when a CSV file's first row is a data row (not a header).
/// Detected by checking whether the first field looks like an image filename.
pub fn first_row_is_data(path: &Path) -> std::io::Result<bool> {
    if !path.exists() {
        return Ok(false);
    }
    let content = fs::read_to_string(path)?;
    let first_line = content.lines().next().unwrap_or("").to_lowercase();
    let first_field = first_line.split(SEP).next().unwrap_or("");
    Ok(first_field.ends_with(".jpg")
        || first_field.ends_with(".jpeg")
        || first_field.ends_with(".png"))
}

/// Prepend a header row to a headerless CSV file.
/// Creates a `.bak` of the original before modifying.
pub fn prepend_header(path: &Path, header: &[String]) -> std::io::Result<()> {
    backup(path)?;
    let original = fs::read_to_string(path)?;
    let header_line = header
        .iter()
        .map(|h| escape_field(h))
        .collect::<Vec<_>>()
        .join(&SEP.to_string());
    let new_content = format!("{}\n{}", header_line, original);
    fs::write(path, new_content)
}

/// Parse a single semicolon-delimited CSV line with RFC-4180-style quoting.
pub fn parse_line(line: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut buf = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();

    while let Some(c) = chars.next() {
        match c {
            '"' if in_quotes => {
                if chars.peek() == Some(&'"') {
                    buf.push('"');
                    chars.next();
                } else {
                    in_quotes = false;
                }
            }
            '"' => {
                in_quotes = true;
            }
            c if c == SEP && !in_quotes => {
                fields.push(buf.clone());
                buf.clear();
            }
            other => buf.push(other),
        }
    }
    fields.push(buf);
    fields
}

/// Escape a field value for CSV output. Wraps in quotes only when needed.
pub fn escape_field(s: &str) -> String {
    if s.contains(SEP) || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

/// Read all records from a semicolon-delimited CSV file.
/// Returns (headers, rows) where each row is Vec<String>.
pub fn read_csv(path: &Path) -> std::io::Result<(Vec<String>, Vec<Vec<String>>)> {
    let content = fs::read_to_string(path)?;
    let mut lines = content.lines();

    let headers = lines
        .next()
        .map(parse_line)
        .unwrap_or_default();

    let rows = lines
        .filter(|l| !l.trim().is_empty())
        .map(parse_line)
        .collect();

    Ok((headers, rows))
}

/// Write (or overwrite) a semicolon-delimited CSV file from headers + rows.
pub fn write_csv(path: &Path, headers: &[String], rows: &[Vec<String>]) -> std::io::Result<()> {
    let mut file = fs::File::create(path)?;
    let header_line = headers
        .iter()
        .map(|h| escape_field(h))
        .collect::<Vec<_>>()
        .join(&SEP.to_string());
    writeln!(file, "{}", header_line)?;
    for row in rows {
        let row_line = row
            .iter()
            .map(|f| escape_field(f))
            .collect::<Vec<_>>()
            .join(&SEP.to_string());
        writeln!(file, "{}", row_line)?;
    }
    Ok(())
}

/// Upsert a record identified by key in column 0.
/// If a row with that key exists it is replaced; otherwise appended.
/// Returns Ok(true) if it was an update, Ok(false) if it was an insert.
pub fn upsert_row(path: &Path, new_row: &[String]) -> std::io::Result<bool> {
    if !path.exists() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            format!("CSV file not found: {}", path.display()),
        ));
    }
    let (headers, mut rows) = read_csv(path)?;
    let key = new_row.get(0).cloned().unwrap_or_default();
    let mut updated = false;
    for row in rows.iter_mut() {
        if row.get(0).map(|s| s.as_str()) == Some(&key) {
            *row = new_row.to_vec();
            updated = true;
            break;
        }
    }
    if !updated {
        rows.push(new_row.to_vec());
    }
    write_csv(path, &headers, &rows)?;
    Ok(updated)
}

/// Read a single row by key from column 0.
pub fn find_row<'a>(rows: &'a [Vec<String>], key: &str) -> Option<&'a Vec<String>> {
    rows.iter().find(|r| r.get(0).map(|s| s.as_str()) == Some(key))
}

/// Backup helper: copies `path` to `path.bak`, overwriting any previous backup.
pub fn backup(path: &Path) -> std::io::Result<()> {
    if path.exists() {
        let bak = path.with_extension(
            path.extension()
                .and_then(|e| e.to_str())
                .map(|e| format!("{}.bak", e))
                .unwrap_or_else(|| "bak".to_string()),
        );
        fs::copy(path, bak)?;
    }
    Ok(())
}
