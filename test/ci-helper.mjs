// Used only by the end-to-end check (.github/workflows/check.yml).
//   node test/ci-helper.mjs pretend-update       changes the saved build number
//   node test/ci-helper.mjs open <id> ...        fails unless every id is open
//   node test/ci-helper.mjs closed <id> ...      fails if any id is still open
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [what, ...ids] = process.argv.slice(2);
const file = (n) => path.join(os.homedir(), '.afterupdate', n);
const read = (n) => JSON.parse(fs.readFileSync(file(n), 'utf8'));
if (what === 'pretend-update') {
  const base = read('baseline.json');
  base.meta.build = 'before-the-pretend-update';
  fs.writeFileSync(file('baseline.json'), JSON.stringify(base));
} else {
  const { open } = read('report.json');
  const wrong = ids.filter((id) => open.includes(id) !== (what === 'open'));
  if (wrong.length) {
    console.error(`Expected ${what}: ${wrong.join(', ')}. Open now: ${open.join(', ')}`);
    process.exit(1);
  }
}
