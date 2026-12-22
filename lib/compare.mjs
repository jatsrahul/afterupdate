// Compares a baseline with a fresh snapshot. Reports only what got worse.
import { index, isUpdater, updateReasons, metaOf } from './snapshot.mjs';
import { fixFor, powerWords } from './fixes.mjs';

const CORE = new Set(['termservice', 'sshd', 'tailscale']);
// Services Windows and common apps start and stop whenever they like.
export const ON_DEMAND = new Set(['appreadiness', 'appxsvc', 'bits', 'brave', 'bravem', 'cdpsvc', 'clipsvc', 'defragsvc', 'dosvc', 'edgeupdate', 'edgeupdatem', 'gpsvc', 'gupdate', 'gupdatem', 'installservice', 'mapsbroker', 'msiserver', 'netsetupsvc', 'remoteregistry', 'sppsvc', 'stisvc', 'swprv', 'tiledatamodelsvc', 'trustedinstaller', 'uhssvc', 'upfc', 'usosvc', 'vss', 'waasmedicsvc', 'wbiosrvc', 'wmiapsrv', 'wuauserv']);
const PER_USER = /_[0-9a-fA-F]{4,}$/;
const MAC_PANE = 'x-apple.systempreferences:com.apple.preference.security?';

const found = (severity, what, why, fix) => ({ severity, what, why, fix });
const important = (...a) => found('important', ...a);
const worth = (...a) => found('worth', ...a);
const note = (text) => ({ severity: 'changed', text });

function service(b, c) {
  const n = String(b.serviceName || '').toLowerCase();
  const core = CORE.has(n);
  if (PER_USER.test(n)) return null;
  if (!core && (ON_DEMAND.has(n) || b.trigger || c?.trigger)) return null;
  const rank = core ? important : worth;
  const name = b.name;
  // Apart from the three remote-access ones, only services that ran by themselves matter.
  if (!core && !(b.startType === 'auto' && b.state === 'running')) return null;
  if (!c) {
    if (isUpdater(b)) return null;
    return rank(`The service "${name}" is gone.`, 'Whatever relied on it will no longer work.', 'Reinstall the program it belongs to.');
  }
  const wasRunning = b.state === 'running';
  const disabled = c.startType === 'disabled' && b.startType !== 'disabled';
  const stopped = wasRunning && c.state !== 'running';
  const manual = b.startType === 'auto' && c.startType === 'manual';
  if (isUpdater(b)) return disabled ? note(`Updater service "${name}" is now turned off.`) : null;
  if (disabled) return rank(`The service "${name}" was turned off.`, why(n), 'Set it back to how it was and start it.');
  if (stopped) return rank(`The service "${name}" is not running any more.`, why(n), 'Start it again.');
  if (manual) return worth(`The service "${name}" no longer starts by itself.`, why(n), 'Set it to start automatically.');
  return null;
}
const why = (n) => n === 'sshd' ? 'You cannot connect to this PC over SSH without it.'
  : n === 'termservice' ? 'Remote Desktop cannot accept connections without it.'
  : n === 'tailscale' ? 'Your other devices cannot reach this PC over Tailscale without it.'
  : 'It was running before the update, so something may depend on it.';

const RULES = {
  service,
  task(b, c) {
    const up = isUpdater(b);
    if (!c) return up || b.state !== 'enabled' ? null : worth(`The scheduled task "${b.name}" is gone.`, 'The job it did will no longer run.', 'Set it up again in the program it belongs to.');
    if (b.state !== 'enabled' || c.state !== 'disabled') return null;
    return up ? note(`Updater task "${b.name}" is now turned off.`) : worth(`The scheduled task "${b.name}" was turned off.`, 'The job it did will no longer run.', 'Turn the task back on.');
  },
  startup(b, c) {
    if (b.state !== 'enabled' || isUpdater(b)) return null;
    if (!c) return worth(`"${b.name}" no longer starts when you sign in.`, 'Its startup entry was removed.', 'Open the program and turn "start with Windows" on again.');
    return c.state === 'disabled' ? worth(`"${b.name}" was turned off as a startup app.`, 'It will not open when you sign in.', 'Settings > Apps > Startup, then turn it on.') : null;
  },
  rdp(b, c) {
    return b.state === 'on' && c?.state === 'off' ? important('Remote Desktop was turned off.', 'You cannot connect to this PC from elsewhere.', 'Turn Remote Desktop back on.') : null;
  },
  firewall(b, c, p) {
    if (p === 'darwin') return b.state === 'on' && c?.state === 'off' ? worth('The Mac firewall is now off.', 'Incoming connections are no longer filtered.', 'System Settings > Network > Firewall, then turn it on.') : null;
    const rank = { off: 0, partial: 1, on: 2 };
    return c && rank[c.state] < rank[b.state] ? important('Remote Desktop is now blocked (or partly blocked) by the firewall.', 'Connections from other devices are refused.', 'Turn the Remote Desktop firewall rules back on.') : null;
  },
  port(b, c, p) {
    if (b.state !== 'listening' || c?.state !== 'closed') return null;
    if (b.id === 'port:22') return important('Nothing is answering SSH (port 22) any more.', 'You cannot connect to this computer over SSH.', p === 'darwin'
      ? 'System Settings > General > Sharing > turn on Remote Login, or run: sudo systemsetup -setremotelogin on' : 'Check that the OpenSSH SSH Server service is installed and running.');
    if (b.id === 'port:5900') return important('Screen Sharing stopped answering (port 5900).', 'You cannot see this Mac from another device.', 'System Settings > General > Sharing > turn Screen Sharing on.');
    return important('Nothing is answering Remote Desktop (port 3389) any more.', 'You cannot connect to this PC.', 'Restart the PC. If it stays closed, turn Remote Desktop off and on in Settings.');
  },
  rdpwrap(b, c) {
    if (b.state !== 'ok' || c?.state !== 'missing') return null;
    return important(`RDP Wrapper has no section for this Windows version [${c.detail}].`,
      'This is the well-known cause of Remote Desktop dying after a Windows update: the update replaced termsrv.dll.',
      'Look for that version number at https://github.com/stascorp/rdpwrap/issues. AfterUpdate will not download or edit rdpwrap.ini. Do not paste "iex (irm ...)" fixes from strangers: they run any code they like on your PC.');
  },
  device() { return null; }, // new problems are found below
  power(b, c) {
    if (!c) return null;
    const m = /^power:(lid|sleep)-(ac|dc)$/.exec(b.id);
    if (!m) return b.state !== c.state ? note(`Power plan: ${b.state} -> ${c.state}`) : null;
    if (b.state === c.state) return null;
    const text = `${c.name}: was "${powerWords(m[1], b.state)}", now "${powerWords(m[1], c.state)}".`;
    const fix = 'Put the old power setting back.';
    if (m[1] === 'lid') return b.state === '0' ? important(text, 'Closing the lid now stops your work and remote access.', fix) : note(text);
    const before = Number(b.state) || Infinity, after = Number(c.state) || Infinity;
    if (after >= before) return note(text);
    return (b.state === '0' ? important : worth)(text, 'The computer can fall asleep and drop connections and long jobs.', fix);
  },
  net(b, c) {
    if (!c || b.state === c.state) return null;
    if (b.id === 'net:proxy' && b.state === 'none') return worth(`A proxy is now set (${c.state}).`, 'Internet traffic may go a different way or fail.', 'Check your network proxy settings.');
    return note(`${b.name}: ${b.state || 'none'} -> ${c.state || 'none'}`);
  },
  tool(b, c) {
    return b.state === 'present' && c?.state === 'missing' ? worth(`The "${b.name}" command can no longer be found.`, 'Scripts and developer apps that use it will fail.', `Reinstall ${b.name}, or check your PATH.`) : null;
  },
  xcode(b, c) {
    return b.state === 'ok' && c && c.state !== 'ok' ? important('Apple developer tools stopped working.', 'git, compilers and many installers will fail.', 'Run: xcode-select --install') : null;
  },
  brew(b, c) {
    return b.state === 'ok' && c && c.state !== 'ok' ? worth('Homebrew stopped working.', 'Programs you installed with it may fail.', 'Run "brew doctor" and follow what it says.') : null;
  },
  agent(b, c) {
    if (b.state !== 'loaded') return null;
    if (!c) return worth(`Your background item "${b.name}" is gone.`, 'What it did will no longer happen.', 'Reinstall the program it belongs to.');
    return c.state === 'loaded' ? null : worth(`Your background item "${b.name}" is ${c.state === 'disabled' ? 'turned off' : 'not running'}.`, 'What it did will no longer happen.', 'Load it again.');
  },
  daemon(b, c) {
    return !c ? worth(`The system background item "${b.name}" is gone.`, 'A program that installed it may have stopped working.', 'Reinstall the program it belongs to.') : null;
  },
  sudoers(b, c) {
    return !c ? worth(`The sudo rule file "${b.name}" is gone.`, 'A tool that ran without a password may ask for one or fail.', 'Reinstall the tool that created it.') : null;
  },
  touchid(b, c) {
    return b.state === 'on' && c?.state === 'off' ? worth('Touch ID for sudo was switched off.', 'macOS updates overwrite that setting, so sudo asks for your password again.',
      `Run: sudo sh -c 'echo "auth       sufficient     pam_tid.so" >> /etc/pam.d/sudo_local'`) : null;
  },
  pmset(b, c) {
    if (!c || b.state === c.state) return null;
    const flag = b.source === 'Battery Power' ? '-b' : '-c';
    const text = `${b.name}: ${b.state} -> ${c.state}`;
    const fix = `Run: sudo pmset ${flag} ${b.key} ${Number(b.state) || 0}`;
    if (b.key === 'sleep') {
      const before = Number(b.state) || Infinity, after = Number(c.state) || Infinity;
      return after < before ? (b.state === '0' ? important : worth)(text, 'The Mac can fall asleep and drop connections and long jobs.', fix) : note(text);
    }
    if (['womp', 'tcpkeepalive', 'autorestart'].includes(b.key) && b.state === '1') return worth(text, 'Waking it or reaching it from elsewhere may stop working.', fix);
    return note(text);
  },
  shell(b, c) {
    return c && b.state !== c.state ? worth(`Your default shell changed from ${b.state} to ${c.state}.`, 'New terminal windows may miss your settings.', `Run: chsh -s '${String(b.state).replace(/[^A-Za-z0-9/._-]/g, '')}'`) : null;
  },
  filevault(b, c) {
    return b.state === 'on' && c?.state === 'off' ? important('FileVault disk encryption is off.', 'Anyone with the Mac could read your files.', 'System Settings > Privacy & Security > FileVault.') : null;
  },
};

export function compare(base, cur, ctx = {}) {
  const now = index(cur);
  const platform = cur.platform;
  const lostRights = base.meta.elevated && !cur.meta.elevated;
  const findings = [], changed = [], unknown = [];

  const add = (b, c, r) => {
    if (r.severity === 'changed') { changed.push({ id: b.id, text: r.text }); return; }
    const action = fixFor(platform, b, c, ctx);
    findings.push({ id: b.id, group: b.group, name: b.name, ...r, auto: Boolean(action), admin: Boolean(action?.admin) });
  };

  for (const b of base.items) {
    if (b.state === 'unknown') continue;
    const c = now.get(b.id);
    const blind = c ? c.state === 'unknown' : cur.sections[b.group] !== 'ok' || (b.group === 'task' && lostRights);
    if (blind) {
      const reason = c?.reason || (cur.sections[b.group] !== 'ok' ? cur.sections[b.group] : 'Needs administrator rights to see it.') || 'This check did not run.';
      unknown.push({ id: b.id, group: b.group, name: b.name, reason: String(reason) });
      continue;
    }
    const r = RULES[b.group]?.(b, c, platform);
    if (r) add(b, c, r);
  }

  // A device problem that was not there before. Healthy devices are not listed.
  if (base.sections.device === 'ok') {
    const had = index(base);
    for (const c of cur.items) {
      if (c.group !== 'device' || c.state !== 'problem' || had.has(c.id)) continue;
      add(c, c, important(`The device "${c.name}" has a problem (${c.detail}).`, 'It is not working properly, often because of its driver.', 'Open Device Manager, find it, and update or roll back its driver.'));
    }
  }

  // One cause, one line: drop port findings already explained by another finding.
  const ids = new Set(findings.map((f) => f.id.toLowerCase()));
  const explained = {
    'port:3389': ['rdp:enabled', 'service:termservice', 'rdpwrap:section'],
    'port:22': platform === 'win32' ? ['service:sshd'] : [],
  };
  const kept = findings.filter((f) => !(explained[f.id] || []).some((x) => ids.has(x)));
  kept.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'important' ? -1 : 1));

  const reminders = [];
  const major = (s) => String(s.meta.version || '').split('.')[0];
  if (platform === 'darwin' && major(base) && major(cur) && major(base) !== major(cur)) {
    reminders.push('This was a major macOS update. macOS does not let apps read privacy permissions, so please look yourself:',
      `  open "${MAC_PANE}Privacy_ScreenCapture"`, `  open "${MAC_PANE}Privacy_Accessibility"`);
  }
  return { findings: kept, changed: [...updateReasons(metaOf(base), metaOf(cur)).map((text) => ({ id: 'update', text })), ...changed], unknown, reminders };
}

export const linked = { 'service:termservice': ['port:3389'], 'rdp:enabled': ['port:3389'], 'rdpwrap:section': ['port:3389'], 'service:sshd': ['port:22'] };

// Things that are already not right, shown once at install.
export function alreadyBroken(snap) {
  const m = index(snap);
  const get = (id) => m.get(id) || snap.items.find((i) => i.id.toLowerCase() === id);
  const out = [];
  if (get('rdp:enabled')?.state === 'on') {
    if (get('service:termservice')?.state === 'stopped') out.push('Remote Desktop is on, but its service is not running.');
    else if (get('port:3389')?.state === 'closed') out.push('Remote Desktop is on, but nothing is answering on port 3389.');
    if (['off', 'partial'].includes(get('firewall:rdp')?.state)) out.push('Remote Desktop is on, but the firewall blocks it (at least partly).');
  }
  if (get('rdpwrap:section')?.state === 'missing') out.push(`RDP Wrapper has no section for this Windows version [${get('rdpwrap:section').detail}].`);
  for (const id of ['service:sshd', 'service:tailscale']) {
    const s = get(id);
    if (s && s.startType === 'auto' && s.state !== 'running') out.push(`"${s.name}" should start by itself but is not running.`);
  }
  for (const i of snap.items) {
    if (i.group === 'device' && i.state === 'problem') out.push(`The device "${i.name}" has a problem (${i.detail}).`);
    if (i.group === 'xcode' && i.state === 'broken') out.push('Apple developer tools are not working.');
    if (i.group === 'brew' && i.state === 'broken') out.push('Homebrew is not working.');
  }
  return out;
}
