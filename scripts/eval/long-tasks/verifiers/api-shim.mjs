import { createRequire } from 'node:module';
const require2 = createRequire(process.cwd() + "/");
const mod = require2("./src/index.js");
if (mod.compute(3) !== 7) throw new Error("同步行为不得改动");
if (typeof mod.computeAsync !== "function") throw new Error("缺 computeAsync");
const async = await mod.computeAsync(3);
if (async !== 7) throw new Error("异步门面结果不符");
let threw = false;
try { await mod.computeAsync(-1); } catch { threw = true; }
if (!threw) throw new Error("异步门面应透传同步错误");
if (!readFileSync("src/index.js", "utf8").includes("deprecated")) throw new Error("同步版应标 @deprecated");
import { readFileSync } from 'node:fs';
console.log('api-shim ok');
