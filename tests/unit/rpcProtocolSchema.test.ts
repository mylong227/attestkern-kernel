import assert from 'node:assert/strict';
import { test } from 'vitest';
import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import type { RpcProtocol } from '../../src/contracts/ports/protocol/rpcProtocol.ts';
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
    [{ ...valid, nested: { ...valid.nested, path: '/outside' } }, 'params.nested.path', '必须是工作区相对路径'],
    [{ ...valid, nested: { ...valid.nested, when: 'bad' } }, 'params.nested.when', '必须是 ISO 时间'],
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
  const generated = new RpcClientGenerator(schema).generateTs();
  assert.match(generated, /"count": number/u);
  assert.match(generated, /"enabled": boolean/u);
  assert.match(generated, /"looseList"\?: readonly unknown\[\]/u);
});
