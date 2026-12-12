/**
 * 覆盖补测：`src/kernel/asset/assetPackInstaller.ts`（签名资产包安装流水线）。
 *
 * 既有 `adapterCompletions.test.ts` 已覆盖 happy path / 无签名 / 无台账 / 重名 / 写入失败补偿；
 * 本文件补的是**其余分支**：解包失败、非严格档的 unsigned 标注与 external 起始档、信任根锚定、
 * 预检的六类拒绝（未注册类型 / 校验失败 / 包内重名 / 已存在 / 档位放宽）、隔离冒烟
 * （档位不可达 / 冒烟被拒 / in-process 闭包 / 原生载荷 / 不适用档位）、元数据导出、
 * 入账失败后的补偿撤销（含补偿自身失败的可读上报）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AssetPackCodec } from '../../../../src/kernel/asset/assetPackCodec.ts';
import { AssetPackInstaller } from '../../../../src/kernel/asset/assetPackInstaller.ts';
import { Ed25519AgentIdentity } from '../../../../src/kernel/adapters/identity/ed25519AgentIdentity.ts';
import type { AssetPackManifest } from '../../../../src/contracts/ports/asset/assetPack/assetPackManifest.ts';
import type { PackAssetEntry } from '../../../../src/contracts/ports/asset/assetPack/packAssetEntry.ts';
import type {
  CapabilityRecord,
  CapabilitySchema,
} from '../../../../src/contracts/ports/capability.ts';
import type { CapabilityRegistryPort } from '../../../../src/contracts/ports/capability/capabilityRegistryPort.ts';
import type { CapabilitySchemaRegistryPort } from '../../../../src/contracts/ports/capability/capabilitySchemaRegistryPort.ts';
import type { PromotionLedgerPort } from '../../../../src/contracts/ports/runtime/evolution/promotionLedger/promotionLedgerPort.ts';
import type { IsolationPort } from '../../../../src/contracts/ports/runtime/isolation/isolationPort.ts';
import type { IsolationLevel } from '../../../../src/contracts/ports/capability/isolationLevel.ts';
import type { Skill } from '../../../../src/contracts/ports/skill/skill.ts';

/** 发布者身份（签名与公钥同源）。 */
const identity = new Ed25519AgentIdentity();

/** 造一份未签名清单（`publisher` 用给定身份的公钥）。 */
const manifestOf = (assets: readonly PackAssetEntry[], publisher = identity): AssetPackManifest => ({
  format: 'attestkern-asset-pack',
  version: 1,
  name: 'pack',
  publisher: { runtimeId: publisher.runtimeId(), publicKeySsh: publisher.publicKeySsh() },
  issuedAt: '2026-12-06T00:00:00.000Z',
  assets,
});

/** 单资产条目。 */
const entryOf = (name: string, overrides: Partial<PackAssetEntry> = {}): PackAssetEntry => ({
  schemaKind: 'demo-op',
  name,
  asset: { name },
  ...overrides,
});

/** 签名包字节。 */
const signedBytes = (assets: readonly PackAssetEntry[], publisher = identity): Buffer =>
  AssetPackCodec.encode(AssetPackCodec.sign(manifestOf(assets, publisher), publisher));

/** 内存注册表替身：只实现安装器用到的面。 */
class FakeRegistry {
  public readonly records = new Map<string, CapabilityRecord>();
  public readonly skills = new Map<string, Skill>();
  public failRemove = false;
  public failPut = false;
  public failPutName: string | undefined;

  public put(record: CapabilityRecord): void {
    if (this.failPut || (this.failPutName !== undefined && FakeRegistry.nameOf(record) === this.failPutName)) {
      throw new Error('put exploded');
    }
    this.records.set(FakeRegistry.nameOf(record), record);
  }

  public remove(name: string): boolean {
    if (this.failRemove) throw new Error('remove exploded');
    this.skills.delete(name);
    return this.records.delete(name);
  }

  public recordOf(name: string): CapabilityRecord | undefined {
    return this.records.get(name);
  }

  public get(name: string): Skill | undefined {
    return this.skills.get(name);
  }

  public recordsOfKind(kind: string): readonly CapabilityRecord[] {
    return [...this.records.values()].filter((record) => record.schemaKind === kind);
  }

  public register(skill: Skill): void {
    this.skills.set(skill.name, skill);
  }

  private static nameOf(record: CapabilityRecord): string {
    return (record.asset as { readonly name?: string }).name ?? '(anonymous)';
  }
}

/** 类型注册表替身：demo-op 校验 name 非空。 */
class FakeSchemas {
  public readonly demo: CapabilitySchema = {
    kind: 'demo-op',
    version: 1,
    validate: (asset: unknown) => {
      const rec = asset as { readonly name?: unknown };
      return typeof rec?.name === 'string' && rec.name.length > 0
        ? { ok: true }
        : { ok: false, reason: '缺 name' };
    },
    evalContract: () => () => 1,
    defaultTrustTier: 'evolved',
    defaultIsolation: 'vm',
    ledgerSemantics: { chain: 'promotion', snapshot: 'registry-full' },
  };

  public schemaOf(kind: string): CapabilitySchema {
    if (kind === 'demo-op') return this.demo;
    if (kind === 'anon') {
      return {
        ...this.demo,
        kind: 'anon',
        validate: () => ({ ok: true }),
      };
    }
    throw new Error(`unknown kind ${kind}`);
  }

  public has(kind: string): boolean {
    return kind === 'demo-op' || kind === 'anon';
  }
}

/** 台账替身：可配置入账抛错（按第几次 append / 按动作）。 */
class FakeLedger {
  public readonly entries: { name: string; action: string; source: string }[] = [];
  public throwOnAppend = false;
  /** 第 N 次（0 基）append 抛错——用来模拟「多资产包中途失败」。 */
  public failAtAppend: readonly number[] = [];
  /** 指定动作的 append 抛错（用来模拟补偿本身失败）。 */
  public failOnAction: string | undefined;
  private attempts = 0;

  public append(promotion: { readonly name: string; readonly action?: string; readonly source: string }): number {
    const attempt = this.attempts;
    this.attempts += 1;
    if (this.throwOnAppend) throw new Error('ledger append exploded');
    if (this.failAtAppend.includes(attempt)) throw new Error(`ledger append exploded at #${String(attempt)}`);
    const action = promotion.action ?? 'promote';
    if (this.failOnAction !== undefined && action === this.failOnAction) {
      throw new Error(`ledger ${action} exploded`);
    }
    this.entries.push({ name: promotion.name, action, source: promotion.source });
    return this.entries.length;
  }
}

/** 隔离端口替身：记录调用，可配置可达档位与执行结论。 */
class FakeIsolation {
  public readonly levels = new Set<IsolationLevel>(['in-process', 'vm', 'wasm', 'os-sandbox']);
  public readonly requests: { level: IsolationLevel | undefined; payloadKind: string }[] = [];
  public denyCode: string | undefined;

  public available(level: IsolationLevel): boolean {
    return this.levels.has(level);
  }

  public async run<T>(request: {
    readonly level?: IsolationLevel | undefined;
    readonly payload: { readonly kind: string; readonly run?: () => T | Promise<T> };
  }): Promise<
    | { readonly ok: true; readonly value: T; readonly level: IsolationLevel }
    | { readonly ok: false; readonly denied: { readonly code: string; readonly reason: string } }
  > {
    this.requests.push({ level: request.level, payloadKind: request.payload.kind });
    if (this.denyCode !== undefined) {
      return { ok: false, denied: { code: this.denyCode, reason: 'simulated denial' } };
    }
    const level = request.level ?? 'in-process';
    const value =
      request.payload.run === undefined ? (undefined as T) : await request.payload.run();
    return { ok: true, value, level };
  }
}

/** 组装安装器。 */
const installerOf = (options: {
  readonly registry?: FakeRegistry | undefined;
  readonly schemas?: FakeSchemas | undefined;
  readonly ledger?: FakeLedger | undefined;
  readonly defaults?: { readonly trustTier: 'core' | 'signed' | 'evolved' | 'external'; readonly isolation: IsolationLevel } | undefined;
  readonly isolation?: FakeIsolation | undefined;
  readonly smokePayloadFor?: ((record: CapabilityRecord) => { readonly kind: string } | undefined) | undefined;
  readonly trustedPublishers?: Record<string, string> | undefined;
} = {}): { readonly installer: AssetPackInstaller; readonly registry: FakeRegistry; readonly ledger: FakeLedger } => {
  const registry = options.registry ?? new FakeRegistry();
  const ledger = options.ledger ?? new FakeLedger();
  const installer = new AssetPackInstaller({
    registry: registry as unknown as CapabilityRegistryPort,
    schemas: (options.schemas ?? new FakeSchemas()) as unknown as CapabilitySchemaRegistryPort,
    ledger: ledger as unknown as PromotionLedgerPort,
    ...(options.defaults === undefined
      ? {}
      : { defaults: options.defaults }),
    ...(options.isolation === undefined ? {} : { isolation: options.isolation as unknown as IsolationPort }),
    ...(options.smokePayloadFor === undefined ? {} : { smokePayloadFor: options.smokePayloadFor as never }),
    ...(options.trustedPublishers === undefined ? {} : { trustedPublishers: options.trustedPublishers }),
  });
  return { installer, registry, ledger };
};

test('install：包字节不可解 ⇒ 拒装（可读原因，不抛）', async () => {
  const { installer } = installerOf();
  const report = await installer.install({ bytes: Buffer.from('not a zip at all') });
  assert.equal(report.ok, false);
  assert.ok((report.rejectedReason ?? '').length > 0);
});

test('install：非严格档接受未签名包，标记 unsigned 且起始信任档为 external', async () => {
  const { installer, registry } = installerOf({ defaults: { trustTier: 'core', isolation: 'vm' } });
  const report = await installer.install({
    bytes: AssetPackCodec.encode(manifestOf([entryOf('op-unsigned')])),
    requireSignature: false,
  });
  assert.equal(report.ok, true);
  assert.equal(report.unsigned, true);
  assert.deepEqual(report.installed, ['op-unsigned']);
  assert.equal(registry.records.get('op-unsigned')?.governance.trustTier, 'external');
  assert.equal(registry.records.get('op-unsigned')?.lineage.operator, 'pack:install');
});

test('install：启用信任根后签名的包锚定成功，不加 unsigned 标记', async () => {
  const trusted = { [identity.runtimeId()]: identity.publicKeySsh() };
  const { installer, registry } = installerOf({
    trustedPublishers: trusted,
    defaults: { trustTier: 'evolved', isolation: 'vm' },
  });
  const report = await installer.install({ bytes: signedBytes([entryOf('op-anchored')]) });
  assert.equal(report.ok, true);
  assert.equal(report.unsigned, undefined);
  assert.equal(registry.records.get('op-anchored')?.governance.trustTier, 'evolved');
});

test('install：启用信任根但发布者不在根内 ⇒ 拒装（来源不可锚定）', async () => {
  const { installer } = installerOf({ trustedPublishers: { someone: identity.publicKeySsh() } });
  const report = await installer.install({ bytes: signedBytes([entryOf('op-untrusted')]) });
  assert.equal(report.ok, false);
  assert.match(report.rejectedReason ?? '', /验签未通过/u);
});

test('install：预检拒绝覆盖未注册类型 / 校验失败 / 包内重名 / 已存在', async () => {
  const unknown = installerOf();
  const unknownReport = await unknown.installer.install({
    bytes: signedBytes([entryOf('op-unknown', { schemaKind: 'not-registered' })]),
  });
  assert.equal(unknownReport.ok, false);
  assert.match(unknownReport.rejectedReason ?? '', /资产类型未注册/u);

  const invalid = installerOf();
  const invalidReport = await invalid.installer.install({
    bytes: signedBytes([{ schemaKind: 'demo-op', name: 'op-invalid', asset: {} }]),
  });
  assert.equal(invalidReport.ok, false);
  assert.match(invalidReport.rejectedReason ?? '', /资产校验不通过（op-invalid）/u);

  const duplicate = installerOf();
  const duplicateReport = await duplicate.installer.install({
    bytes: signedBytes([entryOf('op-dup'), entryOf('op-dup')]),
  });
  assert.equal(duplicateReport.ok, false);
  assert.match(duplicateReport.rejectedReason ?? '', /包内资产重名/u);

  const registry = new FakeRegistry();
  registry.skills.set('op-existing', { name: 'op-existing', description: 'd', instructions: 'i' });
  const existing = installerOf({ registry });
  const existingReport = await existing.installer.install({
    bytes: signedBytes([entryOf('op-existing')]),
  });
  assert.equal(existingReport.ok, false);
  assert.match(existingReport.rejectedReason ?? '', /资产已存在/u);
});

test('install：档位请求放宽（信任 / 隔离）都整包拒', async () => {
  const trust = installerOf({ defaults: { trustTier: 'evolved', isolation: 'vm' } });
  const trustReport = await trust.installer.install({
    bytes: signedBytes([entryOf('op-trust', { governance: { trustTier: 'core' } })]),
  });
  assert.equal(trustReport.ok, false);
  assert.match(trustReport.rejectedReason ?? '', /信任档请求放宽/u);

  const isolation = installerOf({ defaults: { trustTier: 'evolved', isolation: 'vm' } });
  const isolationReport = await isolation.installer.install({
    bytes: signedBytes([entryOf('op-iso', { governance: { isolation: 'in-process' } })]),
  });
  assert.equal(isolationReport.ok, false);
  assert.match(isolationReport.rejectedReason ?? '', /隔离档请求放宽/u);
});

test('install：冒烟——档位不可达 ⇒ 拒装（不降档）', async () => {
  const fakeIsolation = new FakeIsolation();
  fakeIsolation.levels.delete('wasm');
  const { installer } = installerOf({
    defaults: { trustTier: 'evolved', isolation: 'wasm' },
    isolation: fakeIsolation,
  });
  const report = await installer.install({ bytes: signedBytes([entryOf('op-unreachable')]) });
  assert.equal(report.ok, false);
  assert.match(report.rejectedReason ?? '', /在本机不可达/u);
});

test('install：冒烟——隔离执行被拒 ⇒ 拒装并带拒因码', async () => {
  const fakeIsolation = new FakeIsolation();
  fakeIsolation.denyCode = 'smoke-denied';
  const { installer } = installerOf({
    defaults: { trustTier: 'evolved', isolation: 'in-process' },
    isolation: fakeIsolation,
  });
  const report = await installer.install({ bytes: signedBytes([entryOf('op-smoke-fail')]) });
  assert.equal(report.ok, false);
  assert.match(report.rejectedReason ?? '', /冒烟未通过（smoke-denied）/u);
});

test('install：in-process 档用「跑一次该类型度量」的宿主闭包冒烟', async () => {
  const fakeIsolation = new FakeIsolation();
  const { installer } = installerOf({
    defaults: { trustTier: 'evolved', isolation: 'in-process' },
    isolation: fakeIsolation,
  });
  const report = await installer.install({ bytes: signedBytes([entryOf('op-closure')]) });
  assert.equal(report.ok, true);
  assert.equal(fakeIsolation.requests.length, 1);
  assert.equal(fakeIsolation.requests[0]?.payloadKind, 'closure');
});

test('install：组合根提供原生冒烟载荷时按该载荷执行（非 in-process 档不再跳过）', async () => {
  const fakeIsolation = new FakeIsolation();
  const { installer } = installerOf({
    defaults: { trustTier: 'evolved', isolation: 'wasm' },
    isolation: fakeIsolation,
    smokePayloadFor: () => ({ kind: 'wasm-module' }),
  });
  const report = await installer.install({ bytes: signedBytes([entryOf('op-native')]) });
  assert.equal(report.ok, true);
  assert.equal(fakeIsolation.requests[0]?.payloadKind, 'wasm-module');
});

test('install：更严档位且无原生载荷 ⇒ 该资产不冒烟（可用性门禁仍生效）', async () => {
  const fakeIsolation = new FakeIsolation();
  const { installer } = installerOf({
    defaults: { trustTier: 'evolved', isolation: 'vm' },
    isolation: fakeIsolation,
  });
  const report = await installer.install({ bytes: signedBytes([entryOf('op-skip')]) });
  assert.equal(report.ok, true);
  assert.equal(fakeIsolation.requests.length, 0, '无载荷 ⇒ 不调用隔离端口');
});

test('metadataFor：未注册类型返回 undefined，已注册类型导出资产元数据', async () => {
  const { installer } = installerOf();
  assert.equal(installer.metadataFor('not-registered'), undefined);
  const before = installer.metadataFor('demo-op');
  assert.equal(before?.kind, 'demo-op');
  assert.deepEqual(before?.assets, []);
  assert.deepEqual(installer.metadataFor('demo-op'), {
    kind: 'demo-op',
    version: 1,
    defaultTrustTier: 'evolved',
    defaultIsolation: 'vm',
    assets: [],
  });
});

test('install：无台账直接拒装（无账不生效）', async () => {
  const installer = new AssetPackInstaller({
    registry: new FakeRegistry() as unknown as CapabilityRegistryPort,
    schemas: new FakeSchemas() as unknown as CapabilitySchemaRegistryPort,
  });
  const report = await installer.install({ bytes: signedBytes([entryOf('op-no-ledger')]) });
  assert.equal(report.ok, false);
  assert.match(report.rejectedReason ?? '', /无台账不生效/u);
});

test('install：请求更严的信任 / 隔离档被接受并写进记录', async () => {
  const { installer, registry } = installerOf({ defaults: { trustTier: 'evolved', isolation: 'vm' } });
  const report = await installer.install({
    bytes: signedBytes([
      entryOf('op-stricter', { governance: { trustTier: 'external', isolation: 'wasm' } }),
    ]),
  });
  assert.equal(report.ok, true);
  assert.equal(registry.records.get('op-stricter')?.governance.trustTier, 'external');
  assert.equal(registry.records.get('op-stricter')?.governance.isolation, 'wasm');
});

test('install：入册期抛错 ⇒ 整包拒并撤销已入册资产', async () => {
  const registry = new FakeRegistry();
  registry.failPut = true;
  const { installer } = installerOf({
    registry,
    defaults: { trustTier: 'evolved', isolation: 'vm' },
  });
  const report = await installer.install({ bytes: signedBytes([entryOf('op-put-fail')]) });
  assert.equal(report.ok, false);
  assert.match(report.rejectedReason ?? '', /入册失败（op-put-fail）/u);
  assert.equal(registry.records.size, 0);
});

test('install：多资产包中途入册失败 ⇒ 已入册的先被补偿撤销', async () => {
  const registry = new FakeRegistry();
  registry.failPutName = 'op-second';
  const { installer } = installerOf({
    registry,
    defaults: { trustTier: 'evolved', isolation: 'vm' },
  });
  const report = await installer.install({
    bytes: signedBytes([entryOf('op-first'), entryOf('op-second')]),
  });
  assert.equal(report.ok, false);
  assert.match(report.rejectedReason ?? '', /已撤销本轮全部入册/u);
  assert.equal(registry.records.size, 0);
});

test('install：装配下限已是 external 时未签名包不再抬高（stricter 的 false 分支）', async () => {
  const { installer, registry } = installerOf({
    defaults: { trustTier: 'external', isolation: 'vm' },
  });
  const report = await installer.install({
    bytes: AssetPackCodec.encode(manifestOf([entryOf('op-external-floor')])),
    requireSignature: false,
  });
  assert.equal(report.ok, true);
  assert.equal(registry.records.get('op-external-floor')?.governance.trustTier, 'external');
});

test('install：锚定到外部信任根的签名包走 signed 档（stricter 的 undefined 分支）', async () => {
  const { installer, registry } = installerOf({
    trustedPublishers: { [identity.runtimeId()]: identity.publicKeySsh() },
    defaults: { trustTier: 'evolved', isolation: 'vm' },
  });
  const report = await installer.install({ bytes: signedBytes([entryOf('op-anchored-strict')]) });
  assert.equal(report.ok, true);
  assert.equal(registry.records.get('op-anchored-strict')?.governance.trustTier, 'evolved');
});

test('metadataFor：已入册资产导出治理元数据；无名字资产回填 (anonymous)', async () => {
  const { installer } = installerOf();
  await installer.install({ bytes: signedBytes([entryOf('op-meta')]) });
  const metadata = installer.metadataFor('demo-op');
  assert.deepEqual(metadata?.assets, [
    {
      name: 'op-meta',
      trustTier: 'external',
      isolation: 'vm',
      state: 'active',
      operator: 'pack:install',
    },
  ]);

  const anonymous = installerOf();
  await anonymous.installer.install({
    bytes: signedBytes([{ schemaKind: 'anon', name: 'anon-1', asset: {} }]),
  });
  const anonMetadata = anonymous.installer.metadataFor('anon');
  assert.equal(anonMetadata?.assets[0]?.name, '(anonymous)');
});

test('install：入账失败 ⇒ 抛错并补偿撤销本轮全部入册（账与册同生死）', async () => {
  const fakeLedger = new FakeLedger();
  fakeLedger.throwOnAppend = true;
  const { installer, registry } = installerOf({
    ledger: fakeLedger,
    defaults: { trustTier: 'evolved', isolation: 'vm' },
  });
  await assert.rejects(
    () => installer.install({ bytes: signedBytes([entryOf('op-ledger-fail')]) }),
    /入账失败（op-ledger-fail）/u,
  );
  assert.equal(registry.records.size, 0, '已入册资产必须被撤销');
});

test('install：入账失败且补偿撤销自身失败 ⇒ 错误消息如实带上补偿失败资产', async () => {
  const fakeLedger = new FakeLedger();
  fakeLedger.throwOnAppend = true;
  const registry = new FakeRegistry();
  registry.failRemove = true;
  const { installer } = installerOf({
    registry,
    ledger: fakeLedger,
    defaults: { trustTier: 'evolved', isolation: 'vm' },
  });
  await assert.rejects(
    () => installer.install({ bytes: signedBytes([entryOf('op-compensate-fail')]) }),
    /补偿撤销失败：op-compensate-fail/u,
  );
});

test('install：多资产包第 2 次入账失败 ⇒ 逐条写 pack-uninstall 补偿（链条目与注册表一致）', async () => {
  const fakeLedger = new FakeLedger();
  // 0 = op-first 的 pack-install 成功；1 = op-second 的 pack-install 失败。
  fakeLedger.failAtAppend = [1];
  const { installer, registry } = installerOf({
    ledger: fakeLedger,
    defaults: { trustTier: 'evolved', isolation: 'vm' },
  });
  await assert.rejects(
    () => installer.install({ bytes: signedBytes([entryOf('op-first'), entryOf('op-second')]) }),
    /入账失败（op-second）/u,
  );
  assert.deepEqual(
    fakeLedger.entries.map((entry) => `${entry.action}:${entry.name}`),
    ['pack-install:op-first', 'pack-uninstall:op-first'],
    '已成功入账的资产必须逐条写补偿（链上不得留幽灵 pack-install）',
  );
  assert.equal(registry.records.size, 0, '注册表必须撤空');
  assert.match(fakeLedger.entries[1]?.source ?? '', /\/compensation$/u, '补偿条目来源可关联原始安装');
});

test('install：补偿本身失败 ⇒ 申报账实偏离的机读码（不得宣称账实一致）', async () => {
  const fakeLedger = new FakeLedger();
  // 1 = op-second 入账失败；2 = op-first 的 pack-uninstall 补偿也失败。
  fakeLedger.failAtAppend = [1, 2];
  const { installer, registry } = installerOf({
    ledger: fakeLedger,
    defaults: { trustTier: 'evolved', isolation: 'vm' },
  });
  await assert.rejects(
    () => installer.install({ bytes: signedBytes([entryOf('op-first'), entryOf('op-second')]) }),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      assert.match(message, /asset-pack\.compensation\.deviated/u, '必须给机读偏离码');
      assert.match(message, /补偿撤账失败：op-first/u, '撤账失败必须如实上报');
      assert.match(message, /账实可能不一致/u);
      assert.doesNotMatch(message, /（账与册同生死）/u, '补偿失败时不得宣称账实一致');
      return true;
    },
  );
  assert.deepEqual(
    fakeLedger.entries.map((entry) => `${entry.action}:${entry.name}`),
    ['pack-install:op-first'],
    '补偿失败时链上留下 pack-install（偏离已如实申报，不静默）',
  );
  assert.equal(registry.records.size, 0, '注册表侧仍应撤空（账与册两侧独立补偿）');
});

test('install：补偿撤册失败 ⇒ 单独标注「补偿撤销失败」仍给偏离机读码', async () => {
  const fakeLedger = new FakeLedger();
  fakeLedger.failAtAppend = [1];
  const registry = new FakeRegistry();
  registry.failRemove = true;
  const { installer } = installerOf({
    registry,
    ledger: fakeLedger,
    defaults: { trustTier: 'evolved', isolation: 'vm' },
  });
  await assert.rejects(
    () => installer.install({ bytes: signedBytes([entryOf('op-first'), entryOf('op-second')]) }),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      assert.match(message, /asset-pack\.compensation\.deviated/u);
      assert.match(message, /补偿撤销失败：op-first/u);
      return true;
    },
  );
});
