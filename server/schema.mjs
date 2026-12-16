// Validator for the JSON Schema subset used by our public tool registry. Reject, never coerce.
import { EngineError } from './engine.mjs';

export function validate(schema, value, at = 'arguments') {
  const fail = (message) => { throw new EngineError(`${at}: ${message}`, { code: 'INVALID_ARGUMENTS' }); };
  if (schema.anyOf) {
    if (!schema.anyOf.some((s) => { try { validate(s, value, at); return true; } catch { return false; } })) fail('does not match an allowed type');
    return;
  }
  const type = schema.type;
  const matches = (t) => t === 'null' ? value === null : t === 'array' ? Array.isArray(value) : t === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value) : t === 'integer' ? Number.isSafeInteger(value) : t === 'number' ? typeof value === 'number' && Number.isFinite(value) : typeof value === t;
  if (type && !(Array.isArray(type) ? type : [type]).some(matches)) fail(`expected ${type}`);
  if (schema.enum && !schema.enum.includes(value)) fail(`expected one of ${schema.enum.join(', ')}`);
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) fail(`must be >= ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) fail(`must be <= ${schema.maximum}`);
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) fail(`must be > ${schema.exclusiveMinimum}`);
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) fail('must not be empty');
    if (schema.maxLength !== undefined && value.length > schema.maxLength) fail('string too long');
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) fail('invalid format');
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) fail('too few items');
    if (schema.maxItems !== undefined && value.length > schema.maxItems) fail('too many items');
    if (schema.uniqueItems && new Set(value.map((x) => JSON.stringify(x))).size !== value.length) fail('duplicate items');
    value.forEach((v, i) => schema.items && validate(schema.items, v, `${at}[${i}]`));
  } else if (value && typeof value === 'object') {
    for (const key of schema.required || []) if (!Object.hasOwn(value, key)) fail(`missing ${key}`);
    for (const [key, v] of Object.entries(value)) {
      if (Object.hasOwn(schema.properties || {}, key)) validate(schema.properties[key], v, `${at}.${key}`);
      else if (schema.additionalProperties === false) fail(`unknown field ${key}`);
      else if (typeof schema.additionalProperties === 'object') validate(schema.additionalProperties, v, `${at}.${key}`);
    }
  }
}
