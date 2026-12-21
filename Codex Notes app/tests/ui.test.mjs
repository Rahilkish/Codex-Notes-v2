import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const root = new URL('../', import.meta.url);
const html = fs.readFileSync(new URL('index.html', root), 'utf8').replace(/<script[^>]*><\/script>/g, '');

async function boot(legacy) {
  const dom = new JSDOM(html, { url: 'https://example.github.io/harshitas-gift/', pretendToBeVisual: true });
  const w = dom.window;
  w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  w.HTMLDialogElement.prototype.close = function (v) { this.removeAttribute('open'); if (v !== undefined) this.returnValue = v; this.dispatchEvent(new w.Event('close')); };
  w.HTMLElement.prototype.focus = function () {};
  w.CSS = { escape: s => s };
  if (legacy) for (const [k, v] of Object.entries(legacy)) w.localStorage.setItem(k, v);
  w.HG_CONFIG = { SUPABASE_URL: 'https://YOUR-PROJECT-REF.supabase.co', SUPABASE_ANON_KEY: 'YOUR-ANON-OR-PUBLISHABLE-KEY' };
  for (const k of ['window', 'document', 'localStorage', 'navigator', 'HTMLElement', 'Event', 'URL']) {
    if (k === 'URL') continue;
    Object.defineProperty(globalThis, k, { value: w[k === 'window' ? 'window' : k], configurable: true, writable: true });
  }
  globalThis.CSS = w.CSS; globalThis.KeyboardEvent = w.KeyboardEvent;
  globalThis.window = w; globalThis.document = w.document;
  globalThis.crypto ??= w.crypto;
  const errors = []; w.addEventListener('error', e => errors.push(e.message));
  await import('../js/app.js?ui=' + Math.random());
  await new Promise(r => setTimeout(r, 300));
  return { w, d: w.document, errors };
}
test.after(() => setTimeout(() => process.exit(process.exitCode || 0), 100));
const tick = (ms = 60) => new Promise(r => setTimeout(r, ms));
const type = (w, el, v) => { el.value = v; el.dispatchEvent(new w.Event('input', { bubbles: true })); };

test('UI: boots, welcome shows once, daily tasks flow with tags/search/progress, goals, notes, no Drive/Obsidian', async () => {
  const legacy = {
    'codex-tasks': JSON.stringify([{ id: 't_old', title: 'Old task', weight: 'solid', createdAt: Date.now(), completed: false, archived: false }]),
    'codex-goals': JSON.stringify([{ id: 'g_old', title: 'Old goal', description: 'd', color: '#fff', createdAt: 1, steps: [{ id: 's1', type: 'task', title: 'Step one', completed: false }] }]),
  };
  const { w, d, errors } = await boot(legacy);
  assert.deepEqual(errors, []);
  const $ = s => d.querySelector(s);

  // welcome
  assert.ok(!$('#splash').classList.contains('hidden'));
  assert.ok($('#splash').textContent.includes('A gift from Kiara') && $('#splash').textContent.includes('Made by Rahil'));
  $('#splash-continue').click();
  assert.ok($('#splash').classList.contains('hidden'));
  assert.equal(w.localStorage.getItem('hg_welcome_seen_v1'), '1');

  // migrated legacy task is shown; progress 0 of 1
  assert.ok($('#task-list').textContent.includes('Old task'));
  assert.equal($('#progress-text').textContent, '0 of 1 completed');

  // add a task with two tags
  type(w, $('#input-title'), 'Buy Fabric');
  const tagInput = $('#new-task-tags input');
  type(w, tagInput, 'Shopping,');
  type(w, tagInput, 'urgent'); tagInput.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  $('#form-task').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
  await tick();
  assert.ok($('#task-list').textContent.includes('Buy Fabric'));
  assert.equal($('#progress-text').textContent, '0 of 2 completed');
  const chips = [...d.querySelectorAll('#task-list .chip')].map(c => c.textContent);
  assert.deepEqual(chips, ['Shopping', 'urgent']);

  // search by tag, case-insensitive, doesn't change totals
  type(w, $('#task-search'), 'SHOPPING'); await tick();
  assert.equal(d.querySelectorAll('#task-list .task').length, 1);
  assert.equal($('#progress-text').textContent, '0 of 2 completed');
  $('#search-clear').click(); await tick();
  assert.equal(d.querySelectorAll('#task-list .task').length, 2);

  // complete → 1 of 2, tray, undo → back
  d.querySelectorAll('#task-list .check')[1].click(); await tick();
  assert.equal($('#progress-text').textContent, '1 of 2 completed');
  assert.equal($('#progress-bar').getAttribute('aria-valuenow'), '50');
  assert.ok($('#done-tray').textContent.includes('1 done today'));
  $('#done-tray .tray-toggle').click(); await tick();
  $('#done-tray .tray-row button').click(); await tick();
  assert.equal($('#progress-text').textContent, '0 of 2 completed');

  // delete via edit dialog + confirm
  d.querySelectorAll('#task-list .task .icon-btn')[1].click();
  assert.equal($('#edit-task-title').value, 'Buy Fabric');
  $('#edit-task-delete').click(); await tick();
  $('#confirm-ok').click(); await tick();
  assert.equal($('#progress-text').textContent, '0 of 1 completed');

  // goals: migrated goal + items; add/complete/edit/delete item; progress bar not affected
  d.querySelector('[data-view="goals"]').click();
  assert.ok($('#goals-list').textContent.includes('Old goal'));
  $('.goal-toggle').click(); await tick();
  assert.ok($('#goals-list').textContent.includes('Step one'));
  const add = $('.add-item input'); type(w, add, 'Second item');
  $('.add-item').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true })); await tick();
  assert.ok($('#goals-list').textContent.includes('Second item'));
  $('.item .check').click(); await tick();
  assert.ok($('#goals-list').textContent.includes('1 of 2 done'));
  assert.equal($('#progress-text').textContent, '0 of 1 completed');
  $('#btn-add-goal').click(); type(w, $('#goal-title'), 'New goal');
  $('#form-goal').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true })); await tick();
  assert.ok($('#goals-list').textContent.includes('New goal'));

  // notes: text-only note
  d.querySelector('[data-view="field-notes"]').click();
  type(w, $('#input-note'), 'a heron <b>x</b>');
  $('#form-note').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true })); await tick(100);
  assert.ok($('#notes-list').textContent.includes('a heron <b>x</b>'));
  assert.equal($('#notes-list b'), null, 'user text is never interpreted as HTML');

  // no Drive / Obsidian remnants anywhere
  const all = d.documentElement.outerHTML.toLowerCase();
  for (const bad of ['obsidian', 'google', 'drive', 'oauth', 'creative codex']) assert.ok(!all.includes(bad), bad);
  assert.equal($('#sync-text').textContent, 'Local only');
});

test('static files: no Drive/Obsidian references and no service-role key', () => {
  for (const f of ['index.html', 'style.css', 'config.js', 'sw.js', 'js/app.js', 'js/sync.js', 'js/store.js', 'js/tasks.js', 'js/goals.js', 'js/notes.js']) {
    const t = fs.readFileSync(new URL(f, root), 'utf8').toLowerCase();
    for (const bad of ['obsidian', 'googleapis', 'accounts.google', 'service_role', 'drive.js', 'gapi']) assert.ok(!t.includes(bad) || (f === 'config.js' && bad === 'service_role'), `${f} contains ${bad}`); // config.js only names it in a warning comment
  }
  assert.ok(!fs.existsSync(new URL('drive.js', root)));
});
