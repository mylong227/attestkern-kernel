import type { AgUiConformanceVerdict } from '../../contracts/ports/protocols/agUiConformanceVerdict.ts';

/**
 * AG-UI 官方 1.0 事件流一致性验证器（P1-D）。
 *
 * 三道 fail-closed 门禁：
 * 1. Schema 基线 drift：基线摘要必须等于钉住的官方 tarball SHA-256（换版本/被篡改即红）；
 * 2. Schema 优先于正文：每个事件的 type 必须在官方 31 事件全集内，未知类型即红；
 * 3. conformance stream：RUN_STARTED 必须为首且唯一，RUN_FINISHED/RUN_ERROR 必须为终且唯一。
 * 基线由宿主注入（可从 defaults/ag-ui-conformance-baseline.json 读取），内核零网络。
 */
export class AgUiConformanceVerifier {
  private static readonly HASH = /^[a-f0-9]{64}$/u;

  private constructor() {}

  /**
   * @param baseline 注入的官方 Schema 基线（不可信输入）。
   * @param expectedSha256 钉住的官方 tarball 摘要（drift 判定基准）。
   * @param events 事件流（每项含 type 字符串）。
   */
  public static verify(
    baseline: unknown,
    expectedSha256: string,
    events: readonly unknown[],
  ): AgUiConformanceVerdict {
    if (!AgUiConformanceVerifier.validBaseline(baseline) ||
        !AgUiConformanceVerifier.HASH.test(expectedSha256) ||
        !Array.isArray(events)) {
      return AgUiConformanceVerifier.reject(['INVALID_INPUT'], []);
    }
    const reasons: string[] = [];
    if (baseline.tarballSha256 !== expectedSha256) reasons.push('SCHEMA_DRIFT');
    const allowed = new Set(baseline.eventTypes);
    const types = events.map((event) =>
      typeof event === 'object' && event !== null && typeof (event as { type?: unknown }).type === 'string'
        ? (event as { type: string }).type : '');
    const unknownTypes = [...new Set(types.filter((type) => !allowed.has(type)))];
    if (unknownTypes.length > 0) reasons.push('UNKNOWN_EVENT_TYPE');
    const streamReasons = AgUiConformanceVerifier.streamCheck(types);
    reasons.push(...streamReasons);
    if (!AgUiConformanceVerifier.toolPairs(events)) reasons.push('TOOL_CALL_SEQUENCE');
    return {
      conformant: reasons.length === 0,
      reasons,
      eventCount: events.length,
      unknownTypes,
    };
  }

  /** 基线形状守卫（补齐 kernal/util Shape 不可跨 protocols 层的空缺）。 */
  private static validBaseline(value: unknown): value is import('../../contracts/ports/protocols/agUiSchemaBaseline.ts').AgUiSchemaBaseline {
    if (typeof value !== 'object' || value === null) return false;
    const item = value as Record<string, unknown>;
    return typeof item['vendor'] === 'string' && item['vendor'].trim() !== '' &&
      typeof item['version'] === 'string' && item['version'].trim() !== '' &&
      typeof item['tarballSha256'] === 'string' && AgUiConformanceVerifier.HASH.test(item['tarballSha256']) &&
      typeof item['schemaUrl'] === 'string' && item['schemaUrl'].trim() !== '' &&
      Array.isArray(item['eventTypes']) && item['eventTypes'].every((type) => typeof type === 'string' && type.trim() !== '');
  }

  /** RUN_STARTED 首且唯一，终事件末且唯一；空流单独拒绝。 */
  private static streamCheck(types: readonly string[]): readonly string[] {
    if (types.length === 0) return ['EMPTY_STREAM'];
    const reasons: string[] = [];
    const starts = types.filter((type) => type === 'RUN_STARTED').length;
    const ends = types.filter((type) => type === 'RUN_FINISHED' || type === 'RUN_ERROR').length;
    if (starts !== 1) reasons.push('RUN_START_COUNT');
    if (ends !== 1) reasons.push('RUN_END_COUNT');
    if (types[0] !== 'RUN_STARTED') reasons.push('RUN_START_NOT_FIRST');
    const last = types[types.length - 1] ?? '';
    if (last !== 'RUN_FINISHED' && last !== 'RUN_ERROR') reasons.push('RUN_END_NOT_LAST');
    return reasons;
  }

  /** 核对宿主发出的显式工具事件。并行调用按各自的 ID 排序，不能相互补齐。 */
  private static toolPairs(events: readonly unknown[]): boolean {
    const calls = new Map<string, 'started' | 'ended' | 'returned'>();
    for (const event of events) {
      if (!event || typeof event !== 'object' || !('type' in event)) continue;
      if (event.type !== 'TOOL_CALL_START' && event.type !== 'TOOL_CALL_ARGS' &&
          event.type !== 'TOOL_CALL_END' && event.type !== 'TOOL_CALL_RESULT') continue;
      if (!('toolCallId' in event) || typeof event.toolCallId !== 'string' || !event.toolCallId.trim()) return false;
      const id = event.toolCallId;
      const previous = calls.get(id);
      if (event.type === 'TOOL_CALL_START') {
        if (previous !== undefined) return false;
        calls.set(id, 'started');
      } else if (event.type === 'TOOL_CALL_RESULT') {
        if (previous !== 'ended') return false;
        calls.set(id, 'returned');
      } else {
        if (previous !== 'started') return false;
        if (event.type === 'TOOL_CALL_END') calls.set(id, 'ended');
      }
    }
    return [...calls.values()].every(state => state === 'returned');
  }

  private static reject(reasons: readonly string[], unknown: readonly string[]): AgUiConformanceVerdict {
    return { conformant: false, reasons, eventCount: 0, unknownTypes: unknown };
  }
}
