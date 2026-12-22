// Field Notes: text (140 chars), one photo, one audio clip. Media is kept as Blobs in IndexedDB
// (never as base64 in rows) and uploaded to a private Supabase Storage bucket by sync.js.
import * as store from './store.js';
import * as sync from './sync.js';
import { $, h, uid, fmtDateTime } from './util.js';
import { toast, confirmDialog } from './dialogs.js';

const MAX_RECORD_SECONDS = 180;
let pendingPhoto = null, pendingPhotoUrl = null;
let pendingAudio = null, pendingAudioUrl = null, previewAudio = null;
let noteQuery = '';
let recorder = null, recStream = null, isRecording = false, recTimer = null;
const urlCache = new Map();      // attachment id -> object URL
const audioCache = new Map();    // attachment id -> HTMLAudioElement

// ───────────── helpers ─────────────
async function decodeImage(file) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* try next */ }
    try { return await createImageBitmap(file); } catch { /* try next */ }
  }
  const url = URL.createObjectURL(file);
  try { const img = new Image(); img.src = url; await img.decode(); return img; } finally { URL.revokeObjectURL(url); }
}
/** Downscale big camera photos (max 1600px, JPEG) so storage and uploads stay small. Falls back to the original. */
export async function compressImage(file, maxEdge = 1600, quality = 0.85) {
  if (!/^image\//.test(file.type)) throw new Error('That file is not an image.');
  try {
    const src = await decodeImage(file);
    const w = src.width || src.naturalWidth, hgt = src.height || src.naturalHeight;
    const scale = Math.min(1, maxEdge / Math.max(w, hgt));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale); canvas.height = Math.round(hgt * scale);
    canvas.getContext('2d').drawImage(src, 0, 0, canvas.width, canvas.height);
    if (src.close) src.close();
    const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', quality));
    if (blob && (scale < 1 || blob.size < file.size)) return blob;
  } catch { /* keep original below */ }
  if (file.size > store.MAX_BLOB_BYTES) throw new Error('That photo is too large to store.');
  return file;
}

function pickAudioMime() {
  if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/aac', 'audio/ogg;codecs=opus'].find(t => MediaRecorder.isTypeSupported(t)) || '';
}
const setBars = (el, state) => { el.classList.remove('recording', 'playing'); if (state) el.classList.add(state); };

async function attachmentUrl(attId) {
  if (urlCache.has(attId)) return urlCache.get(attId);
  const blob = await store.getBlob(attId) || await sync.fetchBlob(attId);
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  urlCache.set(attId, url);
  return url;
}
function releaseAttachment(attId) {
  const u = urlCache.get(attId); if (u) URL.revokeObjectURL(u);
  urlCache.delete(attId);
  const a = audioCache.get(attId); if (a) a.pause();
  audioCache.delete(attId);
}

// ───────────── composer ─────────────
function resetComposer() {
  $('#form-note').reset();
  $('#char-count').textContent = '0 / 140';
  if (pendingPhotoUrl) URL.revokeObjectURL(pendingPhotoUrl);
  if (pendingAudioUrl) URL.revokeObjectURL(pendingAudioUrl);
  pendingPhoto = pendingPhotoUrl = pendingAudio = pendingAudioUrl = null;
  $('#photo-preview').classList.add('hidden');
  const ui = $('#audio-capture-ui'); ui.classList.add('hidden');
  $('#btn-play-preview').classList.add('hidden'); $('#btn-play-preview').textContent = '▶';
  setBars($('#capture-bars'), null);
  $('#audio-status-label').textContent = 'Ready';
  $('#btn-record').textContent = 'Record'; $('#btn-record').classList.remove('recording');
}

async function onPhoto(file) {
  if (!file) return;
  try {
    const blob = await compressImage(file);
    if (pendingPhotoUrl) URL.revokeObjectURL(pendingPhotoUrl);
    pendingPhoto = blob; pendingPhotoUrl = URL.createObjectURL(blob);
    $('#preview-img').src = pendingPhotoUrl;
    $('#photo-preview').classList.remove('hidden');
  } catch (e) { toast(e.message || 'Could not use that photo.'); }
}

function stopStream() { if (recStream) recStream.getTracks().forEach(t => t.stop()); recStream = null; }

async function toggleRecord() {
  const btn = $('#btn-record'), label = $('#audio-status-label'), bars = $('#capture-bars');
  if (isRecording) { recorder.stop(); return; }
  if (!navigator.mediaDevices || !window.MediaRecorder) { toast('Audio recording is not supported in this browser.'); return; }
  try {
    recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch { toast('Microphone access was blocked. Allow it in your browser settings to record.', { duration: 7000 }); return; }
  const mime = pickAudioMime();
  const chunks = [];
  recorder = new MediaRecorder(recStream, mime ? { mimeType: mime } : undefined);
  recorder.ondataavailable = e => { if (e.data && e.data.size > 0) chunks.push(e.data); };
  recorder.onstop = () => {
    clearTimeout(recTimer); stopStream(); isRecording = false;
    const blob = new Blob(chunks, { type: recorder.mimeType || mime || 'audio/webm' });
    setBars(bars, null); btn.textContent = 'Record'; btn.classList.remove('recording');
    if (!blob.size) { label.textContent = 'Nothing was recorded'; return; }
    if (pendingAudioUrl) URL.revokeObjectURL(pendingAudioUrl);
    pendingAudio = blob; pendingAudioUrl = URL.createObjectURL(blob);
    label.textContent = 'Recorded';
    $('#btn-play-preview').classList.remove('hidden');
  };
  recorder.start();
  isRecording = true;
  $('#audio-capture-ui').classList.remove('hidden');
  setBars(bars, 'recording'); label.textContent = 'Recording…';
  btn.textContent = '■ Stop'; btn.classList.add('recording');
  recTimer = setTimeout(() => { if (isRecording) recorder.stop(); }, MAX_RECORD_SECONDS * 1000);
}

function togglePreviewPlay() {
  const btn = $('#btn-play-preview'), bars = $('#capture-bars');
  if (!pendingAudioUrl) return;
  if (previewAudio && !previewAudio.paused) { previewAudio.pause(); previewAudio.currentTime = 0; btn.textContent = '▶'; setBars(bars, null); return; }
  previewAudio = new Audio(pendingAudioUrl);
  btn.textContent = '■'; setBars(bars, 'playing');
  previewAudio.onended = () => { btn.textContent = '▶'; setBars(bars, null); };
  previewAudio.play().catch(() => { btn.textContent = '▶'; setBars(bars, null); toast('Could not play that recording.'); });
}

async function saveNote(e) {
  e.preventDefault();
  if (isRecording) { toast('Stop the recording first.'); return; }
  const text = $('#input-note').value.trim();
  if (!text && !pendingPhoto && !pendingAudio) return;
  const noteId = uid('n');
  const items = [];
  const blobIds = [];
  try {
    const note = { text, photoId: null, audioId: null };
    if (pendingPhoto) {
      const id = `${noteId}_p`; await store.putBlob(id, pendingPhoto); blobIds.push(id);
      items.push({ kind: 'att', id, data: { noteId, kind: 'photo', mime: pendingPhoto.type, size: pendingPhoto.size } });
      note.photoId = id;
    }
    if (pendingAudio) {
      const id = `${noteId}_a`; await store.putBlob(id, pendingAudio); blobIds.push(id);
      items.push({ kind: 'att', id, data: { noteId, kind: 'audio', mime: pendingAudio.type, size: pendingAudio.size } });
      note.audioId = id;
    }
    items.push({ kind: 'note', id: noteId, data: note });
    await store.saveMany(items);
    resetComposer();
  } catch (err) {
    for (const id of blobIds) store.deleteBlob(id).catch(() => {});
    const quota = err && (err.name === 'QuotaExceededError' || /quota/i.test(err.message || ''));
    toast(quota ? 'This device is out of storage space. The note was not saved.' : (err.message || 'Could not save the note.'), { duration: 7000 });
  }
}

export function initNotes() {
  const nSearch = $('#notes-search'), nClear = $('#notes-search-clear');
  const nBox = $('#notes-search-box'), nToggle = $('#notes-search-toggle');
  nSearch.addEventListener('input', () => { noteQuery = nSearch.value; nClear.classList.toggle('hidden', !noteQuery); renderNotes(); });
  nClear.addEventListener('click', () => { nSearch.value = ''; noteQuery = ''; nClear.classList.add('hidden'); renderNotes(); nSearch.focus(); });
  nToggle.addEventListener('click', () => {
    const show = nBox.classList.contains('hidden');
    nBox.classList.toggle('hidden', !show);
    nToggle.setAttribute('aria-expanded', String(show));
    if (show) nSearch.focus();
    else { nSearch.value = ''; noteQuery = ''; nClear.classList.add('hidden'); renderNotes(); }
  });
  const ta = $('#input-note');
  ta.addEventListener('input', () => { $('#char-count').textContent = `${ta.value.length} / 140`; });
  $('#camera-input').addEventListener('change', e => { onPhoto(e.target.files[0]); e.target.value = ''; });
  $('#gallery-input').addEventListener('change', e => { onPhoto(e.target.files[0]); e.target.value = ''; });
  $('#btn-clear-photo').addEventListener('click', () => {
    if (pendingPhotoUrl) URL.revokeObjectURL(pendingPhotoUrl);
    pendingPhoto = pendingPhotoUrl = null; $('#photo-preview').classList.add('hidden');
  });
  if (!window.MediaRecorder || !navigator.mediaDevices) $('#btn-record').classList.add('hidden');
  $('#btn-record').addEventListener('click', toggleRecord);
  $('#btn-play-preview').addEventListener('click', togglePreviewPlay);
  $('#btn-clear-audio').addEventListener('click', () => {
    if (isRecording && recorder) { recorder.onstop = () => { stopStream(); isRecording = false; }; clearTimeout(recTimer); recorder.stop(); }
    if (pendingAudioUrl) URL.revokeObjectURL(pendingAudioUrl);
    pendingAudio = pendingAudioUrl = null;
    $('#audio-capture-ui').classList.add('hidden'); $('#btn-play-preview').classList.add('hidden');
    setBars($('#capture-bars'), null); $('#audio-status-label').textContent = 'Ready';
    $('#btn-record').textContent = 'Record'; $('#btn-record').classList.remove('recording');
  });
  $('#form-note').addEventListener('submit', saveNote);

  store.onChange(info => {
    if (info.syncMarker) return;
    if (!info.ids || info.ids.some(id => { const r = store.get(id); return r && (r.kind === 'note' || r.kind === 'att'); })) renderNotes();
  });
}

// ───────────── list ─────────────
export function renderNotes() {
  const terms = noteQuery.toLowerCase().split(/\s+/).filter(Boolean);
  const all = store.all('note').sort((a, b) => b.created_at - a.created_at);
  const notes = all.filter(n => terms.every(t => (n.data.text || '').toLowerCase().includes(t)));
  const list = $('#notes-list');
  if (!notes.length) { list.replaceChildren(h('li', { class: 'empty' }, all.length ? 'No notes match your search.' : 'No field notes yet.')); return; }
  list.replaceChildren(...notes.map(noteRow));
}

function noteRow(n) {
  const { text, photoId, audioId } = n.data;
  const li = h('li', { class: 'note' });
  li.append(h('div', { class: 'note-head' },
    h('span', { text: fmtDateTime(n.created_at) }),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Delete this note', onclick: () => deleteNote(n) }, '✕')));

  if (photoId && store.get(photoId) && !store.get(photoId).deleted) {
    const img = h('img', { class: 'note-photo', alt: 'Photo attached to this note', loading: 'lazy' });
    const cached = urlCache.get(photoId);
    if (cached) img.src = cached;
    else attachmentUrl(photoId).then(u => { if (u) img.src = u; else img.alt = 'Photo not available on this device yet'; });
    li.append(img);
  }
  if (text) li.append(h('p', { class: 'note-text', text }));
  if (audioId && store.get(audioId) && !store.get(audioId).deleted) li.append(audioWidget(audioId));
  return li;
}

function audioWidget(attId) {
  const btn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Play audio note', disabled: true }, '…');
  const bars = h('div', { class: 'note-audio-bars', 'aria-hidden': 'true' }, ...[1, 2, 3, 4, 5].map(() => h('span', { class: 'bar' })));
  const wrap = h('div', { class: 'note-audio' }, btn, bars);

  const wire = url => {
    let audio = audioCache.get(attId);
    if (!audio) { audio = new Audio(url); audio.preload = 'auto'; audioCache.set(attId, audio); }
    btn.disabled = false; btn.textContent = '▶';
    audio.onended = audio.onpause = () => { btn.textContent = '▶'; btn.setAttribute('aria-label', 'Play audio note'); bars.classList.remove('playing'); };
    btn.onclick = () => {
      if (!audio.paused) { audio.pause(); audio.currentTime = 0; return; }
      btn.textContent = '■'; btn.setAttribute('aria-label', 'Stop audio note'); bars.classList.add('playing');
      audio.play().catch(() => { btn.textContent = '▶'; bars.classList.remove('playing'); toast('Could not play that audio note.'); });
    };
  };
  const cached = urlCache.get(attId);
  if (cached) wire(cached);
  else attachmentUrl(attId).then(u => { if (u) wire(u); else btn.textContent = '–'; });
  return wrap;
}

async function deleteNote(n) {
  if (!(await confirmDialog('Delete this note and its photo or audio? This can’t be undone.'))) return;
  const ids = [n.id, ...store.all('att').filter(a => a.data.noteId === n.id).map(a => a.id)];
  try { await store.removeMany(ids); } catch { toast('Could not delete the note.'); return; }
  ids.forEach(releaseAttachment);
}
