import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Stitch Rows',
    min: 6,
    max: 22,
    step: 1,
    defaultValue: 14,
  },
  granularityParam(),
];

/**
 * kantha-stitch-run — the running-stitch texture of Bengali kantha quilting:
 * rows of short dash stitches that ripple as the cloth gently undulates, with a
 * "needle" of brightness running along each row as if a new line is being sewn.
 *
 * Motion: a bright stitch sweeps along each row (`sin(x − phase)`) and rows
 * undulate vertically (`sin(x + phase)`); both seamless over the 4s loop.
 */
// scheme-mode: indexed — thread color from fgColors, active stitch toward accent
export const kanthaStitchRun: PatternGenerator = {
  name: 'kantha-stitch-run',
  displayName: 'Kantha Stitch Run',
  description: 'Rows of kantha running-stitch dashes that ripple over the cloth while a bright needle-point of thread runs along each line as if being freshly sewn',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const rows = Math.round(getParam(options, paramDefs, 'rows'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const effRows = Math.max(4, Math.floor(rows * granularity));
    const rowH = height / effRows;
    const dashLen = rowH * 0.55;
    const gap = dashLen * 0.6;
    const amp = rowH * 0.22;
    const phase = loopPhase(options.timeSec, 4, 1);

    ctx.lineCap = 'round';
    for (let r = 0; r < effRows; r++) {
      const baseY = (r + 0.5) * rowH;
      const thread = palette[r % palette.length];
      const accent = palette[(r + 1) % palette.length];
      ctx.lineWidth = Math.max(1, rowH * 0.16);
      let x = (r % 2) * (dashLen + gap) * 0.5;
      let i = 0;
      while (x < width) {
        // Gentle vertical undulation of the cloth.
        const y = baseY + amp * Math.sin(x / 28 + phase + r * 0.4);
        // Bright "needle" runs along the row.
        const wave = (x / width) * Math.PI * 2;
        const lit = 0.5 + 0.5 * Math.sin(wave - phase * 2);
        ctx.strokeStyle = lerpColor(lerpColor(thread, bg, 0.2), accent, lit * 0.85);
        ctx.beginPath();
        ctx.moveTo(x, y);
        const x2 = x + dashLen;
        const y2 = baseY + amp * Math.sin(x2 / 28 + phase + r * 0.4);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        x += dashLen + gap;
        i++;
      }
    }
  },
};
