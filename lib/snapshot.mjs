// Pure functions on snapshots: tidy ids, spot an update, merge baselines.

const UPDATER = /updat|upgrade/i;

export function stripVersion(name) {
  return String(name)
    .replace(/\{[0-9a-fA-F-]{36}\}/g, '')
    .replace(/-?S-1-5-[0-9-]+/g, '')
    .replace(/v?\d+(\.\d+)+/g, '')
    .replace(/\d{4,}/g, '')
    .replace(/[\s_.-]+$/g, '')
    .trim();
}

export const isUpdater = (item) => UPDATER.test(`${item.serviceName || ''} ${item.taskName || ''} ${item.name || ''}`);

const RANK = { running: 2, enabled: 2, loaded: 2, present: 2, ok: 2, stopped: 1 };

export function normalize(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) throw new Error('The snapshot is not in the expected form.');
  const sections = { ...(raw.sections || {}) };
  const byId = new Map();
  for (const it of raw.items) {
    if (!it || typeof it.id !== 'string' || typeof it.group !== 'string') continue;
    let id = it.id;
    if (['task', 'service', 'startup'].includes(it.group) && isUpdater(it)) id = stripVersion(id);
    const item = { ...it, id, state: String(it.state) };
    const old = byId.get(id);
    if (!old || (RANK[item.state] || 0) > (RANK[old.state] || 0)) byId.set(id, item);
  }
  for (const [group, status] of Object.entries(sections)) {
    if (status !== 'ok') byId.set(`section:${group}`, { id: `section:${group}`, group, name: `${group} checks`, state: 'unknown', reason: String(status) });
  }
  return {
    version: 1,
    platform: raw.platform,
    takenAt: raw.takenAt || new Date().toISOString(),
    meta: { build: '', version: '', termsrv: '', hotfixes: [], elevated: false, ...(raw.meta || {}) },
    sections,
    items: [...byId.values()],
  };
}

export const index = (snap) => new Map(snap.items.map((i) => [i.id, i]));

// Why did we decide an update happened? Returns a list of plain reasons.
export function updateReasons(before, now) {
  const out = [];
  const os = now.platform === 'darwin' ? 'macOS' : 'Windows';
  if (before.build && now.build && before.build !== now.build) out.push(`${os} build ${before.build} -> ${now.build}`);
  const had = new Set(before.hotfixes || []);
  const added = had.size ? (now.hotfixes || []).filter((k) => !had.has(k)) : [];
  if (added.length) out.push(`New updates installed: ${added.slice(0, 6).join(', ')}${added.length > 6 ? ' and more' : ''}`);
  if (before.termsrv && now.termsrv && before.termsrv !== now.termsrv) out.push(`Remote Desktop system file ${before.termsrv} -> ${now.termsrv}`);
  return out;
}

export const metaOf = (snap) => ({ ...snap.meta, platform: snap.platform });

// A new baseline from a fresh snapshot, never forgetting what could not be checked.
export function merge(prev, cur) {
  if (!prev) return cur;
  const now = index(cur);
  const lostRights = prev.meta.elevated && !cur.meta.elevated;
  const items = new Map(now);
  let carriedTasks = false;
  for (const old of prev.items) {
    if (old.id.startsWith('section:')) continue;
    const c = now.get(old.id);
    if (c ? c.state === 'unknown' : cur.sections[old.group] !== 'ok') items.set(old.id, old);
    else if (!c && lostRights && old.group === 'task') { items.set(old.id, old); carriedTasks = true; }
  }
  const meta = { ...cur.meta };
  for (const k of ['build', 'version', 'termsrv']) if (!meta[k]) meta[k] = prev.meta[k];
  if (!meta.hotfixes?.length) meta.hotfixes = prev.meta.hotfixes;
  if (carriedTasks) meta.elevated = true;
  const sections = { ...cur.sections };
  for (const [g, s] of Object.entries(prev.sections || {})) if (s === 'ok') sections[g] = 'ok';
  return { ...cur, meta, sections, items: [...items.values()] };
}
