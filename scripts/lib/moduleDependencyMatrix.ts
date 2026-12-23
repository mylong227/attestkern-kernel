import { DependencyCycles } from './dependencyCycles.ts';
import { moduleInterfaces } from './moduleInterfaces.ts';
import type { SourceDependencies, SourceDependency } from './sourceDependencies.ts';

/** ADR-001 的扫描归属。目录按完整路径段匹配，未登记目录不能静默落入相邻模块。 */
const domains = {
  'runtime-core': ['core'],
  'model-access': ['adapters/model'],
  tools: ['adapters/tool', 'adapters/browser', 'adapters/diff', 'adapters/lsp', 'adapters/media', 'adapters/plan',
    'adapters/todo', 'adapters/workspace', 'media', 'native'],
  'context-memory': ['context', 'retrieval', 'search', 'adapters/embedding', 'adapters/memory', 'adapters/retrieval'],
  'policy-safety': ['security', 'supervisor', 'adapters/approval', 'adapters/decision', 'adapters/escalation',
    'adapters/identity', 'adapters/isolation', 'adapters/policy', 'adapters/sandbox', 'adapters/vault'],
  'audit-receipts': ['receipts', 'governance', 'adapters/event', 'adapters/receipts'],
  persistence: ['adapters/storage', 'adapters/kv', 'adapters/spill'],
  'extensions-autonomy': ['plugin', 'skill', 'autonomy', 'evolution', 'capability', 'asset', 'automation', 'subagent', 'worker'],
  'protocols-host': ['workbench', 'protocol', 'rpc', 'transport', 'adapters/mcp', 'adapters/live', 'adapters/user'],
  'evaluation-ops': ['eval', 'observability', 'maintenance', 'adapters/telemetry'],
  composition: ['composition', 'bootstrap', 'config'],
  'kernel-util': ['util'],
} as const;

const publicOwners = new Map([
  ['src/tools.ts', 'tools'], ['src/sandbox.ts', 'policy-safety'],
  ['src/receipts.ts', 'audit-receipts'], ['src/governance.ts', 'audit-receipts'],
  ['src/maintenance.ts', 'evaluation-ops'], ['src/eval.ts', 'evaluation-ops'],
  ['src/mcp.ts', 'protocols-host'], ['src/agui.ts', 'protocols-host'], ['src/protocolsPublic.ts', 'protocols-host'],
  ['src/workbench.ts', 'protocols-host'], ['src/workbenchView.ts', 'protocols-host'],
]);
const folders = new Map<string, string>(Object.entries(domains).flatMap(([id, dirs]) => dirs.map(dir => [dir, id] as const)));

// 工作台的独立 SDK 和内嵌启动入口共用同一个宿主装配，归属协议宿主。
const workbenchBinding = 'src/kernel/composition/workbenchHostFactory.ts';

// 环境入口必须保留在规则 8 指定的唯一路径。环境读取与字段 schema 均不能装配运行时。
const environment = new Set([
  'src/kernel/config/kernelEnv.ts', 'src/kernel/config/childProcessEnvironment.ts', 'src/kernel/config/api/adapterEnvironment.ts',
]);

const owner = (file: string): string | undefined => {
  if (environment.has(file)) return 'environment';
  if (file.startsWith('src/kernel/config/schema/')) return 'config-schema';
  if (file === workbenchBinding) return 'protocols-host';
  const [, layer, domain, adapter] = file.split('/');
  if (!domain) return publicOwners.get(file) ?? 'entry';
  if (layer === 'contracts' || layer === 'foundation') return layer;
  if (layer === 'protocols') return 'protocols-host';
  if (layer !== 'kernel') return undefined;
  return folders.get(domain === 'adapters' ? 'adapters/' + adapter : domain);
};

type ModuleDeclarations = Pick<SourceDependencies, 'declared' | 'publicEntries' | 'namedEntries'>;
interface ModuleInterface {
  readonly consumers: readonly (keyof typeof domains)[];
  readonly deferred?: boolean;
}
const interfaces: ReadonlyMap<string, ModuleInterface> = new Map(Object.entries(moduleInterfaces));

interface Counts {
  runtime: number;
  type: number;
}

/** 只比较确切的文件边和成环的有向模块边，禁止用删除旧边抵消新边。 */
export class ModuleDependencyMatrix {
  public readonly violations: string[] = [];
  public readonly coreViolations: string[] = [];
  private readonly debt = new Set<string>();
  private readonly rows = new Map<string, Map<string, Counts>>();
  private readonly groups: Array<{ graph: string; modules: string[] }> = [];

  public constructor(files: readonly string[], edges: readonly SourceDependency[], manifest: ModuleDeclarations) {
    for (const file of files) {
      const id = owner(file);
      if (!id) this.violations.push(`文件未登记模块归属 ${file}`);
      else if (!this.rows.has(id)) this.rows.set(id, new Map());
      if (interfaces.has(file) && !manifest.namedEntries.has(file)) {
        this.violations.push(`仓内入口只允许具名转发 ${file}`);
      }
    }
    for (const edge of edges) this.record(edge, manifest);
    this.findCycles('runtime');
    this.findCycles('all');
  }

  public get baseline(): string[] {
    return [...this.debt].sort();
  }

  public report(): string[] {
    const lines = [
      '### 模块依赖矩阵',
      '',
      '每项为目标模块及运行时边数 / 类型边数。按源文件、目标文件和边类型去重，省略模块内依赖和零值。',
      '',
      '| 来源 | 依赖目标（运行时 / 类型） |',
      '| --- | --- |',
    ];
    for (const from of [...this.rows.keys()].sort()) {
      const row = this.rows.get(from)!;
      const targets = [...row.keys()].sort().map(to => {
        const counts = row.get(to)!;
        return `${to} (${counts.runtime} / ${counts.type})`;
      });
      lines.push(`| ${from} | ${targets.join(' · ') || '—'} |`);
    }
    lines.push('');
    for (const graph of ['runtime', 'all', 'capabilities', 'capabilitiesWithTypes']) {
      const components = this.groups.filter(group => group.graph === graph);
      const names = components.map(group => group.modules.join('、')).sort();
      const scope = graph.startsWith('capabilities') ? '只看能力模块' : '含组合层和工具层';
      const mode = graph === 'runtime' || graph === 'capabilities' ? '运行时' : '计入类型后';
      lines.push(`- ${scope}，${mode}有 ${components.length} 个多模块强连通分量${names.length ? '，涉及 ' + names.join(' | ') : ''}。`);
    }
    const total = (from: string, to: string): number => {
      const edges = this.rows.get(from)?.get(to);
      return edges ? edges.runtime + edges.type : 0;
    };
    lines.push(`- 核心到旧工具层 ${total('runtime-core', 'kernel-util')} 条，基础层到契约 ${total('foundation', 'contracts')} 条。两项均含类型引用，不能登记为存量。`);
    const count = (prefix: string) => this.baseline.filter(line => line.startsWith(prefix)).length;
    lines.push(`- [存量明细](../scripts/module-dependencies.baseline.txt)含 ${count('internal ')} 条内部路径引用、${count('cycle ')} 条分图登记的成环模块边。`);
    return lines;
  }

  private record(edge: SourceDependency, manifest: ModuleDeclarations): void {
    const { from, to, kind } = edge;
    const source = owner(from);
    const target = owner(to);
    const key = `${kind} ${from} -> ${to}`;
    if (source === 'runtime-core' && target !== 'runtime-core' && target !== 'contracts' && target !== 'foundation') {
      this.coreViolations.push(`core 不得 import 具体实现 ${key}`);
    }
    if (!source || !target) {
      this.violations.push('依赖未登记模块 ' + key);
      return;
    }
    const surface = interfaces.get(to);
    if (surface?.deferred && kind === 'runtime' && !edge.deferred) {
      this.violations.push('装配入口必须按需加载 ' + key);
    }
    if (from.startsWith('src/kernel/workbench/') && !to.startsWith('src/kernel/workbench/') &&
      target !== 'foundation' && target !== 'contracts' && to !== workbenchBinding) {
      this.violations.push('工作台只能经宿主端口访问内核 ' + key);
    }
    if (source === target) return;
    if (interfaces.has(from)) this.violations.push('仓内入口不得转发其他模块 ' + key);
    if ((source === 'environment' || source === 'config-schema') && target !== 'contracts' && target !== 'foundation') {
      this.violations.push('环境和配置 schema 不得依赖装配或能力实现 ' + key);
    }
    const row = this.rows.get(source)!;
    const counts = row.get(target) ?? { runtime: 0, type: 0 };
    counts[kind]++;
    row.set(target, counts);
    if (surface) {
      if (!manifest.namedEntries.has(to) || !surface.consumers.some(id => id === source)) this.debt.add('internal ' + key);
      return;
    }
    if (source === 'runtime-core' || source === 'entry' || target === 'foundation' || target === 'contracts') return;
    // 启动层只调用环境入口和 schema 公开面，不能访问子进程实现或内部范围表。
    if (source === 'composition' && (to === 'src/kernel/config/kernelEnv.ts' ||
      to === 'src/kernel/config/schema/configSlice.ts' || to === 'src/kernel/config/schema/networkEgressShape.ts')) return;
    if (from.startsWith('src/kernel/composition/') || from.startsWith('src/kernel/bootstrap/')) return;
    if (publicOwners.has(to) && manifest.publicEntries.has(to) && manifest.declared.get(source)?.has(target)) return;
    this.debt.add('internal ' + key);
  }

  private findCycles(graph: 'runtime' | 'all'): void {
    const adjacency = new Map<string, Set<string>>();
    for (const [from, row] of this.rows) {
      const targets = [...row].filter(([, counts]) => graph === 'all' || counts.runtime > 0);
      adjacency.set(from, new Set(targets.map(([to]) => to)));
    }
    // 能力模块子图的成环边是全图成环边的子集，不重复登记。
    const capabilities = new Map<string, Set<string>>();
    const include = (id: string) => id !== 'composition' && id !== 'kernel-util' && id !== 'entry';
    for (const [from, targets] of adjacency) {
      if (include(from)) capabilities.set(from, new Set([...targets].filter(include)));
    }
    for (const modules of DependencyCycles.components(capabilities)) {
      this.groups.push({ graph: graph === 'runtime' ? 'capabilities' : 'capabilitiesWithTypes', modules: modules.sort() });
    }
    for (const modules of DependencyCycles.components(adjacency)) {
      this.groups.push({ graph, modules: modules.sort() });
      for (const from of modules) {
        for (const to of adjacency.get(from)!) {
          if (modules.includes(to)) this.debt.add(`cycle ${graph} ${from} -> ${to}`);
        }
      }
    }
  }
}
