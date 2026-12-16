/**
 * Builds a minimal VALID value from any Zod schema, so tests don't need
 * to hardcode ReviewReport field names.
 */
export type AnyZod = { _def: Record<string, any>; safeParse: (v: unknown) => { success: boolean } };

export const isZodSchema = (v: unknown): v is AnyZod =>
  typeof v === 'object' && v !== null && '_def' in v && typeof (v as AnyZod).safeParse === 'function';

export const kindOf = (s: AnyZod): string => String(s._def.typeName ?? s._def.type ?? '');

const shapeOf = (s: AnyZod): Record<string, AnyZod> =>
  typeof s._def.shape === 'function' ? s._def.shape() : s._def.shape;

export function numberBounds(s: AnyZod): { min?: number; max?: number } {
  const checks: any[] = s._def.checks ?? [];
  return {
    min: checks.find((c) => c.kind === 'min')?.value,
    max: checks.find((c) => c.kind === 'max')?.value,
  };
}

function sampleString(s: AnyZod): string {
  const checks: any[] = s._def.checks ?? [];
  const has = (k: string) => checks.some((c) => c.kind === k) || s._def.format === k;
  if (has('datetime')) return new Date().toISOString();
  if (has('email')) return 'dev@example.com';
  if (has('url')) return 'https://example.com';
  if (has('uuid')) return '123e4567-e89b-12d3-a456-426614174000';
  const min = checks.find((c) => c.kind === 'min' || c.kind === 'length')?.value ?? 1;
  return 'sample text'.padEnd(Math.max(min, 1), 'x');
}

export function sample(s: AnyZod): unknown {
  const d = s._def;
  switch (kindOf(s)) {
    case 'ZodObject': case 'object': {
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(shapeOf(s))) {
        if (['ZodOptional', 'optional'].includes(kindOf(child))) continue;
        out[key] = sample(child);
      }
      return out;
    }
    case 'ZodString': case 'string': return sampleString(s);
    case 'ZodNumber': case 'number': {
      const { min, max } = numberBounds(s);
      if (min !== undefined) return min;
      if (max !== undefined) return Math.min(0, max);
      return 0;
    }
    case 'ZodBoolean': case 'boolean': return true;
    case 'ZodDate': case 'date': return new Date();
    case 'ZodArray': case 'array': {
      const minLen = d.minLength?.value ?? d.exactLength?.value ?? 0;
      return Array.from({ length: minLen }, () => sample((d.type ?? d.element) as AnyZod));
    }
    case 'ZodEnum': case 'enum': return Array.isArray(d.values) ? d.values[0] : Object.values(d.entries ?? {})[0];
    case 'ZodNativeEnum': return Object.values(d.values)[0];
    case 'ZodLiteral': case 'literal': return d.value ?? d.values?.[0];
    case 'ZodNullable': case 'ZodDefault': case 'ZodCatch': case 'ZodReadonly':
    case 'nullable': case 'default': case 'catch': case 'readonly':
      return sample(d.innerType);
    case 'ZodOptional': case 'optional': return undefined;
    case 'ZodUnion': case 'ZodDiscriminatedUnion': case 'union': {
      const options = Array.isArray(d.options) ? d.options : Array.from(d.options.values());
      return sample(options[0] as AnyZod);
    }
    case 'ZodEffects': return sample(d.schema);
    case 'ZodBranded': return sample(d.type);
    case 'ZodPipeline': case 'pipe': return sample(d.in);
    case 'ZodLazy': case 'lazy': return sample(d.getter());
    case 'ZodTuple': case 'tuple': return (d.items as AnyZod[]).map(sample);
    case 'ZodIntersection': case 'intersection':
      return { ...(sample(d.left) as object), ...(sample(d.right) as object) };
    case 'ZodRecord': case 'record': return {};
    default: return null;
  }
}

export function requiredKeys(s: AnyZod): string[] {
  return Object.entries(shapeOf(s))
    .filter(([, c]) => !['ZodOptional', 'optional', 'ZodDefault', 'default'].includes(kindOf(c)))
    .map(([key]) => key);
}

/** Bounded number fields reachable through required nested objects: [path, min, max] */
export function boundedNumberPaths(
  s: AnyZod,
  prefix: string[] = [],
): Array<[string[], number | undefined, number | undefined]> {
  const k = kindOf(s);
  if (k === 'ZodNumber' || k === 'number') {
    const { min, max } = numberBounds(s);
    return min !== undefined || max !== undefined ? [[prefix, min, max]] : [];
  }
  if (k === 'ZodEffects') return boundedNumberPaths(s._def.schema, prefix);
  if (k !== 'ZodObject' && k !== 'object') return [];
  return Object.entries(shapeOf(s)).flatMap(([key, child]) => boundedNumberPaths(child, [...prefix, key]));
}

export function setPath(obj: unknown, path: string[], value: unknown): any {
  const copy = JSON.parse(JSON.stringify(obj));
  let cur = copy;
  for (let i = 0; i < path.length - 1; i++) cur = cur[path[i]];
  cur[path[path.length - 1]] = value;
  return copy;
}

/** Paths of enum fields reachable through required nested objects */
export function enumPaths(s: AnyZod, prefix: string[] = []): string[][] {
  const k = kindOf(s);
  if (k === 'ZodEnum' || k === 'enum' || k === 'ZodNativeEnum') return [prefix];
  if (k !== 'ZodObject' && k !== 'object') return [];
  return Object.entries(shapeOf(s))
    .filter(([, child]) => !['ZodOptional', 'optional'].includes(kindOf(child)))
    .flatMap(([key, child]) => enumPaths(child, [...prefix, key]));
}

/** Optional fields of an object schema: [key, inner schema] */
export function optionalFields(s: AnyZod): Array<[string, AnyZod]> {
  return Object.entries(shapeOf(s))
    .filter(([, c]) => ['ZodOptional', 'optional'].includes(kindOf(c)))
    .map(([key, c]) => [key, c._def.innerType as AnyZod]);
}
