import { describe, it, expect } from 'vitest';
import { zodToJsonSchema } from 'zod-to-json-schema';
import * as Types from '../src/types/index';
import { ReviewReportSchema } from '../src/types/report-types';
import { ZodError } from 'zod';
import {
  sample, isZodSchema, kindOf, requiredKeys, boundedNumberPaths, setPath,
  enumPaths, optionalFields, type AnyZod,
} from './helpers/sample';

/** Every exported Zod object schema in src/types (ReviewReportSchema, CodeQualityResultSchema, ...) */
const allSchemas: Array<[string, AnyZod]> = Object.entries(Types as Record<string, unknown>)
  .filter((e): e is [string, AnyZod] => isZodSchema(e[1]))
  .filter(([, s]) => ['ZodObject', 'object'].includes(kindOf(s)));

describe('Zod schemas', () => {
  it('src/types exports the schemas', () => {
    expect(isZodSchema(ReviewReportSchema)).toBe(true);
    expect(allSchemas.length).toBeGreaterThan(0);
  });

  for (const [name, schema] of allSchemas) {
    describe(name, () => {
      it('accepts valid data', () => {
        expect(schema.safeParse(sample(schema)).success).toBe(true);
      });

      it('rejects null, strings and arrays', () => {
        expect(schema.safeParse(null).success).toBe(false);
        expect(schema.safeParse('not an object').success).toBe(false);
        expect(schema.safeParse([]).success).toBe(false);
      });

      it('rejects data missing a required field', () => {
        const keys = requiredKeys(schema);
        if (keys.length === 0) return;
        const { [keys[0]]: _removed, ...invalid } = sample(schema) as Record<string, unknown>;
        expect(schema.safeParse(invalid).success).toBe(false);
      });

      it('rejects a required field with the wrong type', () => {
        const keys = requiredKeys(schema);
        if (keys.length === 0) return;
        const valid = sample(schema) as Record<string, unknown>;
        const wrong = typeof valid[keys[0]] === 'number' ? 'not-a-number' : 12345;
        expect(schema.safeParse({ ...valid, [keys[0]]: wrong }).success).toBe(false);
      });
    });
  }
});

describe('Edge cases', () => {
  const valid = sample(ReviewReportSchema as unknown as AnyZod);

  it('accepts empty arrays for list fields', () => {
    expect(ReviewReportSchema.safeParse(valid).success).toBe(true);
  });

  const cases = boundedNumberPaths(ReviewReportSchema as unknown as AnyZod);

  if (cases.length === 0) {
    it.skip('boundary values (no bounded number fields found)', () => {});
  }

  for (const [p, min, max] of cases) {
    it(`boundary values for ${p.join('.')}`, () => {
      if (min !== undefined) {
        expect(ReviewReportSchema.safeParse(setPath(valid, p, min)).success).toBe(true);
        expect(ReviewReportSchema.safeParse(setPath(valid, p, min - 1)).success).toBe(false);
      }
      if (max !== undefined) {
        expect(ReviewReportSchema.safeParse(setPath(valid, p, max)).success).toBe(true);
        expect(ReviewReportSchema.safeParse(setPath(valid, p, max + 1)).success).toBe(false);
      }
    });
  }
});

describe('Explicit parse() behaviour', () => {
  for (const [name, schema] of allSchemas) {
    const zod = schema as unknown as { parse: (v: unknown) => unknown };

    it(`${name}: parse() accepts valid data`, () => {
      expect(() => zod.parse(sample(schema))).not.toThrow();
    });

    it(`${name}: parse() throws ZodError for wrong types and missing fields`, () => {
      expect(() => zod.parse('not an object')).toThrow(ZodError);
      if (requiredKeys(schema).length > 0) {
        expect(() => zod.parse({})).toThrow(ZodError);
      }
    });

    for (const p of enumPaths(schema)) {
      it(`${name}: rejects invalid enum value at ${p.join('.')}`, () => {
        expect(() => zod.parse(setPath(sample(schema), p, '__invalid_enum_value__'))).toThrow(ZodError);
      });
    }

    for (const [key, inner] of optionalFields(schema)) {
      it(`${name}: optional field "${key}" may be absent or present`, () => {
        const base = sample(schema) as Record<string, unknown>;
        expect(schema.safeParse(base).success).toBe(true);                             // absent
        expect(schema.safeParse({ ...base, [key]: sample(inner) }).success).toBe(true); // present
      });
    }
  }
});

describe('JSON schema export for SDK structured outputs', () => {
  const convert = zodToJsonSchema as unknown as (s: unknown, o?: unknown) => Record<string, any>;
  const jsonSchema = convert(ReviewReportSchema, { $refStrategy: 'root' });

  it('produces an object schema with properties and required fields', () => {
    expect(jsonSchema.type).toBe('object');
    expect(Object.keys(jsonSchema.properties ?? {}).length).toBeGreaterThan(0);
    expect(Array.isArray(jsonSchema.required)).toBe(true);
  });

  it('is serialisable JSON', () => {
    expect(() => JSON.parse(JSON.stringify(jsonSchema))).not.toThrow();
  });

  it('marks required properties correctly', () => {
    const expected = requiredKeys(ReviewReportSchema as unknown as AnyZod).sort();
    expect([...(jsonSchema.required as string[])].sort()).toEqual(expected);
  });
});
