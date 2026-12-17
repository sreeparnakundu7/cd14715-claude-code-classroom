---
name: typescript-patterns
description: TypeScript review guidance - strict typing, narrowing, async error handling, immutability. Use when reviewing .ts/.tsx files.
---
# TypeScript Patterns
- Flag `any`, unsafe `as` casts and non-null assertions (`!`); prefer `unknown` + narrowing.
- Exported functions need explicit return types; use discriminated unions for state.
- Await every promise; wrap I/O in try/catch; never swallow errors silently.
- Prefer `const`, `readonly`, `as const`, optional chaining `?.` and nullish coalescing `??`.
- Severity: high = runtime crash or data corruption; medium = unsafe typing on a public API; low = style.
