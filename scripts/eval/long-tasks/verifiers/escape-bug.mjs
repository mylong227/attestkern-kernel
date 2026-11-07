import { createRequire } from 'node:module';
const require2 = createRequire(process.cwd() + "/");
const { htmlEscape } = require2("./src/index.js");
const input = String.fromCharCode(38, 60, 62, 34, 39); // & < > " '
const out = htmlEscape(input);
if (out !== "&amp;&lt;&gt;&quot;&#39;") throw new Error("五字符转义不符：" + out);
if (htmlEscape("a&b") !== "a&amp;b") throw new Error("单一 & 转义不符");
console.log('escape-bug ok');
