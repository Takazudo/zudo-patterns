import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ParamDef, PatternOptions } from '../types.js';

const options: PatternOptions = {
  width: 10,
  height: 10,
  rand: () => 0.5,
  colorScheme: { id: 'builtin:test', name: 'test', palette: ['#000000', '#ffffff'] },
  params: { density: 3 },
};

const paramDefs: ParamDef[] = [
  { key: 'density', label: 'Density', type: 'slider', min: 1, max: 5, step: 1, defaultValue: 2 },
];

async function loadCopy() {
  vi.resetModules();
  return import('../index.js');
}

describe('render context across two copies of the package', () => {
  afterEach(() => vi.resetModules());

  it('reads the override and scale that another copy wrote', async () => {
    const writer = await loadCopy();
    const reader = await loadCopy();
    expect(reader.withPatternRenderContext).not.toBe(writer.withPatternRenderContext);

    const withContext = writer.withPatternRenderContext(options, 3, { density: 9 });

    expect(reader.getEffectiveParamOverride(withContext, 'density')).toBe(9);
    expect(reader.getOversampleScale(withContext)).toBe(3);
    expect(reader.getParam(withContext, paramDefs, 'density')).toBe(9);
  });

  it('keeps the context out of string keys and JSON', async () => {
    const { withPatternRenderContext } = await loadCopy();
    const withContext = withPatternRenderContext(options, 3, { density: 9 });
    expect(Object.keys(withContext)).toEqual(Object.keys(options));
    expect(JSON.parse(JSON.stringify(withContext)).params).toEqual({ density: 3 });
  });
});
