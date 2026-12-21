// Daily Tasks: add / edit / complete / renew / delete, tags, search, daily progress.
import * as store from './store.js';
import { $, h, uid, startOfLocalDay } from './util.js';
import { dailyProgress, matchesSearch, decayLevel } from './logic.js';
import { toast, confirmDialog, createTagEditor, refreshTagSuggestions, openDialog, closeDialog } from './dialogs.js';

let query = '';
let newTags, editTags, editingId = null;
let doneOpen = false, archivedOpen = false;

const view = rec => ({ id: rec.id, ...rec.data, createdAt: rec.data.createdAt || rec.created_at });

export function initTasks() {
  newTags = createTagEditor($('#new-task-tags'));
  editTags = createTagEditor($('#edit-task-tags'));

  const search = $('#task-search'), clear = $('#search-clear');
  search.addEventListener('input', () => { query = search.value; clear.classList.toggle('hidden', !query); renderTasks(); });
  clear.addEventListener('click', () => { search.value = ''; query = ''; clear.classList.add('hidden'); renderTasks(); search.focus(); });
    const box = $('#search-box'), toggle = $('#search-toggle');
  toggle.addEventListener('click', () => {
    const show = box.classList.contains('hidden');
    box.classList.toggle('hidden', !show);
    toggle.setAttribute('aria-expanded', String(show));
    if (show) search.focus();
    else { search.value = ''; query = ''; clear.classList.add('hidden'); renderTasks(); }
  });
  
  $('#form-task').addEventListener('submit', async e => {
    e.preventDefault();
    const input = $('#input-title');
    const title = input.value.trim();
    if (!title) return;
    const tags = newTags.getTags();
    const data = {
      title, weight: $('#input-weight').value, today: false, tags,
      completed: false, completedAt: null, archived: false, renewedAt: null, decayExempt: false,
      parentGoalId: null, parentGoalLabel: null, createdAt: Date.now(),
    };
    try { await store.save('task', uid('t'), data); }
    catch (err) { return storageError(err); }
    input.value = ''; newTags.setTags([]);
    if (query && !matchesSearch(data, query)) toast('Task added (hidden by the current search).');
    input.focus();
  });

  // edit dialog
  $('#form-edit-task').addEventListener('submit', async () => {
    if (!editingId) return;
    const title = $('#edit-task-title').value.trim();
    if (!title) return;
    const tags = editTags.getTags();
    const weight = $('#edit-task-weight').value;
    try { await store.update(editingId, d => ({ ...d, title, tags, weight })); } catch (err) { storageError(err); }
    editingId = null;
  });
  $('#edit-task-cancel').addEventListener('click', () => { editingId = null; closeDialog($('#dlg-task')); });
  $('#edit-task-delete').addEventListener('click', async () => {
    const rec = store.get(editingId); if (!rec) return;
    if (await confirmDialog(`Delete “${rec.data.title}”? This can’t be undone.`)) {
      await store.remove(editingId); editingId = null; closeDialog($('#dlg-task'));
    }
  });

  store.onChange(info => {
    if (info.syncMarker) return;
    if (!info.ids || info.ids.some(id => (store.get(id) || {}).kind === 'task')) renderTasks();
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { runDecay(); renderTasks(); } });
  let day = startOfLocalDay();
  setInterval(() => { if (startOfLocalDay() !== day) { day = startOfLocalDay(); runDecay(); renderTasks(); } }, 60 * 1000);
}

function storageError(err) {
  const quota = err && (err.name === 'QuotaExceededError' || /quota/i.test(err.message || ''));
  toast(quota ? 'This device is out of storage space, so that change was not saved.' : 'Could not save that change on this device.', { duration: 7000 });
}

const act = (id, fn) => store.update(id, fn).catch(storageError);

/** Original ageing behaviour: untouched tasks archive after 4 days. Archived tasks are kept (see "Archived"). */
export async function runDecay() {
  const stale = store.all('task').filter(r => !r.data.archived && decayLevel(view(r)) === 'old');
  if (!stale.length) return;
  await store.saveMany(stale.map(r => ({ kind: 'task', id: r.id, data: { ...r.data, archived: true } }))).catch(storageError);
}

export function renderTasks() {
  const recs = store.all('task');
  const prog = dailyProgress(recs);
  const text = prog.total === 0 ? 'No daily tasks yet' : `${prog.done} of ${prog.total} completed`;
  $('#progress-text').textContent = text;
  const bar = $('#progress-bar');
  bar.setAttribute('aria-valuenow', String(prog.pct));
  bar.setAttribute('aria-valuetext', `${text} (${prog.pct}%)`);
  $('#progress-fill').style.width = `${prog.pct}%`;

  refreshTagSuggestions(recs.flatMap(r => r.data.tags));

  const open = recs.filter(r => !r.data.archived && !r.data.completed).map(view).sort((a, b) => a.createdAt - b.createdAt);
  const shown = open.filter(t => matchesSearch(t, query));
  const list = $('#task-list');
  const kids = [];
  const today = shown.filter(t => t.today), other = shown.filter(t => !t.today);
  if (today.length) { kids.push(h('li', { class: 'section-h', 'aria-hidden': 'true' }, 'Today'), ...today.map(taskRow)); }
  if (other.length) { kids.push(h('li', { class: 'section-h', 'aria-hidden': 'true' }, today.length ? 'Other' : 'All tasks'), ...other.map(taskRow)); }
  if (!shown.length) kids.push(h('li', { class: 'empty' }, open.length ? 'No tasks match your search.' : 'No tasks yet. Add your first one above.'));
  list.replaceChildren(...kids);

  renderDoneTray(recs);
  renderArchivedTray(recs);
}

function taskRow(t) {
  const decay = decayLevel(t);
  const meta = h('div', { class: 'task-meta' },
    ...t.tags.map(tag => h('button', { type: 'button', class: 'chip', 'aria-label': `Search tag ${tag}`, onclick: () => setQuery(tag) }, tag)),
    t.parentGoalLabel ? h('span', { class: 'badge', text: t.parentGoalLabel }) : null,
    h('span', { text: t.weight }),
    decay !== 'fresh' ? h('span', { class: 'badge', text: decay === 'aging' ? 'ageing' : 'overdue' }) : null,
    h('button', {
      type: 'button', class: 'today-toggle', 'aria-pressed': String(!!t.today),
      onclick: () => act(t.id, d => ({ ...d, today: !d.today })),
    }, t.today ? '● Today' : '○ Today'),
  );
  return h('li', { class: 'task', dataset: { decay } },
    h('button', {
      type: 'button', class: 'check', 'aria-pressed': 'false', 'aria-label': `Mark done: ${t.title}`,
      onclick: () => act(t.id, d => ({ ...d, completed: true, completedAt: Date.now() })),
    }, h('span')),
    h('div', { class: 'task-body' }, h('div', { class: 'task-title', text: t.title }), meta),
    decay !== 'fresh'
      ? h('button', { type: 'button', class: 'btn btn-quiet', 'aria-label': `Renew: ${t.title}`, onclick: () => act(t.id, d => ({ ...d, renewedAt: Date.now() })) }, 'Renew')
      : null,
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Edit: ${t.title}`, onclick: () => openEdit(t.id) }, '✎'),
  );
}

function setQuery(q) {
  $('#search-box').classList.remove('hidden'); $('#search-toggle').setAttribute('aria-expanded', 'true');
  $('#task-search').value = q; query = q; $('#search-clear').classList.remove('hidden'); renderTasks();
}

function openEdit(id) {
  const rec = store.get(id); if (!rec) return;
  editingId = id;
  $('#edit-task-title').value = rec.data.title;
  $('#edit-task-weight').value = rec.data.weight;
  editTags.setTags(rec.data.tags);
  openDialog($('#dlg-task'));
}

function renderDoneTray(recs) {
  const dayStart = startOfLocalDay();
  const done = recs.filter(r => !r.data.archived && r.data.completed && r.data.completedAt >= dayStart)
    .sort((a, b) => b.data.completedAt - a.data.completedAt);
  const host = $('#done-tray');
  if (!done.length) { host.replaceChildren(); return; }
  const rows = done.map(r => h('div', { class: 'tray-row' },
    h('span', { class: 't', text: r.data.title }),
    h('button', { type: 'button', class: 'btn btn-quiet', 'aria-label': `Undo: ${r.data.title}`, onclick: () => act(r.id, d => ({ ...d, completed: false, completedAt: null, renewedAt: Date.now() })) }, 'Undo')));
  host.replaceChildren(h('div', { class: 'tray' },
    h('button', { type: 'button', class: 'tray-toggle', 'aria-expanded': String(doneOpen), onclick: () => { doneOpen = !doneOpen; renderTasks(); } },
      `✓ ${done.length} done today ${doneOpen ? '▴' : '▾'}`),
    ...(doneOpen ? rows : [])));
}

function renderArchivedTray(recs) {
  const arch = recs.filter(r => r.data.archived && !r.data.completed).sort((a, b) => b.updated_at - a.updated_at);
  const host = $('#archived-tray');
  if (!arch.length) { host.replaceChildren(); return; }
  const rows = arch.map(r => h('div', { class: 'tray-row' },
    h('span', { class: 't', text: r.data.title }),
    h('button', { type: 'button', class: 'btn btn-quiet', 'aria-label': `Restore: ${r.data.title}`, onclick: () => act(r.id, d => ({ ...d, archived: false, renewedAt: Date.now() })) }, 'Restore'),
    h('button', {
      type: 'button', class: 'btn btn-quiet', 'aria-label': `Delete: ${r.data.title}`,
      onclick: async () => { if (await confirmDialog(`Delete “${r.data.title}”? This can’t be undone.`)) store.remove(r.id); },
    }, 'Delete')));
  host.replaceChildren(h('div', { class: 'tray' },
    h('button', { type: 'button', class: 'tray-toggle', 'aria-expanded': String(archivedOpen), onclick: () => { archivedOpen = !archivedOpen; renderTasks(); } },
      `Archived (${arch.length}) ${archivedOpen ? '▴' : '▾'}`),
    ...(archivedOpen ? rows : [])));
}
