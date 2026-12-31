import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { ConformanceBaselineGuard, ConformanceProjection } from '../dist/eval.js';
import type { ConformanceBaseline } from '../dist/eval.js';
import { ConformanceBuild } from './conformanceBuild.ts';
import type { ConformanceEvidence } from './conformanceEvidence.ts';
import { ProtocolCases } from './protocolCases.ts';
import { protocolFailures } from './protocolFailures.ts';

type Receipt = ReturnType<ConformanceEvidence['report']>;
type Suite = { name: string; assertionResults: { title: string; status: string }[] };

/** 重新检查原始坐标、要求集和当前构建，然后实际运行各行指向的合同测试。 */
class ProtocolReport {
  private readonly cases = new ProtocolCases().rows();
  private readonly build = new ConformanceBuild(process.cwd());
  private readonly directory: string;

  public constructor(directory: string) { this.directory = resolve(directory); }

  private identity(record: Receipt): void {
    const current = this.build.verify();
    const root = 'node_modules/@modelcontextprotocol/conformance';
    const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
    if (record.inputs !== current.inputs || record.runtime !== current.runtime || record.node !== current.node ||
        record.revision !== this.build.revision() || record.server.mode !== 'local' ||
        record.runner !== JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version ||
        record.requirementsHash !== hash(join(root, 'requirements', '2026-07-28.yaml')) ||
        record.baseline !== hash('defaults/conformance-baseline.json') || !record.report.ok) {
      throw new Error('运行记录与本地构建、来源或基线不符，请重新运行 conformance:run');
    }
  }

  private checkRows(record: Receipt): string[] {
    const baseline = JSON.parse(readFileSync('defaults/conformance-baseline.json', 'utf8')) as ConformanceBaseline;
    const ids = Object.keys(protocolFailures).sort();
    if (baseline.expectedFailures.length || record.cliStatus !== 0) throw new Error('本地验收要求零预期失败且官方 CLI 成功');
    const folders = readdirSync(this.directory);
    const checked: Receipt['rows'] = [];
    for (const [scenario, required] of Object.entries(baseline.requiredChecks!).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
      const matches = folders.filter(name => name.replace(/-\d{4}-\d\d-\d\dT[\d-]+Z$/u, '') === 'server-' + scenario);
      if (matches.length !== 1) throw new Error('场景目录不唯一 ' + scenario);
      const raw = JSON.parse(readFileSync(join(this.directory, matches[0], 'checks.json'), 'utf8')) as
        { id: string; status: string; errorMessage?: string }[];
      const scored: string[] = [];
      for (const [index, { id, status, errorMessage }] of raw.entries()) {
        checked.push({ id, status, position: index + 1, scenario });
        if (status !== 'INFO' && status !== 'SKIPPED') scored.push(id);
        if (status === 'FAILURE' || status === 'WARNING') throw new Error('须复核诊断 ' + id + ' ' + errorMessage);
      }
      if (JSON.stringify(scored.sort()) !== JSON.stringify(required)) throw new Error('计分项漂移 ' + scenario);
    }
    if (checked.length !== record.rows.length || checked.some(({ id, status, position, scenario }, index) => {
      const row = record.rows[index];
      return row.id !== id || row.status !== status || row.position !== position || row.scenario !== scenario;
    })) throw new Error('运行记录缺失或原始检查已改变');
    const recomputed = ConformanceProjection.project(checked, record.requirementSet, record.requirementsHash);
    const report = ConformanceBaselineGuard.compare(baseline, recomputed);
    if (!report.ok || JSON.stringify(record.results) !== JSON.stringify(recomputed.results)) throw new Error('计分不符');
    for (const id of ids) {
      if (recomputed.results[id] !== true) throw new Error('历史差异缺少通过证据 ' + id);
    }
    return ids;
  }

  private tests(): Map<string, Suite['assertionResults']> {
    const files = new Set(['unit/conformanceBuild', 'unit/conformanceProjection', 'unit/conformanceBaselineGuard', 'contract/mcpProtocolMatrix',
      'contract/mcpTaskLoop', 'unit/mcpTasks', 'unit/mcpSkills', 'unit/agUiConformanceVerifier',
      'unit/a2aTaskService', 'contract/a2aProtocolContract', 'contract/aguiServeWiring', 'unit/acpServer']);
    for (const row of this.cases) if (row.probe) files.add(row.probe[0]);
    const out = join(this.directory, 'protocol-tests.json');
    const result = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run',
      ...[...files].map(file => 'tests/' + file + '.test.ts'), '--reporter=json', '--outputFile=' + out], {
      windowsHide: true, timeout: 300_000, stdio: 'inherit',
    });
    if (result.status !== 0) throw new Error('协议测试未通过，未更新报告');
    const json = JSON.parse(readFileSync(out, 'utf8')) as { success: boolean; testResults: Suite[] };
    if (!json.success) throw new Error('测试运行器未报告成功');
    const results = new Map<string, Suite['assertionResults']>();
    for (const file of json.testResults) {
      results.set(relative('tests', file.name).replaceAll('\\', '/').replace(/\.test\.ts$/u, ''), file.assertionResults);
    }
    for (const file of files) if (!results.get(file)?.length) throw new Error('缺少合同测试文件 ' + file);
    return results;
  }

  public render(): string {
    const record = JSON.parse(readFileSync(join(this.directory, 'evidence.json'), 'utf8')) as Receipt;
    this.identity(record);
    const resolved = this.checkRows(record);
    const results = this.tests();
    this.identity(record);
    const lines = [
      '# 协议兼容与运行证据', '',
      '由 [protocolReport.ts](../scripts/protocolReport.ts) 从本地构建、实际测试与官方场景生成。重跑方法和范围见[实施记录](../history/P1_BATCH4_RESULTS.md)。', '',
      '## 本次运行', '',
      '- 基础提交 ' + record.revision + '。包含该提交之后待提交的工作树改动，以输入与运行产物摘要区分。',
      '- Node ' + record.node + '，' + record.npm + '，本机运行器 @modelcontextprotocol/conformance ' + record.runner +
        '。本轮保留原计分项并纳入新增条件检查。',
      '- 要求集 ' + record.requirementSet + '，SHA-256 ' + record.requirementsHash + '。',
      '- 构建输入 SHA-256 ' + record.inputs + '，运行产物 SHA-256 ' + record.runtime + '。',
      '- 本地 mcpServe 开启，receipts 与 workbench 关闭。server/discover 能力键 ' +
        record.server.capabilities?.join('、') + '。场景超时 ' + record.timeoutMs + ' ms。官方 CLI 退出码 ' + record.cliStatus +
        '，仓库基线核对通过。',
      '- 运行器显式安装[内存样例](../scripts/conformanceHost.ts)，只授权这些测试工具。默认宿主仍按实际接入的端口声明能力，未注册测试工具。', '',
      '## 逐方法兼容表', '',
      '表中每行只对应指定方向、入口和后端条件。通过表示关联断言成立，拒绝类断言也可能通过。RPC 夹具不证明外部产品互通。未验证行不作成功统计。', '',
      '| 协议 | 方向与传输 | 方法或事件 | 支持范围 | 开启条件或缺口 | 响应与拒绝 | 取消与结束 | 处理入口 | 实测 |',
      '|---|---|---|---|---|---|---|---|---|',
    ];
    const totals = new Map<string, number>();
    for (const row of this.cases) {
      const title = row.probe?.[1];
      let receipt = '未验证';
      if (row.probe && row.level !== '未验证') {
        const [file, fragment] = row.probe;
        const matched = results.get(file)?.filter(test => test.title.includes(fragment)) ?? [];
        if (!matched.length || matched.some(test => test.status !== 'passed')) throw new Error('缺少通过的用例 ' + fragment);
        receipt = '[通过 · ' + title + '](../tests/' + file + '.test.ts)';
      }
      totals.set(row.level, (totals.get(row.level) ?? 0) + 1);
      lines.push('| ' + [row.protocol, row.channel, row.name, row.level, row.condition, row.response, row.lifecycle,
        '[处理器](../src/' + row.handler + '.ts)', receipt].join(' | ') + ' |');
    }
    const rows = record.rows;
    const tally = (status: string) => rows.filter(item => item.status === status).length;
    const passed = Object.values(record.results).filter(Boolean).length;
    lines.push('', '以协议、方向、方法及后端条件为键共 ' + this.cases.length + ' 行。' +
      [...totals].map(([name, count]) => name + ' ' + count).join('，') + '。', '',
      '## 冻结的 MCP 场景', '',
      '只计要求文件 server 清单的 ' + new Set(rows.map(item => item.scenario)).size + ' 个场景。' +
      rows.length + ' 条原始记录中 ' + ['SUCCESS', 'FAILURE', 'WARNING', 'INFO', 'SKIPPED'].map(s => s + ' ' + tally(s)).join('，') +
      '。排除 INFO 与 SKIPPED，同一 ID 的任一次失败或警告均覆盖成功。独立计分 ' + Object.keys(record.results).length +
      ' 项，其中成功 ' + passed + '，未通过 ' + (Object.keys(record.results).length - passed) + '。这组数字不能换算为方法支持率。', '',
      '### 逐项归因', '',
      '下表复核历史差异 ' + resolved.length + ' 项。位置为本次 checks.json 中从 1 开始的序号，历史现象仅说明原失败原因。', '',
      '| 检查 ID | 位置 | 触发请求 | 所需条件 | 期望 | 历史现象 | 本次结果 |', '|---|---|---|---|---|---|---|');
    for (const id of resolved) {
      const matches = rows.filter(row => row.id === id).map(row => row.scenario + ' #' + row.position);
      lines.push('| ' + [id, matches.join('、'), ...protocolFailures[id].slice(0, 4), '通过'].join(' | ') + ' |');
    }
    lines.push('', '### 原始记录索引', '', '| 场景 | 序号 | ID | 状态 |', '|---|---:|---|---|');
    for (const row of rows) lines.push('| ' + [row.scenario, row.position, row.id, row.status].join(' | ') + ' |');
    return lines.join('\n') + '\n';
  }
}

const path = process.argv[2];
if (!path || process.argv.length !== 3) throw new Error('用法 node scripts/protocolReport.ts <本次 conformance 输出的 run 目录>');
const report = new ProtocolReport(path).render();
writeFileSync('docs/PROTOCOL_COMPATIBILITY.md', report, 'utf8');
