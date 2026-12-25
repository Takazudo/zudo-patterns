import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  randomizeDefaults,
  createNoise2D,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Base dust particle density (scaled by granularity²).
  {
    type: 'slider',
    key: 'density',
    label: 'Density',
    min: 0.3,
    max: 4,
    step: 0.1,
    defaultValue: 1.6,
  },
  // Swirl strength — how strongly the noise flow field curls the dust drift.
  {
    type: 'slider',
    key: 'swirl',
    label: 'Swirl',
    min: 0,
    max: 2,
    step: 0.05,
    defaultValue: 0.9,
  },
  // Maximum dust mote radius in px.
  {
    type: 'slider',
    key: 'moteSize',
    label: 'Mote Size',
    min: 0.5,
    max: 4,
    step: 0.5,
    defaultValue: 1.5,
  },
  // B-type granularity — folds into mote count (count-based: density * g²).
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Cosmic Dust Haze (static) — drifting motes aligned along a noise flow field.
 *
 * Dust motes are scattered and nudged along a curl-noise flow field so they
 * cluster into hazy filaments, each a faint additive glow dot. Count scales with
 * granularity² (count-based) and is capped by canvas area. Shuffled fg colors
 * over a dark bg.
 */
// scheme-mode: semantic — dust colors from fg pool over dark bg
export const cosmicDustHaze: PatternGenerator = {
  name: 'cosmic-dust-haze',
  displayName: 'Cosmic Dust Haze',
  description: 'Faint cosmic dust motes drifting in hazy flow-field filaments',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const density = getParam(options, paramDefs, 'density');
    const swirl = getParam(options, paramDefs, 'swirl');
    const moteSize = getParam(options, paramDefs, 'moteSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    const area = width * height;
    const rawCount = Math.floor((area / 8000) * density * granularity * granularity);
    const count = Math.max(1, Math.min(rawCount, area));

    const minDim = Math.min(width, height);
    const flowScale = 3.5 / minDim;
    const drift = minDim * 0.06;

    ctx.globalCompositeOperation = 'lighter';

    for (let i = 0; i < count; i++) {
      // Per-mote seed position, brightness, size, color — unconditional draws.
      const sx = rand() * width;
      const sy = rand() * height;
      const bright = 0.06 + rand() * 0.4;
      const r = moteSize * (0.3 + rand() * 0.7);
      const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

      // Curl the seed position along the flow field so motes form filaments.
      const ang = noise(sx * flowScale, sy * flowScale) * Math.PI * 2;
      const x = sx + Math.cos(ang) * drift * swirl;
      const y = sy + Math.sin(ang) * drift * swirl;

      const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, withAlpha(color, bright));
      grad.addColorStop(1, withAlpha(color, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  },
};
