import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'motes',
    label: 'Dust Motes',
    min: 120,
    max: 600,
    step: 20,
    defaultValue: 320,
  },
  {
    type: 'slider',
    key: 'arms',
    label: 'Spiral Arms',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * cosmic-dust-swirl — a galactic disc of tiny glowing dust motes spiraling around
 * the center. Each mote orbits at an angular speed inverse to its radius
 * (differential rotation), with the whole field completing an integer number of
 * turns over the loop so the swirl closes seamlessly. Logarithmic spiral arms
 * give the galaxy structure.
 */
// scheme-mode: indexed — motes tinted per spiral arm from fgColors
export const cosmicDustSwirl: PatternGenerator = {
  name: 'cosmic-dust-swirl',
  displayName: 'Cosmic Dust Swirl',
  description: 'A galactic disc of glowing dust motes spiraling around a bright core with differential rotation along its arms',
  paramDefs,

  animatable: {
    defaultDurationMs: 9000,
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
    const motes = Math.round(getParam(options, paramDefs, 'motes'));
    const arms = Math.round(getParam(options, paramDefs, 'arms'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 9, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2;
    const moteR = Math.max(0.6, (maxR * 0.004) / granularity);

    for (let i = 0; i < motes; i++) {
      const arm = i % arms;
      // Radius biased toward center for a dense core.
      const rFrac = Math.sqrt(rand());
      const r = rFrac * maxR;
      // Logarithmic-spiral base angle + arm offset.
      const spiral = rFrac * Math.PI * 3;
      const jitter = (rand() - 0.5) * 0.6;
      // Differential rotation: inner motes orbit faster.
      const speed = 1 + Math.floor(2 * (1 - rFrac));
      const a = (arm / arms) * Math.PI * 2 + spiral + jitter + phase * speed;
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      const col = palette[arm % palette.length];
      const bright = 0.3 + 0.7 * (1 - rFrac);
      ctx.fillStyle = withAlpha(bright > 0.6 ? lighten(col, 0.3) : col, 0.4 + bright * 0.5);
      ctx.beginPath();
      ctx.arc(x, y, moteR * (0.6 + bright), 0, Math.PI * 2);
      ctx.fill();
    }

    // Bright galactic core.
    const coreR = maxR * 0.1;
    const cg = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR);
    cg.addColorStop(0, withAlpha(lighten(palette[0], 0.6), 0.9));
    cg.addColorStop(1, withAlpha(palette[0], 0));
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
    ctx.fill();
  },
};
