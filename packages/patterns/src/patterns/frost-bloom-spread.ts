import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'needles',
    label: 'Frost Needles',
    min: 8,
    max: 24,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'spreadCycles',
    label: 'Spread Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * frost-bloom-spread — fern-like frost needles creeping across a cold pane
 * from the edges inward, the icy front advancing then resetting, like a window
 * frosting over.
 *
 * Motion: each needle's drawn length follows a sawtooth of the loop phase
 * (offset per needle) so the frost front sweeps in and wraps (t=0 ≡ t=4s).
 * Needle anchors and angles are structural; only the growing length animates.
 */
// scheme-mode: indexed — needles take cool fgColors lightened toward white at their advancing tips
export const frostBloomSpread: PatternGenerator = {
  name: 'frost-bloom-spread',
  displayName: 'Frost Bloom Spread',
  description: 'Fern-like frost needles creeping inward from the pane edges, the icy front advancing then resetting like a window frosting over',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const needles = Math.round(getParam(options, paramDefs, 'needles'));
    const spreadCycles = Math.round(getParam(options, paramDefs, 'spreadCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales the max needle length (denser frost coverage).
    const maxLen = Math.hypot(width, height) * 0.45 * granularity;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const phase = loopPhase(options.timeSec, 4, spreadCycles);

    ctx.lineCap = 'round';
    for (let n = 0; n < needles; n++) {
      // Anchor walks the perimeter; angle points inward with a deterministic tilt.
      const t = n / needles;
      const ax = (t < 0.5 ? t * 2 : 1) * width;
      const ay = (t < 0.5 ? 0 : (t - 0.5) * 2) * height;
      const inward = Math.atan2(height / 2 - ay, width / 2 - ax) + Math.sin(n * 2.7) * 0.5;
      // Per-needle staggered sawtooth so the front sweeps unevenly.
      const grow = ((phase / (Math.PI * 2)) + n * 0.07) % 1;
      const len = maxLen * grow;
      const col = palette[n % palette.length];

      // Main needle plus two fern barbs near the tip.
      const tipX = ax + Math.cos(inward) * len;
      const tipY = ay + Math.sin(inward) * len;
      ctx.strokeStyle = lerpColor(col, '#ffffff', 0.5 + 0.4 * grow);
      ctx.lineWidth = Math.max(1, width * 0.01 * (1 - grow * 0.5));
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(tipX, tipY);
      ctx.stroke();

      const barbLen = len * 0.3;
      for (const sign of [-1, 1]) {
        const ba = inward + sign * 0.7;
        const bx = ax + Math.cos(inward) * len * 0.6;
        const by = ay + Math.sin(inward) * len * 0.6;
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + Math.cos(ba) * barbLen, by + Math.sin(ba) * barbLen);
        ctx.stroke();
      }
    }
  },
};
