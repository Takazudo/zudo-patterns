import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'density',
    label: 'Needle Density',
    min: 5,
    max: 14,
    step: 1,
    defaultValue: 9,
  },
  granularityParam(),
];

/**
 * matsuba-drift — chirashi matsuba, the "scattered pine needles" motif: paired
 * V-shaped pine needles strewn across the ground. The whole scatter drifts
 * gently as if the needles are settling in a draught.
 *
 * Motion: each needle pair translates on a small looped orbit driven by
 * `phase` and rocks slightly; single-cycle phase, so t=0 ≡ t=4s — seamless.
 */
// scheme-mode: indexed — needle strokes from fgColors
export const matsubaDrift: PatternGenerator = {
  name: 'matsuba-drift',
  displayName: 'Matsuba Drift',
  description: 'Scattered pine-needle matsuba — paired V-shaped needles strewn across the field, drifting and rocking gently as if settling in a draught',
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
    const density = Math.round(getParam(options, paramDefs, 'density'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cols = Math.max(3, Math.round(density * granularity));
    const cellW = width / cols;
    const rows = Math.max(3, Math.round((height / cellW)));
    const cellH = height / rows;
    const len = Math.min(cellW, cellH) * 0.7;

    const phase = loopPhase(options.timeSec, 4, 1);

    ctx.lineCap = 'round';
    for (let r = 0; r < rows + 1; r++) {
      for (let c = 0; c < cols + 1; c++) {
        // Per-needle deterministic seed for orientation/orbit offset.
        const seed = (r * 73 + c * 131) % 360;
        const baseAng = (seed / 360) * Math.PI * 2;
        const ph = phase + seed * 0.05;
        // Small looped drift orbit.
        const dx = Math.cos(ph) * cellW * 0.18;
        const dy = Math.sin(ph * 1.3) * cellH * 0.18;
        const cx = (c + 0.5) * cellW + dx;
        const cy = (r + 0.5) * cellH + dy;
        const rock = Math.sin(ph) * 0.25;
        const ang = baseAng + rock;
        // V of two needles meeting at the base.
        const spread = 0.32;
        const col = lerpColor(palette[(r + c) % palette.length], bg, 0.08);
        ctx.strokeStyle = col;
        ctx.lineWidth = Math.max(1, len * 0.06);
        for (const s of [-1, 1]) {
          const a = ang + s * spread;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len);
          ctx.stroke();
        }
        // Sheath knot at the base.
        ctx.fillStyle = lerpColor(col, bg, 0.3);
        ctx.beginPath();
        ctx.arc(cx, cy, len * 0.08, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
