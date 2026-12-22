#!/usr/bin/env node
// AfterUpdate: what did that update break?
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { nodePath, IS_MAC, IS_WIN, POWERSHELL, run, powershell, autostartOn, autostartOff, autostartIsOn, removeFromPath, removeHomeDir } from './lib/common.mjs';
import { main } from './lib/app.mjs';
import { collectMac } from './lib/mac.mjs';
import { desktop, phone } from './lib/notify.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, 'cli.mjs');
const home = os.homedir();
const argv = process.argv.slice(2);
// The administrator window may belong to another account, so it is told where to look.
const at = argv.indexOf('--data');
const dataDir = at >= 0 && argv.includes('--elevated-run') ? argv.splice(at, 2)[1] : path.join(home, '.afterupdate');
const uid = process.getuid ? process.getuid() : 0;
// Doubles every character PowerShell reads as a single quote.
const quote = (s) => `'${String(s).replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`;

function collect() {
  if (IS_WIN) {
    const r = run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(here, 'lib', 'collect-windows.ps1')], { timeout: 240000 });
    try { return JSON.parse(r.out.replace(/^\uFEFF/, '')); } catch {
      throw new Error(`Windows PowerShell could not read this PC: ${(r.err || r.out || 'no answer').split('\n')[0]}`);
    }
  }
  let shell = '';
  try { shell = os.userInfo().shell || ''; } catch { /* unknown */ }
  return collectMac({
    home, uid, shell, env: process.env,
    run: (cmd, args, opts) => run(cmd, args, { timeout: 30000, ...opts }),
    readFile: (f) => fs.readFileSync(f, 'utf8'),
    readDir: (d) => fs.readdirSync(d),
    exists: (f) => fs.existsSync(f),
  });
}

const io = {
  platform: process.platform,
  dataDir,
  ctx: { home, uid },
  collect,
  exists: (f) => fs.existsSync(f),
  out: (s) => console.log(s),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  async confirm(question) {
    if (!process.stdin.isTTY) return false;
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise((r) => { rl.on('close', () => r('')); rl.question(`${question} [y/N] `, r); });
    rl.close();
    return /^\s*y(es)?\s*$/i.test(answer);
  },
  apply(action) {
    if (action.script) return powershell(action.script, { timeout: 120000 });
    let last = { ok: true };
    for (const [cmd, args] of action.commands) last = run(cmd, args);
    return last;
  },
  elevate(dir) {
    const line = `"${cli}" fix --elevated-run --data "${dir}"`;
    return powershell(`$ErrorActionPreference='Stop'
try { $p = Start-Process -Verb RunAs -Wait -PassThru -WindowStyle Hidden -FilePath ${quote(nodePath())} -ArgumentList ${quote(line)}; exit $p.ExitCode } catch { exit 1 }`, { timeout: 600000 });
  },
  notify: (title, message) => desktop(process.platform, title, message, { run, powershell }),
  phone: (title, message) => phone(home, title, message),
  autostartOn: () => autostartOn('afterupdate', [cli, 'auto'], { dailyHour: IS_MAC ? 12 : null, logFile: path.join(dataDir, 'afterupdate.log'), startNow: false }),
  autostartIsOn: () => autostartIsOn('afterupdate'),
  uninstall() {
    for (const step of [() => autostartOff('afterupdate'), () => removeFromPath('afterupdate'), () => removeHomeDir('afterupdate')]) {
      try { step(); } catch (e) { console.log(`One step did not finish: ${e.message}`); process.exitCode = 1; }
    }
  },
};

main(argv, io).then(
  (code) => { process.exitCode = process.exitCode || code; },
  (e) => {
    console.error(process.env.DEBUG ? e.stack : e.message);
    process.exitCode = 1;
  },
);
