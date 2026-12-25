import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'discs',
    label: 'Disc Count',
    min: 8,
    max: 60,
    step: 1,
    defaultValue: 24,
  },
  {
    type: 'slider',
    key: 'discSize',
    label: 'Disc Size',
    min: 0.04,
    max: 0.25,
    step: 0.01,
    defaultValue: 0.12,
  },
  granularityParam(),
];

/**
 * bokeh-drift — soft out-of-focus light discs float gently upward and sideways
 * across a dark wash, like defocused background highlights in a photo. Discs
 * fade at the edges and twinkle as they drift.
 *
 * Motion: each disc travels a closed looped path (wrapped sine/cosine) over the
 * 4s loop, returning to its start position and opacity at t=4s.
 */
// scheme-mode: indexed — translucent fg discs over a dark bg
export const bokehDrift: PatternGenerator = {
  name: 'bokeh-drift',
  displayName: 'Bokeh Drift',
  description: 'Soft out-of-focus light discs float and twinkle as they drift across a dark wash like defocused highlights',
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

    const { width, height, rand } = options;
    const discs = Math.round(getParam(options, paramDefs, 'discs'));
    const discSize = getParam(options, paramDefs, 'discSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];
    const minDim = Math.min(width, height);
    // Granularity scales disc radius (higher granularity = larger discs).
    const baseR = minDim * discSize * granularity;

    // Pre-compute structural per-disc randoms once (fixed count, never per frame).
    type Disc = { bx: number; by: number; r: number; col: string; sx: number; sy: number; ph: number; cyc: number };
    const list: Disc[] = [];
    for (let i = 0; i < discs; i++) {
      list.push({
        bx: rand() * width,
        by: rand() * height,
        r: baseR * (0.4 + rand() * 0.9),
        col: palette[Math.floor(rand() * palette.length)],
        sx: (rand() - 0.5) * width * 0.4,
        sy: (rand() - 0.5) * height * 0.4,
        ph: rand() * Math.PI * 2,
        // Odd cycle counts {1,3} keep each disc's t=0 and t=2 states distinct.
        cyc: 1 + 2 * Math.floor(rand() * 2),
      });
    }
    // Draw smaller discs first so larger ones float in front (painter order).
    list.sort((a, b) => a.r - b.r);

    for (const d of list) {
      const a = phase * d.cyc + d.ph;
      // Closed looped drift path — wraps cleanly over the canvas.
      let x = (d.bx + Math.cos(a) * d.sx) % width;
      let y = (d.by + Math.sin(a) * d.sy) % height;
      if (x < 0) x += width;
      if (y < 0) y += height;
      const twinkle = 0.3 + 0.3 * (0.5 + 0.5 * Math.sin(a * 1.7 + d.ph));
      const grad = ctx.createRadialGradient(x, y, 0, x, y, Math.max(1, d.r));
      grad.addColorStop(0, withAlpha(d.col, twinkle));
      grad.addColorStop(0.75, withAlpha(d.col, twinkle * 0.5));
      grad.addColorStop(1, withAlpha(d.col, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, d.r, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
