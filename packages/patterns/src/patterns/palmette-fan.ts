import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Palmette Columns',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'fronds',
    label: 'Fan Fronds',
    min: 5,
    max: 13,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'breatheCycles',
    label: 'Breathe Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * palmette-fan — a row of Greek anthemion palmettes (the fanned honeysuckle
 * ornament of temple antefixes) that rhythmically open and close their fronds,
 * with alternating palmettes breathing in anti-phase. The fan spread is a
 * cosine of phase so the still-frame is the half-open pose and t=4s matches t=0.
 */
// scheme-mode: indexed — each palmette column inks with its own fgColor
export const palmetteFan: PatternGenerator = {
  name: 'palmette-fan',
  displayName: 'Palmette Fan',
  description:
    'A frieze of Greek anthemion palmettes whose fanned honeysuckle fronds open and close in rhythmic anti-phase, breathing like temple antefixes in the wind.',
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
    const cols = Math.round(getParam(options, paramDefs, 'cols'));
    const fronds = Math.round(getParam(options, paramDefs, 'fronds'));
    const breatheCycles = Math.round(getParam(options, paramDefs, 'breatheCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, breatheCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const c = Math.max(2, Math.round(cols * granularity));
    const cellW = width / c;
    const rows = Math.ceil(height / cellW) + 4;

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < c + 4; col++) {
        const cx = col * cellW + cellW / 2;
        const cy = row * cellW + cellW * 0.9;
        if (cx > width + cellW || cy - cellW > height) continue;
        // Alternating tiles breathe in anti-phase.
        const sign = (col + row) % 2 === 0 ? 1 : -1;
        const open = 0.55 + 0.45 * Math.cos(phase * sign);
        const spread = (Math.PI * 0.78) * open;
        const len = cellW * 0.46;
        const color = palette[(col + row) % palette.length];
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1, cellW * 0.04);
        ctx.lineCap = 'round';
        for (let f = 0; f < fronds; f++) {
          const t = fronds === 1 ? 0.5 : f / (fronds - 1);
          const ang = -Math.PI / 2 + (t - 0.5) * spread;
          const fx = cx + Math.cos(ang) * len;
          const fy = cy + Math.sin(ang) * len;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(fx, fy);
          ctx.stroke();
        }
        // Base volute.
        ctx.fillStyle = withAlpha(color, 0.55);
        ctx.beginPath();
        ctx.arc(cx, cy, cellW * 0.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
