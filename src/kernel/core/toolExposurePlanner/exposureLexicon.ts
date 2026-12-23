import type { ToolCategory } from './toolCategory.ts';

export interface ExposureLexicon {
  categories(): readonly ToolCategory[];
  reason(key: 'noTools' | 'noCategoryHit' | 'matched', values?: Record<string, string>): string;
}
