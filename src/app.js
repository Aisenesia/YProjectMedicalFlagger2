/**
 * app.js — MedFlagger frontend logic
 *
 * Architecture
 * ────────────
 *  State is held in a single `state` object.
 *  Every user action → updates state → calls render helpers.
 *  All Tauri IPC is isolated in the `api` object.
 *
 * Data model (mirrors Rust backend)
 * ──────────────────────────────────
 *  Patient CSV  (Hastalar.csv):   name ; cat1 ; cat2 ; ... ; notes
 *  Image CSV    (patient/Resimler.csv):  image_name ; flag1 ; flag2 ; ... ; notes
 *  Categories   (Kategoriler.csv): header ; cat1 ; cat2 ; ... ; notes
 *  Settings     (settings.json)
 */

// ── Tauri invoke wrapper ───────────────────────────────────────────────────
const { invoke } = window.__TAURI__.core;

const api = {
  listPatients:            ()              => invoke('list_patients'),
  getPatientCategories:    ()              => invoke('get_patient_categories'),
  getImageCategories:      ()              => invoke('get_image_categories'),
  getPatientData:          (name)          => invoke('get_patient_data',   { patientName: name }),
  savePatientData:         (record)        => invoke('save_patient_data',  { record }),
  listImages:              (name)          => invoke('list_images',         { patientName: name }),
  getImageData:            (patient, img)  => invoke('get_image_data',     { patientName: patient, imageName: img }),
  saveImageData:           (patient, rec)  => invoke('save_image_data',    { patientName: patient, record: rec }),
  getImageBase64:          (patient, img)  => invoke('get_image_base64',   { patientName: patient, imageName: img }),
  setPatientCategories:    (cats)          => invoke('set_patient_categories', { categories: cats }),
  setImageCategories:      (cats)          => invoke('set_image_categories',   { categories: cats }),
  getSettings:             ()              => invoke('get_settings'),
  saveSettings:            (settings)      => invoke('save_settings', { settings }),
  openFilesDir:            ()              => invoke('open_files_dir'),
  checkMigration:          ()              => invoke('check_migration_status'),
  runMigration:            ()              => invoke('run_migration'),
  getInferredImageData:    (img)           => invoke('get_inferred_image_data', { imageName: img }),
};

// ── Global state ───────────────────────────────────────────────────────────
const state = {
  // patient select
  allPatients: [],
  annotatedPatients: new Set(),

  // current session
  currentPatient: null,
  patientIndex: 0,
  patientCategories: [],
  imageCategories: [],

  patientRecord: null,
  patientDirty: false,

  images: [],
  imageIndex: 0,
  imageRecord: null,
  imageDirty: false,

  settings: null,

  // admin
  adminPatientCats: [],
  adminImageCats:   [],

  // navigation guard callback
  pendingNavigation: null,

  // inferred
  inferredRecord: null,   // ImageRecord | null — from AI CSV for current image
  inferredRevealed: false, // true while held or checkbox checked
};

// ── Page navigation ────────────────────────────────────────────────────────
function showPage(id) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}

// ── Toast notification ─────────────────────────────────────────────────────
let toastTimer = null;
function toast(msg, type = 'info') {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    Object.assign(el.style, {
      position: 'fixed', bottom: '20px', left: '50%',
      transform: 'translateX(-50%)',
      background: type === 'error' ? '#6b2222' : '#1d3a5c',
      color: '#e4e8f4', padding: '9px 18px', borderRadius: '8px',
      fontSize: '13px', zIndex: 9999, boxShadow: '0 2px 12px rgba(0,0,0,.6)',
      transition: 'opacity .2s', pointerEvents: 'none',
    });
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.style.opacity = '1';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.style.opacity = '0'; }, 2500);
}

// ── Unsaved-changes guard ──────────────────────────────────────────────────
function isDirty() { return state.patientDirty || state.imageDirty; }

function markDirty(which) {
  if (which === 'patient') state.patientDirty = true;
  if (which === 'image')   state.imageDirty = true;
  updateDirtyIndicators();
}

function clearDirty() {
  state.patientDirty = false;
  state.imageDirty   = false;
  updateDirtyIndicators();
}

function updateDirtyIndicators() {
  const dot = document.getElementById('unsaved-dot-header');
  if (!dot) return;
  dot.style.display = isDirty() ? 'inline-block' : 'none';
}

/**
 * If dirty, show dialog and call `onContinue` after user resolves.
 * Otherwise call `onContinue` immediately.
 */
function guardNavigation(onContinue) {
  if (!isDirty()) { onContinue(); return; }
  state.pendingNavigation = onContinue;
  document.getElementById('unsaved-dialog').classList.remove('hidden');
}

// ── ─────────────────────────────────────────────────────────────────────────
//  PATIENT SELECT PAGE
// ─────────────────────────────────────────────────────────────────────────
async function initSelectPage() {
  await loadSettings();
  await refreshPatientList();
  renderPatientList();
  document.getElementById('patient-search').focus();
}

async function refreshPatientList() {
  try {
    state.allPatients = await api.listPatients();
    // Heuristic: if patient CSV exists check for annotated rows;
    // we mark anyone whose data we can fetch as annotated.
    // For the list view we just count as "unannotated" when not in annotatedPatients.
    // Refresh annotated set from the loaded data.
  } catch(e) {
    toast('Could not load patient list: ' + e, 'error');
  }
}

function renderPatientList() {
  const search   = document.getElementById('patient-search').value.toLowerCase();
  const onlyNew  = document.getElementById('filter-unsaved').checked;
  const ul       = document.getElementById('patient-list');
  const countEl  = document.getElementById('patient-count');
  const progEl   = document.getElementById('progress-text');

  ul.innerHTML = '';

  const filtered = state.allPatients.filter(p => {
    if (search && !p.toLowerCase().includes(search)) return false;
    if (onlyNew && state.annotatedPatients.has(p)) return false;
    return true;
  });

  countEl.textContent = `${filtered.length} / ${state.allPatients.length}`;
  progEl.textContent  = `${state.annotatedPatients.size} annotated`;

  filtered.forEach((p, i) => {
    const li = document.createElement('li');
    const isAnnotated = state.annotatedPatients.has(p);
    li.dataset.name = p;

    const nameEl = document.createElement('span');
    nameEl.textContent = p;
    li.appendChild(nameEl);

    const badge = document.createElement('span');
    badge.className = 'patient-status ' + (isAnnotated ? 'status-done' : 'status-unsaved');
    badge.textContent = isAnnotated ? '✓ done' : 'pending';
    li.appendChild(badge);

    li.addEventListener('click', () => selectPatientItem(li, p));
    li.addEventListener('dblclick', () => openPatient(p));
    ul.appendChild(li);
  });

  // Restore selection highlight if patient still visible
  if (state.currentPatient) {
    const active = ul.querySelector(`[data-name="${state.currentPatient}"]`);
    if (active) active.classList.add('active');
  }
  document.getElementById('btn-select-patient').disabled = !state.currentPatient;
}

function selectPatientItem(li, name) {
  document.querySelectorAll('#patient-list li').forEach(el => el.classList.remove('active'));
  li.classList.add('active');
  state.currentPatient = name;
  document.getElementById('btn-select-patient').disabled = false;
}

async function openPatient(name) {
  if (!name) return;
  state.currentPatient = name;
  state.patientIndex   = state.allPatients.indexOf(name);

  try {
    [state.patientCategories, state.imageCategories] = await Promise.all([
      api.getPatientCategories(),
      api.getImageCategories(),
    ]);
    state.images = await api.listImages(name);
    state.imageIndex = 0;
    await loadPatientData(name);
    await loadImageData();
    renderFlaggerPage();
    showPage('page-flagger');
  } catch(e) {
    toast('Error opening patient: ' + e, 'error');
  }
}

// ── ─────────────────────────────────────────────────────────────────────────
//  FLAGGER PAGE
// ─────────────────────────────────────────────────────────────────────────
async function loadPatientData(name) {
  state.patientRecord = await api.getPatientData(name);
}

async function loadImageData() {
  if (state.images.length === 0) {
    state.imageRecord = null;
    state.inferredRecord = null;
    return;
  }
  const imgName = state.images[state.imageIndex];
  state.imageRecord = await api.getImageData(state.currentPatient, imgName);
  // Load inferred data (silently ignore if not configured or not found)
  try {
    state.inferredRecord = await api.getInferredImageData(imgName);
  } catch(_) {
    state.inferredRecord = null;
  }
}

function renderFlaggerPage() {
  // Header
  document.getElementById('patient-name-label').textContent = state.currentPatient;
  document.getElementById('patient-nav-label').textContent  =
    `(${state.patientIndex + 1} / ${state.allPatients.length})`;

  // Ensure unsaved dot exists in header
  let dot = document.getElementById('unsaved-dot-header');
  if (!dot) {
    dot = document.createElement('span');
    dot.id = 'unsaved-dot-header';
    dot.className = 'unsaved-dot';
    dot.style.display = 'none';
    document.querySelector('.flagger-header .patient-title').appendChild(dot);
  }

  // Auto-save toggle
  document.getElementById('autosave-toggle').checked = state.settings?.auto_save_on_navigate ?? false;

  renderPatientFields();
  renderImageFlags();
  renderImageDisplay();
  clearDirty();
}

// ── Patient fields ─────────────────────────────────────────────────────────
function renderPatientFields() {
  const container = document.getElementById('patient-fields');
  container.innerHTML = '';

  state.patientCategories.forEach((cat, i) => {
    const row = document.createElement('div');
    row.className = 'field-row';

    const label = document.createElement('span');
    label.className = 'field-label';
    label.textContent = cat;
    label.title = cat;

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'field-input';
    input.value = state.patientRecord?.fields?.[i] ?? '';
    input.dataset.index = i;
    input.addEventListener('input', () => {
      if (!state.patientRecord) return;
      state.patientRecord.fields[i] = input.value;
      markDirty('patient');
    });

    row.appendChild(label);
    row.appendChild(input);
    container.appendChild(row);
  });

  const notes = document.getElementById('patient-notes');
  notes.value = state.patientRecord?.notes ?? '';
  notes.oninput = () => { if (state.patientRecord) state.patientRecord.notes = notes.value; markDirty('patient'); };
}

// ── Image flags ────────────────────────────────────────────────────────────
function renderImageFlags() {
  const container = document.getElementById('image-flags');
  container.innerHTML = '';

  if (!state.imageRecord) return;

  const showInferred = state.inferredRevealed && state.inferredRecord;
  const inferredHeader = document.getElementById('inferred-header');
  inferredHeader.classList.toggle('hidden', !showInferred);

  state.imageCategories.forEach((cat, i) => {
    const row = document.createElement('div');

    if (showInferred) {
      row.className = 'flag-row with-inferred';

      // Doctor's cell (editable)
      const doctorCell = document.createElement('label');
      doctorCell.style.cssText = 'display:flex;align-items:center;gap:8px;cursor:pointer;';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = state.imageRecord.flags?.[i] ?? false;
      cb.addEventListener('change', () => {
        state.imageRecord.flags[i] = cb.checked;
        markDirty('image');
        renderImageFlags(); // re-render to update match/mismatch colors
      });
      const lbl = document.createElement('span');
      lbl.className = 'flag-label';
      lbl.textContent = cat;
      doctorCell.appendChild(cb);
      doctorCell.appendChild(lbl);

      // Inferred cell (read-only, color-coded)
      const inferredVal = state.inferredRecord.flags?.[i] ?? false;
      const doctorVal   = state.imageRecord.flags?.[i] ?? false;
      const match       = inferredVal === doctorVal;
      const infCell = document.createElement('div');
      infCell.className = 'flag-inferred-cell ' + (match ? 'match' : 'mismatch');
      const infCb = document.createElement('input');
      infCb.type = 'checkbox';
      infCb.checked = inferredVal;
      infCb.disabled = true;
      const infLbl = document.createElement('span');
      infLbl.textContent = match ? '✓ match' : '✗ differs';
      infCell.appendChild(infCb);
      infCell.appendChild(infLbl);

      row.appendChild(doctorCell);
      row.appendChild(infCell);
    } else {
      row.className = 'flag-row';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = state.imageRecord.flags?.[i] ?? false;
      cb.addEventListener('change', () => {
        state.imageRecord.flags[i] = cb.checked;
        markDirty('image');
      });
      const lbl = document.createElement('span');
      lbl.className = 'flag-label';
      lbl.textContent = cat;
      row.appendChild(cb);
      row.appendChild(lbl);
      row.addEventListener('click', e => { if (e.target !== cb) cb.click(); });
    }

    container.appendChild(row);
  });

  const notes = document.getElementById('image-notes');
  notes.value = state.imageRecord?.notes ?? '';
  notes.oninput = () => { if (state.imageRecord) state.imageRecord.notes = notes.value; markDirty('image'); };

  // Show/hide reveal controls depending on whether inferred data is available
  const revealControls = document.querySelector('.reveal-controls');
  if (revealControls) revealControls.style.display = state.inferredRecord ? 'flex' : 'none';
}

// ── Image display ──────────────────────────────────────────────────────────
async function renderImageDisplay() {
  const img         = document.getElementById('main-image');
  const placeholder = document.getElementById('image-placeholder');
  const counter     = document.getElementById('image-counter');
  const nameLabel   = document.getElementById('image-name-label');

  if (state.images.length === 0) {
    img.classList.remove('loaded');
    placeholder.style.display = 'block';
    counter.textContent = '–';
    nameLabel.textContent = '';
    return;
  }

  const imgName = state.images[state.imageIndex];
  counter.textContent = `${state.imageIndex + 1} / ${state.images.length}`;
  nameLabel.textContent = imgName;
  placeholder.style.display = 'none';

  try {
    const dataUri = await api.getImageBase64(state.currentPatient, imgName);
    img.src = dataUri;
    img.classList.add('loaded');
  } catch(e) {
    img.classList.remove('loaded');
    placeholder.style.display = 'block';
    placeholder.textContent = 'Image load error: ' + e;
  }
}

// ── Save helpers ───────────────────────────────────────────────────────────
async function savePatient() {
  if (!state.patientRecord) return;
  try {
    await api.savePatientData(state.patientRecord);
    state.annotatedPatients.add(state.currentPatient);
    state.patientDirty = false;
    updateDirtyIndicators();
    toast('Patient saved.');
  } catch(e) {
    toast('Save failed: ' + e, 'error');
  }
}

async function saveImage() {
  if (!state.imageRecord || state.images.length === 0) return;
  try {
    await api.saveImageData(state.currentPatient, state.imageRecord);
    state.imageDirty = false;
    updateDirtyIndicators();
    toast('Image saved.');
  } catch(e) {
    toast('Save failed: ' + e, 'error');
  }
}

async function saveAll() {
  await savePatient();
  await saveImage();
}

// ── Navigation ─────────────────────────────────────────────────────────────
async function maybeAutoSave() {
  if (state.settings?.auto_save_on_navigate) {
    await saveAll();
  }
}

async function navigateImage(delta) {
  await maybeAutoSave();
  const next = state.imageIndex + delta;
  if (next < 0 || next >= state.images.length) return;
  state.imageIndex = next;
  state.imageRecord = null;
  state.inferredRecord = null;
  state.inferredRevealed = document.getElementById('reveal-compare')?.checked ?? false;
  await loadImageData();
  renderImageFlags();
  await renderImageDisplay();
  clearDirty();
}

async function navigatePatient(delta) {
  await maybeAutoSave();
  const next = state.patientIndex + delta;
  if (next < 0 || next >= state.allPatients.length) {
    toast(delta > 0 ? 'Last patient.' : 'First patient.');
    return;
  }
  state.patientIndex   = next;
  state.currentPatient = state.allPatients[next];
  state.imageIndex     = 0;
  state.inferredRecord = null;
  state.inferredRevealed = document.getElementById('reveal-compare')?.checked ?? false;
  state.images         = await api.listImages(state.currentPatient);
  await loadPatientData(state.currentPatient);
  await loadImageData();
  renderFlaggerPage();
}

// ── Fullscreen ─────────────────────────────────────────────────────────────
function openFullscreen() {
  const src = document.getElementById('main-image').src;
  if (!src) return;
  document.getElementById('fullscreen-img').src = src;
  document.getElementById('fullscreen-overlay').classList.remove('hidden');
}
function closeFullscreen() {
  document.getElementById('fullscreen-overlay').classList.add('hidden');
}

// ── ─────────────────────────────────────────────────────────────────────────
//  ADMIN PAGE
// ─────────────────────────────────────────────────────────────────────────
async function initAdminPage() {
  state.adminPatientCats = [...(await api.getPatientCategories())];
  state.adminImageCats   = [...(await api.getImageCategories())];
  renderCategoryEditor('patient-cat-editor', state.adminPatientCats);
  renderCategoryEditor('image-cat-editor',   state.adminImageCats);
  await refreshMigrationStatus();
}

function renderCategoryEditor(containerId, cats) {
  const container = document.getElementById(containerId);
  container.innerHTML = '';
  cats.forEach((cat, i) => {
    const row = document.createElement('div');
    row.className = 'cat-item';
    row.draggable = true;
    row.dataset.index = i;

    // drag-and-drop reorder
    row.addEventListener('dragstart', e => { e.dataTransfer.setData('text/plain', i); });
    row.addEventListener('dragover',  e => e.preventDefault());
    row.addEventListener('drop', e => {
      e.preventDefault();
      const from = parseInt(e.dataTransfer.getData('text/plain'));
      const to   = i;
      if (from === to) return;
      [cats[from], cats[to]] = [cats[to], cats[from]];
      renderCategoryEditor(containerId, cats);
    });

    const span = document.createElement('span');
    span.textContent = cat;
    span.contentEditable = true;
    span.title = 'Click to rename';
    span.addEventListener('blur',  () => { cats[i] = span.textContent.trim() || cats[i]; });
    span.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); span.blur(); } });

    const upBtn = document.createElement('button');
    upBtn.className = 'btn btn-icon'; upBtn.textContent = '↑'; upBtn.title = 'Move up';
    upBtn.onclick = () => { if (i > 0) { [cats[i-1], cats[i]] = [cats[i], cats[i-1]]; renderCategoryEditor(containerId, cats); } };

    const downBtn = document.createElement('button');
    downBtn.className = 'btn btn-icon'; downBtn.textContent = '↓'; downBtn.title = 'Move down';
    downBtn.onclick = () => { if (i < cats.length-1) { [cats[i], cats[i+1]] = [cats[i+1], cats[i]]; renderCategoryEditor(containerId, cats); } };

    const delBtn = document.createElement('button');
    delBtn.className = 'btn btn-icon'; delBtn.textContent = '✕'; delBtn.title = 'Remove';
    delBtn.style.color = '#e05757';
    delBtn.onclick = () => { cats.splice(i, 1); renderCategoryEditor(containerId, cats); };

    row.append(span, upBtn, downBtn, delBtn);
    container.appendChild(row);
  });
}

function addCategory(cats, inputId, editorId) {
  const input = document.getElementById(inputId);
  const val   = input.value.trim();
  if (!val) return;
  if (cats.includes(val)) { toast('Category already exists.', 'error'); return; }
  cats.push(val);
  input.value = '';
  renderCategoryEditor(editorId, cats);
}

// ── Migration ──────────────────────────────────────────────────────────────
async function refreshMigrationStatus() {
  const infoEl  = document.getElementById('migration-info');
  const listEl  = document.getElementById('migration-list');
  const btnEl   = document.getElementById('btn-run-migration');

  infoEl.textContent = 'Checking…';
  listEl.innerHTML = '';
  btnEl.disabled = true;

  try {
    const status = await api.checkMigration();
    const pending = status.patients_needing_migration;
    const done    = status.already_migrated;

    if (pending.length === 0) {
      infoEl.textContent = `✓ All ${done.length} patient(s) are in the current format — no migration needed.`;
      infoEl.style.color = 'var(--success)';
    } else {
      infoEl.textContent = `${pending.length} patient(s) have legacy Resimler.csv files needing migration:`;
      infoEl.style.color = 'var(--text-dim)';
      btnEl.disabled = false;
    }

    pending.forEach(p => {
      const chip = document.createElement('span');
      chip.className = 'migration-chip chip-pending';
      chip.textContent = p;
      listEl.appendChild(chip);
    });
    done.forEach(p => {
      const chip = document.createElement('span');
      chip.className = 'migration-chip chip-done';
      chip.textContent = p;
      listEl.appendChild(chip);
    });
  } catch(e) {
    infoEl.textContent = 'Error checking migration status: ' + e;
    infoEl.style.color = 'var(--danger)';
  }
}

// ── ─────────────────────────────────────────────────────────────────────────
//  SETTINGS
// ─────────────────────────────────────────────────────────────────────────
async function loadSettings() {
  state.settings = await api.getSettings();
}

function renderSettingsPage() {
  if (!state.settings) return;
  document.getElementById('setting-autosave').checked = state.settings.auto_save_on_navigate;
  document.getElementById('setting-id-col').value     = state.settings.patient_id_column;
  document.getElementById('setting-ai-csv').value     = state.settings.ai_csv_path ?? '';
}

// ── ─────────────────────────────────────────────────────────────────────────
//  KEYBOARD SHORTCUTS
// ─────────────────────────────────────────────────────────────────────────
document.addEventListener('keydown', async e => {
  // Fullscreen
  if (e.key === 'Escape') { closeFullscreen(); return; }

  const activePageId = document.querySelector('.page.active')?.id;

  if (activePageId === 'page-flagger') {
    if (e.key === 'ArrowLeft'  && !e.ctrlKey) { e.preventDefault(); await navigateImage(-1); return; }
    if (e.key === 'ArrowRight' && !e.ctrlKey) { e.preventDefault(); await navigateImage(1);  return; }
    if (e.key === 'ArrowLeft'  &&  e.ctrlKey) { e.preventDefault(); guardNavigation(() => navigatePatient(-1)); return; }
    if (e.key === 'ArrowRight' &&  e.ctrlKey) { e.preventDefault(); guardNavigation(() => navigatePatient(1));  return; }
    if (e.key === 'f' || e.key === 'F')       { if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) { openFullscreen(); return; } }
    if (e.key === 's' && e.ctrlKey)           { e.preventDefault(); await saveAll(); return; }
  }

  if (activePageId === 'page-select') {
    if (e.key === 'Enter') {
      const active = document.querySelector('#patient-list li.active');
      if (active) openPatient(active.dataset.name);
    }
  }
});

// ── ─────────────────────────────────────────────────────────────────────────
//  WIRING UP EVENT LISTENERS
// ─────────────────────────────────────────────────────────────────────────
function wireEvents() {
  // ── Patient select page ──
  document.getElementById('patient-search').addEventListener('input', renderPatientList);
  document.getElementById('filter-unsaved').addEventListener('change', renderPatientList);
  document.getElementById('btn-select-patient').addEventListener('click', () => {
    if (state.currentPatient) openPatient(state.currentPatient);
  });
  document.getElementById('btn-open-dir').addEventListener('click', () => api.openFilesDir());
  document.getElementById('btn-admin').addEventListener('click', async () => {
    showPage('page-admin');
    await initAdminPage();
  });
  document.getElementById('btn-settings').addEventListener('click', async () => {
    await loadSettings();
    renderSettingsPage();
    showPage('page-settings');
  });

  // Keyboard navigation on patient list
  document.getElementById('patient-list').addEventListener('keydown', e => {
    const items = [...document.querySelectorAll('#patient-list li')];
    const active = items.findIndex(li => li.classList.contains('active'));
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = Math.min(active + 1, items.length - 1);
      if (items[next]) { items[next].click(); items[next].scrollIntoView({ block: 'nearest' }); }
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = Math.max(active - 1, 0);
      if (items[prev]) { items[prev].click(); items[prev].scrollIntoView({ block: 'nearest' }); }
    }
    if (e.key === 'Enter') {
      if (items[active]) openPatient(items[active].dataset.name);
    }
  });

  // ── Flagger page ──
  document.getElementById('btn-back').addEventListener('click', () => {
    guardNavigation(async () => {
      showPage('page-select');
      renderPatientList();
    });
  });

  document.getElementById('btn-save-all').addEventListener('click', saveAll);
  document.getElementById('btn-save-patient').addEventListener('click', savePatient);
  document.getElementById('btn-save-image').addEventListener('click', saveImage);

  document.getElementById('btn-prev-image').addEventListener('click', () => guardNavigation(() => navigateImage(-1)));
  document.getElementById('btn-next-image').addEventListener('click', () => guardNavigation(() => navigateImage(1)));
  document.getElementById('btn-prev-patient').addEventListener('click', () => guardNavigation(() => navigatePatient(-1)));
  document.getElementById('btn-next-patient').addEventListener('click', () => guardNavigation(() => navigatePatient(1)));

  document.getElementById('btn-fullscreen').addEventListener('click', openFullscreen);
  document.getElementById('main-image').addEventListener('click', openFullscreen);

  document.getElementById('autosave-toggle').addEventListener('change', async e => {
    if (!state.settings) return;
    state.settings.auto_save_on_navigate = e.target.checked;
    await api.saveSettings(state.settings);
  });

  // ── Inferred reveal ──
  const revealHoldBtn = document.getElementById('btn-reveal-hold');
  revealHoldBtn.addEventListener('mousedown', () => {
    if (!state.inferredRecord) return;
    state.inferredRevealed = true;
    renderImageFlags();
  });
  revealHoldBtn.addEventListener('mouseup',   () => {
    if (document.getElementById('reveal-compare').checked) return;
    state.inferredRevealed = false;
    renderImageFlags();
  });
  revealHoldBtn.addEventListener('mouseleave', () => {
    if (document.getElementById('reveal-compare').checked) return;
    state.inferredRevealed = false;
    renderImageFlags();
  });
  document.getElementById('reveal-compare').addEventListener('change', e => {
    state.inferredRevealed = e.target.checked;
    renderImageFlags();
  });

  // ── Fullscreen ──
  document.getElementById('btn-close-fullscreen').addEventListener('click', closeFullscreen);
  document.getElementById('fullscreen-overlay').addEventListener('click', e => {
    if (e.target === document.getElementById('fullscreen-overlay')) closeFullscreen();
  });

  // ── Unsaved dialog ──
  document.getElementById('dlg-save').addEventListener('click', async () => {
    document.getElementById('unsaved-dialog').classList.add('hidden');
    await saveAll();
    if (state.pendingNavigation) { const fn = state.pendingNavigation; state.pendingNavigation = null; fn(); }
  });
  document.getElementById('dlg-discard').addEventListener('click', () => {
    clearDirty();
    document.getElementById('unsaved-dialog').classList.add('hidden');
    if (state.pendingNavigation) { const fn = state.pendingNavigation; state.pendingNavigation = null; fn(); }
  });
  document.getElementById('dlg-cancel').addEventListener('click', () => {
    state.pendingNavigation = null;
    document.getElementById('unsaved-dialog').classList.add('hidden');
  });

  // ── Admin page ──
  document.getElementById('btn-admin-back').addEventListener('click', () => showPage('page-select'));

  document.getElementById('btn-add-patient-cat').addEventListener('click', () => {
    const input = document.getElementById('patient-cat-input');
    addCategory(state.adminPatientCats, 'patient-cat-input', 'patient-cat-editor');
    input.focus();
  });
  document.getElementById('patient-cat-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') { addCategory(state.adminPatientCats, 'patient-cat-input', 'patient-cat-editor'); }
  });

  document.getElementById('btn-add-image-cat').addEventListener('click', () => {
    addCategory(state.adminImageCats, 'image-cat-input', 'image-cat-editor');
    document.getElementById('image-cat-input').focus();
  });
  document.getElementById('image-cat-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') { addCategory(state.adminImageCats, 'image-cat-input', 'image-cat-editor'); }
  });

  document.getElementById('btn-save-patient-cats').addEventListener('click', async () => {
    try {
      await api.setPatientCategories(state.adminPatientCats);
      toast('Patient categories saved.');
    } catch(e) { toast('Error: ' + e, 'error'); }
  });
  document.getElementById('btn-save-image-cats').addEventListener('click', async () => {
    try {
      await api.setImageCategories(state.adminImageCats);
      toast('Image categories saved.');
    } catch(e) { toast('Error: ' + e, 'error'); }
  });

  document.getElementById('btn-run-migration').addEventListener('click', async () => {
    const btn = document.getElementById('btn-run-migration');
    btn.disabled = true;
    btn.textContent = 'Migrating…';
    try {
      const migrated = await api.runMigration();
      toast(`Migrated ${migrated.length} patient(s).`);
      await refreshMigrationStatus();
    } catch(e) {
      toast('Migration error: ' + e, 'error');
    }
    btn.textContent = 'Migrate All';
  });

  // ── Settings page ──
  document.getElementById('btn-settings-back').addEventListener('click', () => showPage('page-select'));
  document.getElementById('btn-save-settings').addEventListener('click', async () => {
    if (!state.settings) return;
    state.settings.auto_save_on_navigate = document.getElementById('setting-autosave').checked;
    state.settings.patient_id_column     = document.getElementById('setting-id-col').value.trim() || 'name';
    state.settings.show_ai_overlay       = true;
    state.settings.ai_csv_path           = document.getElementById('setting-ai-csv').value.trim() || null;
    try {
      await api.saveSettings(state.settings);
      toast('Settings saved.');
    } catch(e) { toast('Error: ' + e, 'error'); }
  });
  document.getElementById('btn-browse-ai-csv').addEventListener('click', async () => {
    try {
      const { open } = window.__TAURI__.dialog;
      const selected = await open({ filters: [{ name: 'CSV', extensions: ['csv'] }], multiple: false });
      if (selected) {
        document.getElementById('setting-ai-csv').value = selected;
      }
    } catch(e) {
      toast('Could not open file picker: ' + e, 'error');
    }
  });
}

// ── Bootstrap ─────────────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', async () => {
  wireEvents();
  await initSelectPage();
});
