// Long-term Tasks: a goal (title + optional description) with a simple checklist.
import * as store from './store.js';
import { $, h, uid } from './util.js';
import { sortItems } from './logic.js';
import { toast, confirmDialog, openDialog, closeDialog } from './dialogs.js';
import { createSlider } from './slider.js';

const open = new Set();
let editingGoalId = null, editingItemId = null, focusAddFor = null;

const itemsOf = goalId => sortItems(store.all('item').filter(i => i.data.goalId === goalId));
const fail = () => toast('Could not save that change on this device.', { duration: 6000 });

export function initGoals() {
  $('#btn-add-goal').addEventListener('click', () => openGoalDialog(null));
  $('#goal-cancel').addEventListener('click', () => closeDialog($('#dlg-goal')));
  $('#form-goal').addEventListener('submit', async () => {
    const title = $('#goal-title').value.trim();
    const description = $('#goal-desc').value.trim();
    if (!title) return;
    try {
      if (editingGoalId) await store.update(editingGoalId, d => ({ ...d, title, description }));
      else { const id = uid('g'); await store.save('goal', id, { title, description, color: null, progress: 0 }); open.add(id); }
    } catch { fail(); }
    editingGoalId = null;
  });
  $('#goal-delete').addEventListener('click', async () => {
    const g = store.get(editingGoalId); if (!g) return;
    const items = itemsOf(g.id);
    const msg = items.length
      ? `Delete “${g.data.title}” and its ${items.length} checklist item${items.length > 1 ? 's' : ''}? This can’t be undone.`
      : `Delete “${g.data.title}”? This can’t be undone.`;
    if (await confirmDialog(msg)) {
      await store.removeMany([g.id, ...items.map(i => i.id)]);
      open.delete(g.id); editingGoalId = null; closeDialog($('#dlg-goal'));
    }
  });

  $('#item-cancel').addEventListener('click', () => closeDialog($('#dlg-item')));
  $('#form-item').addEventListener('submit', async () => {
    const label = $('#item-label').value.trim();
    if (!label || !editingItemId) return;
    try { await store.update(editingItemId, d => ({ ...d, label })); } catch { fail(); }
    editingItemId = null;
  });
  $('#item-delete').addEventListener('click', async () => {
    const it = store.get(editingItemId); if (!it) return;
    if (await confirmDialog(`Delete “${it.data.label}”?`)) { await store.remove(editingItemId); editingItemId = null; closeDialog($('#dlg-item')); }
  });

  store.onChange(info => {
    if (info.syncMarker) return;
    if (!info.ids || info.ids.some(id => { const r = store.get(id); return r && (r.kind === 'goal' || r.kind === 'item'); })) renderGoals();
  });
}

function openGoalDialog(id) {
  editingGoalId = id;
  const g = id ? store.get(id) : null;
  $('#dlg-goal-h').textContent = g ? 'Edit long-term task' : 'New long-term task';
  $('#goal-title').value = g ? g.data.title : '';
  $('#goal-desc').value = g ? g.data.description : '';
  $('#goal-delete').classList.toggle('hidden', !g);
  openDialog($('#dlg-goal'));
  $('#goal-title').focus();
}

export function renderGoals() {
  const goals = store.all('goal').sort((a, b) => a.created_at - b.created_at);
  const list = $('#goals-list');
  if (!goals.length) { list.replaceChildren(h('li', { class: 'empty' }, 'No long-term tasks yet. Tap “+ New” to add one.')); return; }
  list.replaceChildren(...goals.map(goalCard));
  if (focusAddFor) {
    const inp = list.querySelector(`input[data-add-for="${CSS.escape(focusAddFor)}"]`);
    if (inp) inp.focus();
    focusAddFor = null;
  }
}

function goalCard(g) {
  const items = itemsOf(g.id);
  const done = items.filter(i => i.data.done).length;
  const isOpen = open.has(g.id);
  const sub = items.length ? `${done} of ${items.length} done` : 'No checklist items yet';

  const head = h('div', { class: 'goal-head' },
    h('button', {
      type: 'button', class: 'goal-toggle', 'aria-expanded': String(isOpen),
      onclick: () => { if (open.has(g.id)) open.delete(g.id); else open.add(g.id); renderGoals(); },
    },
      h('span', {}, h('div', { class: 'goal-title', text: g.data.title }), h('div', { class: 'goal-sub', text: sub })),
      h('span', { class: 'chev', 'aria-hidden': 'true' }, '▾')),
    h('button', { type: 'button', class: 'btn btn-quiet', 'aria-label': `Edit: ${g.data.title}`, onclick: () => openGoalDialog(g.id) }, 'Edit'));

  const sliderMount = h('div', { class: 'goal-slider' });
  createSlider(sliderMount, {
    label: `Progress: ${g.data.title}`, value: g.data.progress || 0,
    onCommit: v => store.update(g.id, d => ({ ...d, progress: v })).catch(fail),
  });
  const card = h('li', { class: 'goal', dataset: { open: String(isOpen) } }, head, sliderMount);
  if (!isOpen) return card;

  const addInput = h('input', { type: 'text', maxlength: 200, placeholder: 'Add a checklist item', 'aria-label': `Add checklist item to ${g.data.title}`, enterkeyhint: 'done', dataset: { addFor: g.id } });
  const form = h('form', { class: 'add-item', onsubmit: async e => {
    e.preventDefault();
    const label = addInput.value.trim(); if (!label) return;
    const order = items.reduce((m, i) => Math.max(m, i.data.order), -1) + 1;
    focusAddFor = g.id;
    try { await store.save('item', uid('i'), { goalId: g.id, label, done: false, order, linkedTaskId: null }); } catch { fail(); }
  } }, addInput, h('button', { type: 'submit', class: 'btn btn-primary', 'aria-label': 'Add item' }, 'Add'));

  card.append(h('div', { class: 'goal-body' },
    g.data.description ? h('p', { class: 'goal-desc', text: g.data.description }) : null,
    h('ul', { class: 'list' }, ...items.map(itemRow)),
    form));
  return card;
}

function itemRow(i) {
  return h('li', { class: `item${i.data.done ? ' done' : ''}` },
    h('button', {
      type: 'button', class: 'check', 'aria-pressed': String(!!i.data.done), 'aria-label': `${i.data.done ? 'Mark not done' : 'Mark done'}: ${i.data.label}`,
      onclick: () => store.update(i.id, d => ({ ...d, done: !d.done })).catch(fail),
    }, h('span')),
    h('span', { class: 'label', text: i.data.label }),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Edit: ${i.data.label}`, onclick: () => {
      editingItemId = i.id; $('#item-label').value = i.data.label; openDialog($('#dlg-item')); $('#item-label').focus();
    } }, '✎'));
}
