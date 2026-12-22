// Mac collector. All OS access goes through `sys`, so it can be tested anywhere.
import path from 'node:path';

const OWN = 'com.jatsrahul.afterupdate';
const PMSET_KEYS = ['sleep', 'disksleep', 'displaysleep', 'womp', 'autorestart', 'powernap', 'tcpkeepalive', 'lowpowermode'];

export function parsePmset(text) {
  const out = [];
  let source = '';
  for (const line of text.split('\n')) {
    const head = /^(AC Power|Battery Power|UPS Power):/.exec(line.trim());
    if (head) { source = head[1]; continue; }
    const kv = /^\s+([A-Za-z]+)\s+(\d+)/.exec(line);
    if (source && kv && PMSET_KEYS.includes(kv[1])) out.push({ source, key: kv[1], value: kv[2] });
  }
  return out;
}

export function listening(netstat, port) {
  return netstat.split('\n').some((l) => /LISTEN/.test(l) && new RegExp(`[.:]${port}$`).test(l.trim().split(/\s+/)[3] || ''));
}

export function touchId(sudo, sudoLocal) {
  const tid = /^\s*auth\s+\S+\s+pam_tid\.so/m;
  if (tid.test(sudo)) return 'on';
  return /^\s*auth\s+include\s+sudo_local/m.test(sudo) && tid.test(sudoLocal) ? 'on' : 'off';
}

export function collectMac(sys) {
  const items = [], sections = {};
  const meta = { build: '', version: '', termsrv: '', hotfixes: [], elevated: false };
  const add = (group, key, name, state, more) => items.push({ id: `${group}:${key}`, group, name, state, ...more });
  const section = (name, body) => {
    try { body(); sections[name] = 'ok'; } catch (e) { sections[name] = e.message; }
  };
  const must = (cmd, args) => {
    const r = sys.run(cmd, args);
    if (!r.ok) throw new Error(`${path.posix.basename(cmd)} did not answer: ${(r.err || r.out || `code ${r.code}`).split('\n')[0]}`);
    return r.out;
  };
  const optional = (file) => {
    try { return sys.readFile(file); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; }
  };

  section('build', () => {
    meta.build = must('/usr/bin/sw_vers', ['-buildVersion']);
    meta.version = must('/usr/bin/sw_vers', ['-productVersion']);
  });
  section('port', () => {
    const out = must('/usr/sbin/netstat', ['-an', '-p', 'tcp']);
    add('port', '22', 'Remote Login (SSH)', listening(out, 22) ? 'listening' : 'closed');
    add('port', '5900', 'Screen Sharing', listening(out, 5900) ? 'listening' : 'closed');
  });
  section('xcode', () => {
    const p = sys.run('/usr/bin/xcode-select', ['-p']);
    let state = 'missing';
    // Only ask xcrun when tools are selected, so no install window pops up.
    if (p.ok) state = sys.exists(p.out) && sys.run('/usr/bin/xcrun', ['--find', 'git']).ok ? 'ok' : 'broken';
    else if (p.code === null) throw new Error('xcode-select did not answer.');
    add('xcode', 'tools', 'Apple developer tools', state);
  });
  section('agent', () => {
    const domain = `gui/${sys.uid}`;
    const dir = path.posix.join(sys.home, 'Library', 'LaunchAgents');
    let files;
    try { files = sys.readDir(dir); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
    must('/bin/launchctl', ['print', domain]);
    const off = sys.run('/bin/launchctl', ['print-disabled', domain]).out;
    const disabled = new Set([...off.matchAll(/"([^"]+)"\s*=>\s*(disabled|true)/g)].map((m) => m[1]));
    for (const file of files.filter((f) => f.endsWith('.plist') && !f.startsWith('.')).sort()) {
      const plist = path.posix.join(dir, file);
      const r = sys.run('/usr/bin/plutil', ['-extract', 'Label', 'raw', '-o', '-', plist]);
      let label = r.ok ? r.out : '';
      if (!label) { try { label = /<key>Label<\/key>\s*<string>([^<]+)<\/string>/.exec(sys.readFile(plist))?.[1] || ''; } catch { /* unreadable */ } }
      if (label === OWN) continue;
      if (!label) { add('agent', file, file, 'unknown', { reason: 'Its file could not be read.', plist }); continue; }
      const state = disabled.has(label) ? 'disabled' : sys.run('/bin/launchctl', ['print', `${domain}/${label}`]).ok ? 'loaded' : 'not loaded';
      add('agent', file, label, state, { label, plist });
    }
  });
  section('daemon', () => {
    for (const f of sys.readDir('/Library/LaunchDaemons').filter((n) => n.endsWith('.plist') && !n.startsWith('com.apple.'))) add('daemon', f, f.slice(0, -6), 'present');
  });
  section('touchid', () => {
    add('touchid', 'sudo', 'Touch ID for sudo', touchId(sys.readFile('/etc/pam.d/sudo'), optional('/etc/pam.d/sudo_local')));
  });
  section('sudoers', () => {
    for (const f of sys.readDir('/etc/sudoers.d').filter((n) => !n.startsWith('.'))) add('sudoers', f, f, 'present');
  });
  section('pmset', () => {
    for (const p of parsePmset(must('/usr/bin/pmset', ['-g', 'custom']))) {
      add('pmset', `${p.source}:${p.key}`, `Power setting "${p.key}" (${p.source})`, p.value, { source: p.source, key: p.key });
    }
  });
  section('net', () => {
    const dns = [...new Set([...must('/usr/sbin/scutil', ['--dns']).matchAll(/nameserver\[\d+\]\s*:\s*(\S+)/g)].map((m) => m[1]))];
    add('net', 'dns', 'DNS servers', dns.join(', '));
    const p = must('/usr/sbin/scutil', ['--proxy']);
    const value = (k) => new RegExp(`\\b${k}\\s*:\\s*(\\S+)`).exec(p)?.[1];
    const on = ['HTTP', 'HTTPS', 'SOCKS'].filter((k) => value(`${k}Enable`) === '1').map((k) => `${k} ${value(`${k}Proxy`) || ''}`.trim());
    if (value('ProxyAutoConfigEnable') === '1') on.push('automatic');
    add('net', 'proxy', 'Proxy', on.join(', ') || 'none');
  });
  section('firewall', () => {
    const out = must('/usr/libexec/ApplicationFirewall/socketfilterfw', ['--getglobalstate']);
    const state = /disabled|State\s*=\s*0/i.test(out) ? 'off' : /enabled|State\s*=\s*[12]/i.test(out) ? 'on' : 'unknown';
    add('firewall', 'mac', 'Mac firewall', state, state === 'unknown' ? { reason: 'The answer was not understood.' } : {});
  });
  section('shell', () => {
    if (!sys.shell) throw new Error('Your shell is not known.');
    add('shell', 'default', 'Default shell', sys.shell);
  });
  section('filevault', () => {
    const out = must('/usr/bin/fdesetup', ['status']);
    const state = /FileVault is On/i.test(out) ? 'on' : /FileVault is Off/i.test(out) ? 'off' : 'unknown';
    add('filevault', 'disk', 'FileVault', state, state === 'unknown' ? { reason: 'The answer was not understood.' } : {});
  });
  section('brew', () => {
    const brew = ['/opt/homebrew/bin/brew', '/usr/local/bin/brew'].find((b) => sys.exists(b));
    if (!brew) { add('brew', 'prefix', 'Homebrew', 'missing'); return; }
    const r = sys.run(brew, ['--prefix'], { env: { ...sys.env, HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_ANALYTICS: '1' } });
    add('brew', 'prefix', 'Homebrew', r.ok && sys.exists(r.out) ? 'ok' : 'broken', { detail: brew });
  });
  section('tool', () => {
    const dirs = [...String(sys.env.PATH || '').split(':'), '/opt/homebrew/bin', '/usr/local/bin', path.posix.join(sys.home, '.local', 'bin')].filter(Boolean);
    for (const name of ['git', 'node', 'python3', 'claude']) {
      // /usr/bin/git and python3 are stand-ins that exist even without the tools.
      const hit = dirs.filter((d) => !(d === '/usr/bin' && name !== 'node')).map((d) => path.posix.join(d, name)).find((f) => sys.exists(f));
      add('tool', name, name, hit ? 'present' : 'missing', hit ? { detail: hit } : {});
    }
  });
  return { platform: 'darwin', meta, sections, items };
}
