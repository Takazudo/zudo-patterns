import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';

function isGenerator(value: unknown): value is PatternGenerator {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as PatternGenerator).name === 'string' &&
    typeof (value as PatternGenerator).generate === 'function'
  );
}

export function pickPattern(module: Record<string, unknown>, slug: string): PatternGenerator {
  const generators = Object.values(module).filter(isGenerator);
  const found = generators.find((generator) => generator.name === slug);
  if (found) return found;
  const names = generators.map((generator) => generator.name).join(', ') || 'none';
  throw new Error(`No exported pattern is named "${slug}" in its file (found: ${names})`);
}
