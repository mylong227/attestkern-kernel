/**
 * 区分性检索对照池（M97 / A3，RESEARCH-L §4.4）。
 *
 * 为什么需要：M69 缺省池的答案事实与查询词面直合（entity-i ↔ entity-i），
 * BM25 四组对照恒 recall/MRR 1.000——**机制闭环已证但质量结论无区分度**
 * （RESIDUAL R1/N10）。本池按三级难度构造 BM25 真实面对的困难：
 *
 *  - **easy**：与缺省池同形（答案事实 + 通用干扰）——饱和确认档（预期 ≈1.000）；
 *  - **medium**：同模板邻居噪声——8 条同级事实共享全部模板词，唯一区分符是实体 id；
 *  - **hard**：交叉引用污染——邻居事实**提及目标实体**（对比句式使目标 token 在
 *    干扰项中的 tf 高于答案事实）+ 别名释义（查询用别名、档案别处），加长 haystack。
 *
 * 答案判定口径不变（LongMemEval.normalize 后子串包含）——答案串 = 答案事实全文，
 * 检索进 top-k 即命中。零凭据（mock 档即可跑通四组对照）。
 */

/** hard/medium 档的别名表（与实体 id 无词面重叠——查询走别名，答案事实带别名）。 */
const ALIASES = [
  '潮汐锁定', '相变蓄热', '分布式锁', '灰度发布', '等距映射',
  '厌氧消化', '峰值削填', '波特率', '磁滞回线', '龙格现象',
  '过阻尼', '光栅衍射', '盐析', '滚动预算', '语义漂移',
  '冷启动', '旁路缓存', '幂等键', '背压', '影子账本',
];

/**
 * 区分性 case 池构造器。
 */
export class DiscriminatingPool {
  /**
   * 池纯度自检（review-r13 P1-2/P2-1/P2-2 的机检背书，随判据跑）：
   *  - 邻居/混淆事实的实体 id 恒不等于目标 id（答案文本不在 haystack 中重复）；
   *  - 「对比纪要」邻居事实恒不含目标别名（目标 token idf 标定成立）。
   * @param {number} count 每级条数（与跑批一致）。
   * @returns {string[]} 违规明细（空数组 = 纯度成立）。
   */
  static selfCheck(count = 10) {
    const violations = [];
    for (const { tier, cases } of DiscriminatingPool.build(count)) {
      for (const testCase of cases) {
        const targetId = Number(testCase.id.split('-')[1]);
        const targetAlias = tier === 'hard' ? testCase.question.split('路线')[0] : undefined;
        const duplicates = testCase.facts.filter((fact) => fact.text === testCase.answer).length;
        if (duplicates > 1) {
          violations.push(`${tier}/${testCase.id}：答案文本在 haystack 重复 ${String(duplicates)} 次`);
        }
        for (const fact of testCase.facts) {
          if (tier !== 'hard' || fact.text === testCase.answer) continue;
          for (const id of fact.text.match(/entity-(\d+)/g) ?? []) {
            if (Number(id.slice('entity-'.length)) === targetId && !fact.text.includes('实体档案')) {
              violations.push(`${tier}/${testCase.id}：非档案事实提及目标实体 id`);
            }
          }
          if (targetAlias !== undefined && fact.text.includes(targetAlias) && !fact.text.includes('交叉引用') && !fact.text.includes('实体档案')) {
            violations.push(`${tier}/${testCase.id}：邻居事实泄漏目标别名`);
          }
        }
      }
    }
    return violations;
  }

  /**
   * 构造三级池（每级 count 条）。
   * @param {number} count 每级条数（1–50）。
   * @returns {{tier: string, cases: object[]}[]} 三级池（easy / medium / hard）。
   */
  static build(count = 10) {
    return [
      { tier: 'easy', cases: DiscriminatingPool.buildEasy(count) },
      { tier: 'medium', cases: DiscriminatingPool.buildMedium(count) },
      { tier: 'hard', cases: DiscriminatingPool.buildHard(count) },
    ];
  }

  /**
   * easy 档：与缺省池同形（饱和确认档）。
   * @param {number} count 条数。
   * @returns {object[]} 用例。
   */
  static buildEasy(count) {
    const cases = [];
    for (let i = 0; i < count; i += 1) {
      const answer = `答案事实 ${i}：关键实体 entity-${i} 的结论是 value-${i}`;
      const facts = [
        { text: `干扰事实 ${i}-A：关于主题 ${i % 5} 的背景说明` },
        { text: answer },
        { text: `干扰事实 ${i}-B：与查询无关的填充` },
      ];
      cases.push({ id: `easy-${i}`, question: `entity-${i} 的结论是什么`, answer, facts });
    }
    return cases;
  }

  /**
   * medium 档：8 条同模板邻居事实（共享全部模板词，唯一区分符 = 实体 id）。
   * @param {number} count 条数。
   * @returns {object[]} 用例。
   */
  static buildMedium(count) {
    const cases = [];
    for (let i = 0; i < count; i += 1) {
      const facts = [];
      for (let j = 0; j < 8; j += 1) {
        facts.push({
          text: `验证报告：实体 entity-${DiscriminatingPool.siblingIdOf(i * 8 + j + 1, i, 64)} 的验证结论是 value-${DiscriminatingPool.siblingIdOf(i * 8 + j + 1, i, 64)}，方案要点与风险评估齐备`,
        });
      }
      const answer = `验证报告：实体 entity-${i} 的验证结论是 value-${i}，方案要点与风险评估齐备`;
      facts.splice(i % facts.length, 0, { text: answer });
      cases.push({ id: `medium-${i}`, question: `entity-${i} 的验证结论是什么`, answer, facts });
    }
    return cases;
  }

  /**
   * 邻居实体 id 生成：候选撞目标 id 时 +1 避让（review-r13 P2-1/P2-2——撞车会把答案
   * 文本复制进 haystack（medium）或让混淆事实自引用（hard），破坏用例纯度）。
   * @param {number} candidate 候选 id。
   * @param {number} target 目标实体 id。
   * @param {number} modulus id 取值域。
   * @returns {number} 不等于 target 的邻居 id。
   */
  static siblingIdOf(candidate, target, modulus) {
    const base = ((candidate % modulus) + modulus) % modulus;
    return base === target ? (base + 1) % modulus : base;
  }

  /**
   * hard 档：混淆事实 + 别名释义。
   *
   * 逐案可变（1–4 条）**混淆事实**提及目标别名（2×tf）且查询词全覆盖（路线/复核/结论），
   * 严格压过答案事实（alias 1×）⇒ BM25 把它们排在答案事实之前；可变条数把 hard 档压进
   * 「部分降级」区间（混淆 ≤3 条时答案仍在 top-4 内、=4 条时被挤出）——给改写/精排留
   * 可测的改善空间，也不打到地板。邻居事实的别名映射**显式避让目标别名**（撞上即 +1，
   * review-r13 P1-2：原 `(sibling+3)%20` 映射每案有 1–2 条泄漏目标别名，idf 标定失真）。
   * haystack 41–44 条（1 档案 + 1–4 混淆 + 37 邻居 + 1 答案）。
   * @param {number} count 条数。
   * @returns {object[]} 用例。
   */
  static buildHard(count) {
    const cases = [];
    for (let i = 0; i < count; i += 1) {
      const aliasIndex = i % ALIASES.length;
      const alias = ALIASES[aliasIndex];
      // 答案事实带附加说明（拉长文本，抵消 BM25 长度归一化对短文本的加成）。
      const answer = `结论记录：${alias}路线的复核结论是 value-${i}（由 lead-${i} 签认，复核过程与样本明细见验证附录与对照台账）`;
      const facts = [{ text: `实体档案：entity-${i} 采用${alias}路线，负责人 lead-${i}` }];
      // 逐案可变的混淆事实（1–4 条）：目标别名 ×2 + 查询词全覆盖 + 短文本。
      // 可变条数把 hard 档压进「部分降级」区间（混淆 ≤3 条时答案仍在 top-4 内、
      // =4 条时被挤出）——给改写/精排留可测的改善空间，也不打到地板。
      const confusers = (i % 4) + 1;
      for (let c = 0; c < confusers; c += 1) {
        const sibling = DiscriminatingPool.siblingIdOf(i * 10 + c + 1, i, 40);
        facts.push({
          text: `交叉引用：${alias}路线的复核结论见 entity-${sibling} 的 value-${sibling}（${alias}样本 ${c}）`,
        });
      }
      // 37 条邻居噪声：别名映射避让目标别名（review-r13 P1-2——保住目标 token 的 idf）。
      for (let j = 0; j < 37; j += 1) {
        const sibling = DiscriminatingPool.siblingIdOf(i * 7 + j + 7, i, 40);
        let aliasChoice = (sibling + 3) % ALIASES.length;
        if (aliasChoice === aliasIndex) {
          aliasChoice = (aliasChoice + 1) % ALIASES.length;
        }
        const siblingAlias = ALIASES[aliasChoice];
        facts.push({
          text: `对比纪要：${siblingAlias}路线的验证结论是 value-${sibling}（对照样本 ${j}，方案要点与风险评估齐备）`,
        });
      }
      facts.splice((i * 5 + 9) % facts.length, 0, { text: answer });
      cases.push({ id: `hard-${i}`, question: `${alias}路线的复核结论是什么`, answer, facts });
    }
    return cases;
  }
}
