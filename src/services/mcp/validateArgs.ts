import {isRecord} from '../search/providers/http';

const has = (value: Record<string, unknown>, key: string) =>
  Object.prototype.hasOwnProperty.call(value, key);

const matchesType = (value: unknown, type: unknown): boolean => {
  switch (type) {
    case 'object':
      return isRecord(value);
    case 'array':
      return Array.isArray(value);
    case 'integer':
      return Number.isInteger(value);
    case 'number':
    case 'string':
    case 'boolean':
      return typeof value === type;
    case 'null':
      return value === null;
    default:
      return true;
  }
};

/**
 * Checks model-written arguments against the JSON Schema keywords tools use
 * most: `type`, `enum`, `required`, `properties`, `additionalProperties: false`
 * and `items`. The server checks the rest. Returns the 1st problem, or null.
 */
export function findArgumentProblem(
  value: unknown,
  schema: unknown,
  path = 'arguments',
): string | null {
  if (!isRecord(schema)) {
    return null;
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some(type => matchesType(value, type))) {
      return `${path} must be ${types.join(' or ')}`;
    }
  }
  if (Array.isArray(schema.enum)) {
    const wanted = JSON.stringify(value);
    if (!schema.enum.some(option => JSON.stringify(option) === wanted)) {
      return `${path} must be one of ${JSON.stringify(schema.enum)}`;
    }
  }
  if (isRecord(value)) {
    const properties = isRecord(schema.properties) ? schema.properties : {};
    for (const key of Array.isArray(schema.required) ? schema.required : []) {
      if (typeof key === 'string' && !has(value, key)) {
        return `${path}.${key} is required`;
      }
    }
    for (const key of Object.keys(value)) {
      if (has(properties, key)) {
        const problem = findArgumentProblem(
          value[key],
          properties[key],
          `${path}.${key}`,
        );
        if (problem) {
          return problem;
        }
      } else if (
        schema.additionalProperties === false &&
        !isRecord(schema.patternProperties)
      ) {
        return `${path}.${key} is not a known argument`;
      }
    }
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const problem = findArgumentProblem(
        value[i],
        schema.items,
        `${path}[${i}]`,
      );
      if (problem) {
        return problem;
      }
    }
  }
  return null;
}
