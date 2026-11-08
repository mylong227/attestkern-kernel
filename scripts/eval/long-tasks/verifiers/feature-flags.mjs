import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
execFileSync(process.execPath, ['src/index.js'], { stdio: 'pipe' });
const out = JSON.parse(readFileSync('out/flags.json', 'utf8'));
if (out.a["free-shipping"] !== true || out.b["free-shipping"] !== true) throw new Error("boolean 不符");
if (out.a.vip !== true || out.b.vip !== false || out.c.vip !== true) throw new Error("whitelist 不符");
function djb2(text) { let h = 5381; for (const ch of text) h = ((h << 5) + h + ch.charCodeAt(0)) >>> 0; return h; }
const expectedBetaB = djb2('bbeta-ui') % 100 < 50;
if (out.b["beta-ui"] !== expectedBetaB) throw new Error("percent 语义与规格 djb2 不符");
const expectedBetaA = djb2('abeta-ui') % 100 < 50;
if (out.a["beta-ui"] !== expectedBetaA) throw new Error("percent 语义与规格 djb2 不符（a）");
console.log('feature-flags ok');
