import { describe, expect, it } from 'vitest';
import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, createRandom, getStaticParamKeys, hashString, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';
import { colorSchemeOf, describeShaderError, paletteSlots, uniformsFor } from '../../workbench/gpu-inputs.ts';
import type { Recipe } from '../../workbench/recipe.ts';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'count', label: 'Count', min: 1, max: 9, step: 1, defaultValue: 5 },
  { type: 'toggle', key: 'grain', label: 'Grain', defaultValue: 0 },
];
const palette = ['#ffffff', '#110000', '#220000', '#330000', '#440000', '#550000', '#660000', '#770000'];
const recipe: Recipe = { schemaVersion: 1, pattern: 'demo', seed: 'one', width: 600, height: 400, palette, params: {}, timeSec: 1.5 };

/** The colours in the order in which `generate()` of a cyclic pattern gets them. */
function colorsOnCpu(seed: string, colors: string[], noiseFirst: boolean): string[] {
  const rand = createRandom(hashString(seed));
  const options = { width: 9, height: 9, rand, colorScheme: colorSchemeOf({ palette: colors }) };
  const randomized = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
  if (noiseFirst) createNoise2D(rand);
  const { bg, fgColors } = setupPatternColors(randomized);
  return [bg, ...fgColors];
}

describe('shader palette', () => {
  it('has the declared order, repeated when it is short', () => {
    expect(paletteSlots({ paramDefs }, recipe)).toEqual(palette);
    expect(paletteSlots({ paramDefs }, { seed: 'one', palette: ['#000000', '#ffffff', '#ff0000'] }).slice(0, 5)).toEqual([
      '#000000', '#ffffff', '#ff0000', '#000000', '#ffffff',
    ]);
  });
  it.each(['one', 'two', 'three'])('follows the shuffle of a cyclic pattern for seed %s', (seed) => {
    const input = { seed, palette };
    expect(paletteSlots({ paramDefs, schemeMode: 'cyclic' }, input)).toEqual(colorsOnCpu(seed, palette, false));
    expect(paletteSlots({ paramDefs, schemeMode: 'cyclic', cyclicReplay: 'noise2d' }, input)).toEqual(colorsOnCpu(seed, palette, true));
  });
  it('repeats the shuffled colours of a short palette, not the background', () => {
    const short = palette.slice(0, 3);
    const [background, a, b] = colorsOnCpu('one', short, false);
    expect(paletteSlots({ paramDefs, schemeMode: 'cyclic' }, { seed: 'one', palette: short })).toEqual([background, a, b, a, b, a, b, a]);
  });
});

describe('uniforms', () => {
  const pattern: PatternGenerator = {
    name: 'demo',
    displayName: 'Demo',
    description: '',
    paramDefs,
    generate() {},
    animatable: { defaultDurationMs: 3000, defaultFps: 30, loopable: true },
    gpu: {
      programName: 'demo',
      loadFragSource: async () => '',
      buildUniforms: ({ params, frameIndex, timeSec }) => ({ u_seen: [params?.count ?? 0, frameIndex ?? 0, timeSec ?? 0] }),
    },
  };
  it('are the standard ones plus those of the pattern', () => {
    const uniforms = uniformsFor(pattern, recipe, { count: 7 });
    expect(uniforms).toMatchObject({ u_resolution: [600, 400], u_timeSec: 1.5, u_paramCrop: [0, 0, 1, 1], u_seen: [7, 45, 1.5] });
    expect(Object.keys(uniforms).filter((name) => name.startsWith('u_palette['))).toHaveLength(24);
    expect(uniforms['u_palette[3]']).toBeCloseTo(0x11 / 255);
    expect(uniforms.u_seed).toBeGreaterThan(0);
    expect(uniforms.u_seed).toBeLessThan(1);
  });
});

describe('shader errors', () => {
  it('show the lines around the error', () => {
    const source = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n');
    const text = describeShaderError("ERROR: 0:10: 'nope' : undeclared identifier\n\0", source);
    expect(text).toContain("'nope' : undeclared identifier");
    expect(text).toContain('>   10  line 10');
    expect(text).toContain('    12  line 12');
    expect(text).not.toContain('line 13');
    expect(text).not.toContain('\0');
  });
  it('say so when the driver gives no reason', () => {
    expect(describeShaderError('', 'x')).toMatch(/no reason/);
  });
});
