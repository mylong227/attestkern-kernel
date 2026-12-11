import { SourceTypeBoundary } from './lib/sourceTypeBoundary.ts';
/**
 * 分层边界机检（fail-closed）：任何违规即退出码 1。
 *
 * 八条机检规则（与 `docs/BOUNDARY.md`「依赖规则」同源）：
 * 1. **禁止回指**：`contracts` 不得 import `kernel` / `protocols`；
 * 2. **单一支撑面**：`protocols` 取用 `kernel` 只经 `kernel/protocolsSupport.ts`；
 * 3. **协议隔离**：`kernel` 不得 import `protocols`，已声明例外仅两处：
 *    `kernel/composition/`（组合根装配层）与 `kernel/adapters/mcp/` → `protocols/mcp/`（MCP 桥适配器）；
 * 4. **不依赖应用层**：`src` 内不得出现 `apps/` 引用；
 * 5. **契约纯净**：`contracts` 只许相对路径导入——零第三方包（零实现）；
 * 6. **契约零内建**：`contracts` 零 `node:` 内置引用（含 import/export/dynamic import，
 *    单引号与双引号都算——2026-11-04 加固，盘点绕过 #1/#2）；
 * 7. **副作用出口白名单**：`spawn` / `spawnSync` / `execFile` / `execFileSync` / `execSync`
 *    调用点必须在 `defaults/effect-allowlist.json` 内（前缀或精确文件）。新增调用点必须
 *    走统一 Executor，或在白名单登记理由——列表只减不增；
 * 8. **env 单入口**：`src` 内只有 `kernel/config/kernelEnv.ts` 可直接读 `process.env`；其余走 `KernelEnv.*(ENV.xxx)`（拼错即编译错），禁止 `env['ATTESTKERN_*']` 字面量。
 * 9. **配置零裸读**：`src` 内不得出现 `.runtime.config.<field>` 直读；一律经 `ConfigSections` 分区视图。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { CommentStripper } from './lib/commentStripper.ts';
import { SourceGraph } from './lib/sourceGraph.ts';
import { OfflineVerifierBoundary } from './lib/offlineVerifierBoundary.ts';

/** 去掉块注释与行注释，避免文档示例里的 `from '...'` 误报。 */
const stripComments = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

/** 副作用出口白名单条目。 */
interface EffectAllowEntry {
  readonly path: string;
  readonly reason: string;
}

/** 副作用出口白名单（前缀目录 + 精确文件）。 */
interface EffectAllowlist {
  readonly prefixes: readonly EffectAllowEntry[];
  readonly files: readonly EffectAllowEntry[];
}

/** 白名单文件（缺失即 fail-closed：规则 7 不允许静默关掉）。 */
const EFFECT_ALLOWLIST = 'defaults/effect-allowlist.json';
if (!existsSync(EFFECT_ALLOWLIST)) {
  console.error(`boundary:check 失败 —— 缺少 ${EFFECT_ALLOWLIST}（规则 7 的单一来源）`);
  process.exit(1);
}
const effectAllowlist = JSON.parse(readFileSync(EFFECT_ALLOWLIST, 'utf8')) as EffectAllowlist;

/**
 * 该文件的子进程调用点是否在白名单内。
 * @param file 相对仓库根路径（正斜杠）。
 * @returns 允许时为 true。
 */
const effectSiteAllowed = (file: string): boolean =>
  effectAllowlist.prefixes.some((entry) => file.startsWith(entry.path)) ||
  effectAllowlist.files.some((entry) => entry.path === file);

/** 真实子进程调用（排除 `regex.exec(` 与 `agent.fork(` 这类同名方法）。 */
const EFFECT_CALL = /(?<!\.)\b(?:spawn|spawnSync|execFile|execFileSync|execSync)\s*\(/u;
let effectSites = 0;

const violations = [];
// `.mjs` 也收：`pluginWorkerMain.mjs` 是不可信插件的执行宿主，此前整份文件不在任何分层门禁的
// 扫描面里（2026-12-11 CR P1-4：它的 3 处 `process.env` 直读在门禁全绿的情况下存在）。
const sourceFiles = SourceGraph.walkSources('src', { extensions: ['.ts', '.mjs'] });
if (sourceFiles.length === 0) {
  // 0 文件 = 遍历/路径回归，不是「干净」——门禁必须在这里红，否则永久假绿。
  console.error('boundary:check 失败 —— src 下没有可扫描的源文件（路径/遍历回归？）');
  process.exit(1);
}
for (const f of sourceFiles) {
  const file = relative(process.cwd(), f).split('\\').join('/');
  const text = stripComments(readFileSync(f, 'utf8'));
  // 环境契约例外（仅此一个文件）：worker 是**独立进程**，它读的 3 个变量由
  // `WorkerSpawnSpecBuilder` 在 spawn 时写入最小环境；名字已在 kernelEnv 的 ENV 表登记。
  // 其余规则（副作用出口 / 分层 import / 类型边界）对它照常生效。
  const envContractOwner = file === 'src/kernel/plugin/worker/pluginWorkerMain.mjs';
  if (file !== 'src/kernel/config/kernelEnv.ts' && !envContractOwner && CommentStripper.strip(readFileSync(f, 'utf8')).includes('process.env')) {
    violations.push(`${file}: 直接读 process.env -> 规则 8（改走 KernelEnv + ENV 登记名）`);
  }
  if (file !== 'src/kernel/config/kernelEnv.ts' && !envContractOwner && /\['ATTESTKERN_[A-Z0-9_]+'\]/.test(text)) violations.push(`${file}: env 字面量 -> 规则 8（改走 ENV 登记名）`);
  if (EFFECT_CALL.test(text)) {
    effectSites += 1;
    if (!effectSiteAllowed(file)) {
      violations.push(
        `${file}: 新增副作用出口 -> 规则 7（走统一 Executor，或在 ${EFFECT_ALLOWLIST} 登记理由）`,
      );
    }
  }
  violations.push(...SourceTypeBoundary.violations(file, text));
  const inContracts = file.startsWith('src/contracts/');
  const inProtocols = file.startsWith('src/protocols/');
  const inKernel = file.startsWith('src/kernel/');
  // 三种导入形态（from / 副作用 / 动态）统一走 SourceGraph 的单一扫描器
  // （2026-11-08 审计 P2：此前本文件与 reachability/archCheck 各抄一份，加固不会互相传导）。
  const specs = SourceGraph.importSpecifiers(text);
  if (file === 'src/kernel/core/loop/loopGuard.ts' &&
      (!specs.some((spec) => spec.endsWith('/toolNames.ts')) || /new Set\(\['edit'/.test(text))) {
    violations.push(file + ': loop guard tool names must derive from TOOL_NAMES');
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

violations.push(...OfflineVerifierBoundary.violations(process.cwd()));
if (violations.length > 0) {
  console.error(`boundary:check 失败 —— ${String(violations.length)} 处违规：`);
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}
console.log(
  `boundary:check OK —— contracts 零反向依赖且纯净 / protocols 单一支撑面 / 组合根例外已声明 / ` +
    `src 零 apps 引用 / env 单入口 / 配置零裸读 / 副作用出口 ${String(effectSites)} 处全部在白名单内`,
);
