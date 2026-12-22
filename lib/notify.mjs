// One desktop notification, plus a phone alert if Pulse is set up.
import path from 'node:path';
import { readJson, psQuote } from './common.mjs';

// PowerShell also treats curly quotes as quotes, so flatten them first.
const plain = (s) => String(s).replace(/[\u2018\u2019\u201a\u201b]/g, "'").replace(/[\u0000-\u001f]/g, ' ').slice(0, 220);

export function toastScript(title, message) {
  const t = psQuote(plain(title)), m = psQuote(plain(message));
  return `$ErrorActionPreference='Stop'
try {
  [void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime]
  $x=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
  $n=$x.GetElementsByTagName('text')
  [void]$n.Item(0).AppendChild($x.CreateTextNode(${t}))
  [void]$n.Item(1).AppendChild($x.CreateTextNode(${m}))
  $app='{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($x))
} catch {
  Add-Type -AssemblyName System.Windows.Forms,System.Drawing
  $i=New-Object System.Windows.Forms.NotifyIcon
  $i.Icon=[System.Drawing.SystemIcons]::Information; $i.Visible=$true
  $i.ShowBalloonTip(10000, ${t}, ${m}, 'Info'); Start-Sleep 8; $i.Dispose()
}`;
}

export function desktop(platform, title, message, { run, powershell }) {
  if (platform === 'win32') return powershell(toastScript(title, message));
  // Text goes in as arguments, never inside the script.
  return run('/usr/bin/osascript', ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title (item 2 of argv)', '-e', 'end run', '--', plain(message), plain(title)]);
}

export async function phone(home, title, message, fetchFn = globalThis.fetch) {
  let cfg;
  try { cfg = readJson(path.join(home, '.pulse', 'config.json')); } catch { return 'Pulse settings could not be read, so no phone alert was sent.'; }
  if (!cfg) return null;
  if (typeof cfg.server !== 'string' || !/^https?:\/\//i.test(cfg.server) || typeof cfg.topic !== 'string' || !cfg.topic) return 'Pulse settings are incomplete, so no phone alert was sent.';
  try {
    const headers = { Title: title.replace(/[^\x20-\x7e]/g, '?') };
    if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
    const res = await fetchFn(`${cfg.server.replace(/\/+$/, '')}/${encodeURIComponent(cfg.topic)}`, { method: 'POST', headers, body: message, signal: AbortSignal.timeout(10000) });
    return res.ok ? null : `The phone alert was refused (${res.status}).`;
  } catch {
    return 'The phone alert could not be sent.';
  }
}
