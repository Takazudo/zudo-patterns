import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'scrolls',
    label: 'Scroll Rows',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'lobes',
    label: 'Leaf Lobes',
    min: 6,
    max: 18,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'driftCycles',
    label: 'Drift Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * acanthus-drift — rows of running acanthus-leaf scrollwork (the carved foliate
 * vine of Corinthian friezes) that drift horizontally, with neighbouring rows
 * sliding in opposite directions. Each row travels an integer number of leaf
 * pitches per loop so the foliage scroll repeats seamlessly.
 */
// scheme-mode: indexed — each scroll row inks with its own fgColor
export const acanthusDrift: PatternGenerator = {
  name: 'acanthus-drift',
  displayName: 'Acanthus Drift',
  description:
    'Running rows of carved acanthus-leaf scrollwork drifting sideways in alternating directions, evoking a Corinthian foliate frieze caught mid-flow.',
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
    const scrolls = Math.round(getParam(options, paramDefs, 'scrolls'));
    const lobes = Math.round(getParam(options, paramDefs, 'lobes'));
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, driftCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const rowH = height / scrolls;
    const pitch = (width / lobes) * (1 / granularity);
    const baseShift = (phase / (Math.PI * 2)) * pitch;

    for (let r = 0; r < scrolls + 4; r++) {
      const cy = r * rowH + rowH / 2;
      if (cy - rowH > height) break;
      const dir = r % 2 === 0 ? 1 : -1;
      const shift = baseShift * dir;
      const color = palette[r % palette.length];
      ctx.strokeStyle = color;
      ctx.fillStyle = withAlpha(color, 0.4);
      ctx.lineWidth = Math.max(1, rowH * 0.06);

      const cols = Math.ceil(width / pitch) + 4;
      for (let c = -2; c < cols; c++) {
        const x = c * pitch - shift;
        const amp = rowH * 0.32;
        // A volute: spiral scroll head opening into a leaf curl.
        ctx.beginPath();
        ctx.moveTo(x, cy);
        for (let k = 0; k <= 24; k++) {
          const tt = k / 24;
          const ang = tt * Math.PI * 2 * 0.75;
          const rad = amp * (0.15 + tt * 0.85);
          const sx = x + Math.cos(ang) * rad + pitch * 0.5 * tt;
          const sy = cy + Math.sin(ang) * rad * dir;
          ctx.lineTo(sx, sy);
        }
        ctx.stroke();
        // Leaf lobe fill at the curl tip.
        ctx.beginPath();
        ctx.ellipse(x + pitch * 0.5, cy, amp * 0.4, amp * 0.6, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
