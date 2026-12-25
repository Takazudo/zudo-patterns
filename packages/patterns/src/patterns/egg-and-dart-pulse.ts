import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Molding Rows',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'units',
    label: 'Eggs per Row',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * egg-and-dart-pulse — stacked bands of the classical egg-and-dart ovolo molding
 * in which the carved eggs swell and shrink in a peristaltic wave running along
 * each row, while the intervening darts hold fixed. The swell is a sine of phase
 * plus a positional offset, so a ripple travels the molding and loops at t=4s.
 */
// scheme-mode: indexed — each molding row carved in its own fgColor
export const eggAndDartPulse: PatternGenerator = {
  name: 'egg-and-dart-pulse',
  displayName: 'Egg and Dart Pulse',
  description:
    'Stacked bands of classical egg-and-dart ovolo molding where the carved eggs swell and shrink in a peristaltic wave while the spear-shaped darts stay fixed.',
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
    const units = Math.round(getParam(options, paramDefs, 'units'));
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, pulseCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const rowH = height / rows;
    const u = Math.max(2, Math.round(units * granularity));
    const unitW = width / u;

    for (let r = 0; r < rows + 4; r++) {
      const cy = r * rowH + rowH / 2;
      if (cy - rowH > height) break;
      const color = palette[r % palette.length];
      const cols = Math.ceil(width / unitW) + 4;
      for (let c = -2; c < cols; c++) {
        const cx = c * unitW + unitW / 2;
        // Travelling peristaltic swell along the row.
        const swell = 0.7 + 0.3 * Math.sin(phase + c * 0.8);
        const eggW = unitW * 0.34 * swell;
        const eggH = rowH * 0.34 * swell;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.ellipse(cx, cy, eggW, eggH, 0, 0, Math.PI * 2);
        ctx.fill();
        // Surrounding shell (fixed).
        ctx.strokeStyle = withAlpha(color, 0.5);
        ctx.lineWidth = Math.max(1, rowH * 0.04);
        ctx.beginPath();
        ctx.ellipse(cx, cy, unitW * 0.42, rowH * 0.42, 0, Math.PI * 0.15, Math.PI * 0.85, false);
        ctx.stroke();
        // Dart between eggs (fixed spear).
        const dx = cx + unitW / 2;
        ctx.fillStyle = withAlpha(color, 0.85);
        ctx.beginPath();
        ctx.moveTo(dx, cy - rowH * 0.38);
        ctx.lineTo(dx - unitW * 0.07, cy);
        ctx.lineTo(dx, cy + rowH * 0.38);
        ctx.lineTo(dx + unitW * 0.07, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
