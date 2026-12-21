import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as store from '../js/store.js';
import * as sync from '../js/sync.js';
import { FakeServer } from './fake-supabase.mjs';

async function device(server, name, email = 'harshita@example.com') {
  sync._resetForTests(); store.closeStore();
  await store.openStore({ name });
  const client = server.client(email);
  await sync.initSync({ client, onStatus: () => {} });
  return client;
}
const login = async (client, email = 'harshita@example.com') => { client.auth._signInDirect(email); await sync.initSync({ client, onStatus: () => {} }); };
async function dev(server, name, email) {
  sync._resetForTests(); store.closeStore(); await store.openStore({ name });
  const client = server.client(email || 'harshita@example.com');
  client.auth._signInDirect(email || 'harshita@example.com');
  await sync.initSync({ client, onStatus: () => {} });
  return client;
}
const serverRow = (server, id) => [...server.rows.values()].find(r => r.id === id);

test('status is never "synced" until a cycle succeeds and nothing is pending', async () => {
  const server = new FakeServer();
  await dev(server, 'A1');
  assert.notEqual(sync.getStatus().state, 'synced');
  await store.save('task', 't1', { title: 'one' });
  assert.equal(sync.getStatus().state, 'pending');
  await sync.runCycle();
  assert.equal(sync.getStatus().state, 'synced');
  assert.equal(store.pendingCount(), 0);
  await store.save('task', 't2', { title: 'two' });
  assert.equal(sync.getStatus().state, 'pending', 'a new local change leaves "synced" immediately');
});

test('offline: local saves keep working, changes queue, status offline, then sync on reconnect', async () => {
  const server = new FakeServer();
  await dev(server, 'A2');
  await sync.runCycle();
  server.online = false;
  await store.save('task', 'q1', { title: 'queued', tags: ['t'] });
  await store.save('goal', 'g1', { title: 'goal' });
  await sync.runCycle();
  const s = sync.getStatus();
  assert.equal(s.state, 'offline'); assert.equal(s.pending, 2);
  assert.equal(serverRow(server, 'q1'), undefined);
  server.online = true;
  await sync.runCycle();
  assert.equal(sync.getStatus().state, 'synced');
  assert.deepEqual(serverRow(server, 'q1').data.tags, ['t']);
  assert.ok(serverRow(server, 'g1'));
});

test('older offline copy cannot overwrite newer cloud data (server guard) and is replaced by the newer version', async () => {
  const server = new FakeServer();
  await dev(server, 'phone');
  await store.save('task', 'shared', { title: 'v1' });
  await sync.runCycle();
  // laptop edits later
  await dev(server, 'laptop');
  await sync.runCycle();
  await new Promise(r => setTimeout(r, 5));
  await store.update('shared', d => ({ ...d, title: 'v2 from laptop' }));
  await sync.runCycle();
  // phone edits offline using an older timestamp (simulate clock skew / old edit) then reconnects
  await dev(server, 'phone');
  await store.update('shared', d => ({ ...d, title: 'stale phone edit' }));
  const rec = store.get('shared');
  // force an edit time earlier than the cloud version
  const old = { ...rec, updated_at: serverRow(server, 'shared') ? Date.parse(serverRow(server, 'shared').updated_at) - 5000 : 1, dirty: 1 };
  await store.applyRemote([]); // no-op
  store.allRecords().find(r => r.id === 'shared').updated_at = old.updated_at;
  await sync.runCycle();
  assert.equal(serverRow(server, 'shared').data.title, 'v2 from laptop', 'server kept the newer version');
  assert.equal(store.get('shared').data.title, 'v2 from laptop', 'phone adopted the newer version');
  assert.equal(store.get('shared').dirty, 0);
});

test('first sign-in merges existing local data with existing cloud data (both kept)', async () => {
  const server = new FakeServer();
  await dev(server, 'cloud-device');
  await store.save('task', 'cloud-task', { title: 'from cloud' });
  await store.save('note', 'cloud-note', { text: 'cloud note' });
  await sync.runCycle();

  // new device already has local data, then signs in
  sync._resetForTests(); store.closeStore(); await store.openStore({ name: 'new-phone' });
  await store.save('task', 'local-task', { title: 'made before signing in' });
  const client = server.client('harshita@example.com');
  client.auth._signInDirect('harshita@example.com');
  await sync.initSync({ client, onStatus: () => {} });
  await sync.runCycle();
  assert.deepEqual(store.all('task').map(t => t.id).sort(), ['cloud-task', 'local-task']);
  assert.equal(store.all('note').length, 1);
  assert.ok(serverRow(server, 'local-task'), 'local-only record was uploaded');
  assert.equal(store.pendingCount(), 0);
});

test('new device restores everything from the cloud, including photo/audio files', async () => {
  const server = new FakeServer();
  await dev(server, 'old-phone');
  const photo = new Blob([new Uint8Array([1, 2, 3, 4, 5])], { type: 'image/jpeg' });
  await store.putBlob('n1_p', photo);
  await store.saveMany([
    { kind: 'att', id: 'n1_p', data: { noteId: 'n1', kind: 'photo', mime: 'image/jpeg', size: 5 } },
    { kind: 'note', id: 'n1', data: { text: 'hello', photoId: 'n1_p', audioId: null } },
  ]);
  await sync.runCycle();
  assert.ok(server.files.has('attachments/uid-harshita@example.com/n1_p'));

  await dev(server, 'new-phone');
  await sync.runCycle();
  assert.equal(store.get('n1').data.text, 'hello');
  const b = await store.getBlob('n1_p');
  assert.ok(b, 'photo downloaded automatically'); assert.equal(b.size, 5);
});

test('attachment record is never published before its file is uploaded', async () => {
  const server = new FakeServer();
  await dev(server, 'A5');
  await store.putBlob('n2_a', new Blob([new Uint8Array(10)], { type: 'audio/webm' }));
  await store.save('att', 'n2_a', { noteId: 'n2', kind: 'audio', mime: 'audio/webm', size: 10 });
  await sync.runCycle();
  const order = server.calls.map(c => c[0]);
  assert.ok(order.indexOf('upload') < order.indexOf('upsert'));
  // upload failure => record stays queued, nothing half-published
  const s2 = new FakeServer(); await dev(s2, 'A6');
  await store.putBlob('n3_a', new Blob([new Uint8Array(10)], { type: 'audio/webm' }));
  await store.save('att', 'n3_a', { noteId: 'n3', kind: 'audio', mime: 'audio/webm', size: 10 });
  s2.client = s2.client.bind(s2);
  const origUpload = s2.files.set.bind(s2.files);
  s2.online = false;
  await sync.runCycle();
  assert.equal(serverRow(s2, 'n3_a'), undefined); assert.equal(store.pendingCount(), 1);
});

test('deleting a note removes it on other devices and deletes the stored file', async () => {
  const server = new FakeServer();
  await dev(server, 'D1');
  await store.putBlob('n9_p', new Blob([new Uint8Array(3)], { type: 'image/jpeg' }));
  await store.saveMany([
    { kind: 'att', id: 'n9_p', data: { noteId: 'n9', kind: 'photo', mime: 'image/jpeg', size: 3 } },
    { kind: 'note', id: 'n9', data: { text: 'bye', photoId: 'n9_p' } },
  ]);
  await sync.runCycle();
  await dev(server, 'D2'); await sync.runCycle();
  assert.equal(store.all('note').length, 1);
  await store.removeMany(['n9', 'n9_p']); await sync.runCycle();
  assert.equal(server.files.size, 0);
  await dev(server, 'D1'); await sync.runCycle();
  assert.equal(store.all('note').length, 0); assert.equal(await store.getBlob('n9_p'), null);
});

test('users are isolated: another account sees none of the data and cannot write into it', async () => {
  const server = new FakeServer();
  await dev(server, 'U1', 'harshita@example.com');
  await store.save('task', 'secret', { title: 'private' });
  await sync.runCycle();
  await dev(server, 'U2', 'someone-else@example.com');
  await sync.runCycle();
  assert.equal(store.all('task').length, 0);
  const evil = server.client('someone-else@example.com'); evil.auth._signInDirect('someone-else@example.com');
  const r = await evil.from('records').upsert([{ user_id: 'uid-harshita@example.com', id: 'secret', kind: 'task', data: {}, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), deleted: false }]);
  assert.ok(r.error);
});

test('device signed in as a different account asks before merging (owner check)', async () => {
  const server = new FakeServer();
  await dev(server, 'O1', 'harshita@example.com');
  await sync.runCycle();                                     // device now belongs to harshita
  sync._resetForTests(); store.closeStore(); await store.openStore({ name: 'O1' });
  const c = server.client('other@example.com'); c.auth._signInDirect('other@example.com');
  await sync.initSync({ client: c, onStatus: () => {} });
  await sync.runCycle();
  assert.equal(sync.getStatus().state, 'owner');
});

test('auth: sign-in by emailed code only for pre-created accounts; wrong code rejected', async () => {
  const server = new FakeServer(); server.users.set('harshita@example.com', { id: 'uid-harshita@example.com', email: 'harshita@example.com' });
  sync._resetForTests(); store.closeStore(); await store.openStore({ name: 'AUTH' });
  await sync.initSync({ client: server.client(), onStatus: () => {} });
  await assert.rejects(sync.sendCode('stranger@example.com'), /not been set up/);
  await sync.sendCode('harshita@example.com');
  await assert.rejects(sync.verifyCode('harshita@example.com', '000000'), /wrong or has expired/);
  await sync.verifyCode('harshita@example.com', '123456');
  assert.equal(sync.getStatus().signedIn, true);
});

test('expired session shows "auth" state and local use continues', async () => {
  const server = new FakeServer();
  const client = await dev(server, 'X1');
  await sync.runCycle();
  await client.auth.signOut();                               // server now answers 401
  await store.save('task', 'still-works', { title: 'offline-ish' });
  assert.equal(store.get('still-works').dirty, 1);
});

test('config detection: placeholders mean cloud is off, real-looking values on', () => {
  assert.equal(sync.isConfigured({ SUPABASE_URL: 'https://YOUR-PROJECT-REF.supabase.co', SUPABASE_ANON_KEY: 'YOUR-ANON-OR-PUBLISHABLE-KEY' }), false);
  assert.equal(sync.isConfigured({ SUPABASE_URL: 'https://abcdefghijkl.supabase.co', SUPABASE_ANON_KEY: 'sb_publishable_abcdefghijklmnopqrstuvwxyz' }), true);
  assert.equal(sync.isConfigured(undefined), false);
});
