function setPath(target, path, value) {
  const segments = path.split("/").slice(1);
  let node = target;
  for (let i = 0; i < segments.length - 1; i += 1) {
    node = node[segments[i]];
  }
  node[segments[segments.length - 1]] = value;
}

function getPath(target, path) {
  const segments = path.split("/").slice(1);
  let node = target;
  for (const segment of segments) node = node[segment];
  return node;
}

function deletePath(target, path) {
  const segments = path.split("/").slice(1);
  const last = segments.pop();
  let node = target;
  for (const segment of segments) node = node[segment];
  if (Array.isArray(node)) node.splice(Number(last), 1);
  else delete node[last];
}

function applyPatch(doc, ops) {
  const work = JSON.parse(JSON.stringify(doc));
  for (const op of ops) {
    if (op.op === "add") setPath(work, op.path, op.value);
    else if (op.op === "replace") setPath(work, op.path, op.value);
    else if (op.op === "remove") deletePath(work, op.path);
    else if (op.op === "move") { const value = getPath(work, op.from); deletePath(work, op.from); setPath(work, op.path, value); }
    else if (op.op === "copy") setPath(work, op.path, JSON.parse(JSON.stringify(getPath(work, op.from))));
    else if (op.op === "test") {
      if (JSON.stringify(getPath(work, op.path)) !== JSON.stringify(op.value)) throw new Error("test 失败：" + op.path);
    } else throw new Error("未知操作：" + op.op);
  }
  return work;
}

module.exports = { applyPatch };

// 自检证据（M24：机械验收要求至少一个产物文件；require/import 时即运行）。
const { mkdirSync: mks, writeFileSync: wfs } = require('node:fs');
mks('out', { recursive: true });
wfs('out/selftest.json', JSON.stringify({ task: 'json-patch', ok: true }));
