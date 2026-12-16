import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { metaValidateSchema, validateSchema } from '../src/validation/jsonSchema.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('metaValidateSchema 校验实际 v2/schema_v2.json 通过并检出坏 Schema', async () => {
  const schema = JSON.parse(await readFile(path.join(REPO_ROOT, 'v2/schema_v2.json'), 'utf8'));
  const res = metaValidateSchema(schema);
  assert.equal(res.valid, true);
  assert.deepEqual(res.errors, []);

  const badRef = metaValidateSchema({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    properties: { a: { $ref: '#/$defs/missing' } }
  });
  assert.equal(badRef.valid, false);
  assert.ok(badRef.errors.some(e => e.includes('missing')));
});

test('validateSchema 校验 $ref/$defs、联合类型、additionalProperties、const、enum、minItems/maxItems', async () => {
  const schema = JSON.parse(await readFile(path.join(REPO_ROOT, 'v2/schema_v2.json'), 'utf8'));
  const validPayload = {
    schema_version: '2.0.0',
    exam_route: null,
    uterus: { is_double_uterus: false, position: '前位', size_mm: { length: 50, width: 45, ap: 40 }, morphology: null, echogenicity: null, echogenicity_note: null, myometrial_blood_flow: null, status_note: null, double_uterus: null },
    endometrium: { mode: 'thickness', thickness_mm: 8, single_layer_mm: null, cavity_separation_mm: null, two_groups_mm: null, echogenicity: '内膜回声欠均', notes: [] },
    iud: { status: null, position_note: null },
    cervix: { length_mm: 30, notes: [], cancer_staging: null },
    cesarean_scar: null,
    uterine_lesions: [],
    adnexa: {
      right: {
        ovary: { status: 'measured', size_mm: [28, 22, 18], status_note: null, follicles: [], stromal_artery: null, inner_lesions: [], notes: [] },
        adnexal_lesions: []
      },
      left: { ovary: null, adnexal_lesions: [] }
    },
    other_pelvic_findings: [],
    pelvic_fluid: { status: null, posterior_mm: null, anterior_mm: null },
    arterial_doppler: [],
    conclusions: [{ text: '内膜欠均', orads: null }]
  };

  assert.equal(validateSchema(schema, validPayload).valid, true);

  const badVersion = structuredClone(validPayload);
  badVersion.schema_version = '1.0.0';
  const rVer = validateSchema(schema, badVersion);
  assert.equal(rVer.valid, false);
  assert.ok(rVer.errors.some(e => e.path === '$.schema_version' && e.keyword === 'const'));

  const extraProp = structuredClone(validPayload);
  extraProp.unexpected_field = 123;
  const rExtra = validateSchema(schema, extraProp);
  assert.equal(rExtra.valid, false);
  assert.ok(rExtra.errors.some(e => e.keyword === 'additionalProperties'));

  const badSize = structuredClone(validPayload);
  badSize.adnexa.right.ovary.size_mm = [28];
  const rSize = validateSchema(schema, badSize);
  assert.equal(rSize.valid, false);
  assert.ok(rSize.errors.some(e => e.keyword === 'minItems'));

  const badEnum = structuredClone(validPayload);
  badEnum.uterus.position = '斜位';
  const rEnum = validateSchema(schema, badEnum);
  assert.equal(rEnum.valid, false);
  assert.ok(rEnum.errors.some(e => e.keyword === 'enum'));
});
