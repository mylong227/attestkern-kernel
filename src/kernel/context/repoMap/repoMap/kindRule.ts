import type { SymbolKind } from "./symbolKind.ts";

export interface KindRule {
  readonly kind: SymbolKind;
  // 捕获组 1 = 名称；匹配后取该行作为签名。
  readonly pattern: RegExp;
}
