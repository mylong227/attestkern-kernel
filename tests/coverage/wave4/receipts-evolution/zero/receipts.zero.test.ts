/**
 * 0 覆盖清扫 · `src/kernel/receipts/anchors/**`（6 个文件）。
 * 
 * RFC3161 锚定链的解析中间产物（证书 / 响应 / signerInfo / 事实）与复核选项声明；
 * 无运行时可调用面：import 即覆盖。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ZeroModuleProbe, type ZeroModuleSpec } from './zeroModuleProbe.ts';
import * as msrc_kernel_receipts_anchors_rfc3161CertificateChain_parsedCertificate_ts from '../../../../../src/kernel/receipts/anchors/rfc3161CertificateChain/parsedCertificate.ts';
import * as msrc_kernel_receipts_anchors_rfc3161TokenParser_parsedResponse_ts from '../../../../../src/kernel/receipts/anchors/rfc3161TokenParser/parsedResponse.ts';
import * as msrc_kernel_receipts_anchors_rfc3161TokenParser_parsedSignerInfo_ts from '../../../../../src/kernel/receipts/anchors/rfc3161TokenParser/parsedSignerInfo.ts';
import * as msrc_kernel_receipts_anchors_rfc3161Verifier_rfc3161TrustInput_ts from '../../../../../src/kernel/receipts/anchors/rfc3161Verifier/rfc3161TrustInput.ts';
import * as msrc_kernel_receipts_anchors_rfc3161Verifier_rfc3161VerifyOptions_ts from '../../../../../src/kernel/receipts/anchors/rfc3161Verifier/rfc3161VerifyOptions.ts';
import * as msrc_kernel_receipts_anchors_rfc3161Verifier_signatureFacts_ts from '../../../../../src/kernel/receipts/anchors/rfc3161Verifier/signatureFacts.ts';

const specs: readonly ZeroModuleSpec[] = [
  {
    modulePath: 'src/kernel/receipts/anchors/rfc3161CertificateChain/parsedCertificate.ts',
    namespace: msrc_kernel_receipts_anchors_rfc3161CertificateChain_parsedCertificate_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/receipts/anchors/rfc3161TokenParser/parsedResponse.ts',
    namespace: msrc_kernel_receipts_anchors_rfc3161TokenParser_parsedResponse_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/receipts/anchors/rfc3161TokenParser/parsedSignerInfo.ts',
    namespace: msrc_kernel_receipts_anchors_rfc3161TokenParser_parsedSignerInfo_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/receipts/anchors/rfc3161Verifier/rfc3161TrustInput.ts',
    namespace: msrc_kernel_receipts_anchors_rfc3161Verifier_rfc3161TrustInput_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/receipts/anchors/rfc3161Verifier/rfc3161VerifyOptions.ts',
    namespace: msrc_kernel_receipts_anchors_rfc3161Verifier_rfc3161VerifyOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/receipts/anchors/rfc3161Verifier/signatureFacts.ts',
    namespace: msrc_kernel_receipts_anchors_rfc3161Verifier_signatureFacts_ts,
    runtimeExports: [],
  },
];

test('0 覆盖清扫 · receipts/anchors：6 个解析产物/选项声明文件可加载且只有类型导出', () => {
  assert.equal(ZeroModuleProbe.assertAll(specs), true);
});
