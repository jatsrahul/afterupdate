import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { main } from '../lib/app.mjs';
import { normalize, stripVersion } from '../lib/snapshot.mjs';
import { compare, alreadyBroken } from '../lib/compare.mjs';
import { fixFor, safeName } from '../lib/fixes.mjs';
import { collectMac, touchId } from '../lib/mac.mjs';
import { phone, toastScript, desktop } from '../lib/notify.mjs';
import { windows, windowsHarmless, windowsBroken, macSys, macOutputs } from './fixtures.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'after update é '));
const run = (a, b) => compare(normalize(a), normalize(b), { home: '/Users/Zoë Smith', uid: 501 });
const ids = (r) => r.findings.map((f) => f.id).sort();
const get = (s, id) => s.items.find((i) => i.id === id);

// A pretend computer: `state` is what the collector sees right now.
function machine(state = windows()) {
  const m = {
    state, lines: [], notes: [], phones: [], applied: [], slept: [],
    platform: state.platform, dataDir: temp(), ctx: { home: '/Users/Zoë Smith', uid: 501 },
    collect: () => structuredClone(m.state),
    exists: () => false,
    out: (s) => m.lines.push(s),
    sleep: async (ms) => { m.slept.push(ms); },
    confirm: async () => false,
    apply: (a) => { m.applied.push(a); m.onApply?.(a); return { ok: true }; },
    elevate: () => ({ ok: false }),
    notify: (t, msg) => m.notes.push([t, msg]),
    phone: async (t) => { m.phones.push(t); return null; },
    autostartOn: () => ({ ok: true }),
    autostartIsOn: () => true,
    uninstall: () => fs.rmSync(m.dataDir, { recursive: true, force: true }),
  };
  m.cmd = async (...a) => { m.lines = []; const code = await main(a, m); return { code, text: m.lines.join('\n') }; };
  m.read = (f) => JSON.parse(fs.readFileSync(path.join(m.dataDir, f), 'utf8'));
  return m;
}

test('a harmless update raises no alarm', () => {
  const r = run(windows(), windowsHarmless());
  assert.deepEqual(r.findings, []);
  assert.match(r.changed.map((c) => c.text).join('\n'), /19045\.5247 -> 19045\.5371/);
});

test('real breakage is found, ranked, and each cause reported once', () => {
  const r = run(windows(), windowsBroken());
  assert.deepEqual(ids(r), ['device:USB\\VID_0BDA&PID_8153\\000001', 'power:lid-ac', 'rdpwrap:section', 'service:sshd', 'task:\\Nightly Backup']);
  assert.equal(r.findings[0].severity, 'important');
  assert.equal(r.findings.at(-1).id, 'task:\\Nightly Backup');
  const wrap = r.findings.find((f) => f.id === 'rdpwrap:section');
  assert.equal(wrap.auto, false);
  assert.match(wrap.what, /\[10\.0\.19041\.5369\]/);
  assert.match(wrap.fix, /stascorp\/rdpwrap\/issues/);
  assert.match(wrap.fix, /iex \(irm/);
});

test('things already broken in the baseline are not blamed on the update', () => {
  assert.deepEqual(run(windowsBroken(), windowsBroken()).findings, []);
  assert.match(alreadyBroken(normalize(windowsBroken())).join('\n'), /RDP Wrapper has no section/);
});

test('unknown is never reported as broken', () => {
  const cur = windows();
  cur.meta.build = '19045.9999';
  cur.sections.service = 'Access is denied.';
  cur.sections.task = 'The task service is not available.';
  cur.sections.device = 'nope';
  cur.items = cur.items.filter((i) => !['service', 'task', 'device'].includes(i.group));
  Object.assign(get(cur, 'power:lid-ac'), { state: 'unknown', reason: 'not reported' });
  const r = run(windows(), cur);
  assert.deepEqual(r.findings, []);
  assert.ok(r.unknown.some((u) => u.id === 'service:sshd' && u.reason === 'Access is denied.'));
});

test('tasks only an administrator can see are not called missing', () => {
  const base = windows();
  base.meta.elevated = true;
  const cur = windows();
  cur.items = cur.items.filter((i) => i.id !== 'task:\\Nightly Backup');
  assert.deepEqual(run(base, cur).findings, []);
  assert.deepEqual(ids(run(windows(), cur)), ['task:\\Nightly Backup']);
});

test('version numbers in updater names are ignored', () => {
  assert.equal(stripVersion('GoogleUpdaterService131.0.6778.86'), 'GoogleUpdaterService');
  assert.equal(stripVersion('OneDrive Standalone Update Task-S-1-5-21-111-222-333-1001'), 'OneDrive Standalone Update Task');
});

test('fix commands are built from checked, quoted names', () => {
  const b = normalize(windows()), c = normalize(windowsBroken());
  const at = (s, id) => s.items.find((i) => i.id === id);
  const sshd = fixFor('win32', at(b, 'service:sshd'), at(c, 'service:sshd'), {});
  assert.match(sshd.script, /Set-Service -Name 'sshd' -StartupType Automatic\nStart-Service -Name 'sshd'/);
  assert.equal(sshd.admin, true);
  const lid = fixFor('win32', at(b, 'power:lid-ac'), at(c, 'power:lid-ac'), {});
  assert.match(lid.script, /\/setacvalueindex 381b4222-\S+ SUB_BUTTONS LIDACTION 0/);

  const task = at(b, 'task:\\Nightly Backup');
  const hostile = "a'; Remove-Item C:\\ -Recurse; '";
  const quoted = fixFor('win32', task, { ...task, state: 'disabled', taskName: hostile }, {});
  assert.ok(quoted.script.includes("-TaskName 'a''; Remove-Item C:\\ -Recurse; '''"));
  for (const bad of ['x\u2019; calc; \u2019', 'all*', 'a\nb', '']) {
    assert.equal(safeName(bad), false);
    assert.equal(fixFor('win32', task, { ...task, state: 'disabled', taskName: bad }, {}), null);
  }
  const lidBase = at(b, 'power:lid-ac');
  assert.equal(fixFor('win32', { ...lidBase, state: '0; calc' }, at(c, 'power:lid-ac'), {}), null);
  assert.equal(fixFor('win32', lidBase, { ...at(c, 'power:lid-ac'), scheme: 'x; calc' }, {}), null);
});

test('auto: same build refreshes quietly, an update saves a report and notifies once', async () => {
  const m = machine();
  assert.equal((await m.cmd('install')).code, 0);
  m.state.items.push({ id: 'startup:user:New', group: 'startup', name: 'New', state: 'enabled' });
  await m.cmd('auto', '--no-wait');
  assert.ok(m.read('baseline.json').items.some((i) => i.id === 'startup:user:New'));
  assert.equal(m.notes.length, 0);
  assert.deepEqual(m.slept, []);

  m.state = windowsBroken();
  await m.cmd('auto');
  assert.deepEqual(m.slept, [75000, 120000]);
  assert.equal(m.notes.length, 1);
  assert.equal(m.phones.length, 1);
  assert.equal(m.read('baseline.json').meta.build, '19045.5247');

  // Signing in again: no new alarm, and the old picture is still kept.
  await m.cmd('auto', '--no-wait');
  await m.cmd('install');
  assert.equal(m.notes.length, 1);
  assert.equal(m.read('baseline.json').meta.build, '19045.5247');
  assert.equal((await m.cmd('report')).code, 2);
});

test('auto: a check that cannot run does not close an open problem', async () => {
  const m = machine();
  await m.cmd('install');
  m.state = windowsBroken();
  await m.cmd('auto', '--no-wait');
  m.state.sections.task = 'broken';
  m.state.items = m.state.items.filter((i) => i.group !== 'task');
  await m.cmd('auto', '--no-wait');
  assert.ok(m.read('report.json').open.includes('task:\\Nightly Backup'));
});

test('accept clears one problem, then all, and then the baseline moves on', async () => {
  const m = machine();
  await m.cmd('install');
  m.state = windowsBroken();
  await m.cmd('auto', '--no-wait');
  assert.equal((await m.cmd('accept', 'SERVICE:SSHD')).code, 0);
  assert.ok(!m.read('report.json').open.includes('service:sshd'));
  assert.ok(!m.read('report.json').open.includes('port:22'));
  assert.equal(m.read('baseline.json').meta.build, '19045.5247');
  assert.equal((await m.cmd('accept', 'nothing:here')).code, 1);
  assert.equal((await m.cmd('accept', 'all')).code, 0);
  assert.deepEqual(m.read('report.json').open, []);
  assert.equal(m.read('baseline.json').meta.build, '19045.5371');
  assert.equal((await m.cmd('check')).code, 0);
});

test('fix asks first, applies in order, and confirms by looking again', async () => {
  const m = machine();
  await m.cmd('install');
  const broken = windows();
  broken.meta.build = '19045.5371';
  broken.meta.elevated = true;
  get(broken, 'rdp:enabled').state = 'off';
  get(broken, 'firewall:rdp').state = 'off';
  Object.assign(get(broken, 'service:Spooler'), { state: 'stopped', startType: 'disabled' });
  get(broken, 'task:\\Nightly Backup').state = 'disabled';
  m.state = broken;
  await m.cmd('auto', '--no-wait');
  let r = await m.cmd('fix');
  assert.equal(r.code, 2);
  assert.equal(m.applied.length, 0);
  assert.match(r.text, /fix --yes/);

  // The task refuses to come back: it must be reported as not fixed.
  m.onApply = (a) => {
    if (a.script.includes('fDenyTSConnections')) get(m.state, 'rdp:enabled').state = 'on';
    if (a.script.includes('NetFirewallRule')) get(m.state, 'firewall:rdp').state = 'on';
    if (a.script.includes('Spooler')) Object.assign(get(m.state, 'service:Spooler'), { state: 'running', startType: 'auto' });
  };
  r = await m.cmd('fix', '--yes');
  assert.equal(r.code, 1);
  assert.deepEqual(m.applied.map((a) => a.order), [1, 2, 3, 4]);
  assert.match(r.text, /Not fixed: Turn the scheduled task/);
  assert.deepEqual(m.read('report.json').open, ['task:\\Nightly Backup']);
  m.onApply = () => { get(m.state, 'task:\\Nightly Backup').state = 'enabled'; };
  assert.equal((await m.cmd('fix', 'task:\\nightly backup', '--yes')).code, 0);
  assert.deepEqual(m.read('report.json').open, []);
  assert.equal(m.read('baseline.json').meta.build, '19045.5371');
});

test('without administrator rights, only those items go to the administrator window', async () => {
  const m = machine();
  await m.cmd('install');
  get(m.state, 'task:\\Nightly Backup').state = 'disabled';
  get(m.state, 'power:lid-ac').state = '1';
  m.onApply = () => { get(m.state, 'power:lid-ac').state = '0'; };
  let asked;
  m.elevate = (dir) => { asked = JSON.parse(fs.readFileSync(path.join(dir, 'elevate.json'))).ids; return { ok: false }; };
  const r = await m.cmd('fix', '--yes');
  assert.deepEqual(asked, ['task:\\Nightly Backup']);
  assert.equal(m.applied.length, 1);
  assert.equal(r.code, 1);
  assert.match(r.text, /permission was not given/);

  // The administrator window itself does only what was listed.
  m.applied = [];
  m.onApply = () => { get(m.state, 'task:\\Nightly Backup').state = 'enabled'; };
  await m.cmd('fix', '--elevated-run');
  assert.equal(m.applied.length, 1);
  assert.deepEqual(m.read('elevate-result.json').fixed, ['task:\\Nightly Backup']);
});

test('snapshot will not silently swallow open problems', async () => {
  const m = machine();
  await m.cmd('install');
  m.state = windowsBroken();
  assert.equal((await m.cmd('snapshot')).code, 2);
  assert.equal(m.read('baseline.json').meta.build, '19045.5247');
  assert.equal((await m.cmd('snapshot', '--yes')).code, 0);
  assert.equal(m.read('baseline.json').meta.build, '19045.5371');
});

test('a damaged baseline is left alone, and only 20 snapshots are kept', async () => {
  const m = machine();
  await m.cmd('install');
  for (let i = 0; i < 24; i++) {
    m.state.takenAt = `2026-11-02T10:00:${String(i).padStart(2, '0')}.000Z`;
    await m.cmd('auto', '--no-wait');
  }
  assert.equal(fs.readdirSync(path.join(m.dataDir, 'snapshots')).length, 20);
  fs.writeFileSync(path.join(m.dataDir, 'baseline.json'), '{ half');
  await assert.rejects(m.cmd('auto', '--no-wait'), /not valid JSON/);
  assert.equal(fs.readFileSync(path.join(m.dataDir, 'baseline.json'), 'utf8'), '{ half');
  assert.ok(!fs.existsSync(path.join(m.dataDir, 'lock')));
});

test('Mac: collector reads the machine and a healthy one compares clean', () => {
  const s = normalize(collectMac(macSys()));
  assert.deepEqual(Object.values(s.sections).filter((v) => v !== 'ok'), []);
  const state = Object.fromEntries(s.items.map((i) => [i.id, i.state]));
  assert.equal(state['port:22'], 'listening');
  assert.equal(state['agent:com.example.sync.plist'], 'loaded');
  assert.equal(state['touchid:sudo'], 'on');
  assert.equal(state['daemon:com.docker.vmnetd.plist'], 'present');
  assert.equal(state['pmset:AC Power:sleep'], '0');
  assert.equal(state['tool:git'], 'present');
  assert.equal(state['tool:claude'], 'missing');
  assert.deepEqual(compare(s, s).findings, []);
});

test('Mac: after an update, breakage is found with the right commands', () => {
  const out = macOutputs();
  out['/usr/bin/sw_vers -buildVersion'] = '25A354';
  out['/usr/bin/sw_vers -productVersion'] = '26.0';
  out['/usr/sbin/netstat -an -p tcp'] = 'tcp4 0 0 *.5900 *.* LISTEN';
  delete out['/bin/launchctl print gui/501/com.example.sync'];
  delete out['/usr/bin/xcrun --find git'];
  const before = collectMac(macSys());
  const after = collectMac(macSys(out, { '/etc/pam.d/sudo': 'auth required pam_opendirectory.so\n' }));
  const r = run(before, after);
  assert.deepEqual(ids(r), ['agent:com.example.sync.plist', 'port:22', 'touchid:sudo', 'xcode:tools']);
  assert.match(r.findings.find((f) => f.id === 'touchid:sudo').fix, />> \/etc\/pam\.d\/sudo_local/);
  assert.match(r.reminders.join('\n'), /x-apple\.systempreferences:/);
  assert.equal(r.findings.find((f) => f.group === 'agent').auto, true);
  const [b, c] = [before, after].map((s) => s.items.find((i) => i.group === 'agent'));
  const ctx = { home: '/Users/Zoë Smith', uid: 501 };
  assert.deepEqual(fixFor('darwin', b, c, ctx).commands, [['/bin/launchctl', ['bootstrap', 'gui/501', '/Users/Zoë Smith/Library/LaunchAgents/com.example.sync.plist']]]);
  assert.equal(fixFor('darwin', b, { ...c, plist: '/Library/LaunchDaemons/evil.plist' }, ctx), null);
});

test('Mac: no login session means unknown, not "everything stopped"', () => {
  const out = macOutputs();
  delete out['/bin/launchctl print gui/501'];
  const r = run(collectMac(macSys()), collectMac(macSys(out)));
  assert.deepEqual(r.findings, []);
  assert.ok(r.unknown.some((u) => u.group === 'agent'));
  assert.equal(touchId('# auth sufficient pam_tid.so', 'auth sufficient pam_tid.so'), 'off');
});

test('phone alert uses the Pulse settings', async () => {
  const home = temp();
  assert.equal(await phone(home, 'T', 'M'), null);
  let seen;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => { seen = { url: req.url, auth: req.headers.authorization, body }; res.end('ok'); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  fs.mkdirSync(path.join(home, '.pulse'));
  fs.writeFileSync(path.join(home, '.pulse', 'config.json'), JSON.stringify({ server: `http://127.0.0.1:${server.address().port}/`, topic: 'my topic', token: 'abc' }));
  assert.equal(await phone(home, 'Title', 'Two things broke'), null);
  server.close();
  assert.deepEqual(seen, { url: '/my%20topic', auth: 'Bearer abc', body: 'Two things broke' });
});

test('notification text cannot break out of the script', () => {
  assert.ok(toastScript('a', "x\u2019); calc; '").includes("'x''); calc; '''"));
  let args;
  desktop('darwin', 'T', '"; do shell script "x', { run: (c, a) => { args = a; } });
  assert.equal(args.at(-2), '"; do shell script "x');
});

test('command line: help, version, unknown command', () => {
  const cli = (...a) => spawnSync(process.execPath, [path.join(root, 'cli.mjs'), ...a], { encoding: 'utf8' });
  assert.equal(cli('--help').status, 0);
  assert.equal(cli('--version').stdout.trim(), '1.0.0');
  const r = cli('frobnicate');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Unknown command/);
});

const ps = ['powershell.exe', 'pwsh'].find((p) => spawnSync(p, ['-NoProfile', '-Command', 'exit 0']).status === 0);
test('the PowerShell parses', { skip: !ps && 'PowerShell is not installed here' }, () => {
  const file = path.join(root, 'lib', 'collect-windows.ps1');
  const script = `$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${file.replace(/'/g, "''")}', [ref]$null, [ref]$e); $e | ForEach-Object { $_.Message }; exit $e.Count`;
  const r = spawnSync(ps, ['-NoProfile', '-Command', script], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('the Windows script is plain ASCII with no PowerShell 7 syntax', () => {
  const text = fs.readFileSync(path.join(root, 'lib', 'collect-windows.ps1'), 'utf8');
  assert.ok(/^[\x00-\x7f]*$/.test(text));
  assert.ok(!/\?\?|\?\.| && |\|\| /.test(text));
});
