// The commands. Everything that touches the OS arrives in `io`.
import fs from 'node:fs';
import { bold, green, red, yellow, dim, readJson, writeJson } from './common.mjs';
import { normalize, merge, index, updateReasons, metaOf } from './snapshot.mjs';
import { compare, alreadyBroken, linked } from './compare.mjs';
import { fixFor } from './fixes.mjs';
import { store } from './store.mjs';

export const VERSION = '1.0.0';
export const HELP = `AfterUpdate ${VERSION}: what did that update break?

  afterupdate install         take the first picture and check at every sign-in
  afterupdate check           compare this computer now with how it was
  afterupdate fix [id]        put back what can safely be put back (add --yes to skip the question)
  afterupdate report          show the last update report
  afterupdate accept <id|all> this change is fine, stop reporting it
  afterupdate snapshot        remember the computer as it is now
  afterupdate history         list saved snapshots
  afterupdate status          is AfterUpdate set up?
  afterupdate uninstall       remove AfterUpdate
  afterupdate --version

Exit codes: 0 all fine, 1 something went wrong, 2 problems found.`;

const COMMANDS = ['install', 'auto', 'check', 'fix', 'report', 'accept', 'snapshot', 'history', 'status', 'uninstall'];
const day = (iso) => new Date(iso).toLocaleString();

async function snapshot(io, base) {
  const snap = normalize(await io.collect());
  // A tool found before is still there if its file is, even with a shorter PATH.
  const before = base ? index(base) : new Map();
  for (const item of snap.items) {
    const old = before.get(item.id);
    if (item.group === 'tool' && item.state === 'missing' && old?.detail && io.exists(old.detail)) Object.assign(item, { state: 'present', detail: old.detail });
  }
  if (snap.items.every((i) => i.state === 'unknown')) throw new Error('Could not read this computer. Nothing was changed.');
  return snap;
}

function printFindings(io, result) {
  const { findings, changed, unknown, reminders = [] } = result;
  if (!findings.length) io.out(green('Nothing broke. Everything AfterUpdate watches is as good as before.'));
  for (const [severity, title, colour] of [['important', 'Important', red], ['worth', 'Worth a look', yellow]]) {
    const list = findings.filter((f) => f.severity === severity);
    if (!list.length) continue;
    io.out(`\n${bold(colour(title))}`);
    for (const f of list) {
      io.out(`  ${f.what}`);
      io.out(`    Why it matters: ${f.why}`);
      io.out(`    Fix: ${f.fix}${f.auto ? ' AfterUpdate can do this for you.' : ''}`);
      io.out(dim(`    id: ${f.id}`));
    }
  }
  if (changed.length) {
    io.out(`\n${bold('Changed (not a problem by itself)')}`);
    for (const c of changed.slice(0, 15)) io.out(`  ${c.text}`);
    if (changed.length > 15) io.out(`  and ${changed.length - 15} more`);
  }
  if (unknown.length) {
    io.out(`\n${bold('Could not check')} ${dim('(not counted as broken)')}`);
    for (const u of unknown.slice(0, 8)) io.out(`  ${u.name}: ${u.reason}`);
    if (unknown.length > 8) io.out(`  and ${unknown.length - 8} more`);
  }
  if (reminders.length) io.out(`\n${reminders.join('\n')}`);
  if (findings.some((f) => f.auto)) io.out('\nRun "afterupdate fix" to put those back.');
}

const makeReport = (base, cur, result) => ({ createdAt: new Date().toISOString(), from: metaOf(base), to: metaOf(cur), ...result, open: result.findings.map((f) => f.id) });

// Refresh the report against a new snapshot. The old baseline stays until
// nothing is left open. "Could not check" never counts as fixed.
function reconcile(st, base, cur, result, report) {
  const blind = new Set(result.unknown.map((u) => u.id));
  const still = report.findings.filter((f) => blind.has(f.id) && report.open.includes(f.id));
  const findings = [...result.findings, ...still];
  const next = { ...report, ...result, findings, open: findings.map((f) => f.id), to: metaOf(cur) };
  st.saveReport(next);
  if (!next.open.length) st.saveBaseline(merge(base, cur));
  return next;
}

async function auto(io, st, args) {
  const cfg = st.config();
  const waiting = !args.includes('--no-wait');
  if (waiting) await io.sleep(cfg.waitSeconds * 1000);
  const known = st.baseline();
  let cur = await snapshot(io, known);
  // Some services start late. Look twice before raising an alarm.
  if (waiting && known && compare(known, cur, io.ctx).findings.length) {
    await io.sleep(cfg.confirmSeconds * 1000);
    cur = await snapshot(io, known);
  }
  if (!fs.existsSync(st.dir)) return 0; // uninstalled while we were waiting
  const alert = await st.lock(() => {
    const base = st.baseline();
    st.saveSnapshot(cur);
    if (!base || base.platform !== cur.platform) {
      if (base) writeJson(st.file('baseline.other-system.json'), base);
      st.saveBaseline(cur);
      return null;
    }
    const report = st.report();
    const open = report?.open?.length > 0;
    const reasons = updateReasons(open ? report.to : metaOf(base), metaOf(cur));
    const result = compare(base, cur, io.ctx);
    if (reasons.length) {
      let next = makeReport(base, cur, result);
      if (open) {
        const blind = new Set(result.unknown.map((u) => u.id));
        const kept = report.findings.filter((f) => blind.has(f.id));
        next = { ...next, findings: [...next.findings, ...kept], open: [...next.open, ...kept.map((f) => f.id)] };
      }
      st.saveReport(next);
      if (!next.open.length) st.saveBaseline(merge(base, cur));
      st.log(`update seen (${reasons.join('; ')}), ${next.open.length} problem(s)`);
      return next;
    }
    if (open) reconcile(st, base, cur, result, report);
    // Without a build number we cannot tell whether an update happened.
    else if (cur.meta.build) st.saveBaseline(merge(base, cur));
    return null;
  });
  if (!alert) return 0;
  const n = alert.open.length;
  const title = n ? `Update check: ${n} thing${n > 1 ? 's' : ''} need${n > 1 ? '' : 's'} a look` : 'Update check: all good';
  const message = n ? `${alert.findings.slice(0, 2).map((f) => f.what).join(' ')} Run: afterupdate report` : 'The update did not break anything AfterUpdate watches.';
  try { await io.notify(title, message); } catch (e) { st.log(`notification failed: ${e.message}`); }
  const phoneProblem = await io.phone(title, message);
  if (phoneProblem) st.log(phoneProblem);
  return 0;
}

const needBaseline = (st) => {
  const base = st.baseline();
  if (!base) throw new Error('There is no picture of this computer yet. Run: afterupdate install');
  return base;
};

async function install(io, st) {
  const base = st.baseline();
  io.out(bold('Looking at this computer. This can take a minute.'));
  const cur = await snapshot(io, base);
  await st.lock(() => {
    st.saveSnapshot(cur);
    if (!st.baseline()) st.saveBaseline(cur);
  });
  const started = io.autostartOn();
  io.out(base ? `\nKept the picture you already had, from ${day(base.takenAt)}.` : '\nSaved the first picture of this computer.');
  io.out('\nWatching:');
  const count = (g) => cur.items.filter((i) => i.group === g && i.state !== 'unknown').length;
  const words = cur.platform === 'win32'
    ? [['rdp', 'Remote Desktop, its firewall rules and port'], ['rdpwrap', 'RDP Wrapper support for your Windows version'], ['service', 'services, including SSH and Tailscale'], ['task', 'scheduled tasks'], ['startup', 'startup apps'], ['power', 'lid, sleep and power plan settings'], ['net', 'DNS and proxy'], ['tool', 'developer tools (git, node, python, claude)']]
    : [['port', 'Remote Login and Screen Sharing'], ['agent', 'your background items (LaunchAgents)'], ['daemon', 'system background items'], ['touchid', 'Touch ID for sudo'], ['sudoers', 'sudo rule files'], ['pmset', 'power settings'], ['xcode', 'Apple developer tools'], ['brew', 'Homebrew'], ['firewall', 'firewall'], ['filevault', 'FileVault'], ['shell', 'default shell'], ['net', 'DNS and proxy'], ['tool', 'developer tools (git, node, python3, claude)']];
  for (const [g, text] of words) if (count(g)) io.out(`  ${text}${['service', 'task', 'startup', 'agent', 'daemon', 'sudoers'].includes(g) ? ` (${count(g)})` : ''}`);
  if (cur.platform === 'win32') io.out('  devices with a driver problem');
  const broken = alreadyBroken(cur);
  if (broken.length) {
    io.out(`\n${yellow('Already not right today (AfterUpdate will not blame an update for these):')}`);
    for (const b of broken) io.out(`  ${b}`);
  }
  const failed = Object.entries(cur.sections).filter(([, s]) => s !== 'ok');
  if (failed.length) io.out(`\nCould not check: ${failed.map(([g]) => g).join(', ')}. These are never reported as broken.`);
  if (!started.ok) { io.out(red(`\nCould not set up the check at sign-in: ${started.err || 'unknown reason'}. Run "afterupdate install" again.`)); return 1; }
  io.out('\nFrom now on AfterUpdate checks when you sign in and tells you if an update broke something.');
  return 0;
}

async function check(io, st) {
  const base = needBaseline(st);
  const result = compare(base, await snapshot(io, base), io.ctx);
  io.out(`Compared with the picture from ${day(base.takenAt)}.`);
  printFindings(io, result);
  return result.findings.length ? 2 : 0;
}

// Work out the actions for the current problems.
function plan(io, base, cur, result, only) {
  const b = index(base), c = index(cur);
  // An id with spaces typed without quotes arrives as several words.
  const want = only && [...only, only.join(' ')].map((s) => s.toLowerCase());
  return result.findings.filter((f) => !want || want.includes(f.id.toLowerCase()))
    .map((f) => ({ finding: f, action: f.auto ? fixFor(cur.platform, b.get(f.id), c.get(f.id), io.ctx) : null }));
}
const apply = (io, steps) => {
  const errors = {};
  for (const { finding, action } of [...steps].sort((x, y) => x.action.order - y.action.order)) {
    const r = io.apply(action);
    if (!r.ok) errors[finding.id] = (r.out || r.err || 'it did not work').split('\n')[0];
  }
  return errors;
};

// The administrator window started by "fix". It only runs the listed ids.
async function elevatedRun(io, st) {
  const ids = readJson(st.file('elevate.json'))?.ids || [];
  const base = needBaseline(st);
  const cur = await snapshot(io, base);
  const steps = plan(io, base, cur, compare(base, cur, io.ctx), ids).filter((s) => s.action);
  const errors = apply(io, steps);
  await io.sleep(3000);
  const after = compare(base, await snapshot(io, base), io.ctx);
  const left = new Set([...after.findings, ...after.unknown].map((f) => f.id));
  writeJson(st.file('elevate-result.json'), { fixed: steps.map((s) => s.finding.id).filter((id) => !left.has(id)), errors });
  return 0;
}

async function fix(io, st, args) {
  if (args.includes('--elevated-run')) return elevatedRun(io, st);
  const only = args.filter((a) => !a.startsWith('--'));
  const base = needBaseline(st);
  const cur = await snapshot(io, base);
  const result = compare(base, cur, io.ctx);
  const steps = plan(io, base, cur, result, only.length ? only : null);
  if (only.length && !steps.length) { io.out(`There is no open problem with the id "${only.join(' ')}". Run "afterupdate check" to see them.`); return 1; }
  if (!steps.length) {
    // Problems put right by hand are closed here too.
    await st.lock(() => {
      const report = st.report();
      if (report?.open?.length) reconcile(st, base, cur, result, report);
    });
    io.out(green('Nothing to fix.'));
    return 0;
  }
  const doable = steps.filter((s) => s.action), manual = steps.filter((s) => !s.action);
  if (manual.length) {
    io.out(bold('For you to do by hand:'));
    for (const { finding } of manual) io.out(`  ${finding.what}\n    ${finding.fix}`);
  }
  if (!doable.length) return 2;
  io.out(bold('\nAfterUpdate will:'));
  for (const { action } of doable) io.out(`  ${action.describe}${action.admin ? ' (needs administrator)' : ''}`);
  if (!args.includes('--yes') && !(await io.confirm('Do this now?'))) {
    io.out('\nNothing was changed. To do it, run: afterupdate fix --yes');
    return 2;
  }
  return st.lock(async () => {
    const elevated = cur.meta.elevated;
    const here = doable.filter((s) => elevated || !s.action.admin);
    const up = doable.filter((s) => !here.includes(s));
    const errors = apply(io, here);
    let confirmed = [];
    if (up.length) {
      writeJson(st.file('elevate.json'), { ids: up.map((s) => s.finding.id) });
      writeJson(st.file('elevate-result.json'), { fixed: [], errors: {} });
      io.out('\nWindows will now ask for administrator permission.');
      const r = io.elevate(st.dir);
      const answer = readJson(st.file('elevate-result.json')) || {};
      if (!r.ok) io.out(red('Administrator permission was not given, so those were not changed.'));
      Object.assign(errors, answer.errors);
      confirmed = answer.fixed || [];
    }
    await io.sleep(3000);
    const now = await snapshot(io, base);
    const after = compare(base, now, io.ctx);
    const stillBad = new Set(after.findings.map((f) => f.id));
    const blind = new Set(after.unknown.map((u) => u.id));
    let bad = 0;
    io.out('');
    for (const { finding, action } of doable) {
      const id = finding.id;
      if (!stillBad.has(id) && (!blind.has(id) || confirmed.includes(id))) io.out(`${green('Fixed:')} ${action.describe}`);
      else { bad++; io.out(`${red('Not fixed:')} ${action.describe}${errors[id] ? ` (${errors[id]})` : ''}`); }
    }
    const report = st.report();
    if (report?.open?.length) {
      // What the administrator window confirmed is not "unchecked" any more.
      reconcile(st, base, now, { ...after, unknown: after.unknown.filter((u) => !confirmed.includes(u.id)) }, report);
    }
    st.saveSnapshot(now);
    return bad ? 1 : manual.length ? 2 : 0;
  });
}

async function accept(io, st, args) {
  const what = args.filter((a) => !a.startsWith('--')).join(' ');
  if (!what) { io.out('Say what is fine: afterupdate accept <id> or afterupdate accept all'); return 1; }
  const first = needBaseline(st);
  const cur = await snapshot(io, first);
  return st.lock(() => {
    const base = needBaseline(st);
    const result = compare(base, cur, io.ctx);
    const report = st.report() || makeReport(base, cur, result);
    const open = [...new Set([...report.open, ...result.findings.map((f) => f.id)])];
    const all = what.toLowerCase() === 'all';
    const ids = all ? open : open.filter((id) => id.toLowerCase() === what.toLowerCase());
    if (!ids.length) {
      if (all) { st.saveBaseline(merge(base, cur)); io.out('There was nothing open. Saved the computer as it is now.'); return 0; }
      io.out(`There is no open problem with the id "${what}". Run "afterupdate check" to see them.`);
      return 1;
    }
    const drop = new Set([...ids, ...ids.flatMap((id) => linked[id.toLowerCase()] || [])]);
    const now = index(cur);
    const items = index(base);
    for (const id of drop) {
      const c = now.get(id);
      if (c && c.state !== 'unknown') items.set(id, c); else items.delete(id);
    }
    const nextBase = { ...base, items: [...items.values()] };
    st.saveBaseline(nextBase);
    const after = compare(nextBase, cur, io.ctx);
    reconcile(st, nextBase, cur, after, { ...report, findings: report.findings.filter((f) => !drop.has(f.id)), open: report.open.filter((id) => !drop.has(id)) });
    io.out(`Accepted: ${ids.join(', ')}`);
    return 0;
  });
}

async function save(io, st, args) {
  const base = st.baseline();
  const cur = await snapshot(io, base);
  if (base) {
    const open = compare(base, cur, io.ctx).findings;
    const pending = st.report()?.open?.length || 0;
    if ((open.length || pending) && !args.includes('--yes')) {
      io.out('There are open problems. Saving now would stop AfterUpdate reporting them:');
      for (const f of open) io.out(`  ${f.what}`);
      if (!(await io.confirm('Save anyway?'))) { io.out('Nothing was changed. To save anyway: afterupdate snapshot --yes'); return 2; }
    }
  }
  await st.lock(() => {
    st.saveSnapshot(cur);
    st.saveBaseline(cur);
    const report = st.report();
    if (report) st.saveReport({ ...report, open: [] });
  });
  io.out('Saved. Future checks compare against the computer as it is now.');
  return 0;
}

function showReport(io, st) {
  const r = st.report();
  if (!r) { io.out('No update has been seen yet, so there is no report.'); return 0; }
  io.out(`Report from ${day(r.createdAt)}. ${r.open.length ? `${r.open.length} still open.` : 'Nothing is open.'}`);
  printFindings(io, { ...r, findings: r.findings.filter((f) => r.open.includes(f.id)) });
  return r.open.length ? 2 : 0;
}

export async function main(argv, io) {
  const [command = '--help', ...args] = argv;
  if (['--help', '-h', 'help'].includes(command) || args.includes('--help')) { io.out(HELP); return 0; }
  if (['--version', '-v'].includes(command)) { io.out(VERSION); return 0; }
  if (!COMMANDS.includes(command)) { io.out(`Unknown command: ${command}\n\n${HELP}`); return 1; }
  const st = store(io.dataDir);
  if (command === 'uninstall') {
    io.uninstall();
    io.out('AfterUpdate is removed. Anything it fixed stays fixed.');
    return 0;
  }
  if (!['win32', 'darwin'].includes(io.platform)) { io.out('AfterUpdate works on Windows and Mac only.'); return 1; }
  try {
    if (command === 'history') {
      const list = st.history();
      if (!list.length) io.out('No snapshots yet.');
      let last = '';
      for (const s of list) { io.out(`${day(s.takenAt)}  build ${s.build}${last && s.build !== last ? '  (updated)' : ''}`); last = s.build; }
      return 0;
    }
    if (command === 'status') {
      const base = st.baseline();
      io.out(`Checks at sign-in: ${io.autostartIsOn() ? 'on' : 'off (run "afterupdate install")'}`);
      io.out(base ? `Compared against: ${day(base.takenAt)}, build ${base.meta.build}` : 'No picture of this computer yet.');
      const open = st.report()?.open?.length || 0;
      io.out(`Open problems: ${open}`);
      return open ? 2 : 0;
    }
    if (command === 'report') return showReport(io, st);
    const fn = { install, auto, check, fix, accept, snapshot: save }[command];
    return await fn(io, st, args);
  } catch (e) {
    if (command === 'auto') st.log(`check failed: ${e.message}`);
    throw e;
  }
}
