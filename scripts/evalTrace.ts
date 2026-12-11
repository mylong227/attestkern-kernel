#!/usr/bin/env node
/**
 * 确定性轨迹评测（M101）——把会话事件日志 fold 成 run 层轨迹，按规则四件套打分。
 *
 * 零凭据、零模型调用（纯规则检查，业界分层评测共识的确定性层）：
 *  - **步数上界**：工具调用次数 > max-steps 即违规；
 *  - **工具白名单**：白名单外的调用即违规（对接 delegation 能力面）；
 *  - **调用指纹循环检测**：同 name+参数 JCS 摘要重复 > 阈值即命中（优于单纯步数上限）；
 *  - **错误率上界**：失败 tool_result 占比超界即违规。
 *
 * 运行：
 *   node scripts/evalTrace.ts --log <events.jsonl>   # 评测一份会话事件日志（每行一个 SessionEvent）
 *   node scripts/evalTrace.ts --demo                 # 内嵌 mock 事件流（含指纹循环样例，零文件依赖）
 *   node scripts/evalTrace.ts --log ... --max-steps 20 --loop-threshold 3 --max-error-rate 0.5 \
 *        --whitelist web_fetch,read_file --out .tmp/trace.json
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 动态加载 dist 产物（先 npm run build）。 */
const importDist = async (relativePath) => {
  const url = new URL(`file:///${REPO_ROOT.replace(/\\/g, '/')}/dist/${relativePath}`);
  try {
    return await import(url.href);
  } catch (error) {
    throw new Error(
      `无法加载 dist/${relativePath}（${error.code ?? error.message}）。先执行 npm run build。`,
    );
  }
};

class EvalTraceCli {
  constructor() {
    throw new Error('EvalTraceCli 是纯静态类，禁止实例化');
  }

  /** 枚举校验（fail-closed，review-r15 P3-5：bogus 值不再静默按兜底档跑）。 */
  static matchModeOf(raw) {
    if (raw === undefined || raw === 'strict' || raw === 'unordered' || raw === 'subset' || raw === 'superset') return raw ?? 'strict';
    throw new Error(`--match-mode 只接受 strict | unordered | subset | superset，读到「${String(raw)}」`);
  }

  static argsMatchOf(raw) {
    if (raw === undefined || raw === 'ignore' || raw === 'exact') return raw ?? 'ignore';
    throw new Error(`--args-match 只接受 ignore | exact，读到「${String(raw)}」`);
  }

  static parseArgs(argv) {
    const values = new Map();
    for (let i = 0; i < argv.length; i += 1) {
      const argument = argv[i];
      if (!argument.startsWith('--')) continue;
      const [key, inline] = argument.slice(2).split('=', 2);
      if (inline !== undefined) {
        values.set(key, inline);
        continue;
      }
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        values.set(key, next);
        i += 1;
      } else {
        values.set(key, 'true');
      }
    }
    const numberOr = (key, fallback) => {
      const raw = values.get(key);
      if (raw === undefined) return fallback;
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error(`--${key} 需要非负数字，读到「${raw}」`);
      }
      return parsed;
    };
    const logPath = values.get('log');
    const demo = values.get('demo') === 'true';
    if (logPath === undefined && !demo) {
      throw new Error('需要 --log <events.jsonl> 或 --demo（内嵌样例）');
    }
    return {
      help: values.has('help'),
      logPath: logPath === undefined ? undefined : resolve(logPath),
      demo,
      maxSteps: numberOr('max-steps', 50),
      loopThreshold: numberOr('loop-threshold', 3),
      maxErrorRate: numberOr('max-error-rate', 1),
      whitelist:
        values.get('whitelist') === undefined
          ? undefined
          : values.get('whitelist').split(',').map((name) => name.trim()).filter(Boolean),
      allowEmpty: values.get('allow-empty') === 'true',
      expectedPath: values.get('expected') === undefined ? undefined : resolve(values.get('expected')),
      matchMode: EvalTraceCli.matchModeOf(values.get('match-mode')),
      argsMatch: EvalTraceCli.argsMatchOf(values.get('args-match')),
      outPath: values.get('out') === undefined ? undefined : resolve(values.get('out')),
    };
  }

  /** 内嵌 mock 事件流：一段含指纹循环的会话（web → shell×4 同参数 → 收尾），零文件依赖。 */
  static demoEvents() {
    const at = (seq) => new Date(1_700_000_000_000 + seq * 1_000).toISOString();
    const event = (seq, type, payload) => ({
      id: `evt-demo-${String(seq)}`,
      type,
      sessionId: 'demo-trace',
      timestamp: at(seq),
      seq,
      payload,
    });
    return [
      event(1, 'user', { content: 'demo：检查循环指纹' }),
      event(2, 'tool_call', { callId: 'd1', name: 'web_fetch', args: { url: 'https://example.test' } }),
      event(3, 'tool_result', { callId: 'd1', ok: true, output: 'ok' }),
      event(4, 'tool_call', { callId: 'd2', name: 'shell.run', args: { command: 'echo stuck' } }),
      event(5, 'tool_result', { callId: 'd2', ok: false, error: 'boom' }),
      event(6, 'tool_call', { callId: 'd3', name: 'shell.run', args: { command: 'echo stuck' } }),
      event(7, 'tool_result', { callId: 'd3', ok: false, error: 'boom' }),
      event(8, 'tool_call', { callId: 'd4', name: 'shell.run', args: { command: 'echo stuck' } }),
      event(9, 'tool_result', { callId: 'd4', ok: false, error: 'boom' }),
      event(10, 'tool_call', { callId: 'd5', name: 'shell.run', args: { command: 'echo stuck' } }),
      event(11, 'tool_result', { callId: 'd5', ok: false, error: 'boom' }),
      event(12, 'assistant', { content: 'done' }),
    ];
  }

  static loadEvents(logPath) {
    const text = readFileSync(logPath, 'utf8');
    const events = [];
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      const trimmed = line.trim();
      if (trimmed === '') continue;
      try {
        events.push(JSON.parse(trimmed));
      } catch (error) {
        console.warn(`[eval:trace] 第 ${String(index + 1)} 行非 JSON，跳过（${String(error.message).slice(0, 60)}）`);
      }
    }
    return events;
  }

  static async main(argv) {
    let args;
    try {
      args = EvalTraceCli.parseArgs(argv);
      if (args.help) {
        EvalTraceCli.printHelp();
        return 0;
      }
    } catch (error) {
      console.error(`[eval:trace] 参数错误：${error instanceof Error ? error.message : String(error)}`);
      return 2;
    }
    const { TraceFold, TrajectoryRules, TraceMatch } = await importDist('kernel/eval/trajectoryScorer.js');
    const events = args.demo === true ? EvalTraceCli.demoEvents() : EvalTraceCli.loadEvents(args.logPath);
    const trajectory = TraceFold.fold(events);
    // P2-7：空轨迹 fail-open 收口——--log 模式解析不出任何工具调用（空文件/全畸形行/
    // 路径错行）时评测无效，退出码 2（区别于「违规=1」）；--allow-empty 显式放行。
    if (args.demo !== true && trajectory.calls.length === 0 && args.allowEmpty !== true) {
      console.error('[eval:trace] EVAL_EMPTY：事件流中没有任何 tool_call（空文件/全畸形行/路径错行）——评测无效。确认日志格式，或用 --allow-empty 显式接受空轨迹。');
      return 2;
    }
    const verdict = TrajectoryRules.apply(trajectory, {
      maxSteps: args.maxSteps,
      ...(args.whitelist !== undefined ? { toolWhitelist: args.whitelist } : {}),
      loopRepeatThreshold: args.loopThreshold,
      maxErrorRate: args.maxErrorRate,
    });
    const findings = [...verdict.findings];
    // M102：参考轨迹匹配（--expected 参考轨迹 JSON + --match-mode 四档 + --args-match 参数比对）。
    if (args.expectedPath !== undefined) {
      const expected = JSON.parse(readFileSync(args.expectedPath, 'utf8'));
      findings.push(TraceMatch.evaluate(trajectory, expected, { mode: args.matchMode, argsMatch: args.argsMatch }));
    }
    const finalVerdict = {
      ...verdict,
      findings,
      passed: findings.every((finding) => finding.score === 1),
    };
    const receipt = {
      schema: 'attestkern-eval-trace/v1',
      meta: {
        generatedAt: new Date().toISOString(),
        source: args.demo === true ? 'demo' : args.logPath,
        sessionId: trajectory.sessionId ?? null,
        rules: {
          maxSteps: args.maxSteps,
          loopThreshold: args.loopThreshold,
          maxErrorRate: args.maxErrorRate,
          whitelist: args.whitelist ?? null,
          expected: args.expectedPath ?? null,
          matchMode: args.expectedPath !== undefined ? args.matchMode : null,
        },
      },
      verdict: finalVerdict,
      calls: trajectory.calls,
    };
    EvalTraceCli.print(receipt);
    if (args.outPath !== undefined) {
      mkdirSync(dirname(args.outPath), { recursive: true });
      writeFileSync(args.outPath, `${JSON.stringify(receipt, null, 2)}\n`);
      console.log(`\nJSON 已落盘：${args.outPath}`);
    }
    return finalVerdict.passed ? 0 : 1;
  }

  static print(receipt) {
    const { meta, verdict } = receipt;
    console.log(`确定性轨迹评测（M101；session=${String(meta.sessionId)}，calls=${String(verdict.calls)}）\n`);
    console.log('| 检查项 | 结论 | 说明 |');
    console.log('| -- | -- | -- |');
    for (const finding of verdict.findings) {
      console.log(`| ${finding.key} | ${finding.score === 1 ? '✅' : '❌'} | ${finding.comment} |`);
    }
    console.log(
      verdict.passed
        ? '\n结论：轨迹全部检查项通过。'
        : '\n结论：轨迹存在违规项（退出码 1）——过程质量问题，与任务成败（eval:longtasks）互补。',
    );
  }

  static printHelp() {
    console.log(`确定性轨迹评测（M101）

用法：
  node scripts/evalTrace.ts --log <events.jsonl> [选项]
  node scripts/evalTrace.ts --demo

选项：
  --log <path>           会话事件日志（JSONL，每行一个 SessionEvent）
  --demo                 内嵌 mock 事件流（含指纹循环样例）
  --max-steps <n>        步数上界（缺省 50）
  --loop-threshold <n>   调用指纹循环阈值（缺省 3）
  --max-error-rate <r>   错误率上界 0–1（缺省 1 = 不生效）
  --whitelist <t1,t2>    工具白名单（逗号分隔；缺省不检查）
  --allow-empty          显式接受空轨迹（缺省空轨迹 = 评测无效，退出码 2）
  --expected <path>      参考轨迹 JSON（{ calls: [{name, args?}] }，M102）
  --match-mode <mode>    匹配档位：strict（缺省）/ unordered / subset / superset
  --args-match <mode>    参数比对：ignore（缺省，只比工具名）/ exact（参数 JCS 摘要相等）
  --out <path>           JSON 落盘路径
  --help                 显示本帮助`);
  }
}

process.exitCode = await EvalTraceCli.main(process.argv.slice(2));
