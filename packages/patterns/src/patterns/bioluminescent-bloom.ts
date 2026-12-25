import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'blooms',
    label: 'Bloom Count',
    min: 6,
    max: 22,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'petals',
    label: 'Petals per Bloom',
    min: 4,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

/**
 * bioluminescent-bloom — deep-sea glowing flowers that pulse open and shut. Each
 * bloom is a ring of petals (radial glow lobes) whose radius and brightness
 * breathe on a sine keyed to loopPhase, with per-bloom phase offsets so they
 * pulse out of sync. All motion is sinusoidal in loopPhase → seamless loop.
 */
// scheme-mode: indexed — each bloom a distinct fgColor
export const bioluminescentBloom: PatternGenerator = {
  name: 'bioluminescent-bloom',
  displayName: 'Bioluminescent Bloom',
  description: 'Deep-sea glowing flowers that pulse open and shut, their petal lobes breathing brighter and dimmer out of sync',
  paramDefs,

  animatable: {
    defaultDurationMs: 5000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const blooms = Math.round(getParam(options, paramDefs, 'blooms'));
    const petals = Math.round(getParam(options, paramDefs, 'petals'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 5, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const minDim = Math.min(width, height);
    const baseR = (minDim * 0.07) / granularity;

    for (let i = 0; i < blooms; i++) {
      const bx = rand() * width;
      const by = rand() * height;
      const offset = rand() * Math.PI * 2;
      const spin = rand() * Math.PI * 2;
      const col = palette[i % palette.length];

      // Breathing open/close cycle for this bloom.
      const open = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(phase + offset));
      const r = baseR * (0.6 + open);
      const glow = 0.3 + 0.7 * open;

      for (let p = 0; p < petals; p++) {
        const a = (p / petals) * Math.PI * 2 + spin + phase * 0.2;
        const px = bx + Math.cos(a) * r;
        const py = by + Math.sin(a) * r;
        const petalR = baseR * 0.7 * (0.7 + open * 0.6);
        const grad = ctx.createRadialGradient(px, py, 0, px, py, petalR);
        grad.addColorStop(0, withAlpha(lighten(col, 0.4), 0.7 * glow));
        grad.addColorStop(1, withAlpha(col, 0));
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(px, py, petalR, 0, Math.PI * 2);
        ctx.fill();
      }

      // Bright pistil core.
      const coreR = baseR * 0.45 * (0.6 + open);
      const cg = ctx.createRadialGradient(bx, by, 0, bx, by, coreR);
      cg.addColorStop(0, withAlpha(lighten(col, 0.6), 0.95 * glow));
      cg.addColorStop(1, withAlpha(col, 0));
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.arc(bx, by, coreR, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
