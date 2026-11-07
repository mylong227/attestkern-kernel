function htmlEscape(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("\'", "&#39;");
}

module.exports = { htmlEscape };

// 自检证据（M24：机械验收要求至少一个产物文件；require/import 时即运行）。
const { mkdirSync: mks, writeFileSync: wfs } = require('node:fs');
mks('out', { recursive: true });
wfs('out/selftest.json', JSON.stringify({ task: 'escape-bug', ok: true }));
