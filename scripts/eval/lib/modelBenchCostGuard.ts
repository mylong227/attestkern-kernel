import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { CostBudget } from '../../../dist/kernel/adapters/model/costBudget.js';
import { Shape } from '../../../dist/kernel/util/shapeGuard/shape.js';

/** Opt-in CI cost reservations; the ledger records upper estimates, never an invoice. */
class ModelBenchCostGuard {
  private constructor() {}
  public static install(): void {
    const raw: unknown = JSON.parse(process.env.MODEL_BENCH_COST_PROFILE ?? 'null');
    const valid = Shape.objectOf({ limitUsd: Shape.isNumber, inputPer1M: Shape.isNumber,
      outputPer1M: Shape.isNumber, maxOutputTokens: Shape.isNumber });
    const endpoint = process.env.BASE_URL;
    const model = process.env.MODEL;
    const ledgerPath = process.env.MODEL_BENCH_LEDGER;
    if (!valid(raw) || raw.limitUsd <= 0 || raw.inputPer1M <= 0 || raw.outputPer1M <= 0 ||
        !Number.isSafeInteger(raw.maxOutputTokens) || raw.maxOutputTokens <= 0 ||
        !endpoint || !model || !ledgerPath) throw new Error('Invalid model bench cost profile');
    const previous: unknown = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, 'utf8')) :
      { conservativeReservedUpperUsd: 0, requests: 0 };
    const ledgerShape = Shape.objectOf({ conservativeReservedUpperUsd: Shape.isNumber, requests: Shape.isNumber });
    if (!ledgerShape(previous) || previous.conservativeReservedUpperUsd < 0 || !Number.isSafeInteger(previous.requests) || previous.requests < 0)
      throw new Error('Invalid model bench cost ledger');
    if (previous.conservativeReservedUpperUsd >= raw.limitUsd) throw new Error('Model bench cost budget exhausted');
    const budget = new CostBudget(raw.limitUsd - previous.conservativeReservedUpperUsd,
      new Map([[model, { inputPer1M: raw.inputPer1M, outputPer1M: raw.outputPer1M }]]));
    const original = globalThis.fetch;
    const modelEndpoint = endpoint.replace(/\/$/u, '') + '/chat/completions';
    let requests = previous.requests;
    globalThis.fetch = async (url, init) => {
      if (String(url) !== modelEndpoint || init?.method !== 'POST' || typeof init.body !== 'string')
        throw new Error('Cost guard only permits its configured model endpoint');
      const body: unknown = JSON.parse(init.body);
      const bodyShape = Shape.objectOf({ model: Shape.isString, max_tokens: Shape.optional(Shape.isNumber) });
      if (!bodyShape(body) || body.model !== model ||
          (body.max_tokens !== undefined && (!Number.isSafeInteger(body.max_tokens) || body.max_tokens <= 0)))
        throw new Error('Invalid model bench request');
      const outputLimit = Math.min(body.max_tokens ?? raw.maxOutputTokens, raw.maxOutputTokens);
      const bounded = { ...body, max_tokens: outputLimit };
      const serialized = JSON.stringify(bounded);
      const promptUpper = Buffer.byteLength(serialized, 'utf8') + 512;
      return budget.runMetered(model, promptUpper, outputLimit, async () => {
        budget.record(model, { promptTokens: promptUpper, completionTokens: outputLimit,
          totalTokens: promptUpper + outputLimit, estimated: true });
        writeFileSync(ledgerPath, JSON.stringify({ conservativeReservedUpperUsd:
          previous.conservativeReservedUpperUsd + budget.spentUsd, requests: ++requests,
          profile: raw, notInvoice: true }) + '\n');
        return original(url, { ...init, body: serialized });
      });
    };
  }
}

ModelBenchCostGuard.install();
