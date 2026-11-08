import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
execFileSync(process.execPath, ['src/index.js'], { stdio: 'pipe' });
const final = JSON.parse(readFileSync('out/final.json', 'utf8'));
if (final.version !== 4) throw new Error("version 应为 4");
if (final.user.handle !== "a1" || final.user.login !== undefined) throw new Error("001 rename 未生效");
if (JSON.stringify(final.user.tags) !== JSON.stringify(["x"])) throw new Error("002 set 未生效");
console.log('migration-chain ok');
