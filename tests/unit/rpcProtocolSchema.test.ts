import assert from 'node:assert/strict';
import { test } from 'vitest';
import ts from 'typescript-legacy';
import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import type { RpcFieldSchema } from '../../src/contracts/ports/protocol/rpcFieldSchema.ts';
import type {
  RpcProtocol,
  RpcValidationLimits,
} from '../../src/contracts/ports/protocol/rpcProtocol.ts';
import { RpcClientGenerator } from '../../src/kernel/protocol/rpcClientGenerator.ts';
import { RpcProtocolSchema } from '../../src/kernel/protocol/rpcProtocolSchema.ts';

const protocol: RpcProtocol = {
  version: 1,
  methods: [
    {
      name: 'delivery.create',
      owner: 'delivery',
      params: {
        goal: { type: 'string', required: true },
        acceptance: {
          type: 'array',
          required: true,
          items: { type: 'string' },
        },
        mode: {
          type: 'string',
          required: true,
          enum: ['manual', 'automatic'],
        },
        paths: {
          type: 'object',
          required: false,
          additionalProperties: false,
          properties: {
            workspace: { type: 'string', required: true, format: 'path' },
          },
        },
      },
      result: {
        id: { type: 'string', required: true, format: 'id' },
      },
    },
    {
      name: 'empty.call',
      owner: 'test',
      params: {},
      result: {},
      stream: { event: 'empty.event' },
      deprecated: 'use delivery.create',
    },
  ],
};

test('RPC schema：递归校验必填、枚举、嵌套、格式与扩展字段', () => {
  const schema = new RpcProtocolSchema(protocol);
  assert.equal(
    schema.validate('delivery.create', {
      goal: 'deliver',
      acceptance: ['pass'],
      mode: 'manual',
      paths: { workspace: 'src/app' },
    }),
    null,
  );
  assert.deepEqual(
    schema.validate('delivery.create', {
      goal: 'deliver',
      acceptance: ['pass'],
      mode: 'invalid',
      paths: { workspace: 'src/app' },
    }),
    { path: 'params.mode', message: '必须是枚举值之一：manual, automatic' },
  );
  assert.deepEqual(
    schema.validate('delivery.create', {
      goal: 'deliver',
      acceptance: [42],
      mode: 'manual',
      paths: { workspace: 'src/app' },
    }),
    { path: 'params.acceptance[0]', message: '必须是 string' },
  );
  assert.deepEqual(
    schema.validate('delivery.create', {
      goal: 'deliver',
      acceptance: ['pass'],
      mode: 'manual',
      paths: { workspace: '../outside' },
    }),
    { path: 'params.paths.workspace', message: '路径不得越过工作区' },
  );
  assert.deepEqual(
    schema.validate('delivery.create', {
      goal: 'deliver',
      acceptance: ['pass'],
      mode: 'manual',
      paths: { workspace: 'src/app', extra: true },
    }),
    { path: 'params.paths.extra', message: '不允许的扩展字段' },
  );
});

test('RPC schema：未知方法与重复方法 fail-closed', () => {
  const schema = new RpcProtocolSchema(protocol);
  assert.deepEqual(schema.validate('unknown', {}), {
    path: 'method',
    message: '未知 RPC 方法：unknown',
  });
  assert.throws(
    () =>
      new RpcProtocolSchema({
        version: 1,
        methods: [protocol.methods[0]!, protocol.methods[0]!],
      }),
    (error: unknown) =>
      error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
  );
  assert.throws(
    () => new RpcProtocolSchema({ version: 0, methods: [] }),
    (error: unknown) =>
      error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
  );
  assert.throws(
    () =>
      new RpcProtocolSchema({
        version: 1,
        methods: [{ ...protocol.methods[0]!, name: '' }],
      }),
    (error: unknown) =>
      error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
  );
  assert.throws(
    () => schema.assertValid('delivery.create', []),
    (error: unknown) =>
      error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
  );
  schema.assertValid('delivery.create', {
    goal: 'deliver',
    acceptance: ['pass'],
    mode: 'automatic',
  });
});

test('RPC schema：生成 TypeScript 调用面与文档', () => {
  const generator = new RpcClientGenerator(new RpcProtocolSchema(protocol));
  const ts = generator.generateTs();
  assert.match(ts, /"delivery\.create": \{/u);
  assert.match(ts, /"mode": "manual" \| "automatic"/u);
  assert.match(ts, /"workspace": string/u);
  assert.match(ts, /export type RpcMethod = keyof RpcCallMap;/u);
  const emptyEnumTs = new RpcClientGenerator(new RpcProtocolSchema({
    version: 1,
    methods: [{
      name: 'empty.enum', owner: 'test',
      params: { value: { type: 'string', enum: [] } },
      result: {},
    }],
  })).generateTs();
  assert.match(emptyEnumTs, /"value"\?: never/u);
  const docs = generator.generateDocs();
  assert.match(docs, /# RPC Protocol v1/u);
  assert.match(docs, /\| `delivery\.create` \| `delivery` \|/u);
  assert.match(docs, /\| `empty\.call` \| `test` \| - \| unknown \| empty\.event \| use delivery\.create \|/u);
});

test('RPC schema：覆盖所有字段类型、格式和对象扩展策略', () => {
  const schema = new RpcProtocolSchema({
    version: 2,
    methods: [
      {
        name: 'all.fields',
        owner: 'test',
        params: {
          name: { type: 'string', required: true },
          count: { type: 'number', required: true },
          enabled: { type: 'boolean', required: true },
          ids: { type: 'array', required: true, items: { type: 'string', format: 'id' } },
          looseList: { type: 'array', required: false },
          emptyObject: { type: 'object', required: false },
          nested: {
            type: 'object',
            required: true,
            additionalProperties: false,
            properties: {
              path: { type: 'string', required: true, format: 'path' },
              when: { type: 'string', required: true, format: 'iso-time' },
              digest: { type: 'string', required: true, format: 'sha256' },
              url: { type: 'string', required: true, format: 'url' },
            },
          },
        },
        result: {},
      },
    ],
  });
  assert.equal(
    schema.validate('all.fields', {
      name: 'n',
      count: 1,
      enabled: true,
      ids: ['id-1'],
      looseList: [1, 'two'],
      emptyObject: { any: true },
      nested: {
        path: 'src/a.ts',
        when: '2026-12-14T00:00:00.000Z',
        digest: 'a'.repeat(64),
        url: 'https://example.test',
      },
    }),
    null,
  );
  const valid = {
    name: 'n',
    count: 1,
    enabled: true,
    ids: ['id-1'],
      looseList: [1, 'two'],
      emptyObject: { any: true },
    nested: {
      path: 'src/a.ts',
      when: '2026-12-14T00:00:00.000Z',
      digest: 'a'.repeat(64),
      url: 'https://example.test',
    },
  };
  const cases: readonly [Record<string, unknown>, string, string][] = [
    [{ ...valid, name: 1 }, 'params.name', '必须是 string'],
    [{ ...valid, count: '1' }, 'params.count', '必须是 number'],
    [{ ...valid, enabled: 1 }, 'params.enabled', '必须是 boolean'],
    [{ ...valid, ids: 'id' }, 'params.ids', '必须是 array'],
    [{ ...valid, nested: [] }, 'params.nested', '必须是 object'],
    [{ ...valid, nested: { ...valid.nested, path: '' } }, 'params.nested.path', '必须是工作区相对路径'],
    [{ ...valid, nested: { ...valid.nested, path: 'C:/outside' } }, 'params.nested.path', '必须是工作区相对路径'],
    [{ ...valid, nested: { ...valid.nested, path: 'C:outside' } }, 'params.nested.path', '必须是工作区相对路径'],
    [{ ...valid, nested: { ...valid.nested, path: '/outside' } }, 'params.nested.path', '必须是工作区相对路径'],
    [{ ...valid, nested: { ...valid.nested, when: 'bad' } }, 'params.nested.when', '必须是 ISO 时间'],
    [{ ...valid, nested: { ...valid.nested, when: '12/14/2026' } }, 'params.nested.when', '必须是 ISO 时间'],
    [{ ...valid, nested: { ...valid.nested, when: '2026-02-30T00:00:00Z' } }, 'params.nested.when', '必须是 ISO 时间'],
    [{ ...valid, nested: { ...valid.nested, when: '2026-12-14T08:00:00+24:00' } }, 'params.nested.when', '必须是 ISO 时间'],
    [{ ...valid, nested: { ...valid.nested, digest: 'x' } }, 'params.nested.digest', '必须是 SHA-256'],
    [{ ...valid, nested: { ...valid.nested, url: 'ftp://x' } }, 'params.nested.url', '必须是 http(s) URL'],
    [{ ...valid, ids: [1] }, 'params.ids[0]', '必须是 string'],
    [{ ...valid, ids: ['bad id'] }, 'params.ids[0]', '必须是稳定 id'],
    [{ ...valid, nested: { ...valid.nested, url: 'not-a-url' } }, 'params.nested.url', '必须是 http(s) URL'],
  ];
  for (const [input, path, message] of cases) {
    assert.deepEqual(schema.validate('all.fields', input), { path, message });
  }
  assert.deepEqual(schema.validate('all.fields', undefined), {
    path: 'params.name',
    message: '必填字段缺失',
  });
  assert.deepEqual(schema.validate('all.fields', null), {
    path: 'params.name',
    message: '必填字段缺失',
  });
  assert.equal(schema.method('missing'), undefined);
  assert.deepEqual(schema.names(), ['all.fields']);
  const noFraction = new RpcProtocolSchema({
    version: 1,
    methods: [{
      name: 'time',
      owner: 'test',
      params: {
        when: { type: 'string', format: 'iso-time' },
        other: { type: 'string', format: 'unsupported' as 'url' },
      },
      result: {},
    }],
  });
  assert.equal(noFraction.validate('time', { when: '2026-12-14T08:00:00+08:00' }), null);
  assert.deepEqual(noFraction.validate('time', { when: '2026-12-14T08:00:00Z', other: 'x' }), {
    path: 'params.other',
    message: '未知字符串格式：unsupported',
  });
  const generated = new RpcClientGenerator(schema).generateTs();
  assert.match(generated, /"count": number/u);
  assert.match(generated, /"enabled": boolean/u);
  assert.match(generated, /"looseList"\?: readonly \(unknown\)\[\]/u);
});

test('RPC schema：数组枚举生成合法 TypeScript 并通过编译', () => {
  const schema = new RpcProtocolSchema({
    version: 1,
    methods: [{
      name: 'enum.array',
      owner: 'test',
      params: {
        values: {
          type: 'array',
          items: { type: 'string', enum: ['a', 'b'] },
        },
      },
      result: {},
    }],
  });
  const generated = new RpcClientGenerator(schema).generateTs();
  assert.match(generated, /readonly \("a" \| "b"\)\[\]/u);
  const fileName = 'generated.ts';
  // 生成物无 import：跳过模块与自动 @types 解析，避免全量并发下的编译超时。
  const options = { noEmit: true, strict: true, target: ts.ScriptTarget.ES2022, noResolve: true, types: [] };
  const host = ts.createCompilerHost(options);
  const originalGetSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, languageVersion, onError, shouldCreateNewSourceFile) =>
    name === fileName
      ? ts.createSourceFile(name, generated, languageVersion, true)
      : originalGetSourceFile(name, languageVersion, onError, shouldCreateNewSourceFile);
  host.fileExists = (name) => name === fileName || ts.sys.fileExists(name);
  host.readFile = (name) => name === fileName ? generated : ts.sys.readFile(name);
  const program = ts.createProgram([fileName], options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program).filter((diagnostic) =>
    diagnostic.file?.fileName === fileName);
  assert.deepEqual(
    diagnostics.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')),
    [],
  );
});

test('RPC schema：非法运行期字段类型返回问题码而非裸 TypeError', () => {
  const schema = new RpcProtocolSchema({
    version: 1,
    methods: [{
      name: 'broken',
      owner: 'test',
      params: { value: { type: 'strng' as 'string' } },
      result: {},
    }],
  });
  assert.deepEqual(schema.validate('broken', { value: 1 }), {
    path: 'params.value',
    message: '未知字段类型：strng',
  });
  assert.throws(
    () => schema.assertValid('broken', { value: 1 }),
    (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
  );
});

test('RPC 生成器：未知运行期字段类型降级为 unknown', () => {
  const schema = new RpcProtocolSchema({
    version: 1,
    methods: [{
      name: 'unknown.field',
      owner: 'test',
      params: { value: { type: 'unknown' as 'string' } },
      result: {},
    }],
  });
  assert.match(new RpcClientGenerator(schema).generateTs(), /"value"\?: unknown/u);
});

test('RPC schema：深度、节点与数组长度均有硬上限', () => {
  const schema = new RpcProtocolSchema({
    version: 1,
    methods: [{
      name: 'bounded',
      owner: 'test',
      params: {
        list: { type: 'array', items: { type: 'number' } },
        nested: {
          type: 'object',
          properties: {
            next: {
              type: 'object',
              properties: { value: { type: 'string' } },
            },
          },
        },
      },
      result: {},
    }],
  }, {
    limits: { maxDepth: 2, maxNodes: 4, maxArrayItems: 2 },
  });
  assert.deepEqual(schema.validate('bounded', { list: [1, 2, 3] }), {
    path: 'params.list',
    message: '数组长度超过 2',
  });
  assert.match(
    schema.validate('bounded', { nested: { next: { value: 'x' } } })?.message ?? '',
    /嵌套深度超过 2|节点数超过 4/u,
  );
  assert.throws(
    () => new RpcProtocolSchema({ version: 1, methods: [] }, {
      limits: { maxDepth: 0, maxNodes: 1, maxArrayItems: 1 },
    }),
    (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
  );
});

test('RPC 生成器：循环 schema 在深度上限处 fail-closed', () => {
  const cyclic: Record<string, unknown> = { type: 'object', properties: {} };
  (cyclic['properties'] as Record<string, unknown>)['self'] = cyclic;
  const schema = new RpcProtocolSchema({
    version: 1,
    methods: [{
      name: 'cyclic',
      owner: 'test',
      params: { value: cyclic as unknown as RpcFieldSchema },
      result: {},
    }],
  }, {
    limits: { maxDepth: 4, maxNodes: 10, maxArrayItems: 10 },
  });
  assert.throws(
    () => new RpcClientGenerator(schema).generateTs(),
    (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
  );
});

test('RPC schema：节点预算与无效上限均 fail-closed', () => {
  const fields = new RpcProtocolSchema({
    version: 1,
    methods: [{
      name: 'fields',
      owner: 'test',
      params: {
        a: { type: 'string' },
        b: { type: 'string' },
        c: { type: 'string' },
      },
      result: {},
    }],
  }, {
    limits: { maxDepth: 8, maxNodes: 2, maxArrayItems: 8 },
  });
  assert.equal(fields.validate('fields', { a: 'a', b: 'b', c: 'c' })?.path, 'params.c');
  assert.throws(
    () => new RpcProtocolSchema({ version: 1, methods: [] }, {
      limits: [] as unknown as RpcValidationLimits,
    }),
    (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
  );
});

test('RPC 生成器：节点预算超过上限时 fail-closed', () => {
  const schema = new RpcProtocolSchema({
    version: 1,
    methods: [{
      name: 'nodes',
      owner: 'test',
      params: {
        a: { type: 'string' },
        b: { type: 'string' },
        c: { type: 'string' },
      },
      result: {},
    }],
  }, {
    limits: { maxDepth: 8, maxNodes: 2, maxArrayItems: 8 },
  });
  assert.throws(
    () => new RpcClientGenerator(schema).generateTs(),
    (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
  );
});
