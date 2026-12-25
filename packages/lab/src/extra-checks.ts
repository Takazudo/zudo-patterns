import type { ParamDef } from '@takazudo/zudo-patterns-sdk';
import { isGranularityParam } from './granularity.ts';
import type { LoadedPattern } from './load-pattern.ts';
import { DARK, LIGHT, ONE_HUE_PALETTES } from './palettes.ts';
import { dominantShare, foreignShare, pixelsEqual } from './pixels.ts';
import { defaultParams, readPixels, renderPattern, type RenderInput } from './render-pattern.ts';

// Slower checks that `pnpm check` runs on request. Each returns the problems it found.

/** Slowest accepted picture in the `wide` and `fuzz` checks. */
export const EXTRA_LIMIT_MS = 1500;
/** Smallest share of a picture that counts as a foreign colour. */
export const MIN_FOREIGN_SHARE = 0.0002;
/** A small picture is nearly empty when one flat colour covers more than this share. */
export const MAX_SMALL_FLAT_SHARE = 0.93;

const WIDE_FRAMES = [[1200, 630], [1500, 500], [728, 90], [3000, 200], [200, 3000]] as const;
const SMALL_PICTURES = [
  [300, 158, 1], [300, 158, 3], [300, 158, 5],
  [728, 90, 1], [728, 90, 4],
  [120, 120, 1], [120, 90, 4],
  [600, 315, 5],
] as const;

/** With a palette of greys or of one hue, no other hue may turn up. */
export function monoProblems(loaded: LoadedPattern, seeds: readonly string[]): string[] {
  const params = defaultParams(loaded.pattern.paramDefs);
  return ONE_HUE_PALETTES.flatMap(({ label, colors, hue }) =>
    seeds.flatMap((seed) => {
      const image = readPixels(renderPattern(loaded, { width: 600, height: 315, seed, palette: colors, params }));
      const { share, example } = foreignShare(image, hue);
      if (share < MIN_FOREIGN_SHARE) return [];
      return [`${label}, ${seed}: ${(share * 100).toFixed(2)}% in colours from outside the palette, such as ${example}`];
    }),
  );
}

function granularityAt(def: ParamDef | undefined, factor: number): Record<string, number> {
  if (def?.type !== 'slider') return {};
  return { [def.key]: Math.min(def.max, Math.max(def.min, def.defaultValue * factor)) };
}

/** Banners and tall frames must not take longer than a plain picture is allowed to. */
export function wideProblems(loaded: LoadedPattern, limitMs = EXTRA_LIMIT_MS): string[] {
  const { paramDefs } = loaded.pattern;
  const granularity = paramDefs?.find(isGranularityParam);
  const problems: string[] = [];
  for (const [width, height] of WIDE_FRAMES) {
    for (const factor of [1, 4]) {
      const params = { ...defaultParams(paramDefs), ...granularityAt(granularity, factor) };
      const run = () => timed(loaded, { width, height, seed: 'wide', palette: DARK.colors, params }).ms;
      // The first run also pays for compiling the code, so a slow one gets a second chance.
      const first = run();
      const ms = first > limitMs ? Math.min(first, run()) : first;
      if (ms > limitMs) problems.push(`${width}x${height} at granularity ×${factor}: ${Math.round(ms)} ms (limit ${limitMs} ms)`);
    }
  }
  return problems;
}

/** Small pictures and high granularity must not lose what the large picture shows. */
export function smallProblems(loaded: LoadedPattern, seeds: readonly string[]): string[] {
  const { paramDefs } = loaded.pattern;
  const granularity = paramDefs?.find(isGranularityParam);
  const flatShare = (seed: string, width: number, height: number, factor: number) => {
    const params = { ...defaultParams(paramDefs), ...granularityAt(granularity, factor) };
    return dominantShare(readPixels(renderPattern(loaded, { width, height, seed, palette: LIGHT.colors, params })));
  };
  return seeds.flatMap((seed) => {
    const large = flatShare(seed, 1200, 630, 1);
    return SMALL_PICTURES.flatMap(([width, height, factor]) => {
      const small = flatShare(seed, width, height, factor);
      // A pattern that is sparse on purpose is sparse in the large picture too.
      if (small <= MAX_SMALL_FLAT_SHARE || 1 - small >= (1 - large) / 2) return [];
      const [now, before] = [small, large].map((share) => `${(share * 100).toFixed(1)}%`);
      return [`${width}x${height} at granularity ×${factor}, ${seed}: one flat colour covers ${now}, at 1200x630 only ${before}`];
    });
  });
}

function timed(loaded: LoadedPattern, input: RenderInput) {
  const started = performance.now();
  const canvas = renderPattern(loaded, input);
  return { canvas, ms: performance.now() - started };
}

/** Odd sizes and every slider at its end: no crash, no slow picture, and the same picture twice. */
export function fuzzProblems(loaded: LoadedPattern, limitMs = EXTRA_LIMIT_MS): string[] {
  const paramDefs = loaded.pattern.paramDefs ?? [];
  const granularity = paramDefs.find(isGranularityParam);
  const slidersAt = (end: 'min' | 'max') =>
    Object.fromEntries(paramDefs.flatMap((def) => (def.type === 'slider' ? [[def.key, def[end]]] : [])));
  const finest = granularity?.type === 'slider' ? { [granularity.key]: granularity.max } : {};
  const cases: [name: string, width: number, height: number, params?: Record<string, number>][] = [
    ['1x1', 1, 1],
    ['24x24', 24, 24],
    ['3000x200', 3000, 200],
    ['200x3000', 200, 3000],
    ['every slider at its maximum', 1200, 630, slidersAt('max')],
    ['every slider at its maximum, granularity at its default', 1200, 630, { ...slidersAt('max'), ...granularityAt(granularity, 1) }],
    ['every slider at its minimum, granularity at its maximum', 1200, 630, { ...slidersAt('min'), ...finest }],
  ];
  const problems: string[] = [];
  const attempt = (name: string, run: () => string | undefined) => {
    try {
      const problem = run();
      if (problem) problems.push(`${name}: ${problem}`);
    } catch (error) {
      problems.push(`${name}: threw ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  for (const [name, width, height, params] of cases) {
    attempt(name, () => {
      const { ms } = timed(loaded, { width, height, seed: `fuzz-${name}`, palette: DARK.colors, params });
      return ms > limitMs ? `${Math.round(ms)} ms (limit ${limitMs} ms)` : undefined;
    });
  }
  attempt('controls set by the seed', () => {
    const draw = () => readPixels(renderPattern(loaded, { width: 400, height: 300, seed: 'same', palette: DARK.colors }));
    return pixelsEqual(draw(), draw()) ? undefined : 'different pixels each time';
  });
  return problems;
}
