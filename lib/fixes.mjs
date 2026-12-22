// What AfterUpdate can put back. Snapshots are treated as data: every name is
// checked and quoted before it goes near PowerShell.
import path from 'node:path';
import { psQuote } from './common.mjs';

const RDP_GROUP = '@FirewallAPI.dll,-28752';
// Control characters, the curly quotes PowerShell treats as quotes, and wildcards.
const UNSAFE = /[\u0000-\u001f\u007f\u2018\u2019\u201a\u201b*?\[\]]/;
export const safeName = (s) => typeof s === 'string' && s.length > 0 && s.length < 300 && !UNSAFE.test(s);
const GUID = /^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/;
const number = (s) => /^\d{1,10}$/.test(s) && Number(s) <= 0xffffffff;

const wrap = (lines) => `$ErrorActionPreference='Stop'
try {
${lines.join('\n')}
} catch { Write-Output $_.Exception.Message; exit 1 }`;

function windowsFix(base, cur) {
  if (!base || !cur) return null;
  switch (base.group) {
    case 'service': {
      const name = cur.serviceName;
      if (!safeName(name)) return null;
      const q = psQuote(name);
      const lines = [], say = [];
      if (base.startType !== cur.startType && ['auto', 'manual'].includes(base.startType)) {
        if (base.startType === 'auto' && base.delayed) lines.push(`& sc.exe config ${q} start= delayed-auto | Out-Null; if ($LASTEXITCODE -ne 0) { throw 'sc.exe could not change the start type.' }`);
        else lines.push(`Set-Service -Name ${q} -StartupType ${base.startType === 'auto' ? 'Automatic' : 'Manual'}`);
        say.push(`set it to start ${base.startType === 'auto' ? 'automatically' : 'on demand'}`);
      }
      if (base.state === 'running' && cur.state !== 'running') {
        if (cur.startType === 'disabled' && !lines.length) return null;
        lines.push(`Start-Service -Name ${q}`);
        say.push('start it');
      }
      return lines.length ? { describe: `${cur.name}: ${say.join(' and ')}`, script: wrap(lines), admin: true, order: 3 } : null;
    }
    case 'task': {
      if (base.state !== 'enabled' || cur.state !== 'disabled') return null;
      if (!safeName(cur.taskName) || !safeName(cur.taskPath)) return null;
      return { describe: `Turn the scheduled task "${cur.taskName}" back on`, script: wrap([`Enable-ScheduledTask -TaskPath ${psQuote(cur.taskPath)} -TaskName ${psQuote(cur.taskName)} | Out-Null`]), admin: true, order: 4 };
    }
    case 'rdp':
      if (base.state !== 'on') return null;
      return { describe: 'Turn Remote Desktop back on', admin: true, order: 1, script: wrap([`Set-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Terminal Server' -Name fDenyTSConnections -Value 0`]) };
    case 'firewall':
      if (base.state !== 'on') return null;
      return { describe: 'Turn the Remote Desktop firewall rules back on', admin: true, order: 2, script: wrap([`Enable-NetFirewallRule -Group ${psQuote(RDP_GROUP)}`]) };
    case 'power': {
      const m = /^power:(lid|sleep)-(ac|dc)$/.exec(base.id);
      if (!m || !number(base.state) || !GUID.test(cur.scheme || '')) return null;
      const [sub, setting] = m[1] === 'lid' ? ['SUB_BUTTONS', 'LIDACTION'] : ['SUB_SLEEP', 'STANDBYIDLE'];
      return {
        describe: `Put "${cur.name}" back to ${powerWords(m[1], base.state)}`, admin: false, order: 5,
        script: wrap([
          `& powercfg.exe /set${m[2]}valueindex ${cur.scheme} ${sub} ${setting} ${Number(base.state)}; if ($LASTEXITCODE -ne 0) { throw 'powercfg could not change the setting.' }`,
          `& powercfg.exe /setactive ${cur.scheme}; if ($LASTEXITCODE -ne 0) { throw 'powercfg could not apply the setting.' }`,
        ]),
      };
    }
    default: return null;
  }
}

export function powerWords(kind, value) {
  if (kind === 'lid') return ({ 0: 'do nothing', 1: 'sleep', 2: 'hibernate', 3: 'shut down' })[value] || `setting ${value}`;
  return value === '0' ? 'never sleep' : `sleep after ${Math.round(Number(value) / 60)} minutes`;
}

// Only the signed-in user's own LaunchAgents, without sudo.
function macFix(base, cur, { home, uid }) {
  if (base?.group !== 'agent' || base.state !== 'loaded' || !cur || cur.state === 'loaded') return null;
  const dir = path.posix.join(home, 'Library', 'LaunchAgents');
  const plist = cur.plist;
  if (typeof plist !== 'string' || path.posix.dirname(plist) !== dir || !plist.endsWith('.plist')) return null;
  if (!safeName(cur.label) || cur.label.includes('/')) return null;
  const domain = `gui/${uid}`;
  const commands = [];
  if (cur.state === 'disabled') commands.push(['/bin/launchctl', ['enable', `${domain}/${cur.label}`]]);
  commands.push(['/bin/launchctl', ['bootstrap', domain, plist]]);
  return { describe: `Load your background item "${cur.name}" again`, commands, admin: false, order: 1 };
}

export function fixFor(platform, base, cur, ctx) {
  return platform === 'win32' ? windowsFix(base, cur) : platform === 'darwin' ? macFix(base, cur, ctx) : null;
}
