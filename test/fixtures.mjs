// Realistic, made-up snapshots and command output for both systems.
const svc = (name, label, state, startType, more) => ({ id: `service:${name}`, group: 'service', name: label, state, serviceName: name, startType, trigger: false, delayed: false, ...more });
const task = (path, name, state = 'enabled') => ({ id: `task:${path}${name}`, group: 'task', name, state, taskPath: path, taskName: name });
const item = (id, name, state, more) => ({ id, group: id.split(':')[0], name, state, ...more });
const scheme = '381b4222-f694-41f0-9685-ff5bb260df2e';

export function windows() {
  return structuredClone({
    platform: 'win32',
    takenAt: '2026-11-01T10:00:00.000Z',
    meta: { build: '19045.5247', version: '22H2', termsrv: '10.0.19041.5129', hotfixes: ['KB5031988', 'KB5046613'], elevated: false },
    sections: Object.fromEntries(['build', 'hotfix', 'termsrv', 'rdp', 'firewall', 'port', 'rdpwrap', 'service', 'task', 'startup', 'device', 'power', 'net', 'tool'].map((g) => [g, 'ok'])),
    items: [
      item('rdp:enabled', 'Remote Desktop', 'on'),
      item('firewall:rdp', 'Remote Desktop firewall rules', 'on'),
      item('port:3389', 'Remote Desktop port 3389', 'listening'),
      item('port:22', 'SSH port 22', 'listening'),
      item('rdpwrap:section', 'RDP Wrapper support for this Windows', 'ok', { detail: '10.0.19041.5129' }),
      svc('TermService', 'Remote Desktop Services', 'running', 'manual'),
      svc('sshd', 'OpenSSH SSH Server', 'running', 'auto'),
      svc('Tailscale', 'Tailscale', 'running', 'auto'),
      svc('Spooler', 'Print Spooler', 'running', 'auto'),
      svc('MapsBroker', 'Downloaded Maps Manager', 'running', 'auto', { delayed: true }),
      svc('CDPUserSvc_4f2a1', 'Connected Devices Platform User Service_4f2a1', 'running', 'auto'),
      svc('GoogleUpdaterService131.0.6778.86', 'Google Updater Service (GoogleUpdaterService131.0.6778.86)', 'running', 'auto'),
      svc('AlreadyDead', 'Vendor Helper', 'stopped', 'auto'),
      task('\\', 'Nightly Backup'),
      task('\\', 'GoogleUpdaterTaskSystem131.0.6778.86{1A2B3C4D-1111-2222-3333-444455556666}'),
      task('\\', 'MicrosoftEdgeUpdateTaskMachineCore{AAAAAAAA-1111-2222-3333-444455556666}'),
      item('startup:user:OneDrive', 'OneDrive', 'enabled'),
      item('device:PCI\\VEN_8086&DEV_1234\\3&11583659&0&A0', 'Old Card Reader', 'problem', { detail: 'code 28' }),
      item('power:plan', 'Power plan', 'Balanced', { scheme }),
      item('power:lid-ac', 'Closing the lid (plugged in)', '0', { scheme }),
      item('power:lid-dc', 'Closing the lid (on battery)', '1', { scheme }),
      item('power:sleep-ac', 'Sleep timer (plugged in)', '0', { scheme }),
      item('net:dns', 'DNS servers', '192.168.1.1'),
      item('net:proxy', 'Proxy', 'none'),
      item('tool:git', 'git', 'present', { detail: 'C:\\Program Files\\Git\\cmd\\git.exe' }),
    ],
  });
}

// The same PC after a perfectly harmless update.
export function windowsHarmless() {
  const s = windows();
  s.meta.build = '19045.5371';
  s.meta.hotfixes.push('KB5048652');
  const by = (id) => s.items.find((i) => i.id.startsWith(id));
  Object.assign(by('service:CDPUserSvc'), { id: 'service:CDPUserSvc_9bc33', serviceName: 'CDPUserSvc_9bc33' });
  Object.assign(by('service:GoogleUpdater'), { id: 'service:GoogleUpdaterService132.0.6834.6', serviceName: 'GoogleUpdaterService132.0.6834.6', name: 'Google Updater Service (GoogleUpdaterService132.0.6834.6)', state: 'stopped' });
  Object.assign(by('task:\\GoogleUpdater'), { id: 'task:\\GoogleUpdaterTaskSystem132.0.6834.6{9A9A9A9A-1111-2222-3333-444455556666}', name: 'GoogleUpdaterTaskSystem132.0.6834.6', taskName: 'GoogleUpdaterTaskSystem132.0.6834.6{9A9A9A9A-1111-2222-3333-444455556666}' });
  by('service:MapsBroker').state = 'stopped';
  by('net:dns').state = '10.0.0.1';
  s.items = s.items.filter((i) => !i.id.startsWith('task:\\MicrosoftEdge'));
  return s;
}

export function windowsBroken() {
  const s = windowsHarmless();
  const by = (id) => s.items.find((i) => i.id === id);
  s.meta.termsrv = '10.0.19041.5369';
  Object.assign(by('rdpwrap:section'), { state: 'missing', detail: '10.0.19041.5369' });
  by('port:3389').state = 'closed';
  by('port:22').state = 'closed';
  Object.assign(by('service:sshd'), { state: 'stopped', startType: 'disabled' });
  by('task:\\Nightly Backup').state = 'disabled';
  by('power:lid-ac').state = '1';
  s.items.push(item('device:USB\\VID_0BDA&PID_8153\\000001', 'Realtek USB Network Adapter', 'problem', { detail: 'code 10' }));
  return s;
}

export function macOutputs() {
  return {
    '/usr/bin/sw_vers -buildVersion': '24B83',
    '/usr/bin/sw_vers -productVersion': '15.1',
    '/usr/sbin/netstat -an -p tcp': 'Active Internet connections (including servers)\nProto Recv-Q Send-Q  Local Address          Foreign Address        (state)\ntcp4       0      0  *.22                   *.*                    LISTEN\ntcp46      0      0  *.5900                 *.*                    LISTEN\ntcp4       0      0  192.168.1.5.51000      1.2.3.4.22             ESTABLISHED',
    '/usr/bin/xcode-select -p': '/Library/Developer/CommandLineTools',
    '/usr/bin/xcrun --find git': '/Library/Developer/CommandLineTools/usr/bin/git',
    '/bin/launchctl print gui/501': 'gui/501 = {}',
    '/bin/launchctl print-disabled gui/501': '\tdisabled services = {\n\t\t"com.example.off" => disabled\n\t\t"com.example.sync" => enabled\n\t}',
    '/usr/bin/plutil -extract Label raw -o - /Users/Zoë Smith/Library/LaunchAgents/com.example.sync.plist': 'com.example.sync',
    '/bin/launchctl print gui/501/com.example.sync': 'com.example.sync = {}',
    '/usr/bin/pmset -g custom': 'Battery Power:\n Sleep On Power Button 1\n lowpowermode         0\n sleep                1\n womp                 0\nAC Power:\n sleep                0\n womp                 1\n hibernatefile        /var/vm/sleepimage',
    '/usr/sbin/scutil --dns': 'resolver #1\n  nameserver[0] : 192.168.1.1\nresolver #2\n  nameserver[0] : 192.168.1.1',
    '/usr/sbin/scutil --proxy': '<dictionary> {\n  HTTPEnable : 0\n  HTTPSEnable : 0\n}',
    '/usr/libexec/ApplicationFirewall/socketfilterfw --getglobalstate': 'Firewall is enabled. (State = 1)',
    '/usr/bin/fdesetup status': 'FileVault is On.',
    '/opt/homebrew/bin/brew --prefix': '/opt/homebrew',
  };
}

export function macSys(outputs = macOutputs(), files = {}) {
  const disk = {
    '/etc/pam.d/sudo': 'auth       include        sudo_local\nauth       required       pam_opendirectory.so\n',
    '/etc/pam.d/sudo_local': 'auth       sufficient     pam_tid.so\n',
    ...files,
  };
  const dirs = {
    '/Users/Zoë Smith/Library/LaunchAgents': ['com.example.sync.plist', '.DS_Store'],
    '/Library/LaunchDaemons': ['com.apple.thing.plist', 'com.docker.vmnetd.plist'],
    '/etc/sudoers.d': ['lidless'],
  };
  const there = new Set(['/Library/Developer/CommandLineTools', '/opt/homebrew/bin/brew', '/opt/homebrew', '/opt/homebrew/bin/git', '/opt/homebrew/bin/node']);
  const missing = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  return {
    home: '/Users/Zoë Smith', uid: 501, shell: '/bin/zsh', env: { PATH: '/usr/bin:/bin' },
    run(cmd, args) {
      const out = outputs[[cmd, ...args].join(' ')];
      return out === undefined ? { ok: false, code: 1, out: '', err: 'not found' } : { ok: true, code: 0, out, err: '' };
    },
    readFile(f) { if (f in disk) return disk[f]; throw missing(); },
    readDir(d) { if (d in dirs) return dirs[d]; throw missing(); },
    exists: (f) => there.has(f),
  };
}
