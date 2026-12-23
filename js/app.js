// App shell: navigation, welcome screen, sync status, settings (account, backup, install, about), service worker.
import * as store from './store.js';
import * as sync from './sync.js';
import { $, $$, h, fmtRelative } from './util.js';
import { APP_VERSION } from './version.js';
import { toast, confirmDialog, openDialog, closeDialog } from './dialogs.js';
import { initTasks, renderTasks, runDecay } from './tasks.js';
import { initNotes, renderNotes } from './notes.js';
import { initGoals, renderGoals } from './goals.js';

const WELCOME_KEY = 'hg_welcome_seen_v1';
let lastStatus = null;
let bannerDismissed = false, ownerAsked = false;
let deferredInstall = null;
let settingsUi = { codeSentTo: null, authMsg: '', backupMsg: '', plan: null, rendered: null };
let swReg = null, updateWaiting = null;

// ───────────── Navigation ─────────────
function initNav() {
  $$('.nav-btn').forEach(btn => btn.addEventListener('click', () => {
    $$('.nav-btn').forEach(b => b.removeAttribute('aria-current'));
    btn.setAttribute('aria-current', 'page');
    $$('.view').forEach(v => v.classList.add('hidden'));
    $(`#view-${btn.dataset.view}`).classList.remove('hidden');
    $('#fab').classList.toggle('hidden', btn.dataset.view !== 'tasks');
    $('#main').scrollTop = 0;
  }));
}

// ───────────── Welcome screen (once; revisit from About) ─────────────
function welcomeSeen() { try { return localStorage.getItem(WELCOME_KEY) === '1'; } catch { return false; } }
function showSplash() {
  const splash = $('#splash');
  splash.classList.remove('hidden');
  $('#splash-continue').focus();
}
function initSplash() {
  const img = $('#splash-logo');
  const missing = () => { img.classList.add('hidden'); $('#splash-logo-missing').classList.remove('hidden'); };
  img.addEventListener('error', missing);
  if (img.complete && img.naturalWidth === 0) missing();
  $('#splash-continue').addEventListener('click', () => {
    $('#splash').classList.add('hidden');
    try { localStorage.setItem(WELCOME_KEY, '1'); } catch { /* storage blocked: splash may show again, never blocks */ }
    store.setMeta('welcomeSeen', true).catch(() => {});
  });
  if (!welcomeSeen()) showSplash();
}

// ───────────── Sync status ─────────────
const LABELS = {
  off: 'Local only', 'signed-out': 'Not backed up', syncing: 'Syncing…', synced: 'Synced',
  pending: 'Changes pending', offline: 'Offline', error: 'Sync problem', auth: 'Sign in again', owner: 'Account check',
};
function syncDetail(s) {
  const n = s.pending;
  switch (s.state) {
    case 'off': return 'Cloud backup is not set up in this copy of the app. Your data is saved on this device only — use “Export backup” below regularly.';
    case 'signed-out': return 'Not signed in. Your data is saved on this device only.';
    case 'syncing': return 'Syncing…';
    case 'synced': return `Everything is backed up. Last synced ${s.lastSyncedAt ? fmtRelative(s.lastSyncedAt) : 'just now'}.`;
    case 'pending': return `${n} change${n === 1 ? '' : 's'} saved on this device, waiting to sync.`;
    case 'offline': return n ? `You’re offline. ${n} change${n === 1 ? '' : 's'} saved on this device will sync when you’re back online.` : 'You’re offline. Changes will sync when you’re back online.';
    case 'error': return `Sync hit a problem (${s.error}). Your data is safe on this device and the app will keep retrying.`;
    case 'auth': return 'Your sign-in has expired. Sign in again to resume syncing. Your data on this device is safe.';
    case 'owner': return 'This device holds data from a different account.';
    default: return '';
  }
}
function renderStatus(s) {
  lastStatus = s;
  const pill = $('#sync-pill');
  pill.dataset.state = s.state;
  $('#sync-text').textContent = s.state === 'offline' && s.pending ? `Offline · ${s.pending} pending` : LABELS[s.state];

  const banner = $('#banner');
  const wantBanner = !bannerDismissed && (s.state === 'signed-out' || s.state === 'auth');
  banner.classList.toggle('hidden', !wantBanner);
  if (wantBanner) {
    banner.replaceChildren(
      h('span', { text: s.state === 'auth' ? 'Cloud sync is paused — please sign in again.' : 'Your data is only on this device. Sign in once to back it up and use it on other devices.' }),
      ' ',
      h('button', { type: 'button', class: 'btn btn-quiet', onclick: openSettings }, 'Sign in'),
      h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => { bannerDismissed = true; banner.classList.add('hidden'); } }, 'Later'));
  }
  if (s.state === 'owner' && !ownerAsked) {
    ownerAsked = true;
    confirmDialog('This device already holds data from a different account. Continue and add that data to the account you just signed in with? Choose Cancel to sign out.', 'Continue')
      .then(ok => sync.resolveOwner(ok));
  }
  if ($('#dlg-settings').open) refreshSyncDetail(s);
}

// ───────────── Settings ─────────────
function openSettings() { buildSettings(); openDialog($('#dlg-settings')); }

function refreshSyncDetail(s) {
  const el = $('#sync-detail');
  if (!el) return;
  if (settingsUi.rendered !== s.signedIn || settingsUi.configured !== s.configured) { buildSettings(); return; }
  el.textContent = syncDetail(s);
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
const stamp = () => new Date().toISOString().slice(0, 10);

async function doExport({ quiet = false } = {}) {
  const r = await store.exportBackup({ fetchMissingBlob: id => sync.fetchBlob(id) });
  download(r.blob, `harshitas-gift-backup-${stamp()}.json`);
  await store.setMeta('lastExportAt', Date.now()).catch(() => {});
  const msg = `Backup downloaded: ${r.records} items, ${r.attachments} photos/audio.`
    + (r.missingAttachments ? ` ${r.missingAttachments} attachment${r.missingAttachments === 1 ? ' is' : 's are'} not on this device yet and could not be included — go online and export again.` : '');
  if (!quiet) { settingsUi.backupMsg = msg; buildSettings(); }
  return r;
}

async function onImportFile(file) {
  if (!file) return;
  try {
    if (file.size > 300 * 1024 * 1024) throw new Error('That file is too large to be a backup.');
    settingsUi.plan = { ...store.parseBackup(await file.text()), name: file.name };
    settingsUi.backupMsg = '';
  } catch (e) { settingsUi.plan = null; settingsUi.backupMsg = e.message; }
  buildSettings();
}

async function runImport(mode) {
  const plan = settingsUi.plan; if (!plan) return;
  try {
    if (mode === 'replace') {
      const ok = await confirmDialog('Replace everything on this device (and, once synced, in your cloud backup) with this file? A backup of your current data will be downloaded first.', 'Replace');
      if (!ok) return;
      await doExport({ quiet: true });
    }
    const r = await store.importParsed(plan, { mode });
    settingsUi.plan = null;
    settingsUi.backupMsg = mode === 'merge'
      ? `Merged: ${r.added} added, ${r.updated} updated. Nothing on this device was removed.`
      : `Replaced: ${r.added} added, ${r.updated} updated, ${r.removed} removed.`;
  } catch (e) {
    settingsUi.backupMsg = (e && e.name === 'QuotaExceededError') ? 'This device ran out of storage during import. Nothing was lost; free some space and try again.' : `Import failed: ${e.message}`;
  }
  buildSettings();
}

function accountSection(s) {
  if (!s.configured) return h('div', { class: 'settings-sec' }, h('h3', { text: 'Backup & sync' }), h('p', { id: 'sync-detail', class: 'muted', text: syncDetail(s) }));
  if (s.signedIn) {
    return h('div', { class: 'settings-sec' }, h('h3', { text: 'Backup & sync' }),
      h('p', { text: `Signed in as ${s.email}` }),
      h('p', { id: 'sync-detail', class: 'muted', text: syncDetail(s) }),
      h('div', { class: 'row row-wrap' },
        h('button', { type: 'button', class: 'btn', onclick: () => { sync.syncNow(); toast('Syncing…'); } }, 'Sync now'),
        h('button', { type: 'button', class: 'btn', onclick: async () => { if (await confirmDialog('Sign out? Your data stays on this device, but it will stop backing up until you sign in again.', 'Sign out')) { await sync.signOut(); } } }, 'Sign out')));
  }
  const emailInput = h('input', { type: 'email', id: 'auth-email', autocomplete: 'email', inputmode: 'email', autocapitalize: 'off', placeholder: 'Email address', 'aria-label': 'Email address', value: settingsUi.codeSentTo || '' });
  const msg = h('p', { id: 'auth-msg', class: 'small', role: 'alert', text: settingsUi.authMsg });
  const sendForm = h('form', { onsubmit: async e => {
    e.preventDefault();
    const email = emailInput.value.trim(); if (!email) return;
    settingsUi.authMsg = 'Sending…'; msg.textContent = settingsUi.authMsg;
    try { await sync.sendCode(email); settingsUi.codeSentTo = email; settingsUi.authMsg = `We emailed a code to ${email}. Enter it below.`; }
    catch (err) { settingsUi.authMsg = err.message; }
    buildSettings();
  } }, emailInput,
    h('div', { class: 'row', style: null }, h('button', { type: 'submit', class: 'btn btn-primary' }, settingsUi.codeSentTo ? 'Send a new code' : 'Email me a code')));
  const parts = [h('h3', { text: 'Back up & sync' }),
    h('p', { id: 'sync-detail', class: 'muted', text: syncDetail(s) }),
    h('p', { class: 'small', text: 'One-time email verification: we’ll send a code to the address set up for this gift. After that, your tasks and notes back up automatically and can be restored on a new phone.' }),
    sendForm];
  if (settingsUi.codeSentTo) {
    const codeInput = h('input', { type: 'text', id: 'auth-code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 10, placeholder: 'Code from the email', 'aria-label': 'Verification code' });
    parts.push(h('form', { onsubmit: async e => {
      e.preventDefault();
      const code = codeInput.value.replace(/\s+/g, ''); if (!code) return;
      try { await sync.verifyCode(settingsUi.codeSentTo, code); settingsUi = { ...settingsUi, codeSentTo: null, authMsg: '' }; toast('Signed in. Syncing…'); }
      catch (err) { settingsUi.authMsg = err.message; }
      buildSettings();
    } }, codeInput, h('div', { class: 'row' }, h('button', { type: 'submit', class: 'btn btn-primary' }, 'Verify and sign in'))));
  }
  parts.push(msg);
  return h('div', { class: 'settings-sec' }, ...parts);
}

function backupSection() {
  const plan = settingsUi.plan;
  const kids = [h('h3', { text: 'Backup file' }),
    h('p', { class: 'small muted', text: 'A complete copy of your tasks, notes, checklists, photos and audio. Keep one somewhere safe as a second safety net.' }),
    h('div', { class: 'row row-wrap' },
      h('button', { type: 'button', class: 'btn', onclick: async e => { e.currentTarget.disabled = true; try { await doExport(); } catch (err) { settingsUi.backupMsg = `Export failed: ${err.message}`; buildSettings(); } } }, 'Export backup'),
      h('label', { class: 'btn', for: 'import-file' }, 'Import backup…'),
      h('input', { type: 'file', id: 'import-file', class: 'sr-only', accept: 'application/json,.json', onchange: e => onImportFile(e.target.files[0]) }))];
  if (plan) {
    const c = store.summarise(plan.records);
    kids.push(h('div', { class: 'card-form' },
      h('p', { text: `“${plan.name}” contains ${c.tasks} daily tasks, ${c.notes} field notes, ${c.goals} long-term tasks (${c.items} checklist items) and ${c.attachments} photos/audio.` }),
      h('p', { class: 'small muted', text: 'Merge adds anything missing and keeps whichever version is newer. It never removes anything. Replace makes this device match the file exactly.' }),
      h('div', { class: 'row row-wrap' },
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => runImport('merge') }, 'Merge (recommended)'),
        h('button', { type: 'button', class: 'btn btn-danger', onclick: () => runImport('replace') }, 'Replace everything'),
        h('button', { type: 'button', class: 'btn', onclick: () => { settingsUi.plan = null; buildSettings(); } }, 'Cancel'))));
  }
  if (settingsUi.backupMsg) kids.push(h('p', { class: 'small', role: 'status', text: settingsUi.backupMsg }));
  return h('div', { class: 'settings-sec' }, ...kids);
}

function installSection() {
  return h('div', { class: 'settings-sec' }, h('h3', { text: 'Add to your home screen' }),
    deferredInstall ? h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-primary', onclick: async () => { deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; buildSettings(); } }, 'Install app')) : null,
    h('p', { class: 'small', text: 'iPhone (Safari):' }),
    h('ol', { class: 'steps small' }, h('li', { text: 'Tap the Share button.' }), h('li', { text: 'Choose “Add to Home Screen”.' }), h('li', { text: 'Tap Add.' })),
    h('p', { class: 'small', text: 'Android (Chrome):' }),
    h('ol', { class: 'steps small' }, h('li', { text: 'Tap the ⋮ menu.' }), h('li', { text: 'Choose “Install app” or “Add to Home screen”.' })));
}

function aboutSection() {
  const logo = h('img', { class: 'about-logo', src: 'assets/harshita-logo.webp', alt: 'Harshita Jhantani Designs' });
  logo.addEventListener('error', () => logo.remove());
  return h('div', { class: 'settings-sec' }, h('h3', { text: 'About' }), logo,
    h('p', {}, h('strong', { text: 'Harshita’s Gift' })),
    h('p', { text: 'A gift from Kiara' }),
    h('p', { class: 'muted small' }, 'Made by ', h('a', { href: 'YOUR-LINK-HERE', target: '_blank', rel: 'noopener noreferrer' }, 'Rahil')),
    h('p', { class: 'muted small', text: `Version ${APP_VERSION}` }),
    h('div', { class: 'row row-wrap' },
      h('button', { type: 'button', class: 'btn', onclick: () => { closeDialog($('#dlg-settings')); showSplash(); } }, 'Show welcome screen'),
      h('button', { type: 'button', class: 'btn', onclick: checkForUpdate }, 'Check for updates')));
}

function buildSettings() {
  const s = lastStatus || sync.getStatus();
  settingsUi.rendered = s.signedIn; settingsUi.configured = s.configured;
  $('#settings-body').replaceChildren(accountSection(s), backupSection(), installSection(), aboutSection());
}

// ───────────── Service worker / updates ─────────────
async function checkForUpdate() {
  if (!swReg) { toast('Updates are checked automatically when you are online.'); return; }
  try { await swReg.update(); } catch { toast('Could not check for updates right now.'); return; }
  if (updateWaiting || swReg.waiting) promptUpdate(updateWaiting || swReg.waiting); else toast('You have the latest version.');
}
function promptUpdate(worker) {
  updateWaiting = worker;
  toast('A new version is ready.', { action: 'Update now', duration: 0, onAction: () => worker.postMessage({ type: 'SKIP_WAITING' }) });
}
async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloading) { reloading = true; location.reload(); } });
  try {
    swReg = await navigator.serviceWorker.register('./sw.js');
    if (swReg.waiting && hadController) promptUpdate(swReg.waiting);
    swReg.addEventListener('updatefound', () => {
      const w = swReg.installing;
      if (w) w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) promptUpdate(w); });
    });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') swReg.update().catch(() => {}); });
  } catch (e) { console.warn('Service worker not registered:', e.message); }
}

// ───────────── Boot ─────────────
async function boot() {
  initNav();
  initSplash(); // shown immediately; never waits on storage or the network
  $('#btn-settings').addEventListener('click', openSettings);
  $('#sync-pill').addEventListener('click', openSettings);
  $('#settings-close').addEventListener('click', () => closeDialog($('#dlg-settings')));
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; });

  let storeOk = true;
  try { await store.openStore(); }
  catch (e) {
    storeOk = false;
    $('#banner').classList.remove('hidden');
    $('#banner').textContent = e.message || 'The local database could not be opened.';
  }
  if (storeOk) {
    if (store.isMemoryOnly()) {
      $('#banner').classList.remove('hidden');
      $('#banner').textContent = 'This browser is blocking on-device storage (private mode?). Your changes will be lost when you close the app. Open it in a normal window.';
    }
    try {
      const mig = await store.migrateLegacyLocalStorage();
      if (mig.found && mig.ok) toast('Your existing tasks, notes and goals were carried over.', { duration: 6000 });
      else if (mig.found && !mig.ok) { $('#banner').classList.remove('hidden'); $('#banner').textContent = `Some earlier data could not be imported (${mig.errors.join('; ')}). Your original data has not been touched.`; }
    } catch (e) { console.error('Legacy migration failed', e.message); }
    await runDecay().catch(() => {});
    initTasks(); initNotes(); initGoals();
    renderTasks(); renderNotes(); renderGoals();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }
  await sync.initSync({ config: window.HG_CONFIG, onStatus: renderStatus });
  renderStatus(sync.getStatus());
  registerSW();
}

boot().catch(e => { console.error(e); toast('Something went wrong starting the app. Please reload.', { duration: 0 }); });
