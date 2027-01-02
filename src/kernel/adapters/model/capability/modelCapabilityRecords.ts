import type { ModelCapabilityCell } from '../../../../contracts/ports/model/capability/modelCapabilityCell.ts';
import type { ModelCapabilityRecord } from '../../../../contracts/ports/model/capability/modelCapabilityRecord.ts';
import { MODEL_ENDPOINTS } from '../../../../contracts/ports/model/capability/modelEndpoint.ts';

const VERIFIED_ON = '2027-01-02';
const PARITY = 'tests/unit/modelSemanticParity.test.ts';

const pass = (note: string): ModelCapabilityCell => ({
  status: 'controlled-pass',
  evidence: { test: PARITY, at: VERIFIED_ON, note },
});

/**
 * 随包的模型版本级证据。目前只有演示适配器：它没有模型版本，也不连端点。
 * 真实模型的证据必须由评测侧在真实验证后登记（带日期与验证标识），不在此预填。
 */
export const MODEL_CAPABILITY_RECORDS: readonly ModelCapabilityRecord[] = Object.freeze([
  Object.freeze({
    adapter: 'mock',
    endpoint: MODEL_ENDPOINTS.mock,
    model: '*',
    cells: Object.freeze({
      text: pass('固定文本 / 按脚本返回'),
      tools: pass('首个用户回合固定返回一个 shell 调用'),
      jsonObject: pass('按 responseFormat 返回合法 JSON'),
      jsonSchema: pass('按 schema 占位值返回'),
    }),
  }),
]);
