// Supabase auth + background sync. Local data is the source the UI renders from; this module only
// reconciles it with the cloud. The Supabase anon/publishable key is public by design — every row and
// file is protected by Row Level Security (see supabase/setup.sql). No privileged key is ever used here.
import * as store from './store.js';
import { normMime } from './util.js';

const BUCKET = 'attachments';
const PAGE = 500;
const PUSH_CHUNK = 50;
const PULL_OVERLAP_MS = 60 * 1000; // re-read a minute of history each pull; merging is idempotent
const MAX_BACKOFF = 5 * 60 * 1000;

class SyncError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

let client = null, session = null, configured = false;
let running = false, again = false, timer = null, retryTimer = null, backoff = 15000;
let confirmedThisSession = false, lastError = null, authProblem = false, ownerConflict = false, offlineFlag = false;
let statusCb = () => {};
const blobFetches = new Map();
let unsubStore = null;

export function isConfigured(cfg) {
  return !!(cfg && /^https:\/\/[a-z0-9-]+\.supabase\.(co|in)\/?$/i.test(cfg.SUPABASE_URL || '')
    && typeof cfg.SUPABASE_ANON_KEY === 'string' && cfg.SUPABASE_ANON_KEY.length > 20
    && !/YOUR[-_]/i.test(cfg.SUPABASE_ANON_KEY));
}

export function getStatus() {
  const pending = store.pendingCount();
  let state;
  if (!configured) state = 'off';
  else if (!session) state = 'signed-out';
  else if (ownerConflict) state = 'owner';
  else if (authProblem) state = 'auth';
  else if (running) state = 'syncing';
  else if (lastError) state = 'error';
  else if (offlineFlag || (typeof navigator !== 'undefined' && navigator.onLine === false)) state = 'offline';
  else if (pending > 0 || !confirmedThisSession) state = pending > 0 ? 'pending' : 'syncing';
  else state = 'synced'; // only after a full cycle succeeded and nothing is waiting
  return {
    state, pending, configured, signedIn: !!session, email: session ? session.user.email : null,
    lastSyncedAt: store.getMeta('lastSyncedAt'), error: lastError,
  };
}
const emit = () => { try { statusCb(getStatus()); } catch (e) { console.error(e); } };

// ───────────── Init ─────────────
export async function initSync({ config, client: injected, onStatus } = {}) {
  statusCb = onStatus || statusCb;
  configured = !!injected || isConfigured(config);
  if (!configured) { emit(); return; }
  client = injected || globalThis.supabase.createClient(config.SUPABASE_URL, config.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'hg-auth' },
  });

  client.auth.onAuthStateChange((event, s) => {
    // Never call back into supabase synchronously from here (can deadlock); defer.
    setTimeout(async () => {
      const had = !!session;
      session = s || null;
      if (event === 'SIGNED_OUT') { confirmedThisSession = false; authProblem = false; ownerConflict = false; }
      if (session) { authProblem = false; if (!had || event === 'SIGNED_IN') requestSync(0); }
      emit();
    }, 0);
  });

  try {
    const { data } = await client.auth.getSession();
    session = data && data.session ? data.session : null;
  } catch { session = null; }

  if (unsubStore) unsubStore();
  unsubStore = store.onChange(info => {
    if (info && (info.remote || info.syncMarker)) { emit(); return; }
    if (running) again = true;
    emit();
    requestSync(1500);
  });
  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => { offlineFlag = false; backoff = 15000; requestSync(0); emit(); });
    window.addEventListener('offline', () => emit());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') requestSync(0); });
    setInterval(() => { if (document.visibilityState === 'visible') requestSync(0); }, 60 * 1000);
  }
  emit();
  if (session) requestSync(0);
}

// ───────────── Auth (email one-time code; the account is created by the gift-giver, sign-ups are off) ─────────────
function friendly(error) {
  const msg = String(error && error.message || error || '');
  if (/failed to fetch|network|load failed|offline/i.test(msg)) return 'No internet connection. Try again when you are online.';
  if (error && (error.status === 429 || /rate limit|too many|seconds/i.test(msg))) return 'Too many attempts. Please wait a minute and try again.';
  if (/signups? not allowed|user not found|not allowed for otp/i.test(msg)) return 'That email address has not been set up for this gift. Check the address, or ask Rahil.';
  if (/expired|invalid/i.test(msg)) return 'That code is wrong or has expired. Ask for a new one.';
  return msg || 'Something went wrong.';
}

export async function sendCode(email) {
  if (!client) throw new Error('Cloud backup is not set up in this copy of the app.');
  const { error } = await client.auth.signInWithOtp({ email: email.trim(), options: { shouldCreateUser: false } });
  if (error) throw new Error(friendly(error));
}
export async function verifyCode(email, token) {
  if (!client) throw new Error('Cloud backup is not set up in this copy of the app.');
  const { data, error } = await client.auth.verifyOtp({ email: email.trim(), token: token.trim(), type: 'email' });
  if (error) throw new Error(friendly(error));
  if (data && data.session) { session = data.session; authProblem = false; }
  requestSync(0);
  emit();
}
export async function signOut() {
  if (!client) return;
  await client.auth.signOut(); // local data stays on the device
  session = null; confirmedThisSession = false; emit();
}
export async function resolveOwner(accept) {
  if (!accept) { await signOut(); ownerConflict = false; emit(); return; }
  await store.setMeta('ownerUserId', session.user.id);
  ownerConflict = false; requestSync(0); emit();
}

// ───────────── Scheduling ─────────────
export function requestSync(delay = 0) {
  if (!client) return;
  clearTimeout(timer);
  timer = setTimeout(() => { cycle(); }, delay);
}

function classify(error, what) {
  const msg = String((error && error.message) || error || '');
  const status = error && (error.status || error.statusCode);
  if (error instanceof SyncError) return error;
  if (error instanceof TypeError || /failed to fetch|network|load failed|fetch/i.test(msg) || (typeof navigator !== 'undefined' && navigator.onLine === false)) return new SyncError('network', msg);
  if (status === 401 || /jwt|expired|not authenticated/i.test(msg)) return new SyncError('auth', msg);
  if (String(status) === '413' || /exceed|too large|payload/i.test(msg)) return new SyncError('size', `A ${what || 'file'} is too large for the cloud (limit 15 MB).`);
  if (error && (error.code === '42501' || String(status) === '403')) return new SyncError('permission', 'The cloud refused this change (permission). Try signing out and in again.');
  return new SyncError('server', msg || 'Unknown sync error');
}

async function ownerOk() {
  const owner = store.getMeta('ownerUserId');
  if (!owner) { await store.setMeta('ownerUserId', session.user.id); return true; }
  if (owner === session.user.id) return true;
  ownerConflict = true; emit(); return false;
}

async function cycle() {
  if (!client || !session) return;
  if (running) { again = true; return; }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) { offlineFlag = true; emit(); return; }
  if (!(await ownerOk())) return;
  running = true; again = false; emit();
  try {
    await pull();
    await pushBlobs();
    await pushRecords();
    await prefetchBlobs().catch(() => {});
    confirmedThisSession = true; lastError = null; offlineFlag = false; authProblem = false; backoff = 15000;
    await store.setMeta('lastSyncedAt', Date.now());
  } catch (raw) {
    const e = classify(raw);
    if (e.kind === 'network') { offlineFlag = true; scheduleRetry(); }
    else if (e.kind === 'auth') {
      let ok = false;
      try { const { data, error } = await client.auth.refreshSession(); ok = !error && data && data.session; if (ok) session = data.session; } catch { /* fall through */ }
      if (ok) { requestSync(500); } else { authProblem = true; }
    } else { lastError = e.message; scheduleRetry(); }
    console.warn('Sync paused:', e.kind); // never log record contents or tokens
  } finally {
    running = false;
    emit();
    if (again && !offlineFlag && !authProblem) requestSync(300);
  }
}
function scheduleRetry() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => requestSync(0), backoff);
  backoff = Math.min(backoff * 2, MAX_BACKOFF);
}
/** Manual "Sync now": clears the backoff and runs immediately. */
export function syncNow() { backoff = 15000; lastError = null; requestSync(0); emit(); }

// ───────────── Pull ─────────────
const toLocal = row => ({
  id: row.id, kind: row.kind, data: store.sanitize(row.kind, row.data),
  created_at: Date.parse(row.created_at), updated_at: Date.parse(row.updated_at), deleted: !!row.deleted,
});
const toIso = ms => new Date(ms).toISOString();

async function pull() {
  const cursor = store.getMeta('cursor');
  const since = cursor ? toIso(Date.parse(cursor) - PULL_OVERLAP_MS) : null;
  let newest = cursor ? Date.parse(cursor) : 0, newestRaw = cursor;
  for (let from = 0; ; from += PAGE) {
    let q = client.from('records').select('id,kind,data,created_at,updated_at,deleted,synced_at')
      .order('synced_at', { ascending: true }).order('id', { ascending: true }).range(from, from + PAGE - 1);
    if (since) q = q.gte('synced_at', since);
    const { data, error } = await q;
    if (error) throw classify(error);
    const rows = [];
    for (const r of data || []) {
      const t = Date.parse(r.synced_at);
      if (t > newest) { newest = t; newestRaw = r.synced_at; }
      if (store.KINDS.includes(r.kind)) rows.push(toLocal(r));
    }
    await store.applyRemote(rows);
    if (!data || data.length < PAGE) break;
  }
  if (newestRaw && newestRaw !== cursor) await store.setMeta('cursor', newestRaw);
}

// ───────────── Push ─────────────
async function pushBlobs() {
  const ids = await store.pendingBlobIds();
  for (const id of ids) {
    const rec = store.get(id);
    if (!rec || rec.deleted) continue; // record not saved yet (still being created) or deleted: leave alone
    const b = await store.getBlobRecord(id);
    if (!b) continue;
    const { error } = await client.storage.from(BUCKET).upload(`${session.user.id}/${id}`, b.blob, {
      contentType: b.mime || normMime(rec.data.mime) || 'application/octet-stream', upsert: false,
    });
    if (error && !(String(error.statusCode) === '409' || /already exists|duplicate/i.test(error.message || ''))) throw classify(error, rec.data.kind || 'attachment');
    await store.markBlobUploaded(id);
  }
}

async function pushRecords() {
  const uid = session.user.id;
  const dirty = [];
  for (const r of store.dirtyRecords()) {
    if (r.kind === 'att' && !r.deleted) {
      const b = await store.getBlobRecord(r.id);
      if (b && !b.uploaded) continue; // never publish an attachment record before its file is in the cloud
    }
    dirty.push(r);
  }
  for (let i = 0; i < dirty.length; i += PUSH_CHUNK) {
    const chunk = dirty.slice(i, i + PUSH_CHUNK);
    const rows = chunk.map(r => ({
      user_id: uid, id: r.id, kind: r.kind, data: r.data,
      created_at: toIso(r.created_at), updated_at: toIso(r.updated_at), deleted: r.deleted,
    }));
    const { data, error } = await client.from('records').upsert(rows, { onConflict: 'user_id,id' }).select('id');
    if (error) throw classify(error);
    const echoed = new Set((data || []).map(r => r.id));
    const rejected = [], removedFiles = [];
    for (const r of chunk) {
      if (echoed.has(r.id)) {
        await store.markSynced(r.id, r.updated_at);
        if (r.kind === 'att' && r.deleted) removedFiles.push(`${uid}/${r.id}`);
      } else rejected.push(r.id); // server holds a newer version: adopt it instead of overwriting
    }
    if (rejected.length) {
      const { data: theirs, error: e2 } = await client.from('records')
        .select('id,kind,data,created_at,updated_at,deleted,synced_at').in('id', rejected);
      if (e2) throw classify(e2);
      await store.applyRemote((theirs || []).filter(r => store.KINDS.includes(r.kind)).map(toLocal));
    }
    if (removedFiles.length) client.storage.from(BUCKET).remove(removedFiles).catch(() => {}); // best effort
  }
}

// ───────────── Attachment download (lazy + light prefetch) ─────────────
export function fetchBlob(id) {
  if (blobFetches.has(id)) return blobFetches.get(id);
  const p = (async () => {
    const local = await store.getBlob(id);
    if (local) return local;
    if (!client || !session || (typeof navigator !== 'undefined' && navigator.onLine === false)) return null;
    const { data, error } = await client.storage.from(BUCKET).download(`${session.user.id}/${id}`);
    if (error || !data) return null;
    await store.putBlob(id, data, { uploaded: 1 });
    return data;
  })().finally(() => blobFetches.delete(id));
  blobFetches.set(id, p);
  return p;
}

async function prefetchBlobs() {
  let n = 0;
  for (const att of store.all('att')) {
    if (n >= 10) break;
    if (await store.getBlobRecord(att.id)) continue;
    n++;
    await fetchBlob(att.id);
  }
}

// ───────────── Test hooks ─────────────
export async function runCycle() {
  while (running) await new Promise(r => setTimeout(r, 5));
  await cycle();
  while (running) await new Promise(r => setTimeout(r, 5));
}
export function _resetForTests() {
  clearTimeout(timer); clearTimeout(retryTimer);
  if (unsubStore) unsubStore(); unsubStore = null;
  client = null; session = null; configured = false; running = false; again = false;
  backoff = 15000; confirmedThisSession = false; lastError = null; authProblem = false; ownerConflict = false; offlineFlag = false;
  blobFetches.clear();
}
