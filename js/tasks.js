// Daily Tasks: add (round + button) / edit / complete / renew / delete, description, sub tasks, a manual progress slider per task.
import * as store from './store.js';
import { $, h, uid, startOfLocalDay } from './util.js';
import { decayLevel } from './logic.js';
import { toast, confirmDialog, createSubtaskEditor, openDialog, closeDialog } from './dialogs.js';
import { createSlider } from './slider.js';

let renderPending = false;   // a redraw was requested while a progress handle was being dragged
let addSubs, editSubs, editingId = null;
let doneOpen = false, archivedOpen = false;
const expandedSubs = new Set();

const view = rec => ({ id: rec.id, ...rec.data, createdAt: rec.data.createdAt || rec.created_at });

export function initTasks() {
  addSubs = createSubtaskEditor($('#add-subs'));
  editSubs = createSubtaskEditor($('#edit-subs'));

  // ── add (round + button) ──
  $('#fab').addEventListener('click', () => {
    $('#add-title').value = ''; $('#add-desc').value = ''; addSubs.setSubtasks([]);
    $('#add-weight').value = 'solid';
    openDialog($('#dlg-add'));
    $('#add-title').focus();
  });
  $('#add-cancel').addEventListener('click', () => closeDialog($('#dlg-add')));
  $('#form-add-task').addEventListener('submit', async () => {
    const title = $('#add-title').value.trim();
    if (!title) return;
    const data = {
      title, description: $('#add-desc').value.trim(), subtasks: addSubs.getSubtasks(),
      weight: $('#add-weight').value, progress: 0, today: false, tags: [],
      completed: false, completedAt: null, archived: false, renewedAt: null, decayExempt: false,
      parentGoalId: null, parentGoalLabel: null, createdAt: Date.now(),
    };
    try { await store.save('task', uid('t'), data); } catch (err) { storageError(err); }
  });

  // ── edit ──
  $('#form-edit-task').addEventListener('submit', async () => {
    if (!editingId) return;
    const title = $('#edit-task-title').value.trim();
    if (!title) return;
    const description = $('#edit-task-desc').value.trim();
    const subtasks = editSubs.getSubtasks();
    const weight = $('#edit-task-weight').value;
    try { await store.update(editingId, d => ({ ...d, title, description, subtasks, weight })); } catch (err) { storageError(err); }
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
    if (!info.ids) { renderTasks(); return; }
    if (info.ids.some(id => (store.get(id) || {}).kind === 'task')) renderTasks();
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
  const list = $('#task-list');
  // Redrawing would pull the handle out from under the finger, so wait until the drag ends.
  if (list.querySelector('.s-thumb.dragging')) { renderPending = true; return; }
  renderPending = false;
  const focused = list.contains(document.activeElement) && document.activeElement.classList.contains('s-thumb')
    ? document.activeElement.closest('.task').dataset.id : null;
  const recs = store.all('task');
  const open = recs.filter(r => !r.data.archived && !r.data.completed).map(view).sort((a, b) => a.createdAt - b.createdAt);
  const kids = [];
  const today = open.filter(t => t.today), other = open.filter(t => !t.today);
  if (today.length) kids.push(h('li', { class: 'section-h', 'aria-hidden': 'true' }, 'Today'), ...today.map(taskRow));
  if (other.length) kids.push(h('li', { class: 'section-h', 'aria-hidden': 'true' }, today.length ? 'Other' : 'All tasks'), ...other.map(taskRow));
  if (!open.length) kids.push(h('li', { class: 'empty' }, 'No tasks yet. Tap the + button to add one.'));
  list.replaceChildren(...kids);
  if (focused) list.querySelector(`.task[data-id="${CSS.escape(focused)}"] .s-thumb`)?.focus({ preventScroll: true });
  renderDoneTray(recs);
  renderArchivedTray(recs);
}

function toggleSub(taskId, subId) {
  return act(taskId, d => ({ ...d, subtasks: d.subtasks.map(s => (s.id === subId ? { ...s, done: !s.done } : s)) }));
}

function taskRow(t) {
  const decay = decayLevel(t);
  const subs = t.subtasks || [];
  const doneN = subs.filter(s => s.done).length;
  const isOpen = expandedSubs.has(t.id);

  const meta = h('div', { class: 'task-meta' },
    t.parentGoalLabel ? h('span', { class: 'badge', text: t.parentGoalLabel }) : null,
    h('span', { text: t.weight }),
    decay !== 'fresh' ? h('span', { class: 'badge', text: decay === 'aging' ? 'ageing' : 'overdue' }) : null,
    subs.length ? h('button', {
      type: 'button', class: 'today-toggle', 'aria-expanded': String(isOpen),
      'aria-label': `Sub tasks for ${t.title}: ${doneN} of ${subs.length} done`,
      onclick: () => { if (expandedSubs.has(t.id)) expandedSubs.delete(t.id); else expandedSubs.add(t.id); renderTasks(); },
    }, `${isOpen ? '▾' : '▸'} ${doneN}/${subs.length}`) : null,
    h('button', {
      type: 'button', class: 'today-toggle', 'aria-pressed': String(!!t.today),
      onclick: () => act(t.id, d => ({ ...d, today: !d.today })),
    }, t.today ? '● Today' : '○ Today'),
  );

  const subList = isOpen && subs.length
    ? h('ul', { class: 'subs' }, ...subs.map(s => h('li', { class: `sub${s.done ? ' done' : ''}` },
      h('button', {
        type: 'button', class: 'check check-sm', 'aria-pressed': String(!!s.done),
        'aria-label': `${s.done ? 'Mark not done' : 'Mark done'}: ${s.text}`, onclick: () => toggleSub(t.id, s.id),
      }, h('span')),
      h('span', { class: 'sub-text', text: s.text }))))
    : null;

  const sliderMount = h('div', { class: 'task-slider' });
  createSlider(sliderMount, {
    label: `Progress: ${t.title}`, value: t.progress || 0,
    onCommit: v => { renderPending = false; act(t.id, d => ({ ...d, progress: v })); },
  });
  // Runs after the slider's own handlers: catch up on a redraw if the drag ended without saving.
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    sliderMount.querySelector('.s-thumb').addEventListener(type, () => { if (renderPending) renderTasks(); });
  }

  return h('li', { class: 'task', dataset: { decay, id: t.id } },
    h('button', {
      type: 'button', class: 'check', 'aria-pressed': 'false', 'aria-label': `Mark done: ${t.title}`,
      onclick: () => act(t.id, d => ({ ...d, completed: true, completedAt: Date.now() })),
    }, h('span')),
    h('div', { class: 'task-body' },
      h('div', { class: 'task-title', text: t.title }),
      t.description ? h('div', { class: 'task-desc', text: t.description }) : null,
      meta, sliderMount, subList),
    decay !== 'fresh'
      ? h('button', { type: 'button', class: 'btn btn-quiet', 'aria-label': `Renew: ${t.title}`, onclick: () => act(t.id, d => ({ ...d, renewedAt: Date.now() })) }, 'Renew')
      : null,
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Edit: ${t.title}`, onclick: () => openEdit(t.id) }, '✎'),
  );
}

function openEdit(id) {
  const rec = store.get(id); if (!rec) return;
  editingId = id;
  $('#edit-task-title').value = rec.data.title;
  $('#edit-task-desc').value = rec.data.description || '';
  $('#edit-task-weight').value = rec.data.weight;
  editSubs.setSubtasks(rec.data.subtasks);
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
