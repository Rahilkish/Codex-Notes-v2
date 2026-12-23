// Manual progress slider: only the round handle is draggable (so scrolling the page never moves it),
// keyboard accessible, with a small percentage label above the handle.
import { h } from './util.js';
import { clampPct } from './logic.js';

export const pctFromX = (x, left, width) => (width <= 0 ? 0 : clampPct(((x - left) / width) * 100));

export function createSlider(mount, { label, value = 0, onCommit }) {
  let val = clampPct(value), startVal = val, dragging = false, timer = null;

  const fill = h('div', { class: 's-fill' });
  const bubble = h('span', { class: 's-bubble', 'aria-hidden': 'true' });
  const thumb = h('div', {
    class: 's-thumb', role: 'slider', tabindex: '0', 'aria-label': label,
    'aria-valuemin': '0', 'aria-valuemax': '100',
  }, h('span', { class: 's-knob' }));
  const track = h('div', { class: 's-track' }, fill, bubble, thumb);
  const root = h('div', { class: 'slider' }, track);
  mount.replaceChildren(root);

  function paint() {
    fill.style.width = `${val}%`;
    thumb.style.left = `${val}%`;
    bubble.style.left = `${val}%`;
    bubble.textContent = `${val}%`;
    thumb.setAttribute('aria-valuenow', String(val));
    thumb.setAttribute('aria-valuetext', `${val} percent`);
  }

  thumb.addEventListener('pointerdown', e => {
    dragging = true; startVal = val;
    if (thumb.setPointerCapture) { try { thumb.setPointerCapture(e.pointerId); } catch { /* ignore */ } }
    thumb.classList.add('dragging');
    e.preventDefault();
  });
  thumb.addEventListener('pointermove', e => {
    if (!dragging) return;
    const r = track.getBoundingClientRect();
    val = pctFromX(e.clientX, r.left, r.width);
    paint();
  });
  const end = commit => {
    if (!dragging) return;
    dragging = false; thumb.classList.remove('dragging');
    if (!commit) { val = startVal; paint(); return; }
    if (val !== startVal) onCommit(val);
  };
  thumb.addEventListener('pointerup', () => end(true));
  thumb.addEventListener('pointercancel', () => end(false));
  thumb.addEventListener('lostpointercapture', () => end(true));

  thumb.addEventListener('keydown', e => {
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10 }[e.key];
    let next;
    if (step) next = val + step; else if (e.key === 'Home') next = 0; else if (e.key === 'End') next = 100; else return;
    e.preventDefault();
    val = clampPct(next); paint();
    clearTimeout(timer);
    timer = setTimeout(() => onCommit(val), 350);
  });

  paint();
  return {
    setValue(v) { if (dragging) return; val = clampPct(v); paint(); },
    getValue: () => val,
  };
}
