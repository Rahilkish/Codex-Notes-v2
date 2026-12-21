import { $, h } from './util.js';
import { cleanTags } from './logic.js';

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
