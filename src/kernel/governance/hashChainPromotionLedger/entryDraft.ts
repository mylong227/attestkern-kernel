import type { PromotionLedgerEntry } from "../../../contracts/ports/runtime/evolution.ts";
import type { Skill } from '../../../contracts/ports/skill/skill.ts';

/** 待入链条目草稿（链字段由台账计算）。 */
export interface EntryDraft {
  readonly ts: string;
  readonly action: PromotionLedgerEntry['action'];
  readonly skills?: readonly Skill[] | undefined;
  readonly promoted?: { readonly name: string; readonly source: string } | undefined;
  readonly rollbackTo?: number | undefined;
}
