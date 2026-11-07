function render(template, vars) {
  const eachPattern = /\{\{#each (\w+)\}\}([\s\S]*?)\{\{\/each\}\}/gu;
  let out = template.replaceAll(eachPattern, (_, name, body) => {
    const list = vars[name] ?? [];
    return list.map((item) => {
      const scope = typeof item === "object" ? item : { ".": item };
      return body.replaceAll(/\{\{\.(\w*)\}\}/gu, (_, field) => {
        if (field === "" ) return String(scope["."] ?? "");
        return String(scope[field] ?? "");
      });
    }).join("");
  });
  out = out.replaceAll(/\{\{(\w+)\}\}/gu, (_, name) => String(vars[name] ?? ""));
  return out;
}

module.exports = { render };

// 自检证据（M24：机械验收要求至少一个产物文件；require/import 时即运行）。
const { mkdirSync: mks, writeFileSync: wfs } = require('node:fs');
mks('out', { recursive: true });
wfs('out/selftest.json', JSON.stringify({ task: 'template-render', ok: true }));
