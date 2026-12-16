import { auditCase } from '../validation/clinicalAssertions.js';

/**
 * 根据 schema_v2.json 结构化字段自动匹配 13 份院内 DTT 模板中的对应模板。
 */
export function chooseTemplateFromStructured(sd, templateMap, defaultTemplate) {
  if (!sd || !templateMap || typeof templateMap !== 'object') return null;

  const pickByKeyword = (keywords) => {
    const entries = Object.values(templateMap);
    for (const kw of keywords) {
      const hit = entries.find(t => String(t?.name || '').includes(kw));
      if (hit) return hit;
    }
    return null;
  };

  if (sd.uterus?.is_double_uterus) {
    return pickByKeyword(['双子宫']) || defaultTemplate;
  }
  if (sd.cervix?.cancer_staging) {
    return pickByKeyword(['宫颈癌']) || defaultTemplate;
  }
  if (sd.cesarean_scar && sd.cesarean_scar.status === 'diverticulum') {
    return pickByKeyword(['憩室']) || defaultTemplate;
  }
  if (Array.isArray(sd.arterial_doppler) && sd.arterial_doppler.length > 0) {
    return pickByKeyword(['多普勒血流检测', '多普勒']) || defaultTemplate;
  }
  const lesions = Array.isArray(sd.uterine_lesions) ? sd.uterine_lesions : [];
  if (lesions.some(l => l.category === 'cavity')) {
    return pickByKeyword(['宫腔占位']) || defaultTemplate;
  }
  if (lesions.some(l => l.category === 'myometrium' || l.category === 'multiple_nodules')) {
    return pickByKeyword(['肌瘤', '子宫肌瘤']) || defaultTemplate;
  }
  const rightFoll = sd.adnexa?.right?.ovary?.follicles || [];
  const leftFoll = sd.adnexa?.left?.ovary?.follicles || [];
  const allFoll = [...rightFoll, ...leftFoll];
  if (allFoll.some(f => f.kind === 'antral_follicle')) {
    return pickByKeyword(['窦卵泡']) || defaultTemplate;
  }
  if (allFoll.length > 0) {
    return pickByKeyword(['卵泡']) || defaultTemplate;
  }
  const adnexalLesions = [
    ...(sd.adnexa?.right?.adnexal_lesions || []),
    ...(sd.adnexa?.left?.adnexal_lesions || [])
  ];
  if (adnexalLesions.some(l => /条索|积水|输卵管/.test(String(l.echo || l.location_prefix || '')))) {
    return pickByKeyword(['输卵管积水']) || defaultTemplate;
  }
  if (adnexalLesions.length > 0) {
    return pickByKeyword(['囊肿']) || defaultTemplate;
  }
  return pickByKeyword(['常规不含卵泡', '常规（不含卵泡）', '常规']) || defaultTemplate;
}

export default {
  id: 'v2-structured',
  name: 'v2 结构化校验 Harness',
  description: '面向 schema_v2.json 的标准 Harness：校验 Stage 1 结构化输出、可选按结构化信号路由 DTT 模板，并执行临床零空槽/数值守恒/结论忠实度审计（不改写模型输出）。',
  capabilities: ['schema-validation', 'dtt-template-routing', 'clinical-audit'],

  async afterClean({ stage1Parsed, schema, validateSchema, harnessTrace }) {
    const schemaValidation = (schema && stage1Parsed.mode === 'structured_json' && stage1Parsed.structuredData)
      ? validateSchema(schema, stage1Parsed.structuredData)
      : null;
    if (schemaValidation) {
      harnessTrace.notes.push(schemaValidation.valid
        ? 'Stage 1 通过 schema_v2.json 校验'
        : `Stage 1 Schema 校验未通过 (${schemaValidation.errors.length} 项)`);
    }
    return { schemaValidation };
  },

  async selectTemplate({ stage1Parsed, defaultTemplate, templateMap, templateAutoSelect, harnessTrace }) {
    if (!templateAutoSelect || !templateMap || !stage1Parsed?.structuredData) return defaultTemplate;
    const picked = chooseTemplateFromStructured(stage1Parsed.structuredData, templateMap, defaultTemplate);
    if (picked && picked.id !== defaultTemplate?.id) {
      harnessTrace.templateAutoSelected = true;
      harnessTrace.notes.push(`自动匹配模板: ${picked.name}`);
    }
    return picked || defaultTemplate;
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
