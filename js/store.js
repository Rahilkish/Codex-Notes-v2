// Local-first data layer: IndexedDB (records + attachment blobs + meta), in-memory cache for rendering,
// legacy localStorage migration, merge rules shared by sync and import, and backup export/import.
import { cleanTags, cleanSubtasks, clampPct } from './logic.js';
import { dataUrlToBlob, blobToDataUrl, stableStringify, normMime } from './util.js';

export const SCHEMA_VERSION = 1;
export const KINDS = ['task', 'goal', 'item', 'note', 'att'];
const DB_NAME = 'harshitas-gift';
const DB_VERSION = 1;
export const MAX_BLOB_BYTES = 15 * 1024 * 1024;

let dbName = DB_NAME;
let db = null;                       // null => storage unavailable, app runs from memory only
let memoryOnly = false;
let cache = new Map();               // id -> record
let metaCache = new Map();
const memBlobs = new Map();          // used only when IndexedDB is unavailable
const listeners = new Set();

// ───────────── IndexedDB plumbing ─────────────
const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const txDone = tx => new Promise((res, rej) => {
  tx.oncomplete = () => res();
  tx.onerror = () => rej(tx.error);
  tx.onabort = () => rej(tx.error || new Error('Transaction aborted'));
});

export function isMemoryOnly() { return memoryOnly; }
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function notify(info) { for (const fn of listeners) { try { fn(info); } catch (e) { console.error('listener failed', e); } } }

export async function openStore({ name = DB_NAME } = {}) {
  dbName = name;
  cache = new Map(); metaCache = new Map();
  try {
    db = await new Promise((res, rej) => {
      if (typeof indexedDB === 'undefined') return rej(new Error('IndexedDB unavailable'));
      const r = indexedDB.open(dbName, DB_VERSION);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('records')) {
          const s = d.createObjectStore('records', { keyPath: 'id' });
          s.createIndex('kind', 'kind');
        }
        if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'key' });
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
      r.onblocked = () => rej(new Error('Database upgrade blocked by another tab'));
    });
    db.onversionchange = () => db.close();
    const tx = db.transaction(['records', 'meta'], 'readonly');
    const [recs, metas] = await Promise.all([
      req(tx.objectStore('records').getAll()),
      req(tx.objectStore('meta').getAll()),
    ]);
    cache = new Map(recs.map(r => [r.id, r]));
    metaCache = new Map(metas.map(m => [m.key, m.value]));
    memoryOnly = false;
  } catch (e) {
    console.error('Local database unavailable; running in memory only', e.message);
    db = null; memoryOnly = true;
  }
  await runSchemaMigrations();
  return { memoryOnly };
}

/** Test helpers. */
export function closeStore() { if (db) db.close(); db = null; }
export async function _resetForTests(name = dbName) {
  closeStore(); cache = new Map(); metaCache = new Map(); memBlobs.clear(); listeners.clear();
  if (typeof indexedDB !== 'undefined') await new Promise(res => { const r = indexedDB.deleteDatabase(name); r.onsuccess = r.onerror = r.onblocked = () => res(); });
}

async function persistRecords(recs) {
  if (!db || !recs.length) return;
  const tx = db.transaction('records', 'readwrite');
  const st = tx.objectStore('records');
  for (const r of recs) st.put(r);
  await txDone(tx);
}
function commit(recs, info = {}) {
  for (const r of recs) cache.set(r.id, r);
  notify({ ids: recs.map(r => r.id), ...info });
}

// ───────────── Meta ─────────────
export const getMeta = (k, d = null) => (metaCache.has(k) ? metaCache.get(k) : d);
export async function setMeta(k, v) {
  if (db) {
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ key: k, value: v });
    await txDone(tx);
  }
  metaCache.set(k, v);
}

// ───────────── Schema migrations (local data shape) ─────────────
// Add a function per version bump: MIGRATIONS[n] upgrades data from schema n-1 to n.
const MIGRATIONS = {
  1: async () => { /* v1 is the first IndexedDB schema; legacy localStorage import is handled separately */ },
};
async function runSchemaMigrations() {
  let v = getMeta('schemaVersion', 0);
  if (v > SCHEMA_VERSION) throw new Error('This device has data from a newer version of the app. Please update the app.');
  while (v < SCHEMA_VERSION) { v += 1; await MIGRATIONS[v](); await setMeta('schemaVersion', v); }
}

// ───────────── Sanitising (whitelist per kind) ─────────────
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const nstr = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : null);
const num = (v, d = null) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export function sanitize(kind, d = {}) {
  d = d && typeof d === 'object' ? d : {};
  switch (kind) {
    case 'task':
      return {
        title: str(d.title, 120),
        description: str(d.description, 500),
        subtasks: cleanSubtasks(d.subtasks),
        weight: ['light', 'solid', 'heavy'].includes(d.weight) ? d.weight : 'solid',
        progress: clampPct(d.progress),
        today: !!d.today,
        tags: cleanTags(d.tags),
        completed: !!d.completed,
        completedAt: num(d.completedAt),
        archived: !!d.archived,
        renewedAt: num(d.renewedAt),
        decayExempt: !!d.decayExempt,
        parentGoalId: nstr(d.parentGoalId, 100),
        parentGoalLabel: nstr(d.parentGoalLabel, 120),
        createdAt: num(d.createdAt, 0),
      };
    case 'goal':
      return { title: str(d.title, 100), description: str(d.description, 300), color: nstr(d.color, 16), progress: clampPct(d.progress) };
    case 'item':
      return {
        goalId: str(d.goalId, 100), label: str(d.label, 200), done: !!d.done,
        order: num(d.order, 0), linkedTaskId: nstr(d.linkedTaskId, 100),
        ...(d.pct !== undefined ? { pct: clampPct(d.pct) } : {}),   // only the internal "daily progress" setting record uses this
      };
    case 'note':
      return { text: str(d.text, 500), photoId: nstr(d.photoId, 120), audioId: nstr(d.audioId, 120) };
    case 'att':
      return {
        noteId: str(d.noteId, 100), kind: d.kind === 'audio' ? 'audio' : 'photo',
        mime: str(d.mime, 100), size: num(d.size, 0),
      };
    default:
      throw new Error(`Unknown record kind: ${kind}`);
  }
}

const nextTs = prev => Math.max(Date.now(), (prev || 0) + 1);

// ───────────── Reads ─────────────
export function all(kind) {
  const out = [];
  for (const r of cache.values()) if (r.kind === kind && !r.deleted) out.push(r);
  return out;
}
export const get = id => cache.get(id) || null;
export function allRecords() { return Array.from(cache.values()); }
export function dirtyRecords() { return allRecords().filter(r => r.dirty); }
export function pendingCount() { return dirtyRecords().length; }

// ───────────── Writes (local first, always marked dirty until the server confirms) ─────────────
export async function save(kind, id, data, opts = {}) {
  const prev = cache.get(id);
  const rec = {
    id, kind, data: sanitize(kind, data),
    created_at: prev ? prev.created_at : (opts.created_at || Date.now()),
    updated_at: nextTs(prev && prev.updated_at),
    deleted: false, dirty: 1,
  };
  await persistRecords([rec]);
  commit([rec]);
  return rec;
}
export async function saveMany(items) { // [{kind,id,data,created_at?}]
  const recs = items.map(({ kind, id, data, created_at }) => {
    const prev = cache.get(id);
    return {
      id, kind, data: sanitize(kind, data),
      created_at: prev ? prev.created_at : (created_at || Date.now()),
      updated_at: nextTs(prev && prev.updated_at), deleted: false, dirty: 1,
    };
  });
  await persistRecords(recs);
  commit(recs);
  return recs;
}
export async function update(id, fn) {
  const prev = cache.get(id);
  if (!prev || prev.deleted) return null;
  const data = fn(JSON.parse(JSON.stringify(prev.data)));
  return save(prev.kind, id, data);
}
export async function removeMany(ids) {
  const recs = [];
  for (const id of ids) {
    const prev = cache.get(id);
    if (!prev || prev.deleted) continue;
    recs.push({ ...prev, deleted: true, updated_at: nextTs(prev.updated_at), dirty: 1 });
  }
  await persistRecords(recs);
  commit(recs);
  for (const r of recs) if (r.kind === 'att') await deleteBlob(r.id).catch(() => {});
  return recs.length;
}
export const remove = id => removeMany([id]);

// ───────────── Blobs (photo / audio) ─────────────
export async function putBlob(id, blob, { uploaded = 0 } = {}) {
  if (blob.size > MAX_BLOB_BYTES) throw new Error('That file is too large to store (15 MB limit).');
  const rec = { id, blob, mime: normMime(blob.type), size: blob.size, uploaded };
  if (!db) { memBlobs.set(id, rec); return; }
  const tx = db.transaction('blobs', 'readwrite');
  tx.objectStore('blobs').put(rec);
  await txDone(tx);
}
export async function getBlobRecord(id) {
  if (!db) return memBlobs.get(id) || null;
  const tx = db.transaction('blobs', 'readonly');
  return (await req(tx.objectStore('blobs').get(id))) || null;
}
export async function getBlob(id) { const r = await getBlobRecord(id); return r ? r.blob : null; }
export async function markBlobUploaded(id) {
  const r = await getBlobRecord(id);
  if (!r) return;
  r.uploaded = 1;
  if (!db) { memBlobs.set(id, r); return; }
  const tx = db.transaction('blobs', 'readwrite');
  tx.objectStore('blobs').put(r);
  await txDone(tx);
}
export async function deleteBlob(id) {
  if (!db) { memBlobs.delete(id); return; }
  const tx = db.transaction('blobs', 'readwrite');
  tx.objectStore('blobs').delete(id);
  await txDone(tx);
}
export async function pendingBlobIds() {
  if (!db) return Array.from(memBlobs.values()).filter(r => !r.uploaded).map(r => r.id);
  const out = [];
  const tx = db.transaction('blobs', 'readonly');
  await new Promise((res, rej) => {
    const c = tx.objectStore('blobs').openCursor();
    c.onsuccess = () => { const cur = c.result; if (!cur) return res(); if (!cur.value.uploaded) out.push(cur.value.id); cur.continue(); };
    c.onerror = () => rej(c.error);
  });
  return out;
}

// ───────────── Merge rules (shared by cloud pull and backup import) ─────────────
/**
 * Per-record, timestamp based. Returns which side wins.
 *  - newer updated_at wins; a delete is just another (tombstone) version
 *  - exact tie with different content: deterministic tie-break so every device converges on the same winner
 */
export function decideMerge(local, incoming) {
  if (!local) return 'incoming';
  if (incoming.updated_at > local.updated_at) return 'incoming';
  if (incoming.updated_at < local.updated_at) return 'local';
  const a = stableStringify([incoming.deleted, incoming.data]);
  const b = stableStringify([local.deleted, local.data]);
  if (a === b) return 'same';
  return a > b ? 'incoming' : 'local';
}

async function logConflict(local) {
  const log = getMeta('conflicts', []).slice(-49);
  log.push({ at: Date.now(), id: local.id, kind: local.kind, replacedLocal: { data: local.data, deleted: local.deleted, updated_at: local.updated_at } });
  await setMeta('conflicts', log);
}

/** Merge rows coming from the server. Never touches dirty local data that is newer. */
export async function applyRemote(rows) {
  const writes = [];
  const droppedBlobs = [];
  for (const r of rows) {
    const loc = cache.get(r.id);
    const d = decideMerge(loc, r);
    if (d === 'incoming') {
      if (loc && loc.dirty && stableStringify(loc.data) !== stableStringify(r.data)) await logConflict(loc);
      writes.push({ ...r, dirty: 0 });
      if (r.kind === 'att' && r.deleted) droppedBlobs.push(r.id);
    } else if (d === 'same') {
      if (loc.dirty) writes.push({ ...loc, dirty: 0 });
    } else if (!loc.dirty) {
      writes.push({ ...loc, dirty: 1 }); // we hold something newer than the server: queue it
    }
  }
  if (writes.length) { await persistRecords(writes); commit(writes, { remote: true }); }
  for (const id of droppedBlobs) await deleteBlob(id).catch(() => {});
  return writes.length;
}

/** Clear the dirty flag only if the record has not been edited again while the push was in flight. */
export async function markSynced(id, sentUpdatedAt) {
  const r = cache.get(id);
  if (!r || r.updated_at !== sentUpdatedAt || !r.dirty) return;
  const rec = { ...r, dirty: 0 };
  await persistRecords([rec]);
  cache.set(id, rec);
  notify({ ids: [id], syncMarker: true });
}

// ───────────── Legacy (original "Codex" localStorage app) → new model ─────────────
function mk(kind, id, data, created, updated) {
  return { id: String(id), kind, data: sanitize(kind, data), created_at: created, updated_at: updated, deleted: false };
}

export function legacyToRecords({ tasks = [], notes = [], goals = [] }, now = Date.now()) {
  const records = [], blobs = [], warnings = [];
  const okArr = a => (Array.isArray(a) ? a : []);
  const taskById = new Map(okArr(tasks).filter(t => t && t.id).map(t => [t.id, t]));

  for (const t of okArr(tasks)) {
    if (!t || !t.id || typeof t.title !== 'string') { warnings.push('Skipped an unreadable task'); continue; }
    records.push(mk('task', t.id, {
      title: t.title, weight: t.weight, today: t.today, tags: [],
      completed: t.completed, completedAt: null, archived: t.archived,
      renewedAt: t.renewedAt, decayExempt: t.decayExempt,
      parentGoalId: t.parentGoalId, parentGoalLabel: t.parentGoalLabel,
      createdAt: typeof t.createdAt === 'number' ? t.createdAt : now,
    }, typeof t.createdAt === 'number' ? t.createdAt : now, now));
  }

  for (const n of okArr(notes)) {
    if (!n || !n.id) { warnings.push('Skipped an unreadable note'); continue; }
    const created = typeof n.createdAt === 'number' ? n.createdAt : now;
    const note = { text: n.text || '', photoId: null, audioId: null };
    for (const [field, kind] of [['photo', 'photo'], ['audio', 'audio']]) {
      if (typeof n[field] !== 'string' || !n[field].startsWith('data:')) continue;
      try {
        const blob = dataUrlToBlob(n[field]);
        const attId = `${n.id}_${kind === 'photo' ? 'p' : 'a'}`;
        records.push(mk('att', attId, { noteId: String(n.id), kind, mime: normMime(blob.type), size: blob.size }, created, now));
        blobs.push({ id: attId, blob });
        note[kind === 'photo' ? 'photoId' : 'audioId'] = attId;
      } catch (e) { warnings.push(`A ${kind} on one note could not be read and was skipped`); }
    }
    records.push(mk('note', n.id, note, created, now));
  }

  for (const g of okArr(goals)) {
    if (!g || !g.id || typeof g.title !== 'string') { warnings.push('Skipped an unreadable goal'); continue; }
    const created = typeof g.createdAt === 'number' ? g.createdAt : now;
    records.push(mk('goal', g.id, { title: g.title, description: g.description || '', color: g.color }, created, now));
    let order = 0;
    const addItem = (id, label, done, linkedTaskId) => {
      records.push(mk('item', id, { goalId: String(g.id), label, done, order: order++, linkedTaskId: linkedTaskId || null }, created + order, now));
    };
    for (const s of okArr(g.steps)) {
      if (!s || !s.id) continue;
      if (s.type === 'checklist') {
        const items = okArr(s.items).filter(i => i && i.id);
        if (!items.length) addItem(s.id, s.title || 'List', false);
        else for (const i of items) addItem(i.id, `${s.title || 'List'} › ${i.label || ''}`, !!i.done);
      } else {
        const linked = s.taskId ? taskById.get(s.taskId) : null;
        addItem(s.id, s.title || 'Step', !!s.completed || !!(linked && linked.completed), s.taskId);
      }
    }
  }
  return { records, blobs, warnings };
}

const LEGACY_KEYS = { tasks: 'codex-tasks', notes: 'codex-notes', goals: 'codex-goals' };

/**
 * One-time, non-destructive import of the original app's localStorage data.
 * The original localStorage keys are NEVER deleted or modified. Safe to re-run (ids are deterministic).
 */
export async function migrateLegacyLocalStorage(storage = globalThis.localStorage) {
  if (getMeta('legacyMigratedAt')) return { skipped: true };
  const raw = {}, errors = [];
  let found = false;
  try {
    for (const [name, key] of Object.entries(LEGACY_KEYS)) {
      const text = storage ? storage.getItem(key) : null;
      if (text === null) { raw[name] = []; continue; }
      found = true;
      try { raw[name] = JSON.parse(text); } catch { raw[name] = []; errors.push(`${key} could not be parsed`); }
    }
  } catch (e) { return { skipped: true, error: 'Browser storage is not readable' }; }
  if (!found) { await setMeta('legacyMigratedAt', Date.now()); return { found: false }; }

  const { records, blobs, warnings } = legacyToRecords(raw);
  const res = await importParsed({ records, blobs }, { mode: 'merge' });
  const missing = records.filter(r => !cache.has(r.id)).length;
  if (errors.length || missing) {
    return { found: true, ok: false, errors: errors.concat(missing ? [`${missing} records could not be saved`] : []), warnings };
  }
  await setMeta('legacyMigratedAt', Date.now());
  return { found: true, ok: true, ...res, warnings };
}

// ───────────── Backup / restore ─────────────
export async function exportBackup({ fetchMissingBlob } = {}) {
  const records = allRecords().map(({ id, kind, data, created_at, updated_at, deleted }) => ({ id, kind, data, created_at, updated_at, deleted }));
  const parts = [
    '{"app":"harshitas-gift","format":"backup","schemaVersion":', String(SCHEMA_VERSION),
    ',"exportedAt":', JSON.stringify(new Date().toISOString()),
    ',"records":', JSON.stringify(records),
    ',"conflicts":', JSON.stringify(getMeta('conflicts', [])),
    ',"blobs":[',
  ];
  let first = true, missing = 0, count = 0;
  for (const r of records) {
    if (r.kind !== 'att' || r.deleted) continue;
    let blob = await getBlob(r.id);
    if (!blob && fetchMissingBlob) blob = await fetchMissingBlob(r.id).catch(() => null);
    if (!blob) { missing++; continue; }
    parts.push((first ? '' : ',') + JSON.stringify({ id: r.id, mime: normMime(blob.type) || r.data.mime, dataUrl: await blobToDataUrl(blob) }));
    first = false; count++;
  }
  parts.push(']}');
  return { blob: new Blob(parts, { type: 'application/json' }), records: records.filter(r => !r.deleted).length, attachments: count, missingAttachments: missing };
}

const MIGRATE_BACKUP = {
  // n: (obj) => obj upgraded from schema n-1 to n. Nothing yet: v1 is the first backup format.
};

/** Parse + validate a backup (new format or the original app's data). Throws Error with a friendly message. */
export function parseBackup(text) {
  let obj;
  try { obj = JSON.parse(text); } catch { throw new Error('This file is not valid JSON, so it cannot be a backup.'); }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('This file is not a Harshita\'s Gift backup.');

  if (obj.app !== 'harshitas-gift') {
    if (obj.format === 'codex-legacy' || ['tasks', 'notes', 'goals'].some(k => Array.isArray(obj[k]))) {
      const { records, blobs } = legacyToRecords(obj);
      return { records, blobs, source: 'legacy', exportedAt: null };
    }
    throw new Error('This file is not a Harshita\'s Gift backup.');
  }
  if (obj.format !== 'backup') throw new Error('Unrecognised backup format.');
  if (!Number.isInteger(obj.schemaVersion) || obj.schemaVersion < 1) throw new Error('Backup has no valid version number.');
  if (obj.schemaVersion > SCHEMA_VERSION) throw new Error('This backup was made by a newer version of the app. Update the app first, then import again.');
  for (let v = obj.schemaVersion + 1; v <= SCHEMA_VERSION; v++) obj = MIGRATE_BACKUP[v](obj);

  if (!Array.isArray(obj.records)) throw new Error('Backup is missing its records.');
  const records = [], seen = new Set();
  for (const r of obj.records) {
    if (!r || typeof r.id !== 'string' || !r.id || r.id.length > 100 || !KINDS.includes(r.kind)
        || !Number.isFinite(r.created_at) || !Number.isFinite(r.updated_at) || typeof r.deleted !== 'boolean') {
      throw new Error('Backup contains a damaged record, so nothing was imported.');
    }
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    records.push({ id: r.id, kind: r.kind, data: sanitize(r.kind, r.data), created_at: r.created_at, updated_at: r.updated_at, deleted: r.deleted });
  }
  const blobs = [];
  for (const b of Array.isArray(obj.blobs) ? obj.blobs : []) {
    if (!b || typeof b.id !== 'string' || typeof b.dataUrl !== 'string' || !/^data:(image|audio)\/[\w.+-]+(;[^,]*)?,/.test(b.dataUrl)) {
      throw new Error('Backup contains a damaged attachment, so nothing was imported.');
    }
    const blob = dataUrlToBlob(b.dataUrl);
    if (blob.size > MAX_BLOB_BYTES) throw new Error('Backup contains an attachment that is too large.');
    blobs.push({ id: b.id, blob });
  }
  return { records, blobs, source: 'backup', exportedAt: obj.exportedAt || null };
}

export function summarise(records) {
  const live = records.filter(r => !r.deleted);
  const n = k => live.filter(r => r.kind === k).length;
  return { tasks: n('task'), goals: n('goal'), items: live.filter(r => r.kind === 'item' && r.data.goalId !== '__daily__').length, notes: n('note'), attachments: n('att') };
}

/**
 * mode 'merge'   (default, safe): per-record merge; newer wins; nothing local is removed.
 * mode 'replace': this device's data becomes exactly the backup. Records absent from the backup are
 *                 tombstoned (and sync as deletions); backup records are stamped "now" so they win over the cloud.
 */
export async function importParsed({ records, blobs }, { mode = 'merge' } = {}) {
  const writes = [];
  const now = Date.now();
  const incomingIds = new Set(records.map(r => r.id));
  let added = 0, updated = 0, removed = 0;

  for (const r of records) {
    const loc = cache.get(r.id);
    if (mode === 'replace') {
      writes.push({ ...r, updated_at: nextTs(Math.max(now, loc ? loc.updated_at : 0)), dirty: 1 });
      if (!loc) added++; else updated++;
      continue;
    }
    const d = decideMerge(loc, r);
    if (d === 'incoming') { writes.push({ ...r, dirty: 1 }); if (!loc) added++; else updated++; }
  }
  if (mode === 'replace') {
    for (const loc of cache.values()) {
      if (!incomingIds.has(loc.id) && !loc.deleted) { writes.push({ ...loc, deleted: true, updated_at: nextTs(Math.max(now, loc.updated_at)), dirty: 1 }); removed++; }
    }
  }
  const attIds = new Set(writes.concat(allRecords()).filter(r => r.kind === 'att' && !r.deleted).map(r => r.id));
  for (const b of blobs) {
    if (!attIds.has(b.id)) continue;
    if (!(await getBlobRecord(b.id))) await putBlob(b.id, b.blob, { uploaded: 0 });
  }
  await persistRecords(writes);
  commit(writes, { imported: true });
  for (const w of writes) if (w.kind === 'att' && w.deleted) await deleteBlob(w.id).catch(() => {});
  return { added, updated, removed };
}
