import { stripDuplicatedConclusionInFindings, stripEmptyGyneSlot } from '../lab/reportText.js';
import v2Structured from './v2Structured.js';

function buildSchemaRepairPrompt(s1Prompt, previousOutput, parseError, schemaErrors) {
  const errSummary = (schemaErrors || [])
    .slice(0, 12)
    .map(e => `- ${e.path || '$'}: ${e.message}`)
    .join('\n');
  return [
    s1Prompt,
    '',
    '---',
    '【Schema 自修复指令】你上一次的输出未通过 JSON 解析或 schema_v2.json 校验，请仅输出修复后的合法 JSON（不要 Markdown 代码围栏或解释），不要编造未口述数值。',
    parseError ? `解析错误：${parseError}` : '',
    errSummary ? `Schema 校验错误：\n${errSummary}` : '',
    `你上一次的输出：\n${String(previousOutput || '').slice(0, 4000)}`
  ].filter(Boolean).join('\n');
}

export default {
  id: 'v2-strict-retry',
  name: 'v2 严格自修复 + 后置防呆 Harness',
  description: '在 v2-structured 基础上增加：① Stage 1 JSON/Schema 不合法时自动触发最多 1 次带具体错误路径的自修复重试；② Stage 2 可选执行可审计的机械空槽与重复标题清理（记录完整 diff）。',
  capabilities: ['schema-validation', 'schema-self-repair-retry', 'dtt-template-routing', 'auditable-post-guards', 'clinical-audit'],

  async afterClean(ctx) {
    const {
      s1Prompt,
      s1Call,
      stage1Parsed,
      schema,
      expectedMode,
      validateSchema,
      parseStage1Output,
      callClean,
      harnessOptions,
      harnessTrace
    } = ctx;

    let currentCall = s1Call;
    let currentParsed = stage1Parsed;
    let currentValidation = (schema && currentParsed.mode === 'structured_json' && currentParsed.structuredData)
      ? validateSchema(schema, currentParsed.structuredData)
      : null;

    const maxRetries = Number(harnessOptions?.maxSchemaRetries ?? 1);
    const needsRepair = currentCall.ok
      && (!currentParsed.parseOk || (currentValidation && !currentValidation.valid));

    if (needsRepair && maxRetries > 0 && typeof callClean === 'function') {
      harnessTrace.retryCount += 1;
      const repairPrompt = buildSchemaRepairPrompt(
        s1Prompt,
        currentCall.outputText,
        currentParsed.parseError,
        currentValidation?.errors || []
      );
      const retryCall = await callClean(repairPrompt);
      if (retryCall.ok && retryCall.outputText) {
        const retryParsed = parseStage1Output(retryCall.outputText, expectedMode);
        const retryValidation = (schema && retryParsed.mode === 'structured_json' && retryParsed.structuredData)
          ? validateSchema(schema, retryParsed.structuredData)
          : null;

        const prevScore = (currentParsed.parseOk ? 10 : 0) - (currentValidation?.errors?.length || 0);
        const nextScore = (retryParsed.parseOk ? 10 : 0) - (retryValidation?.errors?.length || 0);
        if (nextScore > prevScore || (retryParsed.parseOk && retryValidation?.valid)) {
          harnessTrace.retryImproved = true;
          harnessTrace.notes.push('Stage 1 自修复重试改善并采纳了新输出');
          currentCall = {
            ...retryCall,
            durationMs: (currentCall.durationMs || 0) + (retryCall.durationMs || 0)
          };
          currentParsed = retryParsed;
          currentValidation = retryValidation;
        } else {
          harnessTrace.notes.push('Stage 1 自修复重试未改善，保留原输出');
        }
      } else {
        harnessTrace.notes.push(`Stage 1 自修复调用失败: ${retryCall.error || '未知'}`);
      }
    }

    return {
      s1Call: currentCall,
      stage1Parsed: currentParsed,
      schemaValidation: currentValidation
    };
  },

  selectTemplate: v2Structured.selectTemplate,

  async afterGenerate({ findings, conclusion, harnessOptions, harnessTrace }) {
    if (harnessOptions?.enablePostGuards === false) return { findings, conclusion };
    let nextFindings = String(findings || '');
    const nextConclusion = String(conclusion || '');

    const afterDup = stripDuplicatedConclusionInFindings(nextFindings, nextConclusion);
    if (afterDup !== nextFindings) {
      harnessTrace.transforms.push({
        guard: 'stripDuplicatedConclusionInFindings',
        before: nextFindings,
        after: afterDup
      });
      nextFindings = afterDup;
    }

    const afterSlot = stripEmptyGyneSlot(nextFindings);
    if (afterSlot !== nextFindings) {
      harnessTrace.transforms.push({
        guard: 'stripEmptyGyneSlot',
        before: nextFindings,
        after: afterSlot
      });
      nextFindings = afterSlot;
    }

    return { findings: nextFindings, conclusion: nextConclusion };
  },

  evaluateCase: v2Structured.evaluateCase
};
