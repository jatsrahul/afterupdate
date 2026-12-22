// Files under ~/.afterupdate.
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './common.mjs';

export function store(dir) {
  const file = (n) => path.join(dir, n);
  const snaps = file('snapshots');
  const list = () => {
    try { return fs.readdirSync(snaps).filter((f) => f.endsWith('.json')).sort(); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  };
  return {
    dir, file,
    baseline: () => readJson(file('baseline.json')),
    saveBaseline: (s) => writeJson(file('baseline.json'), s),
    report: () => readJson(file('report.json')),
    saveReport: (r) => writeJson(file('report.json'), r),
    config: () => ({ waitSeconds: 75, confirmSeconds: 120, ...(readJson(file('config.json')) || {}) }),
    saveSnapshot(s) {
      writeJson(path.join(snaps, `${s.takenAt.replace(/[:.]/g, '-')}.json`), s);
      for (const f of list().slice(0, -20)) fs.rmSync(path.join(snaps, f), { force: true });
    },
    history() {
      return list().map((f) => {
        try { const s = readJson(path.join(snaps, f)); return { takenAt: s.takenAt, build: s.meta.build }; } catch { return { takenAt: f, build: 'unreadable' }; }
      });
    },
    log(line) {
      try {
        fs.mkdirSync(dir, { recursive: true });
        const f = file('afterupdate.log');
        if (fs.existsSync(f) && fs.statSync(f).size > 200000) fs.renameSync(f, `${f}.old`);
        fs.appendFileSync(f, `${new Date().toISOString()} ${line}\n`);
      } catch { /* logging never stops the work */ }
    },
    // Only one AfterUpdate at a time may change the files.
    async lock(body) {
      fs.mkdirSync(dir, { recursive: true });
      const f = file('lock');
      for (let i = 0; ; i++) {
        try { fs.writeFileSync(f, String(process.pid), { flag: 'wx' }); break; } catch (e) {
          if (e.code !== 'EEXIST') throw e;
          let stale = false;
          try {
            const pid = Number(fs.readFileSync(f, 'utf8'));
            stale = Date.now() - fs.statSync(f).mtimeMs > 15 * 60000;
            if (pid) { try { process.kill(pid, 0); } catch (k) { if (k.code === 'ESRCH') stale = true; } }
          } catch { /* it just went away */ }
          if (stale) fs.rmSync(f, { force: true });
          else if (i >= 60) throw new Error('AfterUpdate is already busy. Try again in a minute.');
          else await new Promise((r) => setTimeout(r, 500));
        }
      }
      try { return await body(); } finally { fs.rmSync(f, { force: true }); }
    },
  };
}
