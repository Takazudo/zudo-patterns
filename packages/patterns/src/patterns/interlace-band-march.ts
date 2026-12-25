import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Interlace Rows',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'marchCycles',
    label: 'March Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * interlace-band-march — diagonal Celtic-style interlace ribbons that march
 * steadily to the right; each row is offset so the over-under crossings form a
 * continuous travelling chevron of woven bands.
 *
 * Motion: the ribbon pattern translates by an integer number of repeats over
 * the 4s loop, so it wraps seamlessly. A phase offset keeps the still frame
 * mid-march.
 */
// scheme-mode: indexed — each interlace row takes a distinct fgColors entry
export const interlaceBandMarch: PatternGenerator = {
  name: 'interlace-band-march',
  displayName: 'Interlace Band March',
  description: 'Diagonal Celtic interlace ribbons that march endlessly sideways, their over-and-under crossings sweeping across in a travelling chevron',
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
    const rows = Math.round(getParam(options, paramDefs, 'rows'));
    const marchCycles = Math.round(getParam(options, paramDefs, 'marchCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Phase offset places the still frame mid-march.
    const phase = loopPhase(options.timeSec, 4, marchCycles) + Math.PI * 0.5;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const rowH = height / rows;
    const cols = Math.max(6, Math.floor(10 * granularity));
    const stepX = width / cols;
    const amp = rowH * 0.38;
    // March offset: fraction of a column step, wrapping over the loop.
    const march = (phase / (Math.PI * 2 * marchCycles)) * width;

    ctx.lineCap = 'round';
    ctx.lineWidth = rowH * 0.34;

    for (let r = 0; r < rows; r++) {
      const yMid = (r + 0.5) * rowH;
      const base = palette[r % palette.length];
      const rowShift = (r % 2 === 0 ? 0 : stepX * 0.5) + march;
      ctx.strokeStyle = base;
      ctx.beginPath();
      for (let c = 0; c <= cols + 2; c++) {
        const x = c * stepX - (((rowShift % stepX) + stepX) % stepX);
        const wave = Math.sin((c / cols) * Math.PI * 2 * 2 + r * Math.PI * 0.5);
        const y = yMid + wave * amp;
        if (c === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Crossing highlight that marches along.
      const glowC = ((march / stepX) % cols + cols) % cols;
      const gx = glowC * stepX;
      const gy = yMid + Math.sin((glowC / cols) * Math.PI * 2 * 2 + r * Math.PI * 0.5) * amp;
      ctx.strokeStyle = lerpColor(base, '#ffffff', 0.8);
      ctx.lineWidth = rowH * 0.4;
      ctx.beginPath();
      ctx.moveTo(gx, gy);
      ctx.lineTo(gx + 1, gy);
      ctx.stroke();
      ctx.lineWidth = rowH * 0.34;
    }
  },
};
