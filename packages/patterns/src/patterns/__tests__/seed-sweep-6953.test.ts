/**
 * pgen#6953: both patterns threw for some seeds, so the picture was missing. The
 * smoke tests draw each pattern with one seed only and did not notice it.
 */
import { describe, expect, it } from 'vitest';
import { createCanvas } from 'canvas';
import {
  createRandom,
  getEffectiveParams,
  getStaticParamKeys,
  hashString,
  type PatternGenerator,
} from '@takazudo/zudo-patterns-sdk';
import { byzantineRoundel } from '../byzantine-roundel.js';
import { maasaiShukaPlaid } from '../maasai-shuka-plaid.js';
import { STUB_SCHEME } from './_smoke-utils.js';

const SEEDS = 300;
const SIZE = 48;

/** Draws a seed as the app does. Returns what went wrong, or null. */
function faultOf(pattern: PatternGenerator, slug: string, palette: string[]): string | null {
  const canvas = createCanvas(SIZE, SIZE);
  const context = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  let missingColor = false;
  // A canvas ignores a color that does not exist and keeps the one before.
  const watched = new Proxy(context, {
    get(target, key) {
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set(target, key, value) {
      if ((key === 'fillStyle' || key === 'strokeStyle') && value === undefined) missingColor = true;
      return Reflect.set(target, key, value, target);
    },
  });
  const seed = hashString(slug);
  const paramDefs = pattern.paramDefs ?? [];
  try {
    pattern.generate(watched, {
      width: SIZE,
      height: SIZE,
      rand: createRandom(seed),
      colorScheme: { ...STUB_SCHEME, palette },
      params: getEffectiveParams(seed, paramDefs, createRandom, getStaticParamKeys(paramDefs)),
    });
  } catch (error) {
    return `${slug}: ${(error as Error).message}`;
  }
  return missingColor ? `${slug}: a color that does not exist` : null;
}

describe.each([byzantineRoundel, maasaiShukaPlaid])('$name draws every seed (#6953)', (pattern) => {
  it.each([8, 3])('with a palette of %i colors', (colors) => {
    const palette = STUB_SCHEME.palette.slice(0, colors);
    const faults = Array.from({ length: SEEDS }, (_, i) => faultOf(pattern, `seed-${i}`, palette)).filter(
      (fault) => fault !== null,
    );
    expect(faults, faults.slice(0, 5).join('\n')).toEqual([]);
  });
});
