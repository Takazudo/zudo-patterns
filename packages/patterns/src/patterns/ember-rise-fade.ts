import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'embers',
    label: 'Ember Count',
    min: 20,
    max: 90,
    step: 1,
    defaultValue: 50,
  },
  {
    type: 'slider',
    key: 'wobble',
    label: 'Drift Wobble',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.18,
  },
  granularityParam(),
];

/**
 * ember-rise-fade — a swarm of glowing embers floating up from the bottom of the
 * frame, brightening then fading as they climb and wrapping back to the base.
 * Each ember's vertical progress is (loopPhase + perEmberOffset) mod 1, so the
 * column scrolls continuously and seamlessly; horizontal wobble is sinusoidal.
 */
// scheme-mode: indexed — each ember a distinct fgColor
export const emberRiseFade: PatternGenerator = {
  name: 'ember-rise-fade',
  displayName: 'Ember Rise Fade',
  description: 'A swarm of glowing embers floating up from the fire below, flaring bright then fading out as they climb',
  paramDefs,

  animatable: {
    defaultDurationMs: 6000,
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
    const embers = Math.round(getParam(options, paramDefs, 'embers'));
    const wobble = getParam(options, paramDefs, 'wobble');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase01 = loopPhase(options.timeSec, 6, 1) / (Math.PI * 2); // 0..1
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const minDim = Math.min(width, height);
    const baseR = (minDim * 0.012) / granularity;

    for (let i = 0; i < embers; i++) {
      const baseX = rand() * width;
      const offset = rand();
      const sizeJitter = 0.5 + rand();
      const wobFreq = 2 + rand() * 4;
      const col = palette[i % palette.length];

      const prog = (phase01 + offset) % 1; // 0 at bottom → 1 at top
      const y = height * (1 - prog);
      const x = baseX + Math.sin(prog * Math.PI * wobFreq) * width * wobble;
      // Brightness arc: flare in lower-middle, fade out near the top.
      const fade = Math.sin(prog * Math.PI);
      const r = baseR * sizeJitter * (0.6 + fade);

      const grad = ctx.createRadialGradient(x, y, 0, x, y, r * 2.2);
      grad.addColorStop(0, withAlpha(lighten(col, 0.55), 0.9 * fade));
      grad.addColorStop(0.5, withAlpha(col, 0.5 * fade));
      grad.addColorStop(1, withAlpha(col, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, r * 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
