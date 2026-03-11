# MedFlagger — Tauri Rewrite

A medical image labeling tool rebuilt with Tauri (Rust backend) + vanilla JS frontend.

## Quick Start

```
cd medflagger-tauri
npm install
npm run dev
```

### Requirements
- Rust (stable) + cargo
- Node.js 18+
- `npm install -g @tauri-apps/cli` or use the local `npx tauri`

## Data folder layout

When running the built (or dev) binary, a `files/` directory is created next to the executable:

```
files/
  Hastalar.csv          ← patient-level annotations (name ; cat1 ; ... ; notes)
  Hastalar.csv.bak      ← auto-backup before each write
  Kategoriler.csv       ← image category definitions (header ; cat1 ; ... ; notes)
  settings.json         ← persistent settings

  <PatientName>/
    image1.png
    image2.jpg
    Resimler.csv          ← per-image boolean flags for this patient
    Resimler.csv.bak
```

### Migrating from the old C# version

| Old file | New file |
|---|---|
| `files/saves.csv` | `files/Hastalar.csv` |
| `files/Kategoriler.csv` | `files/Kategoriler.csv` (same) |
| `patient/imageAttributes.csv` | `patient/Resimler.csv` |

The delimiter is **semicolon** (`；`) throughout.

## AI Inference (planned)

The `settings.json` contains two reserved fields:

```json
{
  "show_ai_overlay": false,
  "ai_csv_path": null
}
```

When `ai_csv_path` is set, the frontend will load a second CSV alongside the human
annotations and display them as a contrast overlay. The Rust `commands.rs` already
exposes `get_settings` / `save_settings` to persist these preferences. Actual
inference integration will be added in a future iteration.

## Keyboard shortcuts (Flagger view)

| Key | Action |
|---|---|
| `←` / `→` | Previous / next image |
| `Ctrl+←` / `Ctrl+→` | Previous / next patient  |
| `F` | Fullscreen |
| `Esc` | Close fullscreen |
| `Ctrl+S` | Save all |
