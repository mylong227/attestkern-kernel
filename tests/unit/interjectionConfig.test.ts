/**
 * 插话词表**配置化**的回归（用户指令，2026-11-07）。
 *
 * 被改的形态：`core/steering/interjectionClassifier` 把打断词 / 关联词 / 确认句正则 /
 * 停用词 / 三个判定旋钮（12 条上下文 / 2000 字截断 / 0.15 重合阈值）写死在类常量里——
 * 调一条词、换一个阈值都要改代码重发。现收成一条链：
 * `defaults/interjection.json`（出厂词表）→ `omniharness.json` 的 `interjection` 段
 * （逐键**替换**覆盖，configError 加载期校验）→ `InterjectionLexicon` 解析 → 判定器消费。
 *
 * 本测试钉住五件事：
 * ① 出厂词表与历史字面量**逐键逐字一致**（零配置行为不变是配置化的前提）；
 * ② 词表 / 正则 / 数值非法一律 fail-closed（缺键 / 未知键 / 非数组 / 空串 / 重复 / 坏正则 / 越界）；
 * ③ 覆盖语义：逐键**替换**（缺省键回落出厂值；显式空数组=清空）；
 * ④ 消费点确实读配置：注入词表后判定改变 + configFactory 原样透传 + 加载期拒绝非法段；
 * ⑤ **反硬编码守卫**：迁移的字面量不得再出现在 core/steering 的代码行里（注释除外）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  InterjectionLexicon,
  defaultInterjectionLexicon,
} from '../../src/kernel/core/steering/interjectionLexicon.ts';
import { InterjectionClassifier } from '../../src/kernel/core/steering/interjectionClassifier.ts';
import { ConfigError } from '../../src/kernel/config/configError.ts';
import { ConfigFactory } from '../../src/kernel/config/configFactory.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import type { FileConfig } from '../../src/contracts/ports/config/fileConfig.ts';
import type { InterjectionConfig } from '../../src/contracts/ports/config/interjectionConfig.ts';

/** 仓库根（tests/unit → 上溯两级）。 */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 历史字面量（改造前写在 interjectionClassifier 里），作为**不可漂移的期望值**保留。 */
const HISTORICAL_INTERRUPT_MARKERS: readonly string[] = [
  '算了',
  '不用了',
  '别做了',
  '不做了',
  '停止',
  '停一下',
  '先停',
  '终止当前',
  '取消当前',
  '取消刚才',
  '打断',
  '换个任务',
  '换一个任务',
  '换个话题',
  '换一个话题',
  '另一件事',
  '另一个任务',
  '另一个需求',
  '新任务',
  '新需求',
  '重新开始',
  '从头开始',
  '清空重来',
  '改做别的',
  '改成别的任务',
  '别管这个',
  '放弃当前',
];

/** 历史关联词（命中即判相关）。 */
const HISTORICAL_RELATED_MARKERS: readonly string[] = [
  '继续',
  '接着',
  '补充',
  '另外',
  '顺便',
  '同时',
  '不对',
  '纠正',
  '修正',
  '改成',
  '改为',
  '换成',
  '替换',
  '应该是',
  '刚才',
  '上面',
  '前面',
  '再加上',
  '别忘了',
  '记得',
  '还要',
  '再补',
  '调整',
  '优化',
  '修复',
  '完善',
  '补上',
  '没生效',
  '有问题',
  '报错',
];

/** 历史确认句正则源串（编译旗标 `i` 是代码口径，不随数据走）。 */
const HISTORICAL_ACK_PATTERN_SOURCE = '^(好的?|好滴|可以|行|嗯+|对|是的?|继续|接着|ok|okay|yes|no|谢谢|收到|明白|知道了|没问题)[。.!！?？\\s]*$';

/** 历史停用词（中文双字切分与英文词统一剔除）。 */
const HISTORICAL_STOP_TOKENS: readonly string[] = [
  '帮我',
  '一个',
  '一下',
  '我们',
  '你们',
  '他们',
  '可以',
  '什么',
  '怎么',
  '这个',
  '那个',
  '现在',
  '已经',
  '然后',
  '就是',
  '还是',
  '没有',
  '不是',
  '你好',
  '谢谢',
  '需要',
  '想要',
  '不能',
  '是否',
  '这里',
  '那里',
  '时候',
  '开始',
  '进行',
  '完成',
  '麻烦',
  '请帮',
  '给我',
  '能不',
];

/** 构造一份最小合法数据（用于反向用例，避免依赖真实文件）。 */
const validRaw = (): Record<string, unknown> => ({
  interruptMarkers: ['算了'],
  relatedMarkers: ['继续'],
  ackPattern: '^(好的?)[。.!！?？\\s]*$',
  stopTokens: ['一个'],
  contextMessages: 12,
  contextChars: 2000,
  overlapRatio: 0.15,
});

test('① 出厂词表与历史字面量逐键逐字一致（零配置行为不变）', () => {
  const raw = JSON.parse(
    readFileSync(join(repoRoot, 'defaults', 'interjection.json'), 'utf8'),
  ) as Record<string, unknown>;
  assert.deepStrictEqual(raw['interruptMarkers'], HISTORICAL_INTERRUPT_MARKERS, 'interruptMarkers');
  assert.deepStrictEqual(raw['relatedMarkers'], HISTORICAL_RELATED_MARKERS, 'relatedMarkers');
  assert.strictEqual(raw['ackPattern'], HISTORICAL_ACK_PATTERN_SOURCE, 'ackPattern');
  assert.deepStrictEqual(raw['stopTokens'], HISTORICAL_STOP_TOKENS, 'stopTokens');
  assert.strictEqual(raw['contextMessages'], 12, 'contextMessages');
  assert.strictEqual(raw['contextChars'], 2000, 'contextChars');
  assert.strictEqual(raw['overlapRatio'], 0.15, 'overlapRatio');
  // 默认实例与数据文件同源（模块加载期已校验），逐字段再对一遍历史值。
  assert.deepStrictEqual(defaultInterjectionLexicon.interruptMarkers, HISTORICAL_INTERRUPT_MARKERS);
  assert.deepStrictEqual(defaultInterjectionLexicon.relatedMarkers, HISTORICAL_RELATED_MARKERS);
  assert.strictEqual(defaultInterjectionLexicon.ackPattern.source, HISTORICAL_ACK_PATTERN_SOURCE);
  assert.strictEqual(defaultInterjectionLexicon.ackPattern.flags, 'i');
  assert.deepStrictEqual([...defaultInterjectionLexicon.stopTokens].sort(), [...HISTORICAL_STOP_TOKENS].sort());
  assert.strictEqual(defaultInterjectionLexicon.contextMessages, 12);
  assert.strictEqual(defaultInterjectionLexicon.contextChars, 2000);
  assert.strictEqual(defaultInterjectionLexicon.overlapRatio, 0.15);
});

test('② 词表/正则/数值非法一律 fail-closed（构造期抛错，不静默退化）', () => {
  const bad =
    (mutate: (raw: Record<string, unknown>) => void): (() => InterjectionLexicon) =>
    () => {
      const raw = validRaw();
      mutate(raw);
      return new InterjectionLexicon(raw);
    };
  assert.throws(() => new InterjectionLexicon(null), /应为对象/);
  assert.throws(() => new InterjectionLexicon([]), /应为对象/);
  assert.throws(bad((raw) => delete raw['contextMessages']), /contextMessages 缺失/);
  assert.throws(bad((raw) => ((raw['typo'] = 1))), /未知 key 'typo'/);
  assert.throws(bad((raw) => ((raw['interruptMarkers'] = '算了'))), /interruptMarkers 应为字符串数组/);
  assert.throws(bad((raw) => ((raw['interruptMarkers'] = [''] ))), /含非法条目/);
  assert.throws(bad((raw) => ((raw['stopTokens'] = ['一个', '一个']))), /含重复条目/);
  assert.throws(bad((raw) => ((raw['ackPattern'] = '('))), /不是可编译的正则/);
  assert.throws(bad((raw) => ((raw['ackPattern'] = ''))), /应为非空字符串/);
  assert.throws(bad((raw) => ((raw['ackPattern'] = 42))), /应为非空字符串/);
  assert.throws(bad((raw) => ((raw['contextMessages'] = 1.5))), /应为整数/);
  assert.throws(bad((raw) => ((raw['contextMessages'] = '12'))), /应为数字/);
  assert.throws(bad((raw) => ((raw['contextMessages'] = 0))), /应在 1–200 之间/);
  assert.throws(bad((raw) => ((raw['contextChars'] = 0))), /应在 1–1000000 之间/);
  assert.throws(bad((raw) => ((raw['overlapRatio'] = 1.5))), /应在 0–1 之间/);
  // 合法数据可构造，字段就位。
  const ok = new InterjectionLexicon(validRaw());
  assert.deepStrictEqual(ok.interruptMarkers, ['算了']);
  assert.ok(ok.stopTokens.has('一个'));
  // resolve 与 constructor 同源：配置段未知键同样拒绝。
  assert.throws(
    () => InterjectionLexicon.resolve({ typo: 1 } as unknown as InterjectionConfig),
    /未知 key 'typo'/,
  );
});

test('③ 覆盖语义：逐键替换，缺省键回落出厂值；显式空数组=清空', () => {
  const custom = InterjectionLexicon.resolve({ relatedMarkers: ['自定义'] });
  assert.deepStrictEqual(custom.relatedMarkers, ['自定义']);
  // 未覆盖的键回落出厂词表。
  assert.deepStrictEqual(custom.interruptMarkers, defaultInterjectionLexicon.interruptMarkers);
  assert.strictEqual(custom.contextMessages, defaultInterjectionLexicon.contextMessages);
  assert.strictEqual(custom.overlapRatio, defaultInterjectionLexicon.overlapRatio);
  // 数值键单独覆盖。
  const tuned = InterjectionLexicon.resolve({ overlapRatio: 1, contextChars: 500 });
  assert.strictEqual(tuned.overlapRatio, 1);
  assert.strictEqual(tuned.contextChars, 500);
  assert.strictEqual(tuned.contextMessages, 12);
  // 显式空数组 = 清空该词表（显式且危险，不静默）。
  assert.deepStrictEqual(InterjectionLexicon.resolve({ interruptMarkers: [] }).interruptMarkers, []);
  // 显式 undefined = 未配置（回落出厂值，不清空）。
  assert.deepStrictEqual(
    InterjectionLexicon.resolve({ interruptMarkers: undefined }).interruptMarkers,
    defaultInterjectionLexicon.interruptMarkers,
  );
  // 正则覆盖：整句全匹配语义随之改变。
  const ack = InterjectionLexicon.resolve({ ackPattern: '^嗯+$' });
  assert.ok(ack.ackPattern.test('嗯嗯嗯'));
  assert.ok(!ack.ackPattern.test('好的'));
});

test('④ 消费点确实读配置：注入词表后判定改变 + configFactory 原样透传 + 加载期拒绝非法段', () => {
  const context = ['帮我把登录页的按钮改成蓝色'];
  // 出厂词表：无关联词命中 → 词面重合判相关（话题双字共享）。
  assert.equal(InterjectionClassifier.classify('不对 登录页按钮要蓝色', context).reason, 'related-marker');
  // 注入自定义词表：'秋天' 成打断词 → 同一文本判定改变。
  const custom = InterjectionLexicon.resolve({ interruptMarkers: ['秋天'] });
  const novel = InterjectionClassifier.classify('帮我写一首关于秋天的诗', context);
  assert.equal(novel.reason, 'new-topic');
  assert.equal(InterjectionClassifier.classify('帮我写一首关于秋天的诗', context, custom).reason, 'interrupt-marker');
  // contextOf 的截断长度也走词表（contextChars=5 时单条被截断）。
  const truncated = InterjectionLexicon.resolve({ contextChars: 5 });
  const long = '这一条消息远远超过五个字的截断长度';
  const events = [
    { id: '1', type: 'user', sessionId: 's', timestamp: 't', payload: { content: long } },
  ] as never[];
  assert.equal(InterjectionClassifier.contextOf(events, 12, truncated)[0]?.length, 5);
  // 加载闸门：合法段放行；未知键 / 坏正则 / 非对象在此拒绝（与运行时同源）。
  ConfigError.validateConfig(JSON.parse(JSON.stringify({ interjection: { overlapRatio: 0.5 } })) as FileConfig);
  assert.throws(
    () =>
      ConfigError.validateConfig(
        JSON.parse(JSON.stringify({ interjection: { typo: 1 } })) as FileConfig,
      ),
    (error: unknown) => error instanceof ConfigError && /未知 key 'typo'/.test((error as Error).message),
  );
  assert.throws(
    () =>
      ConfigError.validateConfig(
        JSON.parse(JSON.stringify({ interjection: { ackPattern: '(' } })) as FileConfig,
      ),
    (error: unknown) => error instanceof ConfigError && /不是可编译的正则/.test((error as Error).message),
  );
  assert.throws(
    () => ConfigError.validateConfig(JSON.parse(JSON.stringify({ interjection: [] })) as FileConfig),
    (error: unknown) => error instanceof ConfigError && /interjection 应为对象/.test((error as Error).message),
  );
  // 装配透传：ResolvedConfig.interjection 与输入同引用（「声明未接线」判据同款）。
  const section = { relatedMarkers: ['自定义'] } as InterjectionConfig;
  const resolved = ConfigFactory.build({
    workspaceRoot: process.cwd(),
    maxSteps: 2,
    model: { generate: async () => ({ text: '' }) } as never,
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    events: new SilentEventPort(),
    interjection: section,
  });
  assert.strictEqual(resolved.interjection, section);
});

test('⑤ 反硬编码守卫：迁移的字面量不得再出现在 core/steering 的代码行里（注释除外）', () => {
  const literals = [
    '算了',
    '不用了',
    '换个任务',
    '帮我',
    '重新开始',
    '好的?',
    '嗯+',
    '0.15',
    '2000',
  ];
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!name.endsWith('.ts') || name.endsWith('.d.ts')) continue;
      const rel = relative(repoRoot, full).split(sep).join('/');
      const lines = readFileSync(full, 'utf8').split(/\r?\n/);
      lines.forEach((line, index) => {
        const trimmed = line.trim();
        // 注释行（`* ...` / `// ...` / `/* ...`）是文档，允许提及词表；代码行不允许。
        if (trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('/*')) return;
        for (const literal of literals) {
          if (line.includes(literal)) offenders.push(`${rel}:${index + 1} ${literal}`);
        }
      });
    }
  };
  walk(join(repoRoot, 'src', 'kernel', 'core', 'steering'));
  assert.deepStrictEqual(
    offenders,
    [],
    `插话词表必须只存在于 defaults/interjection.json；以下代码行仍在硬编码：\n${offenders.join('\n')}`,
  );
});
