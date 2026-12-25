import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

// Every pattern here passes the normal checks and fails one extra check.

const size: ParamDef = { type: 'slider', key: 'size', label: 'Size', min: 0.1, max: 0.4, step: 0.05, defaultValue: 0.2 };
const paramDefs = [size, granularityParam()];

function fixture(name: string, plant: (ctx: CanvasRenderingContext2D, options: PatternOptions) => void): PatternGenerator {
  return {
    name,
    displayName: name,
    description: 'Pattern Lab test fixture',
    paramDefs,
    generate(ctx, options) {
      options = randomizeDefaults(options, paramDefs, options.rand, getStaticParamKeys(paramDefs));
      const { width, height, rand, colorScheme } = options;
      ctx.fillStyle = colorScheme.palette[0];
      ctx.fillRect(0, 0, width, height);
      const side = (Math.min(width, height) * getParam(options, paramDefs, 'size')) / Math.sqrt(getParam(options, paramDefs, 'granularity'));
      for (let i = 0; i < 6; i++) {
        ctx.fillStyle = colorScheme.palette[1 + (i % (colorScheme.palette.length - 1))];
        ctx.fillRect(rand() * (width - side), rand() * (height - side), side, side);
      }
      plant(ctx, options);
    },
  };
}

const wait = (ms: number) => {
  const end = performance.now() + ms;
  while (performance.now() < end);
};

export const SLOW_MS = 60;

export const sound = fixture('extra-sound', () => {});

export const wood = fixture('extra-wood', (ctx, { width, height }) => {
  ctx.fillStyle = '#b5793a';
  ctx.fillRect(width * 0.1, height * 0.1, width * 0.05, height * 0.05);
});

/** Grey has no hue to turn, so only the blue palette shows this one. */
export const turnedHue = fixture('extra-turned-hue', (ctx, { width, height, colorScheme }) => {
  const channel = (at: number) => Number.parseInt(colorScheme.palette[1].slice(at, at + 2), 16);
  const { h, s, l } = rgbToHsl(channel(1), channel(3), channel(5));
  ctx.fillStyle = `hsl(${(h + 120) % 360} ${s}% ${l}%)`;
  ctx.fillRect(width * 0.1, height * 0.1, width * 0.05, height * 0.05);
});

export const slowBanner = fixture('extra-slow-banner', (_ctx, { width, height }) => {
  if (width / height > 5) wait(SLOW_MS);
});
export const slowTall = fixture('extra-slow-tall', (_ctx, { width, height }) => {
  if (height / width > 5) wait(SLOW_MS);
});
export const slowFine = fixture('extra-slow-fine', (_ctx, options) => {
  if (options.width === 1500 && getParam(options, paramDefs, 'granularity') === 4) wait(SLOW_MS);
});

export const crashTiny = fixture('extra-crash-tiny', (_ctx, { width }) => {
  if (width < 10) throw new RangeError('no room');
});
export const crashAtMaximum = fixture('extra-crash-maximum', (_ctx, options) => {
  if (options.width === 1200 && getParam(options, paramDefs, 'size') === 0.4) throw new RangeError('too large');
});
export const slowCorner = fixture('extra-slow-corner', (_ctx, options) => {
  if (getParam(options, paramDefs, 'size') === 0.1 && getParam(options, paramDefs, 'granularity') === 5) wait(SLOW_MS);
});

/** Motifs that are left out once they get too small to draw. `smallest` stops them from shrinking that far. */
const tiles = (smallest: number) => (ctx: CanvasRenderingContext2D, options: PatternOptions) => {
  const { width, height, colorScheme } = options;
  const cell = Math.max(smallest, (Math.min(width, height) * 0.2) / getParam(options, paramDefs, 'granularity'));
  if (cell < 8) return;
  ctx.fillStyle = colorScheme.palette[1];
  for (let y = 0; y < height; y += cell) for (let x = 0; x < width; x += cell) ctx.fillRect(x, y, cell * 0.6, cell * 0.6);
};
export const staysFull = fixture('extra-stays-full', tiles(8));
export const goesEmpty = fixture('extra-goes-empty', tiles(0));
/** As sparse in a large picture as in a small one. */
export const sparse = fixture('extra-sparse', (ctx, { width, height, colorScheme }) => {
  ctx.fillStyle = colorScheme.palette[0];
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = colorScheme.palette[1];
  ctx.fillRect(width * 0.4, height * 0.4, width * 0.2, height * 0.2);
});

let renders = 0;
/** Steady at default settings, which is all that the `deterministic` check looks at. */
export const unsteadyWhenSeeded = fixture('extra-unsteady', (ctx, options) => {
  if (getParam(options, paramDefs, 'size') !== size.defaultValue) ctx.fillRect(0, 0, ++renders % 50, 20);
});
