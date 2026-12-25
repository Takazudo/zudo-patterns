import { describe, expect, it } from 'vitest';
import { getLogicalParam, getOversampleScale, getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withOversampleCompensation } from '../oversample.js';
import type { ParamDef, PatternOptions } from '@takazudo/zudo-patterns-sdk';

const GRANULARITY_DEFS: ParamDef[] = [
  {
    key: 'granularity',
    label: 'Granularity',
    type: 'slider',
    min: 0.2,
    max: 5,
    step: 0.1,
    defaultValue: 1,
    granularity: true,
  },
];

const NOISE_SCALE_DEFS: ParamDef[] = [
  {
    key: 'noiseScale',
    label: 'Noise Scale',
    type: 'slider',
    min: 0.2,
    max: 5,
    step: 0.1,
    defaultValue: 1,
  },
];

const colorScheme = {
  id: 'test',
  name: 'test',
  palette: ['#000', '#111', '#222', '#333', '#444', '#555', '#666', '#777'],
};

function options(key: string, value: number): PatternOptions {
  return {
    width: 100,
    height: 100,
    rand: () => 0.5,
    colorScheme,
    params: { [key]: value },
  };
}

describe('oversample effective-param context (#4987)', () => {
  const laws = [
    { type: 'marble', key: 'noiseScale', defs: NOISE_SCALE_DEFS, law: 'none' },
    { type: 'wood-block', key: 'granularity', defs: GRANULARITY_DEFS, law: 'mul' },
    { type: 'spirograph', key: 'granularity', defs: GRANULARITY_DEFS, law: 'div' },
  ] as const;

  for (const { type, key, defs, law } of laws) {
    for (const logical of [0.2, 1, 2, 5]) {
      for (const scale of [1, 2, 3]) {
        it(`${law}: g=${logical}, scale=${scale}`, () => {
          const input = options(key, logical);
          const rendered = withOversampleCompensation(input, defs, type, scale);
          const expected = law === 'mul'
            ? logical * scale
            : law === 'div'
              ? logical / scale
              : logical;

          expect(getLogicalParam(rendered, defs, key)).toBe(logical);
          expect(getParam(rendered, defs, key)).toBeCloseTo(expected, 12);
          expect(getOversampleScale(rendered)).toBe(scale);
          expect(rendered.params?.[key]).toBe(logical);
          expect(input.params?.[key]).toBe(logical);
        });
      }
    }
  }

  it('bounds an external value before MUL, while allowing the effective value above max', () => {
    const rendered = withOversampleCompensation(
      options('granularity', 999),
      GRANULARITY_DEFS,
      'wood-block',
      3,
    );

    expect(getLogicalParam(rendered, GRANULARITY_DEFS, 'granularity')).toBe(5);
    expect(getParam(rendered, GRANULARITY_DEFS, 'granularity')).toBe(15);
  });

  it('bounds an external value before DIV, while allowing the effective value below min', () => {
    const rendered = withOversampleCompensation(
      options('granularity', -999),
      GRANULARITY_DEFS,
      'spirograph',
      3,
    );

    expect(getLogicalParam(rendered, GRANULARITY_DEFS, 'granularity')).toBe(0.2);
    expect(getParam(rendered, GRANULARITY_DEFS, 'granularity')).toBeCloseTo(0.2 / 3, 12);
  });

  it('falls back safely for non-finite public values and invalid scales', () => {
    for (const logical of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      for (const scale of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) {
        const rendered = withOversampleCompensation(
          options('granularity', logical),
          GRANULARITY_DEFS,
          'wood-block',
          scale,
        );
        expect(getLogicalParam(rendered, GRANULARITY_DEFS, 'granularity')).toBe(1);
        expect(getParam(rendered, GRANULARITY_DEFS, 'granularity')).toBe(1);
        expect(getOversampleScale(rendered)).toBe(1);
      }
    }
  });

  it('drops a non-finite computed override instead of exposing it', () => {
    const hugeDefs: ParamDef[] = [{
      key: 'granularity',
      label: 'Granularity',
      type: 'slider',
      min: 1,
      max: Number.MAX_VALUE,
      step: 1,
      defaultValue: 1,
      granularity: true,
    }];
    const rendered = withOversampleCompensation(
      options('granularity', Number.MAX_VALUE),
      hugeDefs,
      'wood-block',
      3,
    );

    expect(getParam(rendered, hugeDefs, 'granularity')).toBe(Number.MAX_VALUE);
    expect(Number.isFinite(getParam(rendered, hugeDefs, 'granularity'))).toBe(true);
  });

  it('carries scale for NONE and for a pattern without a compensation key', () => {
    const none = withOversampleCompensation(
      options('noiseScale', 2),
      NOISE_SCALE_DEFS,
      'marble',
      3,
    );
    const unknown = withOversampleCompensation(
      options('granularity', 2),
      GRANULARITY_DEFS,
      'unknown-pattern',
      2,
    );

    expect(getOversampleScale(none)).toBe(3);
    expect(getParam(none, NOISE_SCALE_DEFS, 'noiseScale')).toBe(2);
    expect(getOversampleScale(unknown)).toBe(2);
    expect(getParam(unknown, GRANULARITY_DEFS, 'granularity')).toBe(2);
  });

  it('uses exact-key overrides only and retains unknown-key errors', () => {
    const defs: ParamDef[] = [
      ...GRANULARITY_DEFS,
      { key: 'detail', label: 'Detail', type: 'slider', min: 1, max: 10, step: 1, defaultValue: 4 },
    ];
    const rendered = withOversampleCompensation(
      { ...options('granularity', 5), params: { granularity: 5, detail: 99 } },
      defs,
      'wood-block',
      3,
    );

    expect(getParam(rendered, defs, 'granularity')).toBe(15);
    expect(getParam(rendered, defs, 'detail')).toBe(10);
    expect(() => getParam(rendered, defs, 'missing')).toThrow('Unknown param key');
  });

  it('keeps metadata opaque to string keys and JSON serialization', () => {
    const input = options('granularity', 5);
    const rendered = withOversampleCompensation(input, GRANULARITY_DEFS, 'wood-block', 3);

    expect(Object.keys(rendered)).toEqual(Object.keys(input));
    expect(JSON.stringify(rendered)).toBe(JSON.stringify(input));
    expect(Object.getOwnPropertySymbols(rendered)).toHaveLength(1);
  });

  it('survives object spreads performed by randomizeDefaults', () => {
    const defs: ParamDef[] = [
      ...GRANULARITY_DEFS,
      { key: 'detail', label: 'Detail', type: 'slider', min: 0, max: 10, step: 1, defaultValue: 5 },
    ];
    const rendered = withOversampleCompensation(
      options('granularity', 5),
      defs,
      'wood-block',
      3,
    );
    const randomized = randomizeDefaults(rendered, defs, () => 0.5);

    expect(randomized).not.toBe(rendered);
    expect(getOversampleScale(randomized)).toBe(3);
    expect(getLogicalParam(randomized, defs, 'granularity')).toBe(5);
    expect(getParam(randomized, defs, 'granularity')).toBe(15);
    expect(randomized.params?.granularity).toBe(5);
  });
});
