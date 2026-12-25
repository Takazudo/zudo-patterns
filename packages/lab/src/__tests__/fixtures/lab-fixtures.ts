import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';

const size: ParamDef = { type: 'slider', key: 'size', label: 'Size', min: 0.1, max: 0.4, step: 0.05, defaultValue: 0.2 };
const granularity: ParamDef = {
  type: 'slider', key: 'granularity', label: 'Granularity', min: 0.2, max: 5, step: 0.05, defaultValue: 1, granularity: true,
};
const unused: ParamDef = { type: 'toggle', key: 'unused', label: 'Unused', defaultValue: 0 };

function fixture(
  name: string,
  paramDefs: ParamDef[],
  draw: (ctx: CanvasRenderingContext2D, options: PatternOptions) => void,
): PatternGenerator {
  return {
    name,
    displayName: name,
    description: 'Pattern Lab test fixture',
    paramDefs,
    generate(ctx, options) {
      options = randomizeDefaults(options, paramDefs, options.rand, getStaticParamKeys(paramDefs));
      ctx.fillStyle = options.colorScheme.palette[0];
      ctx.fillRect(0, 0, options.width, options.height);
      draw(ctx, options);
    },
  };
}

function squares(paramDefs: ParamDef[]) {
  return (ctx: CanvasRenderingContext2D, options: PatternOptions) => {
    const unit = Math.min(options.width, options.height);
    const scale = paramDefs.includes(granularity) ? getParam(options, paramDefs, 'granularity') : 1;
    const side = (unit * getParam(options, paramDefs, 'size')) / Math.sqrt(scale);
    ctx.fillStyle = options.colorScheme.palette[1];
    for (let i = 0; i < 6; i++) ctx.fillRect(options.rand() * (options.width - side), options.rand() * (options.height - side), side, side);
  };
}

export const good = fixture('lab-good', [size, granularity], squares([size, granularity]));

export const noGranularity = fixture('lab-no-granularity', [size], squares([size]));

const withUnused = [size, granularity, unused];
export const deadControl = fixture('lab-dead-control', withUnused, squares(withUnused));

export const blank = fixture('lab-blank', [granularity], () => {});

export const transparent = fixture('lab-transparent', [size, granularity], (ctx, options) => {
  squares([size, granularity])(ctx, options);
  ctx.clearRect(0, 0, options.width / 4, options.height / 4);
});

export const flooded = fixture('lab-flooded', [granularity], (ctx, options) => {
  ctx.fillStyle = options.colorScheme.palette[1];
  ctx.fillRect(0, 0, options.width, options.height);
});

let renders = 0;
export const unstable = fixture('lab-unstable', [size, granularity], (ctx, options) => {
  squares([size, granularity])(ctx, options);
  ctx.fillRect(0, 0, ++renders % 50, 10);
});

export const crash = fixture('lab-crash', [granularity], (_ctx, options) => {
  throw new Error(`needs three colours, got ${options.colorScheme.palette.length}`);
});

export const uneven = fixture('lab-uneven', [size, granularity], (ctx, options) => {
  for (let i = 0; i < getParam(options, [size, granularity], 'granularity') * 10; i++) options.rand();
  squares([size, granularity])(ctx, options);
});

const plainTiling = [size, granularity];
export const tiling = fixture('lab-tiling', plainTiling, (ctx, options) => {
  const cell = (options.width * getParam(options, plainTiling, 'size')) / getParam(options, plainTiling, 'granularity');
  ctx.fillStyle = options.colorScheme.palette[1];
  for (let y = 0; y < options.height; y += cell) {
    for (let x = 0; x < options.width; x += cell) ctx.fillRect(x, y, cell / 2, cell / 2);
  }
});

const phase: ParamDef = { type: 'slider', key: 'phase', label: 'Phase', min: -1, max: 1, step: 0.01, defaultValue: 0 };
const looping = [size, granularity, phase];
export const loop = fixture('lab-loop', looping, (ctx, options) => {
  squares([size, granularity])(ctx, options);
  const turn = Math.sin(getParam(options, looping, 'phase') * Math.PI * 2);
  ctx.fillRect(0, options.height * (0.4 + turn * 0.3), options.width, options.height * 0.1);
});

/** Reads below the first colour of the palette, for a few seeds only. */
export const lostColor = fixture('lab-lost-colour', [size, granularity], (ctx, options) => {
  ctx.strokeStyle = options.colorScheme.palette[options.rand() < 0.04 ? -1 : 1];
  squares([size, granularity])(ctx, options);
  ctx.strokeRect(0, 0, options.width / 2, options.height / 2);
});

export const lostStop = fixture('lab-lost-stop', [size, granularity], (ctx, options) => {
  squares([size, granularity])(ctx, options);
  const gradient = ctx.createLinearGradient(0, 0, options.width, 0);
  gradient.addColorStop(0, 'rgba(0, 0, 0, 0.5)');
  gradient.addColorStop(1, `rgba(0, 0, 0, ${Number.NaN})`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, options.width, options.height / 10);
});
