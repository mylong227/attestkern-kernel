/**
 * 检索期投毒闸门的候选项（最小投影）。
 *
 * 由 `RetrievalHit.doc` + 可选的长期记忆信任/时效标注投影而来；闸门只认这几个字段，
 * 不依赖具体检索后端或存储实现。
 */
export interface GateCandidate {
  /** 候选项 id（与 RetrievalDoc.id 对应）。 */
  readonly id: string;
  /** 可检索正文（注入扫描对象）。 */
  readonly text: string;
  /** 来源信任档；`untrusted` 在严格档下直接拒绝。 */
  readonly trust?: 'trusted' | 'untrusted' | undefined;
  /** 失效时间（ISO）；到点后拒绝召回（fail-closed，不自动删除）。 */
  readonly expiresAt?: string | undefined;
  /** 墓碑时间（ISO）；已墓碑化的事实拒绝召回。 */
  readonly tombstonedAt?: string | undefined;
}
