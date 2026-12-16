const VALID_SCHEMA_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    return a.every((item, idx) => deepEqual(item, b[idx]));
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(k => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
}

function getJsonType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number') return Number.isFinite(value) ? 'number' : 'invalid-number';
  if (typeof value === 'object') return 'object';
  return typeof value;
}

function matchesType(value, expectedType) {
  if (expectedType === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (expectedType === 'number') return typeof value === 'number' && Number.isFinite(value);
  return getJsonType(value) === expectedType;
}

export function resolveLocalRef(rootSchema, ref) {
  if (ref === '#') return rootSchema;
  if (!String(ref).startsWith('#/')) return null;
  const parts = ref.slice(2).split('/').map(s => s.replace(/~1/g, '/').replace(/~0/g, '~'));
  let cur = rootSchema;
  for (const part of parts) {
    if (!isPlainObject(cur) || !Object.hasOwn(cur, part)) return null;
    cur = cur[part];
  }
  return cur;
}

/**
 * 静态元校验 JSON Schema Draft 2020-12 合法性与局部 $ref 可解析性。
 */
export function metaValidateSchema(schema) {
  const errors = [];
  if (!isPlainObject(schema)) {
    return { valid: false, errors: ['Schema 根节点必须是 JSON 对象'] };
  }
  if (schema.$schema !== undefined && !String(schema.$schema).includes('json-schema.org')) {
    errors.push(`$schema 非标准 URI: ${schema.$schema}`);
  }
  if (schema.$schema !== undefined && !String(schema.$schema).includes('2020-12')) {
    errors.push(`$schema 声明不是 Draft 2020-12: ${schema.$schema}`);
  }

  const visit = (node, loc) => {
    if (typeof node === 'boolean') return;
    if (!isPlainObject(node)) {
      errors.push(`${loc}: 子 Schema 必须是对象或布尔值`);
      return;
    }
    if (node.$ref !== undefined) {
      if (typeof node.$ref !== 'string' || !resolveLocalRef(schema, node.$ref)) {
        errors.push(`${loc}.$ref 无法解析引用: ${node.$ref}`);
      }
    }
    if (node.type !== undefined) {
      const types = Array.isArray(node.type) ? node.type : [node.type];
      if (!types.length) errors.push(`${loc}.type 不能为空数组`);
      for (const t of types) {
        if (!VALID_SCHEMA_TYPES.has(t)) errors.push(`${loc}.type 包含不支持的类型: ${t}`);
      }
    }
    if (node.enum !== undefined && (!Array.isArray(node.enum) || node.enum.length === 0)) {
      errors.push(`${loc}.enum 必须是非空数组`);
    }
    if (node.required !== undefined && (!Array.isArray(node.required) || node.required.some(k => typeof k !== 'string'))) {
      errors.push(`${loc}.required 必须是字符串数组`);
    }
    if (node.pattern !== undefined) {
      try {
        new RegExp(node.pattern);
      } catch (err) {
        errors.push(`${loc}.pattern 正则无效: ${err.message}`);
      }
    }
    for (const numKey of ['minItems', 'maxItems', 'minLength', 'maxLength', 'minimum', 'maximum']) {
      if (node[numKey] !== undefined && (typeof node[numKey] !== 'number' || !Number.isFinite(node[numKey]))) {
        errors.push(`${loc}.${numKey} 必须是有限数字`);
      }
    }
    if (node.properties !== undefined) {
      if (!isPlainObject(node.properties)) {
        errors.push(`${loc}.properties 必须是对象`);
      } else {
        for (const [k, sub] of Object.entries(node.properties)) {
          visit(sub, `${loc}.properties.${k}`);
        }
      }
    }
    if (node.$defs !== undefined) {
      if (!isPlainObject(node.$defs)) {
        errors.push(`${loc}.$defs 必须是对象`);
      } else {
        for (const [k, sub] of Object.entries(node.$defs)) {
          visit(sub, `${loc}.$defs.${k}`);
        }
      }
    }
    if (node.additionalProperties !== undefined && typeof node.additionalProperties !== 'boolean') {
      visit(node.additionalProperties, `${loc}.additionalProperties`);
    }
    if (node.items !== undefined) {
      visit(node.items, `${loc}.items`);
    }
    for (const comb of ['allOf', 'anyOf', 'oneOf']) {
      if (node[comb] !== undefined) {
        if (!Array.isArray(node[comb])) errors.push(`${loc}.${comb} 必须是数组`);
        else node[comb].forEach((sub, idx) => visit(sub, `${loc}.${comb}[${idx}]`));
      }
    }
  };

  visit(schema, '$');
  return { valid: errors.length === 0, errors };
}

/**
 * 零依赖 JSON Schema Draft 2020-12 数据校验器。
 */
export function validateSchema(rootSchema, data) {
  const errors = [];

  const check = (schemaNode, value, dataPath, refStack) => {
    if (schemaNode === true) return;
    if (schemaNode === false) {
      errors.push({ path: dataPath, keyword: 'false', message: '不允许任何值' });
      return;
    }
    if (!isPlainObject(schemaNode)) return;

    if (schemaNode.$ref !== undefined) {
      const ref = schemaNode.$ref;
      if (refStack.has(ref)) return;
      const target = resolveLocalRef(rootSchema, ref);
      if (!target) {
        errors.push({ path: dataPath, keyword: '$ref', message: `无法解析引用 ${ref}` });
        return;
      }
      const nextStack = new Set(refStack);
      nextStack.add(ref);
      check(target, value, dataPath, nextStack);
      // Draft 2020-12 allows sibling keywords alongside $ref
    }

    if (schemaNode.type !== undefined) {
      const allowed = Array.isArray(schemaNode.type) ? schemaNode.type : [schemaNode.type];
      if (!allowed.some(t => matchesType(value, t))) {
        errors.push({
          path: dataPath,
          keyword: 'type',
          message: `期望类型 [${allowed.join('|')}]，实际为 ${getJsonType(value)}`
        });
        return;
      }
    }

    if (Object.hasOwn(schemaNode, 'const')) {
      if (!deepEqual(value, schemaNode.const)) {
        errors.push({
          path: dataPath,
          keyword: 'const',
          message: `值必须等于 ${JSON.stringify(schemaNode.const)}`
        });
      }
    }

    if (Array.isArray(schemaNode.enum)) {
      if (!schemaNode.enum.some(candidate => deepEqual(value, candidate))) {
        errors.push({
          path: dataPath,
          keyword: 'enum',
          message: `值 ${JSON.stringify(value)} 不在允许枚举中`
        });
      }
    }

    if (typeof value === 'string') {
      if (schemaNode.minLength !== undefined && [...value].length < schemaNode.minLength) {
        errors.push({ path: dataPath, keyword: 'minLength', message: `长度不能少于 ${schemaNode.minLength}` });
      }
      if (schemaNode.maxLength !== undefined && [...value].length > schemaNode.maxLength) {
        errors.push({ path: dataPath, keyword: 'maxLength', message: `长度不能超过 ${schemaNode.maxLength}` });
      }
      if (schemaNode.pattern !== undefined) {
        const re = new RegExp(schemaNode.pattern);
        if (!re.test(value)) {
          errors.push({ path: dataPath, keyword: 'pattern', message: `不匹配正则 ${schemaNode.pattern}` });
        }
      }
    }

    if (typeof value === 'number') {
      if (schemaNode.minimum !== undefined && value < schemaNode.minimum) {
        errors.push({ path: dataPath, keyword: 'minimum', message: `不能小于 ${schemaNode.minimum}` });
      }
      if (schemaNode.maximum !== undefined && value > schemaNode.maximum) {
        errors.push({ path: dataPath, keyword: 'maximum', message: `不能大于 ${schemaNode.maximum}` });
      }
    }

    if (Array.isArray(value)) {
      if (schemaNode.minItems !== undefined && value.length < schemaNode.minItems) {
        errors.push({ path: dataPath, keyword: 'minItems', message: `数组元素个数 (${value.length}) 少于 minItems (${schemaNode.minItems})` });
      }
      if (schemaNode.maxItems !== undefined && value.length > schemaNode.maxItems) {
        errors.push({ path: dataPath, keyword: 'maxItems', message: `数组元素个数 (${value.length}) 超过 maxItems (${schemaNode.maxItems})` });
      }
      if (schemaNode.items !== undefined) {
        for (let i = 0; i < value.length; i += 1) {
          check(schemaNode.items, value[i], `${dataPath}[${i}]`, refStack);
        }
      }
    }

    if (isPlainObject(value)) {
      if (Array.isArray(schemaNode.required)) {
        for (const reqKey of schemaNode.required) {
          if (!Object.hasOwn(value, reqKey)) {
            errors.push({ path: `${dataPath}.${reqKey}`, keyword: 'required', message: `缺少必填字段 ${reqKey}` });
          }
        }
      }
      const props = isPlainObject(schemaNode.properties) ? schemaNode.properties : {};
      for (const [key, propSchema] of Object.entries(props)) {
        if (Object.hasOwn(value, key)) {
          check(propSchema, value[key], `${dataPath}.${key}`, refStack);
        }
      }
      if (schemaNode.additionalProperties === false) {
        for (const key of Object.keys(value)) {
          if (!Object.hasOwn(props, key)) {
            errors.push({ path: `${dataPath}.${key}`, keyword: 'additionalProperties', message: `不允许额外字段 ${key}` });
          }
        }
      } else if (isPlainObject(schemaNode.additionalProperties)) {
        for (const key of Object.keys(value)) {
          if (!Object.hasOwn(props, key)) {
            check(schemaNode.additionalProperties, value[key], `${dataPath}.${key}`, refStack);
          }
        }
      }
    }

    if (Array.isArray(schemaNode.allOf)) {
      for (const sub of schemaNode.allOf) check(sub, value, dataPath, refStack);
    }
    if (Array.isArray(schemaNode.anyOf)) {
      const anyMatch = schemaNode.anyOf.some(sub => validateSchemaWithSub(rootSchema, sub, value, dataPath, refStack).length === 0);
      if (!anyMatch) {
        errors.push({ path: dataPath, keyword: 'anyOf', message: '不满足 anyOf 中任一子 Schema' });
      }
    }
    if (Array.isArray(schemaNode.oneOf)) {
      const matches = schemaNode.oneOf.filter(sub => validateSchemaWithSub(rootSchema, sub, value, dataPath, refStack).length === 0).length;
      if (matches !== 1) {
        errors.push({ path: dataPath, keyword: 'oneOf', message: `应恰好满足 oneOf 中 1 个子 Schema（实际匹配 ${matches} 个）` });
      }
    }
  };

  check(rootSchema, data, '$', new Set());
  return { valid: errors.length === 0, errors };
}

function validateSchemaWithSub(rootSchema, subSchema, value, dataPath, refStack) {
  const probeSchema = isPlainObject(subSchema) && rootSchema.$defs ? { ...subSchema, $defs: rootSchema.$defs } : subSchema;
  const res = validateSchema(probeSchema, value);
  return res.errors.map(e => ({ ...e, path: e.path.replace(/^\$/, dataPath) }));
}
