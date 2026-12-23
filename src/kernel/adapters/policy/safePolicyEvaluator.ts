/**
 * 安全策略求值器（#S34）：纯递归下降解析 + 求值，零代码执行（绝无 eval/Function），fail-closed。
 *
 * 「规则 → 决策」的安全子集，但以安全子集实现：表达式只允许
 * 标识符/字面量/比较/布尔组合，解析失败或未知标识符一律视为 false（绝不让规则「意外通过」）。
 */
import type { PolicyDecision } from '../../../contracts/ports/runtime/policy/policyDecision.ts';
import type { PolicyEffect } from '../../../contracts/ports/runtime/policy/policyEffect.ts';
import type { PolicyFacts } from '../../../contracts/ports/runtime/policy/policyFacts.ts';
import type { PolicyPort } from '../../../contracts/ports/runtime/policy/policyPort.ts';
import type { PolicyRule } from '../../../contracts/ports/runtime/policy/policyRule.ts';

import type { Ast } from "./safePolicyEvaluator/ast.ts";

import { Parser } from "./safePolicyEvaluator/parser.ts";
import { ReDoSScreen } from '../../util/api/patternSafety.ts';

/**
 * @beta
 * 无第三方依赖安全策略求值器。
 */
export class SafePolicyEvaluator implements PolicyPort {
  /**
   * 对给定事实求值整个规则集：按序匹配，首条命中即生效；`when` 为空串视为恒真（兜底规则），
   * 解析失败的规则 fail-closed 跳过并记入 warnings；无命中返回默认决策（默认 'ask' 保守）。
   * @param rules 策略规则集（按声明顺序求值）。
   * @param facts 事实表；缺失标识符在比较中按空串、在真值判定中按 false 处理。
   * @param defaultEffect 无规则命中时的兜底效应，默认 'ask'。
   * @returns 最终决策（效应、命中规则名——无命中为 null、求值告警）。
   */
  public evaluate(
    rules: readonly PolicyRule[],
    facts: PolicyFacts,
    defaultEffect: PolicyEffect = 'ask',
  ): PolicyDecision {
    const warnings: string[] = [];
    for (const rule of rules) {
      let matched = false;
      try {
        matched =
          rule.when.trim() === ''
            ? true
            : SafePolicyEvaluator.evalAst(SafePolicyEvaluator.compileExpression(rule.when), facts);
      } catch (err) {
        // 规则表达式解析失败 → fail-closed：跳过该规则，绝不意外放行。
        warnings.push(`规则「${String(rule.name)}」表达式解析失败已跳过: ${String((err as Error).message)}`);
        continue;
      }
      if (matched) {
        return { effect: rule.effect, matchedRule: rule.name, warnings };
      }
    }
    return { effect: defaultEffect, matchedRule: null, warnings };
  }

  /** 单独求值一条表达式（供工具/调试）：解析或求值失败一律返回 false（fail-closed，绝不意外放行）。
   * @param expression 策略表达式源码。
   * @param facts 事实表。
   * @returns 表达式真值；任何解析/求值异常都归一为 false。
   */
  public test(expression: string, facts: PolicyFacts): boolean {
    try {
      return SafePolicyEvaluator.evalAst(SafePolicyEvaluator.compileExpression(expression), facts);
    } catch {
      return false; // fail-closed
    }
  }
  /**
   * 递归求值 AST 为布尔结果（fail-closed：未知标识符按 false，非法正则/类型不匹配按 false）。
   * @param node Ast
   * @param facts PolicyFacts
   * @returns boolean
   */
  public static evalAst(node: Ast, facts: PolicyFacts): boolean {
    switch (node.t) {
      case 'val':
        return node.v === true;
      case 'ident': {
        const v = facts[node.name];
        return v === true;
      }
      case 'not':
        return !SafePolicyEvaluator.evalAst(node.e, facts);
      case 'and':
        return (
          SafePolicyEvaluator.evalAst(node.l, facts) && SafePolicyEvaluator.evalAst(node.r, facts)
        );
      case 'or':
        return (
          SafePolicyEvaluator.evalAst(node.l, facts) || SafePolicyEvaluator.evalAst(node.r, facts)
        );
      case 'cmp': {
        const left = SafePolicyEvaluator.resolve(node.l, facts);
        const right = SafePolicyEvaluator.resolve(node.r, facts);
        switch (node.op) {
          case '==':
            return SafePolicyEvaluator.looseEq(left, right);
          case '!=':
            return !SafePolicyEvaluator.looseEq(left, right);
          case '~': {
            if (typeof left !== 'string' || typeof right !== 'string') return false;
            // 2026-12-12 CR5：`right` 是模型可写的规则文本（`policy_eval` 恒注册且只读白名单
            // 自动放行），直接 `new RegExp(right).test(left)` 会把灾难性回溯放在宿主事件循环上
            // 同步执行——一条 `(a+)+$` 即挂死进程。复用 grep 的同一道 ReDoS 预筛（单一真源）。
            if (!ReDoSScreen.inspect(right).safe) return false;
            try {
              return new RegExp(right).test(left);
            } catch {
              return false;
            }
          }
          case 'in': {
            if (Array.isArray(right)) return right.includes(left as string);
            if (typeof right === 'string') return right.includes(String(left));
            return false;
          }
        }
        return false;
      }
    }
  }
  /**
   * 解析操作数节点为比较用值：字面量原样、标识符查事实表（缺失按空串）、 子表达式保守求值为布尔（不支持嵌套集合语义）。
   * @param node Ast
   * @param facts PolicyFacts
   * @returns string | number | boolean | readonly string[]
   */
  public static resolve(
    node: Ast,
    facts: PolicyFacts,
  ): string | number | boolean | readonly string[] {
    if (node.t === 'val') return node.v;
    if (node.t === 'ident') {
      const v = facts[node.name];
      return v === undefined ? '' : v;
    }
    return SafePolicyEvaluator.evalAst(node, facts); // 子表达式（如 `in (a or b)` 不被支持，这里保守返回布尔）
  }
  /**
   * 宽松相等：数字/布尔按严格相等，其余一律转字符串比较（跨类型比较不抛错）。
   * @param a unknown
   * @param b unknown
   * @returns boolean
   */
  public static looseEq(a: unknown, b: unknown): boolean {
    if (typeof a === 'number' && typeof b === 'number') return a === b;
    if (typeof a === 'boolean' && typeof b === 'boolean') return a === b;
    return String(a) === String(b);
  }

  /**
   * @beta
   * 编译一条表达式字符串为 AST（缓存由调用方决定；单次求值直接调 `test`）。
   * @param src 表达式源码。
   * @returns 解析出的 AST；语法错误时抛出（fail-closed 由调用方决定跳过策略）。
   */
  public static compileExpression(src: string): Ast {
    return new Parser(Parser.tokenize(src)).parse();
  }
}
