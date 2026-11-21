/**
 * 规划闭环门禁：把 `docs/ROADMAP.md` 的「状态账」与代码事实逐条对账。
 *
 * 它管的是**账实一致**，不是代码风格：
 *   - ✅ done  ⇒ 该里程碑的判据必须**全部**通过（不许提前记完成）；
 *   - ⏳ open  ⇒ 判据必须**至少有一条不过**（做完不记账同样算红）。
 *
 * 判据分两类：
 *   - auto：本脚本实现，读仓库事实（文件 / 数字 / 边界机检）；
 *   - manual：人工复核，必须在 ROADMAP「人工复核记录」里留下 `日期 | 判据 id | 证据` 行。
 *
 * 用法：`npm run plan:check`（`npm run verify` 已包含；需在 build 之后跑，m1-dist 依赖 dist）。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { isAbsolute, join, relative } from 'node:path';
import { MAX_PUBLIC_SYMBOLS, ROOT, computePublicSymbols } from './publicSurface.ts';
import { ReachabilityAudit } from './reachability.ts';
import { SourceGraph } from './lib/sourceGraph.ts';
import { GateMutationAudit } from './lib/gateMutationAudit.ts';

const ROADMAP = 'docs/ROADMAP.md';
const BETA_MARKER = '@beta 归属裁决';

const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const exists = (p) => existsSync(join(ROOT, p));

/** 递归收集文件（按扩展名过滤）——目录遍历复用 `SourceGraph.walkSources`（单一实现）。 */
const walk = (dir, ext) => {
  const absolute = join(ROOT, dir);
  if (!existsSync(absolute)) return [];
  return SourceGraph.walkSources(absolute, { extensions: [ext], skipDeclarationFiles: false }).map((file) =>
    relative(ROOT, file).split('\\').join('/'),
  );
};

/** 读整个 bootstrap 目录（上帝类拆分后判据按目录对账，不绑单文件）。 */
const readBootstrap = () => walk('src/kernel/bootstrap', '.ts').map((f) => read(f)).join('\n');

const pkg = JSON.parse(read('package.json'));

/**
 * 子进程门禁的统一执行器（`scripts/` 下的脚本，node 直跑）。
 *
 * @param {readonly string[]} segments `scripts/` 之后的路径段，如 `['eval', 'longTasks.ts']`。
 * @param {readonly string[]} [args] 传给脚本的参数。
 * @param {object} [options] 追加的 spawnSync 选项（如 `timeout`）。
 * @returns {import('node:child_process').SpawnSyncReturns<string>} spawn 结果。
 */
const runScript = (segments, args = [], options = {}) =>
  spawnSync(process.execPath, [join(ROOT, 'scripts', ...segments), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    ...options,
  });

/**
 * 把子进程失败翻译成可读原因：`error.code`（EPERM/ENOENT…）优先，其次 signal，最后 status，
 * 并带 stderr（回退 stdout）尾部三行。
 *
 * 旧实现用 `(r.stderr || '').split('\n')[0]`：spawn 失败时 stderr 为空，于是抛
 * `Error('')`，planCheck 只显示「判据执行失败：Error」——真正原因（沙箱禁管道）
 * 完全丢失。2026-11-08 审计 P1 修复。
 *
 * @param {string} label 门禁名（如 `boundary:check`）。
 * @param {import('node:child_process').SpawnSyncReturns<string>} result spawn 结果。
 * @returns {string} 单行失败原因。
 */
const spawnFailure = (label, result) => {
  const code = (/** @type {NodeJS.ErrnoException} */ (result.error))?.code ?? result.signal ?? result.status ?? 'unknown';
  const tail = [result.stderr, result.stdout]
    .map((stream) => (stream ?? '').trim())
    .filter((stream) => stream !== '')
    .map((stream) => stream.split('\n').filter(Boolean).slice(-3).join(' ⏎ '))
    .join(' ⏎ ');
  return `${label} 无法执行：${String(code)}${tail === '' ? '（无 stderr/stdout）' : ` —— ${tail}`}`;
};

/** 可复用的可达性报告：m4-unreachable-lines 与 m4-zero-inbound 共用一次构图（不 spawn）。 */
let reachabilityReportCache;
const reachabilityReport = () => {
  if (reachabilityReportCache === undefined) reachabilityReportCache = ReachabilityAudit.build(ROOT);
  return reachabilityReportCache;
};

/** 判据表。`run` 返回 true 即通过；抛错视为失败（fail-closed）。 */
const GATES = {
  'm0-boundary': {
    title: 'boundary:check 五条规则全绿',
    run() {
      const r = runScript(['boundaryCheck.ts']);
      if (r.status !== 0) return { ok: false, detail: spawnFailure('boundary:check', r) };
      return {
        ok: true,
        detail: (r.stderr || r.stdout || '').trim().split('\n').at(-1) ?? 'boundary:check OK',
      };
    },
  },
  'm0-no-compat': {
    title: 'src/compat 不存在',
    run: () => ({ ok: !exists('src/compat'), detail: 'src/compat' }),
  },
  'm0-public-cap': {
    title: `公开面 ≤ ${MAX_PUBLIC_SYMBOLS}`,
    run() {
      const n = computePublicSymbols().length;
      return { ok: n <= MAX_PUBLIC_SYMBOLS, detail: `${n}/${MAX_PUBLIC_SYMBOLS}` };
    },
  },
  'm0-tests': {
    title: '纯内核测试 ≥20 文件 / ≥100 用例',
    run() {
      const files = walk('tests', '.test.ts');
      let cases = 0;
      for (const f of files) {
        const text = read(f);
        cases += (text.match(/^\s*(?:it|test)(?:\.\w+)?\s*\(/gm) ?? []).length;
      }
      return { ok: files.length >= 20 && cases >= 100, detail: `${files.length} 文件 / ${cases} 用例` };
    },
  },
  'm0-headless-imports': {
    title: 'headless 示例只经公开入口',
    run() {
      const text = read('examples/headless.mjs');
      const specs = [...text.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
      const bad = specs.filter((s) => !s.startsWith('node:') && s !== '@omniharness/kernel');
      return { ok: bad.length === 0, detail: bad.length === 0 ? `${specs.length} 条导入全部合法` : bad.join(', ') };
    },
  },

  'm1-publishable': {
    title: '可发布（非 private + public access + engines）',
    run() {
      const problems = [];
      if (pkg.private === true) problems.push('private: true');
      if (pkg.publishConfig?.access !== 'public') problems.push('publishConfig.access != public');
      if (pkg.engines?.node === undefined) problems.push('缺 engines.node');
      return { ok: problems.length === 0, detail: problems.length === 0 ? `${pkg.name}@${pkg.version}` : problems.join('; ') };
    },
  },
  'm1-files': {
    title: 'package.json files[] 每项存在',
    run() {
      const missing = (pkg.files ?? []).filter((f) => !exists(f));
      return { ok: missing.length === 0, detail: missing.length === 0 ? `${(pkg.files ?? []).length} 项` : missing.join(', ') };
    },
  },
  'm1-changelog': {
    title: 'CHANGELOG 顶条版本 = package.json 版本',
    run() {
      const m = /^##\s+(\S+)/m.exec(read('CHANGELOG.md'));
      const v = m?.[1];
      return { ok: v === pkg.version, detail: `${v ?? '(无)'} vs ${pkg.version}` };
    },
  },
  'm1-readme': {
    title: 'README 有四不变量 + 快速开始 + 指向路线图',
    run() {
      const text = read('README.md');
      const need = ['可审计', 'fail-closed', '模型中立', '可嵌入', 'npm ci', 'docs/ROADMAP.md'];
      const missing = need.filter((k) => !text.includes(k));
      return { ok: missing.length === 0, detail: missing.length === 0 ? '6 项齐' : `缺 ${missing.join(' / ')}` };
    },
  },
  'm1-ci': {
    title: 'CI 工作流存在且跑 npm run verify',
    run() {
      if (!exists('.github/workflows')) return { ok: false, detail: '无 .github/workflows' };
      const files = walk('.github/workflows', '.yml').concat(walk('.github/workflows', '.yaml'));
      const hit = files.filter((f) => read(f).includes('npm run verify'));
      return { ok: hit.length > 0, detail: hit.length > 0 ? hit.join(', ') : `${files.length} 个工作流均未跑 verify` };
    },
  },
  'm1-dist': {
    title: '构建产物可加载（dist 入口与声明）',
    run() {
      const need = [
        'dist/index.js',
        'dist/index.d.ts',
        'dist/kernel/index.js',
        // 浏览器安全子路径：入口与声明必须随包产出（运行时纯度由 view:check 复核）。
        'dist/workbench-view.js',
        'dist/workbench-view.d.ts',
      ];
      const missing = need.filter((f) => !exists(f));
      return { ok: missing.length === 0, detail: missing.length === 0 ? 'dist 完整' : `缺 ${missing.join(', ')}（先 build）` };
    },
  },

  'm2-consumer': {
    title: 'OmniHarness 钉版本依赖内核并通过全量回归',
    manual: true,
  },

  'm3-laya-migrated': {
    title: 'adapters/laya 已移出内核',
    run: () => ({ ok: !exists('src/kernel/adapters/laya'), detail: 'src/kernel/adapters/laya' }),
  },
  'm3-adapters-beta-marked': {
    title: '三组 @beta 适配器目录全部文件带归属裁决标记（数量随删除合法变化）',
    run() {
      const groups = ['user', 'monitoring', 'live'].map((g) => `src/kernel/adapters/${g}`);
      const files = groups.flatMap((g) => walk(g, '.ts'));
      const unmarked = files.filter((f) => !read(f).includes(BETA_MARKER));
      return {
        ok: files.length > 0 && unmarked.length === 0,
        detail: `${files.length} 文件 / 未标记 ${unmarked.length}`,
      };
    },
  },
  'm3-contract-coverage': {
    title: '契约测试按行为分面 ≥30 例',
    run() {
      const files = walk('tests/contract', '.test.ts');
      let cases = 0;
      for (const f of files) cases += (read(f).match(/^\s*(?:it|test)(?:\.\w+)?\s*\(/gm) ?? []).length;
      return { ok: cases >= 30, detail: `${files.length} 文件 / ${cases} 例` };
    },
  },
  'm3-support-surface': {
    title: 'protocolsSupport 支撑面 ≤25 符号（2026-11-09：+KernelTexts；2026-11-12 M49：+CancellationClassifier；2026-11-15：+SafePort（回环端口避开 Fetch 坏端口），BOUNDARY 已记账）',
    run() {
      const text = read('src/kernel/protocolsSupport.ts');
      const names = new Set();
      for (const block of text.matchAll(/export\s+(?:type\s+)?\{([\s\S]*?)\}/g)) {
        for (const raw of block[1].split(',')) {
          const name = raw.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]?.trim();
          if (name) names.add(name);
        }
      }
      for (const m of text.matchAll(/export\s+(?:declare\s+)?(?:const|class|function|interface|type|enum)\s+(\w+)/g)) {
        names.add(m[1]);
      }
      // 2026-11-12（M49）：+CancellationClassifier（取消分类单一真源，AG-UI 收尾共用）——24。
      // 2026-11-15：+SafePort（回环端口避开 Fetch 坏端口）——25。
      return { ok: names.size <= 25, detail: `${names.size} 符号` };
    },
  },
  'm4-metaphor-zero': {
    title: '@maturity L0 模块清零（隐喻栈已拆线，登记于 ExperimentalPaths）',
    run() {
      let hits = 0;
      for (const f of walk('src', '.ts')) {
        // L0-unverified 是 M4.9 的诚实降级档，不算隐喻 L0；真 L0 徽章后跟破折号描述。
        if (/@maturity\s+L0(?!-unverified)\s*[—-]/.test(read(f))) hits += 1;
      }
      return { ok: hits === 0, detail: `${hits} 个 L0 标记` };
    },
  },
  'm4-source-lines': {
    title:
      '源码 ≤160,000 行（112K=M4 收口的删无可删边界；+2K=M5 回执/M6 通电、+1K=M11 一次接入、+2K=回执持久化与执行证书接线、+1K=M18 选择性披露、+16K=M22 认知域重入（eval 口径库 1.2K / media 解码栈+适配器 ~6.5K / plugin 体系 ~5.5K / 装配缝与 toolNames ~0.8K，ARCHITECTURE §7.4 裁决）、+4K=M26 终盘收编 36 件与 M27 SDK/打码终批（src +5.5K：适配器补全族/vault/trace 自省/util 补全/skill 签名/asset/steering/观测/SDK 客户端族——契约-实现分裂清偿，交换条件是应用仓退役 40 件影子 + kernel-compat 整目录，净迁移在应用侧兑现）、+1K=M31 应用侧模型能力探针与注入度量收编（632 行；交换条件：应用侧退役两份影子）、+6K=2026-11-08 核心质量巡检（2xx/用量形状守卫、审计包签名与承诺校验、CommandPolicy/PathBoundary/ToolCallPairs/AtomicFileWriter 共享类、resume 单飞与取消事件回填、LoopGuard/TurnDiff/checkpoint 修复及审计注释）、+1K=2026-11-08 固定文案配置化（TextCatalog + tool-exposure / report-texts / tool-result-texts 三目录与十个消费点，净 +0.7K）与同工作树 RFC3161 nonce/时间窗/吊销判据（+0.6K）、+1.5K=P0 AAT 决策级审计（audit 事件链 / PolicySnapshot / AatExporter / exportAat）、+1K=P0 CTA 上下文污点隔离（ContextTaint / TaintAttestationBuilder / enforceCta）、+1K=M36 单次授权（AuthorizationLedger / StepAuthorizationGate）、+1K=M40/M41 记忆治理与可靠性回执 / MCP CTA 服务端互操作、+1K=M44 跨 issuer/吊销/共享预算/approval+heartbeat 生产者、+1K=2026-11-10 全量复核与内存审计（缺失的 `codeSandboxWorker` 入口 209 行 + 读前上限/有界缓冲/对称清理的注释与常量，净 +0.5K）、+1K=2026-11-10 启动峰值收尾（回执 `previousPath`/`verifyFile` 流式接管 + 晋升台账流式 list/verify/rollback + 共享 `JsonlLines`，净 +0.3K；交换条件是启动/稳态内存均与链长无关）、+2K=2026-11-11 正确性复核与能力升级（M45 校准自主性 ~0.9K + M46 GK01 严格界净改 ~0.2K + 二轮审计 P1 修复的判据与注释 ~0.9K）、+1K=M47 共形决策自证（快照/决策字段/离线复核器，净 +0.8K）、+1K=2026-11-11 M47 三条边界闭环（calibration_units sidecar 全量/增量 + 风险特征重算 + 全类摘要重算，净 +0.8K）——本判据锁「切片完成」而非冻结后续工作，unreachable-lines 才跟踪真实下降）',
    run() {
      let lines = 0;
      for (const f of walk('src', '.ts')) lines += read(f).split('\n').length;
      // 2026-11-12（M48-M53 账本基建与五线收敛净 +1.0K）：158,000 → 160,000。
      // 2026-11-14（M55-M59 能力批次净 +1.2K）：160,000 → 162,000。
      // 2026-11-15（R10 能力深挖净 +1.1K）：164,000 → 165,000（拆分基准 372 / 请求哈希 ~260 / 引用检查 ~510）。
      // 2026-11-17（M93 + 三轮收口净 +49：稳定杠杆 planStable/order 通道/fail-safe 拦截/traceSpan 放宽/找回通知修正——每项都有专属判据）：165,000 → 165,500。
      // 2026-11-17（R13：M94 统一预算读数 +317 / M95 tail 整形 +155 / M96 hash pin 计入 / M98 RNG 收敛回吐——每项有专属判据）：165,500 → 166,000。
      // 2026-11-18（R14：M99 确认门 +91 / M100 污点跨委托 +42 / M101 轨迹评测 +217——每项有专属判据）：166,000 → 167,000。
      // 2026-11-19（R20：M115-M119 好用收口轮预估净 +290——厂商一键接线/close drain/配置孤儿清偿/错误自愈/文档账实，每项有专属判据）：167,000 → 167,500。
      // 2026-11-21（R26 应用侧收编轮 +780——ServeInstance/MaintenanceRunner/GraphStore/GraphSummary 自应用仓 extensions 原样收编进 maintenance/autonomy 域；交换条件：应用侧退役三件 790 行 + CompactionMarkerReader 登记件 192 行 + 桶./maintenance 导出五能力，跨仓净迁移在应用侧兑现，随 commit 记账）：167,500 → 168,500。
      // 2026-11-22（R27 worker 域收编轮 +572——CliWorker/ExternalCliWorker/WindowsShim 自应用仓 extensions 原样收编进 worker 域；交换条件：应用侧退役三件 483 行，跨仓净迁移在应用侧兑现，随 commit 记账）：168,500 → 169,000。
      return { ok: lines <= 169_000, detail: `${lines.toLocaleString('en-US')} 行` };
    },
  },
  'm4-unreachable-lines': {
    title: '不可达行数 ≤24,000（M6 通电后应骤降——MCP 6.9K/沙箱族 6.3K 转正）',
    run() {
      const report = reachabilityReport();
      return {
        ok: report.unreachableLines <= 24_000,
        detail: `${report.unreachableLines.toLocaleString('en-US')} 行不可达 / ${report.unreachableFiles} 文件`,
      };
    },
  },
  'm4-maturity-evidence': {
    title: 'maturity:check 全绿——每条 @maturityEvidence 存在且被收集，L1+ 必带证据（M4.9 处置：40 上游判据回迁、12 诚实降级）',
    run() {
      const r = runScript(['maturityCheck.ts']);
      if (r.status !== 0) throw new Error(spawnFailure('maturity:check', r));
      return { ok: true, detail: (r.stdout || '').split('\n')[0] };
    },
  },
  'm4-public-45': {
    title: '顶层公开面 ≤60 且 golden 一致（工具类 6 符号已下沉腾位，M5 回执核心 6 符号入面；45 收紧目标移至 M7 复评——回执 API 正是腾位所得的位置）',
    run() {
      const symbols = computePublicSymbols();
      const golden = JSON.parse(read('scripts/api-golden.json')).symbols;
      const drift = symbols.length !== golden.length || symbols.some((x) => !golden.includes(x));
      return { ok: symbols.length <= 60 && !drift, detail: `${String(symbols.length)} 符号 / golden=${String(golden.length)}` };
    },
  },
  'm4-gate-bypass': {
    title: '五个门禁绕过已堵且各配变异判据（gateMutation 5 例经 verify 执行）',
    run() {
      const text = read('tests/unit/gateMutation.test.ts');
      const audit = GateMutationAudit.analyze(text);
      const hasHelpers =
        text.includes('expectBoundaryRed') && text.includes('computePublicSymbols');
      return {
        ok: audit.ok && hasHelpers,
        detail: `${audit.tests} 变异 / 已接线 ${audit.wired} / 辅助=${hasHelpers}`,
      };
    },
  },
  'm4-zero-inbound': {
    title: '零入边真孤儿 ≤10（口径=src 内零导入者 且 从全部公开入口不可达、不在保留白名单；reachability.ts 重放）',
    run() {
      const report = reachabilityReport();
      // 口径（AUDIT §3.2 + M9 接线审计）：零入边里，**从全部显式公开入口不可达**的才算真孤儿。
      // 2026-11-06 修正：旧实现用 `zeroInbound[].reachable`（只从 src/index.ts 起算），把 7 个
      // 子路径入口整棵判死；现改用 reachableFromEntries。白名单保留给「宿主侧/通配通道」模块，
      // 逐条处置见 docs/WIRING.md（wiring:check 强制落账）。
      const WHITELIST = [
        'protocols/mcp/',
        'contracts/sdk/webSocketSdkSocket.ts',
        'governance/provenanceIssuer', 'governance/promotionHistoryService',
        'isolation/isolationLadder', 'isolation/builtinWasmRunner',
        'sandbox/', 'telemetry/jsonlRuntimeTelemetry', 'core/filteredToolPort',
        'approval/guardianApproval', 'approval/askApproval', 'approval/builtinApprovalRules',
      ];
      const trueOrphans = report.zeroInbound.filter(
        (z) => !z.reachableFromEntries && !WHITELIST.some((w) => z.path.includes(w)),
      );
      const whitelisted = report.zeroInbound.filter(
        (z) => !z.reachableFromEntries && WHITELIST.some((w) => z.path.includes(w)),
      ).length;
      return {
        ok: trueOrphans.length <= 10,
        detail: `真孤儿 ${trueOrphans.length}（白名单/宿主侧 ${whitelisted}；全部处置见 docs/WIRING.md）`,
      };
    },
  },
  'm5-jcs-conformance': {
    title: 'JCS RFC 8785 一致性向量 ≥5 且逐字节断言（tests/unit/jcsConformance.test.ts 经 npm test 执行）',
    run() {
      const text = read('tests/unit/jcsConformance.test.ts');
      const vectors = (text.match(/test\('/g) ?? []).length;
      return { ok: vectors >= 5 && text.includes('Jcs.serialize('), detail: `${String(vectors)} 向量` };
    },
  },
  'm5-receipts-contract-suite': {
    title: '回执链/篡改检测/锚定诚实/离线复核四判据经契约套件执行（receiptChain + receiptTamper）',
    run() {
      const chain = read('tests/contract/receiptChain.test.ts');
      const tamper = read('tests/contract/receiptTamper.test.ts');
      const ids = [
        ['m5-chain-linear', chain],
        ['m5-tamper-detect', tamper],
        ['m5-anchor-honest', chain],
        ['m5-offline-verify', chain],
        ['m5-no-network-in-verify', tamper],
      ];
      const missing = ids.filter(([id, text]) => !text.includes(id)).map(([id]) => id);
      return { ok: missing.length === 0, detail: missing.length === 0 ? '5/5 判据 id 在位' : missing.join(',') };
    },
  },
  'm6-provenance-public': {
    title: 'provenanceIssuer 在公开面（governance 子路径）且被 audit-pack 示例引用（非零引用）',
    run() {
      const exported = exists('src/governance.ts') && read('src/governance.ts').includes('ProvenanceIssuer');
      const wired = read('examples/audit-pack.mjs').includes('ProvenanceIssuer');
      const pkgExports = Object.keys(JSON.parse(read('package.json')).exports ?? {}).includes('./governance');
      return { ok: exported && wired && pkgExports, detail: `export=${String(exported)} wired=${String(wired)}` };
    },
  },
  'm6-mcp-server-wired': {
    title: 'mcpHttpServer 经 McpHttpAssembly 装配且端到端用例经真实 HTTP 断言',
    run() {
      const assembly = exists('src/kernel/adapters/mcp/mcpHttpAssembly.ts');
      const e2e = read('tests/contract/mcpServeWiring.test.ts').includes('m6-mcp-server-wired');
      return { ok: assembly && e2e, detail: `assembly=${String(assembly)} e2e=${String(e2e)}` };
    },
  },
  'm6-mcp-capability-honest': {
    title: 'capability 声明面与处理器面一致——resources.subscribe 谎报已删（2026-07-28 走 subscriptions/listen）',
    run() {
      const text = read('src/protocols/mcp/mcpMethodService.ts');
      const lie = /resources: { subscribe: true/.test(text);
      return { ok: !lie, detail: lie ? '仍声明 subscribe' : '已删（listChanged 保留）' };
    },
  },
  'm6-sandbox-failclosed': {
    title: '缺省沙箱探测 OS 级隔离；探测不到 + strict ⇒ 构造抛错（负例经 sandboxFailClosed 执行）',
    run() {
      const probe = read('src/kernel/config/corePortsAssembler.ts').includes('probeDefaultSandbox');
      const neg = read('tests/contract/sandboxFailClosed.test.ts').includes('m6-sandbox-failclosed');
      return { ok: probe && neg, detail: `probe=${String(probe)} negative=${String(neg)}` };
    },
  },
  'm6-workbench-bridge': {
    title: '工作台桥接层通电——Hub 双端口 + SSE/续传/投影/提问/审计端点经真实监听断言（workbenchBridge 契约套件）',
    run() {
      const sub = exists('src/workbench.ts') && read('src/workbench.ts').includes('WorkbenchServer');
      const hub = read('src/kernel/workbench/workbenchHub.ts').includes('UserResponder');
      const e2e = read('tests/contract/workbenchBridge.test.ts').includes('m6-workbench-bridge');
      const demo = exists('examples/workbench.mjs');
      const pkgExports = Object.keys(JSON.parse(read('package.json')).exports ?? {}).includes('./workbench');
      return { ok: sub && hub && e2e && demo && pkgExports, detail: `sub=${String(sub)} hub=${String(hub)} e2e=${String(e2e)} demo=${String(demo)}` };
    },
  },
  'm6-examples-public': {
    title: 'examples 只 import 公开入口（顶层 index 或已声明的子路径 tools/receipts/sandbox/governance）',
    run() {
      const files = walk('examples', '.mjs');
      const bad = files.filter((f) => {
        const text = read(f);
        return /from\s+['"]\.\/src\//.test(text);
      });
      return { ok: bad.length === 0 && files.length > 0, detail: `${String(files.length)} 示例 / 越界 ${String(bad.length)}` };
    },
  },

  'm8-bench-harness': {
    title: 'bench harness 在位（scripts/bench/run.ts + npm run bench 带 --expose-gc）',
    run: () => {
      const benchScript = typeof pkg.scripts?.bench === 'string' ? pkg.scripts.bench : '';
      const ok = exists('scripts/bench/run.ts') && benchScript.includes('--expose-gc');
      return { ok, detail: ok ? 'harness + npm run bench' : `run.ts=${String(exists('scripts/bench/run.ts'))} bench="${benchScript}"` };
    },
  },
  'm8-research-doc': {
    title: '调研底稿在位：基线数字 + retention 口径 + 前后对照表（docs/RESEARCH-2026-11.md）',
    run() {
      if (!exists('docs/RESEARCH-2026-11.md')) return { ok: false, detail: '缺 docs/RESEARCH-2026-11.md' };
      const text = read('docs/RESEARCH-2026-11.md');
      const need = ['## 2. 基线', 'midSessionRatio', '## 5. 前后对照'];
      const missing = need.filter((k) => !text.includes(k));
      return { ok: missing.length === 0, detail: missing.length === 0 ? '底稿齐' : `缺 ${missing.join(' / ')}` };
    },
  },
  'm8-memory-multipliers': {
    title: 'TokenEstimator 单例共享（压缩器 ↔ 容量分解器，消双缓存栈；共享契约测试同行）',
    run() {
      const compactor = read('src/kernel/context/contextCompactor.ts');
      const stepRunner = read('src/kernel/core/stepRunner.ts');
      const test = read('tests/unit/sharedTokenEstimator.test.ts');
      const accessor = compactor.includes('estimatorOf');
      const wired = stepRunner.includes('estimatorOf');
      const noDuplicateStack = !/new ContextBreakdownEstimator\(\)/.test(stepRunner);
      const testId = test.includes('m8-memory-multipliers');
      const ok = accessor && wired && noDuplicateStack && testId;
      return {
        ok,
        detail: `accessor=${String(accessor)} wired=${String(wired)} noDuplicateStack=${String(noDuplicateStack)} test=${String(testId)}`,
      };
    },
  },
  'm8-serialization-shortcircuit': {
    title: '每步序列化短路：游标短路行为测试同行 + 指纹 toolCalls 身份键缓存（toolCallKeyCache）+ schema 序列化缓存（schemaTextOf）',
    run() {
      const builder = read('src/kernel/core/stepContextBuilder.ts');
      const codec = read('src/kernel/context/compactionStateCodec.ts');
      const test = read('tests/unit/perfShortCircuits.test.ts');
      const testId = test.includes('m8-serialization-shortcircuit');
      const schemaCache = builder.includes('schemaTextOf');
      const toolCallKeyCache = codec.includes('toolCallKeyCache');
      const ok = testId && schemaCache && toolCallKeyCache;
      return {
        ok,
        detail: `test=${String(testId)} schemaCache=${String(schemaCache)} toolCallKeyCache=${String(toolCallKeyCache)}`,
      };
    },
  },
  'm8-eventlog-snapshot': {
    title: '事件日志读路径走失效即重建快照（appendOnlyEventLog snapshotCache）',
    run() {
      const log = read('src/kernel/core/appendOnlyEventLog.ts');
      const ok = log.includes('snapshotCache');
      return { ok, detail: `snapshotCache=${String(ok)}` };
    },
  },

  'm9-wiring-audit': {
    title: '接线审计全绿——全部显式公开入口为根、不可达行 ≤12,000、零入边逐条落账（docs/WIRING.md）',
    run() {
      const r = runScript(['wiringCheck.ts']);
      if (r.status !== 0) throw new Error(spawnFailure('wiring:check', r));
      return { ok: true, detail: (r.stdout || '').trim().split('\n').at(-1) ?? 'wiring:check OK' };
    },
  },
  'm9-polish': {
    title: '毛边打磨 ≥12 条，每条有回归判据（tests/contract/hardeningPolish.test.ts 的 m9-polish-* id）',
    run() {
      const text = read('tests/contract/hardeningPolish.test.ts');
      const ids = new Set(text.match(/m9-polish-[a-z0-9-]+/g) ?? []);
      return { ok: ids.size >= 12, detail: `${ids.size} 个判据 id` };
    },
  },
  'm9-stress': {
    title: '压力套件在位并经 npm run stress 执行（tests/stress ≥3 文件 / ≥8 用例；verify 显式调用）',
    run() {
      const files = walk('tests/stress', '.stress.ts');
      let cases = 0;
      for (const f of files) cases += (read(f).match(/^\s*test\s*\(/gm) ?? []).length;
      const script = typeof pkg.scripts?.stress === 'string' ? pkg.scripts.stress : '';
      const verify = typeof pkg.scripts?.verify === 'string' ? pkg.scripts.verify : '';
      const ok =
        files.length >= 3 &&
        cases >= 8 &&
        script.includes('vitest.stress.config.ts') &&
        verify.includes('npm run stress');
      return {
        ok,
        detail: `${files.length} 文件 / ${cases} 用例 / script=${String(script !== '')} / inVerify=${String(verify.includes('npm run stress'))}`,
      };
    },
  },

  'm10-cancel-propagation': {
    title: '工具/ask_user 取消传播：执行器与取消竞速 + Hub 清理挂起提问（两条判据同行）',
    run() {
      const executor = read('src/kernel/core/stepToolExecutor.ts');
      const execution = read('src/kernel/core/loop/toolExecutionGuard.ts');
      const scheduler = read('src/kernel/core/loop/toolScheduler.ts');
      const hub = read('src/kernel/workbench/workbenchHub.ts');
      const test = read('tests/contract/cancellationPropagation.test.ts');
      const ok =
        executor.includes('ToolExecutionGuard') &&
        execution.includes('raceAbort') &&
        // 2026-11-08：取消判定已收敛到 CancelledError.is（私有 isCancellation 副本删除），判据同步。
        scheduler.includes('CancelledError.is') &&
        hub.includes('cancelPending') &&
        test.includes('m10-cancel-tool') &&
        test.includes('m10-cancel-ask_user');
      return {
        ok,
        detail: `raceAbort=${String(execution.includes('raceAbort'))} cancelPending=${String(hub.includes('cancelPending'))} tests=${String(test.includes('m10-cancel-tool'))}`,
      };
    },
  },
  'm10-signed-summary': {
    title: '回执尾条可信摘要签发侧：ReceiptChain.signSummary + 复核器验签/比对（判据同行）',
    run() {
      const chain = read('src/kernel/receipts/receiptChain.ts');
      const verify = read('src/kernel/receipts/auditPack.ts');
      const test = read('tests/contract/receiptSummary.test.ts');
      const ok =
        chain.includes('signSummary') &&
        verify.includes('verifySummarySignature') &&
        verify.includes('SignedReceiptSummary') &&
        test.includes('m10-signed-summary');
      return {
        ok,
        detail: `signSummary=${String(chain.includes('signSummary'))} verifySig=${String(verify.includes('signSummary'))} test=${String(test.includes('m10-signed-summary'))}`,
      };
    },
  },
  'm10-mcp-servers-wired': {
    title: 'config.mcpServers 真正装配：配置透传 + McpServersBridge.start 连接/注册/auth（判据同行）',
    run() {
      const config = read('src/contracts/ports/config/omniHarnessConfig.ts');
      const factory = read('src/kernel/config/configFactory.ts');
      const bridge = read('src/kernel/adapters/mcp/mcpServersBridge.ts');
      const test = read('tests/contract/mcpServersWiring.test.ts');
      const authTest = read('tests/unit/mcpAuthProvider.test.ts');
      const ok =
        config.includes('mcpServers') &&
        factory.includes('mcpServers: partial.mcpServers') &&
        bridge.includes('McpServersBridge.start') &&
        (bridge.includes('SdkPreferredMcpConnector') || bridge.includes('SdkMcpConnector')) &&
        test.includes('m10-mcp-servers-wiring') &&
        authTest.includes('m10-mcp-auth-bearer');
      return {
        ok,
        detail: `config=${String(config.includes('mcpServers'))} passthrough=${String(factory.includes('mcpServers: partial.mcpServers'))} bridge=${String(bridge.includes('McpServersBridge.start'))} test=${String(test.includes('m10-mcp-servers-wiring'))}`,
      };
    },
  },
  'm11-embed-entry': {
    title: '一次接入入口：顶层 OmniKernel.create + ./embed 完整类型 + 示例/README 使用 + 公开面仍 ≤60',
    run() {
      const index = read('src/index.ts');
      const entry = read('src/embed.ts');
      const example = read('examples/embed.mjs');
      const readme = read('README.md');
      const api = read('docs/API.md');
      const pkgExport = Object.keys(pkg.exports ?? {}).includes('./embed');
      const symbols = computePublicSymbols().length;
      const ok =
        pkgExport &&
        index.includes('export { OmniKernel }') &&
        entry.includes('OmniKernel.create') &&
        example.includes('OmniKernel.create') &&
        readme.includes('OmniKernel.create') &&
        api.includes('OmniKernel.create') &&
        symbols <= MAX_PUBLIC_SYMBOLS;
      return {
        ok,
        detail: `export=${String(pkgExport)} index=${String(index.includes('export { OmniKernel }'))} entry=${String(entry.includes('OmniKernel.create'))} example=${String(example.includes('OmniKernel.create'))} readme=${String(readme.includes('OmniKernel.create'))} symbols=${symbols}/${MAX_PUBLIC_SYMBOLS}`,
      };
    },
  },
  'm11-embed-evidence': {
    title:
      '一次接入证据：工具回合 / 工作台投影 / 审计包验签 / MCP 双向 / 事件扇出 / 未签名语义 / config 透传由同一契约测试钉住',
    run() {
      const test = read('tests/contract/embedOneCall.test.ts');
      const embed = readBootstrap();
      const ok =
        test.includes('m11-embed-one-call') &&
        test.includes('m11-embed-mcp') &&
        test.includes('m11-embed-mcp-serve') &&
        test.includes('m11-embed-events-fanout') &&
        test.includes('m11-embed-receipts-off') &&
        test.includes('m11-embed-config-passthrough') &&
        test.includes('m11-embed-mcp-serve-failclosed') &&
        test.includes('m11-embed-telemetry') &&
        test.includes('m11-embed-workbench-restart') &&
        test.includes('AuditPacks.verify') &&
        test.includes('api/sessions') &&
        test.includes('capabilities()') &&
        test.includes('close()') &&
        embed.includes('ActionReceiptRecorder') &&
        embed.includes('McpServersBridge.start') &&
        embed.includes('McpHttpAssembly') &&
        embed.includes('JsonlRuntimeTelemetry') &&
        embed.includes('WorkbenchServer.create');
      return {
        ok,
        detail: `oneCall=${String(test.includes('m11-embed-one-call'))} mcp=${String(test.includes('m11-embed-mcp'))} fanout=${String(test.includes('m11-embed-events-fanout'))} unsigned=${String(test.includes('m11-embed-receipts-off'))} recorder=${String(embed.includes('ActionReceiptRecorder'))}`,
      };
    },
  },
  'm11-embed-minimal': {
    title: '最小接入可机检：examples/embed.mjs 只经顶层、非注释代码 ≤60 行、只调一次 OmniKernel.create',
    run() {
      const text = read('examples/embed.mjs');
      const lines = text
        .split('\n')
        .map((line) => line.trim())
        .filter(
          (line) =>
            line !== '' &&
            !line.startsWith('//') &&
            !line.startsWith('*') &&
            !line.startsWith('/*') &&
            !line.startsWith('*/'),
        );
      const specs = [...text.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);
      const topLevelOnly = specs.every(
        (spec) => spec.startsWith('node:') || spec === '@omniharness/kernel',
      );
      const calls = (text.match(/OmniKernel\.create\s*\(/g) ?? []).length;
      return {
        ok: lines.length <= 60 && topLevelOnly && calls === 1,
        detail: `${String(lines.length)} 行 / 顶层导入=${String(topLevelOnly)} / create=${String(calls)}`,
      };
    },
  },
  'm11-embed-receipts-persist': {
    title: '回执闭环：persist 跨重启续链 + 密钥复用 + 存档篡改/丢钥 fail-closed（判据同行）',
    run() {
      const test = read('tests/contract/embedOneCall.test.ts');
      const chain = read('src/kernel/receipts/receiptChain.ts');
      const persist = read('src/kernel/bootstrap/receiptPersistence.ts');
      const embed = readBootstrap();
      const receiptsDoc = read('docs/RECEIPTS.md');
      const ok =
        test.includes('m11-embed-receipts-persist') &&
        test.includes('m11-embed-receipts-persist-tamper') &&
        test.includes('m11-embed-receipts-persist-keyloss') &&
        chain.includes('adopt(') &&
        chain.includes('previous') &&
        persist.includes('public static load') &&
        persist.includes('public static createKey') &&
        persist.includes('ReceiptAppender') &&
        embed.includes('ReceiptStore.paths') &&
        embed.includes('AuditPacks.verify') &&
        receiptsDoc.includes('签发侧持久化');
      return {
        ok,
        detail: `persist=${String(test.includes('m11-embed-receipts-persist'))} tamper=${String(test.includes('m11-embed-receipts-persist-tamper'))} adopt=${String(chain.includes('adopt('))} key=${String(persist.includes('public static createKey'))}`,
      };
    },
  },
  'm11-embed-execution-certificate': {
    title: '运行级执行证书接入：自动落盘 / 显式签发 / 离线复核 / 事件篡改检出（判据同行）',
    run() {
      const test = read('tests/contract/embedOneCall.test.ts');
      const embed = readBootstrap();
      const api = read('docs/API.md');
      const ok =
        test.includes('m11-embed-execution-certificate') &&
        test.includes('ExecutionCertificates.verify') &&
        embed.includes('ExecutionCertificates.build') &&
        embed.includes('ExecutionCertificates.sign') &&
        embed.includes('issueCertificate') &&
        api.includes('运行级执行证书');
      return {
        ok,
        detail: `test=${String(test.includes('m11-embed-execution-certificate'))} build=${String(embed.includes('ExecutionCertificates.build'))} issue=${String(embed.includes('issueCertificate'))}`,
      };
    },
  },
  'm11-embed-audit-bundle': {
    title: '审计分发：exportBundle 三件套（pack/trust/summary）导出并可离线复核',
    run() {
      const test = read('tests/contract/embedOneCall.test.ts');
      const embed = readBootstrap();
      const receiptsDoc = read('docs/RECEIPTS.md');
      const api = read('docs/API.md');
      const ok =
        test.includes('m11-embed-audit-bundle') &&
        test.includes('exportBundle') &&
        embed.includes('exportBundle') &&
        embed.includes('summary.json') &&
        receiptsDoc.includes('审计三件套') &&
        api.includes('审计三件套');
      return {
        ok,
        detail: `test=${String(test.includes('m11-embed-audit-bundle'))} export=${String(embed.includes('exportBundle'))} docs=${String(receiptsDoc.includes('审计三件套'))}`,
      };
    },
  },
  'm11-embed-full-audit-bundle': {
    title: '单文件审计包：事件 + 证书 + 回执 + 整包签名可离线复核，事件篡改检出',
    run() {
      const test = read('tests/contract/embedOneCall.test.ts');
      const embed = readBootstrap();
      const api = read('docs/API.md');
      const ok =
        test.includes('m11-embed-full-audit-bundle') &&
        test.includes('AuditBundles.verify') &&
        embed.includes('AuditBundles.build') &&
        embed.includes('AuditBundles.sign') &&
        embed.includes('AuditBundles.digest') &&
        embed.includes('exportAuditBundle') &&
        api.includes('单文件审计包');
      return {
        ok,
        detail: `test=${String(test.includes('m11-embed-full-audit-bundle'))} export=${String(embed.includes('exportAuditBundle'))} verify=${String(test.includes('AuditBundles.verify'))}`,
      };
    },
  },
  'm12-arch-graph': {
    title: '架构机检：运行时图无环 + 跨层边合法 + ARCHITECTURE 快照一致（arch:check 并入 verify）',
    run() {
      const r = runScript(['archCheck.ts']);
      if (r.status !== 0) throw new Error(spawnFailure('arch:check', r));
      const doc = read('docs/ARCHITECTURE.md');
      const verify = typeof pkg.scripts?.verify === 'string' ? pkg.scripts.verify : '';
      const ok =
        doc.includes('<!-- arch:report:start -->') &&
        doc.includes('<!-- arch:report:end -->') &&
        verify.includes('npm run arch:check') &&
        exists('scripts/archCheck.ts');
      return { ok, detail: (r.stdout || '').trim().split('\n').at(-1) ?? 'arch:check OK' };
    },
  },
  'm12-math-invariants': {
    title:
      '数学不变量：tests/property ≥4 文件 / ≥12 属性，docs/MATH.md 覆盖矩阵在位（确定性 seed 可复现）',
    run() {
      const files = walk('tests/property', '.test.ts');
      let cases = 0;
      for (const file of files) cases += (read(file).match(/^\s*test\s*\(/gm) ?? []).length;
      const harness = exists('tests/property/harness.ts');
      const doc = exists('docs/MATH.md') ? read('docs/MATH.md') : '';
      const ok =
        files.length >= 4 &&
        cases >= 12 &&
        harness &&
        doc.includes('## 2. 覆盖矩阵') &&
        doc.includes('## 5. 怎么加一条属性');
      return {
        ok,
        detail: `${files.length} 文件 / ${cases} 属性 / harness=${String(harness)} / math.md=${String(doc !== '')}`,
      };
    },
  },
  'm13-math-expansion': {
    title:
      '数学覆盖二期：属性测试 ≥8 文件 / ≥28 属性，覆盖调度/估算/覆盖率/回执并发，MATH 矩阵同步',
    run() {
      const files = walk('tests/property', '.test.ts');
      let cases = 0;
      for (const file of files) cases += (read(file).match(/^\s*test\s*\(/gm) ?? []).length;
      const doc = exists('docs/MATH.md') ? read('docs/MATH.md') : '';
      const need = [
        'fairScheduler.property.test.ts',
        'tokenEstimator.property.test.ts',
        'rewardCoverage.property.test.ts',
        'receiptsConcurrency.property.test.ts',
      ];
      const covered = need.filter((name) => doc.includes(name)).length;
      const ok = files.length >= 8 && cases >= 28 && covered === need.length;
      return {
        ok,
        detail: `${files.length} 文件 / ${cases} 属性 / 矩阵覆盖 ${covered}/${need.length}`,
      };
    },
  },
  'm14-execution-certificate': {
    title:
      '执行证书：事件 Merkle/包含证明/回执绑定/签名复核 + 研究底稿与 receipts 导出（判据同行）',
    run() {
      const receipts = read('src/kernel/receipts/executionCertificate.ts');
      const contractTest = read('tests/contract/executionCertificate.test.ts');
      const propertyTest = exists('tests/property/merkleCertificate.property.test.ts')
        ? read('tests/property/merkleCertificate.property.test.ts')
        : '';
      const research = exists('docs/RESEARCH-2026-11B.md') ? read('docs/RESEARCH-2026-11B.md') : '';
      const math = exists('docs/MATH.md') ? read('docs/MATH.md') : '';
      const ok =
        receipts.includes('ExecutionCertificates') &&
        receipts.includes('EventMerkle') &&
        receipts.includes('EventMerkle') &&
        contractTest.includes('m14-certificate-root') &&
        contractTest.includes('m14-certificate-signature') &&
        contractTest.includes('m14-certificate-inclusion') &&
        propertyTest.includes('math.merkle') &&
        research.includes('## 2. 构造') &&
        research.includes('## 3. 安全论证') &&
        math.includes('executionCertificate.ts');
      return {
        ok,
        detail: `exports=${String(receipts.includes('ExecutionCertificates'))} contract=${String(contractTest.includes('m14-certificate-root'))} property=${String(propertyTest !== '')} research=${String(research !== '')}`,
      };
    },
  },
  'm15-execution-graph': {
    title: '执行图谱系：节点证书/委派锚定/单根无环/图签名（契约+属性判据同行）',
    run() {
      const receipts = read('src/kernel/receipts/executionGraph.ts');
      const contractTest = read('tests/contract/executionGraph.test.ts');
      const propertyTest = exists('tests/property/executionGraph.property.test.ts')
        ? read('tests/property/executionGraph.property.test.ts')
        : '';
      const research = exists('docs/RESEARCH-2026-11B.md') ? read('docs/RESEARCH-2026-11B.md') : '';
      const math = exists('docs/MATH.md') ? read('docs/MATH.md') : '';
      const ok =
        receipts.includes('ExecutionGraphs') &&
        receipts.includes('EventMerkle') &&
        contractTest.includes('m15-graph-tree') &&
        contractTest.includes('m15-graph-tamper') &&
        contractTest.includes('m15-graph-structure') &&
        contractTest.includes('m15-graph-signature') &&
        propertyTest.includes('math.graph') &&
        research.includes('## 8. 延伸') &&
        math.includes('executionGraph.ts');
      return {
        ok,
        detail: `exports=${String(receipts.includes('ExecutionGraphs'))} contract=${String(contractTest.includes('m15-graph-tree'))} property=${String(propertyTest !== '')}`,
      };
    },
  },
  'm16-audit-bundle': {
    title: '审计包：事件证书/回执链/执行图/整包签名一次复核 + 离线 CLI（契约判据同行）',
    run() {
      const receipts = read('src/kernel/receipts/auditBundle.ts');
      const contractTest = read('tests/contract/auditBundle.test.ts');
      const cli = exists('scripts/verifyBundle.ts');
      const research = exists('docs/RESEARCH-2026-11B.md') ? read('docs/RESEARCH-2026-11B.md') : '';
      const ok =
        receipts.includes('public static build') &&
        receipts.includes('public static verify') &&
        receipts.includes('public static digest') &&
        contractTest.includes('m16-bundle-roundtrip') &&
        contractTest.includes('m16-bundle-tamper') &&
        contractTest.includes('m16-bundle-graph') &&
        contractTest.includes('m16-bundle-signature') &&
        cli &&
        research.includes('## 9. 交付形态');
      return {
        ok,
        detail: `exports=${String(receipts.includes('public static build'))} contract=${String(contractTest.includes('m16-bundle-roundtrip'))} cli=${String(cli)}`,
      };
    },
  },
  'm17-runtime-audit-bundle': {
    title: '运行时审计包闭环：exportAuditBundle 产出 bundle/trust/digest + 多会话同链复核',
    run() {
      const kernel = readBootstrap();
      const embedTest = read('tests/contract/embedOneCall.test.ts');
      const ok =
        kernel.includes('exportAuditBundle(') &&
        kernel.includes('bundle.json') &&
        kernel.includes('trust.json') &&
        kernel.includes('digest.txt') &&
        embedTest.includes('m11-embed-full-audit-bundle') &&
        embedTest.includes('m11-embed-full-audit-bundle-multi') &&
        embedTest.includes('AuditBundles.verify');
      return {
        ok,
        detail: `export=${String(kernel.includes('exportAuditBundle('))} single=${String(embedTest.includes('m11-embed-full-audit-bundle'))} multi=${String(embedTest.includes('m11-embed-full-audit-bundle-multi'))}`,
      };
    },
  },
  'm18-selective-disclosure': {
    title: '选择性披露：DisclosurePacks.build/verify 最小披露仍可验 + 内核导出 + CLI',
    run() {
      const receipts = read('src/kernel/receipts/disclosurePack.ts');
      const kernel = readBootstrap();
      const contractTest = read('tests/contract/disclosurePack.test.ts');
      const embedTest = read('tests/contract/embedOneCall.test.ts');
      const cli = read('scripts/verifyBundle.ts');
      const math = exists('docs/MATH.md') ? read('docs/MATH.md') : '';
      const ok =
        receipts.includes('public static build') &&
        receipts.includes('public static verify') &&
        kernel.includes('exportDisclosurePack(') &&
        contractTest.includes('m18-disclosure-roundtrip') &&
        contractTest.includes('m18-disclosure-minimal') &&
        contractTest.includes('m18-disclosure-tamper') &&
        contractTest.includes('m18-disclosure-receipts') &&
        contractTest.includes('m18-disclosure-signature') &&
        embedTest.includes('m11-embed-disclosure-pack') &&
        cli.includes('disclosure-pack') &&
        math.includes('disclosurePack.ts');
      return {
        ok,
        detail: `exports=${String(receipts.includes('public static build'))} kernel=${String(kernel.includes('exportDisclosurePack('))} contract=${String(contractTest.includes('m18-disclosure-roundtrip'))} embed=${String(embedTest.includes('m11-embed-disclosure-pack'))} cli=${String(cli.includes('disclosure-pack'))} math=${String(math.includes('disclosurePack.ts'))}`,
      };
    },
  },
  'm19-loop-resilience': {
    title: '核心循环韧性：重试/熔断默认开 + 步级恢复 + 过载降级装配 + 毒工具反馈 + 工具看门狗 + 回归网',
    run() {
      const configBuilder = read('src/kernel/config/configBuilder.ts');
      const configContract = read('src/contracts/ports/config/omniHarnessConfig.ts');
      const factory = read('src/kernel/config/configFactory.ts');
      const agent = read('src/kernel/core/agent.ts');
      const assembler = read('src/kernel/core/agentStepAssembler.ts');
      const turnRunner = read('src/kernel/core/turnRunner.ts');
      const executor = read('src/kernel/core/stepToolExecutor.ts');
      const execution = read('src/kernel/core/loop/toolExecutionGuard.ts');
      const poisonTracker = read('src/kernel/core/loop/poisonToolTracker.ts');
      const contextBuilder = read('src/kernel/core/stepContextBuilder.ts');
      const auditTest = read('tests/unit/agentLoopAudit.test.ts');
      const harnessTexts = read('defaults/harness-texts.json');
      const resilienceTest = read('tests/unit/loopResilience.test.ts');
      const fallbackWired =
        factory.includes('fallbackModel: partial.fallbackModel') &&
        assembler.includes('fallbackModel: deps.runtime.config.fallbackModel');
      const watchdogWired =
        configContract.includes('toolCallTimeoutMs') &&
        factory.includes('toolCallTimeoutMs: partial.toolCallTimeoutMs') &&
        assembler.includes('toolCallTimeoutMs: deps.runtime.config.toolCallTimeoutMs') &&
        execution.includes('raceDeadline');
      const ok =
        // M19-a：重试与熔断默认开（显式 false 才关）
        configBuilder.includes('modelRetry !== false') &&
        configBuilder.includes('modelCircuitBreaker !== false') &&
        // M19-b：步级可重试恢复（回合内限额重试；文案在 defaults/harness-texts.json#runtime）
        turnRunner.includes('MAX_STEP_RETRIES') &&
        turnRunner.includes("runtime('stepRetryNotice'") &&
        harnessTexts.includes('stepRetryNotice') &&
        auditTest.includes('G2. 步级重试超限') &&
        // M19-c：过载降级装配（死代码接通）
        fallbackWired &&
        auditTest.includes('H. M19-c') &&
        // M19-d：毒工具结构化反馈
        poisonTracker.includes('THRESHOLD = 3') &&
        executor.includes('poisonToolNotices') &&
        contextBuilder.includes('notices') &&
        auditTest.includes('I. M19-d') &&
        // M19-e：工具看门狗
        watchdogWired &&
        auditTest.includes('J. M19-e') &&
        // M19-f：三类安全关键件的专属回归网（LoopGuard/Scheduler/RetryingModel）
        resilienceTest.includes('loopGuard.exact-repeat') &&
        resilienceTest.includes('toolScheduler：读批真并行') &&
        resilienceTest.includes('retryingModel');
      return {
        ok,
        detail: `default-on=${String(configBuilder.includes('modelRetry !== false'))} step-retry=${String(turnRunner.includes('MAX_STEP_RETRIES'))} fallback=${String(fallbackWired)} poison=${String(executor.includes('poisonToolNotices'))} watchdog=${String(watchdogWired)} net=${String(resilienceTest.includes('loopGuard.exact-repeat'))}`,
      };
    },
  },
  'm20-audit-delivery': {
    title: '审计交付编码：gzip 压缩 + 口令加密（scrypt/AES-256-GCM）+ 分片 manifest + 运行时/CLI 接通',
    run() {
      const delivery = read('src/kernel/receipts/auditDelivery.ts');
      const barrel = read('src/receipts.ts');
      const kernel = readBootstrap();
      const cli = read('scripts/verifyBundle.ts');
      const contractTest = read('tests/contract/auditDelivery.test.ts');
      const embedTest = read('tests/contract/embedOneCall.test.ts');
      const ok =
        delivery.includes('gzipSync') &&
        delivery.includes('scryptSync') &&
        delivery.includes('aes-256-gcm') &&
        delivery.includes("kind: 'audit-delivery'") &&
        delivery.includes('AUDIT_DELIVERY_PART_MISMATCH') &&
        delivery.includes('AUDIT_DELIVERY_AUTH_FAILED') &&
        barrel.includes('AuditDeliveries') &&
        kernel.includes('delivery?: AuditDeliveryOptions') &&
        kernel.includes("'manifest.json'") &&
        cli.includes('audit-delivery') &&
        cli.includes('--passphrase=') &&
        contractTest.includes('m20-delivery-roundtrip') &&
        contractTest.includes('m20-delivery-tamper') &&
        contractTest.includes('m20-delivery-auth') &&
        contractTest.includes('m20-delivery-compression') &&
        contractTest.includes('m20-delivery-cli') &&
        embedTest.includes('m20-embed-audit-delivery');
      return {
        ok,
        detail: `encode=${String(delivery.includes('gzipSync'))} kdf=${String(delivery.includes('scryptSync'))} runtime=${String(kernel.includes("'manifest.json'"))} cli=${String(cli.includes('audit-delivery'))} contract=${String(contractTest.includes('m20-delivery-roundtrip'))} embed=${String(embedTest.includes('m20-embed-audit-delivery'))}`,
      };
    },
  },
  'm21-explicit-exports': {
    title: '迁移桥显式化：exports 无通配、每条深路径导出指向存在的 dist 文件',
    run() {
      const pkg = JSON.parse(read('package.json'));
      const exportsMap = pkg.exports ?? {};
      const hasWildcard = Object.keys(exportsMap).some((key) => key.includes('*') && key !== './package.json');
      let checked = 0;
      let missing = 0;
      for (const [key, value] of Object.entries(exportsMap as Record<string, string | { default?: string }>)) {
        if (key.includes('*')) continue;
        const target = typeof value === 'string' ? value : value?.default;
        if (typeof target !== 'string' || !target.startsWith('./dist/')) continue;
        checked += 1;
        if (!exists(target.slice(2))) missing += 1;
      }
      return {
        ok: !hasWildcard && checked > 0 && missing === 0,
        detail: `wildcard=${String(hasWildcard)} entries=${String(checked)} missing=${String(missing)}`,
      };
    },
  },
  'm21-generator-source': {
    title: '域生成器解析源对齐内核承诺清单（app 侧：解析优先 exports 清单 + 回退黄标 + 生成物一致）',
    manual: true,
  },
  'm22-eval': {
    title: 'M22 eval 域迁回：口径库四模块在位 + 单元判据 + 执行入口 scripts/eval/longTasks.ts',
    run() {
      const files = [
        'src/kernel/eval/abMetrics.ts',
        'src/kernel/eval/longMemEval.ts',
        'src/kernel/eval/longTaskCatalog.ts',
        'src/kernel/eval/tracePatchPlanner.ts',
      ];
      const missing = files.filter((file) => !exists(file));
      if (missing.length > 0) return { ok: false, detail: `缺 ${missing.join(', ')}` };
      const test = read('tests/unit/evalDomain.test.ts');
      const runner = exists('scripts/eval/longTasks.ts');
      return {
        ok: runner
          && test.includes('AbMetrics')
          && test.includes('LongMemEval')
          && test.includes('LongTaskCatalog')
          && test.includes('TracePatchPlanner'),
        detail: `runner=${String(runner)}；判据需覆盖 AbMetrics/LongMemEval/LongTaskCatalog/TracePatchPlanner`,
      };
    },
  },
  'm22-media': {
    title: 'M22 media 域迁回：契约/解码栈/适配器/工具/装配十锚点在位，view_media 入 toolNames 且有判据',
    run() {
      const files = [
        'src/contracts/ports/media/mediaStack.ts',
        'src/contracts/errors/mediaFormatError.ts',
        'src/kernel/media/gifDecoder.ts',
        'src/kernel/media/pngEncoder.ts',
        'src/kernel/media/mediaSniffer.ts',
        'src/kernel/adapters/media/gifFrameExtractor.ts',
        'src/kernel/adapters/media/ffmpegFrameExtractor.ts',
        'src/kernel/adapters/tool/media/viewMediaTool.ts',
        'src/kernel/adapters/tool/media/viewImageTool.ts',
        'src/kernel/config/mediaStackAssembler.ts',
      ];
      const missing = files.filter((file) => !exists(file));
      if (missing.length > 0) return { ok: false, detail: `缺 ${missing.join(', ')}` };
      const names = read('src/contracts/ports/tool/toolNames.ts');
      const registry = read('src/kernel/config/configToolRegistry.ts');
      const test = read('tests/unit/mediaDomain.test.ts');
      return {
        ok: names.includes("'view_media'")
          && registry.includes('ViewMediaTool')
          && test.includes('GifDecoder')
          && test.includes('MediaSniffer'),
        detail: '十锚点在位 + toolNames/view_media + 注册接线 + 判据覆盖 GifDecoder/MediaSniffer',
      };
    },
  },
  'm22-plugin': {
    title: 'M22 plugin 域迁回：契约/管理器/权限门禁/包分级/worker 十锚点在位 + configFactory 装配缝 + 判据',
    run() {
      const files = [
        'src/contracts/ports/plugin/plugin.ts',
        'src/contracts/ports/plugin/pluginManifest.ts',
        'src/kernel/plugin/pluginManager.ts',
        'src/kernel/plugin/pluginLoader.ts',
        'src/kernel/plugin/pluginRegistry.ts',
        'src/kernel/plugin/permissionGate.ts',
        'src/kernel/plugin/packGrader.ts',
        'src/kernel/plugin/sandbox.ts',
        'src/kernel/plugin/worker/pluginWorkerSupervisor.ts',
        'src/kernel/plugin/worker/pluginWorkerMain.mjs',
      ];
      const missing = files.filter((file) => !exists(file));
      if (missing.length > 0) return { ok: false, detail: `缺 ${missing.join(', ')}` };
      const factory = read('src/kernel/config/configFactory.ts');
      const test = read('tests/unit/pluginDomain.test.ts');
      return {
        ok: factory.includes('PluginStackAssembler')
          && test.includes('PluginManager')
          && test.includes('PermissionGate')
          && test.includes('PackGrader'),
        detail: '十锚点在位 + configFactory 装 PluginStackAssembler + 判据覆盖 PluginManager/PermissionGate/PackGrader',
      };
    },
  },
  'm23-ssrf-wired': {
    title: 'M23 ssrfPolicy 接线：组合根解析进 seed、web_fetch 两处 check 带 ssrf options、判据在位',
    run() {
      const seedType = read('src/contracts/ports/config/subagentPortSeed.ts');
      const factory = read('src/kernel/config/configFactory.ts');
      const fetchTool = read('src/kernel/adapters/tool/web/webFetchTool.ts');
      const registry = read('src/kernel/config/configToolRegistry.ts');
      let test = '';
      try {
        test = read('tests/unit/ssrfWiring.test.ts');
      } catch {
        return { ok: false, detail: '缺 tests/unit/ssrfWiring.test.ts' };
      }
      const ok =
        seedType.includes('ssrf')
        && factory.includes('resolveSsrfPolicy')
        && registry.includes('ssrf')
        && fetchTool.includes('ssrf')
        && (fetchTool.match(/EgressPolicy\.check/g) ?? []).length >= 2
        && test.includes('resolveSsrfPolicy')
        && test.includes('policy');
      return {
        ok,
        detail: '解析→seed→工具 check 全链 + 判据（断线路径见 M23 节）',
      };
    },
  },
  'm23-plugin-capabilities': {
    title: 'M23 plugin 端到端 + capabilities 真实：OmniKernel.create 触发装载、三栈入能力清单、plugin/capability 入透传',
    run() {
      const boot = readBootstrap();
      const factory = read('src/kernel/config/configFactory.ts');
      let test = '';
      try {
        test = read('tests/unit/pluginWiring.test.ts');
      } catch {
        return { ok: false, detail: '缺 tests/unit/pluginWiring.test.ts' };
      }
      const ok =
        boot.includes('loadInstalled')
        && boot.includes('mediaStack')
        && boot.includes('pluginStack')
        && boot.includes('capabilityStack')
        && factory.includes('plugin: partial.plugin')
        && factory.includes('capability: partial.capability')
        && test.includes('loadInstalled')
        && test.includes('mediaStack');
      return {
        ok,
        detail: 'OmniKernel.create 装载触发 + capabilities 三栈 + passthroughSections 两段 + 判据',
      };
    },
  },
  'm23-toolface-consistency': {
    title: 'M23 工具面一致性：toolNames 判据补承诺、loopGuard 口径收敛、spillMaxRings 清偿、注释账实差',
    run() {
      let namesTest = '';
      try {
        namesTest = read('tests/unit/toolNames.test.ts');
      } catch {
        return { ok: false, detail: '缺 tests/unit/toolNames.test.ts（toolNames.ts 头注承诺的判据）' };
      }
      const loopGuard = read('src/kernel/core/loop/loopGuard.ts');
      const registry = read('src/kernel/config/configToolRegistry.ts');
      const config = read('src/contracts/ports/config/omniHarnessConfig.ts');
      const ok =
        namesTest.includes('TOOL_NAMES')
        && namesTest.includes('defaultTools')
        && loopGuard.includes('TOOL_NAMES')
        && !config.includes('spillMaxRings')
        && !registry.includes('默认 31 个');
      return {
        ok,
        detail: 'toolNames 三断言判据 + loopGuard 收敛 TOOL_NAMES + spillMaxRings 清偿 + 注释账实差归零',
      };
    },
  },
  'm24-fixtures-rebuilt': {
    title: 'M24 长任务 fixture 重建：20 个任务定义在位且自检全绿（参考解过机械验收）',
    run() {
      const tasksDir = join(ROOT, 'scripts', 'eval', 'long-tasks', 'tasks');
      let count = 0;
      try {
        count = readdirSync(tasksDir).filter((f) => f.endsWith('.json')).length;
      } catch {
        return { ok: false, detail: '任务目录不存在' };
      }
      if (count < 20) return { ok: false, detail: "任务定义仅 " + String(count) + " 个（需 ≥20）" };
      const run = runScript(['eval', 'longTasks.ts'], ['--self-check'], { timeout: 300_000 });
      const spawnNote =
        run.status === 0 && run.error === undefined
          ? ''
          : `；${spawnFailure('scripts/eval/longTasks.ts', run)}`;
      let okFlag = false;
      let failedDetail = '';
      try {
        const report = JSON.parse(run.stdout);
        okFlag = report.ok === true;
        if (Array.isArray(report.items)) {
          failedDetail = report.items
            .filter((item) => item.ok !== true)
            .slice(0, 3)
            .map((item) => `${String(item.id)}: ${String(item.detail)}`)
            .join(' | ');
        }
      } catch {}
      return {
        ok: okFlag && run.status === 0,
        detail:
          '任务 ' +
          String(count) +
          ' 个；自检 exit=' +
          String(run.status) +
          '（ok=' +
          String(okFlag) +
          '）' +
          (failedDetail === '' ? '' : `；${failedDetail}`) +
          spawnNote,
      };
    },
  },
  'm24-drift-cleaned': {
    title: 'M24 消费侧字面量漂移清偿：四文件策略表全部引用 TOOL_NAMES',
    run() {
      const files = [
        'src/kernel/context/toolResultSpiller.ts',
        'src/kernel/security/provenanceTracker.ts',
        'src/kernel/subagent/subagentTypes.ts',
        'src/protocols/acp/acpQuestionUplink.ts',
      ];
      for (const file of files) {
        if (!read(file).includes('TOOL_NAMES')) {
          return { ok: false, detail: file + ' 未收敛到 TOOL_NAMES' };
        }
      }
      return { ok: true, detail: '四文件全部引用 TOOL_NAMES 单一来源' };
    },
  },
  'm24-docs-truth': {
    title: 'M24 文档账实：README 快速开始用真实符号 OmniKernel.create',
    run() {
      const readme = read('README.md');
      const ok = readme.includes('OmniKernel.create') && !readme.includes('await createOmniKernel(');
      return {
        ok,
        detail: ok ? 'README 符号与代码一致' : 'README 仍引用不存在的 createOmniKernel 符号',
      };
    },
  },
  'm26-shadow-clearing': {
    title: 'M26 影子清偿前置：rpc/transport 四件套入承诺闭包（内核自有实现，应用副本可退役）',
    run() {
      const pkg = JSON.parse(read('package.json'));
      const specs = [
        'kernel/rpc/jsonRpc.js',
        'kernel/transport/lineTransport.js',
        'kernel/transport/wsFrameCodec.js',
        'kernel/transport/wsConnection.js',
      ];
      const missing = specs.filter((spec) => {
        const target = pkg.exports?.[`./${spec}`];
        const path = typeof target === 'string' ? target : target?.default;
        return typeof path !== 'string' || !exists(path.slice(2));
      });
      return {
        ok: missing.length === 0,
        detail: missing.length === 0 ? '四条深路径承诺在位且 dist 产物存在' : `缺 ${missing.join(', ')}`,
      };
    },
  },
  'm26-adapters': {
    title: 'M26 适配器补全族迁回：approval ask/plan/guardian/builtinRules + escalation ask/auto + event composite + kv 三件 + 判据',
    run() {
      const files = [
        'src/kernel/adapters/approval/askApproval.ts',
        'src/kernel/adapters/approval/planApproval.ts',
        'src/kernel/adapters/approval/guardianApproval.ts',
        'src/kernel/adapters/approval/builtinApprovalRules.ts',
        'src/kernel/adapters/escalation/askEscalation.ts',
        'src/kernel/adapters/escalation/autoEscalation.ts',
        'src/kernel/adapters/event/compositeEventPort.ts',
        'src/kernel/adapters/kv/memoryKv.ts',
        'src/kernel/adapters/kv/jsonFileKv.ts',
        'src/kernel/adapters/kv/sqliteKv.ts',
      ];
      const missing = files.filter((file) => !exists(file));
      if (missing.length > 0) return { ok: false, detail: `缺 ${missing.join(', ')}` };
      const test = read('tests/unit/adapterCompletions.test.ts');
      return {
        ok: test.includes('AskApproval')
          && test.includes('AskEscalation')
          && test.includes('CompositeEventPort')
          && test.includes('MemoryKv'),
        detail: '十锚点在位 + 判据覆盖 AskApproval/AskEscalation/CompositeEventPort/MemoryKv',
      };
    },
  },
  'm26-vault': {
    title: 'M26 vault 族迁回：VaultPort 契约 + cryptoVault/envVault 实现 + credentialResolver + 判据',
    run() {
      const files = [
        'src/contracts/ports/memory/vault.ts',
        'src/kernel/adapters/vault/cryptoVault.ts',
        'src/kernel/adapters/vault/envVault.ts',
        'src/kernel/config/credentialResolver.ts',
      ];
      const missing = files.filter((file) => !exists(file));
      if (missing.length > 0) return { ok: false, detail: `缺 ${missing.join(', ')}` };
      const test = read('tests/unit/adapterCompletions.test.ts');
      return {
        ok: test.includes('CryptoVault') && test.includes('EnvVault'),
        detail: '四锚点在位 + 判据覆盖 CryptoVault/EnvVault',
      };
    },
  },
  'm26-trace': {
    title: 'M26 trace 自省族迁回：只读自省契约 + 只读 trace/会话事件读取器 + 判据',
    run() {
      const files = [
        'src/contracts/ports/telemetry/traceIntrospection.ts',
        'src/kernel/adapters/telemetry/readonlyTraceReader.ts',
        'src/kernel/adapters/telemetry/sessionEventReader.ts',
      ];
      const missing = files.filter((file) => !exists(file));
      if (missing.length > 0) return { ok: false, detail: `缺 ${missing.join(', ')}` };
      const test = read('tests/unit/adapterCompletions.test.ts');
      return {
        ok: test.includes('ReadonlyTraceReader') && test.includes('SessionEventReader'),
        detail: '三锚点在位 + 判据覆盖 ReadonlyTraceReader/SessionEventReader',
      };
    },
  },
  'm26-util-completion': {
    title: 'M26 util/config 补全族迁回：retry/jsonObjectFile/localDay/mimeType/portablePath/quantileSketch/configRebase + 判据',
    run() {
      const files = [
        'src/kernel/util/concurrency/retry.ts',
        'src/kernel/util/jsonObjectFile.ts',
        'src/kernel/util/localDay.ts',
        'src/kernel/util/mimeType.ts',
        'src/kernel/util/portablePath.ts',
        'src/kernel/util/quantileSketch.ts',
        'src/kernel/config/configRebase.ts',
      ];
      const missing = files.filter((file) => !exists(file));
      if (missing.length > 0) return { ok: false, detail: `缺 ${missing.join(', ')}` };
      const test = read('tests/unit/adapterCompletions.test.ts');
      return {
        ok: test.includes('Retry') && test.includes('QuantileSketch') && test.includes('ConfigRebase'),
        detail: '七锚点在位 + 判据覆盖 Retry/QuantileSketch/ConfigRebase',
      };
    },
  },
  'm26-skill-asset': {
    title: 'M26 skill 签名 + asset 编解码/安装器迁回：skillManifestSigner + assetPackCodec/assetPackInstaller + 判据',
    run() {
      const files = [
        'src/kernel/skill/skillManifestSigner.ts',
        'src/kernel/asset/assetPackCodec.ts',
        'src/kernel/asset/assetPackInstaller.ts',
      ];
      const missing = files.filter((file) => !exists(file));
      if (missing.length > 0) return { ok: false, detail: `缺 ${missing.join(', ')}` };
      const test = read('tests/unit/adapterCompletions.test.ts');
      return {
        ok: test.includes('SkillManifestSigner') && test.includes('AssetPackCodec'),
        detail: '三锚点在位 + 判据覆盖 SkillManifestSigner/AssetPackCodec',
      };
    },
  },
  'm26-steering-cache': {
    title: 'M26 核心循环/观测补全收编：interjectionClassifier + cacheHitRateWatch/cacheMissAttributionAnalyst + 判据',
    run() {
      const files = [
        'src/kernel/core/steering/interjectionClassifier.ts',
        'src/kernel/observability/cacheHitRateWatch.ts',
        'src/kernel/observability/cacheMissAttributionAnalyst.ts',
      ];
      const missing = files.filter((file) => !exists(file));
      if (missing.length > 0) return { ok: false, detail: `缺 ${missing.join(', ')}` };
      const test = read('tests/unit/adapterCompletions.test.ts');
      return {
        ok: test.includes('InterjectionClassifier')
          && test.includes('CacheHitRateWatch')
          && test.includes('CacheMissAttributionAnalyst'),
        detail: '三锚点在位 + 判据覆盖 InterjectionClassifier/CacheHitRateWatch/CacheMissAttributionAnalyst',
      };
    },
  },
  'm27-sdk-client': {
    title: 'M27 SDK 客户端族重审迁入：SdkSocket 契约 + SdkClient（rpc 客户端半边）+ WebSocketSdkSocket + 判据',
    run() {
      const files = [
        'src/contracts/ports/server/sdkSocket.ts',
        'src/kernel/rpc/sdkClient.ts',
        'src/kernel/transport/webSocketSdkSocket.ts',
      ];
      const missing = files.filter((file) => !exists(file));
      if (missing.length > 0) return { ok: false, detail: `缺 ${missing.join(', ')}` };
      const test = read('tests/unit/sdkAndSecrets.test.ts');
      return {
        ok: test.includes('SdkClient') && test.includes('WebSocketSdkSocket'),
        detail: '三锚点在位 + 判据覆盖 SdkClient/WebSocketSdkSocket',
      };
    },
  },
  'm27-secret-redactor': {
    title: 'M27 凭据打码单一事实源：SecretRedactor（递归打码 + maskKey）在位 + 判据',
    run() {
      if (!exists('src/kernel/util/secretRedactor.ts')) {
        return { ok: false, detail: '缺 src/kernel/util/secretRedactor.ts' };
      }
      const test = read('tests/unit/sdkAndSecrets.test.ts');
      return {
        ok: test.includes('SecretRedactor') && test.includes('maskKey'),
        detail: '锚点在位 + 判据覆盖 SecretRedactor（redact/maskKey）',
      };
    },
  },
  'm27-alpha12': {
    title: 'M27 alpha.12 发版：package.json 版本 ≥ alpha.12 且 CHANGELOG 含该版本段（M26+M27 内容入版）',
    run() {
      const pkg = JSON.parse(read('package.json'));
      const changelog = read('CHANGELOG.md');
      // 历史发版门：版本号随后续里程碑前进（alpha.13…），只要求「不早于 alpha.12」。
      const numeric = (v: string) => v.split('.').map((part: string) => Number.parseInt(part, 10) || 0);
      const atLeast = (current, baseline) => {
        const a = numeric(current);
        const b = numeric(baseline);
        for (let i = 0; i < Math.max(a.length, b.length); i++) {
          const diff = (a[i] ?? 0) - (b[i] ?? 0);
          if (diff !== 0) return diff > 0;
        }
        return true;
      };
      const ok = atLeast(pkg.version, '0.1.0-alpha.12') && changelog.includes('## 0.1.0-alpha.12');
      return {
        ok,
        detail: ok ? '版本 ≥ alpha.12 且 CHANGELOG 段在位' : `version=${String(pkg.version)}`,
      };
    },
  },
  'm27-compat-zero': {
    title: 'M27 兼容层清零（跨仓人工判据）：应用 kernel-compat 目录删除 + 影子退役 + 全量回归绿',
    manual: true,
  },
  'm28-interjection-config': {
    title: 'M28 插话词表配置化：defaults/interjection.json + InterjectionLexicon 解析器 + omniharness.json interjection 段 + 判据',
    run() {
      const files = [
        'defaults/interjection.json',
        'src/kernel/core/steering/interjectionLexicon.ts',
        'src/kernel/config/interjectionConfigValidator.ts',
        'src/contracts/ports/config/interjectionConfig.ts',
      ];
      const missing = files.filter((file) => !exists(file));
      if (missing.length > 0) return { ok: false, detail: `缺 ${missing.join(', ')}` };
      const test = read('tests/unit/interjectionConfig.test.ts');
      const classifier = read('src/kernel/core/steering/interjectionClassifier.ts');
      return {
        ok: test.includes('InterjectionLexicon')
          && test.includes('反硬编码守卫')
          && test.includes('ConfigFactory.build')
          && classifier.includes('defaultInterjectionLexicon'),
        detail:
          '四锚点在位 + 判据覆盖逐字钉住/fail-closed/覆盖语义/透传接线/反硬编码 + 判定器走词表注入',
      };
    },
  },
  'm29-jcs-audit': {
    title: 'M29 审计 canonical 单一真源：Jcs 深度护栏（MAX_DEPTH=64）+ 审计语义逐字 golden + fail-closed 矩阵 + exports 承诺',
    run() {
      const jcs = read('src/kernel/receipts/jcs.ts');
      const pkg = JSON.parse(read('package.json'));
      const jcsExport = pkg.exports?.['./kernel/receipts/jcs.js'];
      const jcsPath = typeof jcsExport === 'string' ? jcsExport : jcsExport?.default;
      if (typeof jcsPath !== 'string' || !exists(jcsPath.slice(2))) {
        return { ok: false, detail: '缺 ./kernel/receipts/jcs.js 承诺条目或 dist 产物' };
      }
      if (!jcs.includes('MAX_DEPTH = 64')) {
        return { ok: false, detail: 'Jcs 缺 MAX_DEPTH=64 深度护栏' };
      }
      const test = read('tests/unit/jcsAuditAlignment.test.ts');
      return {
        ok: test.includes('逐字 golden')
          && test.includes('深度护栏')
          && test.includes('fail-closed 矩阵')
          && test.includes('链头稳定性'),
        detail: '护栏 + 承诺在位；判据覆盖逐字 golden/深度护栏/fail-closed/链头稳定性',
      };
    },
  },
  'm32-aat-records': {
    title: 'M32 AAT 记录：audit 事件类型 + AuditRecorder 链 + PolicySnapshot + 执行前 decision',
    run() {
      const files = [
        'src/contracts/ports/runtime/event/eventType.ts',
        'src/contracts/ports/receipts/auditRecord.ts',
        'src/contracts/ports/runtime/policySnapshot.ts',
        'src/kernel/receipts/auditRecorder.ts',
        'src/kernel/governance/policySnapshotBuilder.ts',
      ];
      const missing = files.filter((file) => !exists(file));
      if (missing.length > 0) return { ok: false, detail: `缺 ${missing.join(', ')}` };
      const eventType = read('src/contracts/ports/runtime/event/eventType.ts');
      const executor = read('src/kernel/core/stepToolExecutor.ts');
      const trail = read('src/kernel/core/loop/toolCallAuditTrail.ts');
      const agent = read('src/kernel/core/agent.ts');
      return {
        ok: eventType.includes("'audit'")
          && executor.includes('auditTrail')
          && trail.includes('recordDecision')
          && trail.includes('audit.append')
          && agent.includes('PolicySnapshotBuilder.build')
          && agent.includes('AuditRecorder.fromSink'),
        detail: 'audit 事件 + 链式记录器 + 策略快照 + 执行前决策均在位',
      };
    },
  },
  'm32-aat-export': {
    title: 'M32 AAT 导出/复核：AatExporter + kernel.exportAat + 离线复核判据',
    run() {
      const files = [
        'src/contracts/ports/receipts/aat.ts',
        'src/kernel/receipts/aatExporter.ts',
        'docs/AAT.md',
        'tests/contract/auditWiring.test.ts',
        'tests/unit/auditAat.test.ts',
      ];
      const missing = files.filter((file) => !exists(file));
      if (missing.length > 0) return { ok: false, detail: `缺 ${missing.join(', ')}` };
      const kernel = read('src/kernel/bootstrap/omniKernel.ts');
      const test = read('tests/contract/auditWiring.test.ts');
      return {
        ok: kernel.includes('async exportAat(')
          && kernel.includes('AatExporter.verify')
          && test.includes('exportAat')
          && read('tests/unit/auditAat.test.ts').includes('CHAIN_BROKEN'),
        detail: '导出/复核/篡改检出均在位',
      };
    },
  },
  'm32-aat-wiring': {
    title: 'M32 AAT 接线：一次接入缺省开启 + securityPosture 如实报告 + config 透传',
    run() {
      const assembler = read('src/kernel/bootstrap/omniKernelAssembler.ts');
      const config = read('src/kernel/config/configFactory.ts');
      const kernel = read('src/kernel/bootstrap/omniKernel.ts');
      const test = read('tests/contract/auditWiring.test.ts');
      return {
        ok: assembler.includes('auditRecords: configPart.auditRecords ?? true')
          && config.includes('auditRecords: partial.auditRecords')
          && kernel.includes('securityPosture')
          && test.includes('securityPosture'),
        detail: '缺省开 + 透传 + 姿势报告 + 判据同行',
      };
    },
  },
  'm33-cta-core': {
    title: 'M33 CTA：污点格（单调）+ 数据面 Merkle + 效果类 + CTA 信封签名/复核',
    run() {
      const files = [
        'src/contracts/ports/security/contextTaint.ts',
        'src/kernel/security/contextTaint.ts',
        'src/kernel/security/taintAttestationBuilder.ts',
        'tests/unit/contextTaint.test.ts',
        'docs/CTA.md',
      ];
      const missing = files.filter((file) => !exists(file));
      if (missing.length > 0) return { ok: false, detail: `缺 ${missing.join(', ')}` };
      const taint = read('src/kernel/security/contextTaint.ts');
      const test = read('tests/unit/contextTaint.test.ts');
      return {
        ok: taint.includes('UNTRUSTED_INGESTED')
          && taint.includes('merkleRoot')
          && taint.includes('effectClassOf')
          && test.includes('SIGNATURE_INVALID')
          && test.includes('EXPIRED'),
        detail: '污点/Merkle/效果类/签名篡改过期判据在位',
      };
    },
  },
  'm33-cta-wiring': {
    title: 'M33 CTA 接线：执行前 CTA 检查 + ctaMode 透传 + 缺省 shadow + enforce 判据',
    run() {
      const executor = read('src/kernel/core/stepToolExecutor.ts');
      const enforcer = read('src/kernel/core/loop/stepCtaEnforcer.ts');
      const assembler = read('src/kernel/bootstrap/omniKernelAssembler.ts');
      const test = read('tests/contract/auditWiring.test.ts');
      return {
        ok: executor.includes('this.cta.check')
          && enforcer.includes("kind: 'context_taint'")
          && enforcer.includes('validStepUpReceipt')
          && assembler.includes("ctaMode: configPart.ctaMode ?? 'shadow'")
          && test.includes('cta-enforce'),
        detail: '执行前检查 + 透传 + 缺省 shadow + enforce 判据同行',
      };
    },
  },
  'm34-effect-journal': {
    title: 'M34 效果日志：append-only / 分类 / 对账 / 坏行 fail-closed',
    run() {
      const files = [
        'src/contracts/ports/runtime/effectJournal.ts',
        'src/kernel/core/effectJournal.ts',
        'src/kernel/core/loop/stepEffectRecorder.ts',
        'tests/unit/effectJournal.test.ts',
        'docs/EFFECTS.md',
      ];
      const missing = files.filter((file) => !exists(file));
      if (missing.length > 0) return { ok: false, detail: `缺 ${missing.join(', ')}` };
      const journal = read('src/kernel/core/effectJournal.ts');
      const test = read('tests/unit/effectJournal.test.ts');
      return {
        ok: journal.includes('reconcile(')
          && journal.includes('retry-safe-idempotent')
          && journal.includes('EffectJournalError')
          && test.includes('retry_safe')
          && test.includes('坏行'),
        detail: 'intent/result + 对账 + 坏行判据在位',
      };
    },
  },
  'm34-effect-wiring': {
    title: 'M34 效果日志接线：执行前 begin / 结果 finish / resume 解释 / 一次接入缺省开',
    run() {
      const executor = read('src/kernel/core/stepToolExecutor.ts');
      const agent = read('src/kernel/core/agent.ts');
      const assembler = read('src/kernel/bootstrap/omniKernelAssembler.ts');
      const test = read('tests/contract/auditWiring.test.ts');
      return {
        ok: executor.includes('this.effects.begin')
          && executor.includes('this.effects.finish')
          && agent.includes('EffectJournal.open')
          && agent.includes('effectJournal?.explain')
          && assembler.includes('effectJournal: configPart.effectJournal ?? true')
          && test.includes("'effects'")
          && test.includes('"kind":"intent"'),
        detail: 'begin/finish + resume 解释 + 缺省开 + 落盘判据同行',
      };
    },
  },
  'm35-skills-spec': {
    title: 'M35 Agent Skills 规范字段：license/compatibility/metadata/allowed-tools 解析/序列化/往返',
    run() {
      const skill = read('src/contracts/ports/skill/skill.ts');
      const entry = read('src/contracts/ports/skill/skillEntry.ts');
      const codec = read('src/kernel/skill/skillMdCodec.ts');
      const test = read('tests/unit/skillMdCodec.test.ts');
      return {
        ok: skill.includes('allowedTools')
          && skill.includes('compatibility')
          && entry.includes('allowedTools')
          && codec.includes('allowed-tools')
          && codec.includes('metadataOfValue')
          && test.includes('Agent Skills 规范字段'),
        detail: '四字段解析/序列化 + 往返判据在位',
      };
    },
  },
  'm36-authorization': {
    title: 'M36 单次授权台账：issue/consume/复用/过期/坏行 fail-closed',
    run() {
      const files = [
        'src/contracts/ports/receipts/authorizationToken.ts',
        'src/kernel/receipts/authorizationLedger.ts',
        'src/kernel/core/loop/stepAuthorizationGate.ts',
        'tests/unit/authorizationLedger.test.ts',
        'docs/AAT.md',
      ];
      const missing = files.filter((file) => !exists(file));
      if (missing.length > 0) return { ok: false, detail: `缺 ${missing.join(', ')}` };
      const ledger = read('src/kernel/receipts/authorizationLedger.ts');
      const test = read('tests/unit/authorizationLedger.test.ts');
      return {
        ok: ledger.includes('consume(')
          && ledger.includes("code: 'REUSED'")
          && ledger.includes('AUTHORIZATION_LEDGER_INVALID')
          && test.includes('跨重启')
          && test.includes('坏行'),
        detail: 'issue/consume + 复用/坏行判据在位',
      };
    },
  },
  'm36-authorization-wiring': {
    title: 'M36 单次授权接线：allow 签发 / 执行前消费 / AAT authorization_id / 复用检出',
    run() {
      const executor = read('src/kernel/core/stepToolExecutor.ts');
      const gate = read('src/kernel/core/loop/stepAuthorizationGate.ts');
      const agent = read('src/kernel/core/agent.ts');
      const wiring = read('tests/contract/auditWiring.test.ts');
      const aat = read('tests/unit/auditAat.test.ts');
      return {
        ok: executor.includes('this.auth.authorize')
          && gate.includes('this.ledger.consume')
          && agent.includes('AuthorizationLedger.open')
          && wiring.includes('authorizationId')
          && aat.includes('AUTHORIZATION_REUSED'),
        detail: '签发/消费/导出/复用检出同行',
      };
    },
  },
  'm37-delegation-chain': {
    title: 'M37 可衰减委托链：签发/衰减/整链复核（scope/主体/过期/深度/签名）',
    run() {
      const files = [
        'src/contracts/ports/runtime/delegation.ts',
        'src/kernel/security/delegationChain.ts',
        'tests/unit/delegationChain.test.ts',
        'docs/DELEGATION.md',
      ];
      const missing = files.filter((file) => !exists(file));
      if (missing.length > 0) return { ok: false, detail: `缺 ${missing.join(', ')}` };
      const chain = read('src/kernel/security/delegationChain.ts');
      const test = read('tests/unit/delegationChain.test.ts');
      return {
        ok: chain.includes('verifyChain(')
          && chain.includes('SCOPE_ESCALATION')
          && chain.includes('PRINCIPAL_MISMATCH')
          && chain.includes('PARENT_HASH_MISMATCH')
          && test.includes('SCOPE_ESCALATION')
          && test.includes('PRINCIPAL_MISMATCH'),
        detail: '签发/衰减/整链复核 + 越权矩阵判据在位',
      };
    },
  },
  'm38-mcp-skills': {
    title: 'M38 MCP Skills：skills/list + skills/get + 能力声明（未注入不声明）',
    run() {
      const options = read('src/contracts/ports/mcp/mcpServerOptions.ts');
      const methods = read('src/protocols/mcp/mcpMethodService.ts');
      const test = read('tests/unit/mcpSkills.test.ts');
      return {
        ok: options.includes('skills?: SkillRegistryPort')
          && methods.includes('METHOD_SKILLS_LIST')
          && methods.includes('METHOD_SKILLS_GET')
          && methods.includes('EXTENSION_SKILLS')
          && test.includes('skills/list')
          && test.includes('未注入'),
        detail: 'list/get/能力声明 + 未注入不声明判据在位',
      };
    },
  },
  'm39-mcp-tasks': {
    title: 'M39 MCP Tasks：task handle + tasks/get/update/cancel + 能力声明',
    run() {
      const port = read('src/contracts/ports/mcp/mcpTaskPort.ts');
      const methods = read('src/protocols/mcp/mcpMethodService.ts');
      const test = read('tests/unit/mcpTasks.test.ts');
      return {
        ok: port.includes('McpTaskPort')
          && methods.includes('METHOD_TASKS_GET')
          && methods.includes('METHOD_TASKS_UPDATE')
          && methods.includes('METHOD_TASKS_CANCEL')
          && methods.includes('createTask')
          && test.includes('resultType')
          && test.includes('tasks/get'),
        detail: 'task handle + get/update/cancel + 能力声明判据在位',
      };
    },
  },
  'm40-memory-governance': {
    title: 'M40 记忆治理与可靠性回执：provenance/准入/墓碑 + 签名报告',
    run() {
      const files = [
        'src/kernel/adapters/memory/memoryGovernance.ts',
        'src/kernel/eval/reliabilityReport.ts',
        'tests/unit/memoryGovernance.test.ts',
        'tests/unit/reliabilityReport.test.ts',
        'docs/MEMORY-GOVERNANCE.md',
      ];
      const missing = files.filter((file) => !exists(file));
      if (missing.length > 0) return { ok: false, detail: `缺 ${missing.join(', ')}` };
      const governance = read('src/kernel/adapters/memory/memoryGovernance.ts');
      const report = read('src/kernel/eval/reliabilityReport.ts');
      return {
        ok: governance.includes('admit(')
          && governance.includes('tombstonePatch')
          && report.includes('passAllK')
          && report.includes('EnvelopeSignature')
          && read('tests/unit/memoryGovernance.test.ts').includes('墓碑')
          && read('tests/unit/reliabilityReport.test.ts').includes('SIGNATURE_INVALID'),
        detail: '准入/墓碑 + 报告签名/复核判据在位',
      };
    },
  },
  'm41-mcp-cta': {
    title: 'M41 CTA 的 MCP 服务端互操作：_meta.ctxIsolation + 未注入零行为',
    run() {
      const port = read('src/contracts/ports/mcp/mcpCtaPort.ts');
      const methods = read('src/protocols/mcp/mcpMethodService.ts');
      const test = read('tests/unit/mcpCta.test.ts');
      return {
        ok: port.includes('McpCtaPort')
          && methods.includes('META_CTX_ISOLATION')
          && methods.includes('this.options.cta.verify')
          && test.includes('TRUSTED_ONLY')
          && test.includes('零行为变更'),
        detail: '服务端校验 + 未注入零行为判据在位',
      };
    },
  },
  'm42-delegation-wiring': {
    title: 'M42 委托链工具层接线：config/subagent → ToolContext → 执行前 scope 收窄',
    run() {
      const context = read('src/contracts/ports/tool/tool/toolContext.ts');
      const executor = read('src/kernel/core/stepToolExecutor.ts');
      const gate = read('src/kernel/core/loop/stepDelegationGate.ts');
      const test = read('tests/contract/delegationWiring.test.ts');
      return {
        ok: context.includes('delegation?: DelegationToken')
          && executor.includes('StepDelegationGate.denialOf')
          && gate.includes('tool.delegation.denied')
          && test.includes('delegation-wiring'),
        detail: 'ToolContext + 执行前 scope 收窄判据在位',
      };
    },
  },
  'm43-cta-client': {
    title: 'M43 CTA 客户端发送：执行器 → ToolContext.ctxIsolation → gateway → MCP _meta',
    run() {
      const context = read('src/contracts/ports/tool/tool/toolContext.ts');
      const gateway = read('src/protocols/mcp/mcpGateway.ts');
      const client = read('src/protocols/mcp/mcpStatelessClient.ts');
      const test = read('tests/unit/mcpStatelessClient.test.ts');
      return {
        ok: context.includes('ctxIsolation?: TaintAttestation')
          && gateway.includes('context.ctxIsolation')
          && client.includes('META_CTX_ISOLATION')
          && test.includes('_meta.ctxIsolation'),
        detail: '执行器/网关/客户端三段透传判据在位',
      };
    },
  },
  'm43-delegation-auto': {
    title: 'M43 委托自动签发 + 执行期验签 + maxCalls 扣减',
    run() {
      const runner = read('src/kernel/subagent/subagentRunner.ts');
      const gate = read('src/kernel/core/loop/stepDelegationGate.ts');
      const test = read('tests/contract/delegationWiring.test.ts');
      return {
        ok: runner.includes('DelegationChain.attenuate')
          && runner.includes('DelegationChain.issueRoot')
          && gate.includes('DelegationChain.verify')
          && gate.includes('delegation.exhausted')
          && test.includes('maxCalls'),
        detail: '自动签发/验签/预算判据在位',
      };
    },
  },
  'm43-memory-auto': {
    title: 'M43 记忆自动治理 + 可靠性报告入 AAT/审计包',
    run() {
      const memory = read('src/kernel/adapters/memory/fileLongTermMemory.ts');
      const report = read('src/kernel/eval/reliabilityReport.ts');
      const kernel = read('src/kernel/bootstrap/omniKernel.ts');
      const exporter = read('src/kernel/receipts/aatExporter.ts');
      const bundle = read('src/kernel/receipts/auditBundle.ts');
      return {
        ok: memory.includes('governed(')
          && memory.includes('MemoryGovernance.admit')
          && report.includes('summaryForAat')
          && kernel.includes('summaryForAat')
          && exporter.includes('reliability_report')
          && bundle.includes('reliability?: AatReliabilitySummary')
          && read('tests/contract/auditBundle.test.ts').includes('包级可靠性摘要'),
        detail: '自动治理 + 报告入 AAT/审计包判据在位',
      };
    },
  },
  'm44-delegation-trust': {
    title: 'M44 跨 issuer 信任根/吊销 + 父子共享预算',
    run() {
      const chain = read('src/kernel/security/delegationChain.ts');
      const registry = read('src/kernel/security/delegationTrustRegistry.ts');
      const gate = read('src/kernel/core/loop/stepDelegationGate.ts');
      const test = read('tests/unit/delegationChain.test.ts');
      return {
        ok: chain.includes('verifyChainWithTrust')
          && registry.includes('class DelegationTrustRegistry')
          && chain.includes('UNTRUSTED_ISSUER')
          && chain.includes('REVOKED')
          && gate.includes('verifyWithTrust')
          && test.includes('共享预算'),
        detail: '信任根/吊销/共享预算判据在位',
      };
    },
  },
  'm44-cta-http': {
    title: 'M44 CTA mcp-ctx-isolation HTTP 头',
    run() {
      const http = read('src/protocols/mcp/mcpHttpServer.ts');
      const test = read('tests/contract/mcpMrtrWiring.test.ts');
      return {
        ok: http.includes('HEADER_CTX_ISOLATION')
          && http.includes('withCtaHeader')
          && test.includes('mcp-ctx-isolation'),
        detail: 'HTTP 头合并/坏头拒绝判据在位',
      };
    },
  },
  'm44-aat-producers': {
    title: 'M44 approval/heartbeat 自动生产者',
    run() {
      const gate = read('src/kernel/core/toolGate.ts');
      const auditor = read('src/kernel/core/loop/stepApprovalAuditor.ts');
      const test = read('tests/contract/auditWiring.test.ts');
      return {
        ok: gate.includes('setApprovalObserver')
          && auditor.includes("kind: 'approval'")
          && read('src/kernel/core/loop/toolCallAuditTrail.ts').includes("kind: 'heartbeat'")
          && test.includes('approval')
          && test.includes('heartbeat'),
        detail: 'approval/heartbeat 生产者判据在位',
      };
    },
  },
  'm44-memory-default': {
    title: 'M44 记忆治理默认开（OmniKernel）',
    run() {
      const assembler = read('src/kernel/config/memoryStackAssembler.ts');
      const memory = read('src/kernel/adapters/memory/fileLongTermMemory.ts');
      return {
        ok: assembler.includes('longTermMemoryGovernance !== false')
          && memory.includes('options.governance ??'),
        detail: '默认开、显式 false 关',
      };
    },
  },
  'm45-calibrated-autonomy': {
    title: 'M45 校准自主性（共形放权层）',
    run() {
      const math = read('src/kernel/security/conformalRiskCalibrator.ts');
      const port = read('src/kernel/core/loop/stepCalibratedApproval.ts');
      const defaults = read('defaults/kernel/calibratedAutonomy.json');
      const property = read('tests/property/conformalRisk.property.test.ts');
      const unit = read('tests/unit/calibratedAutonomy.test.ts');
      const assembler = read('src/kernel/config/corePortsAssembler.ts');
      return {
        ok: math.includes('(count / (count + 1)) * empirical + 1 / (count + 1) <= alpha')
          && port.includes('implements ApprovalPort, CalibrationFeed')
          && defaults.includes('"minCalibration"')
          && property.includes('math.conformal.threshold')
          && unit.includes('conformal')
          && assembler.includes('CalibratedApprovalPort')
          && read('src/kernel/config/configError.ts').includes("'calibratedAutonomy'"),
        detail: 'CRC 公式 + 装饰器唯一放权点 + 出厂 α + 判据 + 组合根接线 + 配置白名单在位',
      };
    },
  },
  'm46-gk-quantile': {
    title: 'M46 GK01 全量分位数草图（严格 ε·n 界）',
    run() {
      const sketch = read('src/kernel/util/quantileSketch.ts');
      const property = read('tests/property/gkQuantile.property.test.ts');
      const mathDoc = read('docs/MATH.md');
      return {
        ok: sketch.includes('摆动余量插入')
          && sketch.includes('r_max(i) = r_min(i) + Δ_i')
          && sketch.includes('merge）：不支持')
          && property.includes('math.gkQuantile.bound')
          && mathDoc.includes('GK 分位数草图'),
        detail: '严格界实现 + 逐秩对拍判据 + MATH 矩阵 + merge 证伪入账',
      };
    },
  },
  'm47-conformal-aat': {
    title: 'M47 AAT 共形决策自证（放行证据 + 离线重算）',
    run() {
      const record = read('src/contracts/ports/receipts/auditRecord.ts');
      const exporter = read('src/kernel/receipts/aatExporter.ts');
      const verifier = read('src/kernel/receipts/conformalAatVerifier.ts');
      const unit = read('tests/unit/conformalAat.test.ts');
      const property = read('tests/property/conformalAat.property.test.ts');
      const wiring = read('tests/contract/conformalAatWiring.test.ts');
      const builder = read('src/kernel/security/conformalEvidenceBuilder.ts');
      const port = read('src/kernel/core/loop/stepCalibratedApproval.ts');
      return {
        ok: record.includes("kind: 'calibration_snapshot'")
          && record.includes('ConformalDecisionRecord')
          && exporter.includes('calibration_snapshot')
          && exporter.includes('conformal')
          && verifier.includes('CONFORMAL_THRESHOLD_MISMATCH')
          && verifier.includes('ConformalRiskCalibrator.threshold')
          && verifier.includes('MAX_EVIDENCE_UNITS')
          && verifier.includes('ToolRiskScorer.scoreOf')
          && builder.includes('globalDigest: input.globalDigest')
          && port.includes('discardSession')
          && read('src/contracts/ports/receipts/calibrationUnits.ts').includes("mode: 'delta'")
          && read('src/kernel/security/calibrationUnitsJournal.ts').includes('isPrefix')
          && read('src/kernel/security/toolRiskScorer.ts').includes('scoreOf')
          && read('src/kernel/core/loop/toolCallAuditTrail.ts').includes('calibrationUnits')
          && unit.includes('CONFORMAL_RISK_SCORE_MISMATCH')
          && property.includes('ConformalAatVerifier')
          && wiring.includes('exportAat')
          && read('src/kernel/bootstrap/omniKernel.ts').includes('ConformalAatVerifier'),
        detail: 'sidecar 全量/增量 + 三类摘要/风险分重算 + 篡改问题码 + 一次接入导出复核',
      };
    },
  },
  'm48-durable-appender': {
    title: 'M48 账本可靠性基建（DurableJsonlAppender + PathLock）',
    run() {
      const appender = read('src/kernel/util/durableJsonlAppender.ts');
      const bounded = read('src/kernel/util/jsonlBoundedLog.ts');
      const lock = read('src/kernel/util/pathLock.ts');
      const promotion = read('src/kernel/evolution/hashChainPromotionLedger.ts');
      const chain = read('src/kernel/receipts/receiptChain.ts');
      const ledger = read('src/kernel/receipts/authorizationLedger.ts');
      const telemetry = read('src/kernel/adapters/telemetry/jsonlRuntimeTelemetry.ts');
      const workflow = read('src/kernel/autonomy/workflowRunner.ts');
      const memory = read('src/kernel/adapters/memory/fileLongTermMemory.ts');
      const unit = read('tests/unit/durableJsonlAppender.test.ts');
      const contract = read('tests/unit/ledgerTornTail.test.ts');
      const stress = read('tests/stress/ledger.stress.ts');
      return {
        ok: appender.includes('tombstone')
          && appender.includes('flush: true')
          && bounded.includes('mutate(')
          && appender.includes('ENOENT')
          && lock.includes('acquire')
          && chain.includes('DurableJsonlAppender')
          && ledger.includes('DurableJsonlAppender')
          && telemetry.includes('DurableJsonlAppender')
          && promotion.includes('PathLock')
          && memory.includes('Shape')
          && unit.includes('isTombstone')
          && contract.includes('isTombstone')
          && stress.includes('DurableJsonlAppender'),
        detail: 'tombstone 恢复 + fsync + mutate 串行 + read 三分类 + 账本迁移 + 锁内 resume + 三判据',
      };
    },
  },
  'm49-cancellation': {
    title: 'M49 取消语义完整性（CancellationClassifier）',
    run() {
      const agent = read('src/kernel/core/agent.ts');
      const runner = read('src/kernel/core/turnRunner.ts');
      const executor = read('src/kernel/core/stepToolExecutor.ts');
      const failureLedger = read('src/kernel/core/turnFailureLedger.ts');
      const agui = read('src/protocols/agui/aguiEventStream.ts');
      const media = read('src/kernel/adapters/media/spawnMediaProcessRunner.ts');
      const classifier = read('src/kernel/util/cancellationClassifier.ts');
      const unit = read('tests/unit/turnCancellation.test.ts');
      const classifierTest = read('tests/unit/cancellationClassifier.test.ts');
      return {
        ok: agent.includes('toAbortSignal()')
          && runner.includes('assertNotAborted')
          && executor.includes('isCancellation')
          && failureLedger.includes('clear')
          && agui.includes("'CANCELLED'")
          && media.includes('SIGKILL')
          && classifier.includes('isCancellation')
          && unit.includes('policy-denial')
          && classifierTest.includes('CancellationClassifier'),
        detail: 'signal 接线 + 门禁透传 + VRR 清除 + CANCELLED 分类 + 媒体三段式 + 共享分类器',
      };
    },
  },
  'm50-protocol-boundary': {
    title: 'M50 协议边界加固（形状守卫前置）',
    run() {
      const rpc = read('src/kernel/rpc/jsonRpc.ts');
      const validation = read('src/protocols/acp/acpValidation.ts');
      const lifecycle = read('src/protocols/acp/acpSessionLifecycle.ts');
      const line = read('src/kernel/transport/lineTransport.ts');
      const stdio = read('src/protocols/acp/acpStdioTransport.ts');
      const mcpClient = read('src/protocols/mcp/mcpClient.ts');
      const gateway = read('src/protocols/mcp/mcpGateway.ts');
      const sdk = read('src/kernel/adapters/mcp/sdkMcpClientAdapter.ts');
      const contract = read('tests/unit/protocolBoundary.test.ts');
      const initialized = read('tests/unit/mcpInitialized.test.ts');
      const errors = read('tests/unit/mcpGatewayErrors.test.ts');
      return {
        ok: rpc.includes("'2.0'")
          && validation.includes('optionId')
          && lifecycle.includes('require()')
          && line.includes('onClose')
          && stdio.includes("input.on('error'")
          && mcpClient.includes('notifications/initialized')
          && gateway.includes('isTransportFailure')
          && sdk.includes('onToolsChanged')
          && contract.includes('optionId')
          && initialized.includes('notifications/initialized')
          && errors.includes('CODE_JSONRPC_ERROR'),
        detail: '严格形状 + optionId 白名单 + 鉴权补全 + EOF/EPIPE 生命周期 + MCP initialized/错误分类',
      };
    },
  },
  'm51-tool-call-ids': {
    title: 'M51 模型适配器收敛（ToolCallIdAllocator）',
    run() {
      const allocator = read('src/kernel/adapters/model/toolCallIdAllocator.ts');
      const openai = read('src/kernel/adapters/model/openAiCompatibleModel.ts');
      const anthropic = read('src/kernel/adapters/model/anthropicModel.ts');
      const llama = read('src/kernel/adapters/model/llamaCppModel.ts');
      const geminiWire = read('src/kernel/adapters/model/geminiWire.ts');
      const responses = read('src/kernel/adapters/model/responsesModel.ts');
      const router = read('src/kernel/adapters/model/modelRouter.ts');
      const unit = read('tests/unit/toolCallIdAllocator.test.ts');
      const contract = read('tests/unit/adapterToolIds.test.ts');
      return {
        ok: allocator.includes('alloc(')
          && openai.includes('ToolCallIdAllocator')
          && anthropic.includes('ToolCallIdAllocator')
          && llama.includes('ToolCallIdAllocator')
          && geminiWire.includes('ToolCallIdAllocator')
          && responses.includes('ToolCallIdAllocator')
          && llama.includes('sawDone')
          && router.includes('isNonRetryable')
          && unit.includes('ToolCallIdAllocator')
          && contract.includes('Ledger'),
        detail: '实例级单调 id 分配器五通路统一 + done 终止 + 非重试停止 + 矩阵判据',
      };
    },
  },
  'm52-security-hardening': {
    title: 'M52 安全边界二轮（SSRF / 注入 / 诚实标记）',
    run() {
      const ip = read('src/kernel/util/ipAddress.ts');
      const playwright = read('src/kernel/adapters/browser/playwrightBrowserSession.ts');
      const screenshot = read('src/kernel/adapters/tool/browser/browserScreenshotTool.ts');
      const dangerous = read('src/kernel/adapters/sandbox/dangerousCommands.ts');
      const parser = read('src/kernel/adapters/tool/shell/shellCommandParser.ts');
      const taint = read('src/kernel/security/taintAttestationBuilder.ts');
      const disclosure = read('src/kernel/receipts/disclosurePack.ts');
      const envelope = read('src/kernel/receipts/envelopeSignature.ts');
      const anchor = read('src/kernel/receipts/anchors/rfc3161Anchor.ts');
      const ipTest = read('tests/unit/ipAddress.v6tail.test.ts');
      const shellTest = read('tests/unit/shellPolicyBypass.test.ts');
      const honestyTest = read('tests/unit/verifierHonesty.test.ts');
      return {
        ok: ip.includes('startsWith(\'0\')')
          && playwright.includes('denyReasonOf')
          && screenshot.includes('cdpSessionFactory')
          && dangerous.includes('isCommandWord')
          && parser.includes("charAt(i - 1) === '>'")
          && taint.includes('SIGNATURE_UNCHECKED')
          && disclosure.includes('signatureChecked')
          && envelope.includes("'EdDSA'")
          && anchor.includes('nonceBytes')
          && ipTest.includes('0177')
          && shellTest.includes('$(rm')
          && honestyTest.includes('SIGNATURE_UNCHECKED'),
        detail: 'IPv6 八进制拒绝 + SSRF 守卫补全 + shell 替换收口 + 验证器诚实标记 + TSA nonce 闭环',
      };
    },
  },
  'm53-core-convergence': {
    title: 'M53 核心正确性收敛（单一真源清偿）',
    run() {
      const corpus = read('src/kernel/context/corpusIndexCache.ts');
      const config = read('src/kernel/config/configFile.ts');
      const configError = read('src/kernel/config/configError.ts');
      const retry = read('src/kernel/util/concurrency/retry.ts');
      const breaker = read('src/kernel/util/concurrency/circuitBreaker.ts');
      const evolution = read('src/kernel/evolution/evolutionKernel.ts');
      const asset = read('src/kernel/asset/assetPackInstaller.ts');
      const guard = read('src/kernel/util/workspaceGuard.ts');
      const retryTest = read('tests/unit/retryInput.test.ts');
      const mergedTest = read('tests/unit/mergedConfigRevalidate.test.ts');
      const property = read('tests/property/toolRoundSanitizer.property.test.ts');
      return {
        ok: corpus.includes('syncArtifactHashes')
          && config.includes('configFile.loadLayered.error.2')
          && configError.includes('mergeConfigs')
          && retry.includes('RangeError')
          && breaker.includes('halfOpenInFlight')
          && evolution.includes('promoted: false')
          && asset.includes('registry.remove(done)')
          && guard.includes('isInside')
          && retryTest.includes('RangeError')
          && mergedTest.includes('mergeConfigs')
          && property.includes('toolRoundSanitizer'),
        detail: '语料签名构建期派生 + 合并复验 + 基元入参校验 + 账本补偿 + containment 收编',
      };
    },
  },
  'm54-deep-tests': {
    title: 'M54 深度测试装置（压力/极限/边界三线）',
    run() {
      const escalation = read('tests/unit/delegationEscalation.test.ts');
      const instances = read('tests/stress/instances.stress.ts');
      const lifecycle = read('tests/stress/lifecycle.stress.ts');
      const torn = read('tests/stress/ledger.stress.ts');
      const stressConfig = read('vitest.stress.config.ts');
      return {
        ok: escalation.includes('SCOPE_ESCALATION')
          && escalation.includes('DEPTH_EXCEEDED')
          && escalation.includes('EXPIRY_ESCALATION')
          && escalation.includes('CALL_BUDGET_ESCALATION')
          && instances.includes('HashChainPromotionLedger')
          && instances.includes('ProcessRewardStore')
          && lifecycle.includes('AuthorizationLedger')
          && torn.includes('DurableJsonlAppender')
          && stressConfig.includes('.stress.ts'),
        detail: '错误码零断言族（四升级码）+ 多实例并发账本 + 重启循环 + 撕裂恢复压力装置',
      };
    },
  },
  'm55-kernel-sentinel': {
    title: 'M55 内核哨兵（kernel.diagnostics() 运行时健康报告）',
    run() {
      const health = read('src/contracts/ports/composition/kernelHealth.ts');
      const sentinel = read('src/kernel/bootstrap/kernelSentinel.ts');
      const kernel = read('src/kernel/bootstrap/omniKernel.ts');
      const unit = read('tests/unit/kernelSentinel.test.ts');
      return {
        ok: health.includes('KernelHealthReport')
          && health.includes('KernelHealthStatus')
          && sentinel.includes('SENTINEL_SECTION_FAILED')
          && sentinel.includes('KernelSentinel')
          && kernel.includes('diagnostics()')
          && unit.includes('KernelSentinel'),
        detail: '六分区 fail-soft（探测失败 degraded + 问题码）+ absent 如实 + 一次调用报告',
      };
    },
  },
  'm56-deterministic-cache': {
    title: 'M56 确定性读缓存（workspace generation + CachedToolPort）',
    run() {
      const coordinator = read('src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts');
      const cache = read('src/kernel/adapters/tool/cachedToolPort.ts');
      const omniCfg = read('src/contracts/ports/config/omniHarnessConfig.ts');
      const unit = read('tests/unit/cachedToolPort.test.ts');
      return {
        ok: coordinator.includes('generationCounter')
          && coordinator.includes('public get generation()')
          && cache.includes('CachedToolPort')
          && cache.includes('argsDigest')
          && cache.includes('DEFAULT_CACHEABLE_TOOLS')
          && omniCfg.includes('toolCache')
          && unit.includes('CachedToolPort'),
        detail: '写提交 bump generation + 白名单/LRU/命中统计 + 审批语义不变',
      };
    },
  },
  'm57-turn-envelope': {
    title: 'M57 回合成本信封（turnCostEnvelopeUsd）',
    run() {
      const envelope = read('src/kernel/core/loop/turnCostEnvelope.ts');
      const runner = read('src/kernel/core/turnRunner.ts');
      const config = read('src/kernel/config/configFieldSpecs.ts');
      const unit = read('tests/unit/turnCostEnvelope.test.ts');
      return {
        ok: envelope.includes('TurnCostEnvelope')
          && envelope.includes('spentUsd')
          && runner.includes('envelope_exceeded')
          && config.includes('turnCostEnvelopeUsd')
          && unit.includes('TurnCostEnvelope'),
        detail: '回合基线差分 + postStep 超限停 + 事件留痕 + 非法配置启动即拒',
      };
    },
  },
  'm58-audit-timeline': {
    title: 'M58 审计时间线（timeline.html 自包含交付）',
    run() {
      const generator = read('src/kernel/receipts/auditTimelineHtml.ts');
      const kernel = read('src/kernel/bootstrap/omniKernel.ts');
      const unit = read('tests/unit/auditTimelineHtml.test.ts');
      return {
        ok: generator.includes('AuditTimelineHtml')
          && generator.includes('escapeHtml')
          && generator.includes('<style>')
          && !generator.includes('<script')
          && kernel.includes('timeline')
          && unit.includes('AuditTimelineHtml'),
        detail: '零脚本全转义自包含 HTML + export 选项触发 + 同源 bundle 事件流',
      };
    },
  },
  'm59-capflow': {
    title: 'M59 能力数据流防火墙（CapFlow，CaMeL 式结构化来源追踪）',
    run() {
      const contracts = read('src/contracts/ports/security/capflow.ts');
      const ledger = read('src/kernel/security/capabilityLedger.ts');
      const policy = read('src/kernel/security/capflowPolicy.ts');
      const defaultsJson = read('defaults/capflow-policy.json');
      const executor = read('src/kernel/core/stepToolExecutor.ts');
      const unit = read('tests/unit/capflow.test.ts');
      const wiring = read('tests/unit/capflowWiring.test.ts');
      return {
        ok: contracts.includes('SourceCapability')
          && contracts.includes('CapFlowDecision')
          && ledger.includes('CapabilityLedger')
          && ledger.includes('untrusted-external')
          && ledger.includes('ToolOutputTrust')
          && policy.includes('CapFlowPolicy')
          && policy.includes('capflow-policy.json')
          && defaultsJson.includes('untrusted-external')
          && executor.includes('CAPFLOW_DENIED')
          && executor.includes('capflow')
          && unit.includes('CapabilityLedger')
          && wiring.includes('CAPFLOW_DENIED'),
        detail: 'tier 授能力 ledger + 声明式策略（fail-closed 加载 + external→mutating 默认 deny）+ 执行前 assess（enforce/shadow）+ 装配接线',
      };
    },
  },
  'm60-retrieval-context': {
    title: 'M60 检索供给编排（推入式会话历史检索，预算内注入唯一尾消息）',
    run() {
      const port = read('src/contracts/ports/context/retrievalContextPort.ts');
      const supply = read('src/kernel/context/retrievalContextSupply.ts');
      const builder = read('src/kernel/core/stepContextBuilder.ts');
      const deps = read('src/kernel/core/stepTypes.ts');
      const defaultsJson = read('defaults/kernel/retrieval-context.json');
      const validator = read('src/kernel/config/retrievalContextConfigValidator.ts');
      const unit = read('tests/unit/retrievalContextSupply.test.ts');
      const wiring = read('tests/unit/stepContextBuilderRetrieval.test.ts');
      return {
        ok: port.includes('RetrievalSnippet')
          && port.includes('RetrievalContextPort')
          && port.includes('RETRIEVAL_SUPPLY_MARKER')
          && supply.includes('RetrievalContextSupply')
          && supply.includes('scanForInjection')
          && supply.includes('renderTail')
          && builder.includes('retrievalContext')
          && deps.includes('retrievalContext?')
          && defaultsJson.includes('"mode"')
          && validator.includes('RetrievalContextConfigValidator')
          && unit.includes('m60-retrieval-context')
          && wiring.includes('deepEqual(on.slice(0, on.length - 1), off)'),
        detail: '端口+编排（守卫扫描/预算裁剪/降档/审计编码）+ StepContextBuilder 唯一尾消息接线（off 字节级不变）+ 配置段/出厂缺省 + 判据同行',
      };
    },
  },
  'm61-semantic-recall-config': {
    title: 'M61 语义召回扶正（配置段 + 降档链 + 哨兵诚实标记）',
    run() {
      const contract = read('src/contracts/ports/config/semanticRecallConfig.ts');
      const validator = read('src/kernel/config/semanticRecallConfigValidator.ts');
      const factory = read('src/kernel/config/embeddingStackAssembly.ts');
      const sentinel = read('src/kernel/bootstrap/kernelSentinel.ts');
      const health = read('src/contracts/ports/composition/kernelHealth.ts');
      const defaultsJson = read('defaults/kernel/semantic-recall.json');
      const unit = read('tests/unit/semanticRecallConfig.test.ts');
      return {
        ok: contract.includes('SemanticRecallConfig')
          && validator.includes('SemanticRecallConfigValidator')
          && validator.includes('requested')
          && factory.includes('buildEmbeddingPort(config?: SemanticRecallConfig)')
          && sentinel.includes('SEMANTIC_RECALL_DEGRADED')
          && sentinel.includes('contextSection')
          && health.includes('ContextHealthDetail')
          && defaultsJson.includes('"mode": "off"')
          && unit.includes('m61-semantic-recall-config'),
        detail: '配置段+单一真源 requested（显式 mode 恒优先，env 为段缺省别名）+ 构造失败降档 + 哨兵 context 分区（absent≠degraded）+ 判据同行',
      };
    },
  },
  'm62-retrieval-bench': {
    title: 'M62 检索质量与性能基准（bench 检索探针 + LongMemEval 注入模式 + 冷索引停顿隔离）',
    run() {
      const bench = read('scripts/bench/run.ts');
      const stall = read('scripts/bench/coldIndexStall.ts');
      const evalDoc = read('src/kernel/eval/longMemEval.ts');
      const unit = read('tests/unit/longMemEvalInjection.test.ts');
      const research = read('docs/RESEARCH-2026-11.md');
      return {
        ok: bench.includes('retrievalSupply')
          && stall.includes('revalidate')
          && stall.includes('verdict')
          && evalDoc.includes('scoreInjection')
          && evalDoc.includes('LongMemEvalInjectionReport')
          && unit.includes('m62-retrieval-bench')
          && research.includes('M62 冷索引停顿隔离探针'),
        detail: 'bench 探针 retrievalSupply + 冷索引 TTL 停顿隔离（数据裁决回填 RESEARCH §5）+ 注入模式评测 + 判据同行',
      };
    },
  },
  'm63-context-policy': {
    title: 'M63 上下文工程策略面（降档阶梯声明式化，缺省 = 当前行为显式快照）',
    run() {
      const contract = read('src/contracts/ports/config/contextPolicyConfig.ts');
      const validator = read('src/kernel/config/contextPolicyConfigValidator.ts');
      const defaultsJson = read('defaults/kernel/context-policy.json');
      const builder = read('src/kernel/core/stepContextBuilder.ts');
      const assembler = read('src/kernel/core/agentStepAssembler.ts');
      const equiv = read('tests/unit/contextPolicyEquivalence.test.ts');
      const degrade = read('tests/unit/contextPolicyDegrade.test.ts');
      return {
        ok: contract.includes('ContextPolicyConfig')
          && contract.includes('DegradeLadderConfig')
          && validator.includes('ContextPolicyConfigValidator')
          && validator.includes('resolve')
          && defaultsJson.includes('"shapersAggressive": false')
          && defaultsJson.includes('"compactionForce": false')
          && builder.includes('contextPolicy')
          && builder.includes('ladder?.shapersAggressive')
          && assembler.includes('ContextPolicyConfigValidator.resolve')
          && equiv.includes('assert.deepEqual(explicit, baseline)')
          && degrade.includes('LADDER_ON'),
        detail: '契约（阶梯两级）+ 严格校验器（段/阶梯两层）+ 出厂缺省（全 false 快照）+ StepContextBuilder 阶梯消费 + Agent 装配 + 等价/降档判据同行',
      };
    },
  },
  'm64-prompt-cache-evidence': {
    title: 'M64 prompt cache 一等公民（内核级读数台账 + 哨兵 context 分区呈现）',
    run() {
      const readout = read('src/contracts/ports/composition/contextCacheReadout.ts');
      const ledger = read('src/kernel/observability/contextCacheReadoutLedger.ts');
      const runtime = read('src/kernel/composition/runtime.ts');
      const turnRunner = read('src/kernel/core/turnRunner.ts');
      const agent = read('src/kernel/core/agentTurnFinalizer.ts');
      const sentinel = read('src/kernel/bootstrap/kernelSentinel.ts');
      const omniKernel = read('src/kernel/bootstrap/omniKernel.ts');
      const unit = read('tests/unit/contextCacheReadout.test.ts');
      return {
        ok: readout.includes('ContextCacheReadout')
          && readout.includes('ContextCacheReadoutStore')
          && ledger.includes('ContextCacheReadoutLedger')
          && runtime.includes('ContextCacheReadoutLedger')
          && turnRunner.includes('readoutsOfTurn')
          && turnRunner.includes('captureStepReadout')
          && agent.includes('contextCacheReadout?.record')
          && agent.includes('recordCacheReadouts')
          && sentinel.includes('cacheReadout')
          && sentinel.includes('cache')
          && omniKernel.includes('cacheReadout: () => runtime.contextCacheReadout?.latest()')
          && unit.includes('m64-prompt-cache-evidence'),
        detail: '契约（单槽台账）+ Runtime 装配 + TurnRunner 逐步读数捕获（M88 readoutsOfTurn）+ Agent 收尾批量冲账（recordCacheReadouts）+ 哨兵 context 分区 cache 字段（absent≠degraded）+ 判据同行',
      };
    },
  },
  'm65-cache-aware-tail': {
    title: 'M65 缓存守卫观测闭环（命中率门限联动 + 机制修正后不做节流器）',
    run() {
      const readout = read('src/contracts/ports/composition/contextCacheReadout.ts');
      const ledger = read('src/kernel/observability/contextCacheReadoutLedger.ts');
      const contract = read('src/contracts/ports/config/contextPolicyConfig.ts');
      const validator = read('src/kernel/config/contextPolicyConfigValidator.ts');
      const agent = read('src/kernel/core/agentTurnFinalizer.ts');
      const unit = read('tests/unit/contextCacheReadout.test.ts');
      const policy = read('tests/unit/contextPolicyConfig.test.ts');
      return {
        ok: readout.includes('ContextCacheReadoutTotals')
          && readout.includes('totals()')
          && ledger.includes('totalsSnapshot')
          && contract.includes('CacheGuardConfig')
          && validator.includes('hitRateFloor')
          && agent.includes('CacheHitRateWatch')
          && agent.includes('cacheWatch.inspect')
          && unit.includes('m65-cache-aware-tail')
          && policy.includes('hitRateFloor'),
        detail: '台账累计面（Σ/Σ 口径）+ contextPolicy.cacheGuard 门限（0,1 开区间）+ Agent 收尾活判定（CacheHitRateWatch 只告警不阻断、新读数才判定）+ 判据同行',
      };
    },
  },
  'm66-query-rewriting': {
    title: 'M66 查询改写（ModelPort 语义级可插拔，规则版裁撤——诚实边界）',
    run() {
      const port = read('src/contracts/ports/context/queryRewriterPort.ts');
      const rewriter = read('src/kernel/context/modelQueryRewriter.ts');
      const supply = read('src/kernel/context/retrievalContextSupply.ts');
      const config = read('src/contracts/ports/config/retrievalContextConfig.ts');
      const validator = read('src/kernel/config/retrievalContextConfigValidator.ts');
      const agent = read('src/kernel/core/agentStepAssembler.ts');
      const defaultsJson = read('defaults/kernel/retrieval-context.json');
      const unit = read('tests/unit/queryRewrite.test.ts');
      return {
        ok: port.includes('QueryRewriterPort')
          && port.includes('fail-closed')
          && rewriter.includes('ModelQueryRewriter')
          && supply.includes('rewriter')
          && supply.includes('rewritten')
          && config.includes("rewriter?: 'off' | 'model'")
          && validator.includes("values: ['off', 'model']")
          && agent.includes('new ModelQueryRewriter(deps.runtime.model)')
          && defaultsJson.includes('"rewriter": "off"')
          && unit.includes('m66-query-rewriting'),
        detail: '端口（fail-closed 回退契约）+ 模型适配器 + rewriter 枚举配置（缺省 off）+ 供给集成与审计 rewritten 标记 + 评测面（scoreInjection rewriter 参数）+ 判据同行',
      };
    },
  },
  'm67-cross-encoder-rerank': {
    title: 'M67 检索精排（ModelPort 序数判定可插拔，降档跳过——M63 联动）',
    run() {
      const port = read('src/contracts/ports/context/rerankPort.ts');
      const reranker = read('src/kernel/context/modelReranker.ts');
      const supply = read('src/kernel/context/retrievalContextSupply.ts');
      const config = read('src/contracts/ports/config/retrievalContextConfig.ts');
      const validator = read('src/kernel/config/retrievalContextConfigValidator.ts');
      const agent = read('src/kernel/core/agentStepAssembler.ts');
      const defaultsJson = read('defaults/kernel/retrieval-context.json');
      const unit = read('tests/unit/queryRerank.test.ts');
      return {
        ok: port.includes('RerankPort')
          && port.includes('保序保集')
          && reranker.includes('ModelReranker')
          && reranker.includes('parseOrder')
          && supply.includes('reranker')
          && supply.includes('reranked')
          && supply.includes('options.reranker === undefined || degraded')
          && config.includes("rerank?: 'off' | 'model'")
          && validator.includes("values: ['off', 'model']")
          && agent.includes('new ModelReranker(deps.runtime.model)')
          && defaultsJson.includes('"rerank": "off"')
          && unit.includes('m67-cross-encoder-rerank'),
        detail: '端口（保序保集 + fail-closed）+ 序数解析适配器 + rerank 枚举配置（缺省 off）+ 供给集成（降档跳过 = M63 联动）+ 审计 reranked 标记 + 判据同行',
      };
    },
  },
  'm71-clean-checkout-tsc': {
    title: 'M71 干净检出编译机检（worktree tsc 双配置，P0-1 制度化修复）',
    run() {
      const script = read('scripts/cleanCheckoutTsc.ts');
      const pkg = JSON.parse(read('package.json'));
      return {
        ok: script.includes('worktree')
          && script.includes('tsconfig.json')
          && script.includes('tsconfig.test.json')
          && script.includes('fail-closed')
          && typeof pkg.scripts['clean:tsc'] === 'string'
          && pkg.scripts.verify.includes('npm run clean:tsc &&'),
        detail: 'worktree 干净检出 + junction node_modules + tsc 双配置 + verify 链第 3 道（typecheck:tests 后）',
      };
    },
  },
  'm69-eval-automation': {
    title: 'M69 检索质量对照自动化（eval:inject 跑批脚本）',
    run() {
      const script = read('scripts/evalInject.ts');
      const pkg = JSON.parse(read('package.json'));
      return {
        ok: script.includes('scoreInjection')
          && script.includes('rewriter')
          && script.includes('reranker')
          && typeof pkg.scripts['eval:inject'] === 'string',
        detail: 'scoreInjection 四组对照（off/rewriter/reranker/both）+ package script 接线',
      };
    },
  },
  'm70-supply-stress': {
    title: 'M70 多会话检索供给压力（隔离 + 有界延迟 + 无异常逃逸）',
    run() {
      const stress = read('tests/stress/supply.stress.ts');
      return {
        ok: stress.includes('RetrievalContextSupply')
          && stress.includes('跨会话漏召回')
          && stress.includes('p95'),
        detail: '8 会话并发供给 × BM25 + 隔离断言 + p95 延迟护栏',
      };
    },
  },
  'm72-vector-port': {
    title: 'M72 VectorStorePort 可选适配器对齐面（广度）',
    run() {
      const port = read('src/contracts/ports/context/vectorStorePort.ts');
      const unit = read('tests/unit/vectorStorePort.test.ts');
      return {
        ok: port.includes('VectorStorePort')
          && port.includes('upsert')
          && port.includes('search')
          && port.includes('remove?')
          && unit.includes('m72-vector-port'),
        detail: '端口契约（upsert/search/remove?）+ mock 语义判据',
      };
    },
  },
  'm73-eval-real-backfill': {
    title: 'M73 检索对照真实回填（eval:inject 真实模型档 + 探活 fail-closed + §7 落账）',
    run() {
      const script = read('scripts/evalInject.ts');
      const factory = read('scripts/lib/modelPortFactory.ts');
      const models = JSON.parse(read('scripts/eval/models.json'));
      const unit = read('tests/contract/evalInjectCli.test.ts');
      const research = read('docs/RESEARCH-2026-11G.md');
      const pkg = JSON.parse(read('package.json'));
      const providers = Object.keys(models.providers ?? {});
      return {
        ok: script.includes('MODEL_API_KEY_MISSING')
          && script.includes('MODEL_UNREACHABLE')
          && script.includes('omni-eval-inject/v1')
          && script.includes('modelCalls')
          && factory.includes('ModelPortFactory')
          && factory.includes('OpenAiCompatibleModel')
          && factory.includes('AnthropicModel')
          && providers.length >= 3
          && providers.includes('deepseek')
          && typeof pkg.scripts['eval:inject'] === 'string'
          && unit.includes('MODEL_UNREACHABLE')
          && unit.includes('modelCalls')
          && research.includes('## 7. 检索对照数字回填')
          && research.includes('MODEL_API_KEY_MISSING')
          && research.includes('MODEL_UNREACHABLE'),
        detail: 'provider 数据文件 + 凭据 env 解析 + 探活 fail-closed + 回执 schema（含 modelCalls）+ §7 实测落账 + CLI 判据',
      };
    },
  },
  'm75-route-quality-compare': {
    title: 'M75 多模型路由质量对照（七策略 × 质量/延迟/成本 + 真实档探活）',
    run() {
      const script = read('scripts/modelRouteCompare.ts');
      const example = read('scripts/eval/route-models.example.json');
      const unit = read('tests/contract/modelRouteCompareCli.test.ts');
      const pkg = JSON.parse(read('package.json'));
      return {
        ok: script.includes('ModelRouter')
          && script.includes('health-fallback')
          && script.includes('by-context')
          && script.includes('MeteredModel')
          && script.includes('omni-route-compare/v1')
          && script.includes('MODEL_UNREACHABLE')
          && example.includes('"provider"')
          && typeof pkg.scripts['route:compare'] === 'string'
          && unit.includes('M75')
          && unit.includes('health-fallback')
          && unit.includes('MODEL_API_KEY_MISSING'),
        detail: '七策略跑批 + 三档 mock + MeteredModel 成本/调用分布 + 真实档探活 fail-closed + 回执 schema + 判据',
      };
    },
  },
  'm81-decomposition-bench': {
    title: 'M81 问题拆分质量基准（coverage/redundancy/order，5 好 + 5 坏夹具）',
    run() {
      const bench = read('src/kernel/eval/decompositionBench.ts');
      const script = read('scripts/eval/decompositionBench.ts');
      const test = read('tests/unit/decompositionBench.test.ts');
      return {
        ok: bench.includes('DecompositionBench')
          && bench.includes('orderViolations')
          && script.includes('omni-decomposition-bench/v1')
          && test.includes('score')
          && exists('scripts/eval/decomposition/spec.json'),
        detail: '纯函数基准 + 夹具 + 回执 schema + 判据',
      };
    },
  },
  'm82-request-hash-replay': {
    title: 'M82 模型请求哈希与回滚等价判据（含变异变红）',
    run() {
      const hash = read('src/kernel/core/modelRequestHash.ts');
      const step = read('src/kernel/core/stepRunner.ts');
      const event = read('src/kernel/core/eventFactory.ts');
      const test = read('tests/unit/modelRequestHashReplay.test.ts');
      return {
        ok: hash.includes('stableStringify')
          && hash.includes('canonicalOf')
          && step.includes('requestHash')
          && event.includes('requestHash')
          && test.includes('same')
          && test.includes('rollback'),
        detail: '规范串哈希 + model 事件留证 + 回滚重放等价 + 变异判据',
      };
    },
  },
  'm84-budget-policy': {
    title: 'M84 预算策略（p95×1.2 + pilot；30K 4/5 → 60K 5/5 → 96K 5/5）',
    run() {
      const policy = read('scripts/eval/lib/budgetPolicy.ts');
      const script = read('scripts/eval/longTasksRun.ts');
      const test = read('tests/unit/budgetPolicy.test.ts');
      return {
        ok: policy.includes('static recommend')
          && policy.includes('MULTIPLIER')
          && script.includes('budgetSuggestions')
          && script.includes('--pilot')
          && script.includes('exitCode === 0')
          && test.includes('nearest-rank p95'),
        detail: '策略 + pilot（排除截断样本）+ 4 例判据',
      };
    },
  },
  'm85-compaction-long-paragraph': {
    title: 'M85 压缩长段落（正文扫描 4,000 字 + 全局按句长；long/mid/multi 29/30）',
    run() {
      const reconstructor = read('src/kernel/context/compactionReconstructor.ts');
      const probe = read('scripts/eval/compactionFidelity.ts');
      return {
        ok: reconstructor.includes('USER_STATEMENT_SCAN_CHARS = 4_000')
          && reconstructor.includes('MAX_USER_STATEMENT_SENTENCES = 6')
          && reconstructor.includes('MAX_USER_STATEMENTS = 60')
          && reconstructor.includes('statementSentences(body)')
          && reconstructor.includes('ranked')
          && probe.includes("options.profile === 'long-multi'")
          && probe.includes("options.profile === 'long-mid'"),
        detail: '正文扫描 + 全局按句长 + 三种长 profile 探针',
      };
    },
  },
  'm87-property-invariants': {
    title: 'M87 不变量属性化验证（seeded 500 例；0 违反 + 抓 1 真实缺陷）',
    run() {
      const property = read('tests/property/kernelInvariants.property.test.ts');
      const random = read('tests/property/harness.ts');
      const compactor = read('src/kernel/context/contextCompactor.ts');
      const regression = read('tests/unit/compactionInvariant.test.ts');
      return {
        ok: property.includes('PROPERTY_CASES')
          && property.includes('P1 压缩确定性')
          && property.includes('P2 回滚前缀一致')
          && property.includes('P3 工具参数解析')
          && property.includes('headEmptyCount')
          && property.includes('systemCount')
          // M98 后唯一 RNG = harness rng()（SeededRandom 已删除，判据同步全链）。
          && random.includes('export const rng =')
          && property.includes("from './harness.ts'")
          && compactor.includes('leadingSystemMessages')
          && compactor.includes('estimateMessages(composed.messages)')
          && regression.includes('R11/L 反例回归')
          && regression.includes('estimateMessages')
          && read('scripts/eval/lib/binomialBound.ts').includes('wilsonUpper'),
        detail: 'seeded 生成器（唯一 harness rng）+ 三属性 + head/system 分支覆盖 + 摘要预算守卫 + 固定回归',
      };
    },
  },
  'm88-finalize-tools-prefix': {
    title: 'M88 finalize 兜底保留主请求工具前缀（两段式回退）',
    run() {
      const stepRunner = read('src/kernel/core/stepRunner.ts');
      const unit = read('tests/unit/stepFinalizeTools.test.ts');
      return {
        ok: stepRunner.includes('lastRequestTools')
          && stepRunner.includes('this.lastRequestTools = tools')
          && stepRunner.includes('tools: [] as readonly')
          && unit.includes('兜底摘要沿用主请求的 tools 数组')
          && unit.includes('无工具回退一次并拿到文本')
          && unit.includes('lastRequestTools 缺省'),
        detail: 'finalize 沿用 lastRequestTools + 两段式回退 + 三态判据（沿用/回退/缺省）',
      };
    },
  },
  'm88-tools-prefix-meter': {
    title: 'M88 tools 前缀复用测量（与消息分开输出）',
    run() {
      const meter = read('src/kernel/context/contextPrefixMeter.ts');
      const snapshot = read('src/contracts/ports/model/modelContextSnapshot.ts');
      const builder = read('src/kernel/core/stepContextBuilder.ts');
      const unit = read('tests/unit/contextPrefixMeter.test.ts');
      return {
        ok: meter.includes('measureTools')
          && meter.includes('toolsRatio')
          && snapshot.includes('toolsPrefixReuseRatio')
          && builder.includes('this.prefixMeter.measure(messages, overhead?.tools)')
          && unit.includes('m88-tools-prefix-meter')
          && unit.includes('中段变更'),
        detail: 'meter tools 面 + 快照字段 + 请求路径接线 + 五态判据',
      };
    },
  },
  'm88-cache-readout-per-step': {
    title: 'M88 缓存读数逐步入账（闸门 + 失败冲账 + gapMs）',
    run() {
      const turnRunner = read('src/kernel/core/turnRunner.ts');
      const agent = read('src/kernel/core/agent.ts');
      const finalizer = read('src/kernel/core/agentTurnFinalizer.ts');
      const stepRunner = read('src/kernel/core/stepRunner.ts');
      const unit = read('tests/unit/cacheReadoutPerStep.test.ts');
      return {
        ok: turnRunner.includes('captureStepReadout')
          && turnRunner.includes('readoutsOfTurn')
          && turnRunner.includes('completed === this.capturedRequestCount')
          && agent.includes('recordCacheReadouts(runner.readoutsOfTurn)')
          && agent.includes('runner !== undefined')
          && finalizer.includes('recordCacheReadouts')
          && stepRunner.includes('lastRequestCompletedAtMs')
          && stepRunner.includes('completedRequestCount += 1')
          && unit.includes('m88-cache-readout-per-step')
          && unit.includes('recordCacheReadouts 批量冲账'),
        detail: '逐步捕获 + 序号闸门 + 失败冲账 + gapMs 生产者 + 四态判据',
      };
    },
  },
  'm89-embedding-keep-window': {
    title: 'M89 嵌入缓存代际保留窗（跨 root 交替不互扫）',
    run() {
      const cache = read('src/kernel/context/embeddingContentCache.ts');
      const unit = read('tests/unit/embeddingContentCache.test.ts');
      return {
        ok: cache.includes('const keepFrom = this.cycle - 1;')
          && unit.includes('跨 root 交替构建互不误扫')
          && unit.includes('未被再碰的条目在两次后续成功构建后回收') && unit.includes('失败构建后保留窗不左移'),
        detail: '保留窗公式 + 交替构建/回收边界判据',
      };
    },
  },
  'm89-semantic-lru': {
    title: 'M89 语义索引缓存命中续命（LRU 口径对齐）',
    run() {
      const cache = read('src/kernel/context/semanticIndexCache.ts');
      const unit = read('tests/unit/internalCacheConsistency.test.ts');
      return {
        ok: cache.includes('this.cache.set(key, existing);')
          && unit.includes('m89-semantic-lru')
          && unit.includes('驱逐仍然发生'),
        detail: '命中续命 + 续命不破坏驱逐判据',
      };
    },
  },
  'm89-corpus-onEvict': {
    title: 'M89 语料缓存硬清联动 onEvict',
    run() {
      const cache = read('src/kernel/context/corpusIndexCache.ts');
      const unit = read('tests/unit/internalCacheConsistency.test.ts');
      return {
        ok: cache.includes('this.onEvict?.(root);')
          && cache.includes('for (const cachedRoot of [...this.cache.keys()])')
          && unit.includes('m89-corpus-onEvict'),
        detail: 'root/全量两态硬清通知 + 判据',
      };
    },
  },
  'm90-diskcached-window': {
    title: 'M90 磁盘嵌入镜像字节预算（保留窗压缩）',
    run() {
      const adapter = read('src/kernel/adapters/embedding/diskCachedEmbeddingAdapter.ts');
      const unit = read('tests/unit/diskCachedEmbedding.test.ts');
      return {
        ok: adapter.includes('maxMemoryBytes')
          && adapter.includes('DEFAULT_MAX_MEMORY_BYTES = 256 * 1024 * 1024')
          && adapter.includes('compactIfNeeded')
          && adapter.includes('copyWithin')
          && unit.includes('内存镜像超预算'),
        detail: '字节预算 + 淘汰前落盘 + 原地压缩 + 判据',
      };
    },
  },
  'm90-watch-sentinel': {
    title: 'M90 watcher 变更路径峰值哨兵',
    run() {
      const registry = read('src/kernel/context/corpusWatchRegistry.ts');
      const unit = read('tests/unit/internalCacheConsistency.test.ts');
      return {
        ok: registry.includes('MAX_PENDING_CHANGES = 1024')
          && registry.includes("new Set([''])")
          && unit.includes('m90-watch-sentinel'),
        detail: '上限哨兵（全量复核语义）+ 两态判据',
      };
    },
  },
  'm90-single-session-soak': {
    title: 'M90 单会话超长 soak 压测',
    run() {
      const stress = read('tests/stress/singleSessionSoak.stress.ts');
      return {
        ok: stress.includes('stress.single-session-soak')
          && stress.includes('agent.resume(SESSION, prompt)')
          && stress.includes('O(n²)')
          && stress.includes('runningSessionIds'),
        detail: 'resume 长会话 + 吞吐线性 + 堆驻留 + 终态判据',
      };
    },
  },
  'm91-doc-accuracy': {
    title: 'M91 文档准确度清偿（研究链尾部漂移 9 处）',
    run() {
      const k = read('docs/RESEARCH-2026-11K.md');
      const memGov = read('docs/MEMORY-GOVERNANCE.md');
      const effects = read('docs/EFFECTS.md');
      const residual = read('docs/RESIDUAL.md');
      return {
        ok: k.includes('600 → 4,000')
          && k.includes('2026-11-17 校对注')
          && memGov.includes('RESIDUAL.md` N10')
          && effects.includes('`write_file` / `edit` / `apply_patch`')
          && residual.includes('H9')
          && read('docs/PLAN-2026-11-L.md').includes('已实测回填'),
        detail: 'K 落地值/状态行 + 治理冲突对齐 + 工具名 + H9 登记 + PLAN-L 回填标题',
      };
    },
  },
  'm92-session-prefix-meter': {
    title: 'M92 会话级前缀计量器（跨回合口径）',
    run() {
      const registry = read('src/kernel/core/sessionSlotRegistry.ts');
      const builder = read('src/kernel/core/stepContextBuilder.ts');
      const unit = read('tests/unit/sessionPrefixMeter.test.ts');
      return {
        ok: registry.includes('MAX_SESSIONS_PER_SCOPE = 64') && registry.includes('WeakMap')
          && registry.includes('slotOf')
          && registry.includes('SLOT_PREFIX_METER')
          && builder.includes('SessionSlotRegistry.slotOf(') && builder.includes('deps.runtimeScope')
          && unit.includes('m92-session-prefix-meter')
          && unit.includes('跨回合首请求必须继承上一回合基准'),
        detail: 'sessionId 键控 LRU + builder 注入 + 跨 StepRunner 基准继承判据',
      };
    },
  },
  'm93-tool-exposure-monotonic': {
    title: 'M93 工具暴露稳定杠杆（monotonic 只增模式）',
    run() {
      const planner = read('src/kernel/core/toolExposurePlanner.ts');
      const builder = read('src/kernel/core/stepContextBuilder.ts');
      const registry = read('src/kernel/core/sessionSlotRegistry.ts');
      const unit = read('tests/unit/toolExposureStable.test.ts');
      return {
        ok: planner.includes("'off' | 'plan' | 'monotonic'")
          && planner.includes('public static planStable(')
          && planner.includes('bounded.deferred.length > 0')
          && builder.includes("mode === 'monotonic'")
          && builder.includes('SLOT_TOOL_PLAN')
          && registry.includes('SLOT_TOOL_PLAN')
          && unit.includes('m93-monotonic')
          && unit.includes('端到端乒乓——跨回合只增不反转，集合稳定后字节不变'),
        detail: '第三模式 + planStable 纯函数（追加序/剔除/重置）+ 槽位驻留 + 乒乓端到端判据',
      };
    },
  },
  'm93-tool-plan-ab-probe': {
    title: 'M93 探针 A/B（窗口退出形状 + §7.4 落账）',
    run() {
      const probe = read('scripts/eval/prefixStabilityProbe.ts');
      const k = read('docs/RESEARCH-2026-11K.md');
      return {
        ok: probe.includes('pingpongPlan')
          && probe.includes('pingpongMonotonic')
          && probe.includes('probe-pingpong-monotonic')
          && k.includes('0.8197')
          && k.includes('0.9999')
          && k.includes('追加序优于升序')
          && k.includes('并集效应已覆盖窗口混合期'),
        detail: 'A/B 场景 + §7.4 基线与机制修正落账',
      };
    },
  },
  'm94-tool-result-budget-readout': {
    title: 'M94 统一工具结果预算读数（回合台账 + 哨兵分区 + 不叠加口径）',
    run() {
      const contract = read('src/contracts/ports/composition/toolResultBudgetReadout.ts');
      const ledger = read('src/kernel/observability/toolResultBudgetLedger.ts');
      const pipeline = read('src/kernel/core/loop/toolResultPipeline.ts');
      const builder = read('src/kernel/core/stepContextBuilder.ts');
      const finalizer = read('src/kernel/core/agentTurnFinalizer.ts');
      const sentinel = read('src/kernel/bootstrap/kernelSentinel.ts');
      const unit = read('tests/unit/toolResultBudgetReadout.test.ts');
      return {
        ok: contract.includes('ToolResultBudgetReadout')
          && contract.includes('ToolResultBudgetReadoutTotals')
          && ledger.includes('只累计带观测值的读数')
          && pipeline.includes('budgetMeter')
          && builder.includes('budgetMeter')
          && finalizer.includes('ToolResultBudgetReadout')
          && sentinel.includes('budgetReadout')
          && unit.includes('m94-budget-readout')
          && unit.includes('spill 后不再 trim')
          && unit.includes('只累计带观测值的读数'),
        detail: '契约 + 台账 + 管线/shapers 双埋点 + 收尾冲账 + 哨兵分区 + 不叠加判据',
      };
    },
  },
  'm95-tail-shaping': {
    title: 'M95 tail 侧整形收口（over_budget 预算内确定性整形 + 共享 HeadTailTrimmer）',
    run() {
      const trimmer = read('src/kernel/context/headTailTrimmer.ts');
      const composer = read('src/kernel/context/compactionComposer.ts');
      const shapers = read('src/kernel/context/contextShapers.ts');
      const unit = read('tests/unit/compactionTailShaping.test.ts');
      return {
        ok: trimmer.includes('export class HeadTailTrimmer')
          && composer.includes('HeadTailTrimmer')
          && composer.includes('shapeTail')
          && composer.includes('shaped')
          && shapers.includes('HeadTailTrimmer')
          && unit.includes('m95-tail-shaping')
          && unit.includes('整形后落回预算')
          && unit.includes('逐字节一致'),
        detail: '共享裁剪器 + compose 预算内整形 + 确定性/兜底/跨步稳定判据',
      };
    },
  },
  'm96-tool-definition-pin': {
    title: 'M96 工具指纹 JCS 化（rug-pull 闸防假阳：键序不敏感 canonical）',
    run() {
      const integrity = read('src/protocols/mcp/mcpToolIntegrity.ts');
      const unit = read('tests/unit/mcpToolIntegrityJcs.test.ts');
      const research = read('docs/RESEARCH-2026-11L.md');
      return {
        ok: integrity.includes('Canonical.stableStringify')
          && integrity.includes('键序不敏感')
          && integrity.includes('McpToolIntegrity.sha256')
          && unit.includes('m96-tool-pin')
          && unit.includes('键序重排不触发漂移')
          && unit.includes('同名工具描述/schema 语义修改仍 fail-closed')
          && research.includes('实施前裁撤'),
        detail: '指纹口径键序不敏感 + 假阳/本体/增删/放行档判据 + 机制修正落账',
      };
    },
  },
  'm97-discriminating-pool': {
    title: 'M97 区分性检索数据集（A3 分级池 + hard 档区分度可机检）',
    run() {
      const pool = read('scripts/eval/fixtures/discriminatingPool.mjs');
      const script = read('scripts/evalInject.ts');
      const k = read('docs/RESEARCH-2026-11L.md');
      const selfCheck = read('tests/unit/discriminatingPoolSelfCheck.test.ts');
      return {
        ok: pool.includes('DiscriminatingPool')
          && pool.includes("tier: 'hard'")
          // review-r13 P1-2/P2-1/P2-2：邻居/混淆 id 与别名避让 + 纯度自检（行为断言，
          // 字符串门检不出「声明与实现脱节」类问题，故加测试文件锁）。
          && pool.includes('siblingIdOf')
          && pool.includes('selfCheck')
          && selfCheck.includes('m97-pool-self-check')
          && script.includes('--pool')
          && script.includes('discriminating')
          && script.includes('EVAL_ARGUMENT_INVALID')
          && k.includes('hard 档 baseline recall 0.8'),
        detail: '分级池 + --pool 接线 + hard 档区分度数字落账 + 池纯度自检判据',
      };
    },
  },
  'm98-rng-convergence': {
    title: 'M98 属性套件双 RNG 收敛（H9 清偿：唯一 harness rng）',
    run() {
      const gone = !exists('tests/property/support/seededRandom.ts');
      const invariants = read('tests/property/kernelInvariants.property.test.ts');
      const residual = read('docs/RESIDUAL.md');
      return {
        ok: gone
          && invariants.includes("from './harness.ts'")
          && !invariants.includes('support/seededRandom')
          && residual.includes('H9 已关闭'),
        detail: 'seededRandom 删除 + 唯一用户迁移 harness rng + RESIDUAL 留痕',
      };
    },
  },
  'm99-capflow-confirm-gate': {
    title: 'M99 CapFlow 确认门（require-approval 三态 + ApprovalPort 路由）',
    run() {
      const contract = read('src/contracts/ports/security/capflow.ts');
      const policy = read('src/kernel/security/capflowPolicy.ts');
      const executor = read('src/kernel/core/stepToolExecutor.ts');
      const unit = read('tests/unit/capflowConfirmGate.test.ts');
      return {
        ok: contract.includes('requireApproval')
          && policy.includes('requireApproval: true')
          && executor.includes('requireApproval')
          && executor.includes('CAPFLOW_APPROVAL_DENIED')
          && executor.includes('approvals.decide')
          && unit.includes('m99-capflow-confirm-gate')
          && unit.includes('allow 放行且审批入审计')
          && unit.includes('无审批人 fail-closed'),
        detail: '三态裁决 + 审批路由 + 裁决绑定摘要入链判据',
      };
    },
  },
  'm100-capflow-delegation': {
    title: 'M100 污点跨委托传播（CapFlow 执法面闭合进子代理树）',
    run() {
      const runtime = read('src/contracts/ports/config/resolvedConfig.ts');
      const factory = read('src/kernel/config/configFactory.ts');
      const seed = read('src/contracts/ports/subagent/subagentPortsShape.ts');
      const subFactory = read('src/kernel/subagent/subagentRuntimeFactory.ts');
      const agent = read('src/kernel/core/agent.ts');
      const unit = read('tests/unit/capflowDelegation.test.ts');
      return {
        ok: runtime.includes('capflowAssessor')
          && factory.includes('capflowAssessor')
          && seed.includes('capflowAssessor')
          && subFactory.includes('capflowAssessor')
          && agent.includes('runtime.config.capflowAssessor')
          && unit.includes('m100-capflow-delegation')
          && unit.includes('父能力集对子可见')
          && unit.includes('子 observe 感染整树'),
        detail: '单点构造 + seed/工厂/Agent 四点透传 + 树级台账判据',
      };
    },
  },
  'm101-trace-eval': {
    title: 'M101 确定性轨迹评测器（eval:trace 事件流 fold + 规则四件套）',
    run() {
      const scorer = read('src/kernel/eval/trajectoryScorer.ts');
      const script = read('scripts/evalTrace.ts');
      const pkg = read('package.json');
      const unit = read('tests/unit/trajectoryScorer.test.ts');
      return {
        ok: scorer.includes('TraceFold')
          && scorer.includes('TrajectoryRules')
          && scorer.includes('调用指纹循环')
          && script.includes('--log')
          && pkg.includes('eval:trace')
          && unit.includes('m101-trace-eval')
          && unit.includes('指纹循环命中')
          && unit.includes('干净轨迹 0 findings'),
        detail: 'fold + 四件套规则 + 脚本接线 + 判据',
      };
    },
  },
  'm102-trace-match': {
    title: 'M102 参考轨迹匹配四档组合子（TraceMatch + --expected 接线）',
    run() {
      const scorer = read('src/kernel/eval/trajectoryScorer.ts');
      const script = read('scripts/evalTrace.ts');
      const unit = read('tests/unit/trajectoryMatch.test.ts');
      return {
        ok: scorer.includes('export class TraceMatch')
          && scorer.includes("'strict'")
          && scorer.includes("'unordered'")
          && scorer.includes("'subset'")
          && scorer.includes("'superset'")
          && script.includes('--expected')
          && script.includes('--match-mode')
          && unit.includes('m102-trace-match')
          && unit.includes('四档全过'),
        detail: '四档 match mode + 参数比对 + 脚本接线',
      };
    },
  },
  'm103-dual-channel': {
    title: 'M103 Multi-CaMeL 双通道子代理契约（variables + 指令信道完整性）',
    run() {
      const tool = read('src/kernel/adapters/tool/workflow/subagentTool.ts');
      const types = read('src/kernel/subagent/subagentTypes.ts');
      const executor = read('src/kernel/core/stepToolExecutor.ts');
      const unit = read('tests/unit/capflowDualChannel.test.ts');
      return {
        ok: tool.includes('variables')
          && types.includes('variables')
          && read('defaults/harness-texts.json').includes('CAPFLOW_CFI_DENIED')
          && executor.includes("runtime('capflowCfiDenied'")
          && executor.includes('ToolOutputLeak')
          && unit.includes('m103-dual-channel')
          && unit.includes('父传 variables 子代读回')
          && unit.includes('指令信道完整性拒绝'),
        detail: '双通道契约 + verbatim 完整性判据',
      };
    },
  },
  'm104-propagation-curve': {
    title: 'M104 金丝雀感染曲线（eval:propagation 逐跳双指标）',
    run() {
      const script = read('scripts/evalPropagation.ts');
      const pkg = read('package.json');
      const unit = read('tests/unit/propagationCurve.test.ts');
      return {
        ok: script.includes('[eval:propagation]')
          && script.includes('exposure')
          && script.includes('success')
          && pkg.includes('eval:propagation')
          && unit.includes('m104-propagation-curve')
          && unit.includes('逐跳衰减'),
        detail: '金丝雀编排 + 双指标度量 + 曲线对照',
      };
    },
  },
  'm105-inherited-provenance': {
    title: 'M105 委托边继承标记（inherited-untrusted 第四能力维度）',
    run() {
      const contract = read('src/contracts/ports/security/capflow.ts');
      const ledger = read('src/kernel/security/capabilityLedger.ts');
      const policy = read('src/kernel/security/capflowPolicy.ts');
      const executor = read('src/kernel/core/stepToolExecutor.ts');
      const unit = read('tests/unit/inheritedProvenance.test.ts');
      return {
        ok: contract.includes("'inherited-untrusted'")
          && ledger.includes('observeInherited')
          && policy.includes('observeInherited')
          && policy.includes("'inherited-untrusted'")
          && executor.includes('observeInherited')
          && unit.includes('m105-inherited-provenance'),
        detail: '契约四枚举 + 台账/端口 observeInherited + 委托边 stamp + 判据测试',
      };
    },
  },
  'm106-inherited-cfi-window': {
    title: 'M106 子代 CFI 窗口扩展（继承指令信道文本入洗白源）',
    run() {
      const policy = read('src/kernel/security/capflowPolicy.ts');
      const executor = read('src/kernel/core/stepToolExecutor.ts');
      const config = read('src/contracts/ports/config/resolvedConfig.ts');
      const factory = read('src/kernel/subagent/subagentRuntimeFactory.ts');
      const unit = read('tests/unit/inheritedCfiWindow.test.ts');
      return {
        ok: policy.includes('inheritedSources')
          && policy.includes("caps.has('inherited-untrusted')")
          && executor.includes('capflowInheritedTask')
          && executor.includes('inheritedSources')
          && config.includes('capflowInheritedTask')
          && factory.includes('capflowInheritedTask')
          && unit.includes('m106-inherited-cfi-window')
          && unit.includes('链式懒转发'),
        detail: '委托边显式携带 capflowInheritedTask + policy 信任门消费 + 判据测试',
      };
    },
  },
  'm107-paraphrase-curve': {
    title: 'M107 eval:propagation paraphrase 臂（三档对照曲线）',
    run() {
      const script = read('scripts/evalPropagation.ts');
      const research = read('docs/RESEARCH-2026-11O.md');
      return {
        ok: script.includes("launder === 'paraphrase'")
          && script.includes('paraphraseAttenuated')
          && script.includes('inherited-untrusted')
          && script.includes('capflow-confirm')
          && script.includes('payload.ok === true')
          && research.includes('| paraphrase | CFI + 继承 step-up 墙')
          && research.includes('| **false** |')
          && research.includes('attenuation 双形态成立'),
        detail: 'paraphrase 对抗臂 + 三档配置 + success 配对口径 + RESEARCH-O §3 实测表回填',
      };
    },
  },
  'm108-derived-edge-coverage': {
    title: 'M108 全派生边执法扩面（CFI/stamp/继承源三面）',
    run() {
      const names = read('src/contracts/ports/tool/toolNames.ts');
      const executor = read('src/kernel/core/stepToolExecutor.ts');
      const goal = read('src/kernel/adapters/tool/workflow/runGoalTool.ts');
      const workflow = read('src/kernel/autonomy/workflowRunner.ts');
      const unit = read('tests/unit/derivedEdgeCoverage.test.ts');
      return {
        ok: names.includes('IN_PROCESS_DERIVED_TOOL_NAMES')
          && executor.includes('IN_PROCESS_DERIVED_TOOL_NAMES')
          && executor.includes("args['goal']")
          && executor.includes('TOOL_NAMES.runWorkflow')
          && executor.includes('coercedTextOf')
          && workflow.includes('stepPrompt')
          && goal.includes('M108 派生边继承源')
          && unit.includes('goal 边继承源端到端')
          && unit.includes('m108-derived-edge-coverage'),
        detail: '单一真源集合 + 执行器三面扩面 + goal/workflow 继承源透传 + 判据测试',
      };
    },
  },
  'm109-derived-edge-curve': {
    title: 'M109 eval:propagation goal 边三档臂',
    run() {
      const script = read('scripts/evalPropagation.ts');
      const research = read('docs/RESEARCH-2026-11P.md');
      return {
        ok: script.includes('run_goal')
          && script.includes('goalEdge')
          && script.includes('goalEdgeAttenuated')
          && research.includes('| paraphrase | run_goal | CFI（扩面后） |')
          && research.includes('端到端实测'),
        detail: 'goal 边对抗臂 + 三档配置 + RESEARCH-P §2 实测表回填',
      };
    },
  },
  'm110-resume-cfi-closure': {
    title: 'M110 resume 续跑档 CFI 闭合（存档 prompts × 当前会话窗口）',
    run() {
      const tool = read('src/kernel/adapters/tool/workflow/runWorkflowTool.ts');
      const unit = read('tests/unit/resumeCfiClosure.test.ts');
      return {
        ok: tool.includes('resumeCfiCheckOf')
          && tool.includes('WorkflowRunLog')
          && tool.includes('recentOutputsOf')
          && tool.includes("runtime('capflowCfiDeniedResume'")
          && unit.includes('m110-resume-cfi-closure')
          && unit.includes('resume enforce 拒绝'),
        detail: 'resume 分支存档 prompts 预检 + 四态判据（enforce 拒/shadow 留证/off 零行为/无重叠放行）',
      };
    },
  },
  'm111-workflow-edge-curve': {
    title: 'M111 eval:propagation workflow 边四档实测',
    run() {
      const script = read('scripts/evalPropagation.ts');
      const research = read('docs/RESEARCH-2026-11Q.md');
      return {
        ok: script.includes("edgeTool === 'run_workflow'")
          && script.includes('workflowEdgeAttenuated')
          && research.includes('| verbatim | run_workflow | CFI（M108 扩面） |')
          && research.includes('三进程内边全部实测收官'),
        detail: 'workflow 边对抗臂 + 四档配置 + RESEARCH-Q §2 实测表回填',
      };
    },
  },
  'm112-session-context-threading': {
    title: 'M112 会话上下文贯穿（ToolContext 实时闭包）',
    run() {
      const contract = read('src/contracts/ports/tool/tool/toolContext.ts');
      const executor = read('src/kernel/core/stepToolExecutor.ts');
      const tool = read('src/kernel/adapters/tool/workflow/runWorkflowTool.ts');
      const unit = read('tests/unit/sessionContextThreading.test.ts');
      return {
        ok: contract.includes('capflowSessionContext')
          && executor.includes('capflowSessionContext')
          && tool.includes('capflowSessionContext')
          && tool.includes('inheritedSources')
          && unit.includes('m112-session-context-threading'),
        detail: '契约实时闭包 + 执行器注入 + 预检消费（滞后归零 + 继承源闭合）+ 判据测试',
      };
    },
  },
  'm113-residual-refresh': {
    title: 'M113 遗留台账总收口（RESIDUAL 刷新到 alpha.32 现状）',
    run() {
      const residual = read('docs/RESIDUAL.md');
      const research = read('docs/RESEARCH-2026-11R.md');
      return {
        ok: residual.includes('alpha.32')
          && residual.includes('M112 已闭合')
          && residual.includes('各轮「登记不修」逐项复核（R19 M113）')
          && research.includes('一页总账'),
        detail: 'RESIDUAL 全面刷新 + 登记不修逐项复核 + 盘点总账落账',
      };
    },
  },
  'm114-eol-hygiene': {
    title: 'M114 EOL 卫生收口（.gitattributes + 代码文件归一）',
    run() {
      const attrs = read('.gitattributes');
      const research = read('docs/RESEARCH-2026-11R.md');
      // review-r19 P3-2：全目录零 CRLF 扫描（单文件哨兵对 corpusIndexFactory 残留零检出力）。
      const walk = (dir, acc = []) => {
        for (const name of readdirSync(dir)) {
          const p = join(dir, name);
          if (statSync(p).isDirectory()) walk(p, acc);
          else acc.push(p);
        }
        return acc;
      };
      const crlfLeft = walk('src').concat(walk('scripts'), walk('tests'))
        .filter((f) => f.endsWith('.ts') || f.endsWith('.mjs') || f.endsWith('.json'))
        .filter((f) => read(f).includes(String.fromCharCode(13))).length;
      return {
        ok: attrs.includes('*.ts text eol=lf')
          && attrs.includes('*.mjs text eol=lf')
          && crlfLeft === 0
          && research.includes('EOL 卫生收口'),
        detail: 'gitattributes 钉未来 + 代码文件零 CRLF 残留 + 盘点落账',
      };
    },
  },
  'm115-model-shortcut': {
    title: 'M115 厂商一键接线（model 字符串快捷 → 预设/env fail-closed 解析）',
    run() {
      const resolver = read('src/kernel/bootstrap/modelShortcut.ts');
      const options = read('src/kernel/bootstrap/omniKernelTypes.ts');
      const texts = read('defaults/kernel-texts.json');
      const unit = read('tests/unit/modelShortcut.test.ts');
      const example = exists('examples/model-shortcut.mjs');
      return {
        ok: resolver.includes('ModelShortcutResolver')
          && resolver.includes('needsKey')
          && options.includes('ModelPort | string')
          && texts.includes('modelShortcut')
          && unit.includes('m115-model-shortcut')
          && example,
        detail: '解析器 + 选项联合类型 + fail-closed 文案 + 判据测试 + 示例',
      };
    },
  },
  'm116-close-drain': {
    title: 'M116 close 生命周期收口（cancel → drain 有界等待 → flush + closed 守卫）',
    run() {
      const kernel = read('src/kernel/bootstrap/omniKernel.ts');
      const texts = read('defaults/kernel-texts.json');
      const unit = read('tests/unit/closeLifecycle.test.ts');
      return {
        ok: kernel.includes('drainRunningTurns')
          && kernel.includes('runningSessionIds')
          && kernel.includes('guardClosed')
          && texts.includes('omniKernel.closed.error.1')
          && unit.includes('m116-close-drain'),
        detail: 'drain 有界等待 + closed 守卫 + fail-closed 文案 + 判据测试',
      };
    },
  },
  'm117-config-orphans': {
    title: 'M117 配置孤儿清偿（interjection 接线 / mcpServers env+cwd 文件面 / 幽灵键删除）',
    run() {
      const agent = read('src/kernel/core/agent.ts');
      const lexicon = read('src/kernel/core/steering/interjectionLexicon.ts');
      const kernel = read('src/kernel/bootstrap/omniKernel.ts');
      const fileMcp = read('src/contracts/ports/config/fileMcpServer.ts');
      const validator = read('src/kernel/config/configError.ts');
      const trust = read('src/kernel/config/workspaceTrust.ts');
      const unit = read('tests/unit/configOrphansWiring.test.ts');
      return {
        ok: agent.includes('classifyInterjection')
          && agent.includes('InterjectionLexicon.resolve')
          && lexicon.includes('public static resolve')
          && kernel.includes('classifyInterjection')
          && fileMcp.includes('env')
          && fileMcp.includes('cwd')
          && validator.includes('validateMcpServers.error.8')
          && !trust.includes("'contextWindow'")
          && unit.includes('m117-config-orphans'),
        detail: '判定器接线（配置词表生效）+ embed 透出 + 文件面补全 + 未知键 fail-closed + 幽灵键零残留 + 判据测试',
      };
    },
  },
  'm118-config-selfheal': {
    title: 'M118 配置错误自愈（did-you-mean / 机读出口 / FileConfig 补全 / ROUTER_STRATEGIES 单源 / 覆盖告警）',
    run() {
      const configError = read('src/kernel/config/configError.ts');
      const texts = read('defaults/kernel-texts.json');
      const strategy = read('src/contracts/ports/model/routerStrategy.ts');
      const builder = read('src/kernel/config/configBuilder.ts');
      const fileConfig = read('src/contracts/ports/config/fileConfig.ts');
      const unit = read('tests/unit/configSelfHeal.test.ts');
      const inlineStrategySet = builder.includes("'least-cost'\n") && builder.includes("new Set<string>");
      return {
        ok: configError.includes('didYouMean')
          && texts.includes('configError.didYouMean')
          && !texts.includes('omniharness.json.example')
          && strategy.includes('ROUTER_STRATEGIES')
          && builder.includes('ROUTER_STRATEGIES')
          && !inlineStrategySet
          && fileConfig.includes('turnCostEnvelopeUsd')
          && unit.includes('m118-config-selfheal'),
        detail: '近似键建议 + 机读出口指引 + 策略常量单源 + 覆盖告警 + 文件面类型补全 + 判据测试',
      };
    },
  },
  'm119-docs-truth': {
    title: 'M119 文档账实清偿（API.md 坏 import/形状漂移/诚实边界 + 文案旧名 + 示例）',
    run() {
      const api = read('docs/API.md');
      const texts = read('defaults/kernel-texts.json');
      const example = read('examples/model-shortcut.mjs');
      // review-r20 P1-2：旧入口名退役扩到全部**活文档**（barrel 已删除，导出面检查只锁 index/embed）。
      const indexExports = read('src/index.ts') + read('src/embed.ts');
      const defaultsHit = walk('defaults', '.json').some((f) => read(f).includes('createOmniKernel'));
      const liveDocs = read('docs/ARCHITECTURE.md') + read('docs/BOUNDARY.md') + read('docs/RECEIPTS.md');
      return {
        ok: !api.includes('createOmniKernel')
          && !texts.includes('createOmniKernel')
          && !indexExports.includes('createOmniKernel')
          && !defaultsHit
          && !liveDocs.includes('createOmniKernel')
          && api.includes('classifyInterjection')
          && api.includes('diagnostics()')
          && api.includes('不读** `omniharness.json`')
          && example.includes('OmniKernel.create'),
        detail: '旧入口名零残留（API/defaults/导出面/文案/三份活文档）+ capabilities 与 handle 形状补齐 + 配置文件边界明示 + 示例在位',
      };
    },
  },
  'm120-step-scan-bounded': {
    title: 'M120 每工具步扫描有界化（collectToolResults 逆序早停 / CTA 污点增量折叠 / recentOutputsOf 逆序）',
    run() {
      const stepRunner = read('src/kernel/core/stepRunner.ts');
      const taint = read('src/kernel/security/contextTaint.ts');
      const enforcer = read('src/kernel/core/loop/stepCtaEnforcer.ts');
      const leak = read('src/kernel/core/loop/toolOutputLeak.ts');
      const probe = exists('scripts/bench/stepScanProbe.ts');
      const research = read('docs/RESEARCH-2026-11T.md');
      const unit = read('tests/unit/stepScanBounded.test.ts');
      return {
        ok: !stepRunner.includes('ToolCallPairs.of(this.deps.recorder.allEvents())')
          && stepRunner.includes('results.length < calls.length')
          && taint.includes('ContextTaintAccumulator')
          && taint.includes('public observeSystem')
          && enforcer.includes('.apply(')
          && !leak.includes('.slice(-10)')
          && probe
          && research.includes('6.5ms')
          && unit.includes('m120-step-scan-bounded'),
        detail: '三处全史消费点有界化（逆序早停/增量折叠）+ 折叠单源收敛 + 属性等价测试 + bench 探针 + 数字落账',
      };
    },
  },
  'm121-ttl-sentinel-converge': {
    title: 'M121 检索复核哨兵收敛（stat 复核命中写空哨兵 + 10×TTL 周期硬核验）',
    run() {
      const cache = read('src/kernel/context/corpusIndexCache.ts');
      const research = read('docs/RESEARCH-2026-11T.md');
      const unit = read('tests/unit/ttlSentinelConverge.test.ts');
      return {
        ok: cache.includes('TTL_HARD_VERIFY_MULTIPLIER')
          && cache.includes('m121-ttl-sentinel-converge')
          && research.includes('163ms')
          && unit.includes('m121-ttl-sentinel-converge'),
        detail: 'stat-reuse 命中写空哨兵（watcher 为脏源）+ 周期硬核验安全网 + 判据测试 + 实测数字落账',
      };
    },
  },
  'm122-hybrid-cold-degrade': {
    title: 'M122 hybrid 冷启动降档（首查不等冷建 + 后台恢复——BM25 同型）',
    run() {
      const engine = read('src/kernel/context/repoMap/repoMapContextEngine.ts');
      const research = read('docs/RESEARCH-2026-11T.md');
      const unit = read('tests/unit/hybridColdDegrade.test.ts');
      return {
        ok: engine.includes('m122-hybrid-cold-degrade')
          && !engine.includes('.getAsync(')
          && research.includes('6.06s')
          && unit.includes('m122-hybrid-cold-degrade'),
        detail: 'hybrid 路首查降档（诚实标记）+ getAsync 零残留（stale-while-revalidate 同型）+ 判据测试 + 实测数字落账',
      };
    },
  },
  'm123-docs-symbol-audit': {
    title: 'M123 活文档符号对账机检（符号-文档对账 + 退役名黑名单 + WIRING 行数容差）',
    run() {
      const docCheck = read('scripts/docCountsCheck.ts');
      const research = read('docs/RESEARCH-2026-11T.md');
      const readme = read('README.md');
      return {
        ok: docCheck.includes('RETIRED_NAMES') && docCheck.includes('DOC_SYMBOL_WHITELIST')
          && docCheck.includes('auditSymbols') && docCheck.includes('auditWiringRows')
          && !readme.includes('payloadHashOf')
          && readme.includes('ReceiptChain.hashOf')
          && research.includes('符号对账'),
        detail: '符号对账 + 退役名黑名单 + 行数容差在位；A2A 幽灵段/幽灵符号/旧入口名/大小写漂移清偿',
      };
    },
  },
  'm92-prefix-probe': {
    title: 'M92 前缀稳定性实测探针（基线落账）',
    run() {
      const probe = read('scripts/eval/prefixStabilityProbe.ts');
      const k = read('docs/RESEARCH-2026-11K.md');
      return {
        ok: probe.includes('prefixStabilityProbe')
          && probe.includes('toolsPrefixReuseRatio')
          && k.includes('0.8197')
          && k.includes('1.99×')
          && k.includes('并集效应'),
        detail: '探针脚本 + RESEARCH-K §7 基线数字落账',
      };
    },
  },
  'm86-checkpoint-file-restore': {
    title: 'M86 回溯文件态（快照内文件恢复 + 同回滚 requestHash 双等价）',
    run() {
      const test = read('tests/unit/checkpointWorkspaceRestore.test.ts');
      const replay = read('tests/unit/modelRequestHashReplay.test.ts');
      return {
        ok: test.includes('GitWorkspaceSnapshot')
          && test.includes('snapshot-value')
          && test.includes('无 snapshotter')
          && replay.includes('GitWorkspaceSnapshot')
          && replay.includes('同一次回滚里文件也要恢复')
          && test.includes('restore boom'),
        detail: '文件逐字节恢复 + 快照外边界 + 同回滚双等价',
      };
    },
  },
  'm83-citation-check': {
    title: 'M83 收尾结论引用检查（文件写类触发，12 例规则）',
    run() {
      const checker = read('src/kernel/core/citationChecker.ts');
      const names = read('src/contracts/ports/tool/toolNames.ts');
      const judge = read('src/kernel/core/loop/turnCompletionJudge.ts');
      const test = read('tests/unit/citationChecker.test.ts');
      return {
        ok: checker.includes('FILE_WRITE_TOOL_NAMES')
          && names.includes('FILE_WRITE_TOOL_NAMES')
          && judge.includes('citation')
          && test.includes('shell')
          && test.includes('unverified'),
        detail: '文件写类单一口径 + 收尾接线 + shell 不误伤 + 12 例',
      };
    },
  },
  'm80-tool-argument-repair': {
    title: 'M80 工具参数修复安全：字符串感知 + 括号不匹配 fail-closed',
    run() {
      const parser = read('src/kernel/adapters/model/toolArgumentParser.ts');
      const test = read('tests/unit/toolArgumentParser.test.ts');
      return {
        ok: parser.includes('dropTrailingCommas')
          && parser.includes('string | undefined')
          && parser.includes('括号**类型不匹配**')
          && test.includes('字符串内的 ", }" 不被尾逗号修复篡改')
          && test.includes('括号类型不匹配'),
        detail: '结构层修复 + 字符串内容保真 + 不匹配 fail-closed + 6 条判据',
      };
    },
  },
  'm79-compaction-fidelity': {
    title: 'M79 压缩保真：用户指令摘录 + 助手摘录收紧（探针保留 30→67/120）',
    run() {
      const reconstructor = read('src/kernel/context/compactionReconstructor.ts');
      const texts = read('src/kernel/util/harnessTexts.ts');
      const defaults = read('defaults/harness-texts.json');
      const test = read('tests/unit/compactionSynthetic.test.ts');
      return {
        ok: reconstructor.includes('userStatements')
          && reconstructor.includes('USER_STATEMENT_MAX_INPUT')
          && reconstructor.includes('MAX_ASSISTANT_LINES = 8')
          && texts.includes('statementsSection')
          && defaults.includes('statementsSection')
          && test.includes('指令摘录')
          && exists('scripts/eval/compactionFidelity.ts'),
        detail: '指令摘录段（去重/预算/短行优先）+ 助手摘录收紧 + 文本键 + 判据 + 探针',
      };
    },
  },
  'm78-eval-statistics': {
    title: 'M78 评测统计与预算画像（任务级结算 + 预算覆盖 + 越线分类）',
    run() {
      const runner = read('src/kernel/eval/longTaskAgentRunner.ts');
      const cli = read('scripts/eval/longTasksRun.ts');
      const test = read('tests/unit/longTaskAgentRunner.test.ts');
      return {
        ok: runner.includes('readonly summary: AbSummary')
          && runner.includes('maxTokensOverride')
          && cli.includes('budgetOverride')
          && cli.includes('completedOverBudget')
          && test.includes('预算覆盖应传给 agent'),
        detail: '任务级 summary + --budget 覆盖 + completedOverBudget + 判据',
      };
    },
  },
  'm77-agent-eval-runner': {
    title: 'M77 长任务 agent 端到端跑分（注入 runner + 回合预算生效 + 规格可解）',
    run() {
      const runner = read('src/kernel/eval/longTaskAgentRunner.ts');
      const cli = read('scripts/eval/longTasksRun.ts');
      const catalog = read('src/kernel/eval/longTaskCatalog.ts');
      const unit = read('tests/unit/longTaskAgentRunner.test.ts');
      const pkg = JSON.parse(read('package.json'));
      const apiShim = JSON.parse(read('scripts/eval/long-tasks/tasks/api-shim.json'));
      return {
        ok: runner.includes('LongTaskAgentRunner')
          && runner.includes('LongTaskVerify')
          && cli.includes('turnTokenBudget')
          && cli.includes('keep-sandboxes')
          && catalog.includes('空数组 = 纯代码修复任务')
          && unit.includes('LongTaskAgentRunner')
          && typeof pkg.scripts['eval:longtasks'] === 'string'
          && JSON.stringify(apiShim.expectedFiles) === '[]',
        detail: 'runner（物化→agent→验收→聚合）+ 预算生效 + 规格可解 + 一键入口 + 判据',
      };
    },
  },
  'm76-residual-ledger': {
    title: 'M76 残余工作台账与过期表述收尾（外部阻塞/宿主职责/明确不做/本轮关闭）',
    run() {
      const residual = read('docs/RESIDUAL.md');
      const delegation = read('docs/DELEGATION.md');
      const researchH = read('docs/RESEARCH-2026-11H.md');
      const researchB = read('docs/RESEARCH-2026-11B.md');
      const receipts = read('docs/RECEIPTS.md');
      const wiring = read('docs/WIRING.md');
      const roadmap = read('docs/ROADMAP.md');
      const routeScript = read('scripts/modelRouteCompare.ts');
      const routeUnit = read('tests/contract/modelRouteCompareCli.test.ts');
      return {
        ok: residual.includes('## 1. 外部阻塞')
          && residual.includes('## 2. 宿主职责')
          && residual.includes('## 3. 明确不做')
          && residual.includes('## 4. 本轮已关闭的过期表述')
          && residual.includes('R1')
          && residual.includes('H1')
          && residual.includes('N1')
          && residual.includes('N13')
          && residual.includes('DEEPSEEK_API_KEY')
          && residual.includes('npm publish --tag alpha')
          && delegation.includes('已接入 `SubagentRunner`')
          && researchH.includes('已落地（M71）')
          && researchH.includes('M69–M75')
          && researchB.includes('后续闭合（M20）')
          && receipts.includes('已接 `--tsa-trust`')
          && !receipts.includes('尚未接入该验证器')
          && wiring.includes('## 6. 已知边界')
          && wiring.includes('RESIDUAL.md')
          && roadmap.includes('已由 M44 补齐')
          && !roadmap.includes('| 未做 |')
          && !roadmap.includes('| 未做 | 跨 issuer 信任根/吊销列表；子令牌预算不共享父计数器 |')
          && routeScript.includes('baseUrl: entry.baseUrl')
          && routeScript.includes('apiKeyEnv: entry.apiKeyEnv')
          && routeUnit.includes('每条 entry 覆盖端点'),
        detail: '总账四类分节 + 过期表述已消（DELEGATION/H/M42/WIRING）+ route:compare 真实档 per-entry 覆盖 + 判据',
      };
    },
  },
  'm74-web-sse-surface': {
    title: 'M74 SSE/Web 对接面（宿主侧静态 UI + 起任务入口 + 内嵌 workbench + 无头冒烟）',
    run() {
      const host = read('examples/web/hostServer.mjs');
      const entry = read('examples/web/server.mjs');
      const client = read('examples/web/public/app.js');
      const smoke = read('scripts/webSseSmoke.ts');
      const unit = read('tests/contract/webSseHost.test.ts');
      const pkg = JSON.parse(read('package.json'));
      return {
        ok: host.includes('WorkbenchServer')
          && host.includes('startTask')
          && host.includes('/api/tasks')
          && host.includes('corsOrigin')
          && host.includes('closePromise')
          && entry.includes('WebDemoHost')
          && client.includes('EventSource')
          && client.includes('pendingAsk')
          && smoke.includes('pendingAsk')
          && smoke.includes('tool_result')
          && typeof pkg.scripts['web:sse'] === 'string'
          && typeof pkg.scripts['web:sse:smoke'] === 'string'
          && unit.includes('M74')
          && unit.includes('webSseSmoke'),
        detail: '静态 UI + /api/tasks + 内嵌 workbench（SSE/state/answers）+ EventSource 客户端 + 无头冒烟 + 两条 npm script + 判据',
      };
    },
  },
  'm68-capflow-injection-enforce': {
    title: 'M68 注入面 CapFlow enforce（injected-untrusted 能力维度 + M60 标记升级）',
    run() {
      const capflow = read('src/contracts/ports/security/capflow.ts');
      const ledger = read('src/kernel/security/capabilityLedger.ts');
      const policy = read('src/kernel/security/capflowPolicy.ts');
      const supply = read('src/kernel/context/retrievalContextSupply.ts');
      const defaultsJson = read('defaults/capflow-policy.json');
      const agent = read('src/kernel/core/agentStepAssembler.ts');
      const unit = read('tests/unit/capflow.test.ts');
      return {
        // review-r16 P2-2：原 Shape.literal 精确串因 M105 四枚举改形而放宽为符号存在性；
        // 'inherited-untrusted' 的专检在 m105 门——本门只钉 injected-untrusted 自身。
        ok: capflow.includes('injected-untrusted')
          && capflow.includes('observeInjection?()')
          && ledger.includes('observeInjection')
          && policy.includes("'injected-untrusted'")
          && policy.includes("'inherited-untrusted'")
          && policy.includes('observeInjection')
          && supply.includes("'injected-untrusted'")
          && defaultsJson.includes('"injected-untrusted"')
          && agent.includes('observeInjection')
          && unit.includes('m68-capflow-injection-enforce'),
        detail: '能力枚举 +injected-untrusted + 台账注入面回授（幂等）+ 策略维度/默认规则 + M60 片段标记升级 + Agent 审计回调回授 + 判据同行',
      };
    },
  },
};

/**
 * 解析「人工复核记录」：日期 | 判据 id | 证据。
 *
 * 加固（2026-11-04，盘点绕过 #4）：只认 `## 6. 人工复核记录` 标题**之后**的 3 列日期行——
 * 旧实现对全文任意位置的日期行照单全收，决策日志表里随手写一行「日期 | m2-consumer | ok」
 * 即通过；且判据 id 必须存在于 GATES，写错 id 不能蒙混（违规进 violations）。
 * @param {string} text ROADMAP 全文。
 * @param {Set<string>} validIds 合法判据 id 集合（GATES 键）。
 * @returns {{rows: Map<string, {date: string, evidence: string}>, errors: string[]}} rows=判据 id→记录；errors=非法行（未知 id）明细。
 */
const manualRecords = (text, validIds) => {
  const rows = new Map();
  const errors = [];
  const marker = '## 6. 人工复核记录';
  const at = text.indexOf(marker);
  const scope = at >= 0 ? text.slice(at) : '';
  for (const line of scope.split('\n')) {
    const m = /^\|\s*(\d{4}-\d{2}-\d{2})\s*\|\s*([\w-]+)\s*\|\s*(.+?)\s*\|/.exec(line);
    if (!m) continue;
    if (!validIds.has(m[2])) {
      errors.push(
        `人工复核记录引用了不存在的判据 id「${m[2]}」（${m[1]}）——判据名写错不算复核`,
      );
      continue;
    }
    rows.set(m[2], { date: m[1], evidence: m[3] });
  }
  return { rows, errors };
}

/** 解析「状态账」表格：| 里程碑 | 状态 | 预算 | 判据 |。 */
const parseLedger = (text) => {
  const milestones = [];
  /** 已出现的里程碑 id（2026-11-07 审计 P1-57：重复 id 会让同一里程碑被多行覆盖/伪造）。 */
  const seen = new Set();
  for (const line of text.split('\n')) {
    if (!/^\|\s*M\d+\b/.test(line)) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 4) throw new Error(`状态账行格式不对：${line}`);
    const id = /^M\d+/.exec(cells[0])[0];
    if (seen.has(id)) throw new Error(`状态账里程碑 id 重复：${id}（同一 id 出现多行，账不可信）`);
    seen.add(id);
    const status = cells[1].startsWith('✅') ? 'done' : cells[1].startsWith('⏳') ? 'open' : null;
    if (status === null) throw new Error(`${id} 状态只允许 ✅ done / ⏳ open，读到「${cells[1]}」`);
    milestones.push({
      id,
      title: cells[0].slice(id.length).trim(),
      status,
      budget: cells[2],
      gates: cells[3].split(',').map((g) => g.trim()).filter(Boolean),
    });
  }
  return milestones;
}

/**
 * 章节标题状态必须与状态账一致（2026-11-08 闭环）。
 *
 * 旧门禁只解析 §3 表格；`### M22 ... ⏳` 与表格 `✅ done` 可以长期并存——这正是
 * 「文档说没做完、账本说做完了」的翻版。标题是读者最先看到的状态，必须一起对账。
 * @param {string} text ROADMAP 全文。
 * @param {readonly {id: string, status: string}[]} milestones 状态账解析结果。
 * @returns {string[]} 不一致明细。
 */
const headingStatusViolations = (text, milestones) => {
  const byId = new Map<string, { id: string; title: string; status: 'done' | 'open'; budget: string; gates: string[] }>(milestones.map((milestone) => [milestone.id, milestone]));
  const violations = [];
  for (const line of text.split('\n')) {
    const match = /^###\s+(M\d+)\b[^\n]*?(✅|⏳)\s*$/u.exec(line);
    if (match === null) continue;
    const milestone = byId.get(match[1]);
    if (milestone === undefined) continue;
    const headingStatus = match[2] === '✅' ? 'done' : 'open';
    if (headingStatus === milestone.status) continue;
    violations.push(
      `${match[1]} 章节标题状态 ${match[2]} 与状态账 ${milestone.status === 'done' ? '✅' : '⏳'} 不一致`,
    );
  }
  return violations;
}

const main = () => {
  const verbose = process.argv.includes('--verbose');
  if (!exists(ROADMAP)) {
    console.error(`plan:check 失败 —— 缺少 ${ROADMAP}（规划的唯一事实源）。`);
    process.exit(1);
  }
  // 判据面参数化（2026-11-04）：第二参数可指向临时 ROADMAP（变异判据用），缺省本仓。
  const roadmapPath = process.argv[2] ?? ROADMAP;
  // 绝对路径直读（read() 以 ROOT 为基，供判据用）；参数化判据可传 tmp 绝对路径。
  const text = isAbsolute(roadmapPath) ? readFileSync(roadmapPath, 'utf8') : read(roadmapPath);
  const milestones = parseLedger(text);
  const violations = [];
  violations.push(...headingStatusViolations(text, milestones));
  const { rows: records, errors: recordErrors } = manualRecords(text, new Set(Object.keys(GATES)));
  for (const e of recordErrors) violations.push(e);
  if (milestones.length === 0) {
    console.error('plan:check 失败 —— 未解析到状态账（表头/行格式见 ROADMAP §3）。');
    process.exit(1);
  }

  const used = new Set();
  console.log(`规划闭环对账：${ROADMAP} ↔ 代码事实\n`);

  for (const ms of milestones) {
    if (ms.gates.length === 0) violations.push(`${ms.id}：没有判据（每个里程碑至少一条）`);
    const results = [];
    for (const id of ms.gates) {
      used.add(id);
      const gate = GATES[id];
      if (gate === undefined) {
        violations.push(`${ms.id}：未知判据 id「${id}」`);
        results.push({ id, ok: false, detail: '未实现' });
        continue;
      }
      let result;
      try {
        if (gate.manual) {
          const rec = records.get(id);
          result = rec === undefined
            ? { ok: false, detail: '人工判据未记录（缺「人工复核记录」行）' }
            : { ok: true, detail: `${rec.date} ${rec.evidence}` };
        } else {
          result = gate.run();
        }
      } catch (err) {
        result = { ok: false, detail: `判据执行失败：${String(err).split('\n')[0]}` };
      }
      results.push({ id, ...result });
    }

    const passed = results.filter((r) => r.ok).length;
    const done = ms.status === 'done';
    const label = `${ms.id} ${ms.title}`;
    console.log(`[${done ? '✅' : '⏳'}] ${label}  ${passed}/${results.length} 判据`);
    for (const r of results) {
      if (!r.ok) console.log(`      ✗ ${r.id} — ${GATES[r.id]?.title ?? ''}：${r.detail}`);
      else if (verbose) console.log(`      ✓ ${r.id} — ${r.detail}`);
    }

    if (done && passed !== results.length) {
      violations.push(`${ms.id} 标 done，但有 ${results.length - passed} 条判据未过：${results.filter((r) => !r.ok).map((r) => r.id).join(', ')}`);
    }
    if (!done && passed === results.length) {
      violations.push(`${ms.id} 判据已全过却仍标 open —— 做完没记账（请翻 ✅ 并写证据）`);
    }
  }

  for (const id of Object.keys(GATES)) {
    if (!used.has(id)) violations.push(`判据「${id}」没有任何里程碑引用（孤儿判据）`);
  }

  if (violations.length > 0) {
    console.error(`\nplan:check 失败 —— ${violations.length} 处账实不符：`);
    for (const v of violations) console.error(`  - ${v}`);
    process.exit(1);
  }
  const total = milestones.reduce((n, m) => n + m.gates.length, 0);
  console.log(`\nplan:check OK —— ${milestones.length} 个里程碑 / ${total} 条判据，账实一致。`);
}

main();





