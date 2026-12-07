import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, relative, dirname } from 'node:path';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import type { ToolCall, ToolDefinition, ToolResult } from '../../../../contracts/ports/tool/tool.ts';
import { ErrorCode, OmniError } from '../../../../contracts/errors/omniError.ts';

/**
 * `/memories` 目录式记忆工具（R3，Anthropic memory tool 兼容形状）。
 *
 * 六命令与 Anthropic 官方 schema 逐字段对齐：`view / create / str_replace /
 * insert / delete / rename`。存储落 `<workspace>/.omniharness/longterm/memories/`
 * （独立于事实卡 memory.jsonl）；每命令是**写类**动作 ⇒ 工具名收进
 * `MUTATING_TOOL_NAMES`（审批/审计/串行与 remember 同级）。
 *
 * 路径语义：`path` 相对记忆根（如 `/notes/todo.md`），resolve 后必须仍在记忆根内
 *（PATH_OUTSIDE_WORKSPACE 语义，fail-closed）；`view` 目录列清单、文件回原文；
 * `str_replace` 无命中即拒（不静默成功）；`rename` 目标存在即拒（不覆盖）。
 */
export class MemoryDirectoryTool {
  /** 记忆根目录（绝对路径）。 */
  private readonly root: string;

  /** 工具定义（形状对齐 Anthropic memory tool）。 */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.memoryDirectory,
    description:
      '持久记忆目录（/memories）：跨会话存活。view/create/str_replace/insert/delete/rename 六命令；' +
      '路径相对 /memories 根（如 /notes/plan.md）。重要事实、决策、教训写这里。',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          enum: ['view', 'create', 'str_replace', 'insert', 'delete', 'rename'],
          description: '记忆操作命令',
        },
        path: { type: 'string', description: '记忆文件路径（相对 /memories，如 /notes/todo.md）' },
        view: { type: 'string', enum: ['text'], description: 'view 命令的形态（当前仅 text）' },
        file_text: { type: 'string', description: 'create 的完整文件内容' },
        old_str: { type: 'string', description: 'str_replace 的被替换文本（必须唯一命中）' },
        new_str: { type: 'string', description: 'str_replace / insert 的新文本' },
        insert_line: { type: 'number', description: 'insert 的目标行号（0 = 首行前）' },
        insert_text: { type: 'string', description: 'insert 的文本' },
        new_path: { type: 'string', description: 'rename 的目标路径' },
      },
      required: ['command', 'path'],
    },
  };

  /**
   * @param workspaceRoot 工作区根（记忆目录落其下 `.omniharness/longterm/memories/`）。
   */
  public constructor(workspaceRoot: string) {
    this.root = resolve(workspaceRoot, '.omniharness', 'longterm', 'memories');
  }

  /**
   * 执行记忆命令。
   * @param call 模型传入的工具调用。
   * @returns 命令回执；参数非法/路径越界/无命中 ok:false（fail-closed）。
   */
  public async handle(call: ToolCall): Promise<ToolResult> {
    const command = call.arguments['command'];
    const path = call.arguments['path'];
    if (typeof path !== 'string' || path === '') {
      return { callId: call.id, ok: false, error: `path 必填（相对 /memories 的路径）` };
    }
    let target: string;
    try {
      target = this.resolveWithin(path);
    } catch (error) {
      return { callId: call.id, ok: false, error: ErrorMessageText.of(error) };
    }
    switch (command) {
      case 'view':
        return this.view(call, target);
      case 'create':
        return this.create(call, target);
      case 'str_replace':
        return this.strReplace(call, target);
      case 'insert':
        return this.insert(call, target);
      case 'delete':
        return this.deletePath(call, target);
      case 'rename':
        return this.rename(call, target, call.arguments['new_path']);
      default:
        return {
          callId: call.id,
          ok: false,
          error: `command 必须是 view | create | str_replace | insert | delete | rename`,
        };
    }
  }

  /** 路径解析：必须落在记忆根内（fail-closed）。 */
  private resolveWithin(path: string): string {
    const normalized = path.startsWith('/') ? path.slice(1) : path;
    const target = resolve(this.root, normalized);
    const rel = relative(this.root, target);
    if (rel === '' || rel.startsWith('..') || resolve(this.root, rel) !== target) {
      throw new OmniError(ErrorCode.PATH_OUTSIDE_WORKSPACE, `记忆路径越界: ${path}`);
    }
    return target;
  }

  /** view：目录列清单 / 文件回原文（不存在 fail-closed）。 */
  private view(call: ToolCall, target: string): ToolResult {
    if (!existsSync(target)) {
      return { callId: call.id, ok: false, error: `记忆路径不存在: ${call.arguments['path'] as string}` };
    }
    if (statSync(target).isDirectory()) {
      const names = readdirSync(target).sort();
      const lines = names
        .map((name) => {
          const full = join(target, name);
          return statSync(full).isDirectory() ? `${name}/` : name;
        });
      return { callId: call.id, ok: true, output: lines.length === 0 ? '（空目录）' : lines.join('\n') };
    }
    return { callId: call.id, ok: true, output: readFileSync(target, 'utf8') };
  }

  /** create：新文件（已存在即拒，不静默覆盖）。 */
  private create(call: ToolCall, target: string): ToolResult {
    const text = call.arguments['file_text'];
    if (typeof text !== 'string') {
      return { callId: call.id, ok: false, error: `create 需要 file_text（完整内容）` };
    }
    if (existsSync(target)) {
      return { callId: call.id, ok: false, error: `记忆文件已存在（不覆盖）: ${call.arguments['path'] as string}` };
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text, { encoding: 'utf8' });
    return { callId: call.id, ok: true, output: `已创建 ${call.arguments['path'] as string}（${String(text.length)} 字符）` };
  }

  /** str_replace：唯一命中才替换；无命中/多命中即拒。 */
  private strReplace(call: ToolCall, target: string): ToolResult {
    const oldStr = call.arguments['old_str'];
    const newStr = call.arguments['new_str'];
    if (typeof oldStr !== 'string' || typeof newStr !== 'string' || oldStr === '') {
      return { callId: call.id, ok: false, error: `str_replace 需要 old_str 与 new_str` };
    }
    if (!existsSync(target) || statSync(target).isDirectory()) {
      return { callId: call.id, ok: false, error: `记忆文件不存在: ${call.arguments['path'] as string}` };
    }
    const content = readFileSync(target, 'utf8');
    const first = content.indexOf(oldStr);
    if (first < 0) {
      return { callId: call.id, ok: false, error: `old_str 无命中（不静默成功）` };
    }
    if (content.indexOf(oldStr, first + 1) >= 0) {
      return { callId: call.id, ok: false, error: `old_str 多处命中（请加长上下文保证唯一）` };
    }
    writeFileSync(target, content.slice(0, first) + newStr + content.slice(first + oldStr.length), 'utf8');
    return { callId: call.id, ok: true, output: `已替换（1 处）` };
  }

  /** insert：按行插入（0 = 文件首；行号超界即拒）。 */
  private insert(call: ToolCall, target: string): ToolResult {
    const text = call.arguments['insert_text'];
    if (typeof text !== 'string') {
      return { callId: call.id, ok: false, error: `insert 需要 insert_text` };
    }
    if (!existsSync(target) || statSync(target).isDirectory()) {
      return { callId: call.id, ok: false, error: `记忆文件不存在: ${call.arguments['path'] as string}` };
    }
    const rawLine = call.arguments['insert_line'];
    const line =
      typeof rawLine === 'number' && Number.isInteger(rawLine) && rawLine >= 0
        ? rawLine
        : -1;
    if (line < 0) {
      return { callId: call.id, ok: false, error: `insert_line 必须是非负整数（0 = 首行前）` };
    }
    const lines = readFileSync(target, 'utf8').split('\n');
    if (line > lines.length) {
      return { callId: call.id, ok: false, error: `insert_line 越界（文件共 ${String(lines.length)} 行）` };
    }
    lines.splice(line, 0, text);
    writeFileSync(target, lines.join('\n'), 'utf8');
    return { callId: call.id, ok: true, output: `已在第 ${String(line)} 行前插入` };
  }

  /** delete：文件或空目录（存在性检查后删除）。 */
  private deletePath(call: ToolCall, target: string): ToolResult {
    if (!existsSync(target)) {
      return { callId: call.id, ok: false, error: `记忆路径不存在: ${call.arguments['path'] as string}` };
    }
    rmSync(target, { recursive: true });
    return { callId: call.id, ok: true, output: `已删除 ${call.arguments['path'] as string}` };
  }

  /** rename：目标已存在即拒（不覆盖）。 */
  private rename(call: ToolCall, target: string, newPath: unknown): ToolResult {
    if (typeof newPath !== 'string' || newPath === '') {
      return { callId: call.id, ok: false, error: `rename 需要 new_path` };
    }
    if (!existsSync(target)) {
      return { callId: call.id, ok: false, error: `记忆路径不存在: ${call.arguments['path'] as string}` };
    }
    let dest: string;
    try {
      dest = this.resolveWithin(newPath);
    } catch (error) {
      return { callId: call.id, ok: false, error: ErrorMessageText.of(error) };
    }
    if (existsSync(dest)) {
      return { callId: call.id, ok: false, error: `目标已存在（不覆盖）: ${newPath}` };
    }
    mkdirSync(dirname(dest), { recursive: true });
    renameSync(target, dest);
    return { callId: call.id, ok: true, output: `已重命名 ${call.arguments['path'] as string} → ${newPath}` };
  }
}

/** 错误文案（内部小助手；避免 import core 的 ErrorMessage——本工具住 adapters 层）。 */
const ErrorMessageText = {
  of(error: unknown): string {
    // 两处调用点的 catch 只接 `resolveWithin` 抛出的 OmniError；String 分支是
    // 防御性兜底（未来 catch 面扩大时的类型安全出口），当前不可达。
    /* v8 ignore next 2 */
    if (error instanceof OmniError) return `${error.code}: ${error.message}`;
    return String(error);
  },
};
