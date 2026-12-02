// Minimal validator for the JSON Schema subset our OpenAI strict-mode
// schemas use (type / nullable type arrays / enum / properties / required /
// additionalProperties:false / items). Used to check a result pasted from
// ChatGPT against the SAME schema the API path enforces server-side, so a
// manual analysis can't save a shape the UI doesn't expect.
//
// Unknown extra keys are stripped (reported as warnings) instead of failing
// -- harmless, and ChatGPT adds them now and then. Everything else
// (missing required field, wrong type, value outside an enum) is an error.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Schema = any;

export interface SchemaCheckResult<T> {
  value: T | null;
  errors: string[];
  warnings: string[];
}

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v;
}

function check(value: unknown, schema: Schema, path: string, errors: string[], warnings: string[]): unknown {
  const allowed: string[] = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  const actual = typeOf(value);
  if (allowed.length && !allowed.includes(actual) && !(actual === 'integer' && allowed.includes('number'))) {
    errors.push(`${path}: ${allowed.join(' | ')} 이어야 하는데 ${actual} 입니다`);
    return value;
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${path}: 허용값 ${schema.enum.join(', ')} 중 하나여야 합니다 (받은 값: ${JSON.stringify(value)})`);
  }
  if (actual === 'array' && schema.items) {
    return (value as unknown[]).map((item, i) => check(item, schema.items, `${path}[${i}]`, errors, warnings));
  }
  if (actual === 'object' && schema.properties) {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of schema.required ?? []) {
      if (!(key in obj)) errors.push(`${path}.${key}: 필수 항목이 없습니다`);
    }
    for (const [key, v] of Object.entries(obj)) {
      const sub = schema.properties[key];
      if (!sub) {
        if (schema.additionalProperties === false) warnings.push(`${path}.${key}: 스키마에 없는 항목이라 제외했습니다`);
        else out[key] = v;
        continue;
      }
      out[key] = check(v, sub, `${path}.${key}`, errors, warnings);
    }
    return out;
  }
  return value;
}

export function checkAgainstSchema<T>(value: unknown, schema: Schema, rootPath = '$'): SchemaCheckResult<T> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const cleaned = check(value, schema, rootPath, errors, warnings);
  return { value: errors.length ? null : (cleaned as T), errors, warnings };
}
