// Pure logic (no DOM, no storage) so it can be unit-tested in Node.
import { startOfLocalDay } from './util.js';

export const DECAY_MS = 4 * 24 * 60 * 60 * 1000;

export function decayLevel(task, now = Date.now()) {
  if (task.completed || task.archived || task.decayExempt) return 'fresh';
  const ref = task.renewedAt ?? task.createdAt;
  const age = now - ref;
  if (age < DECAY_MS * 0.5) return 'fresh';
  if (age < DECAY_MS) return 'aging';
  return 'old';
}

/**
 * Daily progress. `tasks` = array of {data, created_at} task records (non-deleted).
 * Denominator = every task that is active today: not archived AND (still open OR completed today).
 * Completed tasks stay in the denominator for the rest of the local day, then drop out at midnight so
 * the bar describes "today", not all history. Long-term tasks are never passed in here.
 */
export function dailyProgress(tasks, now = Date.now()) {
  const dayStart = startOfLocalDay(now);
  let done = 0, total = 0;
  for (const t of tasks) {
    const d = t.data;
    if (d.archived) continue;
    if (d.completed) {
      if (typeof d.completedAt === 'number' && d.completedAt >= dayStart) { done++; total++; }
    } else {
      total++;
    }
  }
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);
  return { done, total, pct };
}

export function matchesSearch(task, query) {
  const terms = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const title = String(task.title || '').toLowerCase();
  const tags = (task.tags || []).map(t => String(t).toLowerCase());
  return terms.every(term => title.includes(term) || tags.some(tg => tg.includes(term)));
}

export function cleanTags(input) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(input) ? input : []) {
    if (typeof raw !== 'string') continue;
    const t = raw.replace(/\s+/g, ' ').replace(/^#+/, '').trim().slice(0, 24);
    if (!t) continue;
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k); out.push(t);
    if (out.length >= 10) break;
  }
  return out;
}

export function sortItems(items) {
  return items.slice().sort((a, b) => (a.data.order - b.data.order) || (a.created_at - b.created_at) || a.id.localeCompare(b.id));
}

export const clampPct = v => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));

/** Sub tasks of a daily task: [{id, text, done}], max 20, text up to 120 chars. */
export function cleanSubtasks(input) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(input) ? input : []) {
    if (!raw || typeof raw.text !== 'string') continue;
    const text = raw.text.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!text) continue;
    let id = typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 60) : `s_${out.length}`;
    while (seen.has(id)) id += '_';
    seen.add(id);
    out.push({ id, text, done: !!raw.done });
    if (out.length >= 20) break;
  }
  return out;
}
