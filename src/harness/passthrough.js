import { auditCase } from '../validation/clinicalAssertions.js';

export default {
  id: 'passthrough',
  name: '纯透传基线 (Passthrough)',
  description: '不对输入、模板或模型输出做任何代码级改写或重试，仅做只读解析与临床规则审计，适合纯粹评估提示词本身能力。',
  capabilities: ['readonly-audit'],

  async afterClean({ stage1Parsed, schema, validateSchema, harnessTrace }) {
    const schemaValidation = (schema && stage1Parsed.mode === 'structured_json' && stage1Parsed.structuredData)
      ? validateSchema(schema, stage1Parsed.structuredData)
      : null;
    harnessTrace.notes.push('passthrough: 不做修复与重跑');
    return { schemaValidation };
  },

  async evaluateCase({ record, stage1Parsed, schemaValidation, stage2Parsed }) {
    return auditCase({
      originalVoice: record.originalVoice,
      stage1Ok: record.scenario1Status === '成功',
      stage1Raw: record.scenario1Output,
      stage1Parsed,
      schemaValidation,
      stage2Ok: record.scenario2Status === '成功',
      stage2Parsed,
      findings: record.scenario2Findings,
      conclusion: record.scenario2Conclusion
    });
  }
};
