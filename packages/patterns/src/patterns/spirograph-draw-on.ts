import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lobes',
    label: 'Lobes',
    min: 3,
    max: 11,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Stroke Width',
    min: 1,
    max: 5,
    step: 0.5,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * spirograph-draw-on — a hypotrochoid spirograph curve that draws itself on,
 * pen-style: each loop frame reveals a growing arc-fraction of the full curve
 * from start, completing the figure exactly at t=4s before wiping back to empty.
 *
 * Motion: the visible-fraction sweep is driven by loopPhase over the 4s loop, so
 * frame 0 (empty) ≡ frame at t=4s (the full curve just before it resets).
 */
// scheme-mode: indexed — the growing pen-stroke cycles through fgColors along its length
export const spirographDrawOn: PatternGenerator = {
  name: 'spirograph-draw-on',
  displayName: 'Spirograph Draw-On',
  description: 'A hypotrochoid spirograph that draws itself on like a moving pen, the looping arc revealed segment by segment until the figure completes',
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
    const lobes = Math.round(getParam(options, paramDefs, 'lobes'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cx = width / 2;
    const cy = height / 2;
    const minDim = Math.min(width, height);
    const R = minDim * 0.42;
    const r = R / lobes;
    const d = r * 1.6;

    // Granularity sets how many curve samples the pen lays down per turn —
    // higher granularity = finer, smoother stroke.
    const turns = lobes;
    const samples = Math.max(240, Math.floor(900 * granularity));
    const total = samples;

    // loopPhase advances 0→2π over the loop; remap to a 0→1 draw-on fraction so
    // the pen sweeps once and lands back on a complete figure at t=4s.
    const phase = loopPhase(options.timeSec, 4, 1);
    const drawFrac = phase / (Math.PI * 2);
    const shown = Math.max(2, Math.floor(total * drawFrac) + 1);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    let prevX = 0;
    let prevY = 0;
    for (let i = 0; i <= shown; i++) {
      const t = (i / total) * Math.PI * 2 * turns;
      const k = (R - r) / r;
      const x = cx + (R - r) * Math.cos(t) + d * Math.cos(k * t);
      const y = cy + (R - r) * Math.sin(t) - d * Math.sin(k * t);
      if (i > 0) {
        ctx.strokeStyle = palette[Math.floor((i / total) * palette.length * 3) % palette.length];
        ctx.beginPath();
        ctx.moveTo(prevX, prevY);
        ctx.lineTo(x, y);
        ctx.stroke();
      }
      prevX = x;
      prevY = y;
    }
  },
};
