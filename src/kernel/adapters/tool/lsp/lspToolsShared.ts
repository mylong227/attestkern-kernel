import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { LspLocation } from '../../../../contracts/ports/tool/lsp/lspLocation.ts';
import { WorkspaceGuard } from '../../../util/workspaceGuard.ts';

/**
 * LspToolsShared —— 由本文件原顶层函数归并而来（每个方法对应一个原函数，语义与签名逐字保留）。
 */
export class LspToolsShared {
  /** 把文件+1-based 区间渲染成编辑器友好的一行定位（file:line:col）。 */
  public static renderLocation(loc: LspLocation): string {
    const { start } = loc.range;
    return `${loc.uri}:${start.line}:${start.character}`;
  }

  /**
   * 工作区边界校验（2026-11-10 审计）。
   *
   * 旧实现只校验「非空」，模型可让语言服务器打开工作区外任意文件（内容进服务器、
   * hover/诊断/符号结果再回灌上下文），绕过 fs 工具统一的工作区白名单。
   * @param file 模型给出的路径（相对或绝对）。
   * @param workspaceRoot 工作区根（空串 = 调用方未提供，跳过校验）。
   * @returns 越界时的错误文案；在界内为 undefined。
   */
  public static outsideWorkspace(file: string, workspaceRoot: string | undefined): string | undefined {
    if (workspaceRoot === undefined || workspaceRoot.trim() === '') return undefined;
    if (new WorkspaceGuard(workspaceRoot).isInside(file)) return undefined;
    return `路径越界: "${file}" 不在工作区 ${workspaceRoot} 内（LSP 工具只允许工作区内文件）`;
  }

  /** 校验并提取 file / line / character（1-based 编辑器坐标）。 */
  public static parseTarget(
    call: ToolCall,
    workspaceRoot?: string,
  ): { file: string; line: number; character: number } | { readonly error: string } {
    const file = String(call.arguments['file'] ?? '').trim();
    if (file === '') {
      return { error: `缺少文件参数: file` };
    }
    const outside = LspToolsShared.outsideWorkspace(file, workspaceRoot);
    if (outside !== undefined) {
      return { error: outside };
    }
    const line = Number(call.arguments['line']);
    const character = Number(call.arguments['character']);
    if (!Number.isInteger(line) || line < 1) {
      return { error: `line 必须是 >=1 的整数（编辑器行号）` };
    }
    if (!Number.isInteger(character) || character < 1) {
      return { error: `character 必须是 >=1 的整数（编辑器列号）` };
    }
    return { file, line, character };
  }
}
