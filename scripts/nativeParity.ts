#!/usr/bin/env node
/**
 * 原生-TS 工具差分基座（PLAN-2026-11-M R9）——`npm run native:parity`。
 *
 * 同一 `ToolCall` 输入分别跑 JS 实现与 Rust 实现（attestkern_napi `call(JSON)` ABI），
 * 断言输出逐字节一致，输出**逐工具对等矩阵**。语义：
 * - `TOOL_NAME_ALIASES`（src/kernel/native/nativeBackend.ts）里放行的工具 = **已声明对等**：
 *   任何 diff 即退出码 1（放行了却行为漂移是缺陷）；
 * - 未放行的工具 = **缺口显式列出**（含首条 diff 摘要），不算红——对等推进的工作清单；
 * - `shell` / `rollback` 是禁区（R14）：永远不出现在放行矩阵，native 路径不接管。
 *
 * 用法（先 `npm run build`；Rust 侧需要 `npm run native:build` 产出的 native/attestkern_napi.node）：
 *   node scripts/nativeParity.ts            # 打矩阵，已声明对等工具 diff 即红
 *   node scripts/nativeParity.ts --verbose  # 追加全量 diff 明细
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 内核类带参数属性，按仓内惯例动态加载 dist 产物。 */
const importDist = async (relativePath: string) => {
  const base = REPO_ROOT.replace(/\\/g, '/');
  const url = new URL(`file:///${base}/dist/${relativePath}`);
  try {
    return await import(url.href);
  } catch (error) {
    const code = (error as { code?: string }).code;
    throw new Error(`无法加载 dist/${relativePath}（${code ?? String(error)}）。先执行 npm run build。`);
  }
};

interface ToolCallLike {
  readonly id: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}
interface ToolResultLike {
  readonly callId: string;
  readonly ok: boolean;
  readonly output?: string | undefined;
  readonly error?: string | undefined;
}
interface ToolInstanceLike {
  handle(call: ToolCallLike, context: { sessionId: string; workspaceRoot: string }): Promise<ToolResultLike>;
}
/** read_file 构造器只收 ledger；write_file/list_dir 收 workspaceRoot（首参）。 */
type ToolCtor = new (...args: unknown[]) => ToolInstanceLike;
interface NativeKernelLike {
  available(): boolean;
  failureReason(): string;
  setWorkspaceRoot(root: string): void;
  toolCall(name: string, args: Record<string, unknown>, callId: string): { ok: boolean; output: string; rejected?: boolean; error?: string };
}

/** 放行清单镜像（读 src/kernel/native/nativeBackend.ts 的 TOOL_NAME_ALIASES 块提取，防止两处漂移）。 */
const claimedNativeTools = (): ReadonlySet<string> => {
  const source = readFileSync(join(REPO_ROOT, 'src', 'kernel', 'native', 'nativeBackend.ts'), 'utf8');
  const block = /const TOOL_NAME_ALIASES: Readonly<Record<string, string>> = \{([^}]*)\}/u.exec(source)?.[1] ?? '';
  const claimed = new Set<string>();
  for (const match of block.matchAll(/([a-z_]+):\s*'/gu)) claimed.add(match[1] ?? '');
  claimed.delete('');
  return claimed;
};

/** 禁区（R14）：native 路径永不接管。 */
const FORBIDDEN = new Set(['shell', 'rollback']);

class NativeParity {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /** 物化一个确定性对比工作区（read/write/list 三工具的公共输入面）。 */
  private static sandbox(): { root: string; cleanup: () => void } {
    const root = mkdtempSync(join(tmpdir(), 'attestkern-native-parity-'));
    writeFileSync(join(root, 'readme.txt'), Array.from({ length: 20 }, (_, index) => `第 ${String(index + 1)} 行内容`).join('\n') + '\n', 'utf8');
    writeFileSync(join(root, 'empty.txt'), '', 'utf8');
    writeFileSync(join(root, 'bin.dat'), Buffer.from([0x4f, 0x4d, 0x00, 0x4e, 0x49]), null);
    const sub = join(root, 'sub');
    mkdirSync(join(sub, '\uE000'), { recursive: true });
    for (const name of ['a', 'b', '\u{10000}']) writeFileSync(join(sub, `${name}.txt`), `${name}\n`, 'utf8');
    return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
  }

  /** 一组差分用例（工具名 → 参数表；同一参数两边各跑一次）。 */
  private static cases(): readonly { readonly tool: string; readonly args: Record<string, unknown>; readonly label: string }[] {
    return [
      { tool: 'read_file', args: { path: 'readme.txt' }, label: '整读（行号+脚注）' },
      { tool: 'read_file', args: { path: 'readme.txt', offset: 3, limit: 4 }, label: '窗口 offset/limit' },
      { tool: 'read_file', args: { path: 'readme.txt', numbered: false }, label: '关闭行号' },
      { tool: 'read_file', args: { path: 'readme.txt', offset: 99 }, label: 'offset 越界' },
      { tool: 'read_file', args: { path: 'missing.txt' }, label: '文件不存在' },
      { tool: 'read_file', args: { path: 'empty.txt' }, label: '空文件' },
      { tool: 'read_file', args: { path: 'sub' }, label: '读目录' },
      { tool: 'read_file', args: { path: '../outside.txt' }, label: '路径越界' },
      { tool: 'list_dir', args: { path: '.' }, label: '列根目录' },
      { tool: 'list_dir', args: { path: 'sub' }, label: '列子目录' },
      { tool: 'list_dir', args: { path: 'nope' }, label: '目录不存在' },
      { tool: 'list_dir', args: {}, label: '缺省路径' },
      { tool: 'write_file', args: { path: 'new.txt', content: '中文🦀\n' }, label: '新建' },
      { tool: 'write_file', args: { path: 'readme.txt', content: '覆写内容\n' }, label: '覆写（.bak）' },
    ];
  }

  public static async main(argv: readonly string[]): Promise<number> {
    const verbose = argv.includes('--verbose');
    const dist = await importDist('index.js');
    const { NativeKernel } = await importDist('kernel/native/nativeKernel.js');
    const { FileContentLedger } = await importDist('kernel/adapters/tool/fs/fileContentLedger.js');
    const { ReadFileTool } = await importDist('kernel/adapters/tool/fs/readFileTool.js');
    const { ListDirTool } = await importDist('kernel/adapters/tool/fs/listDirTool.js');
    const { WriteFileTool } = await importDist('kernel/adapters/tool/fs/writeFileTool.js');
    const tools = new Map<string, (root: string) => ToolInstanceLike>([
      ['read_file', (root: string) => new (ReadFileTool as unknown as ToolCtor)(new FileContentLedger())],
      ['list_dir', (root) => new (ListDirTool as unknown as ToolCtor)(root)],
      ['write_file', (root) => new (WriteFileTool as unknown as ToolCtor)(root, new FileContentLedger())],
    ]);
    const native = new NativeKernel() as unknown as NativeKernelLike;
    if (!native.available()) {
      console.error(`[native:parity] 原生内核不可用：${native.failureReason()}（先 npm run native:build）`);
      return 2;
    }
    const claimed = claimedNativeTools();
    // 两侧各一个同内容沙箱：JS 与原生的写入互不可见（写用例前整体重置，避免顺序污染）。
    let jsBox = NativeParity.sandbox();
    // 读类用例两侧共用同一根（错误文案内嵌根路径，分箱会产生假差异）；写用例前才分箱。
    let nativeBox: { root: string; cleanup: () => void } = jsBox;
    const resetBoxes = (): void => {
      // 先释放 Rust 侧旧根句柄（Dir 仍开着，rm 会 EPERM），再重置，再指向新根。
      try {
        native.setWorkspaceRoot(REPO_ROOT);
      } catch {
        // 释放失败不阻断重置。
      }
      jsBox.cleanup();
      nativeBox.cleanup();
      jsBox = NativeParity.sandbox();
      nativeBox = NativeParity.sandbox();
    };
    const rows: { tool: string; label: string; status: 'PARITY' | 'DIFF' | 'GAP' | 'FORBIDDEN'; detail: string }[] = [];
    try {
      native.setWorkspaceRoot(nativeBox.root);
      for (const callCase of NativeParity.cases()) {
        if (callCase.tool === 'write_file') {
          resetBoxes();
          native.setWorkspaceRoot(nativeBox.root);
        }
        const nativeName = `fs.${callCase.tool}`;
        const jsCtor = tools.get(callCase.tool);
        if (jsCtor === undefined) {
          rows.push({ tool: callCase.tool, label: callCase.label, status: 'GAP', detail: 'JS 侧无实现映射' });
          continue;
        }
        const callId = `parity-${callCase.tool}-${rows.length}`;
        const call: ToolCallLike = { id: callId, name: callCase.tool, arguments: callCase.args };
        const js = await jsCtor(jsBox.root).handle(call, { sessionId: 'parity', workspaceRoot: jsBox.root });
        const raw = native.toolCall(nativeName, callCase.args, callId);
        // R34 分面：失败文案在 error 字段（缺省回落 output 兼容旧 .node），output = 部分输出。
        const nativeResult: ToolResultLike = {
          callId,
          ok: raw.ok,
          ...(raw.ok
            ? { output: raw.output }
            : {
                error: raw.error ?? raw.output,
                ...(raw.output !== '' && raw.error !== undefined ? { output: raw.output } : {}),
              }),
        };
        if (FORBIDDEN.has(callCase.tool)) {
          rows.push({ tool: callCase.tool, label: callCase.label, status: 'FORBIDDEN', detail: 'R14 禁区：native 不接管' });
          continue;
        }
        const jsText = js.ok ? (js.output ?? '') : (js.error ?? '');
        const nativeText = nativeResult.ok ? (nativeResult.output ?? '') : (nativeResult.error ?? '');
        const same = js.ok === nativeResult.ok && jsText === nativeText;
        if (same) {
          rows.push({ tool: callCase.tool, label: callCase.label, status: 'PARITY', detail: '逐字节一致' });
        } else {
          const offset = NativeParity.firstDiff(jsText, nativeText);
          const detail = `ok ${String(js.ok)}/${String(nativeResult.ok)}；首条差异 @${String(offset)}：JS「${jsText.slice(offset, offset + 60)}」 vs 原生「${nativeText.slice(offset, offset + 60)}」` +
            (verbose ? `\n  JS    = ${JSON.stringify(jsText.slice(0, 400))}\n  原生  = ${JSON.stringify(nativeText.slice(0, 400))}` : '');
          rows.push({ tool: callCase.tool, label: callCase.label, status: 'DIFF', detail });
        }
      }
    } finally {
      // 收尾把工作区根切回仓根（NativeContractCheck 同惯例）：释放 Rust 侧 Dir 句柄，
      // 临时目录才能删除；仍被占用时尽力而为（不 mask 主结果）。
      try {
        native.setWorkspaceRoot(REPO_ROOT);/* 释放两侧沙箱句柄 */
      } catch {
        // 释放失败不影响矩阵输出。
      }
      try {
        jsBox.cleanup();
      nativeBox.cleanup();
      } catch (error) {
        console.error(`[native:parity] 临时目录清理未完成（尽力而为）：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    console.log('\n原生-TS 工具对等矩阵（PARITY=已放行且逐字节一致 / DIFF=有差异 / GAP=未对等 / FORBIDDEN=禁区）\n');
    console.log('| 工具 | 用例 | 状态 | 说明 |');
    console.log('| ---- | ---- | ---- | ---- |');
    for (const row of rows) {
      console.log(`| ${row.tool} | ${row.label} | ${row.status} | ${row.detail.split('\n').join(' ')} |`);
    }
    const claimedRows = rows.filter((row) => FORBIDDEN.has(row.tool) === false);
    const violated = claimedRows.filter((row) => claimed.has(row.tool) && row.status !== 'PARITY');
    if (violated.length > 0) {
      console.error(`\n[native:parity] 红：${String(violated.length)} 条已放行工具存在行为漂移（TOOL_NAME_ALIASES 声明与实现不一致）`);
      return 1;
    }
    const gapCount = claimedRows.filter((row) => row.status !== 'PARITY').length;
    console.log(`\n[native:parity] OK —— 放行 ${String(claimed.size)} 工具全部对等；缺口 ${String(gapCount)} 条用例显式在列（未放行不 enforce）`);
    return 0;
  }

  /** 首个差异位置（字符偏移）。 */
  private static firstDiff(a: string, b: string): number {
    let index = 0;
    const max = Math.max(a.length, b.length);
    while (index < max && a[index] === b[index]) index += 1;
    return index;
  }

  public static isMain(): boolean {
    if (process.argv[1] === undefined) return false;
    const entry = resolve(process.argv[1]);
    const self = resolve(fileURLToPath(import.meta.url));
    return entry.toLowerCase() === self.toLowerCase();
  }
}

if (NativeParity.isMain()) {
  process.exitCode = await NativeParity.main(process.argv.slice(2));
}
