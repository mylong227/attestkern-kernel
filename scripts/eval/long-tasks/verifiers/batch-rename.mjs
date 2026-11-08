import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
execFileSync(process.execPath, ['src/index.js'], { stdio: 'pipe' });
const manifest = JSON.parse(readFileSync('out/manifest.json', 'utf8'));
if (manifest.length !== 4) throw new Error("清单应 4 条，收到 " + manifest.length);
const expected = { "Meeting Notes.txt": "meeting-notes.txt", "TODO List.txt": "todo-list.txt", "Annual Report.txt": "annual-report.txt", "quick idea.txt": "quick-idea.txt" };
for (const item of manifest) {
  if (expected[item.from] !== item.to) throw new Error("改名不符：" + item.from + " -> " + item.to);
  if (!existsSync("out/renamed/" + item.to)) throw new Error("缺改名副本：" + item.to);
}
console.log('batch-rename ok');
