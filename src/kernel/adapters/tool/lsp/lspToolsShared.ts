import type { ToolCall } from '../../../../contracts/ports/tool/tool.ts';
import type { LspLocation } from '../../../../contracts/ports/tool/lsp.ts';
import { KernelTexts } from '../../../util/kernelTexts.ts';

/**
 * LspToolsShared —— 由本文件原顶层函数归并而来（每个方法对应一个原函数，语义与签名逐字保留）。
 */
export class LspToolsShared {
  /** 把文件+1-based 区间渲染成编辑器友好的一行定位（file:line:col）。 */
  public static renderLocation(loc: LspLocation): string {
    const { start } = loc.range;
    return `${loc.uri}:${start.line}:${start.character}`;
  }

  /** 校验并提取 file / line / character（1-based 编辑器坐标）。 */
  public static parseTarget(
    call: ToolCall,
  ): { file: string; line: number; character: number } | { readonly error: string } {
    const file = String(call.arguments['file'] ?? '').trim();
    if (file === '') {
      return { error: KernelTexts.get('lspToolsShared.parseTarget.error.1') };
    }
    const line = Number(call.arguments['line']);
    const character = Number(call.arguments['character']);
    if (!Number.isInteger(line) || line < 1) {
      return { error: KernelTexts.get('lspToolsShared.parseTarget.error.2') };
    }
    if (!Number.isInteger(character) || character < 1) {
      return { error: KernelTexts.get('lspToolsShared.parseTarget.error.3') };
    }
    return { file, line, character };
  }
}
