import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as store from '../js/store.js';
import { dailyProgress, matchesSearch, cleanTags, decayLevel, DECAY_MS } from '../js/logic.js';
import { startOfLocalDay } from '../js/util.js';

const rec = (data, extra = {}) => ({ id: 'x' + Math.random(), kind: 'task', created_at: 1, updated_at: 1, deleted: false, data, ...extra });
const mem = obj => ({ getItem: k => (k in obj ? obj[k] : null), setItem: (k, v) => { obj[k] = v; }, removeItem: k => delete obj[k] });
const fresh = async (name = 'db' + Math.random()) => { await store.openStore({ name }); return name; };

test('version constants match between sw.js and js/version.js', () => {
  const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8').match(/const VERSION = '([^']+)'/)[1];
  const js = fs.readFileSync(new URL('../js/version.js', import.meta.url), 'utf8').match(/'([^']+)'/)[1];
  assert.equal(sw, js);
});

test('daily progress: zero tasks is 0%, not NaN or 100%', () => {
  assert.deepEqual(dailyProgress([]), { done: 0, total: 0, pct: 0 });
});
test('daily progress: denominator includes completed-today, excludes archived and yesterday’s completions', () => {
  const now = Date.now(), y = startOfLocalDay(now) - 1000;
  const tasks = [
    rec({ completed: false, archived: false }),
    rec({ completed: false, archived: false }),
    rec({ completed: true, completedAt: now, archived: false }),
    rec({ completed: true, completedAt: y, archived: false }),        // done yesterday: out of today's bar
    rec({ completed: true, completedAt: null, archived: false }),     // migrated, unknown date: out
    rec({ completed: false, archived: true }),                        // archived: out
  ];
  assert.deepEqual(dailyProgress(tasks, now), { done: 1, total: 3, pct: 33 });
});
test('search: case-insensitive, title or tag, all terms must match, empty query matches all', () => {
  const t = { title: 'Call Mum about Diwali', tags: ['Family', 'phone'] };
  assert.ok(matchesSearch(t, 'diwali')); assert.ok(matchesSearch(t, 'FAMILY')); assert.ok(matchesSearch(t, 'call fam'));
  assert.ok(!matchesSearch(t, 'call work')); assert.ok(matchesSearch(t, '   '));
});
test('tags: trimmed, de-duplicated case-insensitively, capped', () => {
  assert.deepEqual(cleanTags([' a ', 'A', '#b', '', 'c  d', 5, 'x'.repeat(40)]), ['a', 'b', 'c d', 'x'.repeat(24)]);
  assert.equal(cleanTags(Array.from({ length: 30 }, (_, i) => 't' + i)).length, 10);
});
test('ageing: fresh → aging → old, completed never ages', () => {
  const n = 10 * DECAY_MS;
  assert.equal(decayLevel({ createdAt: n - 1000 }, n), 'fresh');
  assert.equal(decayLevel({ createdAt: n - DECAY_MS * 0.6 }, n), 'aging');
  assert.equal(decayLevel({ createdAt: n - DECAY_MS * 1.1 }, n), 'old');
  assert.equal(decayLevel({ createdAt: 0, completed: true }, n), 'fresh');
});

test('store: records survive a "reload"; edits keep tags; delete is a tombstone', async () => {
  const name = await fresh();
  const a = await store.save('task', 't1', { title: 'Water plants', tags: ['home', 'Garden'], createdAt: 5 });
  await store.update('t1', d => ({ ...d, completed: true, completedAt: 99 }));
  await store.update('t1', d => ({ ...d, renewedAt: 123 }));
  store.closeStore();
  await store.openStore({ name });
  const r = store.get('t1');
  assert.deepEqual(r.data.tags, ['home', 'Garden']);
  assert.equal(r.data.completed, true); assert.equal(r.data.renewedAt, 123);
  assert.ok(r.updated_at > a.updated_at && r.dirty === 1);
  await store.remove('t1');
  assert.equal(store.all('task').length, 0);
  assert.equal(store.get('t1').deleted, true);
});

const LEGACY = {
  'codex-tasks': JSON.stringify([
    { id: 't_1', title: 'Plain task', weight: 'solid', today: true, parentGoalId: null, createdAt: 1000, renewedAt: null, completed: false, archived: false, decayExempt: false },
    { id: 't_2', title: 'From goal', weight: 'light', today: false, parentGoalId: 'g_1', parentGoalLabel: 'Collection', parentGoalColor: '#fff', createdAt: 2000, renewedAt: 3000, completed: true, archived: false, decayExempt: false },
  ]),
  'codex-notes': JSON.stringify([
    { id: 'fn_1', text: 'saw a heron', photo: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==', audio: 'data:audio/webm;base64,GkXfowEAAAAAAAAf', createdAt: 5000 },
    { id: 'fn_2', text: 'text only', photo: null, audio: null, createdAt: 6000 },
  ]),
  'codex-goals': JSON.stringify([
    { id: 'g_1', title: 'Spring collection', description: 'Plan it', color: '#c8a96e', createdAt: 7000, steps: [
      { id: 's_1', type: 'task', title: 'Sketch looks', pushedToTasks: true, taskId: 't_2', completed: false, needsNewStep: false },
      { id: 's_2', type: 'task', title: 'Pick fabric', pushedToTasks: false, taskId: null, completed: true },
      { id: 's_3', type: 'checklist', title: 'Shopping', items: [{ id: 'i_1', label: 'Thread', done: true }, { id: 'i_2', label: 'Buttons', done: false }] },
      { id: 's_4', type: 'checklist', title: 'Empty list', items: [] },
    ] },
    { id: 'g_2', title: 'No steps', description: '', color: '#000', createdAt: 8000, steps: [] },
  ]),
};

test('legacy migration: nothing lost, ids stable, originals untouched, idempotent', async () => {
  await fresh();
  const ls = mem({ ...LEGACY });
  const before = JSON.stringify(ls);
  const res = await store.migrateLegacyLocalStorage(ls);
  assert.equal(res.ok, true);
  assert.equal(JSON.stringify(ls), before, 'original localStorage must not be modified');

  const tasks = store.all('task');
  assert.equal(tasks.length, 2);
  const t2 = store.get('t_2');
  assert.equal(t2.data.completed, true); assert.equal(t2.data.renewedAt, 3000); assert.equal(t2.data.parentGoalLabel, 'Collection');
  assert.deepEqual(t2.data.tags, []);
  assert.equal(store.get('t_1').data.today, true);

  assert.equal(store.all('note').length, 2);
  const n1 = store.get('fn_1');
  assert.equal(n1.created_at, 5000); assert.equal(n1.data.text, 'saw a heron');
  assert.ok(n1.data.photoId && n1.data.audioId);
  const photo = await store.getBlob(n1.data.photoId), audio = await store.getBlob(n1.data.audioId);
  assert.equal(photo.type, 'image/jpeg'); assert.ok(photo.size > 0);
  assert.equal(audio.type, 'audio/webm');

  const goals = store.all('goal');
  assert.equal(goals.length, 2);
  const g1 = store.get('g_1');
  assert.equal(g1.data.description, 'Plan it'); assert.equal(g1.created_at, 7000);
  const items = store.all('item').filter(i => i.data.goalId === 'g_1').sort((a, b) => a.data.order - b.data.order);
  assert.deepEqual(items.map(i => [i.data.label, i.data.done]), [
    ['Sketch looks', true],            // linked daily task was completed → done
    ['Pick fabric', true],
    ['Shopping › Thread', true],
    ['Shopping › Buttons', false],
    ['Empty list', false],
  ]);
  assert.equal(items[0].data.linkedTaskId, 't_2');
  assert.equal(store.all('task').length, 2, 'no duplicate daily tasks created for pushed steps');

  // re-running (e.g. flag lost) must not duplicate anything
  await store.setMeta('legacyMigratedAt', null);
  await store.migrateLegacyLocalStorage(ls);
  assert.equal(store.all('task').length, 2); assert.equal(store.all('item').length, 5); assert.equal(store.all('note').length, 2);
  // and skip once marked
  assert.equal((await store.migrateLegacyLocalStorage(ls)).skipped, true);
});

test('legacy migration: corrupted JSON is reported, other data still imported, flag not set', async () => {
  await fresh();
  const ls = mem({ 'codex-tasks': '{not json', 'codex-notes': LEGACY['codex-notes'], 'codex-goals': '[]' });
  const res = await store.migrateLegacyLocalStorage(ls);
  assert.equal(res.ok, false); assert.ok(res.errors[0].includes('codex-tasks'));
  assert.equal(store.all('note').length, 2);
  assert.equal(store.getMeta('legacyMigratedAt'), null);
});
test('legacy migration: fresh install with no old data just marks done', async () => {
  await fresh();
  const r = await store.migrateLegacyLocalStorage(mem({}));
  assert.equal(r.found, false); assert.ok(store.getMeta('legacyMigratedAt'));
});

test('merge: newer wins either way; deterministic tie-break; never overwrites newer dirty local', async () => {
  await fresh();
  await store.save('task', 'm1', { title: 'local edit' });               // dirty, updated_at ≈ now
  const local = store.get('m1');
  const older = { id: 'm1', kind: 'task', data: store.sanitize('task', { title: 'old cloud' }), created_at: 1, updated_at: local.updated_at - 1000, deleted: false };
  await store.applyRemote([older]);
  assert.equal(store.get('m1').data.title, 'local edit');
  assert.equal(store.get('m1').dirty, 1);
  const newer = { ...older, data: store.sanitize('task', { title: 'newer cloud' }), updated_at: local.updated_at + 1000 };
  await store.applyRemote([newer]);
  assert.equal(store.get('m1').data.title, 'newer cloud'); assert.equal(store.get('m1').dirty, 0);
  assert.equal(store.getMeta('conflicts').length, 1, 'overwritten dirty local edit is kept in the conflict log');
  const a = { id: 'z', kind: 'task', data: { title: 'A' }, updated_at: 5, deleted: false }, b = { ...a, data: { title: 'B' } };
  assert.equal(store.decideMerge(a, b), 'incoming'); assert.equal(store.decideMerge(b, a), 'local');
});

test('backup round-trip including attachments; merge never removes; replace tombstones absent records', async () => {
  const nameA = await fresh();
  await store.migrateLegacyLocalStorage(mem({ ...LEGACY }));
  await store.save('task', 'extra', { title: 'only in A', tags: ['x'] });
  const exp = await store.exportBackup();
  assert.equal(exp.attachments, 2); assert.equal(exp.missingAttachments, 0);
  const text = await exp.blob.text();
  const parsed = store.parseBackup(text);

  await fresh();                                            // brand-new device
  await store.save('task', 'local-only', { title: 'keep me' });
  const m = await store.importParsed(parsed, { mode: 'merge' });
  assert.ok(m.added > 0);
  assert.equal(store.get('local-only').deleted, false, 'merge keeps unique local data');
  assert.equal(store.all('task').length, 4);
  assert.deepEqual(store.get('extra').data.tags, ['x']);
  const att = store.all('att').find(a => a.data.kind === 'photo');
  assert.ok((await store.getBlob(att.id)).size > 0);
  const again = await store.importParsed(parsed, { mode: 'merge' });
  assert.equal(again.added + again.updated, 0, 'importing twice is a no-op');

  const r = await store.importParsed(parsed, { mode: 'replace' });
  assert.equal(r.removed, 1);
  assert.equal(store.get('local-only').deleted, true);
  assert.equal(store.get('extra').deleted, false);
  assert.ok(store.dirtyRecords().length > 0);
});

test('backup validation rejects bad files with friendly errors and imports nothing', async () => {
  assert.throws(() => store.parseBackup('nope'), /not valid JSON/);
  assert.throws(() => store.parseBackup('{"hello":1}'), /not a Harshita/);
  assert.throws(() => store.parseBackup(JSON.stringify({ app: 'harshitas-gift', format: 'backup', schemaVersion: 99, records: [] })), /newer version/);
  assert.throws(() => store.parseBackup(JSON.stringify({ app: 'harshitas-gift', format: 'backup', schemaVersion: 1, records: [{ id: 'a', kind: 'evil', created_at: 1, updated_at: 1, deleted: false, data: {} }] })), /damaged record/);
  assert.throws(() => store.parseBackup(JSON.stringify({ app: 'harshitas-gift', format: 'backup', schemaVersion: 1, records: [], blobs: [{ id: 'a', dataUrl: 'data:text/html;base64,PHNjcmlwdD4=' }] })), /damaged attachment/);
  const legacy = store.parseBackup(JSON.stringify({ tasks: [{ id: 't', title: 'x', createdAt: 1 }], notes: [], goals: [] }));
  assert.equal(legacy.source, 'legacy'); assert.equal(legacy.records.length, 1);
});

test('sanitiser strips unknown fields and clamps text (hostile backup content stays inert data)', () => {
  const d = store.sanitize('task', { title: '<img src=x onerror=alert(1)>' + 'a'.repeat(500), tags: ['<b>'], evil: 'x', weight: 'nuclear' });
  assert.equal(d.title.length, 120); assert.equal(d.weight, 'solid'); assert.equal('evil' in d, false);
});
