import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildImportCaseBlock,
  buildImportPrompt,
  normalizeImportCase,
  parseImportAnalysis,
  summarizeImportAnalysis,
  mergeImportCase,
  dropNonDifferences,
  pickImportModel
} from '../src/lab/importedCompare.js';

const CASE = {
  rowNumber: 2,
  voiceText: '本段口述内容',
  fixedText: '修正结果内容',
  genFindings: '生成所见内容',
  genConclusion: '生成结论内容',
  finalFindings: '正式报告所见内容',
  finalConclusion: '正式报告结论内容'
};

test('案例块包含六列标签与原文', () => {
  const block = buildImportCaseBlock(CASE, 1);
  assert.match(block, /【案例 1｜行号 2】/);
  for (const label of ['本段口述', '修正结果', '生成所见', '生成结论', '正式报告所见', '正式报告结论']) {
    assert.ok(block.includes(label), `应包含 ${label}`);
  }
  assert.ok(block.includes('本段口述内容'));
  assert.ok(block.includes('正式报告结论内容'));
});

test('空列标记为（空），不会漏字段', () => {
  const block = buildImportCaseBlock({ ...CASE, genConclusion: '' }, 1);
  assert.ok(block.includes('◆ 生成结论（场景二输出·超声提示）：\n（空）'));
});

test('提示词注入案例块', () => {
  const prompt = buildImportPrompt('前缀\n{cases}\n后缀', 'CASE_BLOCK');
  assert.equal(prompt, '前缀\nCASE_BLOCK\n后缀');
});

test('解析标准 JSON', () => {
  const raw = JSON.stringify({
    cases: [{
      rowNumber: 2,
      consistent: false,
      differences: [{ seq: 1, location: '内膜', generatedValue: '5mm', finalValue: '5mm 回声欠均', summary: '多了回声欠均' }],
      rootCauses: [{ seq: 1, location: '内膜', checkChain: '①…②…③…④…', verdict: '口述缺失', reason: '口述没提' }],
      realIssues: [],
      summary: '一句结论'
    }]
  });
  const parsed = parseImportAnalysis(raw);
  assert.equal(parsed.complete, true);
  assert.equal(parsed.cases.length, 1);
  const item = parsed.cases[0];
  assert.equal(item.rowNumber, 2);
  assert.equal(item.differences.length, 1);
  assert.equal(item.rootCauses[0].verdict, '口述缺失');
  assert.deepEqual(item.realIssues, []);
});

test('解析带代码围栏的 JSON', () => {
  const raw = '```json\n{"cases":[{"rowNumber":3,"consistent":true,"differences":[]}]}\n```';
  const parsed = parseImportAnalysis(raw);
  assert.equal(parsed.cases[0].rowNumber, 3);
  assert.equal(parsed.cases[0].consistent, true);
});

test('输出被截断时抢救已闭合的案例', () => {
  const raw = '{"cases":[{"rowNumber":2,"consistent":false,"differences":[{"seq":1,"location":"子宫位置"}],"rootCauses":[],"realIssues":[]},'
    + '{"rowNumber":3,"consistent":false,"differences":[{"seq":1,"loc';
  const parsed = parseImportAnalysis(raw);
  assert.equal(parsed.complete, false);
  assert.deepEqual(parsed.cases.map(item => item.rowNumber), [2]);
});

test('verdict 不在枚举内时归为无法判断', () => {
  const item = normalizeImportCase({
    rowNumber: 5,
    rootCauses: [{ seq: 1, checkChain: '链路', verdict: '模型有问题' }]
  });
  assert.equal(item.rootCauses[0].verdict, '无法判断');
});

test('verdict 为枚举子串时也能对上', () => {
  const item = normalizeImportCase({
    rowNumber: 5,
    rootCauses: [{ seq: 1, checkChain: '链路', verdict: '场景一缺陷（丢失数量词）' }]
  });
  assert.equal(item.rootCauses[0].verdict, '场景一缺陷');
});

test('没有 consistent 字段时按差别点推断', () => {
  assert.equal(normalizeImportCase({ rowNumber: 1, differences: [] }).consistent, true);
  assert.equal(normalizeImportCase({ rowNumber: 1, differences: [{ seq: 1, location: 'x' }] }).consistent, false);
});

test('空产出返回 null', () => {
  assert.equal(parseImportAnalysis(''), null);
  assert.equal(parseImportAnalysis('模型说自己不会做'), null);
  assert.equal(parseImportAnalysis('{"cases":[]}').cases.length, 0);
});

test('汇总按 target 聚合，口述类不计入场景', () => {
  const cases = [
    { analysis: { status: 'completed', differences: [{}, {}], realIssues: [{ target: '场景一' }, { target: '场景一' }], rootCauses: [{ verdict: '场景一缺陷' }, { verdict: '口述缺失' }] } },
    { analysis: { status: 'completed', differences: [], realIssues: [], rootCauses: [] } },
    { analysis: { status: 'failed' }, rowNumber: 9 }
  ];
  const summary = summarizeImportAnalysis(cases);
  assert.equal(summary.analyzed, 2);
  assert.equal(summary.total, 3);
  assert.equal(summary.casesWithIssue, 1);
  assert.equal(summary.diffCount, 2);
  assert.equal(summary.targetCount['场景一'], 2);
  assert.equal(summary.targetCount['口述'], 0);
  assert.equal(summary.verdictCount['场景一缺陷'], 1);
  assert.equal(summary.verdictCount['口述缺失'], 1);
});

// ============ 多轮合并 ============



const roundA = {
  rowNumber: 2,
  differences: [
    { seq: 1, location: '左侧弱回声数量词', generatedValue: '左侧弱回声', finalValue: '左侧几枚弱回声', summary: '少了「几枚」' },
    { seq: 2, location: '左侧弱回声尺寸', generatedValue: '25*20*21mm', finalValue: '32*25*21mm', summary: '尺寸不同' }
  ],
  rootCauses: [
    { seq: 1, location: '左侧弱回声数量词', verdict: '场景一缺陷', reason: '清洗丢了数量词', checkChain: '①修正结果无「几枚」' },
    { seq: 2, location: '左侧弱回声尺寸', verdict: '口述错误', reason: '口述说错', checkChain: '①修正结果与生成一致' }
  ],
  realIssues: [{ target: '场景一', problem: '丢了「几枚」', evidence: '', suggestion: '' }],
  summary: 'A'
};

const roundB = {
  rowNumber: 2,
  differences: [
    { seq: 1, location: '左侧弱回声尺寸', generatedValue: '25*20*21mm', finalValue: '32*25*21mm', summary: '尺寸不同' },
    { seq: 2, location: '结论段整句', generatedValue: '目前子宫及双卵巢未见明显异常占位。', finalValue: '（无）', summary: '正式结论少了这句' }
  ],
  rootCauses: [
    { seq: 1, location: '左侧弱回声尺寸', verdict: '口述错误', reason: '口述说错', checkChain: '①修正结果与生成一致' },
    { seq: 2, location: '结论段整句', verdict: '场景二缺陷', reason: '场景二多写', checkChain: '①修正结果无此句' }
  ],
  realIssues: [{ target: '场景二', problem: '多说了一句否定句', evidence: '', suggestion: '' }],
  summary: 'B'
};

test('多轮合并取并集，去重同一项', () => {
  const merged = mergeImportCase([roundA, roundB]);
  assert.equal(merged.differences.length, 3, '两条尺寸应合成一条，加上数量词与结论整句共三条');
  const locations = merged.differences.map(item => item.location);
  assert.ok(locations.includes('左侧弱回声数量词'));
  assert.ok(locations.includes('左侧弱回声尺寸'));
  assert.ok(locations.includes('结论段整句'));
});

test('多轮合并后 rootCauses 与 differences 条数一致、seq 对齐', () => {
  const merged = mergeImportCase([roundA, roundB]);
  assert.equal(merged.rootCauses.length, merged.differences.length);
  merged.rootCauses.forEach((cause, i) => {
    assert.equal(Number(cause.seq), Number(merged.differences[i].seq));
    assert.equal(cause.location, merged.differences[i].location);
  });
});

test('多轮合并 realIssues 由合并后根因重建，不重复', () => {
  const merged = mergeImportCase([roundA, roundB]);
  assert.equal(merged.realIssues.length, 2);
  const targets = merged.realIssues.map(item => item.target).sort();
  assert.deepEqual(targets, ['场景一', '场景二']);
});

test('只有部分轮次判出的差别点标记为不稳定', () => {
  const merged = mergeImportCase([roundA, roundB]);
  // 数量词只在 A 出现、结论整句只在 B 出现 → 都是 1/2 轮
  assert.ok(merged.mergeInfo.unstable.includes('左侧弱回声数量词'));
  assert.ok(merged.mergeInfo.unstable.includes('结论段整句'));
  // 尺寸两轮都有 → 稳定
  assert.ok(!merged.mergeInfo.unstable.includes('左侧弱回声尺寸'));
});

test('单轮也走重建：返回合并结构而不是原样透传', () => {
  // 曾经单轮直接 return list[0]，会绕过 realIssues 重建，
  // 「口述错误 / 正式报告改动」这类不该算问题点的条目就被原样带进清单。
  const merged = mergeImportCase([roundA]);
  assert.notEqual(merged, roundA, '不应原样返回同一个对象');
  assert.ok(merged.mergeInfo, '单轮也应有 mergeInfo');
  assert.equal(merged.mergeInfo.rounds, 1);
  assert.equal(merged.differences.length, roundA.differences.length, '单轮差别点数不变');
  assert.ok(
    merged.realIssues.every(item => item.target === '场景一' || item.target === '场景二'),
    '问题点只允许落在场景一/场景二'
  );
});

test('多轮 verdict 冲突时取更可定责的一项', () => {
  const conflict = {
    ...roundB,
    differences: [{ seq: 1, location: '左侧弱回声尺寸', generatedValue: '25*20*21mm', finalValue: '32*25*21mm', summary: '' }],
    rootCauses: [{ seq: 1, location: '左侧弱回声尺寸', verdict: '无法判断', reason: '', checkChain: '' }],
    realIssues: []
  };
  const merged = mergeImportCase([{ ...roundA, differences: [roundA.differences[1]], rootCauses: [roundA.rootCauses[1]], realIssues: [], summary: 'A' }, conflict]);
  const cause = merged.rootCauses[0];
  assert.equal(cause.verdict, '口述错误', '口述错误优先于无法判断');
  assert.ok(cause.veto.includes('无法判断'), '应记录被否决的结论');
});

test('左右部位词冲突的片段不配对', async () => {
  const { diffReportText } = await import('../src/lab/reportDiff.js');
  const result = diffReportText(
    '左卵巢：大小 28*20*18mm。右卵巢：大小 30*21*19mm。',
    '左卵巢：大小 31*22*20mm。右卵巢：大小 30*21*19mm。'
  );
  // 只应标出左卵巢这一处变化，右卵巢必须判为一致
  assert.equal(result.stats.change, 1);
  assert.equal(result.stats.add, 0);
  assert.equal(result.stats.del, 0);
});

test('「结论段第2条」与「结论第2条」是同一处，不许重复计数', () => {
  // 实测踩到：同一处差别点两轮分别叫「结论段第2条」「结论第2条」，
  // 归一时 "段" 没被剔除 → 配不上 → 出两条，还连带把问题点也复制成两条。
  const round1 = {
    rowNumber: 6,
    differences: [
      { seq: 1, location: '子宫位置', generatedValue: '前位', finalValue: '后位', summary: '位置不同' },
      { seq: 2, location: '结论段第2条', generatedValue: '目前子宫及双卵巢未见明显异常占位。', finalValue: '（无）', summary: '多一句' }
    ],
    rootCauses: [
      { seq: 1, location: '子宫位置', verdict: '场景二缺陷', checkChain: 'c1' },
      { seq: 2, location: '结论段第2条', verdict: '场景二缺陷', checkChain: 'c2' }
    ],
    realIssues: [{ target: '场景二', problem: '场景二在子宫位置多出了「前位」', evidence: '', suggestion: '' }],
    summary: ''
  };
  const round2 = {
    ...round1,
    differences: [
      { seq: 1, location: '子宫位置', generatedValue: '前位', finalValue: '后位', summary: '位置不同' },
      { seq: 2, location: '结论第2条', generatedValue: '目前子宫及双卵巢未见明显异常占位。', finalValue: '（无）', summary: '多一句' }
    ],
    rootCauses: [
      { seq: 1, location: '子宫位置', verdict: '场景二缺陷', checkChain: 'c1' },
      { seq: 2, location: '结论第2条', verdict: '场景二缺陷', checkChain: 'c2' }
    ],
    realIssues: [{ target: '场景二', problem: '结论段多出「未见明显异常占位」', evidence: '', suggestion: '' }]
  };
  const merged = mergeImportCase([round1, round2]);
  assert.equal(merged.differences.length, 2, '两处差别点合并后仍是 2 条');
  assert.equal(merged.realIssues.length, 2, '问题点不许被复制成 3 条');
});

test('两轮措辞不同但指同一处差别点时合并成一条', () => {
  // 实测踩到的真实情况：案例 5 的整句缺失，两轮命名不同 → 曾出现两条重复
  const round1 = {
    rowNumber: 6,
    differences: [{ seq: 1, location: '结论段：生成报告多出整句', generatedValue: '目前子宫及双卵巢未见明显异常占位。', finalValue: '（无）', summary: '多一句' }],
    rootCauses: [{ seq: 1, location: '结论段：生成报告多出整句', verdict: '口述缺失', reason: '口述没这句', checkChain: '①' }],
    realIssues: [],
    summary: ''
  };
  const round2 = {
    rowNumber: 6,
    differences: [{ seq: 1, location: '结论段：目前子宫及双卵巢未见明显异常占位', generatedValue: '目前子宫及双卵巢未见明显异常占位。', finalValue: '（无）', summary: '正式无此句' }],
    rootCauses: [{ seq: 1, location: '结论段：目前子宫及双卵巢未见明显异常占位', verdict: '场景二缺陷', reason: '场景二多写', checkChain: '①' }],
    realIssues: [{ target: '场景二', problem: '多写否定句', evidence: '', suggestion: '' }],
    summary: ''
  };
  const merged = mergeImportCase([round1, round2]);
  assert.equal(merged.differences.length, 1, '同属结论段且取值一致，必须合并成一条');
  assert.equal(merged.rootCauses.length, 1);
  // 项名保留更长的那条（信息更全）
  assert.ok(merged.differences[0].location.includes('目前子宫及双卵巢'));
});

test('同段落但取值不同时不当成同一处', () => {
  const round1 = {
    rowNumber: 6,
    differences: [{ seq: 1, location: '结论段：诊断A', generatedValue: '子宫肌瘤。', finalValue: '（无）', summary: '' }],
    rootCauses: [{ seq: 1, location: '结论段：诊断A', verdict: '场景二缺陷', reason: '', checkChain: '' }],
    realIssues: [], summary: ''
  };
  const round2 = {
    rowNumber: 6,
    differences: [{ seq: 1, location: '结论段：诊断B', generatedValue: '左卵巢囊肿。', finalValue: '（无）', summary: '' }],
    rootCauses: [{ seq: 1, location: '结论段：诊断B', verdict: '场景二缺陷', reason: '', checkChain: '' }],
    realIssues: [], summary: ''
  };
  const merged = mergeImportCase([round1, round2]);
  assert.equal(merged.differences.length, 2, '两条不同的结论不能合并');
});

test('一方项名是另一方取值的子串时也合并（如「子宫位置」vs「前位」）', () => {
  const round1 = {
    rowNumber: 6,
    differences: [{ seq: 1, location: '子宫位置', generatedValue: '子宫位置：前位', finalValue: '子宫位置：后位', summary: '' }],
    rootCauses: [{ seq: 1, location: '子宫位置', verdict: '场景一缺陷', reason: '', checkChain: '' }],
    realIssues: [], summary: ''
  };
  const round2 = {
    rowNumber: 6,
    differences: [{ seq: 1, location: '子宫位置：生成报告写前位', generatedValue: '前位', finalValue: '后位', summary: '' }],
    rootCauses: [{ seq: 1, location: '子宫位置：生成报告写前位', verdict: '场景一缺陷', reason: '', checkChain: '' }],
    realIssues: [], summary: ''
  };
  const merged = mergeImportCase([round1, round2]);
  assert.equal(merged.differences.length, 1, '同一处子宫位置的两种写法必须合并');
});

test('一侧写「（无）」另一侧留空视为同一处，合并后保留「（无）」', () => {
  const a = {
    rowNumber: 1,
    differences: [{ seq: 1, location: '结论段：整句', generatedValue: '某句。', finalValue: '（无）', summary: '' }],
    rootCauses: [{ seq: 1, verdict: '场景二缺陷', reason: '', checkChain: '' }],
    realIssues: [], summary: ''
  };
  const b = {
    rowNumber: 1,
    differences: [{ seq: 1, location: '结论段：整句', generatedValue: '某句。', finalValue: '', summary: '正式无此句' }],
    rootCauses: [{ seq: 1, verdict: '场景二缺陷', reason: '', checkChain: '' }],
    realIssues: [], summary: ''
  };
  const merged = mergeImportCase([a, b]);
  assert.equal(merged.differences.length, 1, '「（无）」与空是同一件事，不能拆成两条');
  assert.equal(merged.differences[0].finalValue, '（无）', '应保留带「（无）」的写法，它更明确');
  assert.equal(merged.differences[0].rounds, 2);
});

test('两条完全不同的差异（取值也不同）不会被合并', () => {
  const a = {
    rowNumber: 1,
    differences: [{ seq: 1, location: '内膜厚度', generatedValue: '5mm', finalValue: '8mm', summary: '' }],
    rootCauses: [{ seq: 1, verdict: '口述错误', reason: '', checkChain: '' }],
    realIssues: [], summary: ''
  };
  const b = {
    rowNumber: 1,
    differences: [{ seq: 1, location: '宫颈长度', generatedValue: '28mm', finalValue: '32mm', summary: '' }],
    rootCauses: [{ seq: 1, verdict: '口述错误', reason: '', checkChain: '' }],
    realIssues: [], summary: ''
  };
  const merged = mergeImportCase([a, b]);
  assert.equal(merged.differences.length, 2);
});

test('同一轮内模型把同一处拆成两条时，轮次只计一次（不出现 4/2 轮）', () => {
  // 模型在第 1 轮里把「宫腔内等回声」拆成两条表述略有不同的差别点
  const roundA = {
    rowNumber: 1,
    differences: [
      { seq: 1, location: '宫腔内病灶回声', generatedValue: '宫腔内等回声', finalValue: '宫腔内中等回声', summary: '' },
      { seq: 2, location: '宫腔内病灶回声', generatedValue: '等回声', finalValue: '中等回声', summary: '' }
    ],
    rootCauses: [
      { seq: 1, verdict: '场景一缺陷', reason: '', checkChain: 'c1' },
      { seq: 2, verdict: '场景一缺陷', reason: '', checkChain: 'c2' }
    ],
    realIssues: [], summary: ''
  };
  const roundB = {
    rowNumber: 1,
    differences: [
      { seq: 1, location: '宫腔内病灶回声', generatedValue: '等回声', finalValue: '中等回声', summary: '' }
    ],
    rootCauses: [{ seq: 1, verdict: '场景一缺陷', reason: '', checkChain: 'c3' }],
    realIssues: [], summary: ''
  };
  const merged = mergeImportCase([roundA, roundB]);
  assert.equal(merged.differences.length, 1, '三条应合并成一条');
  assert.equal(merged.differences[0].rounds, 2, '只应记为 2 轮判出，不能是 3');
  assert.equal(merged.mergeInfo.rounds, 2);
  assert.ok(merged.differences[0].rounds <= merged.mergeInfo.rounds, '判出轮次不得超过总轮次');
  assert.deepEqual(merged.mergeInfo.unstable, [], '两轮都判出，不应标为不稳定');
});

test('rawDiffs 统计的是各轮报出的条数之和', () => {
  const roundA = {
    rowNumber: 1,
    differences: [
      { seq: 1, location: '甲', generatedValue: 'a', finalValue: 'b', summary: '' },
      { seq: 2, location: '乙', generatedValue: 'c', finalValue: 'd', summary: '' }
    ],
    rootCauses: [], realIssues: [], summary: ''
  };
  const roundB = {
    rowNumber: 1,
    differences: [{ seq: 1, location: '甲', generatedValue: 'a', finalValue: 'b', summary: '' }],
    rootCauses: [], realIssues: [], summary: ''
  };
  const merged = mergeImportCase([roundA, roundB]);
  assert.equal(merged.mergeInfo.rawDiffs, 3, '2 + 1 = 3');
  assert.equal(merged.mergeInfo.mergedDiffs, 2);
});

test('verdict 支持「疑似语音识别错误」与「正式报告改动」两种新归属', () => {
  const item = normalizeImportCase({
    rowNumber: 1,
    differences: [{ seq: 1, location: '积液相' }, { seq: 2, location: '卵巢回声' }],
    rootCauses: [
      { seq: 1, location: '积液相', checkChain: 'chain', verdict: '正式报告改动' },
      { seq: 2, location: '卵巢回声', checkChain: 'chain', verdict: '疑似语音识别错误' }
    ]
  });
  assert.equal(item.rootCauses[0].verdict, '正式报告改动');
  assert.equal(item.rootCauses[1].verdict, '疑似语音识别错误');
});

test('四环节状态归一化：近义说法收敛到固定枚举', () => {
  const item = normalizeImportCase({
    rowNumber: 1,
    differences: [{ seq: 1, location: '左侧卵巢数量词' }],
    rootCauses: [{
      seq: 1,
      location: '左侧卵巢数量词',
      checkChain: 'chain',
      verdict: '场景一缺陷',
      transcribeState: '一致',
      scene1State: '被吞了',
      scene2State: '正确',
      finalReportState: '不适用'
    }]
  });
  const cause = item.rootCauses[0];
  assert.equal(cause.transcribeState, '正确', '「一致」应收敛成「正确」');
  assert.equal(cause.scene1State, '丢失', '「被吞了」应收敛成「丢失」');
  assert.equal(cause.scene2State, '正确');
  assert.equal(cause.finalReportState, '不适用');
});

test('四环节状态缺省时给安全默认值，不抛错', () => {
  const item = normalizeImportCase({
    rowNumber: 1,
    differences: [{ seq: 1, location: 'x' }],
    rootCauses: [{ seq: 1, location: 'x', checkChain: 'chain', verdict: '场景一缺陷' }]
  });
  const cause = item.rootCauses[0];
  assert.equal(cause.transcribeState, '无法判断');
  assert.equal(cause.scene1State, '无法判断');
  assert.equal(cause.scene2State, '无法判断');
  assert.equal(cause.finalReportState, '不适用');
});

test('⑤端状态「正式报告改动」不被归一化成「不适用」', () => {
  // 回归：CHAIN_STATES 里一度漏了这个值，归一化把它当非法值退回 fallback「不适用」，
  // 结果「医生最后手改」这条结论在前端 ⑤ 色块上显示成「没参与判定」。
  const item = normalizeImportCase({
    rowNumber: 1,
    differences: [{ seq: 1, location: '盆腔积液', generatedValue: '无积液', finalValue: '（无）' }],
    rootCauses: [{
      seq: 1, location: '盆腔积液', checkChain: '③④都有积液，只有正式报告删了',
      verdict: '正式报告改动', finalReportState: '正式报告改动', scene1State: '正确', scene2State: '正确'
    }]
  });
  assert.equal(item.rootCauses[0].finalReportState, '正式报告改动');
  // 医生的口语说法也要能收进来
  const loose = normalizeImportCase({
    rowNumber: 1,
    differences: [{ seq: 1, location: 'x' }],
    rootCauses: [{ seq: 1, location: 'x', checkChain: 'c', verdict: '正式报告改动', finalReportState: '医生最后手改' }]
  });
  assert.equal(loose.rootCauses[0].finalReportState, '正式报告改动');
});

test('多轮合并时环节状态取最有信息量的那一轮', () => {
  const roundA = {
    rowNumber: 1,
    differences: [{ seq: 1, location: '积液相', generatedValue: '无积液', finalValue: '（无）', summary: '' }],
    rootCauses: [{
      seq: 1, location: '积液相', checkChain: 'c1', verdict: '正式报告改动',
      transcribeState: '无法判断', scene1State: '无法判断', scene2State: '无法判断', finalReportState: '正式报告改动'
    }],
    realIssues: [], summary: ''
  };
  const roundB = {
    rowNumber: 1,
    differences: [{ seq: 1, location: '积液相', generatedValue: '无积液', finalValue: '（无）', summary: '' }],
    rootCauses: [{
      seq: 1, location: '积液相', checkChain: 'c2', verdict: '正式报告改动',
      transcribeState: '正确', scene1State: '正确', scene2State: '正确', finalReportState: '正式报告改动'
    }],
    realIssues: [], summary: ''
  };
  const merged = mergeImportCase([roundA, roundB]);
  const cause = merged.rootCauses[0];
  assert.equal(cause.verdict, '正式报告改动');
  assert.equal(cause.transcribeState, '正确', '应取到有信息量的那一轮');
  assert.equal(cause.scene1State, '正确');
  assert.equal(cause.finalReportState, '正式报告改动');
});

test('「正式报告改动」不进 realIssues（不是场景缺陷）', () => {
  const round = {
    rowNumber: 1,
    differences: [{ seq: 1, location: '积液', generatedValue: '无积液', finalValue: '（无）', summary: '' }],
    rootCauses: [{ seq: 1, location: '积液', checkChain: 'c', verdict: '正式报告改动' }],
    realIssues: [{ target: '口述', problem: '医生删了积液', evidence: '', suggestion: '' }],
    summary: ''
  };
  const merged = mergeImportCase([round]);
  assert.equal(merged.realIssues.length, 0);
});

// ============ 假差别点清洗（11-02：生成值与正式值本来就相同的条目一律丢掉）============

test('生成值与正式值相同时整条差别点被丢弃', () => {
  const input = {
    rowNumber: 4,
    differences: [
      { seq: 1, location: '子宫回声', generatedValue: '欠均匀', finalValue: '欠均匀', summary: '' },
      { seq: 2, location: '宫内IUD', generatedValue: '无', finalValue: '无', summary: '' }
    ],
    rootCauses: [
      { seq: 1, location: '子宫回声', checkChain: 'c1', verdict: '场景二缺陷' },
      { seq: 2, location: '宫内IUD', checkChain: 'c2', verdict: '场景二缺陷' }
    ],
    realIssues: [
      { target: '场景二', problem: '凭空补出欠均匀', evidence: '', suggestion: '' },
      { target: '场景二', problem: '凭空补出无', evidence: '', suggestion: '' }
    ],
    summary: '两个场景都有问题'
  };
  const { case: cleaned, dropped } = dropNonDifferences(input);
  assert.equal(dropped, 2);
  assert.equal(cleaned.differences.length, 0);
  assert.equal(cleaned.rootCauses.length, 0);
  assert.equal(cleaned.realIssues.length, 0);
  assert.equal(cleaned.consistent, true, '差异为 0 时 consistent 必须为 true');
  assert.equal(cleaned.summary, '两份报告一致');
});

test('只有格式不同的两个值也算相同（空格/句号/全半角/连接符）', () => {
  const input = {
    rowNumber: 8,
    differences: [
      { seq: 1, location: '右卵巢内囊性结构', generatedValue: '右卵巢内囊性结构。（O-RADS：2类）。', finalValue: '右卵巢内囊性结构（O-RADS：2类）。', summary: '' },
      { seq: 2, location: '子宫肌层结节', generatedValue: '较大，直径13mm', finalValue: '较大直径13mm', summary: '' },
      { seq: 3, location: '右卵巢尺寸', generatedValue: '49×33×37mm', finalValue: '49*33*37mm', summary: '' }
    ],
    rootCauses: [
      { seq: 1, location: 'a', checkChain: 'c1', verdict: '场景二缺陷' },
      { seq: 2, location: 'b', checkChain: 'c2', verdict: '场景二缺陷' },
      { seq: 3, location: 'c', checkChain: 'c3', verdict: '场景二缺陷' }
    ],
    realIssues: [],
    summary: ''
  };
  const { dropped } = dropNonDifferences(input);
  assert.equal(dropped, 3, '只差标点空格连接符的条目不算差别点');
});

test('一侧为空是真差别，不能被清洗掉', () => {
  const input = {
    rowNumber: 2,
    differences: [
      { seq: 1, location: '左侧弱回声数量词', generatedValue: '左侧弱回声：大小25*20*21mm', finalValue: '左侧几枚弱回声：较大32*25*21mm', summary: '' },
      { seq: 2, location: '结论第 1 条', generatedValue: '（无）', finalValue: '内膜欠均。', summary: '' }
    ],
    rootCauses: [
      { seq: 1, location: 'a', checkChain: 'c1', verdict: '场景一缺陷' },
      { seq: 2, location: 'b', checkChain: 'c2', verdict: '正式报告改动' }
    ],
    realIssues: [{ target: '场景一', problem: '丢了 几枚', evidence: '', suggestion: '' }],
    summary: ''
  };
  const { case: cleaned, dropped } = dropNonDifferences(input);
  assert.equal(dropped, 0);
  assert.equal(cleaned.differences.length, 2);
});

test('清洗后 seq 重排，rootCauses 与 realIssues 跟着对齐', () => {
  const input = {
    rowNumber: 20,
    differences: [
      { seq: 1, location: '子宫回声', generatedValue: '欠均匀', finalValue: '欠均匀', summary: '' },
      { seq: 2, location: '宫颈长度', generatedValue: '宫颈长度:mm', finalValue: '宫颈长度:26mm', summary: '' }
    ],
    rootCauses: [
      { seq: 1, location: '子宫回声', checkChain: 'c1', verdict: '场景二缺陷' },
      { seq: 2, location: '宫颈长度', checkChain: 'c2', verdict: '场景一缺陷' }
    ],
    realIssues: [
      { target: '场景二', problem: '凭空补出欠均匀', evidence: '', suggestion: '' },
      { target: '场景一', problem: '丢了宫颈长度 26', evidence: '', suggestion: '' }
    ],
    summary: ''
  };
  const { case: cleaned, dropped } = dropNonDifferences(input);
  assert.equal(dropped, 1);
  assert.equal(cleaned.differences.length, 1);
  assert.equal(cleaned.differences[0].seq, 1, '留下的差别点 seq 要重排为 1');
  assert.equal(cleaned.differences[0].location, '宫颈长度');
  assert.equal(cleaned.rootCauses[0].seq, 1);
  assert.equal(cleaned.rootCauses[0].verdict, '场景一缺陷');
  assert.equal(cleaned.realIssues.length, 1, '只保留仍有根因支撑的问题点');
  assert.equal(cleaned.realIssues[0].target, '场景一');
});

test('mergeImportCase 合并前先清洗掉假差别点', () => {
  const round = {
    rowNumber: 1,
    differences: [
      { seq: 1, location: '子宫形态', generatedValue: '规则', finalValue: '规则', summary: '' },
      { seq: 2, location: '宫颈长度', generatedValue: '宫颈长度:mm', finalValue: '宫颈长度:26mm', summary: '' }
    ],
    rootCauses: [
      { seq: 1, location: '子宫形态', checkChain: 'c1', verdict: '场景二缺陷' },
      { seq: 2, location: '宫颈长度', checkChain: 'c2', verdict: '场景一缺陷' }
    ],
    realIssues: [
      { target: '场景二', problem: '凭空补出规则', evidence: '', suggestion: '' },
      { target: '场景一', problem: '丢了宫颈长度 26', evidence: '', suggestion: '' }
    ],
    summary: ''
  };
  const merged = mergeImportCase([round]);
  assert.equal(merged.differences.length, 1, '两值相同的条目不该进入合并结果');
  assert.equal(merged.differences[0].location, '宫颈长度');
  assert.equal(merged.realIssues.length, 1);
  assert.equal(merged.realIssues[0].target, '场景一');
});

test('并列病灶省略「子宫」前缀算同一个值', () => {
  const input = {
    rowNumber: 24,
    differences: [
      { seq: 1, location: '后壁肌层病灶前缀', generatedValue: '子宫后壁肌层中低回声区：20*14*20mm', finalValue: '后壁肌层中低回声区：20*14*20mm', summary: '' },
      { seq: 2, location: '子宫肌瘤诊断', generatedValue: '子宫小肌瘤', finalValue: '小肌瘤', summary: '' }
    ],
    rootCauses: [
      { seq: 1, location: 'a', checkChain: 'c1', verdict: '场景一缺陷' },
      { seq: 2, location: 'b', checkChain: 'c2', verdict: '场景一缺陷' }
    ],
    realIssues: [],
    summary: ''
  };
  const { case: cleaned, dropped } = dropNonDifferences(input);
  assert.equal(dropped, 1, '只该放宽「子宫+壁/肌层」这一种省略');
  assert.equal(cleaned.differences.length, 1);
  assert.equal(cleaned.differences[0].location, '子宫肌瘤诊断', '子宫肌瘤 ↔ 小肌瘤 是真差异，不能被吞');
});

test('对比分析默认模型优先选网关 deepseek-v4-1-flash-261017', () => {
  const models = [
    { id: 'qwen', name: '千问', baseUrl: 'https://wincode.winning.com.cn/ai/v1', model: 'qwen3.7-plus' },
    { id: 'outside', name: '院外 DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash' },
    { id: 'gw', name: '网关 DS', baseUrl: 'https://wincode.winning.com.cn/ai/v1', model: 'deepseek-v4-1-flash-261017' }
  ];
  assert.equal(pickImportModel(models, '').id, 'gw', '不指定时必须优先网关 DS，而不是院外 DeepSeek');
});

test('显式指定时仍以用户选择为准', () => {
  const models = [
    { id: 'qwen', name: '千问', baseUrl: 'https://wincode.winning.com.cn/ai/v1', model: 'qwen3.7-plus' },
    { id: 'gw', name: '网关 DS', baseUrl: 'https://wincode.winning.com.cn/ai/v1', model: 'deepseek-v4-1-flash-261017' }
  ];
  assert.equal(pickImportModel(models, 'qwen').id, 'qwen');
});

test('网关模型停用时回退到院外 DeepSeek，不选 copilot', () => {
  const models = [
    { id: 'copilot', name: '院内 Copilot', baseUrl: 'http://127.0.0.1:16254', adapter: 'copilot' },
    { id: 'gw', name: '网关 DS', baseUrl: 'https://wincode.winning.com.cn/ai/v1', model: 'deepseek-v4-1-flash-261017', enabled: false },
    { id: 'outside', name: '院外 DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash' }
  ];
  assert.equal(pickImportModel(models, '').id, 'outside');
});

test('一个可用模型都没有时明确报错', () => {
  assert.throws(() => pickImportModel([], ''), /评测模型/);
});
