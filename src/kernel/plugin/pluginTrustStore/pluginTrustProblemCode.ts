/** 信任判定失败原因（机读；日志/诊断用，不抛裸异常）。 */
export type PluginTrustProblemCode =
  /** 记录里没有该插件（从未由宿主安装，或记录被删）。 */
  | 'record-missing'
  /** 记录格式版本未知（新版本写入、旧宿主读取）。 */
  | 'record-unknown-version'
  /** 记录文件不可读 / 非 JSON / 形状非法。 */
  | 'record-corrupt'
  /** 磁盘清单摘要与安装时不一致（清单被改写）。 */
  | 'digest-mismatch';
