import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { McpProtocol } from '../dist/protocols/mcp/mcpProtocol.js';
import type { ConformanceCheck, ConformanceObservation, ConformanceReport } from '../dist/eval.js';
import { Shape } from '../dist/foundation/shape/shape.js';
import { ConformanceBuild } from './conformanceBuild.ts';

/** 只导出场景坐标、检查结果和可复算的运行身份。原始响应和 CLI 日志不进入报告。 */
export class ConformanceEvidence {
  private readonly build = new ConformanceBuild(process.cwd());
  private readonly verified = this.build.verify();
  private readonly revision = this.build.revision();
  private readonly rows: { scenario: string; position: number; id: string; status: string }[] = [];

  public collect(scenario: string, checks: readonly ConformanceCheck[]): void {
    for (const [index, check] of checks.entries()) {
      this.rows.push({ scenario, position: index + 1, id: check.id, status: check.status });
    }
  }

  public async discover(localUrl: string) {
    const method = McpProtocol.METHOD_SERVER_DISCOVER;
    const version = McpProtocol.PROTOCOL_VERSION_V2;
    const response = await fetch(localUrl, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { 'content-type': 'application/json', accept: 'application/json', 'mcp-method': method, 'mcp-protocol-version': version },
      body: JSON.stringify({
        jsonrpc: '2.0', method, id: 1,
        params: { _meta: { [McpProtocol.META_PROTOCOL_VERSION]: version, [McpProtocol.META_CLIENT_CAPABILITIES]: {} } },
      }),
    });
    const data: unknown = await response.json();
    if (!response.ok || !Shape.isObject(data) || !Shape.isObject(data['result']) ||
        !Shape.isObject(data['result']['capabilities'])) throw new Error('本地 MCP 发现失败');
    return Object.keys(data['result']['capabilities']).sort();
  }

  public report(observation: ConformanceObservation, report: ConformanceReport, run: {
    runner: string; capabilities?: string[]; timeoutMs: number; baseline: string; cliStatus: number;
  }) {
    const latest = this.build.verify();
    if (latest.inputs !== this.verified.inputs || latest.runtime !== this.verified.runtime ||
        this.build.revision() !== this.revision) throw new Error('核验期间构建或提交发生变化');
    const pkg: unknown = JSON.parse(readFileSync(run.runner, 'utf8'));
    const npm = /^npm\/[\d.]+/u.exec(process.env['npm_config_user_agent'] ?? '')?.[0] ?? 'unknown';
    return {
      ...this.verified, revision: this.revision, npm,
      runner: Shape.isObject(pkg) && typeof pkg['version'] === 'string' ? pkg['version'] : 'unknown',
      baseline: createHash('sha256').update(run.baseline).digest('hex'),
      server: run.capabilities ? { mode: 'local', mcpServe: true, receipts: false, workbench: false,
        capabilities: run.capabilities } : { mode: 'external' },
      timeoutMs: run.timeoutMs, cliStatus: run.cliStatus, ...observation, report, rows: this.rows,
    };
  }
}
