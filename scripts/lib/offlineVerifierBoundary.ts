import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SourceGraph } from './sourceGraph.ts';

/** Checks the complete local dependency closure of the offline verification entry points. */
export class OfflineVerifierBoundary {
  public static violations(root: string): string[] {
    const pending = ['src/kernel/receipts/auditPack/auditPacks.ts', 'scripts/verifyReceipts.ts']
      .map((file) => resolve(root, file));
    const visited = new Set<string>();
    const violations: string[] = [];
    const network = /^(?:node:)?(?:http|https|net|tls|dns)(?:\/|$)|^undici$/;
    while (pending.length > 0) {
      const file = pending.pop()!;
      if (visited.has(file)) continue;
      visited.add(file);
      let text: string;
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        violations.push(`${file}: offline verifier dependency is unreadable`);
        continue;
      }
      for (const specifier of SourceGraph.importSpecifiers(text)) {
        if (network.test(specifier)) violations.push(`${file}: offline verifier imports ${specifier}`);
        if (specifier.startsWith('.')) {
          const dependency = SourceGraph.resolveSpecifier(file, specifier);
          if (dependency !== undefined) pending.push(dependency);
        }
      }
      if (/\bfetch\s*\(/.test(text)) violations.push(`${file}: offline verifier calls fetch`);
    }
    return violations;
  }
}
