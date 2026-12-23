import { $, h } from './util.js';
import { cleanTags, cleanSubtasks } from './logic.js';
import { uid } from './util.js';

// ── Toasts ──
export function toast(message, { action = null, onAction = null, duration = 4500 } = {}) {
  const host = $('#toasts');
  const el = h('div', { class: 'toast', role: 'status' }, h('span', { text: message }));
  const remove = () => el.remove();
  if (action) el.append(h('button', { type: 'button', onclick: () => { remove(); if (onAction) onAction(); } }, action));
  host.append(el);
  if (duration > 0) setTimeout(remove, duration);
  return remove;
}

// ── Dialog helpers ──
export function openDialog(dlg) {
  if (dlg.open) return;
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
}
export function closeDialog(dlg, value) {
  if (typeof dlg.close === 'function') dlg.close(value); else dlg.removeAttribute('open');
}

/** Promise<boolean>. Used for every destructive action (no swipe / long-press deletion anywhere). */
export function confirmDialog(message, okLabel = 'Delete') {
  const dlg = $('#dlg-confirm');
  $('#confirm-msg').textContent = message;
  const ok = $('#confirm-ok'), cancel = $('#confirm-cancel');
  ok.textContent = okLabel;
  return new Promise(resolve => {
    const done = v => { ok.onclick = cancel.onclick = null; dlg.removeEventListener('close', onClose); resolve(v); };
    const onClose = () => done(dlg.returnValue === 'ok');
    dlg.addEventListener('close', onClose);
    ok.onclick = () => closeDialog(dlg, 'ok');
    cancel.onclick = () => closeDialog(dlg, 'cancel');
    dlg.returnValue = '';
    openDialog(dlg);
    cancel.focus();
  });
}

// ── Tag editor: chips + free text; Enter / comma / blur commits; backspace removes the last chip ──
export function createTagEditor(mount, initial = []) {
  let tags = cleanTags(initial);
  const chips = [];
  const input = h('input', {
    type: 'text', maxlength: 24, placeholder: 'Add tag', list: 'tag-suggestions',
    enterkeyhint: 'done', autocapitalize: 'off', autocomplete: 'off', 'aria-label': 'Add a tag',
  });
  const wrap = h('div', { class: 'tag-editor' });
  mount.replaceChildren(wrap);

  function render() {
    wrap.replaceChildren(
      ...tags.map(t => h('span', { class: 'chip' }, t,
        h('button', { type: 'button', class: 'x', 'aria-label': `Remove tag ${t}`, onclick: () => { tags = tags.filter(x => x !== t); render(); } }, '✕'))),
      input,
    );
  }
  function commit() {
    const raw = input.value;
    if (!raw.trim()) { input.value = ''; return; }
    tags = cleanTags([...tags, ...raw.split(',')]);
    input.value = '';
    render();
  }
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); commit(); input.focus(); }
    else if (e.key === 'Backspace' && !input.value && tags.length) { tags = tags.slice(0, -1); render(); input.focus(); }
  });
  input.addEventListener('input', () => { if (input.value.includes(',')) { commit(); input.focus(); } });
  input.addEventListener('blur', commit);
  render();
  return {
    getTags: () => { commit(); return tags.slice(); },
    setTags: t => { tags = cleanTags(t); input.value = ''; render(); },
    focus: () => input.focus(),
  };
}

export function refreshTagSuggestions(allTags) {
  const dl = $('#tag-suggestions');
  if (!dl) return;
  const uniq = cleanTags(allTags);
  dl.replaceChildren(...uniq.map(t => h('option', { value: t })));
}

// ── Sub-task editor: hidden until "+ Add sub task" is pressed, so it takes no room by default ──
export function createSubtaskEditor(mount, initial = []) {
  let subs = cleanSubtasks(initial);
  let open = false;
  const toggle = h('button', { type: 'button', class: 'btn btn-quiet sub-toggle', 'aria-expanded': 'false' });
  const list = h('ul', { class: 'sub-edit-list' });
  const input = h('input', { type: 'text', maxlength: 120, placeholder: 'Sub task', 'aria-label': 'New sub task', enterkeyhint: 'done', autocomplete: 'off' });
  const addBtn = h('button', { type: 'button', class: 'btn', 'aria-label': 'Add this sub task' }, 'Add');
  const panel = h('div', { class: 'sub-panel hidden' }, list, h('div', { class: 'row' }, input, addBtn));
  mount.replaceChildren(h('div', { class: 'sub-editor' }, toggle, panel));

  function render() {
    toggle.textContent = `${subs.length ? `Sub tasks (${subs.length})` : '+ Add sub task'} ${subs.length || open ? (open ? '▴' : '▾') : ''}`.trim();
    toggle.setAttribute('aria-expanded', String(open));
    panel.classList.toggle('hidden', !open);
    list.replaceChildren(...subs.map(s => h('li', {}, h('span', { class: 'grow', text: s.text }),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Remove sub task ${s.text}`, onclick: () => { subs = subs.filter(x => x.id !== s.id); render(); } }, '✕'))));
  }
  function commit() {
    const text = input.value.trim();
    if (!text) { input.value = ''; return; }
    subs = cleanSubtasks([...subs, { id: uid('s'), text, done: false }]);
    input.value = '';
    render();
  }
  toggle.addEventListener('click', () => { open = !open; render(); if (open) input.focus(); });
  addBtn.addEventListener('click', () => { commit(); input.focus(); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } });
  render();
  return {
    getSubtasks: () => { commit(); return subs.map(s => ({ ...s })); },
    setSubtasks: arr => { subs = cleanSubtasks(arr); open = false; input.value = ''; render(); },
  };
}
