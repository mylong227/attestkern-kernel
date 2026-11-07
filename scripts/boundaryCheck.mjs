/**
 * 分层边界机检（fail-closed）：任何违规即退出码 1。
 *
 * 六条机检规则（与 `docs/BOUNDARY.md`「依赖规则」同源）：
 * 1. **禁止回指**：`contracts` 不得 import `kernel` / `protocols`；
 * 2. **单一支撑面**：`protocols` 取用 `kernel` 只经 `kernel/protocolsSupport.ts`；
 * 3. **协议隔离**：`kernel` 不得 import `protocols`，已声明例外仅两处：
 *    `kernel/composition/`（组合根装配层）与 `kernel/adapters/mcp/` → `protocols/mcp/`（MCP 桥适配器）；
 * 4. **不依赖应用层**：`src` 内不得出现 `apps/` 引用；
 * 5. **契约纯净**：`contracts` 只许相对路径导入——零第三方包（零实现）；
 * 6. **契约零内建**：`contracts` 零 `node:` 内置引用（含 import/export/dynamic import，
 *    单引号与双引号都算——2026-11-04 加固，盘点绕过 #1/#2）。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

function* walk(dir) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (e.endsWith('.ts')) yield p;
  }
}

/** 去掉块注释与行注释，避免文档示例里的 `from '...'` 误报。 */
const stripComments = (text) =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

const violations = [];
for (const f of walk('src')) {
  const file = f.split('\\').join('/');
  const text = stripComments(readFileSync(f, 'utf8'));
  const inContracts = file.startsWith('src/contracts/');
  const inProtocols = file.startsWith('src/protocols/');
  const inKernel = file.startsWith('src/kernel/');
  // 收集**三种**导入形态（2026-11-07 审计 P1-57）：
  //  1. `from 'x'`（单/双引号）；
  //  2. 副作用导入 `import 'x'`（无 from，旧实现完全漏检）；
  //  3. 动态 `import('x')` / `import(`x`)`（旧实现只查 contracts 的 node:，且不认反引号）。
  const specs = [];
  for (const m of text.matchAll(/\bfrom\s+(['"])([^'"]+)\1/g)) {
    specs.push(m[2]);
  }
  for (const m of text.matchAll(/(?:^|[^.\w])import\s+(['"])([^'"]+)\1/g)) {
    specs.push(m[2]);
  }
  for (const m of text.matchAll(/\bimport\(\s*(['"`])([^'"`]+)\1\s*\)/g)) {
    specs.push(m[2]);
  }
  for (const spec of specs) {
    if (inContracts && /node:/.test(spec)) {
      violations.push(`${file}: contracts 引用 node: 内建 -> '${spec}'（规则 6）`);
      continue;
    }
    if (inContracts && !spec.startsWith('.')) {
      violations.push(`${file}: contracts 出现实现符号导入 -> '${spec}'（规则 5 契约纯净：只许相对路径）`);
      continue;
    }
    if (!spec.startsWith('.')) continue; // 裸包名 / node: 内置不在其余边界之内
    // 含 `${` 的动态 import 无法静态复核目标：fail-closed 拒绝（规则 6 的同类绕过）。
    if (spec.includes('${')) {
      violations.push(`${file}: 动态 import 目标含模板插值，无法静态复核 -> '${spec}'`);
      continue;
    }
    const target = join(dirname(f), spec).split('\\').join('/');
    if (inContracts && /\/(kernel|protocols)\//.test(target)) {
      violations.push(`${file}: contracts 反向依赖 -> '${spec}'（规则 1）`);
    }
    // 精确路径匹配（2026-11-04 加固）：旧实现用 includes('kernel/protocolsSupport') 子串匹配，
    // 造一个 protocolsSupportBarrel.ts 之类的目录名即可整目录放行（盘点绕过 #2）。
    const supportOk = target.endsWith('/kernel/protocolsSupport.ts');
    if (inProtocols && /\/kernel\//.test(target) && !supportOk) {
      violations.push(`${file}: protocols 穿透 kernel 内部路径 -> '${spec}'（规则 2，只经 protocolsSupport）`);
    }
    if (inKernel && /\/protocols\//.test(target)) {
      const compositionOk = file.startsWith('src/kernel/composition/');
      const mcpBridgeOk =
        file.startsWith('src/kernel/adapters/mcp/') && target.includes('/protocols/mcp/');
      if (!compositionOk && !mcpBridgeOk) {
        violations.push(
          `${file}: kernel 依赖 protocols -> '${spec}'（规则 3，例外仅 composition 与 adapters/mcp→protocols/mcp）`,
        );
      }
    }
    if (target.includes('/apps/')) {
      violations.push(`${file}: src 内引用 apps/ -> '${spec}'`);
    }
  }
}

if (violations.length > 0) {
  console.error(`boundary:check 失败 —— ${String(violations.length)} 处违规：`);
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}
console.log(
  'boundary:check OK —— contracts 零反向依赖且纯净 / protocols 单一支撑面 / 组合根例外已声明 / src 零 apps 引用',
);
